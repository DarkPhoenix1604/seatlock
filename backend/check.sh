#!/bin/sh
# Everything CI runs for the backend, in the same order. Run from anywhere.
set -e
cd "$(dirname "$0")"
../scripts/check_secrets.sh
uv run ruff check . ../scripts
uv run ruff format --check . ../scripts
uv run mypy
uv run pytest -q --cov --cov-report= "$@"
uv run coverage report --include='*/services/*' --fail-under=90
