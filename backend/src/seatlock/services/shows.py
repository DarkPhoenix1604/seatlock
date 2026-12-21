"""Show catalogue and the admin seat-map builder."""

import re
import secrets
from collections.abc import Callable
from dataclasses import dataclass
from datetime import datetime
from typing import Any

from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from seatlock.core.clock import Clock
from seatlock.core.errors import ConflictError, NotFoundError, UnprocessableError
from seatlock.core.pagination import Page, decode_cursor, encode_cursor
from seatlock.db import SessionFactory
from seatlock.models import Show, ShowStatus
from seatlock.repositories import shows as repo
from seatlock.repositories.shows import TierStats
from seatlock.services.idempotency import IdempotencyContext, StoredResponse, run_idempotent


@dataclass(frozen=True)
class RowSpec:
    label: str
    count: int
    tier: str
    price_paise: int


@dataclass(frozen=True)
class NewShow:
    title: str
    venue: str
    starts_at: datetime
    rows: list[RowSpec]
    slug: str | None = None


@dataclass(frozen=True)
class ShowView:
    show: Show
    tiers: list[TierStats]

    @property
    def seats_total(self) -> int:
        return sum(t.seats_total for t in self.tiers)

    @property
    def seats_available(self) -> int:
        return sum(t.seats_available for t in self.tiers)

    @property
    def min_price_paise(self) -> int | None:
        return min((t.price_paise for t in self.tiers), default=None)


# The API layer passes this in so a stored idempotent response uses its schema.
RenderShow = Callable[[ShowView], Any]


class SlugTakenError(ConflictError):
    code, title = "slug_taken", "Slug already in use"


def slugify(text: str) -> str:
    slug = re.sub(r"[^a-z0-9]+", "-", text.lower()).strip("-")
    return slug[:80] or "show"


class ShowService:
    def __init__(self, sessions: SessionFactory, clock: Clock) -> None:
        self._sessions = sessions
        self._clock = clock

    async def create_show(
        self,
        admin_id: int,
        spec: NewShow,
        idem: IdempotencyContext | None,
        render: RenderShow,
    ) -> StoredResponse:
        now = self._clock.now()
        if spec.starts_at <= now:
            raise UnprocessableError("starts_at must be in the future.")
        labels = [row.label for row in spec.rows]
        if len(set(labels)) != len(labels):
            raise UnprocessableError("Row labels must be unique.")
        slug = spec.slug or f"{slugify(spec.title)}-{secrets.token_hex(3)}"

        try:
            # One transaction: a show never exists without its full seat map.
            async with self._sessions.begin() as session:

                async def work() -> ShowView:
                    show = Show(
                        slug=slug,
                        title=spec.title,
                        venue=spec.venue,
                        starts_at=spec.starts_at,
                        status=ShowStatus.SCHEDULED,
                        created_by=admin_id,
                        created_at=now,
                    )
                    session.add(show)
                    await session.flush()
                    await repo.insert_seats(
                        session,
                        [
                            {
                                "show_id": show.id,
                                "row_label": row.label,
                                "seat_number": number,
                                "tier": row.tier,
                                "price_paise": row.price_paise,
                            }
                            for row in spec.rows
                            for number in range(1, row.count + 1)
                        ],
                    )
                    stats = await repo.tier_stats(session, [show.id], now)
                    return ShowView(show, stats[show.id])

                if idem is None:
                    view = await work()
                    return StoredResponse(201, render(view), replayed=False)
                stored, _ = await run_idempotent(
                    session, idem, now=now, status=201, work=work, render=render
                )
                return stored
        except IntegrityError as exc:
            if "uq_shows_slug" in str(exc.orig):
                raise SlugTakenError(f"A show with slug {slug!r} already exists.") from exc
            raise

    async def get(self, show_id: int) -> ShowView:
        now = self._clock.now()
        async with self._sessions() as session:
            show = await repo.get_show(session, show_id)
            if show is None:
                raise NotFoundError("No such show.")
            stats = await repo.tier_stats(session, [show.id], now)
        return ShowView(show, stats[show.id])

    async def get_by_slug(self, slug: str) -> ShowView:
        async with self._sessions() as session:
            show = await repo.get_show_by_slug(session, slug)
        if show is None:
            raise NotFoundError("No such show.")
        return await self.get(show.id)

    async def list_upcoming(self, limit: int, cursor: str | None) -> Page[ShowView]:
        now = self._clock.now()
        async with self._sessions() as session:
            shows = await repo.list_upcoming(session, now, decode_cursor(cursor), limit)
            return await self._page(session, shows, limit, now, by_start=True)

    async def list_all(self, limit: int, cursor: str | None) -> Page[ShowView]:
        now = self._clock.now()
        async with self._sessions() as session:
            shows = await repo.list_all(session, decode_cursor(cursor), limit)
            return await self._page(session, shows, limit, now, by_start=False)

    async def _page(
        self,
        session: AsyncSession,
        shows: list[Show],
        limit: int,
        now: datetime,
        *,
        by_start: bool,
    ) -> Page[ShowView]:
        has_more = len(shows) > limit
        shows = shows[:limit]
        stats = await repo.tier_stats(session, [s.id for s in shows], now)
        next_cursor = None
        if has_more:
            last = shows[-1]
            next_cursor = encode_cursor(last.starts_at if by_start else last.created_at, last.id)
        return Page([ShowView(s, stats[s.id]) for s in shows], next_cursor)
