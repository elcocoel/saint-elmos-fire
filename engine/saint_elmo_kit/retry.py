"""An app that tries its request again while a turn runs, said in one shape. No network, a busy service: the app waits and
tries again, and without a word the turn only looks busy. A bridge whose app reports it adds ``retry_part`` to the turn; the
engine shows it as the notice a chat has for this (fire_engine/homes/chat.py). An app that reports nothing adds nothing."""
from __future__ import annotations

#: _meta of a systemNotification part: the retry as facts (schema/saint-elmo.schema.json, RetryMeta).
RETRY = "saint-elmo/retry"
WORDS_MAX = 1000


def _count(value) -> int | None:
    return value if isinstance(value, int) and not isinstance(value, bool) and value > 0 else None


def retry_part(words=None, *, attempt=None, limit=None, status=None, cause=None) -> dict:
    """The turn's part for one retry. ``words``: the app's own; ``attempt`` of ``limit``: its count; ``status``: the HTTP
    status that failed; ``cause``: what failed, where the app says that apart from its words. What the app didn't say, or
    said in another shape, is left out."""
    words, cause = (said.strip()[:WORDS_MAX] if isinstance(said, str) else "" for said in (words, cause))
    attempt, limit = _count(attempt), _count(limit)
    facts = {"attempt": attempt, "maxRetries": limit if attempt and limit and limit >= attempt else None,
             "status": _count(status), "cause": cause if cause != words else None, "words": words}
    return {"kind": "systemNotification", "content": words or cause or "Retrying.",
            "_meta": {RETRY: {key: value for key, value in facts.items() if value}}}
