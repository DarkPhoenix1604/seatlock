FROM python:3.12-slim AS build
COPY --from=ghcr.io/astral-sh/uv:0.13.5 /uv /usr/local/bin/uv
ENV UV_COMPILE_BYTECODE=1 UV_LINK_MODE=copy UV_PYTHON_DOWNLOADS=never
WORKDIR /app
# Dependencies get their own layer so a code change does not reinstall them.
COPY pyproject.toml uv.lock README.md ./
RUN uv sync --frozen --no-dev --no-install-project
COPY src ./src
RUN uv sync --frozen --no-dev --no-editable

FROM python:3.12-slim
RUN useradd --create-home --uid 10001 seatlock
WORKDIR /app
COPY --from=build /app/.venv /app/.venv
COPY alembic.ini ./
ENV PATH="/app/.venv/bin:$PATH" PYTHONUNBUFFERED=1 PORT=8000
USER seatlock
EXPOSE 8000
# Shell form so $PORT (set by Render) is expanded. --proxy-headers with any
# forwarded IP: the host's load balancer is the only thing that can reach the
# container, and the per-IP rate limits need the real client address.
# One process per container: prometheus_client counters are per process, so
# scale with replicas rather than uvicorn workers.
CMD exec uvicorn seatlock.main:create_app --factory --host 0.0.0.0 --port "$PORT" \
    --proxy-headers --forwarded-allow-ips="*" --no-access-log
