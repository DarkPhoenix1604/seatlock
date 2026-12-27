import asyncio
import hashlib
import hmac
from datetime import timedelta
from typing import Any

import pytest
from httpx import AsyncClient
from sqlalchemy import func, select

from seatlock.container import Container
from seatlock.core.clock import FrozenClock
from seatlock.models import (
    Hold,
    HoldStatus,
    Order,
    OrderStatus,
    Seat,
    SeatStatus,
    Ticket,
    TicketStatus,
    WebhookEvent,
)
from seatlock.payments.fake import FakeGateway
from tests.conftest import TEST_QR_SECRET
from tests.helpers import TestUser, create_show, hold, new_admin, new_user, seat_ids
from tests.payments import (
    charge_refunded,
    checkout,
    deliver,
    intent_object,
    place_order,
    stripe_event,
)

ROWS = [
    {"label": "A", "count": 8, "tier": "VIP", "price_paise": 300_000},
    {"label": "B", "count": 8, "tier": "Standard", "price_paise": 120_000},
]


@pytest.fixture
def gateway(container: Container) -> FakeGateway:
    assert isinstance(container.gateway, FakeGateway)
    return container.gateway


@pytest.fixture
async def show(client: AsyncClient, container: Container, clock: FrozenClock) -> dict[str, Any]:
    admin = await new_admin(client, container)
    return await create_show(client, admin, clock.now(), ROWS)


@pytest.fixture
async def seats(client: AsyncClient, show: dict[str, Any]) -> list[int]:
    return await seat_ids(client, show["id"])


async def order_row(container: Container, order_id: int) -> Order:
    async with container.sessions() as session:
        order = await session.get(Order, order_id)
    assert order is not None
    return order


async def seat_rows(container: Container, ids: list[int]) -> list[Seat]:
    async with container.sessions() as session:
        return list(
            (
                await session.execute(select(Seat).where(Seat.id.in_(ids)).order_by(Seat.id))
            ).scalars()
        )


async def valid_tickets(container: Container, ids: list[int]) -> list[Ticket]:
    async with container.sessions() as session:
        return list(
            (
                await session.execute(
                    select(Ticket).where(
                        Ticket.seat_id.in_(ids), Ticket.status == TicketStatus.VALID
                    )
                )
            ).scalars()
        )


async def pay(client: AsyncClient, order: dict[str, Any]) -> None:
    response = await deliver(client, stripe_event("payment_intent.succeeded", intent_object(order)))
    assert response.status_code == 200, response.text


async def test_order_creates_payment_intent_with_server_side_amount(
    client: AsyncClient, gateway: FakeGateway, show: dict[str, Any], seats: list[int]
) -> None:
    user = await new_user(client)
    order = await checkout(client, gateway, user, show["id"], [seats[0], seats[8]])

    assert order["status"] == "created"
    assert order["amount_paise"] == 300_000 + 120_000
    assert order["currency"] == "inr"
    assert order["client_secret"].startswith(order["intent_id"])
    intent = gateway.intents[order["intent_id"]]
    assert intent.amount == 420_000
    assert intent.metadata == {
        "order_id": str(order["id"]),
        "hold_id": str(order["hold_id"]),
        "user_id": str(user.id),
    }


# Test 7: a client-sent amount is ignored; the price comes from the seats.
async def test_client_sent_amount_is_ignored(
    client: AsyncClient, gateway: FakeGateway, show: dict[str, Any], seats: list[int]
) -> None:
    user = await new_user(client)
    held = (await hold(client, user, show["id"], seats[:2])).json()
    response = await client.post(
        "/orders",
        json={"hold_id": held["id"], "amount_paise": 1, "amount": 1, "currency": "usd"},
        headers={**user.headers, "Idempotency-Key": "tamper-1"},
    )
    assert response.status_code == 201
    body = response.json()
    assert (body["amount_paise"], body["currency"]) == (600_000, "inr")
    intent = next(i for i in gateway.intents.values() if i.metadata["order_id"] == str(body["id"]))
    assert intent.amount == 600_000


async def test_order_requires_idempotency_key(
    client: AsyncClient, show: dict[str, Any], seats: list[int]
) -> None:
    user = await new_user(client)
    held = (await hold(client, user, show["id"], seats[:1])).json()
    response = await client.post("/orders", json={"hold_id": held["id"]}, headers=user.headers)
    assert (response.status_code, response.json()["code"]) == (422, "validation_error")


# Test 8: idempotency on POST /orders.
async def test_order_idempotency(
    client: AsyncClient,
    container: Container,
    gateway: FakeGateway,
    show: dict[str, Any],
    seats: list[int],
) -> None:
    alice, bob = await new_user(client), await new_user(client)
    alice_hold = (await hold(client, alice, show["id"], seats[:2])).json()
    other_hold = (await hold(client, bob, show["id"], seats[2:3])).json()

    first = await place_order(client, alice, alice_hold["id"], key="same-key")
    replays = await asyncio.gather(
        *(place_order(client, alice, alice_hold["id"], key="same-key") for _ in range(5))
    )
    assert first.status_code == 201
    assert all(r.status_code == 201 for r in replays)
    assert {r.json()["id"] for r in replays} == {first.json()["id"]}
    async with container.sessions() as session:
        count = await session.scalar(select(func.count()).where(Order.hold_id == alice_hold["id"]))
    assert count == 1
    assert (
        sum(
            1 for i in gateway.intents.values() if i.metadata["order_id"] == str(first.json()["id"])
        )
        == 1
    )

    # Same key, different body.
    reused = await place_order(client, bob, other_hold["id"], key="bob-key")
    assert reused.status_code == 201
    mismatch = await place_order(client, alice, other_hold["id"], key="same-key")
    assert (mismatch.status_code, mismatch.json()["code"]) == (422, "idempotency_key_reused")

    # A second key for the same hold.
    second = await place_order(client, alice, alice_hold["id"], key="another-key")
    assert (second.status_code, second.json()["code"]) == (409, "order_exists")
    assert second.json()["order_id"] == first.json()["id"]

    # Keys are per user: Carol reusing Alice's key value gets her own order.
    carol = await new_user(client)
    carol_hold = (await hold(client, carol, show["id"], seats[4:5])).json()
    carol_order = await place_order(client, carol, carol_hold["id"], key="same-key")
    assert carol_order.status_code == 201
    assert carol_order.json()["id"] != first.json()["id"]


async def test_stripe_outage_is_502_and_retry_resumes_same_order(
    client: AsyncClient,
    container: Container,
    gateway: FakeGateway,
    show: dict[str, Any],
    seats: list[int],
) -> None:
    user = await new_user(client)
    held = (await hold(client, user, show["id"], seats[:1])).json()
    gateway.fail_next = 1
    failed = await place_order(client, user, held["id"], key="outage")
    assert (failed.status_code, failed.json()["code"]) == (502, "stripe_unavailable")

    retried = await place_order(client, user, held["id"], key="outage")
    assert retried.status_code == 201
    async with container.sessions() as session:
        orders = (
            (await session.execute(select(Order).where(Order.hold_id == held["id"])))
            .scalars()
            .all()
        )
    assert len(orders) == 1
    assert orders[0].stripe_payment_intent_id is not None
    assert retried.json()["id"] == orders[0].id


async def test_order_on_expired_or_foreign_hold_is_refused(
    client: AsyncClient,
    container: Container,
    clock: FrozenClock,
    show: dict[str, Any],
    seats: list[int],
) -> None:
    owner, other = await new_user(client), await new_user(client)
    held = (await hold(client, owner, show["id"], seats[:1])).json()
    assert (await place_order(client, other, held["id"])).status_code == 404

    clock.advance(timedelta(seconds=container.settings.hold_ttl_seconds + 1))
    owner = await new_user(client)
    late_hold = (await hold(client, owner, show["id"], seats[1:2])).json()
    clock.advance(timedelta(seconds=container.settings.hold_ttl_seconds + 1))
    response = await place_order(client, owner, late_hold["id"])
    assert (response.status_code, response.json()["code"]) == (409, "hold_expired")


# Test 3: the same success webhook five times books once.
async def test_succeeded_webhook_replayed_five_times_books_once(
    client: AsyncClient,
    container: Container,
    gateway: FakeGateway,
    show: dict[str, Any],
    seats: list[int],
) -> None:
    user = await new_user(client)
    order = await checkout(client, gateway, user, show["id"], seats[:3])
    event = stripe_event("payment_intent.succeeded", intent_object(order))

    sequential = [await deliver(client, event) for _ in range(3)]
    concurrent = await asyncio.gather(deliver(client, event), deliver(client, event))
    assert all(r.status_code == 200 for r in [*sequential, *concurrent])
    assert [r.json()["duplicate"] for r in sequential] == [False, True, True]
    assert all(r.json()["duplicate"] for r in concurrent)

    assert (await order_row(container, order["id"])).status == OrderStatus.PAID
    tickets = await valid_tickets(container, seats[:3])
    assert sorted(t.seat_id for t in tickets) == seats[:3]
    rows = await seat_rows(container, seats[:3])
    assert all(s.status == SeatStatus.BOOKED and s.current_hold_id is None for s in rows)
    async with container.sessions() as session:
        hold_row = await session.get(Hold, order["hold_id"])
        events = await session.scalar(
            select(func.count()).where(WebhookEvent.event_id == event["id"])
        )
    assert hold_row is not None and hold_row.status == HoldStatus.CONVERTED
    assert events == 1

    polled = (await client.get(f"/orders/{order['id']}", headers=user.headers)).json()
    assert polled["status"] == "paid"
    assert len(polled["tickets"]) == 3
    # QR payloads are HMAC-signed: ticket id, show id, seat id.
    for ticket in polled["tickets"]:
        prefix, ticket_id, show_id, seat_id, signature = ticket["qr_payload"].split(".")
        assert (prefix, int(ticket_id), int(show_id), int(seat_id)) == (
            "SL1",
            ticket["id"],
            show["id"],
            ticket["seat_id"],
        )
        body = f"SL1.{ticket_id}.{show_id}.{seat_id}"
        expected = hmac.new(TEST_QR_SECRET.encode(), body.encode(), hashlib.sha256).hexdigest()
        assert hmac.compare_digest(signature, expected)

    seat_map = (await client.get(f"/shows/{show['id']}/seats")).json()
    assert {s["status"] for s in seat_map["seats"] if s["id"] in seats[:3]} == {"booked"}


# Test 4: a bad signature is rejected and changes nothing.
async def test_bad_signature_is_400_and_changes_nothing(
    client: AsyncClient,
    container: Container,
    gateway: FakeGateway,
    show: dict[str, Any],
    seats: list[int],
) -> None:
    user = await new_user(client)
    order = await checkout(client, gateway, user, show["id"], seats[:1])
    event = stripe_event("payment_intent.succeeded", intent_object(order))

    forged = await deliver(client, event, secret="whsec_wrong")
    assert (forged.status_code, forged.json()["code"]) == (400, "invalid_signature")
    unsigned = await client.post("/webhooks/stripe", content=b"{}")
    assert unsigned.status_code == 400
    tampered = await client.post(
        "/webhooks/stripe",
        content=b'{"id": "evt_x"}',
        headers={"Stripe-Signature": "t=1,v1=deadbeef"},
    )
    assert tampered.status_code == 400

    assert (await order_row(container, order["id"])).status == OrderStatus.CREATED
    async with container.sessions() as session:
        recorded = await session.scalar(
            select(func.count()).where(WebhookEvent.event_id == event["id"])
        )
    assert recorded == 0
    assert (await seat_rows(container, seats[:1]))[0].status == SeatStatus.HELD


# Test 5: money after the hold expired is refunded, never double-sold.
async def test_payment_after_hold_expiry_is_refunded_once(
    client: AsyncClient,
    container: Container,
    gateway: FakeGateway,
    clock: FrozenClock,
    show: dict[str, Any],
    seats: list[int],
) -> None:
    late_buyer = await new_user(client)
    order = await checkout(client, gateway, late_buyer, show["id"], seats[:1])
    clock.advance(timedelta(seconds=container.settings.hold_ttl_seconds + 1))
    rival = await new_user(client)
    assert (await hold(client, rival, show["id"], seats[:1])).status_code == 201

    event = stripe_event("payment_intent.succeeded", intent_object(order))
    assert (await deliver(client, event)).status_code == 200
    assert (await deliver(client, event)).status_code == 200  # duplicate delivery

    row = await order_row(container, order["id"])
    assert row.status == OrderStatus.REFUND_PENDING
    assert gateway.refund_calls.count(order["intent_id"]) == 1
    assert row.stripe_refund_id is not None
    assert await valid_tickets(container, seats[:1]) == []
    seat = (await seat_rows(container, seats[:1]))[0]
    assert seat.status == SeatStatus.HELD  # still the rival's

    # The refund completes at Stripe.
    assert (
        await deliver(client, stripe_event("charge.refunded", charge_refunded(order)))
    ).status_code == 200
    assert (await order_row(container, order["id"])).status == OrderStatus.REFUNDED


async def test_late_payment_with_no_rival_still_refunds_and_frees_seat(
    client: AsyncClient,
    container: Container,
    gateway: FakeGateway,
    clock: FrozenClock,
    show: dict[str, Any],
    seats: list[int],
) -> None:
    buyer = await new_user(client)
    order = await checkout(client, gateway, buyer, show["id"], seats[:1])
    clock.advance(timedelta(seconds=container.settings.hold_ttl_seconds + 1))
    await pay(client, order)

    assert (await order_row(container, order["id"])).status == OrderStatus.REFUND_PENDING
    someone = await new_user(client)
    assert (await hold(client, someone, show["id"], seats[:1])).status_code == 201


# Test 12: a failure after the event insert rolls everything back.
async def test_webhook_failure_rolls_back_and_redelivery_succeeds_once(
    client: AsyncClient,
    container: Container,
    gateway: FakeGateway,
    show: dict[str, Any],
    seats: list[int],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    user = await new_user(client)
    order = await checkout(client, gateway, user, show["id"], seats[:2])
    event = stripe_event("payment_intent.succeeded", intent_object(order))

    settlement = container.webhooks._settlement
    real_succeeded = settlement.succeeded

    async def explode(*args: Any, **kwargs: Any) -> None:
        await real_succeeded(*args, **kwargs)  # do the work, then fail before commit
        raise RuntimeError("injected failure after processing")

    monkeypatch.setattr(settlement, "succeeded", explode)
    failed = await deliver(client, event)
    assert failed.status_code == 500
    async with container.sessions() as session:
        recorded = await session.scalar(
            select(func.count()).where(WebhookEvent.event_id == event["id"])
        )
    assert recorded == 0
    assert (await order_row(container, order["id"])).status == OrderStatus.CREATED
    assert await valid_tickets(container, seats[:2]) == []

    monkeypatch.setattr(settlement, "succeeded", real_succeeded)
    assert (await deliver(client, event)).json() == {"received": True, "duplicate": False}
    assert (await deliver(client, event)).json() == {"received": True, "duplicate": True}
    assert (await order_row(container, order["id"])).status == OrderStatus.PAID
    assert len(await valid_tickets(container, seats[:2])) == 2


# Test 13: out-of-order events never move an order backwards.
async def test_out_of_order_events_are_monotonic(
    client: AsyncClient,
    container: Container,
    gateway: FakeGateway,
    show: dict[str, Any],
    seats: list[int],
) -> None:
    user = await new_user(client)
    order = await checkout(client, gateway, user, show["id"], seats[:1])
    await pay(client, order)

    late_failure = stripe_event(
        "payment_intent.payment_failed", intent_object(order, error="declined")
    )
    assert (await deliver(client, late_failure)).status_code == 200
    late_cancel = stripe_event("payment_intent.canceled", intent_object(order))
    assert (await deliver(client, late_cancel)).status_code == 200
    row = await order_row(container, order["id"])
    assert row.status == OrderStatus.PAID
    assert row.last_payment_error is None

    cancelled = await client.post(f"/orders/{order['id']}/cancel", headers=user.headers)
    assert cancelled.json()["status"] == "refund_pending"
    assert (
        await deliver(client, stripe_event("charge.refunded", charge_refunded(order)))
    ).status_code == 200
    assert (await order_row(container, order["id"])).status == OrderStatus.REFUNDED

    # Nothing moves a refunded order.
    await pay(client, order)
    assert (await order_row(container, order["id"])).status == OrderStatus.REFUNDED


async def test_payment_failed_keeps_hold_for_another_card(
    client: AsyncClient,
    container: Container,
    gateway: FakeGateway,
    show: dict[str, Any],
    seats: list[int],
) -> None:
    user = await new_user(client)
    order = await checkout(client, gateway, user, show["id"], seats[:1])
    failure = stripe_event(
        "payment_intent.payment_failed", intent_object(order, error="Your card was declined.")
    )
    assert (await deliver(client, failure)).status_code == 200

    row = await order_row(container, order["id"])
    assert (row.status, row.last_payment_error) == (OrderStatus.CREATED, "Your card was declined.")
    assert (await seat_rows(container, seats[:1]))[0].status == SeatStatus.HELD
    await pay(client, order)
    assert (await order_row(container, order["id"])).status == OrderStatus.PAID


async def test_canceled_intent_fails_order_and_releases_hold(
    client: AsyncClient,
    container: Container,
    gateway: FakeGateway,
    show: dict[str, Any],
    seats: list[int],
) -> None:
    user = await new_user(client)
    order = await checkout(client, gateway, user, show["id"], seats[:2])
    assert (
        await deliver(client, stripe_event("payment_intent.canceled", intent_object(order)))
    ).status_code == 200

    assert (await order_row(container, order["id"])).status == OrderStatus.FAILED
    assert {s.status for s in await seat_rows(container, seats[:2])} == {SeatStatus.AVAILABLE}
    # The hold is gone, so the buyer can start again with a new key.
    assert (await hold(client, user, show["id"], seats[:2])).status_code == 201


async def test_unknown_intent_and_amount_mismatch_are_acknowledged(
    client: AsyncClient,
    container: Container,
    gateway: FakeGateway,
    show: dict[str, Any],
    seats: list[int],
) -> None:
    stranger = {"id": "pi_not_ours", "amount": 100, "currency": "inr", "metadata": {}}
    response = await deliver(client, stripe_event("payment_intent.succeeded", stranger))
    assert response.status_code == 200
    ignored = await deliver(client, stripe_event("customer.created", {"id": "cus_1"}))
    assert ignored.status_code == 200

    user = await new_user(client)
    order = await checkout(client, gateway, user, show["id"], seats[:1])
    wrong = stripe_event("payment_intent.succeeded", intent_object(order, amount=1))
    assert (await deliver(client, wrong)).status_code == 200
    assert (await order_row(container, order["id"])).status == OrderStatus.CREATED


# Test 10: cancellation frees seats, voids tickets, refunds; seats resell.
async def test_cancel_paid_order_refunds_and_seat_resells(
    client: AsyncClient,
    container: Container,
    gateway: FakeGateway,
    show: dict[str, Any],
    seats: list[int],
) -> None:
    buyer = await new_user(client)
    order = await checkout(client, gateway, buyer, show["id"], seats[:2])
    await pay(client, order)
    first_tickets = await valid_tickets(container, seats[:2])

    cancelled = await client.post(
        f"/orders/{order['id']}/cancel", headers={**buyer.headers, "Idempotency-Key": "cancel-1"}
    )
    assert (cancelled.status_code, cancelled.json()["status"]) == (200, "refund_pending")
    assert {t["status"] for t in cancelled.json()["tickets"]} == {"cancelled"}
    again = await client.post(f"/orders/{order['id']}/cancel", headers=buyer.headers)
    assert (again.status_code, again.json()["status"]) == (200, "refund_pending")
    assert gateway.refund_calls.count(order["intent_id"]) == 1
    assert {s.status for s in await seat_rows(container, seats[:2])} == {SeatStatus.AVAILABLE}

    second_buyer = await new_user(client)
    resale = await checkout(client, gateway, second_buyer, show["id"], seats[:1])
    await pay(client, resale)
    tickets = await valid_tickets(container, seats[:1])
    assert len(tickets) == 1
    assert tickets[0].order_id == resale["id"]
    assert tickets[0].id not in {t.id for t in first_tickets}


async def test_cancel_unpaid_order_cancels_intent_and_releases_hold(
    client: AsyncClient,
    container: Container,
    gateway: FakeGateway,
    show: dict[str, Any],
    seats: list[int],
) -> None:
    user = await new_user(client)
    order = await checkout(client, gateway, user, show["id"], seats[:2])
    cancelled = await client.post(f"/orders/{order['id']}/cancel", headers=user.headers)
    assert cancelled.json()["status"] == "cancelled"
    assert gateway.intents[order["intent_id"]].status == "canceled"
    assert {s.status for s in await seat_rows(container, seats[:2])} == {SeatStatus.AVAILABLE}

    # If the buyer manages to pay anyway, they are refunded, not booked.
    await pay(client, order)
    assert (await order_row(container, order["id"])).status == OrderStatus.REFUND_PENDING


async def test_cancel_is_refused_close_to_showtime(
    client: AsyncClient,
    container: Container,
    gateway: FakeGateway,
    clock: FrozenClock,
) -> None:
    admin = await new_admin(client, container)
    soon = await create_show(client, admin, clock.now(), ROWS, days_ahead=1)
    user = await new_user(client)
    order = await checkout(
        client, gateway, user, soon["id"], (await seat_ids(client, soon["id"]))[:1]
    )
    await pay(client, order)
    clock.advance(timedelta(hours=23, minutes=30))
    refreshed = await client.post("/auth/refresh", json={"refresh_token": user.refresh_token})
    again = TestUser(user.id, user.email, refreshed.json()["access_token"], "")
    response = await client.post(f"/orders/{order['id']}/cancel", headers=again.headers)
    assert (response.status_code, response.json()["code"]) == (409, "cancel_not_allowed")


async def test_orders_are_private_to_their_owner(
    client: AsyncClient, gateway: FakeGateway, show: dict[str, Any], seats: list[int]
) -> None:
    alice, bob = await new_user(client), await new_user(client)
    order = await checkout(client, gateway, alice, show["id"], seats[:1])
    assert (await client.get(f"/orders/{order['id']}", headers=bob.headers)).status_code == 404
    assert (
        await client.post(f"/orders/{order['id']}/cancel", headers=bob.headers)
    ).status_code == 404
    assert (await client.get("/orders", headers=bob.headers)).json()["items"] == []
    assert (await client.get(f"/orders/{order['id']}", headers=alice.headers)).status_code == 200


async def test_order_history_is_paginated_newest_first(
    client: AsyncClient,
    container: Container,
    gateway: FakeGateway,
    clock: FrozenClock,
    show: dict[str, Any],
    seats: list[int],
) -> None:
    user = await new_user(client)
    ids = []
    for seat in seats[:3]:
        order = await checkout(client, gateway, user, show["id"], [seat])
        ids.append(order["id"])
        await client.post(f"/orders/{order['id']}/cancel", headers=user.headers)
        clock.advance(1)
    first = (await client.get("/orders", params={"limit": 2}, headers=user.headers)).json()
    second = (
        await client.get(
            "/orders", params={"limit": 2, "cursor": first["next_cursor"]}, headers=user.headers
        )
    ).json()
    assert [o["id"] for o in first["items"] + second["items"]] == list(reversed(ids))
    assert second["next_cursor"] is None


async def test_release_hold_cancels_its_unpaid_order(
    client: AsyncClient,
    container: Container,
    gateway: FakeGateway,
    show: dict[str, Any],
    seats: list[int],
) -> None:
    user = await new_user(client)
    order = await checkout(client, gateway, user, show["id"], seats[:1])
    await client.delete(f"/holds/{order['hold_id']}", headers=user.headers)
    assert (await order_row(container, order["id"])).status == OrderStatus.CANCELLED
    assert gateway.intents[order["intent_id"]].status == "canceled"


async def test_sweeper_fails_unpaid_orders_and_cancels_intents(
    client: AsyncClient,
    container: Container,
    gateway: FakeGateway,
    clock: FrozenClock,
    show: dict[str, Any],
    seats: list[int],
) -> None:
    user = await new_user(client)
    order = await checkout(client, gateway, user, show["id"], seats[:1])
    clock.advance(timedelta(seconds=container.settings.hold_ttl_seconds + 1))
    result = await container.sweeper.sweep_once()
    assert order["id"] in {o.id for o in result.orders_failed}
    assert (await order_row(container, order["id"])).status == OrderStatus.FAILED
    assert gateway.intents[order["intent_id"]].status == "canceled"


async def test_reconciler_settles_orders_whose_webhooks_were_lost(
    client: AsyncClient,
    container: Container,
    gateway: FakeGateway,
    clock: FrozenClock,
    show: dict[str, Any],
    seats: list[int],
) -> None:
    paid_late, abandoned = await new_user(client), await new_user(client)
    late = await checkout(client, gateway, paid_late, show["id"], seats[:1])
    gone = await checkout(client, gateway, abandoned, show["id"], seats[1:2])
    gateway.set_status(late["intent_id"], "succeeded")
    gateway.set_status(gone["intent_id"], "canceled")

    clock.advance(timedelta(seconds=container.settings.reconcile_after_seconds + 1))
    result = await container.sweeper.reconcile_once()

    assert result.orders_settled >= 2
    # Money arrived but the 5-minute hold is long over: refund, no ticket.
    assert (await order_row(container, late["id"])).status == OrderStatus.REFUND_PENDING
    assert gateway.refund_calls.count(late["intent_id"]) == 1
    assert (await order_row(container, gone["id"])).status == OrderStatus.FAILED


async def test_reconciler_retries_failed_refund_requests(
    client: AsyncClient,
    container: Container,
    gateway: FakeGateway,
    clock: FrozenClock,
    show: dict[str, Any],
    seats: list[int],
) -> None:
    user = await new_user(client)
    order = await checkout(client, gateway, user, show["id"], seats[:1])
    await pay(client, order)
    gateway.fail_next = 1  # the refund call right after commit fails
    await client.post(f"/orders/{order['id']}/cancel", headers=user.headers)
    assert (await order_row(container, order["id"])).stripe_refund_id is None

    clock.advance(timedelta(seconds=container.settings.reconcile_after_seconds + 1))
    result = await container.sweeper.reconcile_once()
    assert result.refunds_retried >= 1
    assert (await order_row(container, order["id"])).stripe_refund_id is not None


async def test_reconciler_refunds_a_payment_whose_hold_expired_first(
    client: AsyncClient,
    container: Container,
    gateway: FakeGateway,
    clock: FrozenClock,
    show: dict[str, Any],
    seats: list[int],
) -> None:
    # The buyer pays, the webhook is lost, and the 5-minute hold expires long
    # before the 10-minute stale scan: the sweeper fails the order, and its
    # cancel does nothing to an intent already paid.
    user = await new_user(client)
    order = await checkout(client, gateway, user, show["id"], seats[:1])
    gateway.set_status(order["intent_id"], "succeeded")
    clock.advance(timedelta(seconds=container.settings.hold_ttl_seconds + 1))
    await container.sweeper.sweep_once()
    assert (await order_row(container, order["id"])).status == OrderStatus.FAILED
    assert gateway.intents[order["intent_id"]].status == "succeeded"

    clock.advance(timedelta(seconds=container.settings.reconcile_after_seconds + 1))
    result = await container.sweeper.reconcile_once()

    assert result.late_payments_refunded >= 1
    row = await order_row(container, order["id"])
    assert row.status == OrderStatus.REFUND_PENDING
    assert row.stripe_refund_id is not None
    assert gateway.refund_calls.count(order["intent_id"]) == 1
    async with container.sessions() as session:
        tickets = await session.scalar(
            select(func.count()).select_from(Ticket).where(Ticket.order_id == order["id"])
        )
    assert tickets == 0

    await container.sweeper.reconcile_once()
    assert gateway.refund_calls.count(order["intent_id"]) == 1


async def test_reconciler_cancels_an_ended_orders_open_intent_then_stops_checking(
    client: AsyncClient,
    container: Container,
    gateway: FakeGateway,
    clock: FrozenClock,
    show: dict[str, Any],
    seats: list[int],
) -> None:
    user = await new_user(client)
    order = await checkout(client, gateway, user, show["id"], seats[:1])
    clock.advance(timedelta(seconds=container.settings.hold_ttl_seconds + 1))
    gateway.fail_next = 1  # the sweeper's cancel fails: the intent stays payable
    await container.sweeper.sweep_once()
    assert gateway.intents[order["intent_id"]].status == "requires_payment_method"

    clock.advance(timedelta(seconds=container.settings.reconcile_after_seconds + 1))
    await container.sweeper.reconcile_once()
    assert gateway.intents[order["intent_id"]].status == "canceled"
    assert (await order_row(container, order["id"])).intent_closed_at is None

    second = await container.sweeper.reconcile_once()
    assert second.intents_closed >= 1
    assert (await order_row(container, order["id"])).intent_closed_at is not None

    cancels = gateway.cancel_calls.count(order["intent_id"])
    await container.sweeper.reconcile_once()
    assert gateway.cancel_calls.count(order["intent_id"]) == cancels
    assert (await order_row(container, order["id"])).status == OrderStatus.FAILED


async def test_admin_cancel_show_refunds_cancels_and_releases(
    client: AsyncClient,
    container: Container,
    gateway: FakeGateway,
    show: dict[str, Any],
    seats: list[int],
) -> None:
    paid_user = await new_user(client)
    unpaid_user = await new_user(client)
    holding_user = await new_user(client)
    paid = await checkout(client, gateway, paid_user, show["id"], seats[:2])
    await pay(client, paid)
    unpaid = await checkout(client, gateway, unpaid_user, show["id"], seats[2:3])
    held = (await hold(client, holding_user, show["id"], seats[3:4])).json()
    admin = await new_admin(client, container)

    first = await client.post(f"/admin/shows/{show['id']}/cancel", headers=admin.headers)
    assert (first.status_code, first.json()["status"]) == (200, "cancelled")
    again = await client.post(f"/admin/shows/{show['id']}/cancel", headers=admin.headers)
    assert again.status_code == 200

    assert (await order_row(container, paid["id"])).status == OrderStatus.REFUND_PENDING
    assert gateway.refund_calls.count(paid["intent_id"]) == 1
    assert (await order_row(container, unpaid["id"])).status == OrderStatus.CANCELLED
    assert gateway.intents[unpaid["intent_id"]].status == "canceled"
    assert await valid_tickets(container, seats[:4]) == []
    async with container.sessions() as session:
        held_row = await session.get(Hold, held["id"])
    assert held_row is not None and held_row.status == HoldStatus.RELEASED
    assert {s.status for s in await seat_rows(container, seats[:4])} == {SeatStatus.AVAILABLE}

    late = await hold(client, await new_user(client), show["id"], seats[5:6])
    assert (late.status_code, late.json()["code"]) == (409, "show_not_bookable")
    user = await new_user(client)
    assert (
        await client.post(f"/admin/shows/{show['id']}/cancel", headers=user.headers)
    ).status_code == 403
    assert (
        await client.post("/admin/shows/999999999/cancel", headers=admin.headers)
    ).status_code == 404
