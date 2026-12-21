"""External sweeper runner: `python -m seatlock.worker` (SWEEPER_MODE=external).

A separate process so the API can scale without each replica sweeping;
running several workers is still safe (the advisory lock lets one sweep at a
time). Exposes its own /metrics on WORKER_METRICS_PORT.
"""

import asyncio
import contextlib
import logging
import signal
import sys

from prometheus_client import start_http_server

from seatlock.config import get_settings
from seatlock.container import build_container
from seatlock.core.logging import configure_logging
from seatlock.services.sweeper import SweeperLoop

logger = logging.getLogger("seatlock.worker")


async def _run() -> None:
    settings = get_settings()
    container = build_container(settings)
    stop = asyncio.Event()
    loop = asyncio.get_running_loop()
    for sig in (signal.SIGINT, signal.SIGTERM):
        with contextlib.suppress(NotImplementedError):
            loop.add_signal_handler(sig, stop.set)
    sweeper_loop = SweeperLoop(container.sweeper, settings.sweep_interval_seconds)
    logger.info("worker started", extra={"interval": settings.sweep_interval_seconds})
    try:
        await sweeper_loop.run_forever(stop)
    finally:
        await container.close()
        logger.info("worker stopped")


def main() -> int:
    settings = get_settings()
    configure_logging(settings.log_level)
    start_http_server(settings.worker_metrics_port)
    asyncio.run(_run())
    return 0


if __name__ == "__main__":
    sys.exit(main())
