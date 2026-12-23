"""Operational endpoints: liveness, readiness, metrics."""

import hmac
from typing import Annotated, Literal, TypedDict

from fastapi import APIRouter, Header, Response
from prometheus_client import CONTENT_TYPE_LATEST, generate_latest
from pydantic import BaseModel

from seatlock.api.deps import ContainerDep
from seatlock.core.errors import UnauthorizedError

router = APIRouter(tags=["system"])


class LiveOut(BaseModel):
    status: Literal["ok"]
    release: str | None


# A TypedDict rather than a model: "schema" is a reserved name on BaseModel.
class ReadyOut(TypedDict):
    status: Literal["ok", "degraded", "down"]
    database: Literal["ok", "down"]
    redis: Literal["ok", "down"]
    schema: Literal["current", "behind", "unknown"]
    revision: str | None
    head: str | None


@router.get("/health/live")
async def live(container: ContainerDep) -> LiveOut:
    # Touches no dependency: host health checks and keep-warm pings hit this,
    # and must neither wake a suspended database nor fail because Redis blinked.
    return LiveOut(status="ok", release=container.settings.release)


@router.get("/health/ready", responses={503: {"model": ReadyOut}})
@router.get("/health", responses={503: {"model": ReadyOut}}, include_in_schema=False)
async def ready(container: ContainerDep, response: Response) -> ReadyOut:
    result = await container.health.readiness()
    if result.status == "down":
        response.status_code = 503
    return ReadyOut(
        status=result.status,
        database=result.database,
        redis=result.redis,
        schema=result.schema,
        revision=result.revision,
        head=result.head,
    )


class StatsOut(BaseModel):
    shows: int
    seats_sold: int
    holds_active: int


@router.get("/stats", tags=["shows"])
async def stats(container: ContainerDep) -> StatsOut:
    result = await container.availability.stats()
    return StatsOut(
        shows=result.shows, seats_sold=result.seats_sold, holds_active=result.holds_active
    )


@router.get("/metrics", include_in_schema=False)
async def metrics(
    container: ContainerDep,
    authorization: Annotated[str | None, Header()] = None,
) -> Response:
    token = container.settings.metrics_token
    # Production only: public metrics would leak every route, error rates and
    # payment volumes to anyone. Locally and in tests they stay open.
    if container.settings.app_env == "production" and token is not None:
        expected = f"Bearer {token.get_secret_value()}"
        if authorization is None or not hmac.compare_digest(authorization, expected):
            raise UnauthorizedError("A valid metrics token is required.")
    return Response(generate_latest(), media_type=CONTENT_TYPE_LATEST)
