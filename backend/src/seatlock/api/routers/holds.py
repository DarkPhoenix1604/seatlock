"""Seat holds and the seat map."""

from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse

from seatlock.api.deps import ContainerDep, CurrentUser, IdempotencyKey
from seatlock.api.schemas.holds import CreateHoldIn, HoldOut, SeatMapOut
from seatlock.services.idempotency import IdempotencyContext, request_hash

router = APIRouter(tags=["holds"])


@router.get("/shows/{show_id}/seats")
async def seat_map(show_id: int, container: ContainerDep) -> SeatMapOut:
    return SeatMapOut.from_map(await container.availability.seat_map(show_id))


@router.post("/shows/{show_id}/holds", status_code=201, response_model=HoldOut)
async def create_hold(
    show_id: int,
    body: CreateHoldIn,
    request: Request,
    user: CurrentUser,
    container: ContainerDep,
    idempotency_key: IdempotencyKey,
) -> JSONResponse:
    # Per user, before any database work: a client hammering the endpoint
    # costs one Redis round trip per attempt, not a transaction.
    await container.limiter.check(
        "hold", str(user.user_id), container.settings.hold_rate_limit_per_minute
    )
    idem = None
    if idempotency_key is not None:
        idem = IdempotencyContext(
            user.user_id, idempotency_key, request_hash("POST", request.url.path, body.model_dump())
        )
    stored = await container.holds.create_hold(
        user.user_id,
        show_id,
        body.seat_ids,
        idem,
        render=lambda view: HoldOut.from_view(view).model_dump(mode="json"),
    )
    return JSONResponse(stored.body, status_code=stored.status)


@router.get("/holds/{hold_id}")
async def get_hold(hold_id: int, user: CurrentUser, container: ContainerDep) -> HoldOut:
    return HoldOut.from_view(await container.holds.get_hold(user.user_id, hold_id))


@router.delete("/holds/{hold_id}")
async def release_hold(hold_id: int, user: CurrentUser, container: ContainerDep) -> HoldOut:
    # Naturally idempotent: releasing an ended hold returns its current state.
    return HoldOut.from_view(await container.holds.release_hold(user.user_id, hold_id))
