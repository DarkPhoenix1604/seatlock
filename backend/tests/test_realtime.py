"""Test 17: seat events are published after commit and reach WebSocket clients."""

import asyncio
import json
from collections.abc import AsyncIterator
from datetime import UTC, datetime
from typing import Any

import pytest
import uvicorn
from fastapi import FastAPI
from httpx import AsyncClient
from prometheus_client import REGISTRY
from websockets.asyncio.client import ClientConnection, connect
from websockets.exceptions import ConnectionClosed, InvalidStatus

from seatlock.container import Container, create_redis
from seatlock.core.clock import FrozenClock
from seatlock.core.redis_guard import RedisGuard
from seatlock.models import Seat, SeatStatus
from seatlock.services.notifier import SeatEvent
from seatlock.services.realtime import SeatHub, SeatPublisher, SeatSubscriber, channel
from tests.helpers import create_show, hold, new_admin, new_user, seat_ids

ORIGIN = "http://localhost:3000"


@pytest.fixture
async def ws_base(app: FastAPI) -> AsyncIterator[str]:
    """A real uvicorn server on a free port, sharing the test app and loop."""
    config = uvicorn.Config(app, host="127.0.0.1", port=0, lifespan="off", log_config=None)
    server = uvicorn.Server(config)
    task = asyncio.create_task(server.serve())
    while not server.started:
        await asyncio.sleep(0.01)
    port = server.servers[0].sockets[0].getsockname()[1]
    yield f"ws://127.0.0.1:{port}"
    server.should_exit = True
    await task


@pytest.fixture
async def show(client: AsyncClient, container: Container, clock: FrozenClock) -> dict[str, Any]:
    admin = await new_admin(client, container)
    return await create_show(client, admin, clock.now())


async def next_event(ws: ClientConnection, within: float = 3) -> dict[str, Any]:
    while True:
        message = json.loads(await asyncio.wait_for(ws.recv(), timeout=within))
        if message["type"] not in ("hello", "heartbeat"):
            return message


async def wait_subscribed(container: Container, show_id: int) -> None:
    for _ in range(100):
        subs = await container.redis.pubsub_numsub(channel(show_id))
        if subs and subs[0][1] > 0:
            return
        await asyncio.sleep(0.02)
    raise AssertionError("subscriber never joined the channel")


async def test_websocket_client_receives_seat_held_after_commit(
    client: AsyncClient, container: Container, ws_base: str, show: dict[str, Any]
) -> None:
    ids = await seat_ids(client, show["id"])
    async with connect(f"{ws_base}/ws/shows/{show['id']}", origin=ORIGIN) as ws:
        hello = json.loads(await ws.recv())
        assert hello == {"type": "hello", "show_id": show["id"], "ts": hello["ts"]}
        await wait_subscribed(container, show["id"])

        created = await hold(client, await new_user(client), show["id"], ids[:2])
        event = await next_event(ws)

        assert event["type"] == "seat.held"
        assert (event["show_id"], event["seat_ids"]) == (show["id"], ids[:2])
        assert datetime.fromisoformat(event["ts"]).tzinfo is not None
        # Published after commit: by the time anyone hears it, it is durable.
        async with container.sessions() as session:
            seat = await session.get(Seat, ids[0])
            assert seat is not None and (seat.status, seat.current_hold_id) == (
                SeatStatus.HELD,
                created.json()["id"],
            )
            other = await session.get(Seat, ids[1])
        assert other is not None
        # One version for the whole hold, and it is the one the event carries.
        assert seat.version == other.version == event["version"]

        await client.delete(
            f"/holds/{created.json()['id']}", headers=(await new_user(client)).headers
        )
        user = await new_user(client)
        retaken = await hold(client, user, show["id"], [ids[0]])
        assert retaken.status_code == 409  # still held by the first buyer


async def test_rolled_back_hold_publishes_nothing(
    client: AsyncClient, container: Container, show: dict[str, Any]
) -> None:
    ids = await seat_ids(client, show["id"])
    await hold(client, await new_user(client), show["id"], ids[:1])
    pubsub = container.redis.pubsub(ignore_subscribe_messages=True)
    await pubsub.subscribe(channel(show["id"]))
    try:
        # Conflicts and validation errors roll back: no events.
        conflict = await hold(client, await new_user(client), show["id"], [ids[1], ids[0]])
        assert conflict.status_code == 409
        invalid = await hold(client, await new_user(client), show["id"], [ids[1], ids[1]])
        assert invalid.status_code == 422
        assert await pubsub.get_message(timeout=0.5) is None

        await hold(client, await new_user(client), show["id"], ids[1:2])
        message = await pubsub.get_message(timeout=2)
        assert message is not None
        assert json.loads(message["data"])["seat_ids"] == ids[1:2]
    finally:
        await pubsub.aclose()


async def test_seat_released_and_booked_events_flow(
    client: AsyncClient, container: Container, ws_base: str, show: dict[str, Any]
) -> None:
    ids = await seat_ids(client, show["id"])
    user = await new_user(client)
    async with connect(f"{ws_base}/ws/shows/{show['id']}") as ws:  # no Origin: non-browser
        await wait_subscribed(container, show["id"])
        created = (await hold(client, user, show["id"], ids[:1])).json()
        assert (await next_event(ws))["type"] == "seat.held"
        await client.delete(f"/holds/{created['id']}", headers=user.headers)
        released = await next_event(ws)
        assert (released["type"], released["seat_ids"]) == ("seat.released", ids[:1])


async def test_websocket_guards(
    container: Container, ws_base: str, show: dict[str, Any], monkeypatch: pytest.MonkeyPatch
) -> None:
    with pytest.raises(InvalidStatus) as rejected:
        async with connect(f"{ws_base}/ws/shows/{show['id']}", origin="https://evil.example"):
            pass
    assert rejected.value.response.status_code == 403

    async with connect(f"{ws_base}/ws/shows/999999999", origin=ORIGIN) as ws:
        with pytest.raises(ConnectionClosed) as closed:
            await ws.recv()
    assert closed.value.rcvd is not None and closed.value.rcvd.code == 4404

    monkeypatch.setattr(container.settings, "ws_max_connections_per_ip", 1)
    async with connect(f"{ws_base}/ws/shows/{show['id']}", origin=ORIGIN) as first:
        await first.recv()
        async with connect(f"{ws_base}/ws/shows/{show['id']}", origin=ORIGIN) as second:
            with pytest.raises(ConnectionClosed) as capped:
                await second.recv()
        assert capped.value.rcvd is not None and capped.value.rcvd.code == 4429


async def test_heartbeat_keeps_idle_sockets_alive(
    container: Container, ws_base: str, show: dict[str, Any], monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(container.settings, "ws_heartbeat_seconds", 0.1)
    async with connect(f"{ws_base}/ws/shows/{show['id']}", origin=ORIGIN) as ws:
        assert json.loads(await ws.recv())["type"] == "hello"
        assert json.loads(await asyncio.wait_for(ws.recv(), timeout=2))["type"] == "heartbeat"


async def test_publisher_falls_back_to_local_broadcast_without_redis() -> None:
    unreachable = create_redis("redis://127.0.0.1:1/0")
    hub = SeatHub()
    sub = hub.add(7, "10.0.0.1")
    publisher = SeatPublisher(RedisGuard(unreachable), hub)
    await publisher(SeatEvent("seat.booked", 7, [1, 2], 42, datetime.now(UTC)))
    message = json.loads(sub.queue.get_nowait())
    assert (message["type"], message["seat_ids"], message["version"]) == ("seat.booked", [1, 2], 42)
    hub.remove(sub, "10.0.0.1")
    assert hub.shows() == set()
    await unreachable.aclose()


async def test_subscriber_backs_off_and_stops_cleanly_without_redis() -> None:
    unreachable = create_redis("redis://127.0.0.1:1/0")
    subscriber = SeatSubscriber(unreachable, RedisGuard(unreachable), SeatHub())
    stop = asyncio.Event()
    task = asyncio.create_task(subscriber.run(stop))
    await asyncio.sleep(0.2)
    assert not subscriber.connected.is_set()
    stop.set()
    await asyncio.wait_for(task, timeout=3)
    await unreachable.aclose()


def test_slow_consumers_are_dropped_not_buffered_forever() -> None:
    hub = SeatHub()
    sub = hub.add(1, "ip")
    for i in range(300):
        hub.broadcast(1, str(i))
    assert sub.overflowed.is_set()
    assert sub.queue.qsize() == 256


async def test_departed_clients_free_their_slot_immediately(
    ws_base: str, show: dict[str, Any]
) -> None:
    before = REGISTRY.get_sample_value("ws_connections") or 0
    async with connect(f"{ws_base}/ws/shows/{show['id']}", origin=ORIGIN) as ws:
        await ws.recv()
        assert REGISTRY.get_sample_value("ws_connections") == before + 1
    for _ in range(50):  # well under the 25 s heartbeat
        if REGISTRY.get_sample_value("ws_connections") == before:
            break
        await asyncio.sleep(0.02)
    assert REGISTRY.get_sample_value("ws_connections") == before
