"""Show catalogue and admin show-creation bodies."""

from datetime import datetime

from pydantic import AwareDatetime, Field

from seatlock.api.schemas.common import Schema, StrictInput
from seatlock.models import ShowStatus
from seatlock.services.shows import ShowView


class TierOut(Schema):
    tier: str
    price_paise: int
    seats_total: int
    seats_available: int


class ShowOut(Schema):
    id: int
    slug: str
    title: str
    venue: str
    starts_at: datetime
    status: ShowStatus
    created_at: datetime
    seats_total: int
    seats_available: int
    min_price_paise: int | None
    tiers: list[TierOut]

    @classmethod
    def from_view(cls, view: ShowView) -> "ShowOut":
        show = view.show
        return cls(
            id=show.id,
            slug=show.slug,
            title=show.title,
            venue=show.venue,
            starts_at=show.starts_at,
            status=show.status,
            created_at=show.created_at,
            seats_total=view.seats_total,
            seats_available=view.seats_available,
            min_price_paise=view.min_price_paise,
            tiers=[TierOut.model_validate(t) for t in view.tiers],
        )


class ShowPage(Schema):
    items: list[ShowOut]
    next_cursor: str | None


class RowIn(StrictInput):
    label: str = Field(pattern=r"^[A-Z]{1,3}$", description="Row label, e.g. A or AA")
    count: int = Field(ge=1, le=80)
    tier: str = Field(min_length=1, max_length=40)
    # Integer paise; a float can never reach the money columns.
    price_paise: int = Field(gt=0, le=100_000_000)


class CreateShowIn(StrictInput):
    title: str = Field(min_length=1, max_length=200)
    venue: str = Field(min_length=1, max_length=200)
    starts_at: AwareDatetime
    slug: str | None = Field(default=None, pattern=r"^[a-z0-9]+(-[a-z0-9]+)*$", max_length=120)
    rows: list[RowIn] = Field(min_length=1, max_length=60)
