"""Payment transitions, shared by the webhook and the reconciler.

Every function runs inside the caller's transaction, after the caller has
locked the order row, and only ever moves an order forward:

    created -> paid -> refund_pending -> refunded
    created -> failed | cancelled          (and a late payment on those -> refund_pending)

so a duplicate, late or out-of-order event can never undo a later state
(paid never becomes failed; refunded never becomes anything).
"""

import logging
from dataclasses import dataclass
from datetime import datetime

from sqlalchemy.ext.asyncio import AsyncSession

from seatlock.config import Settings
from seatlock.core.security import sign
from seatlock.models import (
    Hold,
    HoldStatus,
    Order,
    OrderStatus,
    Seat,
    SeatStatus,
    Ticket,
    TicketStatus,
)
from seatlock.models.show import seat_version_seq
from seatlock.repositories import holds as hold_repo
from seatlock.repositories import orders as repo
from seatlock.services.effects import Effects, RefundRequest
from seatlock.services.notifier import HoldMirror, SeatEvent

logger = logging.getLogger(__name__)

# Orders that already received money; a later "succeeded" is a duplicate.
_MONEY_RECEIVED = frozenset({OrderStatus.PAID, OrderStatus.REFUND_PENDING, OrderStatus.REFUNDED})


@dataclass(frozen=True)
class IntentFacts:
    """The parts of a PaymentIntent (or Charge) the transitions look at."""

    intent_id: str
    amount: int
    currency: str
    error: str | None = None
    fully_refunded: bool = False


def qr_payload(secret: str, ticket_id: int, show_id: int, seat_id: int) -> str:
    """Signed, self-contained ticket code: a scanner can verify it offline."""
    body = f"SL1.{ticket_id}.{show_id}.{seat_id}"
    return f"{body}.{sign(secret, body)}"


class Settlement:
    def __init__(self, settings: Settings) -> None:
        self._qr_secret = settings.qr_signing_secret.get_secret_value()

    def amount_matches(self, order: Order, facts: IntentFacts) -> bool:
        if facts.amount == order.amount_paise and facts.currency.lower() == order.currency:
            return True
        logger.error(
            "payment amount does not match order",
            extra={"order_id": order.id, "intent": facts.intent_id},
        )
        return False

    async def succeeded(
        self, session: AsyncSession, order: Order, facts: IntentFacts, now: datetime, fx: Effects
    ) -> None:
        if order.status in _MONEY_RECEIVED or not self.amount_matches(order, facts):
            return
        # Lock order: order (held by the caller) -> hold -> seats.
        hold = await hold_repo.lock_hold(session, order.hold_id)
        seats = await repo.lock_seats_of_hold(session, order.hold_id)
        assert hold is not None  # noqa: S101 - FK guarantees it
        still_ours = (
            order.status == OrderStatus.CREATED
            and hold.status == HoldStatus.ACTIVE
            and hold.expires_at > now
            and all(seat.current_hold_id == hold.id for seat in seats)
        )
        if still_ours:
            await self._book(session, order, hold, seats, now, fx)
            fx.payment_results.append("succeeded")
            return
        # The money arrived after the hold ended (or after the buyer
        # cancelled). The seats may already belong to someone else, so they
        # are not touched: the buyer is refunded instead. Never a double sale.
        order.status = OrderStatus.REFUND_PENDING
        order.updated_at = now
        fx.payment_results.append("late")
        fx.refunds.append(RefundRequest(order.id, facts.intent_id, "late_payment"))

    async def _book(
        self,
        session: AsyncSession,
        order: Order,
        hold: Hold,
        seats: list[Seat],
        now: datetime,
        fx: Effects,
    ) -> None:
        version = 0
        for seat in seats:
            seat.status = SeatStatus.BOOKED
            seat.current_hold_id = None
            seat.version = await session.scalar(seat_version_seq.next_value()) or 0
            version = max(version, seat.version)
        for seat in seats:
            # The partial unique index on tickets(seat_id) WHERE valid would
            # reject a second valid ticket here even if every check above had
            # a bug.
            ticket = Ticket(
                order_id=order.id,
                seat_id=seat.id,
                qr_payload="",
                status=TicketStatus.VALID,
                created_at=now,
            )
            session.add(ticket)
            await session.flush()
            ticket.qr_payload = qr_payload(self._qr_secret, ticket.id, hold.show_id, seat.id)
        await hold_repo.end_hold(session, hold, HoldStatus.CONVERTED, now)
        order.status = OrderStatus.PAID
        order.updated_at = now
        seat_ids = [seat.id for seat in seats]
        fx.events.append(SeatEvent("seat.booked", hold.show_id, seat_ids, version, now))
        fx.mirrors.append(HoldMirror(hold.id, hold.show_id, seat_ids, None))
        fx.hold_durations.append(("converted", (now - hold.created_at).total_seconds()))

    def payment_failed(self, order: Order, facts: IntentFacts, now: datetime, fx: Effects) -> None:
        # The order stays `created` and the hold keeps its seats until its TTL,
        # so the buyer can retry with another card on the same PaymentIntent.
        if order.status != OrderStatus.CREATED:
            return
        order.last_payment_error = (facts.error or "Payment failed.")[:500]
        order.updated_at = now
        fx.payment_results.append("failed")

    async def canceled(
        self, session: AsyncSession, order: Order, now: datetime, fx: Effects
    ) -> None:
        if order.status != OrderStatus.CREATED:
            return
        order.status = OrderStatus.FAILED
        order.updated_at = now
        fx.payment_results.append("canceled")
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

    async def refunded(
        self,
        session: AsyncSession,
        order: Order,
        facts: IntentFacts,
        now: datetime,
        fx: Effects,
    ) -> None:
        if not facts.fully_refunded:
            return
        if order.status == OrderStatus.PAID:
            # Refunded from the Stripe dashboard rather than through us: the
            # tickets must stop being valid and the seats go back on sale.
            await self.void_tickets(session, order, now, fx)
        if order.status in (OrderStatus.PAID, OrderStatus.REFUND_PENDING):
            order.status = OrderStatus.REFUNDED
            order.updated_at = now

    async def void_tickets(
        self, session: AsyncSession, order: Order, now: datetime, fx: Effects
    ) -> None:
        """Cancel an order's valid tickets and put their seats back on sale."""
        tickets = (await repo.tickets_of_orders(session, [order.id]))[order.id]
        valid = [t for t in tickets if t.status == TicketStatus.VALID]
        if not valid:
            return
        seats = await hold_repo.lock_seat_rows(session, sorted(t.seat_id for t in valid))
        version = 0
        for seat in seats:
            if seat.status == SeatStatus.BOOKED:
                seat.status = SeatStatus.AVAILABLE
                seat.version = await session.scalar(seat_version_seq.next_value()) or 0
                version = max(version, seat.version)
        for ticket in valid:
            ticket.status = TicketStatus.CANCELLED
        await session.flush()
        if seats:
            fx.events.append(
                SeatEvent("seat.released", seats[0].show_id, [s.id for s in seats], version, now)
            )
