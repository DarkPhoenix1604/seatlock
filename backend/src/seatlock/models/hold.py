"""Seat holds: a short-lived claim on seats while the buyer pays."""

from datetime import datetime

from sqlalchemy import BigInteger, ForeignKey, Identity, Index, text
from sqlalchemy.orm import Mapped, mapped_column

from seatlock.models.base import Base, str_enum
from seatlock.models.enums import HoldStatus


class Hold(Base):
    __tablename__ = "holds"
    __table_args__ = (
        # At most one active hold per user per show, enforced by the database:
        # two concurrent hold requests from the same user both pass the
        # "do I already have one?" check, and only this index stops the second.
        Index(
            "uq_holds_one_active_per_user_show",
            "user_id",
            "show_id",
            unique=True,
            postgresql_where=text("status = 'active'"),
        ),
        # The sweeper's scan: active holds by expiry, nothing else.
        Index(
            "ix_holds_active_expires_at",
            "expires_at",
            postgresql_where=text("status = 'active'"),
        ),
    )

    id: Mapped[int] = mapped_column(BigInteger, Identity(), primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    show_id: Mapped[int] = mapped_column(ForeignKey("shows.id", ondelete="CASCADE"), index=True)
    status: Mapped[HoldStatus] = mapped_column(
        str_enum(HoldStatus, "hold_status"), default=HoldStatus.ACTIVE
    )
    expires_at: Mapped[datetime]
    created_at: Mapped[datetime]
    ended_at: Mapped[datetime | None]


class HoldSeat(Base):
    __tablename__ = "hold_seats"

    hold_id: Mapped[int] = mapped_column(
        ForeignKey("holds.id", ondelete="CASCADE"), primary_key=True
    )
    seat_id: Mapped[int] = mapped_column(
        ForeignKey("seats.id", ondelete="CASCADE"), primary_key=True, index=True
    )
