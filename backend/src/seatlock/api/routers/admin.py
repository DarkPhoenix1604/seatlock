"""Admin-only routes. Every route here depends on AdminUser (role re-read from the DB)."""

from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse

from seatlock.api.deps import AdminUser, ContainerDep, IdempotencyKey
from seatlock.api.routers.shows import Limit
from seatlock.api.schemas.shows import CreateShowIn, ShowOut, ShowPage
from seatlock.core.pagination import DEFAULT_LIMIT
from seatlock.services.idempotency import IdempotencyContext, request_hash
from seatlock.services.shows import NewShow, RowSpec

router = APIRouter(prefix="/admin", tags=["admin"])


@router.post("/shows", status_code=201, response_model=ShowOut)
async def create_show(
    body: CreateShowIn,
    request: Request,
    admin: AdminUser,
    container: ContainerDep,
    idempotency_key: IdempotencyKey,
) -> JSONResponse:
    idem = None
    if idempotency_key is not None:
        idem = IdempotencyContext(
            admin.user_id,
            idempotency_key,
            request_hash("POST", request.url.path, body.model_dump()),
        )
    spec = NewShow(
        title=body.title,
        venue=body.venue,
        starts_at=body.starts_at,
        slug=body.slug,
        rows=[RowSpec(r.label, r.count, r.tier, r.price_paise) for r in body.rows],
    )
    stored = await container.shows.create_show(
        admin.user_id,
        spec,
        idem,
        render=lambda view: ShowOut.from_view(view).model_dump(mode="json"),
    )
    return JSONResponse(stored.body, status_code=stored.status)


@router.get("/shows")
async def list_all_shows(
    _: AdminUser, container: ContainerDep, limit: Limit = DEFAULT_LIMIT, cursor: str | None = None
) -> ShowPage:
    page = await container.shows.list_all(limit, cursor)
    return ShowPage(items=[ShowOut.from_view(v) for v in page.items], next_cursor=page.next_cursor)


@router.post("/shows/{show_id}/cancel", response_model=ShowOut)
async def cancel_show(
    show_id: int,
    request: Request,
    admin: AdminUser,
    container: ContainerDep,
    idempotency_key: IdempotencyKey,
) -> JSONResponse:
    idem = None
    if idempotency_key is not None:
        idem = IdempotencyContext(
            admin.user_id, idempotency_key, request_hash("POST", request.url.path, None)
        )
    stored = await container.cancellation.cancel_show(
        show_id, idem, render=lambda view: ShowOut.from_view(view).model_dump(mode="json")
    )
    return JSONResponse(stored.body, status_code=stored.status)
