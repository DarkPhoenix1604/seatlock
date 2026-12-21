"""Small builders shared by the tests. Every test makes its own users and shows."""

import asyncio
import uuid
from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Any

from httpx import AsyncClient

from seatlock.container import Container
from seatlock.models import Role

PASSWORD = "correct-horse-battery"


@dataclass(frozen=True)
class TestUser:
    __test__ = False  # not a pytest test class

    id: int
    email: str
    access_token: str
    refresh_token: str

    @property
    def headers(self) -> dict[str, str]:
        return {"Authorization": f"Bearer {self.access_token}"}


def unique_email(prefix: str = "user") -> str:
    return f"{prefix}-{uuid.uuid4().hex[:12]}@example.com"


async def register(client: AsyncClient, email: str | None = None, **extra: Any) -> dict[str, Any]:
    response = await client.post(
        "/auth/register", json={"email": email or unique_email(), "password": PASSWORD, **extra}
    )
    assert response.status_code == 201, response.text
    body: dict[str, Any] = response.json()
    return body


async def login(client: AsyncClient, email: str) -> TestUser:
    response = await client.post("/auth/login", json={"email": email, "password": PASSWORD})
    assert response.status_code == 200, response.text
    tokens = response.json()
    me = await client.get("/auth/me", headers={"Authorization": f"Bearer {tokens['access_token']}"})
    return TestUser(me.json()["id"], email, tokens["access_token"], tokens["refresh_token"])


async def new_user(client: AsyncClient, prefix: str = "user") -> TestUser:
    email = unique_email(prefix)
    await register(client, email)
    return await login(client, email)


async def new_admin(client: AsyncClient, container: Container) -> TestUser:
    email = unique_email("admin")
    await register(client, email)
    await container.auth.set_role(email, Role.ADMIN)
    return await login(client, email)


def show_body(
    starts_at: datetime, rows: list[dict[str, Any]] | None = None, **extra: Any
) -> dict[str, Any]:
    return {
        "title": "Test Show",
        "venue": "Test Hall",
        "starts_at": starts_at.isoformat(),
        "rows": rows
        if rows is not None
        else [{"label": "A", "count": 5, "tier": "Gold", "price_paise": 150_000}],
        **extra,
    }


async def create_show(
    client: AsyncClient,
    admin: TestUser,
    now: datetime,
    rows: list[dict[str, Any]] | None = None,
    days_ahead: int = 30,
) -> dict[str, Any]:
    response = await client.post(
        "/admin/shows",
        json=show_body(now + timedelta(days=days_ahead), rows),
        headers=admin.headers,
    )
    assert response.status_code == 201, response.text
    body: dict[str, Any] = response.json()
    return body


async def new_users(client: AsyncClient, count: int, prefix: str = "racer") -> list[TestUser]:
    return list(await asyncio.gather(*(new_user(client, prefix) for _ in range(count))))


async def seat_ids(client: AsyncClient, show_id: int) -> list[int]:
    seat_map = (await client.get(f"/shows/{show_id}/seats")).json()
    return [seat["id"] for seat in seat_map["seats"]]


async def hold(
    client: AsyncClient, user: TestUser, show_id: int, ids: list[int], **headers: str
) -> Any:
    return await client.post(
        f"/shows/{show_id}/holds", json={"seat_ids": ids}, headers={**user.headers, **headers}
    )
