"""Opaque keyset cursors over (timestamp, id).

The timestamp is the list's sort key: created_at for orders and the admin show
list, starts_at for the public show list. Keyset rather than OFFSET, so a page
is as cheap at row 10,000 as at row 0 and rows inserted meanwhile never shift
items between pages.
"""

import base64
import binascii
import json
from dataclasses import dataclass
from datetime import datetime

from seatlock.core.errors import UnprocessableError

DEFAULT_LIMIT = 20
MAX_LIMIT = 100


@dataclass(frozen=True)
class Cursor:
    at: datetime
    id: int


@dataclass(frozen=True)
class Page[T]:
    items: list[T]
    next_cursor: str | None


def encode_cursor(at: datetime, row_id: int) -> str:
    raw = json.dumps([at.isoformat(), row_id]).encode()
    return base64.urlsafe_b64encode(raw).decode().rstrip("=")


def decode_cursor(cursor: str | None) -> Cursor | None:
    # Opaque to clients: the encoding may change, so a malformed one is a 422,
    # never a 500.
    if cursor is None:
        return None
    try:
        padded = cursor + "=" * (-len(cursor) % 4)
        at, row_id = json.loads(base64.urlsafe_b64decode(padded))
        parsed = datetime.fromisoformat(at)
        if parsed.tzinfo is None or not isinstance(row_id, int):
            raise ValueError("bad cursor")
        return Cursor(at=parsed, id=row_id)
    except (ValueError, TypeError, binascii.Error, json.JSONDecodeError) as exc:
        raise UnprocessableError("Invalid pagination cursor.") from exc
