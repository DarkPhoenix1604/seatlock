"""Checks, after a load test, that no seat was sold twice.

    uv run python -m loadtest.verify [--show-id N] [--database-url URL]

Reads Postgres directly, not the API: the question is what the database
ended up holding, whatever the API answered along the way. Exits 1 if any
check finds a row, so the Locust run (which calls this when it stops) fails.
"""

import argparse
import asyncio
import os
import sys
from dataclasses import dataclass
from datetime import datetime

import asyncpg

from loadtest.guard import OVERRIDE_FLAG, refusal

# The Compose stack publishes Postgres on 127.0.0.1:5440 (POSTGRES_PORT).
DEFAULT_DATABASE_URL = "postgresql://seatlock:seatlock@localhost:5440/seatlock"

# Each query lists the seats that break one rule; an empty result is a pass.
# $1 is the show id, or NULL for every show; $2 is "now".
_CHECKS: tuple[tuple[str, str], ...] = (
    (
        "No seat has more than one valid ticket",
        """
        SELECT t.seat_id, count(*) AS tickets
        FROM tickets t JOIN seats s ON s.id = t.seat_id
        WHERE t.status = 'valid' AND ($1::bigint IS NULL OR s.show_id = $1)
        GROUP BY t.seat_id
        HAVING count(*) > 1
        """,
    ),
    (
        "Every booked seat has a valid ticket",
        """
        SELECT s.id AS seat_id
        FROM seats s
        WHERE s.status = 'booked' AND ($1::bigint IS NULL OR s.show_id = $1)
          AND NOT EXISTS (
            SELECT 1 FROM tickets t WHERE t.seat_id = s.id AND t.status = 'valid'
          )
        """,
    ),
    (
        "Every valid ticket is for a booked seat",
        """
        SELECT t.seat_id, s.status
        FROM tickets t JOIN seats s ON s.id = t.seat_id
        WHERE t.status = 'valid' AND s.status <> 'booked'
          AND ($1::bigint IS NULL OR s.show_id = $1)
        """,
    ),
    (
        # Unexpired only: expiry is lazy, so a hold past its deadline can
        # still read 'active' after a new buyer has rightly taken its seats.
        "No seat is in two live holds",
        """
        SELECT hs.seat_id, count(*) AS holds
        FROM hold_seats hs JOIN holds h ON h.id = hs.hold_id
        WHERE h.status = 'active' AND h.expires_at > $2
          AND ($1::bigint IS NULL OR h.show_id = $1)
        GROUP BY hs.seat_id
        HAVING count(*) > 1
        """,
    ),
)


@dataclass(frozen=True)
class CheckResult:
    name: str
    offending: list[dict[str, object]]

    @property
    def passed(self) -> bool:
        return not self.offending


@dataclass(frozen=True)
class Totals:
    seats: int
    booked: int
    valid_tickets: int
    paid_orders: int


async def run_checks(
    conn: asyncpg.Connection, show_id: int | None, now: datetime | None = None
) -> list[CheckResult]:
    """Every check, on one show or on all of them."""
    if now is None:
        now = await conn.fetchval("SELECT now()")
    results = []
    for name, query in _CHECKS:
        # asyncpg refuses arguments a query does not use, and only one uses "now".
        args = (show_id, now) if "$2" in query else (show_id,)
        rows = await conn.fetch(query, *args)
        results.append(CheckResult(name, [dict(row) for row in rows]))
    return results


async def totals(conn: asyncpg.Connection, show_id: int | None) -> Totals:
    row = await conn.fetchrow(
        """
        SELECT
          (SELECT count(*) FROM seats s WHERE $1::bigint IS NULL OR s.show_id = $1) AS seats,
          (SELECT count(*) FROM seats s
             WHERE s.status = 'booked' AND ($1::bigint IS NULL OR s.show_id = $1)) AS booked,
          (SELECT count(*) FROM tickets t JOIN seats s ON s.id = t.seat_id
             WHERE t.status = 'valid' AND ($1::bigint IS NULL OR s.show_id = $1))
             AS valid_tickets,
          (SELECT count(DISTINCT o.id) FROM orders o JOIN holds h ON h.id = o.hold_id
             WHERE o.status = 'paid' AND ($1::bigint IS NULL OR h.show_id = $1))
             AS paid_orders
        """,
        show_id,
    )
    return Totals(**dict(row))


def _asyncpg_url(url: str) -> str:
    # The app's DATABASE_URL names the SQLAlchemy driver; asyncpg wants plain postgresql://.
    return url.replace("postgresql+asyncpg://", "postgresql://", 1)


async def verify(database_url: str, show_id: int | None) -> bool:
    conn = await asyncpg.connect(_asyncpg_url(database_url))
    try:
        results = await run_checks(conn, show_id)
        counts = await totals(conn, show_id)
    finally:
        await conn.close()
    scope = f"show {show_id}" if show_id is not None else "every show"
    print(
        f"Verification on {scope}: {counts.seats} seats, {counts.booked} booked, "
        f"{counts.valid_tickets} valid tickets, {counts.paid_orders} paid orders"
    )
    for result in results:
        print(f"  {'PASS' if result.passed else 'FAIL'}  {result.name}")
        for row in result.offending[:10]:
            print(f"        {row}")
    return all(result.passed for result in results)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="python -m loadtest.verify", description=__doc__)
    parser.add_argument("--show-id", type=int, help="check one show (default: every show)")
    parser.add_argument(
        "--database-url",
        default=os.environ.get("LOADTEST_DATABASE_URL", DEFAULT_DATABASE_URL),
        help="Postgres to read (env LOADTEST_DATABASE_URL; default: the Compose stack's)",
    )
    parser.add_argument(OVERRIDE_FLAG, action="store_true", dest="not_local_ok")
    args = parser.parse_args(argv)
    problem = refusal(args.database_url, "the database at")
    if problem and not args.not_local_ok:
        print(problem, file=sys.stderr)
        return 2
    return 0 if asyncio.run(verify(args.database_url, args.show_id)) else 1


if __name__ == "__main__":
    sys.exit(main())
