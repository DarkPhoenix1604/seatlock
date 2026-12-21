from datetime import timedelta

import pytest
from httpx import AsyncClient
from sqlalchemy import func, select

from seatlock import cli
from seatlock.container import Container
from seatlock.core.clock import FrozenClock
from seatlock.models import Hold, HoldStatus, Role, Seat, SeatStatus, Show
from seatlock.services.seed import DEMO_SHOWS, SeedAccounts
from tests.helpers import login, new_user, register, show_body, unique_email


async def test_make_admin_cli_promotes_and_only_then_admin_routes_work(
    client: AsyncClient, clock: FrozenClock, monkeypatch: pytest.MonkeyPatch, settings: object
) -> None:
    email = unique_email()
    await register(client, email, role="admin")
    before = await login(client, email)
    body = show_body(clock.now() + timedelta(days=5))
    assert (await client.post("/admin/shows", json=body, headers=before.headers)).status_code == 403

    monkeypatch.setattr(cli, "get_settings", lambda: settings)
    assert await cli._set_role(email, Role.ADMIN) == 0
    after = await login(client, email)
    assert (await client.post("/admin/shows", json=body, headers=after.headers)).status_code == 201

    assert await cli._set_role(unique_email(), Role.ADMIN) == 1


def test_cli_rejects_unknown_commands() -> None:
    with pytest.raises(SystemExit):
        cli.main(["promote-everyone"])


async def test_seed_is_idempotent_and_refreshes_stale_shows(
    client: AsyncClient, container: Container, clock: FrozenClock
) -> None:
    accounts = SeedAccounts(
        unique_email("admin"), "admin-password", unique_email("demo"), "demo-password"
    )
    first = await container.seed.run(accounts)
    second = await container.seed.run(accounts)
    assert first.users_created == 2
    assert second.users_created == 0
    assert second.shows_created == 0

    slugs = [d.slug for d in DEMO_SHOWS]
    async with container.sessions() as session:
        shows = (await session.execute(select(Show).where(Show.slug.in_(slugs)))).scalars().all()
        seat_counts = dict(
            (
                await session.execute(
                    select(Seat.show_id, func.count())
                    .where(Seat.show_id.in_([s.id for s in shows]))
                    .group_by(Seat.show_id)
                )
            ).all()
        )
    assert len(shows) == 3
    assert len(set(seat_counts.values())) == 3  # three different seat maps
    assert all(s.starts_at > clock.now() for s in shows)

    demo = await login_demo(client, accounts)
    me = (await client.get("/auth/me", headers=demo)).json()
    assert me["role"] == "user"
    admin = await login_as(client, accounts.admin_email, accounts.admin_password)
    assert (await client.get("/admin/shows", headers=admin)).status_code == 200

    # A buyer holds a seat, then the show date passes.
    buyer = await new_user(client)
    stadium = next(s for s in shows if s.slug == DEMO_SHOWS[0].slug)
    async with container.sessions.begin() as session:
        seat = (
            await session.execute(select(Seat).where(Seat.show_id == stadium.id).limit(1))
        ).scalar_one()
        hold = Hold(
            user_id=buyer.id,
            show_id=stadium.id,
            status=HoldStatus.ACTIVE,
            expires_at=clock.now() + timedelta(minutes=5),
            created_at=clock.now(),
        )
        session.add(hold)
        await session.flush()
        seat.status, seat.current_hold_id = SeatStatus.HELD, hold.id
    clock.advance(timedelta(days=8))

    third = await container.seed.run(accounts)
    assert third.shows_reset >= 1
    async with container.sessions() as session:
        refreshed = await session.get(Show, stadium.id)
        held = await session.scalar(
            select(func.count()).where(
                Seat.show_id == stadium.id, Seat.status != SeatStatus.AVAILABLE
            )
        )
        old_hold = await session.get(Hold, hold.id)
    assert refreshed is not None and refreshed.starts_at > clock.now()
    assert held == 0
    assert old_hold is not None and old_hold.status == HoldStatus.EXPIRED


async def test_seed_rotates_passwords_and_demotes_a_promoted_demo_user(
    client: AsyncClient, container: Container
) -> None:
    accounts = SeedAccounts(
        unique_email("admin"), "admin-password", unique_email("demo"), "demo-password"
    )
    await container.seed.run(accounts)
    await container.auth.set_role(accounts.demo_email, Role.ADMIN)
    rotated = SeedAccounts(
        accounts.admin_email, "new-admin-password", accounts.demo_email, "demo-password"
    )
    await container.seed.run(rotated)

    demo = await login_demo(client, accounts)
    assert (await client.get("/auth/me", headers=demo)).json()["role"] == "user"
    old = await client.post(
        "/auth/login", json={"email": accounts.admin_email, "password": "admin-password"}
    )
    assert old.status_code == 401
    assert await login_as(client, accounts.admin_email, "new-admin-password")


async def login_demo(client: AsyncClient, accounts: SeedAccounts) -> dict[str, str]:
    return await login_as(client, accounts.demo_email, accounts.demo_password)


async def login_as(client: AsyncClient, email: str, password: str) -> dict[str, str]:
    response = await client.post("/auth/login", json={"email": email, "password": password})
    assert response.status_code == 200, response.text
    return {"Authorization": f"Bearer {response.json()['access_token']}"}
