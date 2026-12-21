"""Password hashing, access tokens and refresh-token material."""

import asyncio
import hashlib
import hmac
import secrets
import uuid
from dataclasses import dataclass
from datetime import datetime, timedelta

import bcrypt
import jwt

from seatlock.config import Settings
from seatlock.core.clock import Clock
from seatlock.core.errors import UnauthorizedError
from seatlock.models.enums import Role

# bcrypt only looks at the first 72 bytes of a password and silently ignores
# the rest, so two passwords sharing a 72-byte prefix would be the same
# password. Registration rejects longer ones instead of truncating quietly.
MAX_PASSWORD_BYTES = 72
MIN_PASSWORD_BYTES = 8

_ALGORITHM = "HS256"


async def hash_password(password: str, rounds: int) -> str:
    # bcrypt is deliberately slow CPU work; off the event loop it cannot stall
    # every other request on this process.
    salt = bcrypt.gensalt(rounds)
    hashed = await asyncio.to_thread(bcrypt.hashpw, password.encode(), salt)
    return hashed.decode()


async def verify_password(password: str, password_hash: str) -> bool:
    return await asyncio.to_thread(bcrypt.checkpw, password.encode(), password_hash.encode())


@dataclass(frozen=True)
class AccessClaims:
    user_id: int
    role: Role
    jti: str


class TokenIssuer:
    def __init__(self, settings: Settings, clock: Clock) -> None:
        self._secret = settings.jwt_secret.get_secret_value()
        self._issuer = settings.jwt_issuer
        self._audience = settings.jwt_audience
        self._access_ttl = timedelta(seconds=settings.access_token_ttl_seconds)
        self._refresh_ttl = timedelta(seconds=settings.refresh_token_ttl_seconds)
        self._clock = clock

    @property
    def access_ttl_seconds(self) -> int:
        return int(self._access_ttl.total_seconds())

    def refresh_expiry(self, issued_at: datetime) -> datetime:
        return issued_at + self._refresh_ttl

    def issue_access(self, user_id: int, role: Role) -> str:
        now = self._clock.now()
        claims = {
            "sub": str(user_id),
            "role": role.value,
            "jti": uuid.uuid4().hex,
            "iss": self._issuer,
            "aud": self._audience,
            "iat": int(now.timestamp()),
            "exp": int((now + self._access_ttl).timestamp()),
        }
        return jwt.encode(claims, self._secret, algorithm=_ALGORITHM)

    def decode_access(self, token: str) -> AccessClaims:
        try:
            # Signature, issuer and audience are checked by PyJWT; expiry is
            # checked below against the injected clock, like every other
            # time-based decision, so tests can move time instead of sleeping.
            claims = jwt.decode(
                token,
                self._secret,
                algorithms=[_ALGORITHM],
                audience=self._audience,
                issuer=self._issuer,
                options={
                    "require": ["sub", "role", "jti", "iss", "aud", "exp"],
                    "verify_exp": False,
                    "verify_iat": False,
                    "verify_nbf": False,
                },
            )
            if int(claims["exp"]) <= self._clock.now().timestamp():
                raise UnauthorizedError("Access token expired.")
            return AccessClaims(
                user_id=int(claims["sub"]), role=Role(claims["role"]), jti=str(claims["jti"])
            )
        except (jwt.PyJWTError, ValueError, KeyError) as exc:
            raise UnauthorizedError("Invalid access token.") from exc


def new_refresh_token() -> str:
    return secrets.token_urlsafe(32)


def hash_refresh_token(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def sign(secret: str, message: str) -> str:
    return hmac.new(secret.encode(), message.encode(), hashlib.sha256).hexdigest()
