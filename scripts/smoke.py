"""Post-deploy smoke test: register, hold a seat, release it. No payment.

    uv run --project backend python scripts/smoke.py --api https://<api>

Run by deploy.yml once the new release is serving. It uses only public
routes, as a buyer would, and leaves the seat as it found it. Each run
registers one throwaway account (smoke-<random>@example.com): the API has no
route to delete users, by design.
"""

import argparse
import secrets
import sys
import time
import uuid
from typing import Any

import httpx

# A cold free-tier API can take about a minute to answer its first request.
TIMEOUT = httpx.Timeout(90.0)


class SmokeError(Exception):
    pass


def expect(response: httpx.Response, status: int, what: str) -> Any:
    if response.status_code != status:
        raise SmokeError(f"{what}: expected {status}, got {response.status_code}: {response.text}")
    return response.json() if response.content else None


def pick_seat(client: httpx.Client) -> tuple[int, int]:
    """A free seat on a bookable show: the last one, away from where people pick."""
    for show in expect(client.get("/shows"), 200, "list shows")["items"]:
        if show["status"] != "scheduled" or show["seats_available"] == 0:
            continue
        seats = expect(client.get(f"/shows/{show['id']}/seats"), 200, "seat map")["seats"]
        free = [seat["id"] for seat in seats if seat["status"] == "available"]
        if free:
            return show["id"], free[-1]
    raise SmokeError("no show has a free seat to hold")


def seat_status(client: httpx.Client, show_id: int, seat_id: int) -> str:
    seats = expect(client.get(f"/shows/{show_id}/seats"), 200, "seat map")["seats"]
    return next(seat["status"] for seat in seats if seat["id"] == seat_id)


def run(api: str) -> None:
    with httpx.Client(base_url=api.rstrip("/"), timeout=TIMEOUT) as client:
        ready = expect(client.get("/health/ready"), 200, "readiness")
        print(
            f"ready: database {ready['database']}, redis {ready['redis']}, schema {ready['schema']}"
        )
        # The production profile must guard its metrics.
        expect(client.get("/metrics"), 401, "metrics without a token")

        show_id, seat_id = pick_seat(client)
        credentials = {
            "email": f"smoke-{uuid.uuid4().hex[:12]}@example.com",
            "password": secrets.token_urlsafe(24),
        }
        expect(client.post("/auth/register", json=credentials), 201, "register")
        tokens = expect(client.post("/auth/login", json=credentials), 200, "login")
        auth = {"Authorization": f"Bearer {tokens['access_token']}"}
        print(f"signed in as {credentials['email']}")

        hold = expect(
            client.post(
                f"/shows/{show_id}/holds",
                json={"seat_ids": [seat_id]},
                headers={**auth, "Idempotency-Key": str(uuid.uuid4())},
            ),
            201,
            "hold",
        )
        print(f"held seat {seat_id} on show {show_id} (hold {hold['id']})")
        released = expect(client.delete(f"/holds/{hold['id']}", headers=auth), 200, "release")
        if released["status"] != "released":
            raise SmokeError(f"release left the hold {released['status']}")

        # Seat maps are cached for a few seconds; the release invalidates the
        # entry, but give a lagging cache a moment rather than fail on it.
        for _ in range(10):
            if seat_status(client, show_id, seat_id) == "available":
                print(f"released: seat {seat_id} is available again")
                return
            time.sleep(1)
        raise SmokeError(f"seat {seat_id} is not available after the release")


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--api", required=True, help="the API's base URL")
    args = parser.parse_args()
    try:
        run(args.api)
    except (SmokeError, httpx.HTTPError) as exc:
        print(f"smoke test failed: {exc}", file=sys.stderr)
        return 1
    print("smoke test passed")
    return 0


if __name__ == "__main__":
    sys.exit(main())
