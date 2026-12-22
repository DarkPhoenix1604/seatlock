"""What the checkout page needs to know about this deployment's payments."""

from typing import Literal

from fastapi import APIRouter
from pydantic import BaseModel

from seatlock.api.deps import ContainerDep
from seatlock.payments.fake import FakeGateway

router = APIRouter(prefix="/payments", tags=["payments"])


class PaymentsConfigOut(BaseModel):
    # Which client the API actually wired, not which keys a frontend holds:
    # a Payment Element pointed at a fake PaymentIntent could never succeed.
    provider: Literal["stripe", "fake"]
    # True only where the test-payment route exists (see routers/dev.py).
    simulator: bool


@router.get("/config")
async def payments_config(container: ContainerDep) -> PaymentsConfigOut:
    fake = isinstance(container.gateway, FakeGateway)
    return PaymentsConfigOut(
        provider="fake" if fake else "stripe",
        simulator=fake and container.settings.app_env != "production",
    )
