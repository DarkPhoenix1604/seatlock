"""Test 14: with Redis stopped, holds and payments still work; reads use Postgres."""

from collections.abc import AsyncIterator
from typing import Any

import pytest
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient
from prometheus_client import REGISTRY
from testcontainers.core.container import DockerContainer
from testcontainers.core.wait_strategies import LogMessageWaitStrategy

from seatlock.config import Settings
from seatlock.container import Container
from seatlock.core.clock import FrozenClock
from seatlock.main import create_app
from seatlock.payments.fake import FakeGateway
from tests.helpers import create_show, hold, new_admin, new_user, seat_ids
from tests.payments import checkout, deliver, intent_object, stripe_event


def redis_errors(component: str) -> float:
    return REGISTRY.get_sample_value("redis_errors_total", {"component": component}) or 0.0


@pytest.fixture
async def doomed_redis() -> AsyncIterator[DockerContainer]:
    redis = (
        DockerContainer("redis:7")
        .with_command("redis-server --save '' --appendonly no")
        .with_exposed_ports(6379)
        .waiting_for(LogMessageWaitStrategy("Ready to accept connections"))
    )
    redis.start()
    try:
        yield redis
    finally:
        redis.stop()


@pytest.fixture
async def stack(
    settings: Settings, clock: FrozenClock, doomed_redis: DockerContainer
) -> AsyncIterator[tuple[FastAPI, AsyncClient]]:
    host, port = doomed_redis.get_container_host_ip(), doomed_redis.get_exposed_port(6379)
    app = create_app(
        settings.model_copy(update={"redis_url": f"redis://{host}:{port}/0"}), clock=clock
    )
    async with app.router.lifespan_context(app):
        transport = ASGITransport(app=app, raise_app_exceptions=False)
        async with AsyncClient(transport=transport, base_url="http://test") as client:
            yield app, client


async def test_everything_keeps_working_when_redis_stops(
    stack: tuple[FastAPI, AsyncClient], doomed_redis: DockerContainer, clock: FrozenClock
) -> None:
    app, client = stack
    container: Container = app.state.container
    gateway = container.gateway
    assert isinstance(gateway, FakeGateway)
    admin = await new_admin(client, container)
    show: dict[str, Any] = await create_show(client, admin, clock.now())
    ids = await seat_ids(client, show["id"])  # warms the cache while Redis is up
    assert (await client.get("/health/ready")).json()["status"] == "ok"

    doomed_redis.get_wrapped_container().stop(timeout=1)
    cache_errors, limiter_errors = redis_errors("cache"), redis_errors("rate_limiter")

    # Reads fall back to Postgres and still see fresh state.
    buyer = await new_user(client)  # login: the rate limiter fails open
    assert (await hold(client, buyer, show["id"], ids[:1])).status_code == 201
    seat_map = await client.get(f"/shows/{show['id']}/seats")
    assert seat_map.status_code == 200
    assert next(s for s in seat_map.json()["seats"] if s["id"] == ids[0])["status"] == "held"

    # Payments: order, webhook, ticket. No 5xx anywhere.
    order = await checkout(client, gateway, await new_user(client), show["id"], ids[1:3])
    paid = await deliver(client, stripe_event("payment_intent.succeeded", intent_object(order)))
    assert paid.status_code == 200
    polled = await client.get(f"/orders/{order['id']}", headers=(await new_user(client)).headers)
    assert polled.status_code == 404  # still owner-only, of course
    assert (await client.get("/stats")).status_code == 200

    ready = await client.get("/health/ready")
    assert ready.status_code == 200
    assert (ready.json()["status"], ready.json()["redis"]) == ("degraded", "down")
    assert redis_errors("cache") > cache_errors
    assert redis_errors("rate_limiter") > limiter_errors
