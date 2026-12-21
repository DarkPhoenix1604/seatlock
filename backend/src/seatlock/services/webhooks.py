"""Stripe webhook intake: verify, deduplicate and settle, all in one transaction.

Why not "insert the event, commit, then process it"? Because a crash (or an
exception, or a deploy) between the commit and the processing leaves an event
that is recorded but never acted on. Stripe's redelivery would then hit the
duplicate check and be dropped as "already seen": a paid customer with no
ticket. Recording and processing in one transaction makes "recorded" mean
"processed": either both happen or neither does, and a failure returns 500
so Stripe retries.
"""

import logging
from datetime import datetime
from typing import Any

import stripe
from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from seatlock.config import Settings
from seatlock.core.clock import Clock
from seatlock.core.errors import InvalidSignatureError
from seatlock.db import SessionFactory
from seatlock.models import Order, WebhookEvent
from seatlock.repositories import orders as order_repo
from seatlock.services.effects import EffectRunner, Effects
from seatlock.services.settlement import IntentFacts, Settlement

logger = logging.getLogger(__name__)

HANDLED_TYPES = frozenset(
    {
        "payment_intent.succeeded",
        "payment_intent.payment_failed",
        "payment_intent.canceled",
        "charge.refunded",
    }
)


def intent_facts(event_type: str, obj: dict[str, Any]) -> IntentFacts:
    if event_type == "charge.refunded":
        return IntentFacts(
            intent_id=str(obj.get("payment_intent") or ""),
            amount=int(obj.get("amount", 0)),
            currency=str(obj.get("currency", "")),
            fully_refunded=bool(obj.get("refunded"))
            or obj.get("amount_refunded") == obj.get("amount"),
        )
    error = obj.get("last_payment_error") or {}
    return IntentFacts(
        intent_id=str(obj.get("id", "")),
        amount=int(obj.get("amount", 0)),
        currency=str(obj.get("currency", "")),
        error=error.get("message") if isinstance(error, dict) else None,
    )


class WebhookService:
    def __init__(
        self,
        sessions: SessionFactory,
        settings: Settings,
        clock: Clock,
        settlement: Settlement,
        effects: EffectRunner,
    ) -> None:
        self._sessions = sessions
        self._secret = (
            settings.stripe_webhook_secret.get_secret_value()
            if settings.stripe_webhook_secret
            else None
        )
        self._clock = clock
        self._settlement = settlement
        self._effects = effects

    def verify(self, payload: bytes, signature: str | None) -> dict[str, Any]:
        """Check Stripe-Signature against the exact bytes Stripe sent.

        The raw body, never a re-serialised parse of it: any change in key
        order or whitespace changes the HMAC. The timestamp tolerance (Stripe's
        replay protection) uses the real wall clock, not the app clock, because
        Stripe signed it with real time.
        """
        if self._secret is None or not signature:
            raise InvalidSignatureError("Missing Stripe-Signature or no webhook secret configured.")
        try:
            event = stripe.Webhook.construct_event(payload, signature, self._secret)
        except (ValueError, stripe.SignatureVerificationError) as exc:
            raise InvalidSignatureError("Webhook signature verification failed.") from exc
        result: dict[str, Any] = event.to_dict()
        return result

    async def handle(self, payload: bytes, signature: str | None) -> bool:
        return await self.process(self.verify(payload, signature))

    async def process(self, event: dict[str, Any]) -> bool:
        """Apply a verified event exactly once. Returns False for a duplicate."""
        now = self._clock.now()
        fx = Effects()
        async with self._sessions.begin() as session:
            row = await self._record(session, event, now)
            if row.processed_at is not None:
                return False
            await self.apply(session, event["type"], event["data"]["object"], now, fx)
            # Same transaction as the effects above: an exception anywhere
            # rolls back the event row too, and the redelivery starts clean.
            row.processed_at = now
        await self._effects.run(fx)
        return True

    async def _record(
        self, session: AsyncSession, event: dict[str, Any], now: datetime
    ) -> WebhookEvent:
        # A concurrent delivery of the same event blocks on this insert until
        # the first transaction ends, then sees its committed row.
        await session.execute(
            insert(WebhookEvent)
            .values(
                provider="stripe",
                event_id=event["id"],
                type=event["type"],
                payload=event,
                received_at=now,
            )
            .on_conflict_do_nothing(index_elements=["event_id"])
        )
        row = (
            await session.execute(
                select(WebhookEvent).where(WebhookEvent.event_id == event["id"]).with_for_update()
            )
        ).scalar_one()
        return row

    async def apply(
        self,
        session: AsyncSession,
        event_type: str,
        obj: dict[str, Any],
        now: datetime,
        fx: Effects,
    ) -> None:
        if event_type not in HANDLED_TYPES:
            return
        facts = intent_facts(event_type, obj)
        order = await self._find_order(session, facts, obj)
        if order is None:
            # Not ours (another integration on the same account) or unknown:
            # recorded and acknowledged so Stripe stops retrying.
            logger.info("webhook for unknown order", extra={"intent": facts.intent_id})
            return
        if event_type == "payment_intent.succeeded":
            await self._settlement.succeeded(session, order, facts, now, fx)
        elif event_type == "payment_intent.payment_failed":
            self._settlement.payment_failed(order, facts, now, fx)
        elif event_type == "payment_intent.canceled":
            await self._settlement.canceled(session, order, now, fx)
        else:
            await self._settlement.refunded(session, order, facts, now, fx)

    async def _find_order(
        self, session: AsyncSession, facts: IntentFacts, obj: dict[str, Any]
    ) -> Order | None:
        if not facts.intent_id:
            return None
        order = await order_repo.lock_order_by_intent(session, facts.intent_id)
        if order is not None:
            return order
        # The PaymentIntent id is stored in a second short transaction after
        # Stripe answers; an event can in principle beat it. The metadata
        # carries our order id, and the order must not belong to another PI.
        metadata = obj.get("metadata") or {}
        raw_id = metadata.get("order_id") if isinstance(metadata, dict) else None
        if raw_id is None or not str(raw_id).isdigit():
            return None
        order = await order_repo.lock_order(session, int(raw_id))
        if order is None or order.stripe_payment_intent_id not in (None, facts.intent_id):
            return None
        order.stripe_payment_intent_id = facts.intent_id
        return order
