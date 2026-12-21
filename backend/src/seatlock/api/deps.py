"""FastAPI dependencies shared by the routers."""

from collections.abc import Awaitable, Callable
from typing import Annotated, cast

from fastapi import Depends, Header, Request
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer

from seatlock.container import Container
from seatlock.core.errors import UnauthorizedError, UnprocessableError
from seatlock.core.logging import user_id_var
from seatlock.models import Role
from seatlock.services.auth import Principal
from seatlock.services.idempotency import MAX_KEY_LENGTH


def get_container(request: Request) -> Container:
    return cast(Container, request.app.state.container)


ContainerDep = Annotated[Container, Depends(get_container)]

_bearer = HTTPBearer(auto_error=False)


async def get_current_user(
    request: Request,
    container: ContainerDep,
    credentials: Annotated[HTTPAuthorizationCredentials | None, Depends(_bearer)],
) -> Principal:
    """Every authenticated route depends on this; no token means 401."""
    if credentials is None:
        raise UnauthorizedError("Missing bearer token.")
    principal = container.auth.authenticate(credentials.credentials)
    # Async on purpose: the context variable set here is visible to the access
    # log, which a sync dependency (run in a worker thread) could not do.
    request.state.user_id = principal.user_id
    user_id_var.set(str(principal.user_id))
    return principal


CurrentUser = Annotated[Principal, Depends(get_current_user)]


def require_role(role: Role) -> Callable[..., Awaitable[Principal]]:
    async def check(principal: CurrentUser, container: ContainerDep) -> Principal:
        await container.auth.require_role(principal, role)
        return principal

    return check


AdminUser = Annotated[Principal, Depends(require_role(Role.ADMIN))]


def _idempotency_key(
    idempotency_key: Annotated[str | None, Header(alias="Idempotency-Key")] = None,
) -> str | None:
    if idempotency_key is None:
        return None
    if not 1 <= len(idempotency_key) <= MAX_KEY_LENGTH or not idempotency_key.isprintable():
        raise UnprocessableError(f"Idempotency-Key must be 1-{MAX_KEY_LENGTH} printable chars.")
    return idempotency_key


IdempotencyKey = Annotated[str | None, Depends(_idempotency_key)]


def client_ip(request: Request) -> str:
    # uvicorn runs with --proxy-headers, so this is the real client address
    # behind the host's load balancer.
    return request.client.host if request.client else "unknown"
