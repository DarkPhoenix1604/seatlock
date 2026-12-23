import json
import logging
from datetime import UTC, datetime, timedelta

import pytest
from httpx import ASGITransport, AsyncClient

from seatlock.config import Settings, normalize_database_url
from seatlock.core.clock import FrozenClock, SystemClock
from seatlock.core.logging import JsonFormatter
from seatlock.main import create_app

UNREACHABLE_REDIS = "redis://127.0.0.1:1/0"
UNREACHABLE_DB = "postgresql+asyncpg://x:x@127.0.0.1:1/x"


async def get_ready(settings: Settings) -> tuple[int, dict[str, str]]:
    app = create_app(settings)
    async with (
        app.router.lifespan_context(app),
        AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client,
    ):
        response = await client.get("/health/ready")
    return response.status_code, response.json()


async def test_live_touches_no_dependency(settings: Settings) -> None:
    broken = settings.model_copy(
        update={"database_url": UNREACHABLE_DB, "redis_url": UNREACHABLE_REDIS}
    )
    app = create_app(broken)
    async with (
        app.router.lifespan_context(app),
        AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client,
    ):
        response = await client.get("/health/live")
    assert (response.status_code, response.json()) == (200, {"status": "ok", "release": None})


async def test_live_names_the_release_the_host_deployed(
    settings: Settings, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Render's variable, so the deploy pipeline can wait for its own commit.
    monkeypatch.setenv("RENDER_GIT_COMMIT", "0b9aed2c0ffee")
    deployed = Settings(**{**settings.model_dump(exclude={"release"}), "_env_file": None})
    assert deployed.release == "0b9aed2c0ffee"
    app = create_app(deployed)
    async with (
        app.router.lifespan_context(app),
        AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client,
    ):
        response = await client.get("/health/live")
    assert response.json() == {"status": "ok", "release": "0b9aed2c0ffee"}


async def test_ready_reports_dependencies_and_schema(client: AsyncClient) -> None:
    response = await client.get("/health/ready")
    assert response.status_code == 200
    body = response.json()
    assert (body["status"], body["database"], body["redis"]) == ("ok", "ok", "ok")
    assert body["schema"] == "current"
    assert body["revision"] == body["head"]
    assert (await client.get("/health")).json() == body


async def test_ready_is_degraded_but_serving_without_redis(settings: Settings) -> None:
    status, body = await get_ready(settings.model_copy(update={"redis_url": UNREACHABLE_REDIS}))
    assert (status, body["status"], body["redis"]) == (200, "degraded", "down")


async def test_ready_fails_without_database(settings: Settings) -> None:
    status, body = await get_ready(settings.model_copy(update={"database_url": UNREACHABLE_DB}))
    assert (status, body["status"], body["database"]) == (503, "down", "down")


async def test_ready_fails_when_schema_is_behind(
    settings: Settings, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr("seatlock.container.head_revision", lambda: "a_newer_revision")
    status, body = await get_ready(settings)
    assert (status, body["status"], body["schema"]) == (503, "down", "behind")


async def test_request_id_is_echoed_or_replaced(client: AsyncClient) -> None:
    kept = await client.get("/health/live", headers={"X-Request-ID": "trace-123"})
    assert kept.headers["X-Request-ID"] == "trace-123"

    replaced = await client.get("/health/live", headers={"X-Request-ID": 'bad id "quoted"'})
    assert len(replaced.headers["X-Request-ID"]) == 32


async def test_unknown_route_is_problem_json(client: AsyncClient) -> None:
    response = await client.get("/nope")
    assert response.status_code == 404
    assert response.headers["content-type"] == "application/problem+json"
    body = response.json()
    assert body["type"] == "/problems/not_found"
    assert body["code"] == "not_found"
    assert body["status"] == 404
    assert body["request_id"] == response.headers["X-Request-ID"]


async def test_cors_allows_only_listed_origins(client: AsyncClient) -> None:
    preflight = {
        "Access-Control-Request-Method": "POST",
        "Access-Control-Request-Headers": "authorization,idempotency-key,content-type",
    }
    allowed = await client.options(
        "/health/live", headers={"Origin": "http://localhost:3000", **preflight}
    )
    assert allowed.status_code == 200
    assert allowed.headers["access-control-allow-origin"] == "http://localhost:3000"
    assert "access-control-allow-credentials" not in allowed.headers

    denied = await client.options(
        "/health/live", headers={"Origin": "https://evil.example", **preflight}
    )
    assert "access-control-allow-origin" not in denied.headers


async def test_http_metrics_are_labelled_by_route(client: AsyncClient) -> None:
    await client.get("/health/live")
    text = (await client.get("/metrics")).text
    assert 'http_requests_total{method="GET",route="/health/live",status="200"}' in text


def test_json_log_line_has_message_and_extra_fields() -> None:
    record = logging.makeLogRecord({"name": "x", "levelname": "INFO", "msg": "hi", "latency_ms": 3})
    line = json.loads(JsonFormatter().format(record))
    assert line["message"] == "hi"
    assert line["latency_ms"] == 3
    assert "request_id" in line


def test_clocks_are_aware_utc() -> None:
    assert SystemClock().now().tzinfo is UTC
    frozen = FrozenClock(datetime(2030, 1, 1, tzinfo=UTC))
    frozen.advance(90)
    frozen.advance(timedelta(minutes=1))
    assert frozen.now() == datetime(2030, 1, 1, 0, 2, 30, tzinfo=UTC)
    with pytest.raises(ValueError, match="aware"):
        FrozenClock(datetime(2030, 1, 1))  # noqa: DTZ001 - the point of the test


@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        (
            "postgres://u:p@ep-x.aws.neon.tech/db?sslmode=require&channel_binding=require",
            "postgresql+asyncpg://u:p@ep-x.aws.neon.tech/db?ssl=require",
        ),
        ("postgresql://u:p@h:5432/db", "postgresql+asyncpg://u:p@h:5432/db"),
        ("postgresql://u:p@h/db?sslmode=disable", "postgresql+asyncpg://u:p@h/db"),
        ("postgresql+asyncpg://u:p@h/db", "postgresql+asyncpg://u:p@h/db"),
    ],
)
def test_database_urls_are_normalized_for_asyncpg(raw: str, expected: str) -> None:
    assert normalize_database_url(raw) == expected


def test_transaction_pooler_disables_both_statement_caches(settings: Settings) -> None:
    assert "statement_cache_size" not in settings.db_connect_args
    pooled = settings.model_copy(update={"db_transaction_pooler": True})
    args = pooled.db_connect_args
    assert args["statement_cache_size"] == 0
    assert args["prepared_statement_cache_size"] == 0


def test_cors_origins_parse_from_comma_separated_env(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("CORS_ORIGINS", "https://a.example/, https://b.example")
    parsed = Settings(
        _env_file=None, database_url="x", redis_url="y", jwt_secret="j", qr_signing_secret="q"
    )
    assert parsed.cors_origins == ["https://a.example", "https://b.example"]
