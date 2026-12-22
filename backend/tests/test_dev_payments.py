"""The payments config and the local test-payment route."""

from collections.abc import AsyncIterator
from typing import Any

import pytest
from httpx import ASGITransport, AsyncClient
from sqlalchemy import select
from starlette.routing import NoMatchFound

from seatlock.config import Settings
from seatlock.container import Container
from seatlock.core.clock import FrozenClock
from seatlock.main import create_app
from seatlock.models import WebhookEvent
from seatlock.payments.fake import FakeGateway
from seatlock.payments.stripe_gateway import StripeGateway
from tests.helpers import TestUser, create_show, new_admin, new_user, seat_ids
from tests.payments import checkout
from tests.test_settings import production

ROWS = [{"label": "A", "count": 4, "tier": "Gold", "price_paise": 150_000}]


@pytest.fixture
def gateway(container: Container) -> FakeGateway:
    assert isinstance(container.gateway, FakeGateway)
    return container.gateway


@pytest.fixture
async def show(client: AsyncClient, container: Container, clock: FrozenClock) -> dict[str, Any]:
    admin = await new_admin(client, container)
    return await create_show(client, admin, clock.now(), ROWS)


async def pay(client: AsyncClient, user: TestUser, order_id: int, outcome: str) -> Any:
    return await client.post(
        f"/dev/orders/{order_id}/pay", json={"outcome": outcome}, headers=user.headers
    )


async def test_config_reports_the_fake_gateway_and_its_simulator(client: AsyncClient) -> None:
    response = await client.get("/payments/config")
    assert response.status_code == 200
    assert response.json() == {"provider": "fake", "simulator": True}


async def test_a_simulated_payment_settles_through_the_webhook_path(
    client: AsyncClient, container: Container, gateway: FakeGateway, show: dict[str, Any]
) -> None:
    user = await new_user(client)
    ids = (await seat_ids(client, show["id"]))[:2]
    order = await checkout(client, gateway, user, show["id"], ids)

    response = await pay(client, user, order["id"], "succeeded")
    assert response.status_code == 202

    paid = (await client.get(f"/orders/{order['id']}", headers=user.headers)).json()
    assert paid["status"] == "paid"
    assert sorted(ticket["seat_id"] for ticket in paid["tickets"]) == ids
    assert gateway.intents[order["intent_id"]].status == "succeeded"
    seat_map = (await client.get(f"/shows/{show['id']}/seats")).json()["seats"]
    assert {s["id"] for s in seat_map if s["status"] == "booked"} == set(ids)
    # Recorded and processed like any verified delivery.
    async with container.sessions() as session:
        event = await session.scalar(
            select(WebhookEvent).where(WebhookEvent.event_id == response.json()["event_id"])
        )
    assert event is not None
    assert event.processed_at is not None

    # Paid orders are not waiting for money any more.
    assert (await pay(client, user, order["id"], "succeeded")).status_code == 409


async def test_a_simulated_decline_keeps_the_order_payable(
    client: AsyncClient, gateway: FakeGateway, show: dict[str, Any]
) -> None:
    user = await new_user(client)
    ids = (await seat_ids(client, show["id"]))[2:3]
    order = await checkout(client, gateway, user, show["id"], ids)

    assert (await pay(client, user, order["id"], "failed")).status_code == 202
    declined = (await client.get(f"/orders/{order['id']}", headers=user.headers)).json()
    assert declined["status"] == "created"
    assert declined["last_payment_error"] == "Your card was declined."

    # Another card, same PaymentIntent: the retry goes through.
    assert (await pay(client, user, order["id"], "succeeded")).status_code == 202
    paid = (await client.get(f"/orders/{order['id']}", headers=user.headers)).json()
    assert paid["status"] == "paid"


async def test_only_the_owner_can_pay(
    client: AsyncClient, gateway: FakeGateway, show: dict[str, Any]
) -> None:
    owner, stranger = await new_user(client), await new_user(client)
    ids = (await seat_ids(client, show["id"]))[3:4]
    order = await checkout(client, gateway, owner, show["id"], ids)

    assert (await pay(client, stranger, order["id"], "succeeded")).status_code == 404
    anonymous = await client.post(f"/dev/orders/{order['id']}/pay", json={"outcome": "succeeded"})
    assert anonymous.status_code == 401
    assert (await pay(client, owner, order["id"], "maybe")).status_code == 422


@pytest.fixture
async def stripe_client(settings: Settings, clock: FrozenClock) -> AsyncIterator[AsyncClient]:
    # Same database, but wired to the real client. The key is never used: the
    # route must refuse before it reaches the gateway.
    app = create_app(settings, clock=clock, gateway=StripeGateway("sk_test_unused"))
    async with app.router.lifespan_context(app):
        transport = ASGITransport(app=app, raise_app_exceptions=False)
        async with AsyncClient(transport=transport, base_url="http://test") as client:
            yield client


async def test_a_real_gateway_is_never_paid_by_a_synthetic_event(
    client: AsyncClient, stripe_client: AsyncClient
) -> None:
    config = (await stripe_client.get("/payments/config")).json()
    assert config == {"provider": "stripe", "simulator": False}
    user = await new_user(client)
    response = await pay(stripe_client, user, 1, "succeeded")
    assert response.status_code == 404


@pytest.mark.parametrize(("app_env", "registered"), [("production", False), ("local", True)])
def test_the_test_payment_route_exists_only_outside_production(
    app_env: str, registered: bool
) -> None:
    app = create_app(production(app_env=app_env))
    assert app.url_path_for("payments_config") == "/payments/config"
    if registered:
        assert app.url_path_for("simulate_payment", order_id=1) == "/dev/orders/1/pay"
    else:
        with pytest.raises(NoMatchFound):
            app.url_path_for("simulate_payment", order_id=1)
