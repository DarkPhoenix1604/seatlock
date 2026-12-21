"""Operational endpoints: liveness, readiness, metrics."""

from typing import Literal, TypedDict

from fastapi import APIRouter, Response
from prometheus_client import CONTENT_TYPE_LATEST, generate_latest
from pydantic import BaseModel

from seatlock.api.deps import ContainerDep

router = APIRouter(tags=["system"])


class LiveOut(BaseModel):
    status: Literal["ok"]


# A TypedDict rather than a model: "schema" is a reserved name on BaseModel.
class ReadyOut(TypedDict):
    status: Literal["ok", "degraded", "down"]
    database: Literal["ok", "down"]
    redis: Literal["ok", "down"]
    schema: Literal["current", "behind", "unknown"]
    revision: str | None
    head: str | None


@router.get("/health/live")
async def live() -> LiveOut:
    # Touches no dependency: host health checks and keep-warm pings hit this,
    # and must neither wake a suspended database nor fail because Redis blinked.
    return LiveOut(status="ok")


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


@router.get("/metrics", include_in_schema=False)
async def metrics() -> Response:
    return Response(generate_latest(), media_type=CONTENT_TYPE_LATEST)
