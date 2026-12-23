"""Load test: 500 people browse seat maps while 100 race for one 200-seat show.

Local only. Start the Compose stack with the load-test override, then from
backend/ (see the README's "Load test" section):

    uv run --group loadtest locust -f loadtest/locustfile.py --config loadtest/locust.conf

When the run starts, a fresh 200-seat show is created through the admin API.
Racers register, read the seat map, try to hold 1-4 of the front-most seats it
shows as free, and then pay (through the fake gateway's dev route, so the real
settlement code runs) or release. Seat maps are cached for a few seconds, so
racers routinely ask for seats someone has just taken: those 409s are the race
being lost correctly, and are counted, not failed. When the run stops,
loadtest/verify.py checks in Postgres that no seat was sold twice.
"""

import json
import os
import platform
import random
import subprocess
import sys
import time
import uuid
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import requests
from locust import FastHttpUser, between, events, task
from locust.env import Environment
from locust.runners import MasterRunner, WorkerRunner

from loadtest.guard import OVERRIDE_FLAG, refusal
from loadtest.verify import DEFAULT_DATABASE_URL

HOLD_NAME = "POST /shows/[id]/holds"
SEATS_NAME = "GET /shows/[id]/seats"
# Ten rows of twenty: the 200-seat show the spec races on.
ROWS = [("ABC", "Front", 250_000), ("DEFG", "Middle", 150_000), ("HIJ", "Back", 90_000)]
SEATS_PER_ROW = 20
# Racers aim at the front of the house, as real buyers do: contention is the point.
HOT_SEATS = 40


@dataclass
class Race:
    show_id: int | None = None
    started_at: float = 0.0
    sold_out_at: float | None = None
    holds_created: int = 0
    holds_lost: int = 0
    orders_paid: int = 0
    holds_released: int = 0
    verified: bool | None = None


race = Race()


@events.init_command_line_parser.add_listener
def _add_options(parser: Any) -> None:
    parser.add_argument(
        OVERRIDE_FLAG,
        action="store_true",
        dest="not_local_ok",
        help="allow a host other than this machine (it burns the free tiers' quotas)",
    )
    parser.add_argument(
        "--admin-email",
        env_var="LOADTEST_ADMIN_EMAIL",
        default="",
        help="an admin account, to create the race show (no API route can make one)",
    )
    parser.add_argument(
        "--admin-password", env_var="LOADTEST_ADMIN_PASSWORD", default="", is_secret=True
    )
    parser.add_argument(
        "--database-url",
        env_var="LOADTEST_DATABASE_URL",
        default=DEFAULT_DATABASE_URL,
        help="Postgres for the verification query",
    )
    parser.add_argument(
        "--pay-share",
        type=float,
        default=0.02,
        # Each paid hold takes seats off sale for good. At 2%, 100 racers sell
        # the 200 seats in about a minute: long enough to measure a sustained
        # race, short enough that every run ends in a sell-out.
        help="share of won holds that go on to pay; the rest release, keeping the race open",
    )
    parser.add_argument("--results-json", default="", help="also write the summary here")


def _refuse(environment: Environment, message: str) -> None:
    print(message, file=sys.stderr)
    environment.process_exit_code = 2
    if environment.runner is not None:
        environment.runner.quit()
    else:
        sys.exit(2)


def _targets_refused(environment: Environment) -> str | None:
    options = environment.parsed_options
    if options is None or options.not_local_ok:
        return None
    return refusal(environment.host or "", "the API at") or refusal(
        options.database_url, "the database at"
    )


@events.init.add_listener
def _check_setup(environment: Environment, **_: Any) -> None:
    # The race show's id lives in this process; workers in other processes
    # would never see it, so distributed runs are refused rather than broken.
    if isinstance(environment.runner, MasterRunner | WorkerRunner):
        _refuse(environment, "Run the load test in one process (no --master/--worker).")
        return
    # The host may still be unset here (typed into the web UI later), so
    # test_start checks again.
    if environment.host and (message := _targets_refused(environment)):
        _refuse(environment, message)


@events.test_start.add_listener
def _create_race_show(environment: Environment, **_: Any) -> None:
    if message := _targets_refused(environment):
        _refuse(environment, message)
        return
    options = environment.parsed_options
    if not (options.admin_email and options.admin_password):
        _refuse(environment, "Set LOADTEST_ADMIN_EMAIL and LOADTEST_ADMIN_PASSWORD.")
        return
    host = environment.host
    login = requests.post(
        f"{host}/auth/login",
        json={"email": options.admin_email, "password": options.admin_password},
        timeout=30,
    )
    login.raise_for_status()
    stamp = datetime.now(UTC)
    rows = [
        {"label": label, "count": SEATS_PER_ROW, "tier": tier, "price_paise": price}
        for labels, tier, price in ROWS
        for label in labels
    ]
    created = requests.post(
        f"{host}/admin/shows",
        json={
            "title": f"Load test {stamp:%Y-%m-%d %H:%M:%S}",
            "venue": "Load Test Hall, Localhost",
            "starts_at": (stamp + timedelta(days=30)).isoformat(),
            "slug": f"load-test-{stamp:%Y%m%d%H%M%S}",
            "rows": rows,
        },
        headers={
            "Authorization": f"Bearer {login.json()['access_token']}",
            "Idempotency-Key": str(uuid.uuid4()),
        },
        timeout=30,
    )
    created.raise_for_status()
    race.show_id = created.json()["id"]
    race.started_at = time.monotonic()
    print(f"Racing on show {race.show_id} ({created.json()['seats_total']} seats)")


class SeatMapBrowser(FastHttpUser):
    """Someone looking at seat maps: anonymous, read-only, slow to click."""

    fixed_count = 500
    wait_time = between(2, 6)

    def on_start(self) -> None:
        shows = self.client.get("/shows", name="GET /shows").json()["items"]
        self.show_ids = [show["id"] for show in shows]

    def _pick_show(self) -> int:
        # Half the time, the show everyone is racing for.
        if race.show_id is not None and (random.random() < 0.5 or not self.show_ids):
            return race.show_id
        return random.choice(self.show_ids)

    @task(6)
    def seat_map(self) -> None:
        self.client.get(f"/shows/{self._pick_show()}/seats", name=SEATS_NAME)

    @task(2)
    def show(self) -> None:
        self.client.get(f"/shows/{self._pick_show()}", name="GET /shows/[id]")

    @task(1)
    def catalogue(self) -> None:
        self.client.get("/shows", name="GET /shows")


class HoldRacer(FastHttpUser):
    """A buyer racing for the front rows of the load-test show."""

    fixed_count = 100
    wait_time = between(0.5, 2)

    def on_start(self) -> None:
        email = f"loadtest-{uuid.uuid4().hex[:12]}@example.com"
        password = uuid.uuid4().hex
        credentials = {"email": email, "password": password}
        self.client.post("/auth/register", json=credentials, name="POST /auth/register")
        tokens = self.client.post("/auth/login", json=credentials, name="POST /auth/login").json()
        self.auth = {"Authorization": f"Bearer {tokens['access_token']}"}

    @task
    def race_for_seats(self) -> None:
        show_id = race.show_id
        if show_id is None or race.sold_out_at is not None:
            return
        seats = self.client.get(f"/shows/{show_id}/seats", name=SEATS_NAME).json()["seats"]
        free = [seat["id"] for seat in seats if seat["status"] == "available"]
        if not free:
            if all(seat["status"] == "booked" for seat in seats):
                race.sold_out_at = time.monotonic()
            return
        wanted = random.sample(free[:HOT_SEATS], min(random.randint(1, 4), len(free)))
        hold_id = self._hold(show_id, wanted)
        if hold_id is None:
            return
        if random.random() < self.environment.parsed_options.pay_share:
            self._pay(hold_id)
        else:
            self.client.delete(f"/holds/{hold_id}", headers=self.auth, name="DELETE /holds/[id]")
            race.holds_released += 1

    def _hold(self, show_id: int, seat_ids: list[int]) -> int | None:
        with self.client.post(
            f"/shows/{show_id}/holds",
            json={"seat_ids": seat_ids},
            headers={**self.auth, "Idempotency-Key": str(uuid.uuid4())},
            name=HOLD_NAME,
            catch_response=True,
        ) as response:
            if response.status_code == 201:
                race.holds_created += 1
                return int(response.json()["id"])
            if response.status_code == 409:
                # Someone else got a seat first: the answer we want, so a success.
                race.holds_lost += 1
                response.success()
                return None
            response.failure(f"hold answered {response.status_code}")
            return None

    def _pay(self, hold_id: int) -> None:
        order = self.client.post(
            "/orders",
            json={"hold_id": hold_id},
            headers={**self.auth, "Idempotency-Key": str(uuid.uuid4())},
            name="POST /orders",
        )
        if order.status_code != 201:
            return
        paid = self.client.post(
            f"/dev/orders/{order.json()['id']}/pay",
            json={"outcome": "succeeded"},
            headers=self.auth,
            name="POST /dev/orders/[id]/pay",
        )
        if paid.status_code == 202:
            race.orders_paid += 1


def _machine() -> str:
    memory_gib = os.sysconf("SC_PAGE_SIZE") * os.sysconf("SC_PHYS_PAGES") / 2**30
    return (
        f"{platform.system()} {platform.release()} {platform.machine()}, "
        f"{os.cpu_count()} cores, {memory_gib:.0f} GiB"
    )


@events.test_stop.add_listener
def _report(environment: Environment, **_: Any) -> None:
    if race.show_id is None:
        return
    ended = race.sold_out_at or time.monotonic()
    window = max(ended - race.started_at, 1e-9)
    holds = environment.stats.get(HOLD_NAME, "POST")
    seat_maps = environment.stats.get(SEATS_NAME, "GET")
    options = environment.parsed_options
    summary = {
        "show_id": race.show_id,
        "users": options.num_users,
        "racing_seconds": round(window, 1),
        "sold_out": race.sold_out_at is not None,
        "hold_attempts": holds.num_requests,
        "holds_created": race.holds_created,
        "holds_lost_409": race.holds_lost,
        "hold_failures": holds.num_failures,
        "holds_per_second": round(race.holds_created / window, 1),
        "hold_attempts_per_second": round(holds.num_requests / window, 1),
        "hold_p50_ms": holds.get_response_time_percentile(0.5),
        "hold_p95_ms": holds.get_response_time_percentile(0.95),
        "hold_p99_ms": holds.get_response_time_percentile(0.99),
        "seat_map_requests": seat_maps.num_requests,
        "seat_map_p95_ms": seat_maps.get_response_time_percentile(0.95),
        "orders_paid": race.orders_paid,
        "holds_released": race.holds_released,
        "total_requests": environment.stats.total.num_requests,
        "total_failures": environment.stats.total.num_failures,
        "requests_per_second": round(environment.stats.total.total_rps, 1),
        "load_generator": _machine(),
    }
    print("\nLoad test summary")
    for key, value in summary.items():
        print(f"  {key:26} {value}")

    command = [sys.executable, "-m", "loadtest.verify", "--show-id", str(race.show_id)]
    command += ["--database-url", options.database_url]
    if options.not_local_ok:
        command.append(OVERRIDE_FLAG)
    # A separate process: the check uses asyncio, and Locust runs on gevent.
    backend = Path(__file__).resolve().parent.parent
    result = subprocess.run(command, cwd=backend, check=False)  # noqa: S603 - fixed program
    race.verified = result.returncode == 0
    summary["verified_no_double_sale"] = race.verified

    if options.results_json:
        Path(options.results_json).write_text(json.dumps(summary, indent=2) + "\n")


@events.quitting.add_listener
def _fail_unverified(environment: Environment, **_: Any) -> None:
    if race.verified is False:
        environment.process_exit_code = 1
