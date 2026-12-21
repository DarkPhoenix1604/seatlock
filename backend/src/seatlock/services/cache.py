"""Redis cache-aside for seat maps and stats, plus the best-effort hold mirror.

Nothing here is ever read to make a decision: a hit only saves a query for a
read-only endpoint. On any Redis failure the caller reads Postgres instead.
"""

import json
import logging
from collections.abc import Awaitable, Callable
from typing import Any

from seatlock.config import Settings
from seatlock.core.clock import Clock
from seatlock.core.metrics import CACHE_HITS, CACHE_MISSES
from seatlock.core.redis_guard import RedisGuard
from seatlock.services.notifier import HoldMirror, SeatEvent

logger = logging.getLogger(__name__)


def seat_map_key(show_id: int) -> str:
    return f"seatmap:v1:{show_id}"


class JsonCache:
    def __init__(self, guard: RedisGuard) -> None:
        self._guard = guard

    async def get_or_load(
        self, name: str, key: str, ttl_seconds: int, load: Callable[[], Awaitable[Any]]
    ) -> Any:
        raw = await self._guard.call("cache", lambda r: r.get(key))
        if raw is not None:
            CACHE_HITS.labels(name).inc()
            return json.loads(raw)
        CACHE_MISSES.labels(name).inc()
        value = await load()
        encoded = json.dumps(value, default=str)
        await self._guard.call("cache", lambda r: r.set(key, encoded, ex=ttl_seconds))
        return value

    async def invalidate(self, key: str) -> None:
        await self._guard.call("cache", lambda r: r.delete(key))


class SeatCacheInvalidator:
    """Notifier listener: drop a show's cached seat map after any seat change."""

    def __init__(self, cache: JsonCache) -> None:
        self._cache = cache

    async def __call__(self, event: SeatEvent) -> None:
        await self._cache.invalidate(seat_map_key(event.show_id))


class HoldMirrorWriter:
    """Notifier listener: mirror live holds in Redis with their TTL.

    Purely informational (handy when debugging with redis-cli); the sweeper
    and lazy expiry are the guarantee, and nothing reads these keys.
    """

    def __init__(self, guard: RedisGuard, clock: Clock, settings: Settings) -> None:
        self._guard = guard
        self._clock = clock
        self._settings = settings

    async def __call__(self, mirror: HoldMirror) -> None:
        key = f"hold:{mirror.hold_id}"
        if mirror.expires_at is None:
            await self._guard.call("hold_mirror", lambda r: r.delete(key))
            return
        ttl = max(1, int((mirror.expires_at - self._clock.now()).total_seconds()))
        value = json.dumps(
            {
                "show_id": mirror.show_id,
                "seat_ids": mirror.seat_ids,
                "expires_at": mirror.expires_at.isoformat(),
            }
        )
        await self._guard.call("hold_mirror", lambda r: r.set(key, value, ex=ttl))
