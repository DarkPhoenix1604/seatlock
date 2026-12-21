"""After-commit fan-out of seat changes.

Services call `seats_changed` only after their transaction commits, so a
listener never hears about a change that was rolled back. Listeners (the
seat-map cache, the Redis hold mirror, the realtime broadcaster) are
best-effort: a failing listener is logged and skipped, never raised, because
the change itself is already durable in Postgres.
"""

import logging
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from datetime import datetime
from typing import Literal

logger = logging.getLogger(__name__)

SeatEventType = Literal["seat.held", "seat.booked", "seat.released"]


@dataclass(frozen=True)
class SeatEvent:
    type: SeatEventType
    show_id: int
    seat_ids: list[int]
    version: int
    ts: datetime


@dataclass(frozen=True)
class HoldMirror:
    """What the Redis hold mirror needs to know about a new or ended hold."""

    hold_id: int
    show_id: int
    seat_ids: list[int]
    expires_at: datetime | None  # None: the hold ended


Listener = Callable[[SeatEvent], Awaitable[None]]
HoldListener = Callable[[HoldMirror], Awaitable[None]]


@dataclass
class SeatNotifier:
    listeners: list[Listener] = field(default_factory=list)
    hold_listeners: list[HoldListener] = field(default_factory=list)

    def subscribe(self, listener: Listener) -> None:
        self.listeners.append(listener)

    def subscribe_holds(self, listener: HoldListener) -> None:
        self.hold_listeners.append(listener)

    async def seats_changed(self, event: SeatEvent) -> None:
        if not event.seat_ids:
            return
        for listener in self.listeners:
            try:
                await listener(event)
            except Exception:
                logger.exception("seat listener failed", extra={"event": event.type})

    async def hold_changed(self, mirror: HoldMirror) -> None:
        for listener in self.hold_listeners:
            try:
                await listener(mirror)
            except Exception:
                logger.exception("hold listener failed")
