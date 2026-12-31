"""What an app itself says about a chat while it works, beside its agent's words: it shortened a long chat, it warns, it
changed the model. A bridge adds ``notice_part`` to the turn, with the app's own words; the engine shows it as the notice a
chat has for this (fire_engine/homes/chat.py), and it stays there. An app that says nothing of the kind adds nothing."""
from __future__ import annotations

#: _meta of a systemNotification part: what kind of notice it is (schema/saint-elmo.schema.json, NoticeMeta).
NOTICE = "saint-elmo/notice"
#: Where the chat was shortened; a warning; another thing worth knowing; words laid out in columns.
KINDS = ("compaction", "warning", "notice", "columns")
WORDS_MAX = 8000


def notice_part(words: str, kind: str = "notice") -> dict | None:
    """The turn's part for one notice; None when the app said nothing."""
    words = words.strip("\n")[:WORDS_MAX] if isinstance(words, str) else ""
    if not words.strip():
        return None
    return {"kind": "systemNotification", "content": words, "_meta": {NOTICE: {"kind": kind if kind in KINDS else "notice"}}}
