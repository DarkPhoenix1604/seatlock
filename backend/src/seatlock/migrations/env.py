"""Alembic environment: async engine, URL taken from the application settings."""

import asyncio
from logging.config import fileConfig
from typing import Any

from alembic import context
from sqlalchemy import Connection, pool
from sqlalchemy.ext.asyncio import create_async_engine

from seatlock.config import get_settings, normalize_database_url
from seatlock.models import Base

config = context.config
if config.config_file_name is not None:
    fileConfig(config.config_file_name, disable_existing_loggers=False)


def database_target() -> tuple[str, dict[str, Any]]:
    # Tests and the deploy workflow hand a URL over directly; otherwise the
    # app's own settings are the single place it is configured.
    url = config.attributes.get("database_url")
    if url is not None:
        return normalize_database_url(url), {}
    settings = get_settings()
    return settings.sqlalchemy_url, settings.db_connect_args


def run_migrations_offline() -> None:
    url, _ = database_target()
    context.configure(url=url, target_metadata=Base.metadata, literal_binds=True)
    with context.begin_transaction():
        context.run_migrations()


def run_migrations(connection: Connection) -> None:
    context.configure(connection=connection, target_metadata=Base.metadata)
    with context.begin_transaction():
        context.run_migrations()


async def run_migrations_online() -> None:
    url, connect_args = database_target()
    engine = create_async_engine(url, poolclass=pool.NullPool, connect_args=connect_args)
    async with engine.connect() as connection:
        await connection.run_sync(run_migrations)
    await engine.dispose()


if context.is_offline_mode():
    run_migrations_offline()
else:
    asyncio.run(run_migrations_online())
