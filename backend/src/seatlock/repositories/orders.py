"""Order and ticket queries. Lock order: order -> hold -> seats (see holds.py)."""

from collections.abc import Sequence
from datetime import datetime

from sqlalchemy import literal, select, tuple_
from sqlalchemy.ext.asyncio import AsyncSession

from seatlock.core.pagination import Cursor
from seatlock.models import Hold, HoldSeat, Order, OrderStatus, Seat, Show, Ticket


async def lock_order(session: AsyncSession, order_id: int) -> Order | None:
    result = await session.execute(select(Order).where(Order.id == order_id).with_for_update())
    return result.scalar_one_or_none()


async def lock_order_by_key(session: AsyncSession, user_id: int, key: str) -> Order | None:
    result = await session.execute(
        select(Order)
        .where(Order.user_id == user_id, Order.idempotency_key == key)
        .with_for_update()
    )
    return result.scalar_one_or_none()


async def lock_order_by_intent(session: AsyncSession, intent_id: str) -> Order | None:
    result = await session.execute(
        select(Order).where(Order.stripe_payment_intent_id == intent_id).with_for_update()
    )
    return result.scalar_one_or_none()


async def lock_unpaid_order_for_hold(session: AsyncSession, hold_id: int) -> Order | None:
    result = await session.execute(
        select(Order)
        .where(Order.hold_id == hold_id, Order.status == OrderStatus.CREATED)
        .with_for_update()
    )
    return result.scalar_one_or_none()


async def live_order_for_hold(session: AsyncSession, hold_id: int) -> Order | None:
    result = await session.execute(
        select(Order).where(
            Order.hold_id == hold_id, Order.status.in_([OrderStatus.CREATED, OrderStatus.PAID])
        )
    )
    return result.scalar_one_or_none()


async def lock_seats_of_hold(session: AsyncSession, hold_id: int) -> list[Seat]:
    # Ascending id, like every seat lock (see repositories/holds.py).
    result = await session.execute(
        select(Seat)
        .join(HoldSeat, HoldSeat.seat_id == Seat.id)
        .where(HoldSeat.hold_id == hold_id)
        .order_by(Seat.id)
        .with_for_update(of=Seat)
        .execution_options(populate_existing=True)
    )
    return list(result.scalars())


async def seats_of_holds(session: AsyncSession, hold_ids: Sequence[int]) -> dict[int, list[Seat]]:
    result = await session.execute(
        select(HoldSeat.hold_id, Seat)
        .join(Seat, Seat.id == HoldSeat.seat_id)
        .where(HoldSeat.hold_id.in_(hold_ids))
        .order_by(Seat.id)
    )
    seats: dict[int, list[Seat]] = {hold_id: [] for hold_id in hold_ids}
    for hold_id, seat in result.all():
        seats[hold_id].append(seat)
    return seats


async def tickets_of_orders(
    session: AsyncSession, order_ids: Sequence[int]
) -> dict[int, list[Ticket]]:
    result = await session.execute(
        select(Ticket).where(Ticket.order_id.in_(order_ids)).order_by(Ticket.id)
    )
    tickets: dict[int, list[Ticket]] = {order_id: [] for order_id in order_ids}
    for ticket in result.scalars():
        tickets[ticket.order_id].append(ticket)
    return tickets


async def shows_of_holds(session: AsyncSession, hold_ids: Sequence[int]) -> dict[int, Show]:
    result = await session.execute(
        select(Hold.id, Show).join(Show, Show.id == Hold.show_id).where(Hold.id.in_(hold_ids))
    )
    return dict(result.tuples().all())


async def list_orders(
    session: AsyncSession, user_id: int, cursor: Cursor | None, limit: int
) -> list[Order]:
    query = select(Order).where(Order.user_id == user_id)
    if cursor is not None:
        query = query.where(
            tuple_(Order.created_at, Order.id) < tuple_(literal(cursor.at), literal(cursor.id))
        )
    result = await session.execute(
        query.order_by(Order.created_at.desc(), Order.id.desc()).limit(limit + 1)
    )
    return list(result.scalars())


async def stale_unpaid_orders(session: AsyncSession, before: datetime, limit: int) -> list[Order]:
    result = await session.execute(
        select(Order)
        .where(
            Order.status == OrderStatus.CREATED,
            Order.created_at <= before,
            Order.stripe_payment_intent_id.is_not(None),
        )
        .order_by(Order.id)
        .limit(limit)
    )
    return list(result.scalars())


async def ended_orders_to_confirm(
    session: AsyncSession, before: datetime, limit: int
) -> list[Order]:
    """Failed or cancelled orders whose PaymentIntent Stripe has not yet
    confirmed canceled: the buyer may have paid without a webhook arriving."""
    result = await session.execute(
        select(Order)
        .where(
            Order.status.in_([OrderStatus.FAILED, OrderStatus.CANCELLED]),
            Order.intent_closed_at.is_(None),
            Order.stripe_payment_intent_id.is_not(None),
            Order.updated_at <= before,
        )
        .order_by(Order.id)
        .limit(limit)
    )
    return list(result.scalars())


async def refunds_to_retry(session: AsyncSession, before: datetime, limit: int) -> list[Order]:
    result = await session.execute(
        select(Order)
        .where(
            Order.status == OrderStatus.REFUND_PENDING,
            Order.stripe_refund_id.is_(None),
            Order.stripe_payment_intent_id.is_not(None),
            Order.updated_at <= before,
        )
        .order_by(Order.id)
        .limit(limit)
    )
    return list(result.scalars())
