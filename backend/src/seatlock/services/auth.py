"""Registration, login, and refresh-token rotation with reuse detection."""

import logging
import uuid
from dataclasses import dataclass

from sqlalchemy.exc import IntegrityError

from seatlock.config import Settings
from seatlock.core.clock import Clock
from seatlock.core.errors import (
    EmailTakenError,
    ForbiddenError,
    NotFoundError,
    UnauthorizedError,
)
from seatlock.core.security import (
    TokenIssuer,
    hash_password,
    hash_refresh_token,
    new_refresh_token,
    verify_password,
)
from seatlock.db import SessionFactory
from seatlock.models import RefreshToken, Role, User
from seatlock.repositories import users as repo

logger = logging.getLogger(__name__)


@dataclass(frozen=True)
class TokenPair:
    access_token: str
    refresh_token: str
    expires_in: int


@dataclass(frozen=True)
class _IssuedRefresh:
    row: RefreshToken
    token: str  # the only copy of the raw token; the row stores its hash


@dataclass(frozen=True)
class Principal:
    """Who is calling, as stated by a verified access token."""

    user_id: int
    role: Role


class AuthService:
    def __init__(
        self, sessions: SessionFactory, settings: Settings, clock: Clock, tokens: TokenIssuer
    ) -> None:
        self._sessions = sessions
        self._settings = settings
        self._clock = clock
        self._tokens = tokens
        # Login compares against this when the email is unknown, so a missing
        # account takes as long as a wrong password and emails cannot be probed
        # by timing.
        self._dummy_hash: str | None = None

    async def register(self, email: str, password: str) -> User:
        password_hash = await hash_password(password, self._settings.bcrypt_rounds)
        # Always a plain user: the role is not an input. Admins are made only
        # out-of-band (seed script or `python -m seatlock.cli make-admin`).
        user = User(
            email=email.lower(),
            password_hash=password_hash,
            role=Role.USER,
            created_at=self._clock.now(),
        )
        try:
            async with self._sessions.begin() as session:
                session.add(user)
        except IntegrityError as exc:
            raise EmailTakenError("An account with this email already exists.") from exc
        return user

    async def login(self, email: str, password: str) -> TokenPair:
        async with self._sessions() as session:
            user = await repo.get_user_by_email(session, email.lower())
        if user is None:
            await verify_password(password, await self._get_dummy_hash())
            raise UnauthorizedError("Incorrect email or password.")
        if not await verify_password(password, user.password_hash):
            raise UnauthorizedError("Incorrect email or password.")
        async with self._sessions.begin() as session:
            refresh = self._new_refresh_row(session_user_id=user.id, family_id=uuid.uuid4())
            session.add(refresh.row)
        return self._pair(user, refresh.token)

    async def refresh(self, presented: str) -> TokenPair:
        pair = await self._rotate(presented)
        if pair is None:
            raise UnauthorizedError("Refresh token was already used; please log in again.")
        return pair

    async def _rotate(self, presented: str) -> TokenPair | None:
        """Swap the presented token for a new one; None means it was replayed."""
        now = self._clock.now()
        async with self._sessions.begin() as session:
            current = await repo.lock_refresh_token(session, hash_refresh_token(presented))
            if current is None:
                raise UnauthorizedError("Unknown refresh token.")
            if current.revoked_at is not None:
                # A revoked token came back: it was stolen and either the thief
                # or the owner is replaying it. We cannot tell which, so the
                # whole family dies and both must log in again. Returning
                # (not raising) lets this transaction commit the revocation.
                await repo.revoke_family(session, current.family_id, now)
                logger.warning(
                    "refresh token reuse detected; family revoked",
                    extra={"family_id": str(current.family_id), "user_id": current.user_id},
                )
                return None
            if current.expires_at <= now:
                raise UnauthorizedError("Refresh token expired.")
            user = await repo.get_user(session, current.user_id)
            if user is None:
                raise UnauthorizedError("Account no longer exists.")
            successor = self._new_refresh_row(current.user_id, current.family_id)
            session.add(successor.row)
            await session.flush()
            current.revoked_at = now
            current.replaced_by_id = successor.row.id
        return self._pair(user, successor.token)

    async def logout(self, presented: str) -> None:
        """Revoke the presented token's whole family. Unknown tokens are a no-op."""
        async with self._sessions.begin() as session:
            current = await repo.lock_refresh_token(session, hash_refresh_token(presented))
            if current is not None:
                await repo.revoke_family(session, current.family_id, self._clock.now())

    def authenticate(self, access_token: str) -> Principal:
        claims = self._tokens.decode_access(access_token)
        return Principal(user_id=claims.user_id, role=claims.role)

    async def get_user(self, user_id: int) -> User:
        async with self._sessions() as session:
            user = await repo.get_user(session, user_id)
        if user is None:
            raise UnauthorizedError("Account no longer exists.")
        return user

    async def set_role(self, email: str, role: Role) -> User:
        """Change a user's role. Operator-only: called by the CLI, never by a route."""
        async with self._sessions.begin() as session:
            user = await repo.get_user_by_email(session, email.lower())
            if user is None:
                raise NotFoundError(f"No user with email {email!r}.")
            user.role = role
        return user

    async def require_role(self, principal: Principal, role: Role) -> User:
        # The token's role claim is not trusted here: the role is read from the
        # database, so a demoted admin's unexpired token stops working at once.
        user = await self.get_user(principal.user_id)
        if user.role != role:
            raise ForbiddenError(f"This action requires the {role.value} role.")
        return user

    def _new_refresh_row(self, session_user_id: int, family_id: uuid.UUID) -> "_IssuedRefresh":
        token = new_refresh_token()
        now = self._clock.now()
        row = RefreshToken(
            id=uuid.uuid4(),
            user_id=session_user_id,
            family_id=family_id,
            token_hash=hash_refresh_token(token),
            issued_at=now,
            expires_at=self._tokens.refresh_expiry(now),
        )
        return _IssuedRefresh(row=row, token=token)

    def _pair(self, user: User, refresh_token: str) -> TokenPair:
        return TokenPair(
            access_token=self._tokens.issue_access(user.id, user.role),
            refresh_token=refresh_token,
            expires_in=self._tokens.access_ttl_seconds,
        )

    async def _get_dummy_hash(self) -> str:
        if self._dummy_hash is None:
            self._dummy_hash = await hash_password("dummy-password", self._settings.bcrypt_rounds)
        return self._dummy_hash
