"""Seat-map reads with lazy expiry applied."""

from dataclasses import dataclass

from seatlock.core.clock import Clock
from seatlock.core.errors import NotFoundError
from seatlock.db import SessionFactory
from seatlock.repositories import holds as hold_repo
from seatlock.repositories import shows as show_repo
from seatlock.services.holds import EffectiveSeatStatus, effective_seat_status


@dataclass(frozen=True)
class SeatState:
    id: int
    row_label: str
    seat_number: int
    tier: str
    price_paise: int
    status: EffectiveSeatStatus
    version: int


@dataclass(frozen=True)
class SeatMap:
    show_id: int
    # Highest seat version in the map. Clients compare an event's version
    # with the version of each seat it names and ignore stale events.
    version: int
    seats: list[SeatState]


class AvailabilityService:
    def __init__(self, sessions: SessionFactory, clock: Clock) -> None:
        self._sessions = sessions
        self._clock = clock

    async def seat_map(self, show_id: int) -> SeatMap:
        now = self._clock.now()
        async with self._sessions() as session:
            if await show_repo.get_show(session, show_id) is None:
                raise NotFoundError("No such show.")
            rows = await hold_repo.seat_map(session, show_id)
        seats = [
            SeatState(
                id=seat.id,
                row_label=seat.row_label,
                seat_number=seat.seat_number,
                tier=seat.tier,
                price_paise=seat.price_paise,
                status=effective_seat_status(seat, expires_at, now),
                version=seat.version,
            )
            for seat, expires_at in rows
        ]
        return SeatMap(show_id, max((s.version for s in seats), default=0), seats)
