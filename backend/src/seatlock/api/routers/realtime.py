"""WebSocket /ws/shows/{id}: public, read-only seat events for one show."""

import asyncio
import contextlib
import json
import logging
from typing import cast

from fastapi import APIRouter, WebSocket, WebSocketDisconnect, status

from seatlock.container import Container
from seatlock.core.errors import NotFoundError
from seatlock.core.metrics import WS_CONNECTIONS

router = APIRouter(tags=["realtime"])
logger = logging.getLogger(__name__)

# Application close codes (4000-4999 are free for apps to define).
CLOSE_UNKNOWN_SHOW = 4404
CLOSE_TOO_MANY = 4429


@router.websocket("/ws/shows/{show_id}")
async def seat_events(websocket: WebSocket, show_id: int) -> None:
    container = cast(Container, websocket.app.state.container)
    settings = container.settings
    hub = websocket.app.state.hub

    # Seat status is public, so this is not access control: it stops other
    # websites from opening sockets with their visitors' browsers (CORS does
    # not apply to WebSockets). Non-browser clients send no Origin and could
    # forge one anyway, so a missing Origin is allowed.
    origin = websocket.headers.get("origin")
    if origin is not None and origin.rstrip("/") not in settings.cors_origins:
        await websocket.close(code=status.WS_1008_POLICY_VIOLATION)
        return
    ip = websocket.client.host if websocket.client else "unknown"
    # Accepted before closing so the client sees a close code it can act on
    # (stop retrying) instead of a bare handshake failure.
    if hub.connections_from(ip) >= settings.ws_max_connections_per_ip:
        await websocket.accept()
        await websocket.close(code=CLOSE_TOO_MANY)
        return
    try:
        await container.shows.get(show_id)
    except NotFoundError:
        await websocket.accept()
        await websocket.close(code=CLOSE_UNKNOWN_SHOW)
        return

    await websocket.accept()
    sub = hub.add(show_id, ip)
    WS_CONNECTIONS.inc()
    # Clients refetch GET /shows/{id}/seats after this, so nothing that
    # happened before the socket opened can be missed.
    await websocket.send_text(
        json.dumps({"type": "hello", "show_id": show_id, "ts": _now(container)})
    )

    async def drain_client() -> None:
        # Read-only stream; reading only notices the client going away.
        with contextlib.suppress(WebSocketDisconnect):
            while True:
                await websocket.receive_text()

    reader = asyncio.create_task(drain_client())
    getter: asyncio.Task[str] | None = None
    try:
        while not sub.overflowed.is_set():
            getter = getter or asyncio.create_task(sub.queue.get())
            # Wake on a message, on the client leaving, or for a heartbeat,
            # whichever is first: a departed client must not keep its slot
            # (and the gauge) until the next heartbeat.
            done, _ = await asyncio.wait(
                {getter, reader},
                timeout=settings.ws_heartbeat_seconds,
                return_when=asyncio.FIRST_COMPLETED,
            )
            if reader in done:
                break
            if getter in done:
                message = getter.result()
                getter = None
            else:
                # Keeps proxies and free-tier load balancers from closing an
                # idle socket, and lets the client show "live".
                message = json.dumps({"type": "heartbeat", "ts": _now(container)})
            await websocket.send_text(message)
    except (WebSocketDisconnect, RuntimeError):
        pass  # the client left mid-send
    finally:
        reader.cancel()
        if getter is not None:
            getter.cancel()
        hub.remove(sub, ip)
        WS_CONNECTIONS.dec()
        if sub.overflowed.is_set():
            with contextlib.suppress(RuntimeError):
                await websocket.close(code=status.WS_1013_TRY_AGAIN_LATER)


def _now(container: Container) -> str:
    return container.clock.now().isoformat()
