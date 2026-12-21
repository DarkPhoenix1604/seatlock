"""Shared schema pieces."""

from pydantic import BaseModel, ConfigDict


class Schema(BaseModel):
    """Base for response models: built from ORM objects or dataclasses."""

    model_config = ConfigDict(from_attributes=True)


class StrictInput(BaseModel):
    """Base for request bodies: unknown fields are rejected, not ignored."""

    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
