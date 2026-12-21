"""Hold expiry sweeper (and, from Milestone 4, the payment reconciler).

Lazy expiry already keeps reads and new holds correct without it; the sweeper
makes the stored state catch up: it frees seats, ends holds, fails their
unpaid orders, and tells listeners. It is idempotent, safe to run on several
instances at once, and safe to resume after any amount of downtime.
"""

import logging
from collections import defaultdict
from dataclasses import dataclass, field
from datetime import datetime

from sqlalchemy import exists, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from seatlock.config import Settings
from seatlock.core.clock import Clock
from seatlock.core.metrics import HOLD_DURATION, HOLDS_EXPIRED
from seatlock.db import SessionFactory
from seatlock.models import Hold, HoldStatus, Order, OrderStatus
from seatlock.repositories import holds as repo
from seatlock.services.notifier import HoldMirror, SeatEvent, SeatNotifier

logger = logging.getLogger(__name__)

# Any constant shared by all instances; "SEA7L0CC" in hex-speak.
SWEEP_LOCK_KEY = 0x5EA7_10CC


@dataclass
class SweepResult:
    skipped: bool = False  # another instance holds the sweep lock
    holds_expired: int = 0
    orders_failed: list[Order] = field(default_factory=list)
    active_holds_remain: bool = True


class Sweeper:
    def __init__(
        self, sessions: SessionFactory, settings: Settings, clock: Clock, notifier: SeatNotifier
    ) -> None:
        self._sessions = sessions
        self._settings = settings
        self._clock = clock
        self._notifier = notifier

    async def sweep_once(self) -> SweepResult:
        now = self._clock.now()
        result = SweepResult()
        events: list[SeatEvent] = []
        mirrors: list[HoldMirror] = []
        durations: list[float] = []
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
                mirrors.append(HoldMirror(hold.id, hold.show_id, freed.seat_ids, None))
                durations.append((now - hold.created_at).total_seconds())

            result.active_holds_remain = bool(
                await session.scalar(select(exists().where(Hold.status == HoldStatus.ACTIVE)))
            )

        HOLDS_EXPIRED.inc(result.holds_expired)
        for seconds in durations:
            HOLD_DURATION.labels("expired").observe(seconds)
        for mirror in mirrors:
            await self._notifier.hold_changed(mirror)
        for event in _merge_by_show(events):
            await self._notifier.seats_changed(event)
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
