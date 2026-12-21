# SeatLock

An event-ticketing backend whose one guarantee is that a seat is sold exactly
once: under concurrent buyers, payment retries, duplicate webhooks and worker
crashes.

The full write-up (architecture, the double-booking defences, load-test
results and the live demo) lands with Milestone 9. For now:

```
backend/    FastAPI API, worker, migrations, tests (Python, uv)
frontend/   Next.js web app
infra/      Prometheus and Grafana provisioning
docs/       deployment runbook, screenshots
scripts/    repo-wide checks
```

```sh
cp backend/.env.example backend/.env   # fill in the two secrets
docker compose up --build              # api on http://localhost:8000
backend/check.sh                       # lint, types, tests, coverage gate
```
