# SeatLock backend

FastAPI + SQLAlchemy 2.0 (async) + Alembic, managed with uv. See the
repository README for the architecture and the double-booking defences.

```
src/seatlock/
  api/            routers and request/response schemas (no DB access)
  services/       business logic and transaction boundaries
  repositories/   queries
  models/         ORM tables and their load-bearing constraints
  core/           clock, errors, logging, metrics, middleware
  payments/       Stripe client interface, real and fake implementations
  migrations/     Alembic revisions (packaged as seatlock:migrations)
tests/            pytest against real Postgres and Redis (testcontainers)
loadtest/         Locust load test and its no-double-sale check (local only; see the root README)
```

```sh
uv sync                        # install
cp .env.example .env           # configure
uv run alembic upgrade head    # migrate (or let docker compose do it)
./check.sh                     # what CI runs: secrets scan, ruff, mypy, tests, coverage
```
