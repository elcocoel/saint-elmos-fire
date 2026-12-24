"""Which chats in an app's list are the app's own work and not the user's: Orca's decision, once, for every connection.

Ported from stablyai/orca @ v1.4.310 (MIT License, Copyright (c) 2026 Lovecast Inc., THIRD-PARTY-NOTICES.md):
  src/main/ai-vault/scanners/codex/session-scanner-codex-non-user-origin.ts (which marking decides, the user's own first;
    a marking that can be read two ways hides nothing)
  src/main/ai-vault/parsing/text-task-request-sessions.ts and
  src/shared/text-generation/text-task-prompt-openings.ts (Orca's own naming and dictation runs, for every app)
Changes: the fields and words of an app are data in its ``features.json`` (``helperChats``) instead of code. What Orca has no
rule for (scripts such as ``codex exec``, empty chats) is listed here as it is there.

The list asks this of every batch, live change and search result. Out of the list is all that happens: nothing is changed in the
app. Fire's own part: a helper that ran under its chat in the panel before still does (``under``), while that chat is listed; it
is never a row by itself.
"""
from __future__ import annotations

import json
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Mapping

#: In a session's ``_meta``: it is here for the chat it works for, or because somebody opened it, and is no row of its own. The
#: session it hangs under, where the panel shows it there; else True.
MARK = "saint-elmo/helper"
#: ``helperChats`` in ``features.json`` says one of these. ``helper`` (with ``user``, ``under``): the markings, field -> words; ``never``:
#: why none can come into the list Fire reads; ``noRule``: why Orca has no rule for this app.
ANSWERS = ("helper", "never", "noRule")
#: Any value at all in the field marks it.
ANY = "*"

#: How a run begins that Orca started to name a chat, or to clean up dictated words; and how long such a run is at most.
OPENINGS = ("Name this chat from the user's first request.", "Clean up text someone dictated by voice.")
RUN_MESSAGES = 6


def _tag(value: Any) -> str | None:
    """A marking's word: a text, or the one key of an object. More than one key says nothing: it must not hide a user's chat."""
    if isinstance(value, Mapping):
        value = next(iter(value)) if len(value) == 1 else None
    return (value.strip().lower() or None) if isinstance(value, str) else None


def _says(said: Mapping, words: Mapping[str, frozenset]) -> bool:
    return any(_tag(said.get(name)) in wanted or ANY in wanted and bool(said.get(name)) for name, wanted in words.items())


@dataclass(frozen=True)
class Marks:
    """One app's own markings. ``user``: what makes it the user's chat, whatever else is said of it. ``under``: which helpers hang
    under the chat they work for; every one of these fields that says something says one of these words."""
    helper: Mapping[str, frozenset] = field(default_factory=dict)
    user: Mapping[str, frozenset] = field(default_factory=dict)
    under: Mapping[str, frozenset] = field(default_factory=dict)

    def __call__(self, said: Mapping | None) -> bool:
        return bool(said) and not _says(said, self.user) and _says(said, self.helper)

    def hangs(self, said: Mapping | None) -> bool:
        return self(said) and _says(said, self.under) and all(
            _says(said, {name: words}) for name, words in self.under.items() if said.get(name))


def declared(path: Path | str, app: str | None = None) -> dict:
    """``helperChats`` of a connection's ``features.json``; for an app in the shared ACP folder, its own over the shared one."""
    data = json.loads(Path(path).read_text(encoding="utf-8"))
    return ((data.get("apps") or {}).get(app) or {}).get("helperChats") or data.get("helperChats") or {}


def marks(path: Path | str, app: str | None = None) -> Marks:
    said = declared(path, app)
    return Marks(**{name: {key: frozenset(word.lower() for word in words) for key, words in (said.get(name) or {}).items()}
                    for name in ("helper", "user", "under")})


def may_be_a_run(first: str) -> bool:
    return first.lstrip().startswith(OPENINGS)


def is_a_run(first: str, by_the_user: int, messages: int) -> bool:
    """One of Orca's own runs, and nobody went on with it."""
    return may_be_a_run(first) and by_the_user == 1 and messages <= RUN_MESSAGES


def is_helper(summary: Mapping | None) -> bool:
    return bool(((summary or {}).get("_meta") or {}).get(MARK))


def under(summary: Mapping | None) -> str | None:
    """The session a helper hangs under in the panel."""
    mark = ((summary or {}).get("_meta") or {}).get(MARK)
    return mark if isinstance(mark, str) else None


__all__ = ["ANSWERS", "ANY", "MARK", "Marks", "OPENINGS", "RUN_MESSAGES", "declared", "is_a_run", "is_helper", "marks", "may_be_a_run", "under"]
