"""Stored responses for Idempotency-Key replays on endpoints without their own table.

Orders keep their key on the order row (their flow resumes mid-way); every
other retryable mutation stores its response here, in the same transaction as
the change it describes, so a stored response always matches committed state.
"""

from datetime import datetime
from typing import Any

from sqlalchemy import ForeignKey, Integer, String
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from seatlock.models.base import Base


class IdempotencyRecord(Base):
    __tablename__ = "idempotency_keys"

    # Scoped per user: one user's key never replays another user's response.
    user_id: Mapped[int] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), primary_key=True
    )
    key: Mapped[str] = mapped_column(String(255), primary_key=True)
    request_hash: Mapped[str] = mapped_column(String(64))
    response_status: Mapped[int] = mapped_column(Integer)
    response_body: Mapped[Any] = mapped_column(JSONB)
    created_at: Mapped[datetime]
