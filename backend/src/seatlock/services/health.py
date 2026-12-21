"""Dependency health for /health/ready."""

import logging
from dataclasses import dataclass
from typing import Literal

from redis.asyncio import Redis
from redis.exceptions import RedisError
from sqlalchemy import text
from sqlalchemy.exc import ProgrammingError, SQLAlchemyError

from seatlock.db import SessionFactory

logger = logging.getLogger(__name__)

ComponentStatus = Literal["ok", "down"]
SchemaStatus = Literal["current", "behind", "unknown"]


@dataclass(frozen=True)
class Readiness:
    database: ComponentStatus
    redis: ComponentStatus
    schema: SchemaStatus
    revision: str | None
    head: str | None

    @property
    def status(self) -> Literal["ok", "degraded", "down"]:
        if self.database == "down" or self.schema != "current":
            return "down"
        # Without Redis the API is slower but still correct (Postgres is the
        # source of truth), so it stays in rotation; failing the check would
        # turn a cache outage into a full outage.
        return "ok" if self.redis == "ok" else "degraded"


class HealthService:
    def __init__(self, sessions: SessionFactory, redis: Redis, head: str | None) -> None:
        self._sessions = sessions
        self._redis = redis
        self._head = head

    async def readiness(self) -> Readiness:
        database, revision = await self._check_database()
        if database == "down":
            schema: SchemaStatus = "unknown"
        else:
            # A release must not serve traffic against a schema it does not
            # know; the deploy pipeline migrates first, so "behind" means that
            # step failed or was skipped.
            schema = "current" if revision == self._head else "behind"
        return Readiness(
            database=database,
            redis=await self._check_redis(),
            schema=schema,
            revision=revision,
            head=self._head,
        )

    async def _check_database(self) -> tuple[ComponentStatus, str | None]:
        try:
            async with self._sessions() as session:
                try:
                    result = await session.execute(text("SELECT version_num FROM alembic_version"))
                except ProgrammingError:
                    # No alembic_version table: nothing has been migrated yet.
                    return "ok", None
                return "ok", result.scalar_one_or_none()
        except (SQLAlchemyError, OSError):
            logger.exception("database readiness check failed")
            return "down", None

    async def _check_redis(self) -> ComponentStatus:
        try:
            await self._redis.ping()
        except (RedisError, OSError):
            logger.warning("redis readiness check failed", exc_info=True)
            return "down"
        return "ok"
