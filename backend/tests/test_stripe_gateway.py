"""StripeGateway's mapping of real stripe-python objects, without the network.

The rest of the suite pays through FakeGateway, so only these tests see the
objects stripe-python actually returns.
"""

import stripe

from seatlock.payments.stripe_gateway import _info


def _intent(**overrides: object) -> stripe.PaymentIntent:
    values: dict[str, object] = {
        "id": "pi_test_123",
        "object": "payment_intent",
        "client_secret": "pi_test_123_secret_abc",
        "amount": 25000,
        "currency": "inr",
        "status": "requires_payment_method",
        "metadata": {"order_id": "7", "hold_id": "3", "user_id": "2"},
        "last_payment_error": None,
    }
    values.update(overrides)
    return stripe.PaymentIntent.construct_from(values, "sk_test_unused")


def test_info_reads_metadata_from_a_stripe_object() -> None:
    info = _info(_intent())

    assert info.id == "pi_test_123"
    assert info.client_secret == "pi_test_123_secret_abc"
    assert (info.amount, info.currency, info.status) == (25000, "inr", "requires_payment_method")
    assert info.metadata == {"order_id": "7", "hold_id": "3", "user_id": "2"}
    assert info.last_payment_error is None


def test_info_handles_missing_metadata_and_a_payment_error() -> None:
    info = _intent(metadata=None, last_payment_error={"message": "Your card was declined."})

    result = _info(info)

    assert result.metadata == {}
    assert result.last_payment_error == "Your card was declined."
