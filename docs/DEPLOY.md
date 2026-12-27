# Deploying SeatLock for free

This runbook puts SeatLock online on free tiers, with no credit card:

| Part | Service | Region |
|---|---|---|
| Web app | Vercel Hobby | static files from Vercel's CDN; functions in Singapore (`sin1`) |
| API (one Docker web service) | Render Free | Singapore |
| Postgres 18 | Neon Free | AWS Asia Pacific (Singapore), `aws-ap-southeast-1` |
| Redis | Upstash Free | AWS Asia Pacific (Mumbai), `ap-south-1` |
| Metrics, dashboard, alert | Grafana Cloud Free | the closest available |
| CI, migrations, deploys | GitHub Actions | |

Everything is in test mode: Stripe accepts only `sk_test_` keys, and no real
money can move.

## How the deployed stack differs from local

| | Local (Docker Compose) | Deployed |
|---|---|---|
| Redis | Redis 7 container | Upstash, a managed Redis-compatible service over TLS (`rediss://`). The app uses only GET, SET, DEL, EXPIRE, EVAL, PUBLISH and SUBSCRIBE, which Upstash supports. |
| Postgres | Postgres 18 container | Neon, Postgres 18. Local, CI and the tests run 18 too, so keep the versions in step: a new Neon project must be created on 18, and moving to a newer major means changing `docker-compose.yml` and `backend/tests/conftest.py` with it. Neon suspends its compute after 5 idle minutes, so the first query after a quiet spell takes a moment longer. |
| Sweeper | a separate `worker` container (`SWEEPER_MODE=external`) | inside the API process (`SWEEPER_MODE=inprocess`): Render's free plan has no background workers. It pauses after `IDLE_PAUSE_SECONDS` without real traffic so Neon can suspend. |
| Migrations | the `migrate` container | GitHub Actions, before each deploy: Render's free plan has no pre-deploy command. |
| Seed data | run by hand | GitHub Actions, on every deploy when `PROD_SEED_ENABLED` is `true` |
| Payments | the fake gateway, with the "Pay" and "Try a declined card" buttons | Stripe test mode. The fake payment route is never registered in production; without Stripe keys, checkout says payments are off. |
| Database pool | 10 connections plus 5 overflow | 5 and no overflow (`DB_POOL_SIZE=5`, `DB_MAX_OVERFLOW=0`): one small instance against a small Neon compute |
| Cold starts | none | the API spins down after 15 minutes without traffic and takes about a minute to wake (unless the Grafana scrape keeps it warm, below) |
| Frontend deploys | `npm run dev` | Vercel's Git integration, on every push to `main`. It does not wait for CI; the API is gated, the frontend is not (see "First deploy"). |

## Set up the accounts, in this order

Each step needs a value from the one before it.

### 1. GitHub

Push the repository to GitHub. CI (`.github/workflows/ci.yml`) runs on every
push. `deploy.yml` runs after CI passes on `main`, and `keepalive.yml` once a
week. Nothing deploys until step 7: until the `DEPLOY_ENABLED` variable is
set, both Deploy and Keepalive are skipped.

### 2. Neon (Postgres)

1. Create a project: region **AWS Asia Pacific (Singapore)**, Postgres **18**.
2. Cap the compute at 0.25 CU: **Branches > production > Computes > Edit**,
   autoscaling from 0.25 to 0.25 CU. New projects autoscale up to 2 CU, which
   spends the free plan's 100 CU-hours up to eight times faster under load and
   gets the compute suspended for the rest of the month. 0.25 CU still allows
   112 connections, far above the API's pool of 5.
3. In the connection details, turn **connection pooling off** and copy the
   connection string. The host must not contain `-pooler`. The API uses
   prepared statements, which a transaction pooler breaks, so it connects
   directly. (`DB_TRANSACTION_POOLER=true` exists for a pooled URL, but the
   direct one is what this setup uses.)

   The repository is linked to its Neon project (`neon.ts`, and `.neon`,
   which is gitignored). `neon env pull` writes both URLs to a gitignored
   `.env.local` at the repository root: `DATABASE_URL_UNPOOLED` is the
   direct one; its `DATABASE_URL` is pooled, so don't use that one here.
4. That one URL goes in two places: Render's `DATABASE_URL` and GitHub's
   `MIGRATIONS_DATABASE_URL`. Keep `?sslmode=require` (and
   `channel_binding=require` if Neon adds it); the app converts them for
   asyncpg.

### 3. Upstash (Redis)

1. Create a Redis database: region **AWS ap-south-1 (Mumbai)**, TLS on.
2. Copy the **Redis** connection string (it starts with `rediss://` and
   carries the password), not the REST URL. It goes in Render's `REDIS_URL`.

Redis holds only caches, rate-limit buckets and realtime fan-out; Postgres is
the source of truth. If Upstash is unreachable, the API keeps working,
slower, and `/health/ready` reports `degraded`.

### 4. Stripe (test mode)

1. In the Stripe dashboard, work in a **sandbox** (Stripe's replacement for
   test mode; every new account starts with one), never live mode. Under
   **Developers > API keys**, copy the secret key (`sk_test_...`, for Render)
   and the publishable key (`pk_test_...`, for Vercel). The secret key never
   goes to the frontend, and the API refuses to start with anything but an
   `sk_test_` key.
2. The webhook endpoint needs the API's URL, so you create it in step 5.
3. Stripe accounts in India are invite-only for new signups. Without Stripe
   access, leave both Stripe variables empty: the demo still runs, buyers can
   hold seats, and checkout says payments are off. Razorpay test mode would
   be the fallback; it is not implemented.

### 5. Render (the API)

1. **New > Blueprint**, connect the repository, name the Blueprint and pick
   branch `main`; Render reads `render.yaml` and proposes one free web
   service, `seatlock-api`, in Singapore.
2. Fill in the values marked `sync: false`:

   | Variable | Value |
   |---|---|
   | `DATABASE_URL` | Neon's direct URL (step 2) |
   | `REDIS_URL` | Upstash's `rediss://` URL (step 3) |
   | `STRIPE_SECRET_KEY` | `sk_test_...`, or empty |
   | `STRIPE_WEBHOOK_SECRET` | empty for now (below), or empty if you have no Stripe |
   | `CORS_ORIGINS` | the Vercel origin you expect, e.g. `https://seatlock.vercel.app`; corrected in step 6 if Vercel gives another |

   Render generates `JWT_SECRET`, `QR_SIGNING_SECRET` and `METRICS_TOKEN`
   (random 256-bit values). The rest have fixed values in `render.yaml`:
   `APP_ENV=production`, `LOG_LEVEL=INFO`, `DB_POOL_SIZE=5`,
   `DB_MAX_OVERFLOW=0`, `DB_TRANSACTION_POOLER=false`,
   `ACCESS_TOKEN_TTL_SECONDS=900`, `REFRESH_TOKEN_TTL_SECONDS=1209600`,
   `SWEEPER_MODE=inprocess`, `SWEEP_INTERVAL_SECONDS=30`,
   `IDLE_PAUSE_SECONDS=600`, `HOLD_TTL_SECONDS=300`. Render sets
   `RENDER_GIT_COMMIT` itself; `/health/live` reports it as `release`.

   Render takes these values only while it creates the service; change them
   later under the service's **Environment**. The production profile refuses
   to start with `CORS_ORIGINS` empty, which is why it gets a value now.

   **Deploy Blueprint** starts the first deploy at once, before any migration
   has run: the API comes up, `/health/ready` answers 503 and the log shows
   `sweep failed` every 30 seconds, until the first run of `deploy.yml`
   (step 7) migrates Neon and redeploys. That is expected.
3. Note the service URL (`https://seatlock-api.onrender.com`, or with a
   suffix if the name is taken). This is `PROD_API_URL`.
4. **Settings > Deploy Hook**: copy the URL. This is
   `RENDER_DEPLOY_HOOK_URL`. Anyone holding it can trigger a deploy, so it is
   a secret.
5. Auto-deploy is off (`autoDeployTrigger: "off"`): every deploy goes through
   `deploy.yml`, after CI and migrations. Also open the Blueprint's
   **Settings** and set **Auto Sync** to **No**: otherwise a push that changes
   `render.yaml` makes Render redeploy on its own, before CI and migrations.
6. **Stripe webhook**: in your Stripe sandbox, open **Workbench > Webhooks**
   and click **Create an event destination**:
   1. **Your account**, payload format **Snapshot**, not the default Thin:
      the API reads the full object inside each event, which thin events
      leave out. API version: the newest offered (the backend's Stripe
      library pins `2026-12-16.endive`).
   2. Events: `payment_intent.succeeded`, `payment_intent.payment_failed`,
      `payment_intent.canceled` and `charge.refunded`.
   3. Destination type **Webhook endpoint**, URL
      `https://<api>/webhooks/stripe`.
   4. On the destination's page, **Reveal secret** and copy the signing secret
      (`whsec_...`) into Render's `STRIPE_WEBHOOK_SECRET`, and nowhere else.
      (The `whsec_` that `stripe listen` prints is for local development
      only.)

`ADMIN_EMAIL`, `ADMIN_PASSWORD`, `DEMO_USER_EMAIL` and `DEMO_USER_PASSWORD`
are not set on Render: the API never reads them. Only the seed does, and it
runs in GitHub Actions (step 7).

### 6. Vercel (the web app)

1. **Add New > Project**, import the repository, set **Root Directory** to
   `frontend`. The framework preset is Next.js; the build settings need no
   changes. The production branch is `main`.
2. Environment variables (Production):

   | Variable | Value |
   |---|---|
   | `NEXT_PUBLIC_API_BASE_URL` | `https://<api>` |
   | `NEXT_PUBLIC_WS_BASE_URL` | `wss://<api>` |
   | `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY` | `pk_test_...`, or empty |
   | `API_BASE_URL` | `https://<api>` (server-only: the session routes call the API with it) |

   `NEXT_PUBLIC_*` values are baked in at build time: change one, then
   redeploy.

   `frontend/vercel.json` pins the functions (the session routes, which call
   the API) to Singapore, `sin1`, next to the API. New projects otherwise run
   them in Washington, D.C. (`iad1`), adding a trip across the Pacific to every
   sign-in and refresh. Hobby allows exactly one region.
3. Deploy, and note the production URL (for example
   `https://seatlock.vercel.app`).
4. Back in Render, set `CORS_ORIGINS` to that exact origin: scheme and host,
   no trailing slash, no wildcard. Preview deployments get their own URLs,
   which the API will not accept; that is the price of an explicit allowlist.

### 7. GitHub secrets

**Settings > Secrets and variables > Actions > New repository secret** (or as
secrets of the `production` environment, which the deploy job uses):

| Secret | Value |
|---|---|
| `MIGRATIONS_DATABASE_URL` | Neon's direct URL (same as Render's `DATABASE_URL`) |
| `RENDER_DEPLOY_HOOK_URL` | the deploy hook (step 5) |
| `PROD_API_URL` | `https://<api>`, no trailing slash |
| `PROD_SEED_ENABLED` | `true` to seed on every deploy |
| `ADMIN_EMAIL`, `ADMIN_PASSWORD` | the admin account the seed creates |
| `DEMO_USER_EMAIL`, `DEMO_USER_PASSWORD` | the public demo login (never an admin) |

Then, under **Variables** on the same page, add the repository variable
`DEPLOY_ENABLED` with the value `true`. Until it exists, **Deploy** and
**Keepalive** are skipped rather than failing for want of these secrets.

Passwords need at least 8 characters. The demo login is published in the
README, so treat it as public: it is a plain user in a test-mode project, and
the seed forces it back to a plain user on every run.

### 8. Grafana Cloud (metrics)

1. Create a free stack, in the region closest to Singapore that is offered.
2. **Connections > Add new connection > Metrics Endpoint**: a scrape job with
   URL `https://<api>/metrics`, interval 1 minute, authentication **Bearer**
   with Render's `METRICS_TOKEN` (the token alone, without `Bearer `). Test
   the connection, then save. Grafana refuses a URL that answers without
   credentials; this one answers 401.
3. **Dashboards > New > Import**: upload
   `infra/grafana/dashboards/seatlock.json`. It asks for no data source: the
   panels follow the dashboard's **Data source** picker, which starts on the
   stack's Prometheus (`grafanacloud-<stack>-prom`).
4. Import the alert rule (payment failure rate above 5% for 5 minutes) from
   `infra/prometheus/alerts.yml`: **Alerting > Alert rules > Import to
   Grafana-managed rules**, import source **Prometheus YAML file**, data
   source the stack's Prometheus. (Or `mimirtool rules load` with the
   stack's Prometheus URL, instance id and an access-policy token; rules
   loaded that way are provisioned and not editable in the UI.) Put your
   address on the default email contact point (**Alerting > Contact
   points**) so the alert can reach you.

A 60-second scrape keeps the API warm: Render never sees 15 idle minutes,
so visitors skip the cold start. It costs about 730 of the workspace's 750
free hours a month, so this must be the workspace's only free web service.
It does not wake Neon: `/metrics` touches no database, and the sweeper does
not count scrapes (or `/health/live`) as activity.

### 9. cron-job.org (a second keepalive)

The weekly GitHub keepalive stops if GitHub disables scheduled workflows (see
"The keepalive stopped" below). A job on [cron-job.org](https://cron-job.org),
free, keeps Upstash alive independently of the repository.

1. **Create cronjob**: URL `https://<api>/health/ready`, once a week at a
   different hour from `keepalive.yml` (for example Mondays, 01:01 UTC), so
   one failing never takes the other with it.
2. Turn on the notification for failed executions: `/health/ready` answers
   503 when Redis or the database is unreachable, so the email doubles as a
   health alert.
3. Save, then run it once; it should return 200 with `"status":"ok"`.

Never more often than about hourly: each call wakes Neon, and frequent ones
would keep its compute awake.

## First deploy

1. With the secrets and `DEPLOY_ENABLED` in place, push to `main` (an empty commit works:
   `git commit --allow-empty -m "Deploy"`), or re-run the latest CI run on
   `main`.
2. CI passes, and **Deploy** runs:
   1. `alembic upgrade head` against Neon;
   2. `python -m seatlock.seed`, if `PROD_SEED_ENABLED` is `true`;
   3. a POST to the Render deploy hook with `ref=<the commit CI tested>`;
   4. a wait (up to 15 minutes; a free build takes a few) until
      `/health/live` names that commit and `/health/ready` answers 200;
   5. `scripts/smoke.py`: register a throwaway account, hold a seat, release
      it, and check that `/metrics` refuses a request without the token.
3. Open the Vercel URL, sign in with the demo login, hold a seat, and pay
   with `4242 4242 4242 4242` (any future date, any CVC).
4. Put the live URL and the demo login at the top of the README.

Vercel deploys the frontend on every push without waiting for CI. That is
safe here because the frontend only calls the public API, and API changes
follow the same rule as migrations: they add, and remove only once nothing
uses the old shape.

## Operations

### Seeding

Every deploy seeds when `PROD_SEED_ENABLED` is `true`. The seed is idempotent:
it creates missing accounts and demo shows, moves a demo show whose start
time has passed to 7, 14 or 21 days ahead (by show) and resets its seats, and
resets the demo user to a plain user. Changing `ADMIN_PASSWORD` or
`DEMO_USER_PASSWORD` in GitHub takes effect on the next deploy.

To seed by hand, from `backend/` with the same variables the workflow sets:

```sh
APP_ENV=local REDIS_URL=redis://127.0.0.1:6379/0 \
JWT_SECRET=unused QR_SIGNING_SECRET=unused \
DATABASE_URL='<neon direct url>' \
ADMIN_EMAIL=... ADMIN_PASSWORD=... DEMO_USER_EMAIL=... DEMO_USER_PASSWORD=... \
uv run python -m seatlock.seed
```

(The seed and migrations read only `DATABASE_URL` and the account variables;
the others satisfy the settings loader and sign nothing.)

### Re-running migrations

Re-run the failed **Deploy** job: `alembic upgrade head` does nothing when the
schema is already at head, and the rest of the job is safe to repeat. By
hand, from `backend/`, with the variables above minus the account ones:
`uv run alembic upgrade head`.

Every migration must keep the previous release working (the template in
`backend/src/seatlock/migrations/script.py.mako` spells out expand/contract):
it runs while the old release is still serving, and stays in place if that
release is rolled back.

### Rollback

Prefer rolling forward: `git revert` the bad commit (keeping any migration
file it added) and push. CI and the deploy run as usual.

For an immediate rollback, open the service in Render, pick the previous
successful deploy, and choose **Rollback**. The database stays at the newer
revision, which the older release can work with (expand/contract), but its
`/health/ready` reports the schema as `behind` and answers 503 until a
release that knows the revision is deployed. Render checks `/health/live`,
so the API keeps serving; the weekly keepalive will fail loudly in the
meantime. Never run `alembic downgrade` on production to "match": it can
drop data that newer code wrote.

### Rotating secrets

| Secret | Where | What happens |
|---|---|---|
| `JWT_SECRET` | Render: edit (or regenerate), save, redeploy | Access tokens (15 minutes) stop verifying; refresh tokens are opaque database rows, so open pages refresh silently. |
| `QR_SIGNING_SECRET` | Render | Tickets issued before no longer verify offline. Rotate only if it leaked. |
| `METRICS_TOKEN` | Render, then the Grafana scrape job | Scrapes fail until both match. |
| `STRIPE_SECRET_KEY` | Roll in Stripe, update Render | |
| `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY` | Roll in Stripe, update Vercel, redeploy the frontend | |
| `STRIPE_WEBHOOK_SECRET` | Roll the endpoint's secret in Stripe (it can keep the old one valid for a while), update Render | Deliveries signed with a secret Render does not have get a 400, and Stripe retries them. |
| Neon password | Reset the role's password in Neon; update Render `DATABASE_URL` and GitHub `MIGRATIONS_DATABASE_URL` | |
| Upstash password | Reset in Upstash; update Render `REDIS_URL` | |
| `RENDER_DEPLOY_HOOK_URL` | Regenerate in Render, update the GitHub secret | |
| Admin and demo passwords | GitHub secrets | Applied by the next deploy's seed. |

Render redeploys the service when its environment changes; if it does not,
trigger a deploy (or push).

### Restoring a paused or deleted free resource

- **Render suspended the service** (the workspace used its 750 hours, or its
  outbound bandwidth): it resumes at the start of the next month. A
  spun-down service is normal and wakes on the next request.
- **Neon suspended the compute** (the project used its 100 CU-hours): it
  resumes with the next billing period; the data is kept. Check that nothing
  keeps the database awake: only real traffic should, never `/metrics` or
  `/health/live`.
- **Neon data lost or damaged**: the free plan can restore up to 6 hours back
  (1 GB of changes). Otherwise, run the deploy again: migrations rebuild the
  schema and the seed rebuilds the demo.
- **Upstash deleted the database** (about 30 days without requests; warning
  emails come first): create a new one in the same region, put its URL in
  Render's `REDIS_URL`, and redeploy. Nothing needs restoring; Redis held
  only caches and counters.
- **The keepalive stopped**: GitHub disables scheduled workflows in a public
  repository after 60 days without activity, and then Upstash's 30-day clock
  runs out. Open **Actions > Keepalive**, choose **Enable workflow**, then
  **Run workflow** once. The cron-job.org job (step 9) keeps Upstash alive
  meanwhile.

### Logs and health

- Render's **Logs** tab shows the API's JSON logs; each line carries a
  `request_id`, which the API also returns as `X-Request-ID`.
- `GET /health/live`: the process is up, and which commit it runs.
- `GET /health/ready`: database reachable, schema at head, Redis status
  (`degraded` means Redis is down and the API is still serving).

## Known free-tier limits

Checked on 23 December 2026 against each provider's own pages. They change:
check again before relying on one.

| Service | Limit | Source |
|---|---|---|
| Render | 750 free instance hours per workspace per month; when they run out, free web services are suspended until the next month. A free web service spins down after 15 minutes without inbound traffic and takes about a minute to spin up. One instance only; Render may restart it at any time. Pre-deploy commands are for paid services only. | [render.com/docs/free](https://render.com/docs/free), [render.com/docs/deploys](https://render.com/docs/deploys) |
| Neon | 100 CU-hours of compute per project per month (at the 0.25 CU cap from the Neon setup, about 400 active hours); then the compute is suspended until the next billing period. Scale to zero after 5 idle minutes, always on. 1 GB of storage per project, 5 GB of network transfer per project per month, restores up to 6 hours back (1 GB of changes). | [neon.com/docs/introduction/plans](https://neon.com/docs/introduction/plans), [neon.com/pricing](https://neon.com/pricing) |
| Upstash Redis | One free database: 256 MB of data, 500K commands a month (commands beyond that return errors), 10 GB of bandwidth a month, 10,000 commands a second. Deleted after about 30 days without requests, after warning emails at 15 and 22 days. | [upstash.com/pricing/redis](https://upstash.com/pricing/redis), [upstash.com/docs/redis/help/faq](https://upstash.com/docs/redis/help/faq) |
| Vercel Hobby | One functions region (new projects default to `iad1`). Functions run at most 300 s; 4 active CPU-hours, 360 GB-hours of memory and 1,000,000 function invocations a month. Past a limit, the feature pauses until 30 days have passed; Hobby cannot buy more. | [vercel.com/docs/plans/hobby](https://vercel.com/docs/plans/hobby), [vercel.com/docs/limits](https://vercel.com/docs/limits), [function regions](https://vercel.com/docs/functions/configuring-functions/region) |
| Grafana Cloud | 10,000 active metric series, 14 days of retention. | [grafana.com/pricing](https://grafana.com/pricing/) |
| GitHub Actions | Scheduled workflows in a public repository are disabled after 60 days without repository activity. | [docs.github.com: disabling and enabling a workflow](https://docs.github.com/actions/managing-workflow-runs/disabling-and-enabling-a-workflow) |
| Stripe | New accounts in India are invite-only. | [Finextra report](https://www.finextra.com/newsarticle/44233/stripe-blames-regulatory-landscape-for-move-to-invite-only-in-india) |
