"""Accounts and refresh tokens."""

import uuid
from datetime import datetime

from sqlalchemy import BigInteger, CheckConstraint, ForeignKey, Identity, String, func
from sqlalchemy.orm import Mapped, mapped_column

from seatlock.models.base import Base, str_enum
from seatlock.models.enums import Role


class User(Base):
    __tablename__ = "users"
    __table_args__ = (
        # Uniqueness is on the stored value, so it only works if every writer
        # lowercases; the CHECK makes a forgetful writer fail loudly.
        CheckConstraint("email = lower(email)", name="email_lowercase"),
    )

    id: Mapped[int] = mapped_column(BigInteger, Identity(), primary_key=True)
    email: Mapped[str] = mapped_column(String(320), unique=True)
    password_hash: Mapped[str] = mapped_column(String(100))
    role: Mapped[Role] = mapped_column(str_enum(Role, "role"), default=Role.USER)
    created_at: Mapped[datetime] = mapped_column(server_default=func.now())


class RefreshToken(Base):
    __tablename__ = "refresh_tokens"

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    # Every token issued by rotating one login shares a family, so a replayed
    # (stolen) token can revoke the whole chain at once.
    family_id: Mapped[uuid.UUID] = mapped_column(index=True)
    # sha256 of the token, never the token: a database leak must not hand out
    # working sessions. The token is random and long, so no salt is needed.
    token_hash: Mapped[str] = mapped_column(String(64), unique=True)
    issued_at: Mapped[datetime]
    expires_at: Mapped[datetime]
    revoked_at: Mapped[datetime | None]
    replaced_by_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("refresh_tokens.id", ondelete="SET NULL")
    )
