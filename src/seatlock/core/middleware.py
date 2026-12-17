"""Request-scoped context: request ID, access log, HTTP metrics, last-resort 500."""

import logging
import re
import time
import uuid

from starlette.datastructures import Headers, MutableHeaders
from starlette.requests import Request
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from seatlock.core.errors import problem_response
from seatlock.core.logging import request_id_var, user_id_var
from seatlock.core.metrics import HTTP_REQUEST_DURATION, HTTP_REQUESTS

logger = logging.getLogger("seatlock.access")

# A caller's request ID is copied into logs and a response header, so only a
# harmless character set is accepted; anything else is replaced.
_SAFE_REQUEST_ID = re.compile(r"[A-Za-z0-9._-]{1,64}")


class RequestContextMiddleware:
    """Plain ASGI rather than BaseHTTPMiddleware, which buffers and would break SSE."""

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        incoming = Headers(scope=scope).get("x-request-id", "")
        request_id = incoming if _SAFE_REQUEST_ID.fullmatch(incoming) else uuid.uuid4().hex
        state = scope.setdefault("state", {})
        state["request_id"] = request_id
        request_token = request_id_var.set(request_id)
        user_token = user_id_var.set(None)

        status = 500
        response_started = False
        content_type = ""

        async def send_with_request_id(message: Message) -> None:
            nonlocal status, response_started, content_type
            if message["type"] == "http.response.start":
                response_started = True
                status = message["status"]
                headers = MutableHeaders(scope=message)
                headers["X-Request-ID"] = request_id
                content_type = headers.get("content-type", "")
            await send(message)

        started = time.perf_counter()
        try:
            await self.app(scope, receive, send_with_request_id)
        except Exception:
            logger.exception("unhandled error")
            if response_started:
                raise
            # Handled here, not by a FastAPI handler, so the 500 also carries
            # the request ID and never leaks exception text.
            response = problem_response(
                Request(scope),
                status=500,
                slug="internal-error",
                title="Internal server error",
                detail="Something went wrong. Quote the request_id when reporting this.",
            )
            await response(scope, receive, send_with_request_id)
        finally:
            elapsed = time.perf_counter() - started
            # Label by route template: raw paths contain IDs and would create
            # one time series per order.
            route = getattr(scope.get("route"), "path", "unmatched")
            method = scope["method"]
            HTTP_REQUESTS.labels(method, route, str(status)).inc()
            # An event stream lives for minutes; its duration is not a latency.
            if not content_type.startswith("text/event-stream"):
                HTTP_REQUEST_DURATION.labels(method, route).observe(elapsed)
            logger.info(
                "request",
                extra={
                    "user_id": state.get("user_id"),
                    "method": method,
                    "path": scope["path"],
                    "route": route,
                    "status": status,
                    "latency_ms": round(elapsed * 1000, 2),
                },
            )
            request_id_var.reset(request_token)
            user_id_var.reset(user_token)
