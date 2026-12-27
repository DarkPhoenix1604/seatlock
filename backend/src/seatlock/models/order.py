"""Orders (one payment attempt for one hold) and the tickets they produce."""

from datetime import datetime

from sqlalchemy import (
    BigInteger,
    CheckConstraint,
    ForeignKey,
    Identity,
    Index,
    String,
    Text,
    UniqueConstraint,
    text,
)
from sqlalchemy.orm import Mapped, mapped_column

from seatlock.models.base import Base, str_enum
from seatlock.models.enums import OrderStatus, TicketStatus


class Order(Base):
    __tablename__ = "orders"
    __table_args__ = (
        # Client retries are safe: the same key from the same user can only
        # ever name one order. Scoped per user so two users who happen to pick
        # the same key never collide (or see each other's order).
        UniqueConstraint("user_id", "idempotency_key"),
        # One live payment attempt per hold: without it, two requests with
        # different keys could create two PaymentIntents and charge twice.
        Index(
            "uq_orders_one_live_per_hold",
            "hold_id",
            unique=True,
            postgresql_where=text("status IN ('created', 'paid')"),
        ),
        CheckConstraint("amount_paise > 0", name="amount_positive"),
        # The reconciler's scan: unpaid orders by age.
        Index(
            "ix_orders_created_by_age",
            "created_at",
            postgresql_where=text("status = 'created'"),
        ),
        Index("ix_orders_user_id_created_at_id", "user_id", "created_at", "id"),
        # The reconciler's other scan: ended orders whose PaymentIntent might
        # still have taken money. Rows leave it once Stripe confirms the intent
        # is canceled, so it stays small.
        Index(
            "ix_orders_intent_unconfirmed",
            "updated_at",
            postgresql_where=text(
                "status IN ('failed', 'cancelled') AND intent_closed_at IS NULL"
                " AND stripe_payment_intent_id IS NOT NULL"
            ),
        ),
    )

    id: Mapped[int] = mapped_column(BigInteger, Identity(), primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    hold_id: Mapped[int] = mapped_column(ForeignKey("holds.id"), index=True)
    status: Mapped[OrderStatus] = mapped_column(
        str_enum(OrderStatus, "order_status"), default=OrderStatus.CREATED
    )
    # Integer paise, never floats; always computed server-side from seat prices.
    amount_paise: Mapped[int] = mapped_column(BigInteger)
    currency: Mapped[str] = mapped_column(String(3), default="inr", server_default="inr")
    # Unique: one PaymentIntent belongs to exactly one order, so a webhook for
    # it can never settle a different order.
    stripe_payment_intent_id: Mapped[str | None] = mapped_column(String(255), unique=True)
    stripe_refund_id: Mapped[str | None] = mapped_column(String(255), unique=True)
    idempotency_key: Mapped[str] = mapped_column(String(255))
    request_hash: Mapped[str] = mapped_column(String(64))
    last_payment_error: Mapped[str | None] = mapped_column(Text)
    created_at: Mapped[datetime]
    updated_at: Mapped[datetime]
    cancelled_at: Mapped[datetime | None]
    # When Stripe confirmed this failed or cancelled order's PaymentIntent is
    # canceled, so it can never take money. Until then the reconciler checks.
    intent_closed_at: Mapped[datetime | None]


class Ticket(Base):
    __tablename__ = "tickets"
    __table_args__ = (
        # The last line of defence against a double sale: whatever a bug in
        # the application does, Postgres refuses a second *valid* ticket for a
        # seat. Partial, so a cancelled ticket does not block resale.
        Index(
            "uq_tickets_one_valid_per_seat",
            "seat_id",
            unique=True,
            postgresql_where=text("status = 'valid'"),
        ),
    )

    id: Mapped[int] = mapped_column(BigInteger, Identity(), primary_key=True)
    order_id: Mapped[int] = mapped_column(ForeignKey("orders.id"), index=True)
    seat_id: Mapped[int] = mapped_column(ForeignKey("seats.id"), index=True)
    qr_payload: Mapped[str] = mapped_column(Text)
    status: Mapped[TicketStatus] = mapped_column(
        str_enum(TicketStatus, "ticket_status"), default=TicketStatus.VALID
    )
    created_at: Mapped[datetime]
