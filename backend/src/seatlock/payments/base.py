"""What the order flow needs from a payment provider, and nothing more."""

from dataclasses import dataclass, field
from typing import Protocol


class PaymentGatewayError(Exception):
    """The provider could not be reached or refused the call."""


@dataclass(frozen=True)
class PaymentIntentInfo:
    id: str
    client_secret: str | None
    amount: int
    currency: str
    status: str
    metadata: dict[str, str] = field(default_factory=dict)
    last_payment_error: str | None = None


@dataclass(frozen=True)
class RefundInfo:
    id: str
    status: str


class PaymentGateway(Protocol):
    # Every mutating call takes an idempotency key: the provider then treats a
    # retry (after a timeout, a crash, a replayed request) as the same call.

    async def create_payment_intent(
        self,
        *,
        amount: int,
        currency: str,
        description: str,
        metadata: dict[str, str],
        idempotency_key: str,
    ) -> PaymentIntentInfo: ...

    async def retrieve_payment_intent(self, intent_id: str) -> PaymentIntentInfo: ...

    async def cancel_payment_intent(self, intent_id: str, *, idempotency_key: str) -> None:
        """Cancel if still cancellable; a no-op if it already succeeded or was cancelled."""
        ...

    async def create_refund(
        self, *, payment_intent_id: str, reason: str, idempotency_key: str
    ) -> RefundInfo: ...
