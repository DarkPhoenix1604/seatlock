"""Idempotency-Key handling for retryable mutations.

The key is claimed *first*, inside the same transaction as the change. A
concurrent request with the same key blocks on the claim's primary key until
this transaction ends: if it commits, the waiter replays the stored response;
if it rolls back (the request failed), the waiter does the work itself. Errors
are therefore never cached, and a stored response always matches committed
state.
"""

import hashlib
import json
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from datetime import datetime
from typing import Any

from fastapi.encoders import jsonable_encoder
from sqlalchemy import select, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from seatlock.core.errors import IdempotencyKeyReusedError
from seatlock.models import IdempotencyRecord

MAX_KEY_LENGTH = 255


@dataclass(frozen=True)
class IdempotencyContext:
    user_id: int
    key: str
    request_hash: str


@dataclass(frozen=True)
class StoredResponse:
    status: int
    body: Any
    replayed: bool


def request_hash(method: str, path: str, body: Any) -> str:
    canonical = json.dumps([method.upper(), path, jsonable_encoder(body)], sort_keys=True)
    return hashlib.sha256(canonical.encode()).hexdigest()


async def run_idempotent[T](
    session: AsyncSession,
    ctx: IdempotencyContext,
    *,
    now: datetime,
    status: int,
    work: Callable[[], Awaitable[T]],
    render: Callable[[T], Any],
) -> tuple[StoredResponse, T | None]:
    """Run `work` once per (user, key) and return its rendered response.

    Returns the stored response and, when the work ran in this call, its raw
    result (None on a replay) so the caller can schedule after-commit effects.
    """
    claimed = await session.execute(
        insert(IdempotencyRecord)
        .values(
            user_id=ctx.user_id,
            key=ctx.key,
            request_hash=ctx.request_hash,
            response_status=0,
            response_body={},
            created_at=now,
        )
        .on_conflict_do_nothing(index_elements=["user_id", "key"])
        .returning(IdempotencyRecord.user_id)
    )
    if claimed.scalar_one_or_none() is None:
        existing = (
            await session.execute(
                select(IdempotencyRecord).where(
                    IdempotencyRecord.user_id == ctx.user_id, IdempotencyRecord.key == ctx.key
                )
            )
        ).scalar_one()
        if existing.request_hash != ctx.request_hash:
            raise IdempotencyKeyReusedError(
                "This Idempotency-Key was already used with a different request."
            )
        return (
            StoredResponse(existing.response_status, existing.response_body, replayed=True),
            None,
        )

    result = await work()
    body = jsonable_encoder(render(result))
    await session.execute(
        update(IdempotencyRecord)
        .where(IdempotencyRecord.user_id == ctx.user_id, IdempotencyRecord.key == ctx.key)
        .values(response_status=status, response_body=body)
    )
    return StoredResponse(status, body, replayed=False), result
