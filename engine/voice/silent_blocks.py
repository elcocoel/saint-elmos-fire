# Lifted from: Saint Elmo Systems
# Mode: verbatim
# Modifications: none
"""Separate generic machine-facing card blocks from human prose at source.

Models may emit ``<card tag="kebab-case-tag">{JSON object}</card>`` alongside
their reply. This module is the one parser for that channel. Downstream text is
therefore already safe to display, record, and speak; completed valid cards
travel as their own ``card`` chunks. Incomplete or malformed cards are silent
and never become a half-true projection.
"""

from __future__ import annotations

import json
import re


MAX_CARD_TAG_LENGTH = 64
MAX_CARD_PAYLOAD_CHARS = 262_144
CARD_TAG_PATTERN = re.compile(r"^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$")

_CARD_BLOCK_RE = re.compile(
    r"(?P<open><card(?=\s|>)[^>]*>)(?P<payload>.*?)</card\s*>",
    re.IGNORECASE | re.DOTALL,
)
_CARD_OPEN_RE = re.compile(
    r'<card\s+tag="(?P<tag>[^"]+)"\s*>',
    re.IGNORECASE,
)
_CARD_CANDIDATE_RE = re.compile(r"<card(?=\s|>)", re.IGNORECASE)
_CARD_CLOSE_RE = re.compile(r"</card\s*>", re.IGNORECASE)


def _valid_tag(tag: str) -> bool:
    return (
        len(tag) <= MAX_CARD_TAG_LENGTH
        and CARD_TAG_PATTERN.fullmatch(tag) is not None
    )


def _parse_card(open_tag: str, payload: str) -> tuple[str, str] | None:
    opened = _CARD_OPEN_RE.fullmatch(open_tag)
    if opened is None:
        return None
    tag = opened.group("tag")
    source = payload.strip()
    if (
        not _valid_tag(tag)
        or not source
        or len(source) > MAX_CARD_PAYLOAD_CHARS
    ):
        return None
    try:
        decoded = json.loads(source)
    except (TypeError, ValueError):
        return None
    if not isinstance(decoded, dict):
        return None
    return tag, source


def _trailing_candidate_start(value: str) -> int:
    """Return a suffix that may become ``<card` on the next delta."""
    start = value.rfind("<")
    if start < 0:
        return -1
    fragment = value[start:].lower()
    return start if "<card".startswith(fragment) else -1


class StreamFilter:
    """Stateful generic-card filter for arbitrarily split text deltas."""

    def __init__(self) -> None:
        self._buf = ""

    def feed(self, delta: str) -> tuple[str, list[tuple[str, str]]]:
        """Return prose safe to emit now and completed, valid card payloads."""
        self._buf += delta
        prose_parts: list[str] = []
        cards: list[tuple[str, str]] = []

        while True:
            candidate = _CARD_CANDIDATE_RE.search(self._buf)
            if candidate is None:
                fragment_at = _trailing_candidate_start(self._buf)
                if fragment_at >= 0:
                    prose_parts.append(self._buf[:fragment_at])
                    self._buf = self._buf[fragment_at:]
                else:
                    prose_parts.append(self._buf)
                    self._buf = ""
                return "".join(prose_parts), cards

            prose_parts.append(self._buf[: candidate.start()])
            self._buf = self._buf[candidate.start() :]
            open_end = self._buf.find(">")
            if open_end < 0:
                return "".join(prose_parts), cards
            closed = _CARD_CLOSE_RE.search(self._buf, open_end + 1)
            if closed is None:
                return "".join(prose_parts), cards

            parsed = _parse_card(
                self._buf[: open_end + 1],
                self._buf[open_end + 1 : closed.start()],
            )
            if parsed is not None:
                cards.append(parsed)
            # Every syntactically card-like complete block is silent, including
            # malformed payloads. It can neither leak into speech nor project.
            self._buf = self._buf[closed.end() :]

    def flush(self) -> str:
        """Release ordinary held text; drop any unfinished card candidate."""
        tail = self._buf
        self._buf = ""
        candidate = _CARD_CANDIDATE_RE.search(tail)
        if candidate is not None:
            return tail[: candidate.start()]
        # A bare prefix such as ``<ca`` never proved itself to be a card, so it
        # remains ordinary prose at end-of-stream.
        return tail


def split_silent_blocks(text: str) -> tuple[str, list[tuple[str, str]]]:
    """Split a whole model turn into human prose and valid generic cards."""
    cards: list[tuple[str, str]] = []

    def collect(match: re.Match[str]) -> str:
        parsed = _parse_card(match.group("open"), match.group("payload"))
        if parsed is not None:
            cards.append(parsed)
        return ""

    prose = _CARD_BLOCK_RE.sub(collect, text)
    unfinished = _CARD_CANDIDATE_RE.search(prose)
    if unfinished is not None:
        prose = prose[: unfinished.start()]
    prose = re.sub(r"\n{3,}", "\n\n", prose).strip()
    return prose, cards


def strip_card_blocks(text: str) -> str:
    """Return only prose, for defensive sinks such as TTS."""
    return split_silent_blocks(text)[0]


__all__ = [
    "CARD_TAG_PATTERN",
    "MAX_CARD_PAYLOAD_CHARS",
    "MAX_CARD_TAG_LENGTH",
    "StreamFilter",
    "split_silent_blocks",
    "strip_card_blocks",
]
