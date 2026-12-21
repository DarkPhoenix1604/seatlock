"""Wires infrastructure and services together for the API, the worker and tests."""

from dataclasses import dataclass

from redis.asyncio import Redis
from sqlalchemy.ext.asyncio import AsyncEngine

from seatlock.config import Settings
from seatlock.core.clock import Clock, SystemClock
from seatlock.core.redis_guard import RedisGuard
from seatlock.core.security import TokenIssuer
from seatlock.db import SessionFactory, create_engine, create_session_factory
from seatlock.migrations_info import head_revision
from seatlock.payments import PaymentGateway
from seatlock.payments.fake import FakeGateway
from seatlock.payments.stripe_gateway import StripeGateway
from seatlock.services.auth import AuthService
from seatlock.services.availability import AvailabilityService
from seatlock.services.cache import HoldMirrorWriter, JsonCache, SeatCacheInvalidator
from seatlock.services.cancellation import CancellationService
from seatlock.services.effects import EffectRunner
from seatlock.services.health import HealthService
from seatlock.services.holds import HoldService
from seatlock.services.notifier import SeatNotifier
from seatlock.services.orders import OrderService
from seatlock.services.ratelimit import RateLimiter
from seatlock.services.realtime import SeatHub, SeatPublisher, SeatSubscriber
from seatlock.services.seed import SeedService
from seatlock.services.settlement import Settlement
from seatlock.services.shows import ShowService
from seatlock.services.sweeper import Sweeper
from seatlock.services.webhooks import WebhookService


@dataclass
class Container:
    settings: Settings
    clock: Clock
    engine: AsyncEngine
    sessions: SessionFactory
    redis: Redis
    redis_guard: RedisGuard
    limiter: RateLimiter
    gateway: PaymentGateway
    notifier: SeatNotifier
    health: HealthService
    auth: AuthService
    shows: ShowService
    seed: SeedService
    holds: HoldService
    availability: AvailabilityService
    orders: OrderService
    cancellation: CancellationService
    webhooks: WebhookService
    sweeper: Sweeper
    hub: SeatHub
    subscriber: SeatSubscriber

    async def close(self) -> None:
        await self.redis.aclose()
        await self.engine.dispose()


def create_redis(url: str) -> Redis:
    # Short timeouts: Redis is optional, so a slow Redis must not become a slow
    # API. Health-check pings keep managed Redis from silently dropping the
    # pooled connection while idle.
    return Redis.from_url(
        url,
        decode_responses=True,
        socket_timeout=0.5,
        socket_connect_timeout=0.5,
        health_check_interval=30,
    )


def create_gateway(settings: Settings) -> PaymentGateway:
    # The real client only when a (test-mode) key is configured; otherwise the
    # in-memory fake, so the app boots and the tests pass with no account.
    if settings.stripe_secret_key is not None:
        return StripeGateway(settings.stripe_secret_key.get_secret_value())
    return FakeGateway()


def build_container(
    settings: Settings, *, clock: Clock | None = None, gateway: PaymentGateway | None = None
) -> Container:
    engine = create_engine(settings)
    sessions = create_session_factory(engine)
    redis = create_redis(settings.redis_url)
    clock = clock or SystemClock()
    gateway = gateway or create_gateway(settings)
    guard = RedisGuard(redis)
    cache = JsonCache(guard)
    notifier = SeatNotifier()
    notifier.subscribe(SeatCacheInvalidator(cache))
    notifier.subscribe_holds(HoldMirrorWriter(guard, clock, settings))
    hub = SeatHub()
    notifier.subscribe(SeatPublisher(guard, hub))
    effects = EffectRunner(sessions, gateway, notifier)
    settlement = Settlement(settings)
    shows = ShowService(sessions, clock)
    orders = OrderService(sessions, clock, gateway, effects)
    webhooks = WebhookService(sessions, settings, clock, settlement, effects)
    return Container(
        settings=settings,
        clock=clock,
        engine=engine,
        sessions=sessions,
        redis=redis,
        redis_guard=guard,
        limiter=RateLimiter(guard, clock),
        gateway=gateway,
        notifier=notifier,
        health=HealthService(sessions, redis, head_revision()),
        auth=AuthService(sessions, settings, clock, TokenIssuer(settings, clock)),
        shows=shows,
        seed=SeedService(sessions, settings, clock),
        holds=HoldService(sessions, settings, clock, effects),
        availability=AvailabilityService(sessions, settings, clock, cache),
        orders=orders,
        cancellation=CancellationService(
            sessions, settings, clock, settlement, effects, orders, shows
        ),
        webhooks=webhooks,
        sweeper=Sweeper(sessions, settings, clock, effects, gateway, webhooks),
        hub=hub,
        subscriber=SeatSubscriber(redis, guard, hub),
    )
