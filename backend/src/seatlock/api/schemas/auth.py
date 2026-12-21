"""Auth request and response bodies."""

from datetime import datetime

from pydantic import BaseModel, ConfigDict, EmailStr, Field, field_validator

from seatlock.api.schemas.common import Schema
from seatlock.core.security import MAX_PASSWORD_BYTES, MIN_PASSWORD_BYTES
from seatlock.models import Role


class RegisterIn(BaseModel):
    # extra="ignore", deliberately: a client sending {"role": "admin"} gets a
    # normal account, because there is no role field to bind it to. Nothing in
    # the request can influence the role.
    model_config = ConfigDict(extra="ignore")

    email: EmailStr
    password: str

    @field_validator("password")
    @classmethod
    def password_length(cls, value: str) -> str:
        size = len(value.encode())
        if not MIN_PASSWORD_BYTES <= size <= MAX_PASSWORD_BYTES:
            # Upper bound because bcrypt ignores everything past 72 bytes.
            raise ValueError(
                f"password must be {MIN_PASSWORD_BYTES}-{MAX_PASSWORD_BYTES} bytes long"
            )
        return value


class LoginIn(BaseModel):
    email: EmailStr
    password: str = Field(max_length=200)


class RefreshIn(BaseModel):
    refresh_token: str = Field(min_length=1, max_length=200)


class TokenOut(BaseModel):
    access_token: str
    refresh_token: str
    token_type: str = "bearer"  # noqa: S105 - the OAuth token type, not a secret
    expires_in: int


class UserOut(Schema):
    id: int
    email: str
    role: Role
    created_at: datetime
