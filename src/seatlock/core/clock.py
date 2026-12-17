"""Injectable time source.

Expiry logic takes the time from here so tests can move it forward instead of
sleeping. Hosts may disagree by a little; that can only shift *when* a hold is
treated as expired, never allow two buyers, because every decision is still made
under row locks against the status stored in Postgres.
"""

from collections.abc import Callable
from datetime import UTC, datetime

Clock = Callable[[], datetime]


def utc_now() -> datetime:
    return datetime.now(UTC)
