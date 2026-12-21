"""Shows and their seats."""

from datetime import datetime

from sqlalchemy import (
    BigInteger,
    CheckConstraint,
    ForeignKey,
    Identity,
    Index,
    Integer,
    Sequence,
    String,
    UniqueConstraint,
    func,
)
from sqlalchemy.orm import Mapped, mapped_column

from seatlock.models.base import Base, str_enum
from seatlock.models.enums import SeatStatus, ShowStatus

# One sequence for all seats: every seat write takes the next value, so a
# seat's version only grows, and a client can drop any event older than the
# version it already shows for that seat. A per-show counter would need a lock
# on the show row and serialise every hold on the show.
seat_version_seq = Sequence("seat_version_seq", metadata=Base.metadata)


class Show(Base):
    __tablename__ = "shows"

    id: Mapped[int] = mapped_column(BigInteger, Identity(), primary_key=True)
    slug: Mapped[str] = mapped_column(String(120), unique=True)
    title: Mapped[str] = mapped_column(String(200))
    venue: Mapped[str] = mapped_column(String(200))
    starts_at: Mapped[datetime] = mapped_column(index=True)
    status: Mapped[ShowStatus] = mapped_column(
        str_enum(ShowStatus, "show_status"), default=ShowStatus.SCHEDULED
    )
    created_by: Mapped[int] = mapped_column(ForeignKey("users.id"))
    created_at: Mapped[datetime] = mapped_column(server_default=func.now())


class Seat(Base):
    """The authoritative lock state of a seat.

    Holds and hold_seats record history and ownership; *this* row decides
    whether a seat can be taken, and every decision about it is made while
    holding its row lock.
    """

    __tablename__ = "seats"
    __table_args__ = (
        UniqueConstraint("show_id", "row_label", "seat_number"),
        CheckConstraint("price_paise > 0", name="price_positive"),
        # A seat is held exactly when it points at a hold. Without this, a
        # bug could leave a seat "held" by nobody (unsellable forever) or
        # "available" while still owned by a hold (sold twice).
        CheckConstraint("(status = 'held') = (current_hold_id IS NOT NULL)", name="held_iff_hold"),
    )

    id: Mapped[int] = mapped_column(BigInteger, Identity(), primary_key=True)
    # Indexed by ix_seats_show_id_id below, which also serves ORDER BY id.
    show_id: Mapped[int] = mapped_column(ForeignKey("shows.id", ondelete="CASCADE"))
    row_label: Mapped[str] = mapped_column(String(8))
    seat_number: Mapped[int] = mapped_column(Integer)
    tier: Mapped[str] = mapped_column(String(40))
    price_paise: Mapped[int] = mapped_column(BigInteger)
    status: Mapped[SeatStatus] = mapped_column(
        str_enum(SeatStatus, "seat_status"), default=SeatStatus.AVAILABLE
    )
    current_hold_id: Mapped[int | None] = mapped_column(ForeignKey("holds.id"), index=True)
    version: Mapped[int] = mapped_column(
        BigInteger, seat_version_seq, server_default=seat_version_seq.next_value()
    )


Index("ix_seats_show_id_id", Seat.show_id, Seat.id)
