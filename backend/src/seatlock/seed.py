"""Seed demo data: `python -m seatlock.seed`. Idempotent; the deploy runs it every time.

Credentials come from ADMIN_EMAIL / ADMIN_PASSWORD / DEMO_USER_EMAIL /
DEMO_USER_PASSWORD in the environment, never from code.
"""

import asyncio
import logging
import sys

from pydantic import EmailStr, Field, SecretStr
from pydantic_settings import BaseSettings, SettingsConfigDict

from seatlock.config import get_settings
from seatlock.container import build_container
from seatlock.core.logging import configure_logging
from seatlock.services.seed import SeedAccounts

logger = logging.getLogger("seatlock.seed")


class SeedSettings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", extra="ignore")

    admin_email: EmailStr
    admin_password: SecretStr = Field(min_length=8)
    demo_user_email: EmailStr
    demo_user_password: SecretStr = Field(min_length=8)


async def _run() -> None:
    settings = get_settings()
    seed = SeedSettings()
    container = build_container(settings)
    try:
        report = await container.seed.run(
            SeedAccounts(
                admin_email=seed.admin_email,
                admin_password=seed.admin_password.get_secret_value(),
                demo_email=seed.demo_user_email,
                demo_password=seed.demo_user_password.get_secret_value(),
            )
        )
    finally:
        await container.close()
    logger.info("seed complete", extra=report.__dict__)


def main() -> int:
    configure_logging(get_settings().log_level)
    asyncio.run(_run())
    return 0


if __name__ == "__main__":
    sys.exit(main())
