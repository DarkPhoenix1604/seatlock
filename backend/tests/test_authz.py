"""Test 9: authorization and RBAC, end to end."""

from datetime import timedelta

import pytest
from httpx import AsyncClient

from seatlock import cli
from seatlock.config import Settings
from seatlock.container import Container
from seatlock.core.clock import FrozenClock
from seatlock.models import Role
from seatlock.payments.fake import FakeGateway
from tests.helpers import (
    create_show,
    login,
    new_admin,
    new_user,
    register,
    seat_ids,
    show_body,
    unique_email,
)
from tests.payments import checkout


async def test_authz_and_rbac(
    client: AsyncClient,
    container: Container,
    clock: FrozenClock,
    settings: Settings,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    gateway = container.gateway
    assert isinstance(gateway, FakeGateway)
    admin = await new_admin(client, container)
    show = await create_show(client, admin, clock.now())
    ids = await seat_ids(client, show["id"])

    # User B can neither read nor cancel user A's order.
    alice, bob = await new_user(client), await new_user(client)
    order = await checkout(client, gateway, alice, show["id"], ids[:1])
    assert (await client.get(f"/orders/{order['id']}", headers=bob.headers)).status_code == 404
    assert (
        await client.post(f"/orders/{order['id']}/cancel", headers=bob.headers)
    ).status_code == 404
    assert (
        await client.delete(f"/holds/{order['hold_id']}", headers=bob.headers)
    ).status_code == 404

    # Non-admins cannot create shows; anonymous callers cannot hold.
    body = show_body(clock.now() + timedelta(days=9))
    assert (await client.post("/admin/shows", json=body, headers=bob.headers)).status_code == 403
    anon = await client.post(f"/shows/{show['id']}/holds", json={"seat_ids": ids[1:2]})
    assert anon.status_code == 401

    # Self-promotion through registration is ignored.
    email = unique_email()
    created = await register(client, email, role="admin")
    assert created["role"] == "user"
    sneaky = await login(client, email)
    assert (await client.post("/admin/shows", json=body, headers=sneaky.headers)).status_code == 403

    # Only the operator CLI promotes, and only then do admin routes work.
    monkeypatch.setattr(cli, "get_settings", lambda: settings)
    assert await cli._set_role(email, Role.ADMIN) == 0
    promoted = await login(client, email)
    assert (
        await client.post("/admin/shows", json=body, headers=promoted.headers)
    ).status_code == 201
