"""Operational endpoints."""

from typing import Literal

from fastapi import APIRouter, Response
from prometheus_client import CONTENT_TYPE_LATEST, generate_latest
from pydantic import BaseModel

from seatlock.api.deps import ContainerDep

router = APIRouter(tags=["system"])


class HealthOut(BaseModel):
    status: Literal["ok", "degraded", "down"]
    database: Literal["ok", "down"]
    redis: Literal["ok", "down"]


@router.get("/health", responses={503: {"model": HealthOut}})
async def health(container: ContainerDep, response: Response) -> HealthOut:
    result = await container.health.check()
    if result.status == "down":
        response.status_code = 503
    return HealthOut(status=result.status, database=result.database, redis=result.redis)


@router.get("/metrics", include_in_schema=False)
async def metrics() -> Response:
    return Response(generate_latest(), media_type=CONTENT_TYPE_LATEST)
