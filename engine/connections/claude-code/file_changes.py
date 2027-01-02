"""What Claude Code's file tools write, in the kit's shared form (saint_elmo_kit/tool_facts.py).

Before the user says yes: the call's input against the file as it is now. Once written: Claude Code's own record of the
edit (``toolUseResult``, live and in its transcript), else the call's input.
"""

from __future__ import annotations

import json
import re
from pathlib import Path

from saint_elmo_kit.tool_facts import patch_change, text_change

FILE_TOOLS = ("Edit", "MultiEdit", "Write")
#: A larger file isn't read for a preview: the edit shows on its own words.
READ_MAX = 2_000_000
#: A call a rule of the user's settings turned away: of its reason the transcript (and Orca) keeps only these words.
BY_RULE = re.compile(r"Permission to .+ has been denied\.", re.DOTALL)


def _words(value) -> str | None:
    return value if isinstance(value, str) else None


def _edits(name: str, tool_input: dict) -> list[tuple[str, str, bool]]:
    listed = tool_input.get("edits") if name == "MultiEdit" else [tool_input]
    return [(e["old_string"], e["new_string"], e.get("replace_all") is True) for e in listed or []
            if isinstance(e, dict) and _words(e.get("old_string")) is not None and _words(e.get("new_string")) is not None]


def _from_words(path: str, name: str, tool_input: dict) -> list[dict]:
    if name == "Write":
        change = text_change(path, None, _words(tool_input.get("content")))
        return [change] if change else []
    parts = [text_change(path, old, new) for old, new, _ in _edits(name, tool_input)]
    patch = "".join(part["patch"] for part in parts if part)
    change = patch_change(path, "update", patch) if patch else None
    return [change] if change else []


def planned_changes(name: str, tool_input: dict, folder: Path) -> list[dict]:
    """The change a call asks to make, for the user's yes. Reads the file: call it off the event loop."""
    path = _words((tool_input or {}).get("file_path"))
    if name not in FILE_TOOLS or not path:
        return []
    target = folder / path
    try:
        before = target.read_bytes().decode() if target.stat().st_size <= READ_MAX else None
    except FileNotFoundError:
        before = ""
    except (OSError, UnicodeDecodeError):
        before = None
    if before is None:
        return _from_words(path, name, tool_input)
    exists = target.exists()
    if name == "Write":
        after = _words(tool_input.get("content"))
        if after is None:
            return []
    else:
        after = before
        for old, new, every in _edits(name, tool_input):
            if old and old not in after:  # it won't apply as written; show the words it was asked with
                return _from_words(path, name, tool_input)
            after = after.replace(old, new) if every and old else after.replace(old, new, 1) if old else new
    change = text_change(path, before if exists else None, after)
    return [change] if change else []


def done_changes(name: str, tool_input: dict, detail) -> list[dict]:
    """The change a finished call made."""
    path = _words((tool_input or {}).get("file_path"))
    if name not in FILE_TOOLS or not path:
        return []
    detail = detail if isinstance(detail, dict) else {}
    lines = []
    for hunk in detail.get("structuredPatch") or []:
        if not isinstance(hunk, dict) or not isinstance(hunk.get("lines"), list):
            continue
        lines += [f"@@ -{hunk.get('oldStart')},{hunk.get('oldLines')} +{hunk.get('newStart')},{hunk.get('newLines')} @@",
                  *(str(line) for line in hunk["lines"])]
    if lines:
        return [patch_change(path, "update", "\n".join(lines))]
    if name == "Write" and detail.get("type") == "update":
        return []  # the same words again: nothing changed
    return _from_words(path, name, tool_input)


def found_pages(name: str, detail) -> list[dict]:
    """The pages a finished search found, by Claude Code's own record of it (words of its own stand between them)."""
    results = detail.get("results") if name == "WebSearch" and isinstance(detail, dict) else None
    return [page for one in (results if isinstance(results, list) else []) if isinstance(one, dict) and isinstance(one.get("content"), list)
            for page in one["content"]]


def pages_said(said: str) -> list[dict]:
    """The same pages out of the text Claude Code gives its model for the search: all that Orca keeps of it."""
    pages = []
    for links in re.findall(r"^Links: (\[.*\])$", said, re.M):
        try:
            pages += json.loads(links)
        except ValueError:
            pass
    return pages


__all__ = ["BY_RULE", "done_changes", "found_pages", "pages_said", "planned_changes"]
