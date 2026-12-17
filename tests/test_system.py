import json
import logging

import pytest
from httpx import ASGITransport, AsyncClient
from pydantic import ValidationError

from seatlock.config import Settings
from seatlock.core.logging import JsonFormatter
from seatlock.main import create_app

UNREACHABLE_REDIS = "redis://127.0.0.1:1/0"
UNREACHABLE_DB = "postgresql+asyncpg://x:x@127.0.0.1:1/x"


async def get_health(settings: Settings) -> tuple[int, dict[str, str]]:
    app = create_app(settings)
    async with (
        app.router.lifespan_context(app),
        AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client,
    ):
        response = await client.get("/health")
    return response.status_code, response.json()


async def test_health_reports_both_dependencies(client: AsyncClient) -> None:
    response = await client.get("/health")
    assert response.status_code == 200
    assert response.json() == {"status": "ok", "database": "ok", "redis": "ok"}


async def test_health_is_degraded_but_serving_without_redis(settings: Settings) -> None:
    status, body = await get_health(settings.model_copy(update={"redis_url": UNREACHABLE_REDIS}))
    assert (status, body["status"], body["redis"]) == (200, "degraded", "down")


async def test_health_fails_without_database(settings: Settings) -> None:
    status, body = await get_health(settings.model_copy(update={"database_url": UNREACHABLE_DB}))
    assert (status, body["status"], body["database"]) == (503, "down", "down")


async def test_request_id_is_echoed_or_replaced(client: AsyncClient) -> None:
    kept = await client.get("/health", headers={"X-Request-ID": "trace-123"})
    assert kept.headers["X-Request-ID"] == "trace-123"

    replaced = await client.get("/health", headers={"X-Request-ID": 'bad id "quoted"'})
    assert len(replaced.headers["X-Request-ID"]) == 32


async def test_unknown_route_is_problem_json(client: AsyncClient) -> None:
    response = await client.get("/nope")
    assert response.status_code == 404
    assert response.headers["content-type"] == "application/problem+json"
    body = response.json()
    assert body["status"] == 404
    assert body["instance"] == "/nope"
    assert body["request_id"] == response.headers["X-Request-ID"]


async def test_http_metrics_are_labelled_by_route(client: AsyncClient) -> None:
    await client.get("/health")
    text = (await client.get("/metrics")).text
    assert 'http_requests_total{method="GET",route="/health",status="200"}' in text
    assert 'http_request_duration_seconds_bucket{le="0.1",method="GET",route="/health"}' in text


def test_json_log_line_has_message_and_extra_fields() -> None:
    record = logging.makeLogRecord({"name": "x", "levelname": "INFO", "msg": "hi", "latency_ms": 3})
    line = json.loads(JsonFormatter().format(record))
    assert line["message"] == "hi"
    assert line["latency_ms"] == 3
    assert "request_id" in line


@pytest.mark.parametrize(
    ("override", "message"),
    [
        ({"razorpay_key_id": "rzp_live_x", "razorpay_key_secret": "s"}, "only Razorpay test keys"),
        ({"razorpay_key_id": "rzp_test_x"}, "or neither"),
        (
            {"environment": "production", "jwt_secret": "change-me-" + "x" * 32},
            "JWT_SECRET still has its placeholder",
        ),
    ],
)
def test_unsafe_settings_are_rejected(
    settings: Settings, override: dict[str, str], message: str
) -> None:
    values = settings.model_dump() | override
    with pytest.raises(ValidationError, match=message):
        Settings(_env_file=None, **values)
