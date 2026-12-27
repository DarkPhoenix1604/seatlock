"""Stripe (test mode) implementation of PaymentGateway."""

import logging
from typing import Any, cast

import stripe

from seatlock.payments.base import PaymentGatewayError, PaymentIntentInfo, RefundInfo

logger = logging.getLogger(__name__)

# PaymentIntents in these states can no longer be cancelled.
_FINAL_STATES = frozenset({"succeeded", "canceled"})


def _info(intent: stripe.PaymentIntent) -> PaymentIntentInfo:
    error = intent.last_payment_error
    # Typed as a dict, but at runtime a StripeObject, which current
    # stripe-python makes neither iterable nor a mapping: dict() raises.
    metadata = cast(Any, intent.metadata)
    return PaymentIntentInfo(
        id=intent.id,
        client_secret=intent.client_secret,
        amount=intent.amount,
        currency=intent.currency,
        status=intent.status,
        metadata=cast(dict[str, str], metadata.to_dict() if metadata is not None else {}),
        last_payment_error=error.message if error is not None else None,
    )


class StripeGateway:
    def __init__(self, secret_key: str) -> None:
        # Bounded retries with Stripe's own idempotency keys: a retried create
        # returns the original PaymentIntent instead of a second one.
        self._client = stripe.StripeClient(secret_key, max_network_retries=2)

    async def create_payment_intent(
        self,
        *,
        amount: int,
        currency: str,
        description: str,
        metadata: dict[str, str],
        idempotency_key: str,
    ) -> PaymentIntentInfo:
        try:
            intent = await self._client.v1.payment_intents.create_async(
                {
                    "amount": amount,
                    "currency": currency,
                    "description": description,
                    "metadata": metadata,
                    "automatic_payment_methods": {"enabled": True},
                },
                {"idempotency_key": idempotency_key},
            )
        except stripe.StripeError as exc:
            raise PaymentGatewayError(str(exc)) from exc
        return _info(intent)

    async def retrieve_payment_intent(self, intent_id: str) -> PaymentIntentInfo:
        try:
            return _info(await self._client.v1.payment_intents.retrieve_async(intent_id))
        except stripe.StripeError as exc:
            raise PaymentGatewayError(str(exc)) from exc

    async def cancel_payment_intent(self, intent_id: str, *, idempotency_key: str) -> None:
        try:
            current = await self._client.v1.payment_intents.retrieve_async(intent_id)
            if current.status in _FINAL_STATES:
                return
            await self._client.v1.payment_intents.cancel_async(
                intent_id, options={"idempotency_key": idempotency_key}
            )
        except stripe.InvalidRequestError as exc:
            # Lost a race with the buyer paying or another cancel: nothing to do.
            logger.info("payment intent not cancellable", extra={"error": str(exc)})
        except stripe.StripeError as exc:
            raise PaymentGatewayError(str(exc)) from exc

    async def create_refund(
        self, *, payment_intent_id: str, reason: str, idempotency_key: str
    ) -> RefundInfo:
        try:
            refund = await self._client.v1.refunds.create_async(
                {
                    "payment_intent": payment_intent_id,
                    "reason": "requested_by_customer",
                    "metadata": {"seatlock_reason": reason},
                },
                {"idempotency_key": idempotency_key},
            )
        except stripe.StripeError as exc:
            raise PaymentGatewayError(str(exc)) from exc
        return RefundInfo(id=refund.id, status=refund.status or "pending")
