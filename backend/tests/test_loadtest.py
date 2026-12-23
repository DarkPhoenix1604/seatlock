"""The load test's localhost guard and its after-run verification query."""

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from datetime import timedelta
from typing import Any

import asyncpg
import pytest
from httpx import AsyncClient

from loadtest.guard import is_local, refusal
from loadtest.verify import run_checks, totals
from seatlock.config import Settings
from seatlock.container import Container
from seatlock.core.clock import FrozenClock
from seatlock.payments.fake import FakeGateway
from tests.helpers import create_show, hold, new_admin, new_user, seat_ids
from tests.payments import checkout

ROWS = [{"label": "A", "count": 4, "tier": "Gold", "price_paise": 150_000}]


@pytest.mark.parametrize(
    "url",
    [
        "http://localhost:8000",
        "http://127.0.0.1:8200/",
        "http://[::1]:8000",
        "postgresql://seatlock:seatlock@localhost:5440/seatlock",
        "postgresql+asyncpg://seatlock:seatlock@127.0.0.1/seatlock",
    ],
)
def test_this_machine_is_allowed(url: str) -> None:
    assert is_local(url)
    assert refusal(url, "the API at") is None


@pytest.mark.parametrize(
    "url",
    [
        "https://seatlock-api.onrender.com",
        "http://localhost.example.com",
        "http://127.0.0.1.nip.io",
        "postgresql://u:pw@ep-x.ap-southeast-1.aws.neon.tech/neondb",
        "rediss://x.upstash.io:6379",
        "",
        "not a url",
    ],
)
def test_anywhere_else_is_refused(url: str) -> None:
    assert not is_local(url)
    message = refusal(url, "the API at")
    assert message is not None
    assert "--i-know-this-burns-free-tier-quotas" in message


def test_a_refusal_never_repeats_the_password() -> None:
    message = refusal("postgresql://user:hunter2-secret@db.example.com/x", "the database at")
    assert message is not None
    assert "db.example.com" in message
    assert "hunter2-secret" not in message


@pytest.fixture
async def conn(settings: Settings) -> AsyncIterator[asyncpg.Connection]:
    conn = await asyncpg.connect(settings.database_url.replace("+asyncpg", "", 1))
    try:
        yield conn
    finally:
        await conn.close()


@pytest.fixture
async def sold(client: AsyncClient, container: Container, clock: FrozenClock) -> dict[str, Any]:
    """A four-seat show: seats 1-2 paid for, seat 3 free, seat 4 held."""
    assert isinstance(container.gateway, FakeGateway)
    admin = await new_admin(client, container)
    show = await create_show(client, admin, clock.now(), ROWS)
    ids = await seat_ids(client, show["id"])
    buyer = await new_user(client)
    order = await checkout(client, container.gateway, buyer, show["id"], ids[:2])
    paid = await client.post(
        f"/dev/orders/{order['id']}/pay", json={"outcome": "succeeded"}, headers=buyer.headers
    )
    assert paid.status_code == 202
    holder = await new_user(client)
    held = await hold(client, holder, show["id"], [ids[3]], **{"Idempotency-Key": "lt-hold"})
    assert held.status_code == 201
    return {"show_id": show["id"], "seat_ids": ids, "admin_id": admin.id}


def failed(results: list[Any]) -> list[str]:
    return [result.name for result in results if not result.passed]


async def test_a_clean_sale_passes_every_check(
    conn: asyncpg.Connection, sold: dict[str, Any], clock: FrozenClock
) -> None:
    results = await run_checks(conn, sold["show_id"], clock.now())
    assert len(results) == 4
    assert failed(results) == []
    counts = await totals(conn, sold["show_id"])
    assert (counts.seats, counts.booked, counts.valid_tickets, counts.paid_orders) == (4, 2, 2, 1)


@asynccontextmanager
async def rolled_back(conn: asyncpg.Connection) -> AsyncIterator[None]:
    """Corrupt the data for one assertion, then put everything back."""
    transaction = conn.transaction()
    await transaction.start()
    try:
        yield
    finally:
        await transaction.rollback()


async def test_a_second_valid_ticket_is_caught_even_without_the_unique_index(
    conn: asyncpg.Connection, sold: dict[str, Any], clock: FrozenClock
) -> None:
    # The partial unique index makes this impossible; drop it (transactional
    # DDL, rolled back) to prove the query sees a double sale on its own.
    seat = sold["seat_ids"][0]
    async with rolled_back(conn):
        await conn.execute("DROP INDEX uq_tickets_one_valid_per_seat")
        await conn.execute(
            """
            INSERT INTO tickets (order_id, seat_id, qr_payload, status, created_at)
            SELECT order_id, seat_id, 'duplicate', 'valid', created_at
            FROM tickets WHERE seat_id = $1
            """,
            seat,
        )
        results = await run_checks(conn, sold["show_id"], clock.now())
        assert failed(results) == ["No seat has more than one valid ticket"]
        assert results[0].offending == [{"seat_id": seat, "tickets": 2}]


async def test_a_booked_seat_without_a_ticket_is_caught(
    conn: asyncpg.Connection, sold: dict[str, Any], clock: FrozenClock
) -> None:
    async with rolled_back(conn):
        await conn.execute("UPDATE seats SET status = 'booked' WHERE id = $1", sold["seat_ids"][2])
        results = await run_checks(conn, sold["show_id"], clock.now())
        assert failed(results) == ["Every booked seat has a valid ticket"]


async def test_a_ticket_for_a_seat_on_sale_again_is_caught(
    conn: asyncpg.Connection, sold: dict[str, Any], clock: FrozenClock
) -> None:
    async with rolled_back(conn):
        await conn.execute(
            "UPDATE seats SET status = 'available' WHERE id = $1", sold["seat_ids"][0]
        )
        results = await run_checks(conn, sold["show_id"], clock.now())
        assert failed(results) == ["Every valid ticket is for a booked seat"]


async def _second_hold_on_seat_four(
    conn: asyncpg.Connection, sold: dict[str, Any], expires_in: timedelta, clock: FrozenClock
) -> None:
    now = clock.now()
    hold_id = await conn.fetchval(
        """
        INSERT INTO holds (user_id, show_id, status, expires_at, created_at)
        VALUES ($1, $2, 'active', $3, $4) RETURNING id
        """,
        sold["admin_id"],
        sold["show_id"],
        now + expires_in,
        now,
    )
    await conn.execute(
        "INSERT INTO hold_seats (hold_id, seat_id) VALUES ($1, $2)", hold_id, sold["seat_ids"][3]
    )


async def test_a_seat_in_two_live_holds_is_caught(
    conn: asyncpg.Connection, sold: dict[str, Any], clock: FrozenClock
) -> None:
    async with rolled_back(conn):
        await _second_hold_on_seat_four(conn, sold, timedelta(minutes=4), clock)
        results = await run_checks(conn, sold["show_id"], clock.now())
        assert failed(results) == ["No seat is in two live holds"]


async def test_a_lapsed_hold_not_yet_swept_is_not_a_double_hold(
    conn: asyncpg.Connection, sold: dict[str, Any], clock: FrozenClock
) -> None:
    # Expiry is lazy: a hold past its deadline still reads 'active' until the
    # sweeper or the next buyer ends it, and its seats are rightly resold.
    async with rolled_back(conn):
        await _second_hold_on_seat_four(conn, sold, timedelta(minutes=-1), clock)
        assert failed(await run_checks(conn, sold["show_id"], clock.now())) == []
