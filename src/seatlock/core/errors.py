"""Domain errors and their RFC 7807 application/problem+json rendering.

Every error body has the same members: type (/problems/<code>), title, status,
detail, code and request_id, plus error-specific extensions such as
conflicting_seat_ids. Clients branch on `code`; `detail` is for humans.
"""

import logging
from collections.abc import Mapping
from http import HTTPStatus
from typing import Any

from fastapi import FastAPI, Request
from fastapi.encoders import jsonable_encoder
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from starlette.exceptions import HTTPException

logger = logging.getLogger(__name__)

PROBLEM_MEDIA_TYPE = "application/problem+json"


class ProblemError(Exception):
    """Base for every error a client is meant to see.

    Services raise these without knowing about HTTP; the handlers below turn
    them into problem documents.
    """

    status: int = 500
    code: str = "internal_error"
    title: str = "Internal server error"

    def __init__(
        self, detail: str, *, headers: Mapping[str, str] | None = None, **extensions: Any
    ) -> None:
        super().__init__(detail)
        self.detail = detail
        self.headers = headers
        self.extensions = extensions


class BadRequestError(ProblemError):
    status, code, title = 400, "bad_request", "Bad request"


class InvalidSignatureError(ProblemError):
    status, code, title = 400, "invalid_signature", "Invalid webhook signature"


class UnauthorizedError(ProblemError):
    status, code, title = 401, "unauthorized", "Authentication required"

    def __init__(self, detail: str = "Missing or invalid credentials.") -> None:
        super().__init__(detail, headers={"WWW-Authenticate": "Bearer"})


class ForbiddenError(ProblemError):
    status, code, title = 403, "forbidden", "Not allowed"


class NotFoundError(ProblemError):
    status, code, title = 404, "not_found", "Not found"


class ConflictError(ProblemError):
    status, code, title = 409, "conflict", "Conflict"


class EmailTakenError(ConflictError):
    code, title = "email_taken", "Email already registered"


class SeatConflictError(ConflictError):
    code, title = "seat_conflict", "Seats unavailable"

    def __init__(self, seat_ids: list[int]) -> None:
        super().__init__(
            "Some of the requested seats are no longer available.",
            conflicting_seat_ids=sorted(seat_ids),
        )


class HoldLimitError(ConflictError):
    code, title = "hold_limit", "You already hold seats for this show"


class HoldExpiredError(ConflictError):
    code, title = "hold_expired", "Hold is no longer active"


class OrderExistsError(ConflictError):
    code, title = "order_exists", "An order already exists for this hold"


class ShowNotBookableError(ConflictError):
    code, title = "show_not_bookable", "Show is not open for booking"


class CancelNotAllowedError(ConflictError):
    code, title = "cancel_not_allowed", "Order can no longer be cancelled"


class UnprocessableError(ProblemError):
    status, code, title = 422, "validation_error", "Request validation failed"


class IdempotencyKeyReusedError(ProblemError):
    status, code, title = 422, "idempotency_key_reused", "Idempotency key reused"


class RateLimitedError(ProblemError):
    status, code, title = 429, "rate_limited", "Too many requests"

    def __init__(self, retry_after: int) -> None:
        super().__init__(
            f"Rate limit exceeded. Retry in {retry_after} s.",
            headers={"Retry-After": str(retry_after)},
            retry_after=retry_after,
        )


class StripeUnavailableError(ProblemError):
    status, code, title = 502, "stripe_unavailable", "Payment provider unavailable"


def problem_response(
    request: Request,
    *,
    status: int,
    code: str,
    title: str,
    detail: str,
    headers: Mapping[str, str] | None = None,
    extensions: Mapping[str, Any] | None = None,
) -> JSONResponse:
    body = {
        "type": f"/problems/{code}",
        "title": title,
        "status": status,
        "detail": detail,
        "code": code,
        "request_id": getattr(request.state, "request_id", None),
        **(extensions or {}),
    }
    return JSONResponse(
        jsonable_encoder(body),
        status_code=status,
        headers=dict(headers or {}),
        media_type=PROBLEM_MEDIA_TYPE,
    )


async def _handle_problem(request: Request, exc: Exception) -> JSONResponse:
    assert isinstance(exc, ProblemError)  # noqa: S101 - narrows the type for mypy
    return problem_response(
        request,
        status=exc.status,
        code=exc.code,
        title=exc.title,
        detail=exc.detail,
        headers=exc.headers,
        extensions=exc.extensions,
    )


async def _handle_validation(request: Request, exc: Exception) -> JSONResponse:
    assert isinstance(exc, RequestValidationError)  # noqa: S101
    # "input" is dropped: it would echo passwords back to the client and into
    # any log that stores response bodies.
    errors = [{"loc": e["loc"], "msg": e["msg"], "type": e["type"]} for e in exc.errors()]
    return problem_response(
        request,
        status=422,
        code="validation_error",
        title="Request validation failed",
        detail="One or more fields are invalid.",
        extensions={"errors": errors},
    )


async def _handle_http_exception(request: Request, exc: Exception) -> JSONResponse:
    assert isinstance(exc, HTTPException)  # noqa: S101
    phrase = HTTPStatus(exc.status_code).phrase
    return problem_response(
        request,
        status=exc.status_code,
        code=phrase.lower().replace(" ", "_").replace("-", "_"),
        title=phrase,
        detail=str(exc.detail),
        headers=exc.headers,
    )


def install_error_handlers(app: FastAPI) -> None:
    app.add_exception_handler(ProblemError, _handle_problem)
    app.add_exception_handler(RequestValidationError, _handle_validation)
    app.add_exception_handler(HTTPException, _handle_http_exception)
