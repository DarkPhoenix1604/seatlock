"""Registration, login and token rotation. The API never sets cookies."""

from fastapi import APIRouter, Response, status

from seatlock.api.deps import ContainerDep, CurrentUser
from seatlock.api.schemas.auth import LoginIn, RefreshIn, RegisterIn, TokenOut, UserOut

router = APIRouter(prefix="/auth", tags=["auth"])


@router.post("/register", status_code=status.HTTP_201_CREATED)
async def register(body: RegisterIn, container: ContainerDep) -> UserOut:
    user = await container.auth.register(body.email, body.password)
    return UserOut.model_validate(user)


@router.post("/login")
async def login(body: LoginIn, container: ContainerDep) -> TokenOut:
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
