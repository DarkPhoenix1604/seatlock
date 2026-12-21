"""Orders: one payment attempt for one hold.

Creation is two-phase so that no database transaction stays open across the
Stripe call (row locks held for a network round trip would stall every other
buyer of those seats, and a slow Stripe would exhaust the connection pool):

    A. insert the order (status created, no PaymentIntent yet), commit
    B. create the PaymentIntent with Stripe idempotency key pi-create:{order_id}
    C. store the PaymentIntent id, commit, return the client secret

If B fails the client gets 502; retrying with the same Idempotency-Key finds
the order from A and resumes at B, and the Stripe key makes B return the same
PaymentIntent if the first attempt did reach Stripe.
"""

import hashlib
import json
import logging
from dataclasses import dataclass, field
from typing import Any

from sqlalchemy.exc import IntegrityError

from seatlock.core.clock import Clock
from seatlock.core.errors import (
    HoldExpiredError,
    IdempotencyKeyReusedError,
    NotFoundError,
    OrderExistsError,
    StripeUnavailableError,
)
from seatlock.core.pagination import Page, decode_cursor, encode_cursor
from seatlock.db import SessionFactory
from seatlock.models import HoldStatus, Order, OrderStatus, Seat, Show, Ticket
from seatlock.payments import PaymentGateway, PaymentGatewayError
from seatlock.repositories import holds as hold_repo
from seatlock.repositories import orders as repo
from seatlock.services.effects import EffectRunner, Effects

logger = logging.getLogger(__name__)

CURRENCY = "inr"


@dataclass(frozen=True)
class OrderView:
    order: Order
    show: Show
    seats: list[Seat]
    tickets: list[Ticket] = field(default_factory=list)
    client_secret: str | None = None


def order_request_hash(hold_id: int) -> str:
    # Only hold_id is hashed: it is the whole request body. Any client-sent
    # amount is not part of the schema at all, so it cannot change the hash
    # or the price.
    return hashlib.sha256(json.dumps({"hold_id": hold_id}).encode()).hexdigest()


class OrderService:
    def __init__(
        self,
        sessions: SessionFactory,
        clock: Clock,
        gateway: PaymentGateway,
        effects: EffectRunner,
    ) -> None:
        self._sessions = sessions
        self._clock = clock
        self._gateway = gateway
        self._effects = effects

    async def create_order(self, user_id: int, hold_id: int, idempotency_key: str) -> OrderView:
        request_hash = order_request_hash(hold_id)
        order = await self._find_or_insert(user_id, hold_id, idempotency_key, request_hash)
        if order.status != OrderStatus.CREATED:
            # A replay after the order settled: report it, no new payment.
            return await self.get_order(user_id, order.id)
        intent = await self._ensure_intent(order)
        view = await self.get_order(user_id, order.id)
        return OrderView(view.order, view.show, view.seats, view.tickets, intent)

    async def _find_or_insert(
        self, user_id: int, hold_id: int, key: str, request_hash: str
    ) -> Order:
        now = self._clock.now()
        try:
            async with self._sessions.begin() as session:
                existing = await repo.lock_order_by_key(session, user_id, key)
                if existing is not None:
                    if existing.request_hash != request_hash:
                        raise IdempotencyKeyReusedError(
                            "This Idempotency-Key was already used with a different request."
                        )
                    return existing

                # Lock order: no order row is locked yet; hold, then seats.
                hold = await hold_repo.lock_hold(session, hold_id)
                if hold is None or hold.user_id != user_id:
                    raise NotFoundError("No such hold.")
                live = await repo.live_order_for_hold(session, hold_id)
                if live is not None:
                    raise OrderExistsError(
                        "This hold already has an order; retry with its Idempotency-Key.",
                        order_id=live.id,
                    )
                if hold.status != HoldStatus.ACTIVE or hold.expires_at <= now:
                    raise HoldExpiredError("This hold has ended; hold the seats again.")
                seats = await repo.lock_seats_of_hold(session, hold_id)
                if not seats or any(seat.current_hold_id != hold.id for seat in seats):
                    raise HoldExpiredError("Some seats in this hold are no longer yours.")

                order = Order(
                    user_id=user_id,
                    hold_id=hold_id,
                    status=OrderStatus.CREATED,
                    # Server-side, from the seat rows: the client never sends
                    # an amount, and integer paise never meet a float.
                    amount_paise=sum(seat.price_paise for seat in seats),
                    currency=CURRENCY,
                    idempotency_key=key,
                    request_hash=request_hash,
                    created_at=now,
                    updated_at=now,
                )
                session.add(order)
            return order
        except IntegrityError as exc:
            constraint = str(exc.orig)
            if "uq_orders_user_id_idempotency_key" in constraint:
                # A concurrent request with the same key won the insert.
                async with self._sessions() as session:
                    winner = await repo.lock_order_by_key(session, user_id, key)
                if winner is None or winner.request_hash != request_hash:
                    raise IdempotencyKeyReusedError(
                        "This Idempotency-Key was already used with a different request."
                    ) from exc
                return winner
            if "uq_orders_one_live_per_hold" in constraint:
                async with self._sessions() as session:
                    live = await repo.live_order_for_hold(session, hold_id)
                raise OrderExistsError(
                    "This hold already has an order; retry with its Idempotency-Key.",
                    order_id=live.id if live else None,
                ) from exc
            raise

    async def _ensure_intent(self, order: Order) -> str | None:
        try:
            if order.stripe_payment_intent_id is not None:
                # Replay of a completed create: same PaymentIntent, fresh secret.
                existing = await self._gateway.retrieve_payment_intent(
                    order.stripe_payment_intent_id
                )
                return existing.client_secret
            intent = await self._gateway.create_payment_intent(
                amount=order.amount_paise,
                currency=order.currency,
                description=f"SeatLock order {order.id}",
                metadata={
                    "order_id": str(order.id),
                    "hold_id": str(order.hold_id),
                    "user_id": str(order.user_id),
                },
                idempotency_key=f"pi-create:{order.id}",
            )
        except PaymentGatewayError as exc:
            logger.warning("stripe unavailable", extra={"order_id": order.id})
            raise StripeUnavailableError(
                "The payment provider is unavailable. Retry with the same Idempotency-Key."
            ) from exc

        fx = Effects()
        async with self._sessions.begin() as session:
            current = await repo.lock_order(session, order.id)
            assert current is not None  # noqa: S101 - orders are never deleted
            if current.stripe_payment_intent_id is None:
                current.stripe_payment_intent_id = intent.id
                current.updated_at = self._clock.now()
            settled_meanwhile = current.status != OrderStatus.CREATED
            if settled_meanwhile:
                # The sweeper failed this order while Stripe was answering.
                fx.cancel_intents.append(intent.id)
        if settled_meanwhile:
            await self._effects.run(fx)
            raise HoldExpiredError("This hold ended while the payment was being prepared.")
        return intent.client_secret

    async def get_order(self, user_id: int, order_id: int) -> OrderView:
        async with self._sessions() as session:
            order = await session.get(Order, order_id)
            # Owner-only, enforced here and not by the route: another user's
            # order is indistinguishable from a missing one.
            if order is None or order.user_id != user_id:
                raise NotFoundError("No such order.")
            views = await self._views(session, [order])
        return views[0]

    async def list_orders(self, user_id: int, limit: int, cursor: str | None) -> Page[OrderView]:
        async with self._sessions() as session:
            orders = await repo.list_orders(session, user_id, decode_cursor(cursor), limit)
            has_more = len(orders) > limit
            orders = orders[:limit]
            views = await self._views(session, orders)
        next_cursor = None
        if has_more:
            next_cursor = encode_cursor(orders[-1].created_at, orders[-1].id)
        return Page(views, next_cursor)

    async def _views(self, session: Any, orders: list[Order]) -> list[OrderView]:
        if not orders:
            return []
        hold_ids = [o.hold_id for o in orders]
        seats = await repo.seats_of_holds(session, hold_ids)
        shows = await repo.shows_of_holds(session, hold_ids)
        tickets = await repo.tickets_of_orders(session, [o.id for o in orders])
        return [OrderView(o, shows[o.hold_id], seats[o.hold_id], tickets[o.id]) for o in orders]
