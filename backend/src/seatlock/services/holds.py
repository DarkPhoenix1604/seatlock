"""Seat holds: claim seats atomically, release them, expire them lazily.

The guarantee lives in `create_hold`: every requested seat is row-locked (in
ascending id order) and re-checked inside one transaction, so of any number of
concurrent requests for a seat exactly one can see it free.
"""

import logging
from collections.abc import Callable
from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Any, Literal

from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from seatlock.config import Settings
from seatlock.core.clock import Clock
from seatlock.core.errors import (
    HoldLimitError,
    NotFoundError,
    SeatConflictError,
    ShowNotBookableError,
    UnprocessableError,
)
from seatlock.core.metrics import HOLD_CONFLICTS, HOLDS_CREATED
from seatlock.db import SessionFactory
from seatlock.models import Hold, HoldStatus, OrderStatus, Seat, SeatStatus, ShowStatus
from seatlock.repositories import holds as repo
from seatlock.repositories import orders as order_repo
from seatlock.services.effects import EffectRunner, Effects
from seatlock.services.idempotency import IdempotencyContext, StoredResponse, run_idempotent
from seatlock.services.notifier import HoldMirror, SeatEvent

logger = logging.getLogger(__name__)

EffectiveSeatStatus = Literal["available", "held", "booked"]


def effective_seat_status(
    seat: Seat, hold_expires_at: datetime | None, now: datetime
) -> EffectiveSeatStatus:
    """Lazy expiry: a held seat whose hold has run out counts as available,
    whether or not the sweeper has rewritten the row yet."""
    if seat.status == SeatStatus.HELD and hold_expires_at is not None and hold_expires_at <= now:
        return "available"
    if seat.status == SeatStatus.AVAILABLE:
        return "available"
    return "held" if seat.status == SeatStatus.HELD else "booked"


def effective_hold_status(hold: Hold, now: datetime) -> str:
    if hold.status == HoldStatus.ACTIVE and hold.expires_at <= now:
        return HoldStatus.EXPIRED.value
    return hold.status.value


@dataclass(frozen=True)
class HoldView:
    hold: Hold
    seats: list[Seat]
    status: str

    @property
    def total_paise(self) -> int:
        return sum(seat.price_paise for seat in self.seats)


RenderHold = Callable[[HoldView], Any]


class HoldService:
    def __init__(
        self, sessions: SessionFactory, settings: Settings, clock: Clock, effects: EffectRunner
    ) -> None:
        self._sessions = sessions
        self._settings = settings
        self._clock = clock
        self._effects = effects
        self._ttl = timedelta(seconds=settings.hold_ttl_seconds)

    async def create_hold(
        self,
        user_id: int,
        show_id: int,
        seat_ids: list[int],
        idem: IdempotencyContext | None,
        render: RenderHold,
    ) -> StoredResponse:
        if not 1 <= len(seat_ids) <= self._settings.max_seats_per_hold:
            raise UnprocessableError(
                f"Hold between 1 and {self._settings.max_seats_per_hold} seats."
            )
        if len(set(seat_ids)) != len(seat_ids):
            raise UnprocessableError("seat_ids must not contain duplicates.")

        now = self._clock.now()
        effects = Effects()
        try:
            async with self._sessions.begin() as session:

                async def work() -> HoldView:
                    return await self._create_locked(
                        session,
                        user_id=user_id,
                        show_id=show_id,
                        seat_ids=sorted(seat_ids),
                        now=now,
                        effects=effects,
                    )

                if idem is None:
                    view = await work()
                    stored = StoredResponse(201, render(view), replayed=False)
                else:
                    stored, _ = await run_idempotent(
                        session, idem, now=now, status=201, work=work, render=render
                    )
        except IntegrityError as exc:
            # Two requests from the same user for the same show raced past
            # step 1 together; the partial unique index let only one through.
            if "uq_holds_one_active_per_user_show" in str(exc.orig):
                HOLD_CONFLICTS.inc()
                raise HoldLimitError("You already hold seats for this show.") from exc
            raise
        except SeatConflictError:
            HOLD_CONFLICTS.inc()
            raise
        if not stored.replayed:
            HOLDS_CREATED.inc()
            await self._announce(effects)
        return stored

    async def _create_locked(
        self,
        session: AsyncSession,
        *,
        user_id: int,
        show_id: int,
        seat_ids: list[int],
        now: datetime,
        effects: Effects,
    ) -> HoldView:
        show = await repo.lock_show_shared(session, show_id)
        if show is None:
            raise NotFoundError("No such show.")
        if show.status != ShowStatus.SCHEDULED or show.starts_at <= now:
            raise ShowNotBookableError("This show is not open for booking.")

        # Step 1: at most one live hold per user per show. An expired one is
        # released here (lazy expiry) rather than waiting for the sweeper.
        existing = await repo.lock_active_hold(session, user_id, show_id)
        if existing is not None:
            if existing.expires_at > now:
                raise HoldLimitError("You already hold seats for this show.", hold_id=existing.id)
            await repo.lock_hold_and_requested_seats(session, existing.id, seat_ids)
            freed = await repo.release_hold_seats(session, existing.id)
            await repo.end_hold(session, existing, HoldStatus.EXPIRED, now)
            self._record_end(effects, existing, freed, "expired", now)

        # Step 2: lock the seats, ascending id (see repositories/holds.py).
        locked = await repo.lock_seats(session, seat_ids)
        if len(locked) != len(seat_ids) or any(ls.seat.show_id != show_id for ls in locked):
            raise UnprocessableError("Every seat must exist and belong to this show.")

        # Step 3: all or nothing. Another user's stale hold is not touched; its
        # seat is simply reassigned and the sweeper ends that hold later.
        conflicts = [
            ls.seat.id
            for ls in locked
            if effective_seat_status(ls.seat, ls.hold_expires_at, now) != "available"
        ]
        if conflicts:
            raise SeatConflictError(conflicts)

        # Step 4: record the hold and point the seats at it.
        hold = Hold(
            user_id=user_id,
            show_id=show_id,
            status=HoldStatus.ACTIVE,
            expires_at=now + self._ttl,
            created_at=now,
        )
        session.add(hold)
        await session.flush()
        await repo.insert_hold_seats(session, hold.id, seat_ids)
        version = await repo.mark_seats_held(session, hold.id, seat_ids)
        effects.events.append(SeatEvent("seat.held", show_id, seat_ids, version, now))
        effects.mirrors.append(HoldMirror(hold.id, show_id, seat_ids, hold.expires_at))
        seats = await repo.hold_seats(session, hold.id)
        return HoldView(hold, seats, hold.status.value)

    async def release_hold(self, user_id: int, hold_id: int) -> HoldView:
        """Owner releases early. Idempotent: an ended hold is returned as is."""
        now = self._clock.now()
        effects = Effects()
        async with self._sessions.begin() as session:
            # Lock order: the hold's unpaid order first, then the hold, then seats.
            order = await order_repo.lock_unpaid_order_for_hold(session, hold_id)
            hold = await repo.lock_hold(session, hold_id)
            # Someone else's hold is reported as missing, not forbidden, so
            # hold ids cannot be probed.
            if hold is None or hold.user_id != user_id:
                raise NotFoundError("No such hold.")
            if hold.status == HoldStatus.ACTIVE:
                freed = await repo.release_hold_seats(session, hold.id)
                await repo.end_hold(session, hold, HoldStatus.RELEASED, now)
                self._record_end(effects, hold, freed, "released", now)
                if order is not None:
                    # The seats are gone, so this order can never be fulfilled.
                    # Should the buyer pay anyway, the webhook refunds them.
                    order.status = OrderStatus.CANCELLED
                    order.cancelled_at = order.updated_at = now
                    if order.stripe_payment_intent_id:
                        effects.cancel_intents.append(order.stripe_payment_intent_id)
            seats = await repo.hold_seats(session, hold.id)
        await self._announce(effects)
        return HoldView(hold, seats, effective_hold_status(hold, now))

    async def get_hold(self, user_id: int, hold_id: int) -> HoldView:
        now = self._clock.now()
        async with self._sessions() as session:
            hold = await session.get(Hold, hold_id)
            if hold is None or hold.user_id != user_id:
                raise NotFoundError("No such hold.")
            seats = await repo.hold_seats(session, hold.id)
        return HoldView(hold, seats, effective_hold_status(hold, now))

    def _record_end(
        self, effects: Effects, hold: Hold, freed: repo.Freed, outcome: str, now: datetime
    ) -> None:
        if freed.seat_ids:
            effects.events.append(
                SeatEvent("seat.released", hold.show_id, freed.seat_ids, freed.version, now)
            )
        effects.mirrors.append(HoldMirror(hold.id, hold.show_id, freed.seat_ids, None))
        effects.hold_durations.append((outcome, (now - hold.created_at).total_seconds()))

    async def _announce(self, effects: Effects) -> None:
        await self._effects.run(effects)
