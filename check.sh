#!/bin/sh
# Everything CI runs for the backend, in the same order.
set -e
cd "$(dirname "$0")"
uv run ruff check .
uv run ruff format --check .
uv run mypy
uv run pytest -q --cov --cov-report= "$@"
uv run coverage report --include='*/services/*' --fail-under=90
