"""An app's usage in Fire's one shape, for every bridge. Three kinds, each with one place on the page:

* the limits of an account or plan: ``limits`` and ``account`` (``x-saint-elmo/accountUsage``): the strip at the window's
  foot and its Usage panel;
* one chat: ``metrics`` and ``report`` (the world's ``sessionUsage``), and ``context_report`` for the ring in the message box;
* over time: the same ``report`` as the world's ``usageReport``: Settings, Stats & Usage.

A metric has one name and one unit (``METRICS``), whichever app it comes from; the page writes the number (tokens, money,
minutes and seconds). The apps count tokens differently, so ``tokens`` takes an app's own count
and gives Fire's: input without the cache, output with the reasoning. What an app didn't give is left out: never a zero,
never an estimate of Fire's own.
"""
from __future__ import annotations

import time
from math import isfinite

#: id -> (its name on the page, its unit or None for a count), in the order a report shows them
METRICS: dict[str, tuple[str, str | None]] = {
    "tokens": ("Total tokens", None),
    "inputTokens": ("Input tokens", None),
    "outputTokens": ("Output tokens", None),
    "toolTokens": ("Tool tokens", None),
    "reasoningTokens": ("Reasoning tokens", None),
    "cacheReadTokens": ("Cache read", None),
    "cacheWriteTokens": ("Cache write", None),
    "cacheWrite1hTokens": ("Cache write (1 hour)", None),
    "cacheShare": ("Read from cache", "%"),
    "cost": ("Cost", "USD"),
    "agentUsd": ("Agent cost", "USD"),
    "otherUsd": ("Other cost", "USD"),
    "modelTime": ("Model time", "ms"),
    "openTime": ("Time open", "ms"),
    "medianTime": ("Median time", "ms"),
    "longestTurn": ("Longest turn", "ms"),
    "messages": ("Messages", None),
    "prompts": ("Prompts", None),
    "replies": ("Replies", None),
    "steps": ("Steps", None),
    "sessions": ("Chats", None),
    "subagents": ("Subagents", None),
    "requests": ("Requests", None),
    "toolCalls": ("Tool calls", None),
    "toolResults": ("Tool results", None),
    "toolsSucceeded": ("Succeeded", None),
    "toolsFailed": ("Failed", None),
    "toolsUnfinished": ("Unfinished", None),
    "linesAdded": ("Lines added", None),
    "linesRemoved": ("Lines removed", None),
    "activeDays": ("Active days", None),
    "streak": ("Best streak", "days"),
    "currentStreak": ("Current streak", "days"),
    "peakTokens": ("Best day", None),
    "contextTokens": ("Context used", "tokens"),
    "contextWindow": ("Context window", "tokens"),
    "contextShare": ("Used", "%"),
}

ORDER = {ident: place for place, ident in enumerate(METRICS)}

SESSION_MINUTES, WEEK_MINUTES, MONTH_MINUTES = 300, 10080, 43200


def number(value):
    """The value as a number the page can write, or None: no text, no NaN, nothing below 0."""
    return value if type(value) in (int, float) and isfinite(value) and value >= 0 else None


def metric(ident: str, value, **extra) -> dict | None:
    """One metric by its id, or None when the app gave no number for it."""
    name, unit = METRICS[ident]
    if (value := number(value)) is None:
        return None
    return {"id": ident, "name": name, "value": value, **({"unit": unit} if unit else {}), **extra}


def metrics(**values) -> list[dict]:
    """Several, in the order given; the ones without a number are left out."""
    return [found for ident, value in values.items() if (found := metric(ident, value)) is not None]


def tokens(*, input=None, output=None, cache_read=None, cache_write=None, reasoning=None, total=None,
           cache_in_input: bool = False, reasoning_in_output: bool = True) -> list[dict]:
    """An app's token counts as Fire's metrics. ``cache_in_input``: the app's input holds what was read from the cache and
    written to it. ``reasoning_in_output``: its output holds the reasoning. A total the app names wins over the sum."""
    input, output, read, write, thought, total = map(number, (input, output, cache_read, cache_write, reasoning, total))
    if cache_in_input and input is not None:
        input = max(0, input - (read or 0) - (write or 0))
    if not reasoning_in_output and output is not None:
        output += thought or 0
    if total is None and input is not None and output is not None:
        total = input + output + (read or 0) + (write or 0)
    return metrics(tokens=total, inputTokens=input, outputTokens=output, reasoningTokens=thought, cacheReadTokens=read,
                   cacheWriteTokens=write)


def ordered(found: list[dict | None]) -> list[dict]:
    """The metrics in the one order of ``METRICS``, an app's own words last."""
    return sorted((item for item in found if item), key=lambda item: ORDER.get(item["id"], len(ORDER)))


def report(title: str, found: list[dict], **fields) -> dict | None:
    """The fields of a ``usageReport`` or, with ``chat``, a ``sessionUsage``; None when there is nothing in it."""
    found = ordered(found)
    if not found and not fields.get("activity"):
        return None
    return {"title": title, "state": "ready", "metrics": found, **fields}


# ── the limits ─────────────────────────────────────────────────────────────


def window(used_percent, minutes: int, resets_at_ms=None) -> dict | None:
    """One window of a plan. ``resets_at_ms``: epoch milliseconds, or None when the app doesn't say."""
    if (used := number(used_percent)) is None:
        return None
    resets = number(resets_at_ms)
    return {"usedPercent": min(100.0, round(float(used), 1)), "windowMinutes": int(minutes),
            "resetsAt": int(resets) if resets else None, "resetDescription": None}


def limits(provider: str, *, name: str | None = None, session=None, weekly=None, monthly=None, plan: str | None = None,
           extra: dict | None = None, read_at_ms: int | None = None, **more) -> dict | None:
    """One provider's limits, in the shape the strip draws. None when the plan has none: nothing shows. ``provider``: Orca's
    id where Orca knows the same account (claude, codex, opencode-go…), else the app's own, with the ``name`` to show."""
    if not (session or weekly or monthly or extra or more.get("fableWeekly") or more.get("buckets")):
        return None
    return {"provider": provider, **({"name": name} if name else {}), "session": session, "weekly": weekly,
            **({"monthly": monthly} if monthly else {}), **({"extraUsage": extra} if extra else {}), **more,
            **({"planType": plan} if plan else {}), "updatedAt": read_at_ms or int(time.time() * 1000), "error": None, "status": "ok"}


def account(*rows: dict | None, refused: str | None = None) -> dict:
    """The answer to ``x-saint-elmo/accountUsage``. ``refused``: the app says no in its own words (nobody is signed in, say):
    Fire shows nothing and asks again rarely, or at once after ``x-saint-elmo/usageChanged``."""
    return {"rateLimits": {row["provider"]: row for row in rows if row}, "configured": {},
            "readAt": int(time.time() * 1000), **({"refused": refused[:300]} if refused else {})}


def context_report(model: str | None, used, size, categories, percentage=None) -> dict | None:
    """What fills the ring when the app counts its context itself, part by part: goes on the session as ``_meta``
    ``saint-elmo/context``, with the ``turn`` it was taken after. ``categories``: (name, tokens, loaded on demand)."""
    used, size = number(used), number(size)
    if used is None or not size:
        return None
    rows = [{"name": str(name)[:80], "tokens": int(count), **({"deferred": True} if later else {})}
            for name, count, later in categories if name and number(count) is not None][:64]
    share = number(percentage)
    return {"model": (model or "model")[:256], "usedTokens": int(used), "windowTokens": int(size),
            "percentage": round(100 * used / size) if share is None else share, "categories": rows}


__all__ = ["METRICS", "MONTH_MINUTES", "SESSION_MINUTES", "WEEK_MINUTES", "account", "context_report", "limits", "metric",
           "metrics", "number", "report", "tokens", "window"]
