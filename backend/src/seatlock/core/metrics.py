"""Prometheus metrics. Counters are per process, so each container runs one."""

from prometheus_client import Counter, Gauge, Histogram

HTTP_REQUESTS = Counter(
    "http_requests_total", "HTTP requests by final status", ["method", "route", "status"]
)
HTTP_REQUEST_DURATION = Histogram(
    "http_request_duration_seconds",
    "HTTP request latency",
    ["method", "route"],
    buckets=(0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10),
)

# Business metrics. Never labelled by user, show or seat: label values must
# stay a small fixed set or every new show would mint new time series.
HOLDS_CREATED = Counter("holds_created_total", "Holds created")
HOLD_CONFLICTS = Counter("hold_conflicts_total", "Hold requests refused (seat or hold-limit)")
HOLDS_EXPIRED = Counter("holds_expired_total", "Holds ended by expiry")
HOLD_DURATION = Histogram(
    "hold_duration_seconds",
    "Time from hold creation to its end",
    ["outcome"],  # converted | released | expired
    buckets=(5, 15, 30, 60, 120, 180, 240, 300, 600, 1800),
)
PAYMENTS = Counter("payments_total", "Payment outcomes from Stripe", ["result"])
REFUNDS = Counter("refunds_total", "Refunds requested", ["reason"])
CACHE_HITS = Counter("cache_hits_total", "Cache hits", ["cache"])
CACHE_MISSES = Counter("cache_misses_total", "Cache misses", ["cache"])
REDIS_ERRORS = Counter(
    "redis_errors_total", "Redis calls that failed or were skipped while it was down", ["component"]
)
WS_CONNECTIONS = Gauge("ws_connections", "Open WebSocket connections on this process")
SWEEPER_RUNS = Counter("sweeper_runs_total", "Sweeper loop iterations", ["outcome"])
