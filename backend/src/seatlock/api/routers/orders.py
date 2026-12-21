"""Orders: create (pay), poll, list, cancel."""

from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse

from seatlock.api.deps import ContainerDep, CurrentUser, IdempotencyKey
from seatlock.api.routers.shows import Limit
from seatlock.api.schemas.orders import CreateOrderIn, OrderOut, OrderPage
from seatlock.core.errors import UnprocessableError
from seatlock.core.pagination import DEFAULT_LIMIT
from seatlock.services.idempotency import IdempotencyContext, request_hash

router = APIRouter(prefix="/orders", tags=["orders"])


@router.post("", status_code=201)
async def create_order(
    body: CreateOrderIn, user: CurrentUser, container: ContainerDep, idempotency_key: IdempotencyKey
) -> OrderOut:
    # Required here: a retried "pay" without a key could charge twice.
    if idempotency_key is None:
        raise UnprocessableError("The Idempotency-Key header is required.")
    view = await container.orders.create_order(user.user_id, body.hold_id, idempotency_key)
    return OrderOut.from_view(view)


@router.get("")
async def list_orders(
    user: CurrentUser,
    container: ContainerDep,
    limit: Limit = DEFAULT_LIMIT,
    cursor: str | None = None,
) -> OrderPage:
    page = await container.orders.list_orders(user.user_id, limit, cursor)
    return OrderPage(
        items=[OrderOut.from_view(v) for v in page.items], next_cursor=page.next_cursor
    )


@router.get("/{order_id}")
async def get_order(order_id: int, user: CurrentUser, container: ContainerDep) -> OrderOut:
    return OrderOut.from_view(await container.orders.get_order(user.user_id, order_id))


@router.post("/{order_id}/cancel", response_model=OrderOut)
async def cancel_order(
    order_id: int,
    request: Request,
    user: CurrentUser,
    container: ContainerDep,
    idempotency_key: IdempotencyKey,
) -> JSONResponse:
    idem = None
    if idempotency_key is not None:
        idem = IdempotencyContext(
            user.user_id, idempotency_key, request_hash("POST", request.url.path, None)
        )
    stored = await container.cancellation.cancel_order(
        user.user_id, order_id, idem, render=lambda v: OrderOut.from_view(v).model_dump(mode="json")
    )
    return JSONResponse(stored.body, status_code=stored.status)
