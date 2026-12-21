"""Public show catalogue."""

from typing import Annotated

from fastapi import APIRouter, Query

from seatlock.api.deps import ContainerDep
from seatlock.api.schemas.shows import ShowOut, ShowPage
from seatlock.core.pagination import DEFAULT_LIMIT, MAX_LIMIT

router = APIRouter(prefix="/shows", tags=["shows"])

Limit = Annotated[int, Query(ge=1, le=MAX_LIMIT)]


@router.get("")
async def list_shows(
    container: ContainerDep, limit: Limit = DEFAULT_LIMIT, cursor: str | None = None
) -> ShowPage:
    page = await container.shows.list_upcoming(limit, cursor)
    return ShowPage(items=[ShowOut.from_view(v) for v in page.items], next_cursor=page.next_cursor)


@router.get("/by-slug/{slug}")
async def get_show_by_slug(slug: str, container: ContainerDep) -> ShowOut:
    return ShowOut.from_view(await container.shows.get_by_slug(slug))


@router.get("/{show_id}")
async def get_show(show_id: int, container: ContainerDep) -> ShowOut:
    return ShowOut.from_view(await container.shows.get(show_id))
