"""Declarative base shared by all models."""

from datetime import datetime
from enum import StrEnum
from typing import Any

from sqlalchemy import DateTime, Enum, MetaData
from sqlalchemy.orm import DeclarativeBase


class Base(DeclarativeBase):
    # Deterministic constraint names: services match on them to tell one
    # uniqueness violation from another, and migrations can refer to them.
    metadata = MetaData(
        naming_convention={
            "ix": "ix_%(table_name)s_%(column_0_N_name)s",
            "uq": "uq_%(table_name)s_%(column_0_N_name)s",
            "ck": "ck_%(table_name)s_%(constraint_name)s",
            "fk": "fk_%(table_name)s_%(column_0_name)s_%(referred_table_name)s",
            "pk": "pk_%(table_name)s",
        }
    )
    type_annotation_map = {datetime: DateTime(timezone=True)}  # noqa: RUF012


def str_enum(enum: type[StrEnum], name: str) -> Enum:
    """VARCHAR + CHECK rather than a native Postgres enum.

    Adding a value to a native enum cannot run inside a transaction on older
    servers and is awkward to roll back; a CHECK constraint is replaced in an
    ordinary expand/contract migration.
    """

    def values(e: type[StrEnum]) -> list[Any]:
        return [member.value for member in e]

    return Enum(
        enum,
        name=name,
        native_enum=False,
        create_constraint=True,
        length=20,
        values_callable=values,
        validate_strings=True,
    )
