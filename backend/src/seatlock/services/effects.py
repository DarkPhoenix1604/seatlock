"""Side effects that must wait until a transaction has committed.

Never inside the transaction: a Stripe call can take seconds (holding row
locks that long would stall every buyer of those seats) and cannot be rolled
back with it. Each effect here is idempotent, so running one twice, or again
from the reconciler after a crash, is harmless.
"""

import logging
from dataclasses import dataclass, field

from sqlalchemy import update

from seatlock.core.metrics import HOLD_DURATION, PAYMENTS, REFUNDS
from seatlock.db import SessionFactory
from seatlock.models import Order
from seatlock.payments import PaymentGateway, PaymentGatewayError
from seatlock.services.notifier import HoldMirror, SeatEvent, SeatNotifier

logger = logging.getLogger(__name__)


@dataclass(frozen=True)
class RefundRequest:
    order_id: int
    payment_intent_id: str
    reason: str  # late_payment | cancelled | show_cancelled


@dataclass
class Effects:
    events: list[SeatEvent] = field(default_factory=list)
    mirrors: list[HoldMirror] = field(default_factory=list)
    hold_durations: list[tuple[str, float]] = field(default_factory=list)
    refunds: list[RefundRequest] = field(default_factory=list)
    cancel_intents: list[str] = field(default_factory=list)
    payment_results: list[str] = field(default_factory=list)


class EffectRunner:
    def __init__(
        self, sessions: SessionFactory, gateway: PaymentGateway, notifier: SeatNotifier
    ) -> None:
        self._sessions = sessions
        self._gateway = gateway
        self._notifier = notifier

    async def run(self, effects: Effects) -> None:
        for outcome, seconds in effects.hold_durations:
            HOLD_DURATION.labels(outcome).observe(seconds)
        for result in effects.payment_results:
            PAYMENTS.labels(result).inc()
        for intent_id in effects.cancel_intents:
            await self._cancel_intent(intent_id)
        for refund in effects.refunds:
            await self.refund(refund)
        for mirror in effects.mirrors:
            await self._notifier.hold_changed(mirror)
        for event in effects.events:
            await self._notifier.seats_changed(event)

    async def _cancel_intent(self, intent_id: str) -> None:
        try:
            await self._gateway.cancel_payment_intent(
                intent_id, idempotency_key=f"pi-cancel:{intent_id}"
            )
        except PaymentGatewayError:
            # Harmless if it stays open: should the buyer still pay, the
            # webhook finds no live hold and refunds.
            logger.warning("payment intent cancel failed", extra={"intent": intent_id})

    async def refund(self, request: RefundRequest) -> bool:
        """Request the refund and record its id. False if Stripe failed; the
        reconciler retries orders still refund_pending without a refund id."""
        try:
            refund = await self._gateway.create_refund(
                payment_intent_id=request.payment_intent_id,
                reason=request.reason,
                # One refund per order, however many times this runs.
                idempotency_key=f"refund:{request.order_id}",
            )
        except PaymentGatewayError:
            logger.warning("refund request failed", extra={"order_id": request.order_id})
            return False
        async with self._sessions.begin() as session:
            stored = await session.execute(
                update(Order)
                .where(Order.id == request.order_id, Order.stripe_refund_id.is_(None))
                .values(stripe_refund_id=refund.id)
                .returning(Order.id)
            )
            first_time = stored.scalar_one_or_none() is not None
        if first_time:
            REFUNDS.labels(request.reason).inc()
        return True
