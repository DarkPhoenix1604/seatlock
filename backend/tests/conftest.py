"""Shared fixtures: real Postgres and Redis in containers, never mocks."""

import json
import os
import shutil
import subprocess
from collections.abc import AsyncIterator, Iterator

import pytest
from alembic import command
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient
from testcontainers.community.postgres import PostgresContainer
from testcontainers.core.container import DockerContainer
from testcontainers.core.wait_strategies import LogMessageWaitStrategy

from seatlock.config import Settings
from seatlock.container import Container
from seatlock.core.clock import FrozenClock
from seatlock.main import create_app
from seatlock.migrations_info import alembic_config

TEST_JWT_SECRET = "test-jwt-secret-0123456789abcdef0123"
TEST_QR_SECRET = "test-qr-secret-0123456789abcdef01234"
# Short on purpose: scripts/check_secrets.sh only flags realistic-length values.
TEST_WEBHOOK_SECRET = "whsec_testonly"


def _use_current_docker_context() -> None:
    """Make testcontainers follow `docker context` (Colima, Rancher, rootless)."""
    docker = shutil.which("docker")
    if "DOCKER_HOST" in os.environ or docker is None:
        return
    result = subprocess.run(  # noqa: S603 - fixed arguments
        [docker, "context", "inspect"], capture_output=True, text=True, check=False
    )
    if result.returncode != 0:
        return
    host = json.loads(result.stdout)[0]["Endpoints"]["docker"]["Host"]
    if host != "unix:///var/run/docker.sock":
        os.environ["DOCKER_HOST"] = host
        # The cleanup container mounts the socket from inside the VM, where it
        # is at the default path whatever the host-side path is.
        os.environ.setdefault("TESTCONTAINERS_DOCKER_SOCKET_OVERRIDE", "/var/run/docker.sock")


_use_current_docker_context()


@pytest.fixture(scope="session")
def postgres_url() -> Iterator[str]:
    # max_connections raised: the concurrency tests open a connection per racer.
    postgres = PostgresContainer("postgres:16", driver="asyncpg").with_command(
        "postgres -c max_connections=300"
    )
    with postgres:
        yield postgres.get_connection_url()


@pytest.fixture(scope="session")
def redis_container() -> Iterator[DockerContainer]:
    redis = (
        DockerContainer("redis:7")
        .with_command("redis-server --save '' --appendonly no")
        .with_exposed_ports(6379)
        .waiting_for(LogMessageWaitStrategy("Ready to accept connections"))
    )
    with redis:
        yield redis


@pytest.fixture(scope="session")
def redis_url(redis_container: DockerContainer) -> str:
    host = redis_container.get_container_host_ip()
    return f"redis://{host}:{redis_container.get_exposed_port(6379)}/0"


@pytest.fixture(scope="session")
def migrated(postgres_url: str) -> str:
    # Sync fixture: Alembic's env.py runs its own event loop.
    command.upgrade(alembic_config(postgres_url), "head")
    return postgres_url


@pytest.fixture(scope="session")
def settings(migrated: str, redis_url: str) -> Settings:
    return Settings(
        _env_file=None,
        app_env="test",
        database_url=migrated,
        redis_url=redis_url,
        # Enough connections for real lock contention in the concurrency tests.
        db_pool_size=120,
        db_max_overflow=0,
        jwt_secret=TEST_JWT_SECRET,
        qr_signing_secret=TEST_QR_SECRET,
        stripe_webhook_secret=TEST_WEBHOOK_SECRET,
        bcrypt_rounds=4,
        cors_origins=["http://localhost:3000"],
        sweeper_mode="off",
        # High enough that only the rate-limit tests ever hit it.
        hold_rate_limit_per_minute=10_000,
        auth_rate_limit_per_minute=10_000,
    )


@pytest.fixture(scope="session")
def clock() -> FrozenClock:
    return FrozenClock()


@pytest.fixture(scope="session")
async def app(settings: Settings, clock: FrozenClock) -> AsyncIterator[FastAPI]:
    app = create_app(settings, clock=clock)
    async with app.router.lifespan_context(app):
        yield app


@pytest.fixture
def container(app: FastAPI) -> Container:
    container: Container = app.state.container
    return container


@pytest.fixture
async def client(app: FastAPI) -> AsyncIterator[AsyncClient]:
    # raise_app_exceptions=False: assert on the 500 a real client would get.
    transport = ASGITransport(app=app, raise_app_exceptions=False)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        yield client
