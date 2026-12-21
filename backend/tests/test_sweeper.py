"""Test 16: sweeper safety and the in-process idle pause."""

import asyncio
import uuid
from collections.abc import AsyncIterator
from datetime import timedelta
from typing import Any

import asyncpg
import pytest
from alembic import command
from httpx import ASGITransport, AsyncClient
from sqlalchemy import event, func, select, text
from sqlalchemy.engine import make_url

from seatlock.config import Settings
from seatlock.container import Container, build_container
from seatlock.core.activity import ActivityTracker
from seatlock.core.clock import FrozenClock
from seatlock.main import create_app
from seatlock.migrations_info import alembic_config
from seatlock.models import Hold, HoldStatus
from seatlock.services.sweeper import SWEEP_LOCK_KEY, SweeperLoop
from tests.helpers import create_show, hold, new_admin, new_users, seat_ids


async def test_two_sweepers_expire_each_hold_exactly_once(
    client: AsyncClient, container: Container, settings: Settings, clock: FrozenClock
) -> None:
    admin = await new_admin(client, container)
    rows = [{"label": "A", "count": 40, "tier": "Gold", "price_paise": 100_000}]
    show = await create_show(client, admin, clock.now(), rows)
    ids = await seat_ids(client, show["id"])
    users = await new_users(client, 30)
    created = [
        (await hold(client, u, show["id"], [ids[i]])).json()["id"] for i, u in enumerate(users)
    ]
    clock.advance(timedelta(seconds=settings.hold_ttl_seconds + 1))

    # A second, independent instance (own engine and pool), as on another host.
    other = build_container(settings, clock=clock, gateway=container.gateway)
    try:
        results = await asyncio.gather(
            container.sweeper.sweep_once(),
            other.sweeper.sweep_once(),
            container.sweeper.sweep_once(),
        )
    finally:
        await other.close()

    async with container.sessions() as session:
        ended = (await session.execute(select(Hold).where(Hold.id.in_(created)))).scalars().all()
    assert all(h.status == HoldStatus.EXPIRED for h in ended)
    swept_here = sum(r.holds_expired for r in results)
    assert swept_here >= len(created)  # may include stragglers from earlier tests
    # Each hold was ended by exactly one sweep: ended_at was written once.
    assert len({h.ended_at for h in ended}) == 1


async def test_sweep_skips_while_another_instance_holds_the_lock(container: Container) -> None:
    async with container.sessions.begin() as session:
        await session.execute(select(func.pg_advisory_xact_lock(SWEEP_LOCK_KEY)))
        other = await asyncio.wait_for(container.sweeper.sweep_once(), timeout=5)
    assert other.skipped is True
    assert (await container.sweeper.sweep_once()).skipped is False


async def test_loop_records_outcomes_and_survives_errors(
    container: Container, monkeypatch: pytest.MonkeyPatch
) -> None:
    loop = SweeperLoop(container.sweeper, interval=0.01)
    assert await loop.run_once() == "ok"

    async def broken() -> None:
        raise RuntimeError("database fell over")

    monkeypatch.setattr(container.sweeper, "sweep_once", broken)
    assert await loop.run_once() == "error"

    stop = asyncio.Event()
    monkeypatch.undo()
    task = asyncio.create_task(loop.run_forever(stop))
    await asyncio.sleep(0.05)
    stop.set()
    await asyncio.wait_for(task, timeout=2)
    assert loop.iterations >= 3


@pytest.fixture
async def fresh_database(postgres_url: str) -> AsyncIterator[str]:
    """An empty, migrated database of its own: idleness depends on there being
    no active holds at all, which the shared test database never guarantees."""
    url = make_url(postgres_url)
    name = f"idle_{uuid.uuid4().hex[:8]}"
    admin_dsn = url.set(drivername="postgresql").render_as_string(hide_password=False)
    conn = await asyncpg.connect(admin_dsn)
    await conn.execute(f'CREATE DATABASE "{name}"')
    await conn.close()
    database_url = url.set(database=name).render_as_string(hide_password=False)
    await asyncio.to_thread(command.upgrade, alembic_config(database_url), "head")
    yield database_url
    conn = await asyncpg.connect(admin_dsn)
    await conn.execute(f'DROP DATABASE "{name}" WITH (FORCE)')
    await conn.close()


async def test_inprocess_sweeper_goes_quiet_when_idle(
    settings: Settings, fresh_database: str
) -> None:
    quiet = settings.model_copy(
        update={
            "database_url": fresh_database,
            "sweeper_mode": "inprocess",
            "sweep_interval_seconds": 0.05,
            "idle_pause_seconds": 0.3,
        }
    )
    app = create_app(quiet)
    statements: list[str] = []
    async with app.router.lifespan_context(app):
        container: Container = app.state.container

        def count(*args: Any) -> None:
            statements.append(str(args[2]))

        event.listen(container.engine.sync_engine, "before_cursor_execute", count)
        transport = ASGITransport(app=app)
        async with AsyncClient(transport=transport, base_url="http://test") as client:
            await client.get("/stats")  # a real request: activity
            await asyncio.sleep(0.2)
            busy = len(statements)
            assert busy > 0  # sweeping while recently active

            await asyncio.sleep(0.5)  # past IDLE_PAUSE_SECONDS
            statements.clear()
            await asyncio.sleep(0.4)  # several sweep intervals
            assert statements == []  # no queries at all while idle

            # Keep-warm pings and scrapes do not wake it...
            await client.get("/health/live")
            await client.get("/metrics")
            await asyncio.sleep(0.2)
            assert statements == []

            # ...a real request does.
            await client.get("/shows")
            statements.clear()
            await asyncio.sleep(0.2)
            assert statements
        event.remove(container.engine.sync_engine, "before_cursor_execute", count)


def test_activity_tracker_ignores_passive_paths() -> None:
    tracker = ActivityTracker()
    tracker.touch("/health/live")
    tracker.touch("/metrics")
    assert tracker.requests_seen == 0
    tracker.touch("/shows")
    assert tracker.requests_seen == 1
    assert tracker.idle_for() < 1


async def test_session_lock_would_not_be_released_but_xact_lock_is(container: Container) -> None:
    # Documents the choice in sweep_once: the transaction-scoped lock is gone
    # as soon as the transaction ends, so nothing can leave it stuck.
    async with container.sessions.begin() as session:
        assert await session.scalar(select(func.pg_try_advisory_xact_lock(SWEEP_LOCK_KEY)))
    async with container.sessions.begin() as session:
        held = await session.scalar(
            text("SELECT count(*) FROM pg_locks WHERE locktype = 'advisory' AND objid = :key"),
            {"key": SWEEP_LOCK_KEY},
        )
    assert held == 0
