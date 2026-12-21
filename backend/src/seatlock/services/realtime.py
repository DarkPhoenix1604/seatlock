"""Realtime seat events: publish after commit, fan out to every instance's sockets.

    service commits -> notifier -> SeatPublisher --PUBLISH seats:{show}--> Redis
    Redis --SUBSCRIBE--> SeatSubscriber (one per instance) -> SeatHub -> sockets

Every instance subscribes to the channels of the shows its own sockets watch,
so an event raised on any instance reaches browsers connected to any other.
If Redis is unavailable the publisher broadcasts to this instance's sockets
directly; browsers on other instances miss the hint and catch up when they
reconnect and refetch the seat map. Events are hints; GET /shows/{id}/seats
is the truth.
"""

import asyncio
import contextlib
import json
import logging
from collections import defaultdict
from typing import Any

from redis.asyncio import Redis
from redis.asyncio.client import PubSub
from redis.exceptions import RedisError

from seatlock.core.redis_guard import RedisGuard
from seatlock.services.notifier import SeatEvent

logger = logging.getLogger(__name__)

CHANNEL_PREFIX = "seats:"
_QUEUE_SIZE = 256


def channel(show_id: int) -> str:
    return f"{CHANNEL_PREFIX}{show_id}"


def encode(event: SeatEvent) -> str:
    return json.dumps(
        {
            "type": event.type,
            "show_id": event.show_id,
            "seat_ids": event.seat_ids,
            "version": event.version,
            "ts": event.ts.isoformat(),
        }
    )


class Subscription:
    """One socket's inbox. Bounded: a client too slow to drain it is dropped
    (it reconnects and resyncs) rather than growing memory without limit."""

    def __init__(self, show_id: int) -> None:
        self.show_id = show_id
        self.queue: asyncio.Queue[str] = asyncio.Queue(maxsize=_QUEUE_SIZE)
        self.overflowed = asyncio.Event()

    def offer(self, message: str) -> None:
        try:
            self.queue.put_nowait(message)
        except asyncio.QueueFull:
            self.overflowed.set()


class SeatHub:
    """This instance's sockets, grouped by show."""

    def __init__(self) -> None:
        self._subs: dict[int, set[Subscription]] = defaultdict(set)
        self._per_ip: dict[str, int] = defaultdict(int)
        self.changed = asyncio.Event()  # the set of watched shows changed

    def shows(self) -> set[int]:
        return {show_id for show_id, subs in self._subs.items() if subs}

    def connections_from(self, ip: str) -> int:
        return self._per_ip[ip]

    def add(self, show_id: int, ip: str) -> Subscription:
        sub = Subscription(show_id)
        first = not self._subs[show_id]
        self._subs[show_id].add(sub)
        self._per_ip[ip] += 1
        if first:
            self.changed.set()
        return sub

    def remove(self, sub: Subscription, ip: str) -> None:
        self._subs[sub.show_id].discard(sub)
        self._per_ip[ip] = max(0, self._per_ip[ip] - 1)
        if not self._per_ip[ip]:
            del self._per_ip[ip]
        if not self._subs[sub.show_id]:
            del self._subs[sub.show_id]
            self.changed.set()

    def broadcast(self, show_id: int, message: str) -> None:
        for sub in list(self._subs.get(show_id, ())):
            sub.offer(message)


class SeatPublisher:
    """Notifier listener. The notifier only calls it after a commit, so a
    rolled-back change can never be announced."""

    def __init__(self, guard: RedisGuard, hub: SeatHub) -> None:
        self._guard = guard
        self._hub = hub

    async def __call__(self, event: SeatEvent) -> None:
        message = encode(event)
        published = await self._guard.call(
            "events", lambda r: r.publish(channel(event.show_id), message)
        )
        if published is None:
            # Degraded: Redis is down, so reach at least this instance's sockets.
            self._hub.broadcast(event.show_id, message)


class SeatSubscriber:
    """Keeps one Redis subscription per instance matching the shows watched
    here, and reconnects with backoff: managed Redis drops idle connections,
    and a restart must not silence realtime until the API restarts."""

    def __init__(self, redis: Redis, guard: RedisGuard, hub: SeatHub) -> None:
        self._redis = redis
        self._guard = guard
        self._hub = hub
        self.connected = asyncio.Event()

    async def run(self, stop: asyncio.Event) -> None:
        backoff = 1.0
        while not stop.is_set():
            pubsub = self._redis.pubsub(ignore_subscribe_messages=True)
            try:
                await self._pump(pubsub, stop)
                backoff = 1.0
            except (RedisError, OSError, TimeoutError) as exc:
                self.connected.clear()
                self._guard.record_failure("events", exc)
                with contextlib.suppress(TimeoutError):
                    await asyncio.wait_for(stop.wait(), timeout=backoff)
                backoff = min(backoff * 2, 30.0)
            finally:
                self.connected.clear()
                with contextlib.suppress(RedisError, OSError, TimeoutError):
                    await pubsub.aclose()

    async def _pump(self, pubsub: PubSub, stop: asyncio.Event) -> None:
        subscribed: set[int] = set()
        # A ping proves the connection before we call ourselves connected.
        await self._redis.ping()
        self.connected.set()
        while not stop.is_set():
            wanted = self._hub.shows()
            self._hub.changed.clear()
            if added := wanted - subscribed:
                await pubsub.subscribe(*(channel(s) for s in added))
            if removed := subscribed - wanted:
                await pubsub.unsubscribe(*(channel(s) for s in removed))
            subscribed = wanted
            if not subscribed:
                # Nothing to listen to: wait for a socket or shutdown,
                # pinging now and then so a dead connection is noticed.
                await _first_of(self._hub.changed, stop, within=15)
                await self._redis.ping()
                continue
            message: dict[str, Any] | None = await pubsub.get_message(timeout=0.5)
            if message is not None and message.get("type") == "message":
                name = str(message["channel"])
                if name.startswith(CHANNEL_PREFIX):
                    self._hub.broadcast(
                        int(name.removeprefix(CHANNEL_PREFIX)), str(message["data"])
                    )


async def _first_of(a: asyncio.Event, b: asyncio.Event, within: float) -> None:
    waiters = [asyncio.create_task(a.wait()), asyncio.create_task(b.wait())]
    try:
        await asyncio.wait(waiters, timeout=within, return_when=asyncio.FIRST_COMPLETED)
    finally:
        for waiter in waiters:
            waiter.cancel()
