"""Hold expiry sweeper and payment reconciler.

Lazy expiry already keeps reads and new holds correct without it; the sweeper
makes the stored state catch up: it frees seats, ends holds, fails their
unpaid orders, and tells listeners. It is idempotent, safe to run on several
instances at once, and safe to resume after any amount of downtime.
"""

import asyncio
import contextlib
import logging
from collections import defaultdict
from dataclasses import dataclass, field
from datetime import datetime, timedelta

from sqlalchemy import exists, func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from seatlock.config import Settings
from seatlock.core.activity import ActivityTracker
from seatlock.core.clock import Clock
from seatlock.core.metrics import HOLDS_EXPIRED, SWEEPER_RUNS
from seatlock.db import SessionFactory
from seatlock.models import Hold, HoldStatus, Order, OrderStatus
from seatlock.payments import PaymentGateway, PaymentGatewayError, PaymentIntentInfo
from seatlock.repositories import holds as repo
from seatlock.repositories import orders as order_repo
from seatlock.services.effects import EffectRunner, Effects, RefundRequest
from seatlock.services.notifier import HoldMirror, SeatEvent
from seatlock.services.webhooks import WebhookService

logger = logging.getLogger(__name__)

# Any constant shared by all instances; "SEA7L0CC" in hex-speak.
SWEEP_LOCK_KEY = 0x5EA7_10CC


@dataclass
class SweepResult:
    skipped: bool = False  # another instance holds the sweep lock
    holds_expired: int = 0
    orders_failed: list[Order] = field(default_factory=list)
    active_holds_remain: bool = True


@dataclass
class ReconcileResult:
    orders_checked: int = 0
    orders_settled: int = 0
    refunds_retried: int = 0
    late_payments_refunded: int = 0
    intents_closed: int = 0


# What a PaymentIntent's status means for its order, in webhook terms.
_STATUS_TO_EVENT = {
    "succeeded": "payment_intent.succeeded",
    "canceled": "payment_intent.canceled",
}

_ENDED = frozenset({OrderStatus.FAILED, OrderStatus.CANCELLED})


def _intent_object(intent: PaymentIntentInfo) -> dict[str, object]:
    """The fields of a webhook's PaymentIntent that settlement reads."""
    return {
        "id": intent.id,
        "amount": intent.amount,
        "currency": intent.currency,
        "metadata": intent.metadata,
    }


class Sweeper:
    def __init__(
        self,
        sessions: SessionFactory,
        settings: Settings,
        clock: Clock,
        effects: EffectRunner,
        gateway: PaymentGateway,
        webhooks: WebhookService,
    ) -> None:
        self._sessions = sessions
        self._settings = settings
        self._clock = clock
        self._effects = effects
        self._gateway = gateway
        self._webhooks = webhooks

    async def sweep_once(self) -> SweepResult:
        now = self._clock.now()
        result = SweepResult()
        events: list[SeatEvent] = []
        fx = Effects()
        async with self._sessions.begin() as session:
            # A *transaction*-scoped advisory lock: released automatically at
            # commit or rollback, so a crashed sweeper can never leave it held.
            # A session-scoped lock would also break behind a transaction-mode
            # pooler, where the next statement may run on another server
            # connection that does not own the lock.
            got_lock = await session.scalar(select(func.pg_try_advisory_xact_lock(SWEEP_LOCK_KEY)))
            if not got_lock:
                result.skipped = True
                return result

            for hold, freed in await self._expire_batch(session, now, result):
                if freed.seat_ids:
                    events.append(
                        SeatEvent("seat.released", hold.show_id, freed.seat_ids, freed.version, now)
                    )
                fx.mirrors.append(HoldMirror(hold.id, hold.show_id, freed.seat_ids, None))
                fx.hold_durations.append(("expired", (now - hold.created_at).total_seconds()))

            result.active_holds_remain = bool(
                await session.scalar(select(exists().where(Hold.status == HoldStatus.ACTIVE)))
            )

        HOLDS_EXPIRED.inc(result.holds_expired)
        # Their orders can no longer complete; cancel the PaymentIntents so
        # the buyer's card is not charged for seats they no longer hold.
        fx.cancel_intents += [
            o.stripe_payment_intent_id for o in result.orders_failed if o.stripe_payment_intent_id
        ]
        fx.events = _merge_by_show(events)
        await self._effects.run(fx)
        if result.holds_expired:
            logger.info("swept expired holds", extra={"holds_expired": result.holds_expired})
        return result

    async def _expire_batch(
        self, session: AsyncSession, now: datetime, result: SweepResult
    ) -> list[tuple[Hold, repo.Freed]]:
        # Candidates first, unlocked: the lock order puts orders before holds,
        # so the holds cannot be locked until their unpaid orders are.
        candidates = list(
            (
                await session.execute(
                    select(Hold.id)
                    .where(Hold.status == HoldStatus.ACTIVE, Hold.expires_at <= now)
                    .order_by(Hold.id)
                    .limit(self._settings.sweep_batch_size)
                )
            ).scalars()
        )
        if not candidates:
            return []

        # SKIP LOCKED throughout: a row someone else is working on (a webhook
        # settling that very order, say) is left for the next sweep instead of
        # being waited on.
        orders = list(
            (
                await session.execute(
                    select(Order)
                    .where(Order.hold_id.in_(candidates), Order.status == OrderStatus.CREATED)
                    .order_by(Order.id)
                    .with_for_update(skip_locked=True)
                )
            ).scalars()
        )
        all_unpaid = set(
            (
                await session.execute(
                    select(Order.hold_id).where(
                        Order.hold_id.in_(candidates), Order.status == OrderStatus.CREATED
                    )
                )
            ).scalars()
        )
        locked_unpaid = {order.hold_id for order in orders}
        # A hold whose unpaid order is busy elsewhere waits for the next sweep.
        eligible = [hold_id for hold_id in candidates if hold_id not in all_unpaid - locked_unpaid]

        holds = list(
            (
                await session.execute(
                    select(Hold)
                    .where(
                        Hold.id.in_(eligible),
                        Hold.status == HoldStatus.ACTIVE,
                        Hold.expires_at <= now,
                    )
                    .order_by(Hold.id)
                    .with_for_update(skip_locked=True)
                )
            ).scalars()
        )
        expired: list[tuple[Hold, repo.Freed]] = []
        expired_ids = set()
        for hold in holds:
            freed = await repo.release_hold_seats(session, hold.id)
            await repo.end_hold(session, hold, HoldStatus.EXPIRED, now)
            expired.append((hold, freed))
            expired_ids.add(hold.id)
        for order in orders:
            if order.hold_id in expired_ids:
                order.status = OrderStatus.FAILED
                order.updated_at = now
                result.orders_failed.append(order)
        result.holds_expired = len(expired)
        return expired

    async def reconcile_once(self) -> ReconcileResult:
        """Catch up on payments whose webhooks never arrived.

        A free-tier API asleep during a cold start can miss a delivery after
        Stripe gives up retrying. For orders still `created` well after their
        PaymentIntent was made, ask Stripe directly (server to server; never
        trusting a client callback) and feed the answer through the exact
        transitions the webhook uses. Refunds whose request failed are retried.
        """
        now = self._clock.now()
        before = now - timedelta(seconds=self._settings.reconcile_after_seconds)
        result = ReconcileResult()
        async with self._sessions() as session:
            stale = await order_repo.stale_unpaid_orders(session, before, limit=50)
            ended = await order_repo.ended_orders_to_confirm(session, before, limit=50)
            refunds = await order_repo.refunds_to_retry(session, before, limit=50)

        for order in stale:
            result.orders_checked += 1
            assert order.stripe_payment_intent_id is not None  # noqa: S101 - query filters
            try:
                intent = await self._gateway.retrieve_payment_intent(order.stripe_payment_intent_id)
            except PaymentGatewayError:
                logger.warning("reconcile: stripe unavailable", extra={"order_id": order.id})
                continue
            event_type = _STATUS_TO_EVENT.get(intent.status)
            if event_type is None:
                continue  # still in progress at Stripe
            fx = Effects()
            async with self._sessions.begin() as session:
                locked = await order_repo.lock_order(session, order.id)
                if locked is None or locked.status != OrderStatus.CREATED:
                    continue
                await self._webhooks.apply(session, event_type, _intent_object(intent), now, fx)
            await self._effects.run(fx)
            result.orders_settled += 1

        for order in ended:
            await self._confirm_intent_closed(order, now, result)

        for order in refunds:
            assert order.stripe_payment_intent_id is not None  # noqa: S101 - query filters
            reason = "late_payment" if order.cancelled_at is None else "cancelled"
            if await self._effects.refund(
                RefundRequest(order.id, order.stripe_payment_intent_id, reason)
            ):
                result.refunds_retried += 1
        return result

    async def _confirm_intent_closed(
        self, order: Order, now: datetime, result: ReconcileResult
    ) -> None:
        """An ended order's PaymentIntent must end too, with no money kept.

        Expiry and cancellation cancel the intent, but that cancel does nothing
        to an intent already paid, can lose a race with the buyer paying, and
        can fail outright. Holds outlive the webhook-loss window above, so a
        paid order whose webhook was lost is usually failed before the stale
        scan sees it. Stripe is asked again until the intent is canceled; a
        payment found here takes the webhook's late-payment path: a refund.
        """
        intent_id = order.stripe_payment_intent_id
        assert intent_id is not None  # noqa: S101 - query filters
        try:
            intent = await self._gateway.retrieve_payment_intent(intent_id)
        except PaymentGatewayError:
            logger.warning("reconcile: stripe unavailable", extra={"order_id": order.id})
            return
        if intent.status == "canceled":
            async with self._sessions.begin() as session:
                await session.execute(
                    update(Order)
                    .where(Order.id == order.id, Order.intent_closed_at.is_(None))
                    .values(intent_closed_at=now)
                )
            result.intents_closed += 1
            return
        if intent.status != "succeeded":
            # Still payable: cancel it, and the next pass confirms it ended.
            await self._effects.run(Effects(cancel_intents=[intent_id]))
            return
        fx = Effects()
        async with self._sessions.begin() as session:
            locked = await order_repo.lock_order(session, order.id)
            if locked is None or locked.status not in _ENDED:
                return
            await self._webhooks.apply(
                session, "payment_intent.succeeded", _intent_object(intent), now, fx
            )
        await self._effects.run(fx)
        result.late_payments_refunded += 1


def _merge_by_show(events: list[SeatEvent]) -> list[SeatEvent]:
    """One seat.released per show per sweep instead of one per hold."""
    by_show: dict[int, list[SeatEvent]] = defaultdict(list)
    for event in events:
        by_show[event.show_id].append(event)
    return [
        SeatEvent(
            "seat.released",
            show_id,
            sorted(seat for e in group for seat in e.seat_ids),
            max(e.version for e in group),
            group[0].ts,
        )
        for show_id, group in by_show.items()
    ]


class SweeperLoop:
    """Runs sweep + reconcile on a cadence. Used by both runners:

    - external: `python -m seatlock.worker`, a separate process (Docker Compose)
    - inprocess: an asyncio task in the API's lifespan, for free hosts that
      offer no background workers (Render Free)
    """

    def __init__(
        self,
        sweeper: Sweeper,
        interval: float,
        *,
        activity: ActivityTracker | None = None,
        idle_pause: float | None = None,
    ) -> None:
        self._sweeper = sweeper
        self._interval = interval
        self._activity = activity
        self._idle_pause = idle_pause
        self._active_holds_remain = True
        self.iterations = 0

    def _should_pause(self) -> bool:
        # Free-tier reason: Neon suspends a database after ~5 idle minutes and
        # bills compute only while awake; a sweep every 30 s would keep it up
        # around the clock. With no requests for IDLE_PAUSE_SECONDS and no
        # active holds left at the last sweep, there is nothing to expire, so
        # skip the database entirely until a request arrives. Correctness does
        # not depend on this: lazy expiry covers anything that ages meanwhile.
        if self._activity is None or self._idle_pause is None:
            return False
        return not self._active_holds_remain and self._activity.idle_for() >= self._idle_pause

    async def run_once(self) -> str:
        self.iterations += 1
        if self._should_pause():
            SWEEPER_RUNS.labels("idle").inc()
            return "idle"
        try:
            result = await self._sweeper.sweep_once()
            if result.skipped:
                outcome = "locked"
            else:
                self._active_holds_remain = result.active_holds_remain
                await self._sweeper.reconcile_once()
                outcome = "ok"
        except Exception:
            logger.exception("sweep failed")
            outcome = "error"
        SWEEPER_RUNS.labels(outcome).inc()
        return outcome

    async def run_forever(self, stop: asyncio.Event) -> None:
        # Once at startup (catching up after any downtime), then on a cadence.
        while not stop.is_set():
            await self.run_once()
            with contextlib.suppress(TimeoutError):
                await asyncio.wait_for(stop.wait(), timeout=self._interval)
