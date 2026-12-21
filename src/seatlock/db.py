"""Database engine and session factory."""

from sqlalchemy.ext.asyncio import (
    AsyncEngine,
    AsyncSession,
    async_sessionmaker,
    create_async_engine,
)

from seatlock.config import Settings

SessionFactory = async_sessionmaker[AsyncSession]


def create_engine(settings: Settings) -> AsyncEngine:
    return create_async_engine(
        settings.sqlalchemy_url,
        pool_size=settings.db_pool_size,
        max_overflow=settings.db_max_overflow,
        # Replaces connections that died while the database restarted or a
        # scale-to-zero host (Neon) suspended it.
        pool_pre_ping=True,
        # Free-tier hosts drop idle connections after a few minutes.
        pool_recycle=300,
        connect_args=settings.db_connect_args,
    )


def create_session_factory(engine: AsyncEngine) -> SessionFactory:
    # expire_on_commit=False: services return loaded objects after commit, and a
    # refresh would need a transaction that no longer exists.
    return async_sessionmaker(engine, expire_on_commit=False)
