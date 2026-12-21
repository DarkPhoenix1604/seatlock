"""Wires infrastructure and services together for the API, the worker and tests."""

from dataclasses import dataclass

from redis.asyncio import Redis
from sqlalchemy.ext.asyncio import AsyncEngine

from seatlock.config import Settings
from seatlock.core.clock import Clock, SystemClock
from seatlock.core.security import TokenIssuer
from seatlock.db import SessionFactory, create_engine, create_session_factory
from seatlock.migrations_info import head_revision
from seatlock.services.auth import AuthService
from seatlock.services.health import HealthService
from seatlock.services.seed import SeedService
from seatlock.services.shows import ShowService


@dataclass
class Container:
    settings: Settings
    clock: Clock
    engine: AsyncEngine
    sessions: SessionFactory
    redis: Redis
    health: HealthService
    auth: AuthService
    shows: ShowService
    seed: SeedService

    async def close(self) -> None:
        await self.redis.aclose()
        await self.engine.dispose()


def create_redis(url: str) -> Redis:
    # Short timeouts: Redis is optional, so a slow Redis must not become a slow
    # API. Health-check pings keep managed Redis from silently dropping the
    # pooled connection while idle.
    return Redis.from_url(
        url,
        decode_responses=True,
        socket_timeout=0.5,
        socket_connect_timeout=0.5,
        health_check_interval=30,
    )


def build_container(settings: Settings, *, clock: Clock | None = None) -> Container:
    engine = create_engine(settings)
    sessions = create_session_factory(engine)
    redis = create_redis(settings.redis_url)
    clock = clock or SystemClock()
    return Container(
        settings=settings,
        clock=clock,
        engine=engine,
        sessions=sessions,
        redis=redis,
        health=HealthService(sessions, redis, head_revision()),
        auth=AuthService(sessions, settings, clock, TokenIssuer(settings, clock)),
        shows=ShowService(sessions, clock),
        seed=SeedService(sessions, settings, clock),
    )
