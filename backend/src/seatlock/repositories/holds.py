"""Hold and seat-lock queries.

Global lock order, followed by every code path that takes row locks:

    show row (shared, or exclusive for show cancellation)
      -> order row
      -> hold rows (ascending id)
      -> seat rows (ascending id)

Two transactions that take locks in the same order can wait for each other
but never deadlock. Nothing here keeps a transaction open across a network
call.
"""

from collections.abc import Sequence
from dataclasses import dataclass
from datetime import datetime

from sqlalchemy import func, or_, select, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from seatlock.models import Hold, HoldSeat, HoldStatus, Seat, SeatStatus, Show
from seatlock.models.show import seat_version_seq


@dataclass(frozen=True)
class LockedSeat:
    seat: Seat
    hold_expires_at: datetime | None  # expiry of the hold currently on the seat


async def lock_show_shared(session: AsyncSession, show_id: int) -> Show | None:
    # FOR SHARE: any number of hold requests proceed together, but show
    # cancellation (FOR UPDATE) waits for them, and they wait for it, so a hold
    # can never be created on a show that is mid-cancellation.
    result = await session.execute(
        select(Show).where(Show.id == show_id).with_for_update(read=True)
    )
    return result.scalar_one_or_none()


async def lock_active_hold(session: AsyncSession, user_id: int, show_id: int) -> Hold | None:
    result = await session.execute(
        select(Hold)
        .where(Hold.user_id == user_id, Hold.show_id == show_id, Hold.status == HoldStatus.ACTIVE)
        .with_for_update()
    )
    return result.scalar_one_or_none()


async def lock_hold(session: AsyncSession, hold_id: int) -> Hold | None:
    result = await session.execute(select(Hold).where(Hold.id == hold_id).with_for_update())
    return result.scalar_one_or_none()


async def lock_seats(session: AsyncSession, seat_ids: Sequence[int]) -> list[LockedSeat]:
    """Lock the requested seats in ascending id order.

    Ordered acquisition is what makes overlapping requests safe: if one
    request wants seats {3, 7} and another {7, 3}, both lock 3 first, so one
    simply waits for the other instead of each holding one seat and waiting
    forever for the other (a deadlock Postgres would break by killing one).

    The current hold's expires_at is read through a join but *not locked*
    (FOR UPDATE OF seats): another user's stale hold is never locked or
    modified here, which would break the lock order. Its expires_at never
    changes once written, and the seat lock pins current_hold_id, so reading it
    unlocked is safe.
    """
    result = await session.execute(
        select(Seat, Hold.expires_at)
        .outerjoin(Hold, Hold.id == Seat.current_hold_id)
        .where(Seat.id.in_(seat_ids))
        .order_by(Seat.id)
        .with_for_update(of=Seat)
    )
    return [LockedSeat(seat, expires_at) for seat, expires_at in result.all()]


@dataclass(frozen=True)
class Freed:
    seat_ids: list[int]
    version: int  # highest seat version written; 0 when nothing was freed


async def lock_seat_rows(session: AsyncSession, seat_ids: Sequence[int]) -> list[Seat]:
    result = await session.execute(
        select(Seat)
        .where(Seat.id.in_(seat_ids))
        .order_by(Seat.id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    return list(result.scalars())


async def lock_hold_and_requested_seats(
    session: AsyncSession, hold_id: int, seat_ids: Sequence[int]
) -> None:
    """Lock a lapsed hold's seats and a new request's seats in one ascending pass.

    Releasing the old seats and then locking the new ones would be two
    ascending passes, and two passes are not one order: {9} then {5} can
    deadlock against a request locking 5 then 9.
    """
    await session.execute(
        select(Seat.id)
        .where(or_(Seat.current_hold_id == hold_id, Seat.id.in_(seat_ids)))
        .order_by(Seat.id)
        .with_for_update()
    )


async def release_hold_seats(session: AsyncSession, hold_id: int) -> Freed:
    """Free the seats this hold still owns. Seats already taken over by another
    hold (after lazy expiry) no longer point here and are left alone.

    The seats are locked in ascending id order before the UPDATE: a bare
    UPDATE ... WHERE current_hold_id = :id locks rows in whatever order it
    scans them, and the load test caught that deadlocking against a hold
    request taking the same seats in id order.
    """
    owned = list(
        await session.scalars(
            select(Seat.id)
            .where(Seat.current_hold_id == hold_id)
            .order_by(Seat.id)
            .with_for_update()
        )
    )
    if not owned:
        return Freed([], 0)
    result = await session.execute(
        update(Seat)
        .where(Seat.id.in_(owned), Seat.current_hold_id == hold_id)
        .values(
            status=SeatStatus.AVAILABLE,
            current_hold_id=None,
            version=seat_version_seq.next_value(),
        )
        .returning(Seat.id, Seat.version)
    )
    rows = result.all()
    return Freed(sorted(r.id for r in rows), max((r.version for r in rows), default=0))


async def end_hold(session: AsyncSession, hold: Hold, status: HoldStatus, now: datetime) -> None:
    hold.status = status
    hold.ended_at = now
    await session.flush()


async def insert_hold_seats(session: AsyncSession, hold_id: int, seat_ids: Sequence[int]) -> None:
    await session.execute(
        insert(HoldSeat), [{"hold_id": hold_id, "seat_id": seat_id} for seat_id in seat_ids]
    )


async def mark_seats_held(session: AsyncSession, hold_id: int, seat_ids: Sequence[int]) -> int:
    # One version for every seat of the hold, the one its seat.held event
    # carries, so clients store each seat at exactly the version the seat map
    # reports. When the hold runs out before the sweeper frees it, the map
    # calls the seat available at that same version, and a client can tell
    # that is news about this hold rather than an older copy of the map.
    version: int = await session.scalar(seat_version_seq.next_value())
    await session.execute(
        update(Seat)
        .where(Seat.id.in_(seat_ids))
        .values(status=SeatStatus.HELD, current_hold_id=hold_id, version=version)
    )
    return version


async def hold_seats(session: AsyncSession, hold_id: int) -> list[Seat]:
    result = await session.execute(
        select(Seat)
        .join(HoldSeat, HoldSeat.seat_id == Seat.id)
        .where(HoldSeat.hold_id == hold_id)
        .order_by(Seat.id)
        # Refresh objects already in the session: the seats were loaded before
        # this transaction's own UPDATE changed them.
        .execution_options(populate_existing=True)
    )
    return list(result.scalars())


async def seat_map(session: AsyncSession, show_id: int) -> list[tuple[Seat, datetime | None]]:
    result = await session.execute(
        select(Seat, Hold.expires_at)
        .outerjoin(Hold, Hold.id == Seat.current_hold_id)
        .where(Seat.show_id == show_id)
        .order_by(Seat.id)
    )
    return [(seat, expires_at) for seat, expires_at in result.all()]


async def max_version(session: AsyncSession, seat_ids: Sequence[int]) -> int:
    value = await session.scalar(select(func.max(Seat.version)).where(Seat.id.in_(seat_ids)))
    return int(value or 0)
