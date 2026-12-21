"""Stripe webhooks: the only way an order becomes paid."""

from typing import Annotated

from fastapi import APIRouter, Header, Request

from seatlock.api.deps import ContainerDep

router = APIRouter(tags=["webhooks"])


@router.post("/webhooks/stripe", include_in_schema=False)
async def stripe_webhook(
    request: Request,
    container: ContainerDep,
    stripe_signature: Annotated[str | None, Header(alias="Stripe-Signature")] = None,
) -> dict[str, bool]:
    # The raw bytes, read before anything parses them: the signature covers
    # the exact payload. Bad signature -> 400; a processing error -> 500 so
    # Stripe redelivers.
    payload = await request.body()
    processed = await container.webhooks.handle(payload, stripe_signature)
    return {"received": True, "duplicate": not processed}
