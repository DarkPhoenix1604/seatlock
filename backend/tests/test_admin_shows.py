from datetime import timedelta

from httpx import AsyncClient
from sqlalchemy import func, select

from seatlock.container import Container
from seatlock.core.clock import FrozenClock
from seatlock.models import Role, Seat
from tests.helpers import create_show, new_admin, new_user, register, show_body, unique_email


async def test_admin_creates_show_with_full_seat_map(
    client: AsyncClient, container: Container, clock: FrozenClock
) -> None:
    admin = await new_admin(client, container)
    rows = [
        {"label": "A", "count": 4, "tier": "VIP", "price_paise": 500_000},
        {"label": "B", "count": 6, "tier": "Standard", "price_paise": 120_000},
    ]
    show = await create_show(client, admin, clock.now(), rows)

    assert (show["seats_total"], show["seats_available"]) == (10, 10)
    assert show["min_price_paise"] == 120_000
    assert [(t["tier"], t["seats_total"]) for t in show["tiers"]] == [("VIP", 4), ("Standard", 6)]
    assert show["starts_at"].endswith("Z")  # UTC, ISO 8601
    async with container.sessions() as session:
        count = await session.scalar(select(func.count()).where(Seat.show_id == show["id"]))
    assert count == 10

    public = await client.get(f"/shows/{show['id']}")
    assert public.json()["slug"] == show["slug"]
    by_slug = await client.get(f"/shows/by-slug/{show['slug']}")
    assert by_slug.json()["id"] == show["id"]


async def test_non_admin_gets_403_and_anonymous_gets_401(
    client: AsyncClient, clock: FrozenClock
) -> None:
    user = await new_user(client)
    body = show_body(clock.now() + timedelta(days=3))
    assert (await client.post("/admin/shows", json=body)).status_code == 401
    forbidden = await client.post("/admin/shows", json=body, headers=user.headers)
    assert (forbidden.status_code, forbidden.json()["code"]) == (403, "forbidden")
    assert (await client.get("/admin/shows", headers=user.headers)).status_code == 403


async def test_self_promotion_via_register_is_ignored(
    client: AsyncClient, clock: FrozenClock
) -> None:
    email = unique_email()
    created = await register(client, email, role="admin", is_admin=True)
    assert created["role"] == "user"


async def test_demoted_admin_token_stops_working_immediately(
    client: AsyncClient, container: Container, clock: FrozenClock
) -> None:
    admin = await new_admin(client, container)
    await container.auth.set_role(admin.email, Role.USER)
    # The token still says role=admin, but the role is re-read from the DB.
    response = await client.get("/admin/shows", headers=admin.headers)
    assert response.status_code == 403


async def test_show_validation(
    client: AsyncClient, container: Container, clock: FrozenClock
) -> None:
    admin = await new_admin(client, container)
    future = clock.now() + timedelta(days=3)
    cases = [
        show_body(clock.now() - timedelta(hours=1)),
        show_body(future, rows=[]),
        show_body(future, rows=[{"label": "A", "count": 2, "tier": "x", "price_paise": 0}]),
        show_body(future, rows=[{"label": "A", "count": 2, "tier": "x", "price_paise": 10.5}]),
        show_body(future, rows=[{"label": "A", "count": 1, "tier": "x", "price_paise": 1}] * 2),
        show_body(future.replace(tzinfo=None)),
        show_body(future, unexpected="field"),
    ]
    for body in cases:
        response = await client.post("/admin/shows", json=body, headers=admin.headers)
        assert (response.status_code, response.json()["code"]) == (422, "validation_error"), body


async def test_duplicate_slug_is_409(
    client: AsyncClient, container: Container, clock: FrozenClock
) -> None:
    admin = await new_admin(client, container)
    body = show_body(clock.now() + timedelta(days=3), slug=f"dup-{unique_email()[:8]}")
    assert (await client.post("/admin/shows", json=body, headers=admin.headers)).status_code == 201
    again = await client.post("/admin/shows", json=body, headers=admin.headers)
    assert (again.status_code, again.json()["code"]) == (409, "slug_taken")


async def test_create_show_is_idempotent_with_a_key(
    client: AsyncClient, container: Container, clock: FrozenClock
) -> None:
    admin = await new_admin(client, container)
    body = show_body(clock.now() + timedelta(days=3))
    headers = {**admin.headers, "Idempotency-Key": "create-show-1"}
    first = await client.post("/admin/shows", json=body, headers=headers)
    second = await client.post("/admin/shows", json=body, headers=headers)
    assert first.status_code == second.status_code == 201
    assert first.json() == second.json()

    changed = await client.post("/admin/shows", json={**body, "title": "Other"}, headers=headers)
    assert (changed.status_code, changed.json()["code"]) == (422, "idempotency_key_reused")


async def test_show_lists_are_cursor_paginated(
    client: AsyncClient, container: Container, clock: FrozenClock
) -> None:
    admin = await new_admin(client, container)
    created = [await create_show(client, admin, clock.now(), days_ahead=400 + i) for i in range(3)]

    seen: list[int] = []
    cursor = None
    while True:
        params = {"limit": 2, **({"cursor": cursor} if cursor else {})}
        page = (await client.get("/admin/shows", params=params, headers=admin.headers)).json()
        assert len(page["items"]) <= 2
        seen += [item["id"] for item in page["items"]]
        cursor = page["next_cursor"]
        if cursor is None:
            break
    assert {s["id"] for s in created} <= set(seen)
    assert len(seen) == len(set(seen))

    upcoming = (await client.get("/shows", params={"limit": 100})).json()["items"]
    starts = [item["starts_at"] for item in upcoming]
    assert starts == sorted(starts)

    bad = await client.get("/shows", params={"cursor": "garbage!"})
    assert (bad.status_code, bad.json()["code"]) == (422, "validation_error")
    assert (await client.get("/shows", params={"limit": 101})).status_code == 422


async def test_unknown_show_is_404(client: AsyncClient) -> None:
    assert (await client.get("/shows/999999999")).status_code == 404
    assert (await client.get("/shows/by-slug/no-such-show")).status_code == 404
