"""Registration, login and token rotation. The API never sets cookies."""

from fastapi import APIRouter, Request, Response, status

from seatlock.api.deps import ContainerDep, CurrentUser, client_ip
from seatlock.api.schemas.auth import LoginIn, RefreshIn, RegisterIn, TokenOut, UserOut

router = APIRouter(prefix="/auth", tags=["auth"])


@router.post("/register", status_code=status.HTTP_201_CREATED)
async def register(body: RegisterIn, request: Request, container: ContainerDep) -> UserOut:
    await _limit(request, container)
    user = await container.auth.register(body.email, body.password)
    return UserOut.model_validate(user)


@router.post("/login")
async def login(body: LoginIn, request: Request, container: ContainerDep) -> TokenOut:
    await _limit(request, container)
    pair = await container.auth.login(body.email, body.password)
    return TokenOut(**pair.__dict__)


@router.post("/refresh")
async def refresh(body: RefreshIn, container: ContainerDep) -> TokenOut:
    pair = await container.auth.refresh(body.refresh_token)
    return TokenOut(**pair.__dict__)


@router.post("/logout", status_code=status.HTTP_204_NO_CONTENT)
async def logout(body: RefreshIn, container: ContainerDep) -> Response:
    await container.auth.logout(body.refresh_token)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.get("/me")
async def me(principal: CurrentUser, container: ContainerDep) -> UserOut:
    return UserOut.model_validate(await container.auth.get_user(principal.user_id))


async def _limit(request: Request, container: ContainerDep) -> None:
    # Per client IP, shared by login and register: slows password guessing
    # and account spraying without needing to know who is asking.
    await container.limiter.check(
        "auth", client_ip(request), container.settings.auth_rate_limit_per_minute
    )
