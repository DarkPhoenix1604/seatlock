"""Best-effort Redis access with a short circuit breaker.

Redis is a disposable cache, mirror and event bus here; Postgres is the
source of truth. Every Redis call goes through `RedisGuard.call`, which turns
any failure into `None` (the caller then degrades: bypass the cache, use the
in-process limiter, broadcast locally) and counts it in
redis_errors_total{component}.

After a failure the guard skips Redis for a few seconds instead of paying a
socket timeout on every request while it is down; then it tries again.
"""

import logging
import time
from collections.abc import Awaitable, Callable
from typing import TypeVar

from redis.asyncio import Redis
from redis.exceptions import RedisError

from seatlock.core.metrics import REDIS_ERRORS

logger = logging.getLogger(__name__)

T = TypeVar("T")

_COOLDOWN_SECONDS = 5.0


class RedisGuard:
    def __init__(self, redis: Redis, cooldown: float = _COOLDOWN_SECONDS) -> None:
        self.redis = redis
        self._cooldown = cooldown
        self._skip_until = 0.0

    @property
    def available(self) -> bool:
        # Monotonic process time, not the app clock: this is about the
        # network, not business time, and must not jump when tests move time.
        return time.monotonic() >= self._skip_until

    def record_failure(self, component: str, exc: BaseException) -> None:
        REDIS_ERRORS.labels(component).inc()
        if self.available:
            logger.warning(
                "redis unavailable; degrading", extra={"component": component, "error": repr(exc)}
            )
        self._skip_until = time.monotonic() + self._cooldown

    async def call(self, component: str, operation: Callable[[Redis], Awaitable[T]]) -> T | None:
        if not self.available:
            # Counted too: the metric is "Redis calls this component could
            # not make", so each component shows its own degraded traffic.
            REDIS_ERRORS.labels(component).inc()
            return None
        try:
            return await operation(self.redis)
        except (RedisError, OSError, TimeoutError) as exc:
            self.record_failure(component, exc)
            return None

    def reset(self) -> None:
        self._skip_until = 0.0
