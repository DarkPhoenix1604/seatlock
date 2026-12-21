"""Builders for checkout and signed Stripe webhook deliveries."""

import json
import time
import uuid
from typing import Any

import stripe
from httpx import AsyncClient, Response

from seatlock.payments.fake import FakeGateway
from tests.conftest import TEST_WEBHOOK_SECRET
from tests.helpers import TestUser, hold


def stripe_event(
    event_type: str, obj: dict[str, Any], event_id: str | None = None
) -> dict[str, Any]:
    return {
        "id": event_id or f"evt_{uuid.uuid4().hex}",
        "object": "event",
        "type": event_type,
        "created": int(time.time()),
        "data": {"object": obj},
    }


def intent_object(
    order: dict[str, Any], *, amount: int | None = None, error: str | None = None
) -> dict[str, Any]:
    obj: dict[str, Any] = {
        "id": order["intent_id"],
        "object": "payment_intent",
        "amount": order["amount_paise"] if amount is None else amount,
        "currency": "inr",
        "metadata": {"order_id": str(order["id"])},
    }
    if error:
        obj["last_payment_error"] = {"message": error}
    return obj


def charge_refunded(order: dict[str, Any]) -> dict[str, Any]:
    return {
        "id": f"ch_{uuid.uuid4().hex[:10]}",
        "object": "charge",
        "payment_intent": order["intent_id"],
        "amount": order["amount_paise"],
        "amount_refunded": order["amount_paise"],
        "currency": "inr",
        "refunded": True,
    }


async def deliver(
    client: AsyncClient, event: dict[str, Any], secret: str = TEST_WEBHOOK_SECRET
) -> Response:
    payload = json.dumps(event)
    signature = stripe.WebhookSignature.generate_signature_header(payload, secret)
    return await client.post(
        "/webhooks/stripe",
        content=payload,
        headers={"Stripe-Signature": signature, "Content-Type": "application/json"},
    )


async def place_order(
    client: AsyncClient, user: TestUser, hold_id: int, key: str | None = None
) -> Response:
    return await client.post(
        "/orders",
        json={"hold_id": hold_id},
        headers={**user.headers, "Idempotency-Key": key or uuid.uuid4().hex},
    )


async def checkout(
    client: AsyncClient, gateway: FakeGateway, user: TestUser, show_id: int, seat_ids: list[int]
) -> dict[str, Any]:
    """Hold seats and create an order; returns the order body plus intent_id."""
    held = await hold(client, user, show_id, seat_ids)
    assert held.status_code == 201, held.text
    response = await place_order(client, user, held.json()["id"])
    assert response.status_code == 201, response.text
    order: dict[str, Any] = response.json()
    order["intent_id"] = next(
        i.id for i in gateway.intents.values() if i.metadata["order_id"] == str(order["id"])
    )
    return order
