"""Claude Code's usage in Fire's one shape: a chat's tokens, cost and time, its plan's limits, and what fills its context."""
from datetime import datetime
import json

from saint_elmo_kit import usage as shape
from saint_elmo_kit.usage_days import day_of

#: Its window -> minutes, and the name of one that caps a single model
WINDOWS = {"five_hour": (shape.SESSION_MINUTES, None), "seven_day": (shape.WEEK_MINUTES, None),
           "seven_day_opus": (shape.WEEK_MINUTES, "Opus weekly"), "seven_day_sonnet": (shape.WEEK_MINUTES, "Sonnet weekly")}
#: Its live answer's name for a count, its transcript's, and the kit's
TOKENS = (("inputTokens", "input_tokens", "input"), ("outputTokens", "output_tokens", "output"),
          ("cacheReadInputTokens", "cache_read_input_tokens", "cache_read"),
          ("cacheCreationInputTokens", "cache_creation_input_tokens", "cache_write"), ("thinkingTokens", None, "reasoning"))


def _counts(model):
    return {key: model.get(native) for native, _, key in TOKENS if shape.number(model.get(native)) is not None}


def _together(models):
    out = {}
    for counts in models:
        for key, value in counts.items():
            out[key] = out.get(key, 0) + value
    return out


def recorded(records):
    """Tokens by model as the chat's transcript has them: for a chat that Claude Code isn't running now."""
    messages, models = {}, {}
    for row in records:
        message = row.get("message")
        if row.get("type") == "assistant" and not row.get("isSidechain") and isinstance(message, dict) \
                and isinstance(message.get("id"), str) and isinstance(message.get("usage"), dict):
            messages[message["id"]] = message
    for message in messages.values():
        model = message.get("model")
        if isinstance(model, str) and not model.startswith("<"):
            counts = {key: message["usage"].get(native) for _, native, key in TOKENS if native}
            models.setdefault(model, []).append({key: value for key, value in counts.items() if shape.number(value) is not None})
    return {model: _together(counts) for model, counts in models.items()}


def answers(path):
    """Each answer in a chat's transcript: its day, its model and its tokens. The entries a branched chat has from the chat
    before it are that chat's."""
    found = {}
    with path.open("rb") as stream:
        for line in stream:
            if b'"usage"' not in line or b'"assistant"' not in line:
                continue  # most of a transcript is what the tools gave: not read
            try:
                row = json.loads(line)
            except ValueError:
                continue  # Claude Code can be writing the last line
            message = row.get("message") if isinstance(row, dict) else None
            if isinstance(message, dict) and not row.get("forkedFrom") and isinstance(message.get("id"), str):
                found[message["id"]] = day_of(row.get("timestamp")), [row]
    for day, rows in found.values():
        yield from ((day, model, counts) for model, counts in recorded(rows).items())


def usage_rows(chat, records, live):
    """One chat's reports. ``live``: Claude Code's own count (``get_usage``), where it runs the chat."""
    reported = live.get("model_usage") or live.get("modelUsage") or {}
    models = {name: _counts(model) for name, model in reported.items() if isinstance(model, dict)} or recorded(records)
    total = shape.report("This chat", [
        *shape.metrics(cost=live.get("total_cost_usd", live.get("totalCostUsd")), modelTime=live.get("total_api_duration_ms"),
                       openTime=live.get("total_duration_ms"), linesAdded=live.get("total_lines_added"),
                       linesRemoved=live.get("total_lines_removed")),
        *shape.tokens(**_together(models.values()))], chat=chat)
    if total:
        yield "session", total
    for name, counts in models.items():
        cost = reported.get(name, {}).get("costUSD") if name in reported else None
        if one := shape.report(name, [*shape.tokens(**counts), *shape.metrics(cost=cost)], chat=chat, category="Models", machineTitle=True):
            yield f"model:{name}", one


def told(windows):
    """``get_usage``'s windows, in the shape the strip draws: percent used, and when each starts again."""
    out = {}
    for kind, window in (windows or {}).items():
        if kind not in WINDOWS or not isinstance(window, dict):
            continue
        resets = window.get("resets_at")
        if isinstance(resets, str):
            try:
                resets = datetime.fromisoformat(resets.replace("Z", "+00:00")).timestamp()
            except ValueError:
                resets = None
        if found := shape.window(window.get("utilization"), WINDOWS[kind][0], resets * 1000 if resets else None):
            out[kind] = found
    return out


def limits(windows, plan=None, read_at_ms=None):
    """The plan's windows as one provider's limits; None when Claude Code named none."""
    one_model = [{**windows[kind], "name": name} for kind, (_, name) in WINDOWS.items() if name and kind in windows]
    session = windows.get("five_hour")
    # Named windows take the place of the plain session row, so the session is one of them.
    named = [*([{**session, "name": "Session"}] if session else []), *one_model] if one_model else None
    return shape.limits("claude", session=session, weekly=windows.get("seven_day"), plan=plan, read_at_ms=read_at_ms,
                        **({"buckets": named} if named else {}))


def context(answer):
    """``get_context_usage`` as what fills the ring, part by part."""
    parts = [(row.get("name"), row.get("tokens"), row.get("isDeferred") is True) for row in answer.get("categories") or []
             if isinstance(row, dict) and row.get("kind") not in ("free", "buffer")]
    return shape.context_report(answer.get("model"), answer.get("totalTokens"), answer.get("rawMaxTokens") or answer.get("maxTokens"),
                                parts, answer.get("percentage"))


__all__ = ["WINDOWS", "answers", "context", "limits", "told", "usage_rows"]
