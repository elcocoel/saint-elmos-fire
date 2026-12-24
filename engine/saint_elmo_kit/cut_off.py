"""Fire, or an app, was closed: how long a turn ran that ended with no word from the app, and when a kept chat was last used."""

from __future__ import annotations

import time
from datetime import datetime

from .ahp_reducers import add_ms


def lasted(turn: dict, until: float | None = None) -> int:
    """How long it ran, in ms: until then (epoch seconds), else until now. 0 when it kept no start."""
    try:
        began = datetime.fromisoformat(turn["startedAt"]).timestamp()
    except (KeyError, TypeError, ValueError):
        return 0
    return max(0, int(((time.time() if until is None else until) - began) * 1000))


def last_said(turns: list | None) -> str | None:
    """When the last thing in these turns was said: the end of the last one. None when they don't say."""
    last = turns[-1] if turns else {}
    return add_ms(last["startedAt"], last.get("duration") or 0) if isinstance(last.get("startedAt"), str) else None
