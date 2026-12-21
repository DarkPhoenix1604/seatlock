"""Buyer order cancellation and admin show cancellation. Both idempotent."""

from collections.abc import Callable
from datetime import timedelta
from typing import Any

from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from seatlock.config import Settings
from seatlock.core.clock import Clock
from seatlock.core.errors import CancelNotAllowedError, NotFoundError
from seatlock.db import SessionFactory
from seatlock.models import (
    Hold,
    HoldStatus,
    Order,
    OrderStatus,
    Seat,
    SeatStatus,
    Show,
    ShowStatus,
)
from seatlock.models.show import seat_version_seq
from seatlock.repositories import holds as hold_repo
from seatlock.repositories import orders as order_repo
from seatlock.services.effects import EffectRunner, Effects, RefundRequest
from seatlock.services.idempotency import IdempotencyContext, StoredResponse, run_idempotent
from seatlock.services.notifier import HoldMirror, SeatEvent
from seatlock.services.orders import OrderService, OrderView
from seatlock.services.settlement import Settlement
from seatlock.services.shows import ShowService, ShowView

_ALREADY_ENDED = frozenset(
    {OrderStatus.CANCELLED, OrderStatus.REFUND_PENDING, OrderStatus.REFUNDED, OrderStatus.FAILED}
)


class CancellationService:
    def __init__(
        self,
        sessions: SessionFactory,
        settings: Settings,
        clock: Clock,
        settlement: Settlement,
        effects: EffectRunner,
        orders: OrderService,
        shows: ShowService,
    ) -> None:
        self._sessions = sessions
        self._cutoff = timedelta(minutes=settings.cancel_cutoff_minutes)
        self._clock = clock
        self._settlement = settlement
        self._effects = effects
        self._orders = orders
        self._shows = shows

    async def cancel_order(
        self,
        user_id: int,
        order_id: int,
        idem: IdempotencyContext | None,
        render: Callable[[OrderView], Any],
    ) -> StoredResponse:
        now = self._clock.now()
        fx = Effects()
        async with self._sessions.begin() as session:

            async def work() -> int:
                order = await order_repo.lock_order(session, order_id)
                if order is None or order.user_id != user_id:
                    raise NotFoundError("No such order.")
                if order.status in _ALREADY_ENDED:
                    return order.id  # idempotent: report the current state
                show = (await order_repo.shows_of_holds(session, [order.hold_id]))[order.hold_id]
                if now > show.starts_at - self._cutoff:
                    raise CancelNotAllowedError(
                        f"Orders can be cancelled until {self._cutoff} before the show."
                    )
                await self._cancel_locked(session, order, now, fx, reason="cancelled")
                return order.id

            if idem is None:
                await work()
                stored = None
            else:
                stored, _ = await run_idempotent(
                    session,
                    idem,
                    now=now,
                    status=200,
                    work=work,
                    render=lambda _: {"order_id": order_id},
                )
        await self._effects.run(fx)
        # Replay or not, the response is the order's current state.
        view = await self._orders.get_order(user_id, order_id)
        return StoredResponse(200, render(view), replayed=bool(stored and stored.replayed))

    async def _cancel_locked(
        self, session: AsyncSession, order: Order, now: Any, fx: Effects, *, reason: str
    ) -> None:
        """Cancel one order whose row the caller has locked."""
        if order.status == OrderStatus.PAID:
            # Tickets void, seats back on sale now; the money follows via
            # Stripe and charge.refunded moves the order to refunded.
            await self._settlement.void_tickets(session, order, now, fx)
            order.status = OrderStatus.REFUND_PENDING
            order.cancelled_at = order.updated_at = now
            assert order.stripe_payment_intent_id is not None  # noqa: S101 - paid implies a PI
            fx.refunds.append(RefundRequest(order.id, order.stripe_payment_intent_id, reason))
        elif order.status == OrderStatus.CREATED:
            hold = await hold_repo.lock_hold(session, order.hold_id)
            if hold is not None and hold.status == HoldStatus.ACTIVE:
                freed = await hold_repo.release_hold_seats(session, hold.id)
                await hold_repo.end_hold(session, hold, HoldStatus.RELEASED, now)
                if freed.seat_ids:
                    fx.events.append(
                        SeatEvent("seat.released", hold.show_id, freed.seat_ids, freed.version, now)
                    )
                fx.mirrors.append(HoldMirror(hold.id, hold.show_id, freed.seat_ids, None))
                fx.hold_durations.append(("released", (now - hold.created_at).total_seconds()))
            order.status = OrderStatus.CANCELLED
            order.cancelled_at = order.updated_at = now
            if order.stripe_payment_intent_id:
                fx.cancel_intents.append(order.stripe_payment_intent_id)

    async def cancel_show(
        self,
        show_id: int,
        idem: IdempotencyContext | None,
        render: Callable[[ShowView], Any],
    ) -> StoredResponse:
        now = self._clock.now()
        fx = Effects()
        async with self._sessions.begin() as session:

            async def work() -> None:
                # Lock order: show (exclusive; hold creation takes it shared,
                # so no new hold can start while this runs) -> orders -> holds
                # -> seats.
                show = (
                    await session.execute(select(Show).where(Show.id == show_id).with_for_update())
                ).scalar_one_or_none()
                if show is None:
                    raise NotFoundError("No such show.")
                if show.status == ShowStatus.CANCELLED:
                    return
                show.status = ShowStatus.CANCELLED
                hold_ids = select(Hold.id).where(Hold.show_id == show_id).scalar_subquery()
                orders = (
                    await session.execute(
                        select(Order)
                        .where(
                            Order.hold_id.in_(hold_ids),
                            Order.status.in_([OrderStatus.CREATED, OrderStatus.PAID]),
                        )
                        .order_by(Order.id)
                        .with_for_update()
                    )
                ).scalars()
                for order in list(orders):
                    await self._cancel_locked(session, order, now, fx, reason="show_cancelled")
                active = (
                    await session.execute(
                        select(Hold)
                        .where(Hold.show_id == show_id, Hold.status == HoldStatus.ACTIVE)
                        .order_by(Hold.id)
                        .with_for_update()
                    )
                ).scalars()
                for hold in list(active):
                    freed = await hold_repo.release_hold_seats(session, hold.id)
                    await hold_repo.end_hold(session, hold, HoldStatus.RELEASED, now)
                    fx.mirrors.append(HoldMirror(hold.id, show_id, freed.seat_ids, None))
                    fx.hold_durations.append(("released", (now - hold.created_at).total_seconds()))
                # Booked seats of orders that were not ours to refund (none
                # should remain) and any stragglers go back to a clean state.
                await session.execute(
                    select(Seat.id)
                    .where(Seat.show_id == show_id)
                    .order_by(Seat.id)
                    .with_for_update()
                )
                reset = await session.execute(
                    update(Seat)
                    .where(Seat.show_id == show_id, Seat.status != SeatStatus.AVAILABLE)
                    .values(
                        status=SeatStatus.AVAILABLE,
                        current_hold_id=None,
                        version=seat_version_seq.next_value(),
                    )
                    .returning(Seat.id, Seat.version)
                )
                rows = reset.all()
                if rows:
                    fx.events.append(
                        SeatEvent(
                            "seat.released",
                            show_id,
                            sorted(r.id for r in rows),
                            max(r.version for r in rows),
                            now,
                        )
                    )

            if idem is None:
                await work()
            else:
                await run_idempotent(
                    session,
                    idem,
                    now=now,
                    status=200,
                    work=work,
                    render=lambda _: {"show_id": show_id},
                )
        await self._effects.run(fx)
        view = await self._shows.get(show_id)
        return StoredResponse(200, render(view), replayed=False)
