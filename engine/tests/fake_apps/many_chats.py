"""The made-up list of old chats a stand-in app answers with: ``FIRE_MANY_CHATS`` is how many there are, ``endless`` for a list
that always has another page, or ``silent`` for one that never answers. Chat 0 is the newest; each one after it is a minute
older. ``ident(n)`` and ``title(n)`` are what the checks look for.

``FIRE_HELPER_CHATS=<n>``: the newest ``n`` of them are the app's own helpers, marked as the app marks them, and the one after
them is a run Orca started to name a chat (``begins``). Two more start once the file ``FIRE_CHATS_START`` names is there: the
user's chat ``STARTED`` and the helper ``HELPING``."""
from __future__ import annotations

import os
from datetime import datetime, timezone

#: When chat 0 was last used: long ago, so a chat made in the test is newer than any of them.
NEWEST = 1_780_000_000

#: The two that start while Fire looks on.
STARTED, HELPING = 888_888_888, 999_999_999
NAMING = "Name this chat from the user's first request.\n\nReply with a title."


def helpers() -> int:
    return int(os.environ.get("FIRE_HELPER_CHATS") or 0)


def helper(n: int) -> bool:
    return n < helpers() or n == HELPING


def begins(n: int) -> str:
    """What the user is said to have written first."""
    return NAMING if helpers() and n == helpers() else title(n)


def started() -> list[int]:
    return [HELPING, STARTED] if os.path.exists(os.environ.get("FIRE_CHATS_START") or os.devnull + "/none") else []


def ident(n: int, shape: str = "many-{:09d}") -> str:
    return shape.format(n)


def title(n: int) -> str:
    return f"Oldchat{n:09d} about the garden"


def used(n: int) -> int:
    if n in (STARTED, HELPING):
        return NEWEST + n // STARTED * 60
    return NEWEST - 60 * n


def stamp(n: int) -> str:
    return datetime.fromtimestamp(used(n), timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.000Z")


def asked_for() -> str:
    return os.environ.get("FIRE_MANY_CHATS", "")


def silent() -> bool:
    return asked_for() == "silent"


def page(limit: int | None, cursor: str | None, most: int = 100, words: str = "") -> tuple[list[int], str | None]:
    """The numbers of one page, newest first, and the cursor of the next."""
    count = None if asked_for() == "endless" else int(asked_for() or 0)
    start, size = int(cursor or 0), min(limit or most, most)
    if words:  # a title is asked for by its number; an app finds it without going through the others
        digits = "".join(ch for ch in words if ch.isdigit())
        return [n for n in ([int(digits)] if digits else []) if count is None or n < count], None
    begun = [] if start else started()
    end = start + size if count is None else min(start + size, count)
    return [*begun, *range(start, end)], str(end) if count is None or end < count else None
