"""Domain errors and their RFC 7807 (problem+json) rendering."""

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


class ProblemError(Exception):
    """Base for every error a client is meant to see.

    Services raise these without knowing about HTTP responses; the handlers
    below turn them into problem documents.
    """

    status: int = 500
    slug: str = "internal-error"
    title: str = "Internal server error"

    def __init__(
        self, detail: str, *, headers: Mapping[str, str] | None = None, **extensions: Any
    ) -> None:
        super().__init__(detail)
        self.detail = detail
        self.headers = headers
        self.extensions = extensions


class UnauthorizedError(ProblemError):
    status, slug, title = 401, "unauthorized", "Authentication required"

    def __init__(self, detail: str) -> None:
        super().__init__(detail, headers={"WWW-Authenticate": "Bearer"})


class ForbiddenError(ProblemError):
    status, slug, title = 403, "forbidden", "Not allowed"


class NotFoundError(ProblemError):
    status, slug, title = 404, "not-found", "Not found"


class ConflictError(ProblemError):
    status, slug, title = 409, "conflict", "Conflict"


class SeatsUnavailableError(ConflictError):
    slug, title = "seats-unavailable", "Seats unavailable"


class ActiveHoldExistsError(ConflictError):
    slug, title = "active-hold-exists", "You already hold seats for this show"


class HoldNotActiveError(ConflictError):
    slug, title = "hold-not-active", "Hold is no longer active"


class IdempotencyKeyReusedError(ProblemError):
    status, slug, title = 422, "idempotency-key-reused", "Idempotency key reused"


class BadSignatureError(ProblemError):
    status, slug, title = 400, "bad-signature", "Invalid webhook signature"


class BadRequestError(ProblemError):
    status, slug, title = 400, "bad-request", "Bad request"


class RateLimitedError(ProblemError):
    status, slug, title = 429, "rate-limited", "Too many requests"


class PaymentGatewayError(ProblemError):
    status, slug, title = 502, "payment-gateway-error", "Payment provider unavailable"


def problem_response(
    request: Request,
    *,
    status: int,
    slug: str,
    title: str,
    detail: str,
    headers: Mapping[str, str] | None = None,
    extensions: Mapping[str, Any] | None = None,
) -> JSONResponse:
    body = {
        "type": f"urn:seatlock:problem:{slug}",
        "title": title,
        "status": status,
        "detail": detail,
        "instance": request.url.path,
        "request_id": getattr(request.state, "request_id", None),
        **(extensions or {}),
    }
    return JSONResponse(
        jsonable_encoder(body),
        status_code=status,
        headers=dict(headers or {}),
        media_type="application/problem+json",
    )


async def _handle_problem(request: Request, exc: Exception) -> JSONResponse:
    assert isinstance(exc, ProblemError)  # noqa: S101 - narrows the type for mypy
    return problem_response(
        request,
        status=exc.status,
        slug=exc.slug,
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
        slug="validation-error",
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
        slug=phrase.lower().replace(" ", "-"),
        title=phrase,
        detail=str(exc.detail),
        headers=exc.headers,
    )


def install_error_handlers(app: FastAPI) -> None:
    app.add_exception_handler(ProblemError, _handle_problem)
    app.add_exception_handler(RequestValidationError, _handle_validation)
    app.add_exception_handler(HTTPException, _handle_http_exception)
