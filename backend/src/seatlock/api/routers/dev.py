"""Test payments for local development. Never registered in production.

With no Stripe keys the API runs the in-memory FakeGateway, and nothing can pay
its PaymentIntents. This route plays the buyer and Stripe at once: it moves the
fake PaymentIntent and hands the matching event to WebhookService.process, the
code that applies verified webhooks. Only the signature check is skipped (the
event never left the process), so the settlement exercised here is the real one.
"""

import uuid
from typing import Any, Literal

from fastapi import APIRouter

from seatlock.api.deps import ContainerDep, CurrentUser
from seatlock.api.schemas.common import StrictInput
from seatlock.core.errors import ConflictError, NotFoundError
from seatlock.models import OrderStatus
from seatlock.payments.fake import FakeGateway

router = APIRouter(prefix="/dev", tags=["dev"], include_in_schema=False)

DECLINE_MESSAGE = "Your card was declined."


class SimulatePaymentIn(StrictInput):
    outcome: Literal["succeeded", "failed"]


@router.post("/orders/{order_id}/pay", status_code=202)
async def simulate_payment(
    order_id: int, body: SimulatePaymentIn, user: CurrentUser, container: ContainerDep
) -> dict[str, str]:
    gateway = container.gateway
    # Checked per request as well as at registration: a real gateway must never
    # be paid by a synthetic event, whatever APP_ENV says.
    if not isinstance(gateway, FakeGateway) or container.settings.app_env == "production":
        raise NotFoundError("Test payments are off on this server.")
    order = (await container.orders.get_order(user.user_id, order_id)).order  # owner-only
    intent_id = order.stripe_payment_intent_id
    if order.status != OrderStatus.CREATED or intent_id is None:
        raise ConflictError("This order is not waiting for a payment.")

    paid = body.outcome == "succeeded"
    status = "succeeded" if paid else "requires_payment_method"
    # The fake forgets its intents on restart; the event below needs only the
    # order, so an unknown intent is fine and simply not updated.
    if intent_id in gateway.intents:
        gateway.set_status(intent_id, status, None if paid else DECLINE_MESSAGE)
    intent: dict[str, Any] = {
        "id": intent_id,
        "object": "payment_intent",
        "amount": order.amount_paise,
        "currency": order.currency,
        "status": status,
        "metadata": {"order_id": str(order.id)},
        "last_payment_error": None if paid else {"message": DECLINE_MESSAGE},
    }
    event_id = f"evt_fake_{uuid.uuid4().hex}"
    event: dict[str, Any] = {
        "id": event_id,
        "object": "event",
        "type": "payment_intent.succeeded" if paid else "payment_intent.payment_failed",
        "data": {"object": intent},
    }
    await container.webhooks.process(event)
    return {"event_id": event_id}
