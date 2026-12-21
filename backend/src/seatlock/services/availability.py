"""Seat-map reads (cached) and the public stats strip."""

from dataclasses import dataclass
from datetime import datetime
from typing import Any

from sqlalchemy import func, select

from seatlock.config import Settings
from seatlock.core.clock import Clock
from seatlock.core.errors import NotFoundError
from seatlock.db import SessionFactory
from seatlock.models import Hold, HoldStatus, Show, ShowStatus, Ticket, TicketStatus
from seatlock.repositories import holds as hold_repo
from seatlock.repositories import shows as show_repo
from seatlock.services.cache import JsonCache, seat_map_key
from seatlock.services.holds import EffectiveSeatStatus

STATS_KEY = "stats:v1"


@dataclass(frozen=True)
class SeatState:
    id: int
    row_label: str
    seat_number: int
    tier: str
    price_paise: int
    status: EffectiveSeatStatus
    version: int


@dataclass(frozen=True)
class SeatMap:
    show_id: int
    # Highest seat version in the map. Clients compare an event's version
    # with the version of each seat it names and ignore stale events.
    version: int
    seats: list[SeatState]


@dataclass(frozen=True)
class Stats:
    shows: int
    seats_sold: int
    holds_active: int


class AvailabilityService:
    def __init__(
        self, sessions: SessionFactory, settings: Settings, clock: Clock, cache: JsonCache
    ) -> None:
        self._sessions = sessions
        self._settings = settings
        self._clock = clock
        self._cache = cache

    async def seat_map(self, show_id: int) -> SeatMap:
        raw = await self._cache.get_or_load(
            "seat_map",
            seat_map_key(show_id),
            self._settings.seat_cache_ttl_seconds,
            lambda: self._load(show_id),
        )
        if raw is None:
            raise NotFoundError("No such show.")
        # Lazy expiry is applied on every read, cached or not: the cache
        # stores each held seat's hold expiry, never a precomputed status, so
        # a cached map cannot keep showing a seat held after its hold ran out.
        now = self._clock.now()
        seats = [_effective(row, now) for row in raw]
        return SeatMap(show_id, max((s.version for s in seats), default=0), seats)

    async def _load(self, show_id: int) -> list[list[Any]] | None:
        async with self._sessions() as session:
            if await show_repo.get_show(session, show_id) is None:
                return None
            rows = await hold_repo.seat_map(session, show_id)
        return [
            [
                seat.id,
                seat.row_label,
                seat.seat_number,
                seat.tier,
                seat.price_paise,
                seat.status.value,
                seat.version,
                expires_at.isoformat() if expires_at is not None else None,
            ]
            for seat, expires_at in rows
        ]

    async def stats(self) -> Stats:
        raw = await self._cache.get_or_load(
            "stats", STATS_KEY, self._settings.stats_cache_ttl_seconds, self._load_stats
        )
        return Stats(**raw)

    async def _load_stats(self) -> dict[str, int]:
        now = self._clock.now()
        async with self._sessions() as session:
            shows = await session.scalar(
                select(func.count()).where(
                    Show.status == ShowStatus.SCHEDULED, Show.starts_at > now
                )
            )
            sold = await session.scalar(
                select(func.count()).where(Ticket.status == TicketStatus.VALID)
            )
            holds = await session.scalar(
                select(func.count()).where(Hold.status == HoldStatus.ACTIVE, Hold.expires_at > now)
            )
        return {"shows": shows or 0, "seats_sold": sold or 0, "holds_active": holds or 0}


def _effective(row: list[Any], now: datetime) -> SeatState:
    seat_id, row_label, number, tier, price, status, version, expires_at = row
    if status == "held" and expires_at is not None and datetime.fromisoformat(expires_at) <= now:
        status = "available"
    return SeatState(seat_id, row_label, number, tier, price, status, version)
