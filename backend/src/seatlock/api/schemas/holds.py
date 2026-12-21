"""Hold and seat-map bodies."""

from datetime import datetime
from typing import Literal

from pydantic import Field

from seatlock.api.schemas.common import Schema, StrictInput
from seatlock.services.availability import SeatMap
from seatlock.services.holds import HoldView


class CreateHoldIn(StrictInput):
    # Bounds and duplicates are checked in the service too, which owns the
    # rule; these give a clear 422 without a database round trip.
    seat_ids: list[int] = Field(min_length=1, max_length=10)


class HeldSeatOut(Schema):
    id: int
    row_label: str
    seat_number: int
    tier: str
    price_paise: int


class HoldOut(Schema):
    id: int
    show_id: int
    status: str
    expires_at: datetime
    created_at: datetime
    ended_at: datetime | None
    total_paise: int
    seats: list[HeldSeatOut]

    @classmethod
    def from_view(cls, view: HoldView) -> "HoldOut":
        hold = view.hold
        return cls(
            id=hold.id,
            show_id=hold.show_id,
            status=view.status,
            expires_at=hold.expires_at,
            created_at=hold.created_at,
            ended_at=hold.ended_at,
            total_paise=view.total_paise,
            seats=[HeldSeatOut.model_validate(s) for s in view.seats],
        )


class SeatStateOut(Schema):
    id: int
    row_label: str
    seat_number: int
    tier: str
    price_paise: int
    status: Literal["available", "held", "booked"]
    version: int


class SeatMapOut(Schema):
    show_id: int
    version: int
    seats: list[SeatStateOut]

    @classmethod
    def from_map(cls, seat_map: SeatMap) -> "SeatMapOut":
        return cls(
            show_id=seat_map.show_id,
            version=seat_map.version,
            seats=[SeatStateOut.model_validate(s) for s in seat_map.seats],
        )
