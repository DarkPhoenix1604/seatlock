"""Demo data: one admin, one demo user, three shows. Safe to run on every deploy.

Keyed by email and show slug, so a re-run updates instead of duplicating. A
demo show whose start time has passed (or that an admin cancelled) is moved
forward and its seats reset, so the live demo never looks empty or stale.
"""

import logging
from dataclasses import dataclass
from datetime import datetime, time, timedelta

from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from seatlock.config import Settings
from seatlock.core.clock import Clock
from seatlock.core.security import hash_password, verify_password
from seatlock.db import SessionFactory
from seatlock.models import (
    Hold,
    HoldStatus,
    Order,
    OrderStatus,
    Role,
    Seat,
    SeatStatus,
    Show,
    ShowStatus,
    Ticket,
    TicketStatus,
    User,
)
from seatlock.models.show import seat_version_seq
from seatlock.repositories import users as user_repo
from seatlock.services.shows import RowSpec

logger = logging.getLogger(__name__)

# 19:30 in Asia/Kolkata, the usual evening slot.
SHOW_TIME_UTC = time(14, 0)


@dataclass(frozen=True)
class DemoShow:
    slug: str
    title: str
    venue: str
    days_ahead: int
    rows: list[RowSpec]


def _rows(labels: str, count: int, tier: str, price_paise: int) -> list[RowSpec]:
    return [RowSpec(label, count, tier, price_paise) for label in labels]


DEMO_SHOWS = [
    DemoShow(
        slug="neon-monsoon-stadium",
        title="Neon Monsoon: Stadium Tour",
        venue="Harbourline Stadium, Mumbai",
        days_ahead=7,
        rows=_rows("ABC", 24, "Platinum", 799_900)
        + _rows("DEFGH", 28, "Gold", 349_900)
        + _rows("IJKLMN", 32, "Silver", 149_900),
    ),
    DemoShow(
        slug="paper-lanterns-arena",
        title="Paper Lanterns: Arena Night",
        venue="Ridgeview Arena, Bengaluru",
        days_ahead=14,
        rows=_rows("AB", 16, "VIP", 499_900)
        + _rows("CDEFGH", 20, "Premium", 249_900)
        + _rows("IJKL", 22, "Standard", 99_900),
    ),
    DemoShow(
        slug="open-mic-overtime",
        title="Open Mic Overtime",
        venue="The Basement Room, New Delhi",
        days_ahead=21,
        rows=_rows("AB", 12, "Front", 89_900) + _rows("CDEF", 14, "Standard", 49_900),
    ),
]


@dataclass(frozen=True)
class SeedAccounts:
    admin_email: str
    admin_password: str
    demo_email: str
    demo_password: str


@dataclass
class SeedReport:
    users_created: int = 0
    shows_created: int = 0
    shows_reset: int = 0


class SeedService:
    def __init__(self, sessions: SessionFactory, settings: Settings, clock: Clock) -> None:
        self._sessions = sessions
        self._settings = settings
        self._clock = clock

    async def run(self, accounts: SeedAccounts) -> SeedReport:
        report = SeedReport()
        admin = await self._ensure_user(
            accounts.admin_email, accounts.admin_password, Role.ADMIN, report
        )
        # The demo login is published in the README, so it is forced back to a
        # plain user on every run, even if someone promoted it.
        await self._ensure_user(accounts.demo_email, accounts.demo_password, Role.USER, report)
        for demo in DEMO_SHOWS:
            await self._ensure_show(demo, admin.id, report)
        return report

    async def _ensure_user(self, email: str, password: str, role: Role, report: SeedReport) -> User:
        email = email.lower()
        async with self._sessions.begin() as session:
            user = await user_repo.get_user_by_email(session, email)
            if user is None:
                user = User(
                    email=email,
                    password_hash=await hash_password(password, self._settings.bcrypt_rounds),
                    role=role,
                    created_at=self._clock.now(),
                )
                session.add(user)
                report.users_created += 1
            else:
                user.role = role
                # Rotating ADMIN_PASSWORD in the host's env takes effect on the
                # next deploy's seed run.
                if not await verify_password(password, user.password_hash):
                    user.password_hash = await hash_password(password, self._settings.bcrypt_rounds)
        return user

    def _start_time(self, days_ahead: int) -> datetime:
        day = (self._clock.now() + timedelta(days=days_ahead)).date()
        return datetime.combine(day, SHOW_TIME_UTC, tzinfo=self._clock.now().tzinfo)

    async def _ensure_show(self, demo: DemoShow, admin_id: int, report: SeedReport) -> None:
        now = self._clock.now()
        async with self._sessions.begin() as session:
            show = (
                await session.execute(select(Show).where(Show.slug == demo.slug).with_for_update())
            ).scalar_one_or_none()
            if show is None:
                show = Show(
                    slug=demo.slug,
                    title=demo.title,
                    venue=demo.venue,
                    starts_at=self._start_time(demo.days_ahead),
                    status=ShowStatus.SCHEDULED,
                    created_by=admin_id,
                    created_at=now,
                )
                session.add(show)
                await session.flush()
                session.add_all(
                    Seat(
                        show_id=show.id,
                        row_label=row.label,
                        seat_number=number,
                        tier=row.tier,
                        price_paise=row.price_paise,
                    )
                    for row in demo.rows
                    for number in range(1, row.count + 1)
                )
                report.shows_created += 1
                return
            if show.starts_at > now and show.status == ShowStatus.SCHEDULED:
                return
            show.starts_at = self._start_time(demo.days_ahead)
            show.status = ShowStatus.SCHEDULED
            await _reset_seats(session, show.id, now)
            report.shows_reset += 1


async def _reset_seats(session: AsyncSession, show_id: int, now: datetime) -> None:
    hold_ids = select(Hold.id).where(Hold.show_id == show_id).scalar_subquery()
    # Global lock order: order rows -> hold rows (ascending id) -> seat rows
    # (ascending id). Taken explicitly before the bulk updates below.
    await session.execute(
        select(Order.id).where(Order.hold_id.in_(hold_ids)).order_by(Order.id).with_for_update()
    )
    await session.execute(
        select(Hold.id).where(Hold.show_id == show_id).order_by(Hold.id).with_for_update()
    )
    await session.execute(
        select(Seat.id).where(Seat.show_id == show_id).order_by(Seat.id).with_for_update()
    )
    await session.execute(
        update(Order)
        .where(Order.hold_id.in_(hold_ids), Order.status == OrderStatus.CREATED)
        .values(status=OrderStatus.FAILED, updated_at=now)
    )
    await session.execute(
        update(Hold)
        .where(Hold.show_id == show_id, Hold.status == HoldStatus.ACTIVE)
        .values(status=HoldStatus.EXPIRED, ended_at=now)
    )
    await session.execute(
        update(Ticket)
        .where(
            Ticket.seat_id.in_(select(Seat.id).where(Seat.show_id == show_id)),
            Ticket.status == TicketStatus.VALID,
        )
        .values(status=TicketStatus.CANCELLED)
    )
    await session.execute(
        update(Seat)
        .where(Seat.show_id == show_id)
        .values(
            status=SeatStatus.AVAILABLE,
            current_hold_id=None,
            version=seat_version_seq.next_value(),
        )
    )
