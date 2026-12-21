import asyncio
from datetime import timedelta
from typing import Any

import pytest
from httpx import AsyncClient
from sqlalchemy import func, select, update

from seatlock.container import Container
from seatlock.core.clock import FrozenClock
from seatlock.models import Hold, HoldSeat, HoldStatus, Seat, SeatStatus, Show, ShowStatus
from tests.helpers import (
    TestUser,
    create_show,
    hold,
    new_admin,
    new_user,
    new_users,
    seat_ids,
)

ROWS = [
    {"label": "A", "count": 10, "tier": "Gold", "price_paise": 250_000},
    {"label": "B", "count": 10, "tier": "Silver", "price_paise": 100_000},
]


@pytest.fixture
async def admin(client: AsyncClient, container: Container) -> TestUser:
    return await new_admin(client, container)


@pytest.fixture
async def show(client: AsyncClient, admin: TestUser, clock: FrozenClock) -> dict[str, Any]:
    return await create_show(client, admin, clock.now(), ROWS)


async def seat_state(container: Container, seat_id: int) -> Seat:
    async with container.sessions() as session:
        seat = await session.get(Seat, seat_id)
    assert seat is not None
    return seat


# Test 1, the headline: 100 buyers, one seat, exactly one winner.
async def test_100_concurrent_holds_on_one_seat_have_exactly_one_winner(
    client: AsyncClient, container: Container, show: dict[str, Any]
) -> None:
    target = (await seat_ids(client, show["id"]))[0]
    racers = await new_users(client, 100)

    responses = await asyncio.gather(*(hold(client, u, show["id"], [target]) for u in racers))

    statuses = sorted(r.status_code for r in responses)
    assert statuses.count(201) == 1
    assert statuses.count(409) == 99
    losers = [r.json() for r in responses if r.status_code == 409]
    assert all(body["code"] == "seat_conflict" for body in losers)
    assert all(body["conflicting_seat_ids"] == [target] for body in losers)

    winner = next(r.json() for r in responses if r.status_code == 201)
    seat = await seat_state(container, target)
    assert (seat.status, seat.current_hold_id) == (SeatStatus.HELD, winner["id"])
    async with container.sessions() as session:
        active_holds_on_seat = await session.scalar(
            select(func.count())
            .select_from(HoldSeat)
            .join(Hold, Hold.id == HoldSeat.hold_id)
            .where(HoldSeat.seat_id == target, Hold.status == HoldStatus.ACTIVE)
        )
    assert active_holds_on_seat == 1


# Test 2: overlapping multi-seat holds are all-or-nothing and never deadlock.
async def test_overlapping_multi_seat_holds_are_atomic_and_deadlock_free(
    client: AsyncClient, container: Container, show: dict[str, Any]
) -> None:
    ids = (await seat_ids(client, show["id"]))[:6]
    racers = await new_users(client, 60)
    # Overlapping windows, half of them listed in reverse order, so naive
    # lock acquisition in request order would deadlock.
    requests = []
    for i in range(len(racers)):
        window = ids[i % 4 : i % 4 + 3]
        requests.append(window if i % 2 else list(reversed(window)))

    responses = await asyncio.gather(
        *(hold(client, u, show["id"], req) for u, req in zip(racers, requests, strict=True))
    )

    assert all(r.status_code in (201, 409) for r in responses), [r.text for r in responses]
    winners = [r.json() for r in responses if r.status_code == 201]
    assert winners
    claimed = [seat["id"] for w in winners for seat in w["seats"]]
    assert len(claimed) == len(set(claimed))  # no seat in two holds
    async with container.sessions() as session:
        for w in winners:
            owners = (
                await session.execute(
                    select(Seat.current_hold_id).where(Seat.id.in_([s["id"] for s in w["seats"]]))
                )
            ).scalars()
            assert set(owners) == {w["id"]}  # every seat of a winner, never a subset
        held = await session.scalar(
            select(func.count()).where(Seat.id.in_(ids), Seat.status == SeatStatus.HELD)
        )
    assert held == len(claimed)


async def test_conflict_reports_only_the_taken_seats(
    client: AsyncClient, show: dict[str, Any]
) -> None:
    ids = await seat_ids(client, show["id"])
    first, second = await new_user(client), await new_user(client)
    assert (await hold(client, first, show["id"], ids[:2])).status_code == 201

    response = await hold(client, second, show["id"], [ids[1], ids[2], ids[0]])
    assert response.status_code == 409
    assert response.json()["conflicting_seat_ids"] == [ids[0], ids[1]]
    # Nothing partial: the free seat in the failed request stays free.
    assert (await hold(client, second, show["id"], [ids[2]])).status_code == 201


# Test 6, lazy-expiry half (the sweeper half is below).
async def test_expired_hold_frees_seat_without_any_sweeper(
    client: AsyncClient, container: Container, clock: FrozenClock, show: dict[str, Any]
) -> None:
    assert container.settings.sweeper_mode == "off"
    target = (await seat_ids(client, show["id"]))[0]
    first, second = await new_user(client), await new_user(client)
    created = (await hold(client, first, show["id"], [target])).json()
    assert (await hold(client, second, show["id"], [target])).status_code == 409

    clock.advance(timedelta(seconds=container.settings.hold_ttl_seconds + 1))

    seat_map = (await client.get(f"/shows/{show['id']}/seats")).json()
    assert next(s for s in seat_map["seats"] if s["id"] == target)["status"] == "available"
    assert (await client.get(f"/holds/{created['id']}", headers=first.headers)).json()[
        "status"
    ] == "expired"

    taken = await hold(client, second, show["id"], [target])
    assert taken.status_code == 201
    seat = await seat_state(container, target)
    assert seat.current_hold_id == taken.json()["id"]
    # The first hold row was never touched by the second user's transaction.
    async with container.sessions() as session:
        stale = await session.get(Hold, created["id"])
    assert stale is not None and stale.status == HoldStatus.ACTIVE


# Test 6, sweeper half.
async def test_sweeper_expires_holds_and_frees_seats(
    client: AsyncClient, container: Container, clock: FrozenClock, show: dict[str, Any]
) -> None:
    ids = await seat_ids(client, show["id"])
    first, second = await new_user(client), await new_user(client)
    created = (await hold(client, first, show["id"], ids[:2])).json()

    clock.advance(timedelta(seconds=container.settings.hold_ttl_seconds + 1))
    result = await container.sweeper.sweep_once()
    assert result.holds_expired >= 1

    async with container.sessions() as session:
        ended = await session.get(Hold, created["id"])
        seats = (await session.execute(select(Seat).where(Seat.id.in_(ids[:2])))).scalars().all()
    assert ended is not None and ended.status == HoldStatus.EXPIRED
    assert ended.ended_at == clock.now()
    assert all(s.status == SeatStatus.AVAILABLE and s.current_hold_id is None for s in seats)
    assert (await hold(client, second, show["id"], ids[:2])).status_code == 201

    # Idempotent: a second sweep finds nothing new to do for this hold.
    again = await container.sweeper.sweep_once()
    async with container.sessions() as session:
        still = await session.get(Hold, created["id"])
    assert still is not None and still.ended_at == ended.ended_at
    assert again.skipped is False


async def test_sweeper_leaves_seats_reassigned_by_lazy_expiry(
    client: AsyncClient, container: Container, clock: FrozenClock, show: dict[str, Any]
) -> None:
    target = (await seat_ids(client, show["id"]))[0]
    first, second = await new_user(client), await new_user(client)
    stale = (await hold(client, first, show["id"], [target])).json()
    clock.advance(timedelta(seconds=container.settings.hold_ttl_seconds + 1))
    fresh = (await hold(client, second, show["id"], [target])).json()

    await container.sweeper.sweep_once()

    seat = await seat_state(container, target)
    assert (seat.status, seat.current_hold_id) == (SeatStatus.HELD, fresh["id"])
    async with container.sessions() as session:
        old = await session.get(Hold, stale["id"])
    assert old is not None and old.status == HoldStatus.EXPIRED


async def test_one_live_hold_per_user_per_show(
    client: AsyncClient, container: Container, clock: FrozenClock, show: dict[str, Any]
) -> None:
    ids = await seat_ids(client, show["id"])
    user = await new_user(client)
    first = (await hold(client, user, show["id"], [ids[0]])).json()

    second = await hold(client, user, show["id"], [ids[1]])
    assert (second.status_code, second.json()["code"]) == (409, "hold_limit")

    # Once the first has expired it is released in the same transaction.
    clock.advance(timedelta(seconds=container.settings.hold_ttl_seconds + 1))
    third = await hold(client, user, show["id"], [ids[1]])
    assert third.status_code == 201
    async with container.sessions() as session:
        old = await session.get(Hold, first["id"])
    assert old is not None and old.status == HoldStatus.EXPIRED
    assert (await seat_state(container, ids[0])).status == SeatStatus.AVAILABLE


async def test_concurrent_holds_by_one_user_yield_one_hold(
    client: AsyncClient, container: Container, show: dict[str, Any]
) -> None:
    ids = await seat_ids(client, show["id"])
    user = await new_user(client)
    responses = await asyncio.gather(*(hold(client, user, show["id"], [i]) for i in ids[:8]))
    codes = [r.status_code for r in responses]
    assert codes.count(201) == 1
    assert {r.json()["code"] for r in responses if r.status_code == 409} == {"hold_limit"}


async def test_release_frees_seats_and_is_idempotent(
    client: AsyncClient, container: Container, show: dict[str, Any]
) -> None:
    ids = await seat_ids(client, show["id"])
    owner, other = await new_user(client), await new_user(client)
    created = (await hold(client, owner, show["id"], ids[:3])).json()

    assert (
        await client.delete(f"/holds/{created['id']}", headers=other.headers)
    ).status_code == 404
    released = await client.delete(f"/holds/{created['id']}", headers=owner.headers)
    assert (released.status_code, released.json()["status"]) == (200, "released")
    again = await client.delete(f"/holds/{created['id']}", headers=owner.headers)
    assert (again.status_code, again.json()["status"]) == (200, "released")

    states = [(await seat_state(container, i)).status for i in ids[:3]]
    assert states == [SeatStatus.AVAILABLE] * 3
    assert (await hold(client, other, show["id"], ids[:3])).status_code == 201
    # Owner can hold again right away: the released hold no longer counts.
    assert (await hold(client, owner, show["id"], ids[3:5])).status_code == 201


async def test_hold_is_private_to_its_owner(client: AsyncClient, show: dict[str, Any]) -> None:
    ids = await seat_ids(client, show["id"])
    owner, other = await new_user(client), await new_user(client)
    created = (await hold(client, owner, show["id"], ids[:1])).json()
    assert (await client.get(f"/holds/{created['id']}", headers=other.headers)).status_code == 404
    mine = await client.get(f"/holds/{created['id']}", headers=owner.headers)
    assert mine.json()["total_paise"] == 250_000


async def test_hold_with_idempotency_key_replays(client: AsyncClient, show: dict[str, Any]) -> None:
    ids = await seat_ids(client, show["id"])
    user = await new_user(client)
    key = {"Idempotency-Key": "hold-attempt-1"}
    first = await hold(client, user, show["id"], ids[:2], **key)
    replay = await hold(client, user, show["id"], ids[:2], **key)
    assert first.status_code == replay.status_code == 201
    assert first.json() == replay.json()

    other_body = await hold(client, user, show["id"], ids[2:4], **key)
    assert (other_body.status_code, other_body.json()["code"]) == (422, "idempotency_key_reused")


async def test_seat_map_reflects_holds(client: AsyncClient, show: dict[str, Any]) -> None:
    ids = await seat_ids(client, show["id"])
    before = (await client.get(f"/shows/{show['id']}/seats")).json()
    await hold(client, await new_user(client), show["id"], ids[:2])
    after = (await client.get(f"/shows/{show['id']}/seats")).json()

    states = {s["id"]: s["status"] for s in after["seats"]}
    assert states[ids[0]] == states[ids[1]] == "held"
    assert after["version"] > before["version"]
    assert (await client.get("/shows/999999999/seats")).status_code == 404
    summary = (await client.get(f"/shows/{show['id']}")).json()
    assert summary["seats_available"] == summary["seats_total"] - 2


async def test_unauthenticated_hold_is_401(client: AsyncClient, show: dict[str, Any]) -> None:
    ids = await seat_ids(client, show["id"])
    response = await client.post(f"/shows/{show['id']}/holds", json={"seat_ids": ids[:1]})
    assert response.status_code == 401


# Test 15: validation, with the documented problem codes.
async def test_hold_validation_problem_codes(
    client: AsyncClient,
    container: Container,
    clock: FrozenClock,
    admin: TestUser,
    show: dict[str, Any],
) -> None:
    ids = await seat_ids(client, show["id"])
    other_show = await create_show(client, admin, clock.now(), ROWS)
    foreign = (await seat_ids(client, other_show["id"]))[0]
    user = await new_user(client)

    cases: list[tuple[list[int], int, str]] = [
        ([ids[0], foreign], 422, "validation_error"),
        ([ids[0], ids[0]], 422, "validation_error"),
        (ids[:11], 422, "validation_error"),
        ([], 422, "validation_error"),
        ([987654321], 422, "validation_error"),
    ]
    for seats, status, code in cases:
        response = await hold(client, user, show["id"], seats)
        assert (response.status_code, response.json()["code"]) == (status, code), seats

    past = await create_show(client, admin, clock.now(), ROWS, days_ahead=1)
    clock.advance(timedelta(days=2))
    # Access tokens are 15-minute; log in again after the jump.
    user, admin = await new_user(client), await new_admin(client, container)
    past_seat = (await seat_ids(client, past["id"]))[0]
    response = await hold(client, user, past["id"], [past_seat])
    assert (response.status_code, response.json()["code"]) == (409, "show_not_bookable")

    cancelled = await create_show(client, admin, clock.now(), ROWS)
    async with container.sessions.begin() as session:
        await session.execute(
            update(Show).where(Show.id == cancelled["id"]).values(status=ShowStatus.CANCELLED)
        )
    cancelled_seat = (await seat_ids(client, cancelled["id"]))[0]
    response = await hold(client, user, cancelled["id"], [cancelled_seat])
    assert (response.status_code, response.json()["code"]) == (409, "show_not_bookable")

    missing = await hold(client, user, 987654321, [ids[0]])
    assert missing.status_code == 404


async def test_seat_conflict_body_matches_documented_shape(
    client: AsyncClient, show: dict[str, Any]
) -> None:
    ids = await seat_ids(client, show["id"])
    await hold(client, await new_user(client), show["id"], ids[:1])
    response = await hold(client, await new_user(client), show["id"], ids[:1])

    assert response.status_code == 409
    assert response.headers["content-type"] == "application/problem+json"
    body = response.json()
    assert body == {
        "type": "/problems/seat_conflict",
        "title": "Seats unavailable",
        "status": 409,
        "detail": body["detail"],
        "code": "seat_conflict",
        "request_id": response.headers["X-Request-ID"],
        "conflicting_seat_ids": [ids[0]],
    }
    assert isinstance(body["detail"], str) and body["detail"]
