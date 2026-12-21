"""Token-bucket rate limiting: Redis first, an in-process bucket as fallback.

Fails OPEN: if Redis is unreachable the request is judged by a per-process
bucket instead (still limited, just not shared between instances), and
redis_errors_total{component="rate_limiter"} counts it. A Redis outage must
never turn into 5xx on holds or logins.
"""

import math
from dataclasses import dataclass
from datetime import datetime

from seatlock.core.clock import Clock
from seatlock.core.errors import RateLimitedError
from seatlock.core.redis_guard import RedisGuard

# One atomic script per check, so concurrent requests cannot both spend the
# last token. Plain GET/SET (no hashes): portable to Redis-compatible hosts.
# State is "tokens:last_ms"; refill is continuous at `rate` tokens per ms.
_BUCKET_SCRIPT = """
local capacity = tonumber(ARGV[1])
local rate = tonumber(ARGV[2])
local now = tonumber(ARGV[3])
local ttl = tonumber(ARGV[4])
local tokens = capacity
local raw = redis.call('GET', KEYS[1])
if raw then
  local sep = string.find(raw, ':')
  local last = tonumber(string.sub(raw, sep + 1))
  local stored = tonumber(string.sub(raw, 1, sep - 1))
  tokens = math.min(capacity, stored + math.max(0, now - last) * rate)
end
local allowed = 0
local wait_ms = 0
if tokens >= 1 then
  tokens = tokens - 1
  allowed = 1
else
  wait_ms = math.ceil((1 - tokens) / rate)
end
redis.call('SET', KEYS[1], string.format('%.6f', tokens) .. ':' .. now, 'PX', ttl)
return {allowed, wait_ms}
"""


@dataclass
class _Bucket:
    tokens: float
    last_ms: int


class LocalBuckets:
    """The same algorithm in memory, used while Redis is unavailable."""

    def __init__(self, max_keys: int = 10_000) -> None:
        self._buckets: dict[str, _Bucket] = {}
        self._max_keys = max_keys

    def take(self, key: str, capacity: int, rate_per_ms: float, now_ms: int) -> tuple[bool, int]:
        if len(self._buckets) >= self._max_keys and key not in self._buckets:
            self._buckets.clear()  # bounded memory; a reset only ever lets more through
        bucket = self._buckets.get(key) or _Bucket(float(capacity), now_ms)
        bucket.tokens = min(capacity, bucket.tokens + max(0, now_ms - bucket.last_ms) * rate_per_ms)
        bucket.last_ms = now_ms
        self._buckets[key] = bucket
        if bucket.tokens >= 1:
            bucket.tokens -= 1
            return True, 0
        return False, math.ceil((1 - bucket.tokens) / rate_per_ms)


def _ms(moment: datetime) -> int:
    return int(moment.timestamp() * 1000)


class RateLimiter:
    def __init__(self, guard: RedisGuard, clock: Clock) -> None:
        self._guard = guard
        self._clock = clock
        self._local = LocalBuckets()

    async def check(self, scope: str, subject: str, per_minute: int) -> None:
        """Spend one token for (scope, subject) or raise 429 with Retry-After."""
        key = f"rl:{scope}:{subject}"
        rate = per_minute / 60_000
        now = _ms(self._clock.now())
        result = await self._guard.call(
            "rate_limiter",
            lambda r: r.eval(_BUCKET_SCRIPT, 1, key, per_minute, rate, now, 120_000),
        )
        if result is None:
            allowed, wait_ms = self._local.take(key, per_minute, rate, now)
        else:
            allowed, wait_ms = bool(int(result[0])), int(result[1])
        if not allowed:
            raise RateLimitedError(max(1, math.ceil(wait_ms / 1000)))
