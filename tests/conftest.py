"""Shared fixtures: real Postgres and Redis in containers, never mocks."""

import json
import os
import shutil
import subprocess
from collections.abc import AsyncIterator, Iterator
from pathlib import Path

import pytest
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient
from testcontainers.community.postgres import PostgresContainer
from testcontainers.core.container import DockerContainer
from testcontainers.core.wait_strategies import LogMessageWaitStrategy

from seatlock.config import Settings
from seatlock.container import Container
from seatlock.main import create_app

ROOT = Path(__file__).resolve().parent.parent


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
    with PostgresContainer("postgres:16-alpine", driver="asyncpg") as postgres:
        yield postgres.get_connection_url()


@pytest.fixture(scope="session")
def redis_url() -> Iterator[str]:
    redis = (
        DockerContainer("redis:7-alpine")
        .with_command("redis-server --save '' --notify-keyspace-events Ex")
        .with_exposed_ports(6379)
        .waiting_for(LogMessageWaitStrategy("Ready to accept connections"))
    )
    with redis:
        yield f"redis://{redis.get_container_host_ip()}:{redis.get_exposed_port(6379)}/0"


@pytest.fixture(scope="session")
def settings(postgres_url: str, redis_url: str) -> Settings:
    return Settings(
        _env_file=None,
        environment="test",
        database_url=postgres_url,
        redis_url=redis_url,
        # Enough connections for real lock contention in the concurrency tests.
        db_pool_size=40,
        db_max_overflow=0,
        jwt_secret="test-jwt-secret-0123456789abcdef0123",
        ticket_signing_secret="test-ticket-secret-0123456789abcdef",
        razorpay_webhook_secret="test-webhook-secret-0123456789abcde",
        bcrypt_rounds=4,
    )


@pytest.fixture(scope="session")
async def app(settings: Settings) -> AsyncIterator[FastAPI]:
    app = create_app(settings)
    async with app.router.lifespan_context(app):
        yield app


@pytest.fixture
def container(app: FastAPI) -> Container:
    return app.state.container


@pytest.fixture
async def client(app: FastAPI) -> AsyncIterator[AsyncClient]:
    # raise_app_exceptions=False: assert on the 500 a real client would get.
    transport = ASGITransport(app=app, raise_app_exceptions=False)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        yield client
