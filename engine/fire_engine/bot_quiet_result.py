"""Orca's quiet marker for the voice: a bot that ends its turn with only ``NO_REPLY`` says nothing.

Ported from Orca v1.4.310:
  src/shared/bot-quiet-result.ts (the NO_REPLY marker: isQuietBotResult, stripQuietBotMarker, quietBotResultText)
MIT License, Copyright (c) 2026 Lovecast Inc. (THIRD-PARTY-NOTICES.md)
Changes: Python. Fire's page hides the marker the same way (packages/transcript/src/orca/shared/bot-quiet-result.ts);
the engine applies it to what it speaks. A phrase is cut from the final text of a message, never from a marker still
arriving, so the streaming hold-back (``quietBotAnswer`` while streaming) has no counterpart here.
"""

from __future__ import annotations

import re
from typing import Callable

#: A bot's whole final reply can be this marker to stay silent.
BOT_QUIET_MARKER = "NO_REPLY"

#: Markdown dressing, or the few stray characters some models fuse onto the marker (``NO_REPLYgm``): one short glued
#: token is still the marker, but a following word makes it prose and a leading ``_`` an identifier.
_MARKER_TAIL = r"(?:[`*_.!]*|[^\s_]\S{0,15})"
_ONLY_MARKER = re.compile(rf"[`*_]*{BOT_QUIET_MARKER}{_MARKER_TAIL}")
_INLINE_MARKER_START = re.compile(rf"{BOT_QUIET_MARKER}{_MARKER_TAIL}[ \t]+")
_INLINE_MARKER_END = re.compile(r"[.!?][ \t]+([`*_]*N\S*)$")
_LEADING_MARKER_LINES = re.compile(rf"(?:[ \t]*[`*_]*{BOT_QUIET_MARKER}{_MARKER_TAIL}[ \t]*\r?\n(?:[ \t]*\r?\n)*)+")


def is_quiet_bot_result(message: str) -> bool:
    """A standalone marker, including the model's usual Markdown dressing."""
    return _ONLY_MARKER.fullmatch(message.strip()) is not None


def _without_leading_marker(message: str) -> str:
    start = message.lstrip()
    prefix = _LEADING_MARKER_LINES.match(start) or _INLINE_MARKER_START.match(start)
    return start[len(prefix[0]):] if prefix else message


def _without_trailing_marker(message: str, matches: Callable[[str], bool]) -> str:
    end = len(message.rstrip())
    last_line_matches = is_quiet_bot_result if message.find("\n", end) >= 0 else matches
    skipped_marker = False
    while end > 0:
        start = message.rfind("\n", 0, end) + 1
        line = message[start:end].rstrip()
        words = line.lstrip()
        matches_marker = is_quiet_bot_result if skipped_marker else last_line_matches
        if matches_marker(words) or (skipped_marker and not words):
            skipped_marker = True
            end = start - 1
            continue
        inline = _INLINE_MARKER_END.search(line)
        if inline and matches_marker(inline[1]):
            return message[:start + inline.start() + 1]
        return message[:start + len(line)] if skipped_marker else message
    return "" if skipped_marker else message


def strip_quiet_bot_marker(message: str) -> str:
    """A mixed reply without its marker: the report before it (or after a leading one) stays."""
    if BOT_QUIET_MARKER not in message:
        return message
    cleaned = _without_trailing_marker(_without_leading_marker(message), is_quiet_bot_result)
    return cleaned if cleaned.strip() and not is_quiet_bot_result(cleaned) else message


def quiet_bot_result_text(message: str) -> str:
    """The words a bot can deliver from its reply: nothing for the marker alone, a report without its marker."""
    return "" if is_quiet_bot_result(message) else strip_quiet_bot_marker(message)
