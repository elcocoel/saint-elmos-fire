"""Hermes' usage in Fire's one shape: the limits of the accounts behind its models, what fills a chat's context, and its own
count per day. A cost that Hermes only estimates isn't shown."""
from datetime import datetime

from saint_elmo_kit import usage as shape

#: Hermes' name for a provider -> the id Orca and the other apps have for the same account
ACCOUNTS = {"openai-codex": "codex", "anthropic": "claude"}
#: Its words for a window -> the window. Another one is shown by its own words, and its length is not known.
WINDOWS = {"session": "session", "current session": "session", "weekly": "weekly", "current week": "weekly"}
LENGTHS = {"session": shape.SESSION_MINUTES, "weekly": shape.WEEK_MINUTES}


def _moment(text):
    try:
        return datetime.fromisoformat(text).timestamp() * 1000
    except (TypeError, ValueError):
        return None


def limits(providers):
    """The limits in its answer to ``model.options``, one per provider that has any."""
    for provider in providers or []:
        said, slug = provider.get("usage") or {}, provider.get("slug")
        known = said.get("last_known") or {}  # its last good reading, when a newer one failed: with its own time
        found, others = {}, []
        for row in said.get("windows") or known.get("windows") or []:
            place = WINDOWS.get(str(row.get("label")).lower()) if row.get("scope") != "model" else None
            minutes = LENGTHS[place] if place else shape.WEEK_MINUTES if row.get("scope") == "model" else 0
            if window := shape.window(row.get("used_percent"), minutes, _moment(row.get("resets_at"))):
                if place and place not in found:
                    found[place] = window
                else:
                    others.append({**window, "name": str(row.get("label"))[:80]})
        if others and "session" in found:  # named windows take the place of the plain session row
            others.insert(0, {**found["session"], "name": "Session"})
        read_at = _moment(known.get("as_of"))
        if isinstance(slug, str) and (one := shape.limits(
                ACCOUNTS.get(slug, slug), name=None if slug in ACCOUNTS else provider.get("name"), **found,
                read_at_ms=int(read_at) if read_at else None, **({"buckets": others} if others else {}))):
            yield one


def context(said):
    """``session.context_breakdown``: None while Hermes has only the total."""
    parts = [(row.get("label"), row.get("tokens"), False) for row in said.get("categories") or [] if isinstance(row, dict)]
    return shape.context_report(said.get("model"), said.get("context_used"), said.get("context_max"), parts,
                                said.get("context_percent")) if parts else None


def _tokens(row, before="", after="_tokens"):
    return {key: row.get(f"{before}{native}{after}") for key, native in (
        ("input", "input"), ("output", "output"), ("cache_read", "cache_read"), ("reasoning", "reasoning"))}


def _add(into, row):
    for key, value in row.items():
        if shape.number(value) is not None:
            into[key] = into.get(key, 0) + value


def _metrics(counts):
    counts = dict(counts)
    calls, chats, cost = (counts.pop(key, None) for key in ("requests", "sessions", "cost"))
    return [*shape.tokens(**counts), *shape.metrics(cost=cost or None, sessions=chats, requests=calls)]


def reports(profiles):
    """Every profile's own count (``analytics/usage``) as one: all of it, per day, and by model."""
    total, models, days = {}, {}, {}
    for said in profiles:
        row = said.get("totals") or {}
        _add(total, {**_tokens(row, "total_", ""), "sessions": row.get("total_sessions"), "requests": row.get("total_api_calls"),
                     "cost": row.get("total_actual_cost")})
        for row in said.get("by_model") or []:
            if isinstance(row.get("model"), str) and row["model"]:
                _add(models.setdefault(row["model"], {}), {**_tokens(row), "requests": row.get("api_calls")})
        for row in said.get("daily") or []:
            counts = [shape.number(row.get(key)) or 0 for key in ("input_tokens", "output_tokens", "cache_read_tokens")]
            if isinstance(row.get("day"), str):
                days[row["day"]] = days.get(row["day"], 0) + sum(counts)
    if not total.get("sessions"):
        return
    yield "overview", shape.report("Overview", _metrics(total), activityUnit="tokens",
                                   activity=[{"date": day, "count": count} for day, count in sorted(days.items())][-366:])
    for model, counts in models.items():
        # Hermes leaves the cache out by model, so there is no total to give.
        measured = [metric for metric in _metrics(counts) if metric["id"] != "tokens"]
        if found := shape.report(model, measured, category="Models", machineTitle=True):
            yield f"model:{model}", found


__all__ = ["ACCOUNTS", "context", "limits", "reports"]
