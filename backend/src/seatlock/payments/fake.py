"""In-memory PaymentGateway used when no Stripe key is configured, and by tests.

It honours idempotency keys the way Stripe does (same key, same result) and
records every call, so tests can assert that a refund was requested exactly
once.
"""

import itertools
from collections.abc import Iterator
from dataclasses import dataclass, field, replace

from seatlock.payments.base import PaymentGatewayError, PaymentIntentInfo, RefundInfo


@dataclass
class FakeGateway:
    intents: dict[str, PaymentIntentInfo] = field(default_factory=dict)
    refunds: dict[str, RefundInfo] = field(default_factory=dict)
    refund_calls: list[str] = field(default_factory=list)  # payment intent ids, per call
    cancel_calls: list[str] = field(default_factory=list)
    fail_next: int = 0  # make the next N calls raise PaymentGatewayError
    _by_key: dict[str, object] = field(default_factory=dict)
    _ids: Iterator[int] = field(default_factory=lambda: itertools.count(1))

    def _maybe_fail(self) -> None:
        if self.fail_next > 0:
            self.fail_next -= 1
            raise PaymentGatewayError("fake provider outage")

    async def create_payment_intent(
        self,
        *,
        amount: int,
        currency: str,
        description: str,
        metadata: dict[str, str],
        idempotency_key: str,
    ) -> PaymentIntentInfo:
        self._maybe_fail()
        if idempotency_key in self._by_key:
            existing = self._by_key[idempotency_key]
            assert isinstance(existing, PaymentIntentInfo)  # noqa: S101 - fake-internal invariant
            return self.intents[existing.id]
        intent_id = f"pi_fake_{next(self._ids)}"
        intent = PaymentIntentInfo(
            id=intent_id,
            client_secret=f"{intent_id}_secret_fake",
            amount=amount,
            currency=currency,
            status="requires_payment_method",
            metadata=dict(metadata),
        )
        self.intents[intent_id] = intent
        self._by_key[idempotency_key] = intent
        return intent

    async def retrieve_payment_intent(self, intent_id: str) -> PaymentIntentInfo:
        self._maybe_fail()
        if intent_id not in self.intents:
            raise PaymentGatewayError(f"no such payment intent {intent_id}")
        return self.intents[intent_id]

    async def cancel_payment_intent(self, intent_id: str, *, idempotency_key: str) -> None:
        self._maybe_fail()
        self.cancel_calls.append(intent_id)
        intent = self.intents.get(intent_id)
        if intent is not None and intent.status not in ("succeeded", "canceled"):
            self.intents[intent_id] = replace(intent, status="canceled")

    async def create_refund(
        self, *, payment_intent_id: str, reason: str, idempotency_key: str
    ) -> RefundInfo:
        self._maybe_fail()
        self.refund_calls.append(payment_intent_id)
        if idempotency_key in self._by_key:
            existing = self._by_key[idempotency_key]
            assert isinstance(existing, RefundInfo)  # noqa: S101 - fake-internal invariant
            return existing
        refund = RefundInfo(id=f"re_fake_{next(self._ids)}", status="pending")
        self.refunds[refund.id] = refund
        self._by_key[idempotency_key] = refund
        return refund

    def set_status(self, intent_id: str, status: str, error: str | None = None) -> None:
        """Test/dev helper: move a PaymentIntent as if the buyer acted on it."""
        self.intents[intent_id] = replace(
            self.intents[intent_id], status=status, last_payment_error=error
        )
