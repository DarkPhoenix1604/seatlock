"""When did this process last serve a real request?

Used by the in-process sweeper to stop touching the database while the app is
idle, so a scale-to-zero database (Neon's free tier suspends after a few idle
minutes) can actually suspend.
"""

import time

# Health checks, keep-warm pings and metric scrapes arrive around the clock;
# counting them as activity would keep the database awake forever.
_PASSIVE_PATHS = frozenset({"/health/live", "/metrics"})


class ActivityTracker:
    def __init__(self) -> None:
        self._last = time.monotonic()
        self.requests_seen = 0

    def touch(self, path: str) -> None:
        if path in _PASSIVE_PATHS:
            return
        self._last = time.monotonic()
        self.requests_seen += 1

    def idle_for(self) -> float:
        return time.monotonic() - self._last
