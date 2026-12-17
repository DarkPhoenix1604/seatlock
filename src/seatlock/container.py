"""Wires infrastructure and services together for the API, the worker and tests."""

from dataclasses import dataclass

from redis.asyncio import Redis
from sqlalchemy.ext.asyncio import AsyncEngine

from seatlock.config import Settings
from seatlock.core.clock import Clock, utc_now
from seatlock.db import create_engine, create_session_factory
from seatlock.services.health import HealthService


@dataclass(frozen=True)
class Container:
    settings: Settings
    engine: AsyncEngine
    redis: Redis
    health: HealthService

    async def close(self) -> None:
        await self.redis.aclose()
        await self.engine.dispose()


def build_container(settings: Settings, *, clock: Clock = utc_now) -> Container:
    engine = create_engine(settings)
    sessions = create_session_factory(engine)
    # Short timeouts: Redis is optional, so a slow Redis must not become a slow API.
    redis = Redis.from_url(
        settings.redis_url,
        decode_responses=True,
        socket_timeout=1,
        socket_connect_timeout=1,
    )
    return Container(
        settings=settings,
        engine=engine,
        redis=redis,
        health=HealthService(sessions, redis),
    )
