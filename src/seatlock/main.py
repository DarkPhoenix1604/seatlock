"""API application factory."""

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from seatlock.api.routers import system
from seatlock.config import Settings, get_settings
from seatlock.container import build_container
from seatlock.core.clock import Clock, utc_now
from seatlock.core.errors import install_error_handlers
from seatlock.core.logging import configure_logging
from seatlock.core.middleware import RequestContextMiddleware


def create_app(settings: Settings | None = None, *, clock: Clock = utc_now) -> FastAPI:
    settings = settings or get_settings()
    configure_logging(settings.log_level)

    @asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncIterator[None]:
        container = build_container(settings, clock=clock)
        app.state.container = container
        try:
            yield
        finally:
            await container.close()

    app = FastAPI(title="SeatLock", version="0.1.0", lifespan=lifespan)
    install_error_handlers(app)
    app.add_middleware(
        CORSMiddleware,
        allow_origins=settings.cors_origins,
        allow_methods=["*"],
        allow_headers=["Authorization", "Content-Type", "Idempotency-Key", "X-Request-ID"],
        expose_headers=["X-Request-ID", "Retry-After"],
    )
    # Added last so it is outermost and also covers CORS preflights.
    app.add_middleware(RequestContextMiddleware)
    app.include_router(system.router)
    return app
