"""Order bodies. Note what is absent from CreateOrderIn: any amount."""

from datetime import datetime

from pydantic import BaseModel, ConfigDict

from seatlock.api.schemas.common import Schema
from seatlock.models import OrderStatus, TicketStatus
from seatlock.services.orders import OrderView


class CreateOrderIn(BaseModel):
    # Unknown fields are ignored, never honoured: a client that sends
    # "amount_paise": 1 gets an order priced from the seat rows like anyone
    # else. There is no field an amount could bind to.
    model_config = ConfigDict(extra="ignore")

    hold_id: int


class OrderSeatOut(Schema):
    id: int
    row_label: str
    seat_number: int
    tier: str
    price_paise: int


class TicketOut(Schema):
    id: int
    seat_id: int
    qr_payload: str
    status: TicketStatus


class OrderShowOut(Schema):
    id: int
    slug: str
    title: str
    venue: str
    starts_at: datetime


class OrderOut(Schema):
    id: int
    status: OrderStatus
    hold_id: int
    amount_paise: int
    currency: str
    client_secret: str | None
    last_payment_error: str | None
    show: OrderShowOut
    seats: list[OrderSeatOut]
    tickets: list[TicketOut]
    created_at: datetime
    updated_at: datetime
    cancelled_at: datetime | None

    @classmethod
    def from_view(cls, view: OrderView) -> "OrderOut":
        order = view.order
        return cls(
            id=order.id,
            status=order.status,
            hold_id=order.hold_id,
            amount_paise=order.amount_paise,
            currency=order.currency,
            client_secret=view.client_secret,
            last_payment_error=order.last_payment_error,
            show=OrderShowOut.model_validate(view.show),
            seats=[OrderSeatOut.model_validate(s) for s in view.seats],
            tickets=[TicketOut.model_validate(t) for t in view.tickets],
            created_at=order.created_at,
            updated_at=order.updated_at,
            cancelled_at=order.cancelled_at,
        )


class OrderPage(Schema):
    items: list[OrderOut]
    next_cursor: str | None
