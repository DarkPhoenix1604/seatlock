from datetime import timedelta
from typing import Any

import pytest
from httpx import ASGITransport, AsyncClient
from prometheus_client import REGISTRY

from seatlock.config import Settings
from seatlock.container import Container, create_redis
from seatlock.core.clock import FrozenClock
from seatlock.core.errors import RateLimitedError
from seatlock.core.redis_guard import RedisGuard
from seatlock.main import create_app
from seatlock.services.ratelimit import LocalBuckets, RateLimiter
from tests.helpers import (
    PASSWORD,
    create_show,
    hold,
    new_admin,
    new_user,
    register,
    seat_ids,
    unique_email,
)


def sample(name: str, labels: dict[str, str]) -> float:
    return REGISTRY.get_sample_value(name, labels) or 0.0


async def test_hold_creation_is_rate_limited_per_user(
    client: AsyncClient, container: Container, clock: FrozenClock, monkeypatch: pytest.MonkeyPatch
) -> None:
    admin = await new_admin(client, container)
    show = await create_show(client, admin, clock.now())
    ids = await seat_ids(client, show["id"])
    user, other = await new_user(client), await new_user(client)
    monkeypatch.setattr(container.settings, "hold_rate_limit_per_minute", 3)

    codes = [(await hold(client, user, show["id"], [ids[0]])).status_code for _ in range(3)]
    assert codes[0] == 201 and set(codes[1:]) == {409}
    limited = await hold(client, user, show["id"], [ids[1]])
    assert (limited.status_code, limited.json()["code"]) == (429, "rate_limited")
    assert int(limited.headers["Retry-After"]) == 20  # 3/min refills one token per 20 s
    # Another user has their own bucket.
    assert (await hold(client, other, show["id"], [ids[2]])).status_code == 201

    clock.advance(timedelta(seconds=20))
    user_again = await new_user(client)  # tokens expired with the clock jump? no: 15 min
    assert (
        await hold(client, user, show["id"], [ids[3]])
    ).status_code == 409  # hold_limit, not 429
    assert user_again


async def test_login_and_register_are_rate_limited_per_ip(
    settings: Settings, app: Any, monkeypatch: pytest.MonkeyPatch, container: Container
) -> None:
    monkeypatch.setattr(container.settings, "auth_rate_limit_per_minute", 2)
    transport = ASGITransport(app=app, client=("203.0.113.7", 40000))
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        email = unique_email()
        assert (
            await client.post("/auth/register", json={"email": email, "password": PASSWORD})
        ).status_code == 201
        assert (
            await client.post("/auth/login", json={"email": email, "password": PASSWORD})
        ).status_code == 200
        limited = await client.post("/auth/login", json={"email": email, "password": PASSWORD})
        assert (limited.status_code, limited.json()["code"]) == (429, "rate_limited")
        assert "Retry-After" in limited.headers


async def test_rate_limiter_fails_open_to_a_local_bucket(clock: FrozenClock) -> None:
    unreachable = create_redis("redis://127.0.0.1:1/0")
    limiter = RateLimiter(RedisGuard(unreachable), clock)
    before = sample("redis_errors_total", {"component": "rate_limiter"})
    await limiter.check("test", "subject", per_minute=2)
    await limiter.check("test", "subject", per_minute=2)
    with pytest.raises(RateLimitedError):
        await limiter.check("test", "subject", per_minute=2)
    assert sample("redis_errors_total", {"component": "rate_limiter"}) > before
    await unreachable.aclose()


def test_local_buckets_refill_and_stay_bounded() -> None:
    buckets = LocalBuckets(max_keys=2)
    rate = 60 / 60_000
    assert buckets.take("a", 1, rate, 0) == (True, 0)
    allowed, wait = buckets.take("a", 1, rate, 10)
    assert (allowed, wait) == (False, 990)
    assert buckets.take("a", 1, rate, 1_000)[0]
    buckets.take("b", 1, rate, 0)
    buckets.take("c", 1, rate, 0)  # evicts rather than growing
    assert len(buckets._buckets) <= 2


async def test_seat_map_is_cached_and_invalidated_on_change(
    client: AsyncClient, container: Container, clock: FrozenClock
) -> None:
    admin = await new_admin(client, container)
    show = await create_show(client, admin, clock.now())
    labels = {"cache": "seat_map"}
    misses, hits = sample("cache_misses_total", labels), sample("cache_hits_total", labels)

    first = (await client.get(f"/shows/{show['id']}/seats")).json()
    second = (await client.get(f"/shows/{show['id']}/seats")).json()
    assert first == second
    assert sample("cache_misses_total", labels) == misses + 1
    assert sample("cache_hits_total", labels) == hits + 1

    target = first["seats"][0]["id"]
    await hold(client, await new_user(client), show["id"], [target])
    fresh = (await client.get(f"/shows/{show['id']}/seats")).json()
    assert next(s for s in fresh["seats"] if s["id"] == target)["status"] == "held"

    # A cached map still applies lazy expiry at read time.
    await client.get(f"/shows/{show['id']}/seats")  # cache it with the seat held
    clock.advance(timedelta(seconds=container.settings.hold_ttl_seconds + 1))
    expired = (await client.get(f"/shows/{show['id']}/seats")).json()
    assert next(s for s in expired["seats"] if s["id"] == target)["status"] == "available"


async def test_hold_mirror_lives_in_redis_with_ttl(
    client: AsyncClient, container: Container, clock: FrozenClock
) -> None:
    admin = await new_admin(client, container)
    show = await create_show(client, admin, clock.now())
    ids = await seat_ids(client, show["id"])
    user = await new_user(client)
    created = (await hold(client, user, show["id"], ids[:1])).json()
    key = f"hold:{created['id']}"
    ttl = await container.redis.ttl(key)
    assert 0 < ttl <= container.settings.hold_ttl_seconds
    await client.delete(f"/holds/{created['id']}", headers=user.headers)
    assert await container.redis.exists(key) == 0


async def test_stats_are_public_and_cached(client: AsyncClient, container: Container) -> None:
    await container.redis.delete("stats:v1")
    body = (await client.get("/stats")).json()
    assert set(body) == {"shows", "seats_sold", "holds_active"}
    assert all(isinstance(v, int) and v >= 0 for v in body.values())
    assert await container.redis.ttl("stats:v1") > 0


# Test 18 (metrics part): production keeps /metrics behind a bearer token.
async def test_metrics_require_the_token_in_production(settings: Settings) -> None:
    values = settings.model_dump() | {"app_env": "production", "metrics_token": "m" * 40}
    values |= {k: v.get_secret_value() for k, v in values.items() if hasattr(v, "get_secret_value")}
    app = create_app(Settings(_env_file=None, **values))
    async with (
        app.router.lifespan_context(app),
        AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client,
    ):
        assert (await client.get("/metrics")).status_code == 401
        wrong = await client.get("/metrics", headers={"Authorization": "Bearer nope"})
        assert (wrong.status_code, wrong.json()["code"]) == (401, "unauthorized")
        ok = await client.get("/metrics", headers={"Authorization": f"Bearer {'m' * 40}"})
        assert ok.status_code == 200
        assert "holds_created_total" in ok.text
        assert (await client.get("/health/live")).status_code == 200


async def test_metrics_are_open_locally(client: AsyncClient) -> None:
    response = await client.get("/metrics")
    assert response.status_code == 200
    # Bounded cardinality: no per-user/show/seat labels anywhere.
    for forbidden in ("user_id=", "show_id=", "seat_id="):
        assert forbidden not in response.text


async def test_register_helper_still_works(client: AsyncClient) -> None:
    assert (await register(client))["role"] == "user"
