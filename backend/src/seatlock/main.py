"""API application factory."""

import asyncio
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from seatlock.api.routers import (
    admin,
    auth,
    dev,
    holds,
    orders,
    payments,
    realtime,
    shows,
    system,
    webhooks,
)
from seatlock.config import Settings, get_settings
from seatlock.container import build_container
from seatlock.core.activity import ActivityTracker
from seatlock.core.clock import Clock
from seatlock.core.errors import install_error_handlers
from seatlock.core.logging import configure_logging
from seatlock.core.middleware import RequestContextMiddleware
from seatlock.payments import PaymentGateway
from seatlock.services.sweeper import SweeperLoop


def create_app(
    settings: Settings | None = None,
    *,
    clock: Clock | None = None,
    gateway: PaymentGateway | None = None,
) -> FastAPI:
    settings = settings or get_settings()
    configure_logging(settings.log_level)

    activity = ActivityTracker()

    @asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncIterator[None]:
        container = build_container(settings, clock=clock, gateway=gateway)
        app.state.container = container
        app.state.activity = activity
        app.state.hub = container.hub
        stop = asyncio.Event()
        subscriber_task = asyncio.create_task(container.subscriber.run(stop))
        sweeper_task = None
        if settings.sweeper_mode == "inprocess":
            app.state.sweeper_loop = SweeperLoop(
                container.sweeper,
                settings.sweep_interval_seconds,
                activity=activity,
                idle_pause=settings.idle_pause_seconds,
            )
            sweeper_task = asyncio.create_task(app.state.sweeper_loop.run_forever(stop))
        try:
            yield
        finally:
            stop.set()
            await subscriber_task
            if sweeper_task is not None:
                await sweeper_task
            await container.close()

    app = FastAPI(title="SeatLock", version="0.1.0", lifespan=lifespan)
    install_error_handlers(app)
    app.add_middleware(
        CORSMiddleware,
        # An explicit allowlist, never "*". No credentials: the API is
        # bearer-only and never sets cookies, so browsers need not send any.
        allow_origins=settings.cors_origins,
        allow_credentials=False,
        allow_methods=["GET", "POST", "DELETE", "OPTIONS"],
        allow_headers=["Authorization", "Content-Type", "Idempotency-Key"],
        # Retry-After lets the browser read the back-off on a 429.
        expose_headers=["X-Request-ID", "Retry-After"],
    )
    # Added last so it is outermost and also covers CORS preflights.
    app.add_middleware(RequestContextMiddleware, activity=activity)
    routers = [
        system.router,
        auth.router,
        shows.router,
        holds.router,
        orders.router,
        payments.router,
        webhooks.router,
        realtime.router,
        admin.router,
    ]
    # Test payments exist only outside production: there the route is not
    # merely refused, it is absent. It also refuses a real gateway (dev.py).
    if settings.app_env != "production":
        routers.append(dev.router)
    for router in routers:
        app.include_router(router)
    return app
