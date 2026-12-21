"""Show and seat queries."""

from collections.abc import Sequence
from dataclasses import dataclass
from datetime import datetime
from typing import Any

from sqlalchemy import and_, func, literal, or_, select, tuple_
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from seatlock.core.pagination import Cursor
from seatlock.models import Hold, Seat, SeatStatus, Show, ShowStatus


@dataclass(frozen=True)
class TierStats:
    tier: str
    price_paise: int
    seats_total: int
    seats_available: int


def effectively_available(now: datetime) -> Any:
    """SQL predicate: the seat can be taken right now.

    Lazy expiry: a seat whose hold has passed expires_at is available even
    before the sweeper has rewritten its row. `now` is the app clock's value,
    bound as a parameter, never SQL now().
    """
    return or_(
        Seat.status == SeatStatus.AVAILABLE,
        and_(Seat.status == SeatStatus.HELD, Hold.expires_at <= now),
    )


async def get_show(session: AsyncSession, show_id: int) -> Show | None:
    return await session.get(Show, show_id)


async def get_show_by_slug(session: AsyncSession, slug: str) -> Show | None:
    result = await session.execute(select(Show).where(Show.slug == slug))
    return result.scalar_one_or_none()


async def insert_seats(session: AsyncSession, rows: Sequence[dict[str, Any]]) -> None:
    if rows:
        await session.execute(insert(Seat), list(rows))


async def tier_stats(
    session: AsyncSession, show_ids: Sequence[int], now: datetime
) -> dict[int, list[TierStats]]:
    if not show_ids:
        return {}
    available = func.count().filter(effectively_available(now))
    result = await session.execute(
        select(Seat.show_id, Seat.tier, func.min(Seat.price_paise), func.count(), available)
        .outerjoin(Hold, Hold.id == Seat.current_hold_id)
        .where(Seat.show_id.in_(show_ids))
        .group_by(Seat.show_id, Seat.tier)
        .order_by(Seat.show_id, func.min(Seat.price_paise).desc())
    )
    stats: dict[int, list[TierStats]] = {show_id: [] for show_id in show_ids}
    for show_id, tier, price, total, free in result.all():
        stats[show_id].append(TierStats(tier, price, total, free))
    return stats


async def list_upcoming(
    session: AsyncSession, now: datetime, cursor: Cursor | None, limit: int
) -> list[Show]:
    query = select(Show).where(Show.status == ShowStatus.SCHEDULED, Show.starts_at > now)
    if cursor is not None:
        query = query.where(
            tuple_(Show.starts_at, Show.id) > tuple_(literal(cursor.at), literal(cursor.id))
        )
    result = await session.execute(query.order_by(Show.starts_at, Show.id).limit(limit + 1))
    return list(result.scalars())


async def list_all(session: AsyncSession, cursor: Cursor | None, limit: int) -> list[Show]:
    query = select(Show)
    if cursor is not None:
        query = query.where(
            tuple_(Show.created_at, Show.id) < tuple_(literal(cursor.at), literal(cursor.id))
        )
    result = await session.execute(
        query.order_by(Show.created_at.desc(), Show.id.desc()).limit(limit + 1)
    )
    return list(result.scalars())
