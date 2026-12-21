from datetime import timedelta

import pytest
from httpx import AsyncClient
from sqlalchemy import select

from seatlock.container import Container
from seatlock.core.clock import FrozenClock
from seatlock.models import RefreshToken
from tests.helpers import PASSWORD, login, new_user, register, unique_email


async def test_register_lowercases_email_and_hides_password(client: AsyncClient) -> None:
    email = unique_email("Mixed").upper()
    body = await register(client, email)
    assert body["email"] == email.lower()
    assert body["role"] == "user"
    assert "password" not in body and "password_hash" not in body


async def test_duplicate_email_is_409(client: AsyncClient) -> None:
    email = unique_email()
    await register(client, email)
    response = await client.post(
        "/auth/register", json={"email": email.upper(), "password": PASSWORD}
    )
    assert (response.status_code, response.json()["code"]) == (409, "email_taken")


@pytest.mark.parametrize("password", ["short", "x" * 73, "é" * 37])
async def test_password_must_be_8_to_72_bytes(client: AsyncClient, password: str) -> None:
    response = await client.post(
        "/auth/register", json={"email": unique_email(), "password": password}
    )
    assert (response.status_code, response.json()["code"]) == (422, "validation_error")


async def test_login_rejects_wrong_password_and_unknown_email(client: AsyncClient) -> None:
    email = unique_email()
    await register(client, email)
    for creds in (
        {"email": email, "password": "wrong-password"},
        {"email": unique_email(), "password": PASSWORD},
    ):
        response = await client.post("/auth/login", json=creds)
        assert response.status_code == 401
        assert response.headers["WWW-Authenticate"] == "Bearer"


async def test_login_returns_tokens_in_body_and_sets_no_cookie(client: AsyncClient) -> None:
    email = unique_email()
    await register(client, email)
    response = await client.post("/auth/login", json={"email": email, "password": PASSWORD})
    body = response.json()
    assert set(body) >= {"access_token", "refresh_token", "expires_in"}
    assert body["expires_in"] == 900
    assert "set-cookie" not in response.headers


async def test_me_requires_a_valid_token(client: AsyncClient) -> None:
    assert (await client.get("/auth/me")).status_code == 401
    bad = await client.get("/auth/me", headers={"Authorization": "Bearer not-a-jwt"})
    assert (bad.status_code, bad.json()["code"]) == (401, "unauthorized")


async def test_access_token_expires_by_the_app_clock(
    client: AsyncClient, clock: FrozenClock
) -> None:
    user = await new_user(client)
    assert (await client.get("/auth/me", headers=user.headers)).status_code == 200
    clock.advance(timedelta(minutes=16))
    assert (await client.get("/auth/me", headers=user.headers)).status_code == 401


# Test 11: refresh rotation with reuse detection.
async def test_refresh_rotates_and_reuse_revokes_the_family(
    client: AsyncClient, container: Container
) -> None:
    user = await new_user(client)

    first = await client.post("/auth/refresh", json={"refresh_token": user.refresh_token})
    assert first.status_code == 200
    pair = first.json()
    assert pair["refresh_token"] != user.refresh_token
    assert pair["access_token"] != user.access_token

    # The old token was rotated out; presenting it again is a replay.
    replay = await client.post("/auth/refresh", json={"refresh_token": user.refresh_token})
    assert replay.status_code == 401

    # ...which killed the whole family, including the newest token.
    after = await client.post("/auth/refresh", json={"refresh_token": pair["refresh_token"]})
    assert after.status_code == 401

    async with container.sessions() as session:
        rows = (
            (await session.execute(select(RefreshToken).where(RefreshToken.user_id == user.id)))
            .scalars()
            .all()
        )
    assert len(rows) == 2
    assert all(row.revoked_at is not None for row in rows)
    old = next(r for r in rows if r.replaced_by_id is not None)
    assert old.replaced_by_id == next(r.id for r in rows if r.replaced_by_id is None)
    assert len({row.family_id for row in rows}) == 1
    # Only hashes are stored, never the token itself.
    assert all(row.token_hash != user.refresh_token for row in rows)


async def test_logout_revokes_the_family(client: AsyncClient) -> None:
    user = await new_user(client)
    rotated = (
        await client.post("/auth/refresh", json={"refresh_token": user.refresh_token})
    ).json()

    response = await client.post("/auth/logout", json={"refresh_token": rotated["refresh_token"]})
    assert response.status_code == 204
    again = await client.post("/auth/refresh", json={"refresh_token": rotated["refresh_token"]})
    assert again.status_code == 401
    # Logging out twice, or with a token we never issued, is harmless.
    assert (await client.post("/auth/logout", json={"refresh_token": "nope"})).status_code == 204


async def test_other_families_survive_a_reuse(client: AsyncClient) -> None:
    user = await new_user(client)
    second_device = await login(client, user.email)
    await client.post("/auth/refresh", json={"refresh_token": user.refresh_token})
    await client.post("/auth/refresh", json={"refresh_token": user.refresh_token})  # replay

    ok = await client.post("/auth/refresh", json={"refresh_token": second_device.refresh_token})
    assert ok.status_code == 200


async def test_expired_refresh_token_is_rejected(client: AsyncClient, clock: FrozenClock) -> None:
    user = await new_user(client)
    clock.advance(timedelta(days=15))
    response = await client.post("/auth/refresh", json={"refresh_token": user.refresh_token})
    assert response.status_code == 401


async def test_unknown_refresh_token_is_rejected(client: AsyncClient) -> None:
    response = await client.post("/auth/refresh", json={"refresh_token": "never-issued"})
    assert response.status_code == 401
