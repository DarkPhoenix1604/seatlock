# SeatLock

**Live demo:** [seatlock-jet.vercel.app](https://seatlock-jet.vercel.app).
Sign in as `demo@example.com` / `cinema-curtain-9077`, or register, and pay
with Stripe's test card `4242 4242 4242 4242` (any future date, any CVC). It
runs on free tiers (Vercel, Render, Neon, Upstash), set up by the runbook in
[docs/DEPLOY.md](docs/DEPLOY.md).
**Cold start:** on the free tier, the first request after the API has been
idle can take about a minute; the site shows a "waking up" state while it
does.

![The show page with a live hold: seat map, countdown and the held seats](docs/screenshots/live/show-hold-1440-dark.png)

| Landing | Checkout (Stripe test mode) | Tickets |
|---|---|---|
| ![The landing page: "Seats, sold once."](docs/screenshots/live/landing-1440-dark.png) | ![Checkout with Stripe's card form beside the held seats and their countdown](docs/screenshots/live/checkout-1440-dark.png) | ![The booking page: signed QR tickets](docs/screenshots/live/success-1440-dark.png) |

Taken from the live demo. Every page at 375 and 1440px, in both themes, is
in [docs/screenshots/live/](docs/screenshots/live/).

## What it is

SeatLock sells tickets to seated events, and it guarantees one thing: **a
seat is sold exactly once**. That holds when a hundred buyers press "Hold" on
the same seat in the same millisecond, when a payment is retried, when Stripe
delivers the same webhook five times, when a payment lands after the hold
expired, and when the worker crashes halfway through.

It is a FastAPI backend on Postgres and Redis, with Stripe in test mode, and
a Next.js web app on top. Buyers pick seats on a live seat map (other people's
holds appear as they happen, over a WebSocket), hold them for five minutes,
pay, and get signed QR tickets. Admins build shows with a live preview of the
hall.

| | |
|---|---|
| Backend | Python 3.12, FastAPI, Pydantic v2, SQLAlchemy 2 (async, asyncpg), Alembic |
| Data | Postgres 18 (the source of truth), Redis 7 (cache, rate limits, pub/sub) |
| Payments | Stripe PaymentIntents and webhooks, test mode only, behind an interface with a fake |
| Frontend | Next.js (App Router), TypeScript, Tailwind CSS v4 |
| Quality | pytest on real Postgres and Redis (testcontainers), Playwright and axe, mypy --strict, ruff, a services coverage gate |
| Operations | Docker Compose, GitHub Actions, Prometheus metrics, a Grafana dashboard with an alert, JSON logs |

```
backend/    API, worker, migrations, tests, load test
frontend/   Next.js web app and its Playwright tests
infra/      Prometheus and Grafana provisioning
docs/       deployment runbook, screenshots, design QA, Lighthouse report
scripts/    repo-wide checks (no credentials in git)
```

## Architecture

Locally, everything runs in Docker Compose:

```mermaid
flowchart LR
    browser([Browser])
    subgraph compose [Docker Compose]
        web["Next.js app<br/>pages + session routes (BFF)"]
        api["FastAPI API<br/>REST + WebSocket"]
        worker["Worker<br/>sweeper + reconciler"]
        pg[("Postgres 18<br/>source of truth")]
        redis[("Redis 7<br/>cache, limits, pub/sub")]
    end
    stripe["Stripe (test mode)"]
    cli["stripe listen"]

    browser -- pages, session cookie --> web
    browser -- "bearer token, WebSocket" --> api
    web -- "login / refresh" --> api
    api --> pg
    api --> redis
    worker --> pg
    worker --> redis
    api -- PaymentIntents, refunds --> stripe
    stripe -- webhooks --> cli -- forwards --> api
```

Deployed, it stays inside free tiers, with no credit card:

```mermaid
flowchart LR
    browser([Browser])
    vercel["Vercel<br/>Next.js app + BFF"]
    render["Render (Singapore)<br/>API with in-process sweeper"]
    neon[("Neon Postgres<br/>ap-southeast-1")]
    upstash[("Upstash Redis<br/>ap-south-1, TLS")]
    stripe["Stripe (test mode)"]
    grafana["Grafana Cloud"]
    gha["GitHub Actions"]

    browser --> vercel
    browser -- "bearer token, wss" --> render
    vercel -- "login / refresh" --> render
    render --> neon
    render --> upstash
    stripe -- "signed webhooks" --> render
    grafana -- "scrapes /metrics (token)" --> render
    gha -- "migrate + seed" --> neon
    gha -- "deploy hook, smoke test" --> render
```

Each push to `main` that passes CI migrates Neon, seeds it, deploys that
exact commit to Render, waits for it to serve and smoke-tests it
(`.github/workflows/deploy.yml`); [docs/DEPLOY.md](docs/DEPLOY.md) covers
setting it up, and where the deployed stack differs from the local one.

The API never holds a transaction open across a network call, and nothing in
Redis is needed for correctness: if Redis goes away, seat maps are read from
Postgres, the rate limiter fails open to a per-process limiter, and realtime
events are broadcast within the process.

## The double-booking problem

Two people want seat A7. Both see it free, both press "Hold" at once, and the
naive "check, then write" sells it twice. Payments add more ways to get it
wrong: a retried request, a duplicate webhook, a payment that arrives after
the hold ran out. Each layer below closes one of those gaps, and each has a
test that tries to break it.

1. **Row locks.** A hold locks the requested seat rows (`SELECT ... FOR
   UPDATE`) in one short transaction, checks they are free, and marks them
   held. A second buyer waits for the lock, finds the seat held and gets a
   409. The headline test fires 100 simultaneous holds at one seat on real
   Postgres: exactly one wins, and 99 get a 409.
2. **Ordered locking.** Every code path takes locks in one global order:
   show, then order, then holds, then seats by ascending id. Buyers asking
   for {3, 7} and {7, 3} both lock seat 3 first, so one waits instead of
   both deadlocking. The load test found the one path that broke this rule
   (releasing a hold updated its seats in whatever order Postgres scanned
   them, and deadlocked against a new hold under load). It now locks in id
   order too, and a test replays the deadlock step by step.
3. **Partial unique constraints.** The database refuses what the code must
   never do: at most one *valid* ticket per seat, one *active* hold per buyer
   per show, one *live* order per hold. A seat is `held` exactly when it
   points at a hold (a CHECK constraint). Even a bug in the application
   cannot sell a seat twice.
4. **Idempotency keys.** Holds, orders and admin actions take an
   `Idempotency-Key`. The key is claimed in the same transaction as the
   change, so a retry (or a concurrent duplicate) gets the stored response,
   not a second order; the same key with a different body is a 422. Failed
   requests are never cached.
5. **Webhook dedupe in one transaction.** Stripe's event id is recorded, the
   payment is applied, and the event is marked processed, all in one
   transaction. A crash between "recorded" and "processed" is impossible, so
   a redelivery is never dropped as a duplicate of an event that was never
   applied. Signatures are checked against the raw body; amounts are
   recomputed server-side and a mismatch is never booked.
6. **Lazy expiry.** A hold past its deadline counts as free the moment it
   expires, for seat maps and for new holds, whether or not the sweeper has
   run. The sweeper only brings the stored state up to date (and runs under
   a Postgres advisory lock, so several can run at once), which makes it
   safe to run in-process on a free host that sleeps.
7. **Refunds for late payments.** If the money arrives after the hold ended,
   the seats may already belong to someone else, so they are left alone:
   the order moves to `refund_pending` and the payment is refunded, exactly
   once. Orders only ever move forward (`paid` never becomes `failed`), so
   out-of-order webhooks cannot undo a sale. A reconciler asks Stripe about
   orders whose webhook never came, including orders that already failed
   when their hold expired: a payment found there is refunded too.

## How to run it

You need Docker (with Compose) and, for the web app, Node 22.

```sh
cp backend/.env.example backend/.env
# Set JWT_SECRET and QR_SIGNING_SECRET to long random strings, and pick
# passwords for ADMIN_PASSWORD and DEMO_USER_PASSWORD.

docker compose up --build -d                          # API on http://localhost:8000
docker compose run --rm api python -m seatlock.seed   # admin, demo user, three shows

cd frontend
cp .env.example .env.local
npm ci
npm run dev                                           # http://localhost:3000
```

The seed script is idempotent: it creates the admin and demo accounts from
`ADMIN_EMAIL`/`ADMIN_PASSWORD` and `DEMO_USER_EMAIL`/`DEMO_USER_PASSWORD`, and
three shows (a stadium concert, an arena concert and a comedy night). Running
it again moves past shows forward and resets their seats. Nobody can make
themselves an admin through the API; `python -m seatlock.cli make-admin
<email>` and `revoke-admin` are the only ways to change a role.

**Payments without a Stripe account.** With the Stripe keys left blank, the
API uses a built-in fake gateway, and checkout shows "Pay" and "Try a
declined card" buttons. Both run the real settlement code (the same path a
Stripe webhook takes); only the signature check is skipped.

**Payments with Stripe test mode.** Put your `sk_test_...` key in
`backend/.env` and the `pk_test_...` key in `frontend/.env.local` (the secret
key never goes near the frontend). The dashboard's webhook signing secret does
not work for localhost: run the Stripe CLI instead, and put the `whsec_...`
it prints in `backend/.env` as `STRIPE_WEBHOOK_SECRET`.

```sh
stripe listen --forward-to localhost:8000/webhooks/stripe
```

The deployed API uses the `whsec_` of a separate dashboard endpoint
registered for its URL. Test cards (any future expiry, any CVC):

| Card | Result |
|---|---|
| 4242 4242 4242 4242 | Succeeds |
| 4000 0025 0000 3155 | Asks for 3-D Secure authentication |
| 4000 0000 0000 9995 | Declined: insufficient funds |
| 4000 0000 0000 0002 | Declined: generic |

**Checks.** `backend/check.sh` runs what CI runs for the backend: the secrets
scan, ruff, mypy --strict, the tests on real Postgres and Redis, and the
coverage gate. The frontend's end-to-end tests are described in
[frontend/README.md](frontend/README.md). For metrics, add
`-f docker-compose.observability.yml` to bring up Prometheus and Grafana with
the dashboard and its alert.

## Load test

`backend/loadtest/` runs 500 people browsing seat maps while 100 buyers race
for a fresh 200-seat show: each racer reads the seat map, holds 1-4 of the
front-most free seats, then pays (2% of the time) or releases, until the show
sells out. When the run stops, a query on Postgres checks that no seat has
more than one valid ticket, that booked seats and tickets agree, and that no
seat sits in two live holds. A failed check fails the run.

It runs only against the local Compose stack: it refuses any host other than
this machine unless you pass `--i-know-this-burns-free-tier-quotas`. The
stack runs with the rate limits lifted (every simulated user shares one IP),
using the override in `backend/loadtest/`:

```sh
docker compose -f docker-compose.yml -f backend/loadtest/docker-compose.loadtest.yml up --build -d
docker compose run --rm api python -m seatlock.seed

cd backend
export LOADTEST_ADMIN_EMAIL=admin@example.com LOADTEST_ADMIN_PASSWORD=...   # the seeded admin
uv run --group loadtest locust --config loadtest/locust.conf
```

The run prints a summary (and writes it as JSON with `--results-json`):
holds per second, hold latency percentiles, the seat-map latency and the
verification result. Record new results in the table below, with the machine
they ran on. `uv run python -m loadtest.verify` re-runs the verification on
its own.

Measured on 23 December 2026, three runs, each on a freshly reset and
seeded stack, with the defaults in `locust.conf` (600 users, 3 minutes):

| Run | Holds/sec | Hold attempts/sec | Hold p50 | Hold p95 | Hold p99 | Lost races (409) | Seat-map p95 | Sold out after | Failed requests | Double sales |
|---|---|---|---|---|---|---|---|---|---|---|
| 1 | 58.6 | 70.5 | 9 ms | 93 ms | 310 ms | 862 of 5,094 | 32 ms | 72.3 s | 0 | 0 |
| 2 | 58.3 | 70.3 | 10 ms | 87 ms | 300 ms | 847 of 4,961 | 32 ms | 70.5 s | 0 | 0 |
| 3 | 58.3 | 69.8 | 9 ms | 97 ms | 340 ms | 784 of 4,763 | 32 ms | 68.2 s | 0 | 0 |

Holds/sec counts holds won, over the racing window (start to sell-out).
Each run made 36,000-37,000 requests in all, 202-207 a second.

Machine: Apple M4 MacBook Air, 10 cores, 16 GB, macOS 27.0.1. The stack ran
in Docker 29.5.2 with 4 CPUs and 5.8 GiB allotted to its VM, and the API as
one uvicorn process. Locust 2.48.0 ran on the same machine.

These numbers show correctness under contention at a fixed offered load,
not peak throughput: each racer pauses 0.5-2 s between attempts, so 100
racers offer about 70 holds a second, and the API kept up with a 9 ms
median. A first run, before the release-path fix above, hit that deadlock
once (one 500) and sold no seat twice even then.

## Design trade-offs

**Pessimistic over optimistic locking.** The obvious alternative is a version
column and "update where version = n", retrying on a miss. That is cheap when
conflicts are rare, but a hot seat at on-sale time is the opposite: dozens of
buyers retrying the same row turn into a retry storm. Locking the seat rows
makes the losers wait a few milliseconds and then get a clean 409, and the
global lock order keeps it deadlock-free. The cost is that transactions must
stay short, so no transaction ever waits on Stripe or Redis. (Seats still
carry versions: clients use them to order realtime events, not to resolve
races.)

**Holds in Postgres, not Redis.** Holding seats with `SET NX` and a TTL in
Redis would be fast, but then the hold and the sale live in two stores with
no transaction between them, and a Redis failover that loses a key sells the
seat twice. Holds are Postgres rows, written in the same transaction as the
seat status, with lazy expiry instead of a TTL. Redis does what it is good at
(caching seat maps, rate limits, fanning out realtime events), and the app
keeps working when it is down. It also fits Upstash's free tier, which counts
commands.

**Webhooks, not the browser's redirect, confirm payment.** The redirect back
from Stripe can be lost (a closed tab) or faked (anyone can visit the success
URL). Only Stripe's signed webhook books seats; the success page waits for the
order to turn paid. The reconciler covers webhooks that never arrive.

**An in-process sweeper on free hosting.** Render's free tier has no
background workers or cron. Locally the sweeper is a separate worker; when
deployed it runs inside the API (`SWEEPER_MODE=inprocess`), under a Postgres
advisory lock so two instances never sweep at once. After ten minutes without
traffic it stops querying, so Neon can scale to zero. Because expiry is lazy,
a sleeping sweeper delays housekeeping, never correctness.

**Bearer tokens and a BFF, not cross-site cookies.** The web app and the API
live on different sites (Vercel and Render). Cookies across sites need
`SameSite=None`, which browsers increasingly block as third-party cookies,
and which reopens CSRF. Instead the API is bearer-only and allows no
credentialed CORS. Session routes on the web app's own origin keep the
rotating refresh token in an httpOnly, `SameSite=Lax` cookie, and the page
holds only a short-lived access token in memory. Admin routes re-read the role
from the database on every request, so a demoted admin's token stops working
at once.

## Out of scope

- Real money: Stripe live mode is refused at startup (only `sk_test_` keys
  are accepted).
- Email: no ticket or receipt emails, email verification, or password reset.
- Ticket scanning: QR codes are signed and verifiable offline, but there is
  no scanner app or check-in flow.
- Editing a show after creation (shows can be created and cancelled), seat
  maps beyond straight rows, accessible-seating rules.
- Partial refunds, resale, waitlists and dynamic pricing.
- Multi-region deployment and horizontal scaling beyond what Postgres row
  locks and Redis pub/sub already allow.
