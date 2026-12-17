"""Dependency health."""

import logging
from dataclasses import dataclass
from typing import Literal

from redis.asyncio import Redis
from redis.exceptions import RedisError
from sqlalchemy import text
from sqlalchemy.exc import SQLAlchemyError

from seatlock.db import SessionFactory

logger = logging.getLogger(__name__)

ComponentStatus = Literal["ok", "down"]


@dataclass(frozen=True)
class Health:
    database: ComponentStatus
    redis: ComponentStatus

    @property
    def status(self) -> Literal["ok", "degraded", "down"]:
        if self.database == "down":
            return "down"
        # Without Redis the API is slower but still correct, so it stays in
        # rotation; failing the check would turn a cache outage into a full one.
        return "ok" if self.redis == "ok" else "degraded"


class HealthService:
    def __init__(self, sessions: SessionFactory, redis: Redis) -> None:
        self._sessions = sessions
        self._redis = redis

    async def check(self) -> Health:
        return Health(database=await self._check_database(), redis=await self._check_redis())

    async def _check_database(self) -> ComponentStatus:
        try:
            async with self._sessions() as session:
                await session.execute(text("SELECT 1"))
        except (SQLAlchemyError, OSError):
            logger.exception("database health check failed")
            return "down"
        return "ok"

    async def _check_redis(self) -> ComponentStatus:
        try:
            await self._redis.ping()
        except (RedisError, OSError):
            logger.warning("redis health check failed", exc_info=True)
            return "down"
        return "ok"
