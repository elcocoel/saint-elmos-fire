"""The speech log: the little that replay cannot work out again from Orca.

Fire keeps the audio of every spoken phrase, forever, in its session log, and a
replay fetches those bytes. fire regenerates the speech instead, from the
chat's own text, which Orca already holds (no reach-back cap, store as little as
possible).

What is derived, never stored:

* **Identity.** A phrase belongs to an Orca turn item (the id the transcript rows
  carry). ``speechId`` is ``<turnId>#<index>``; ``sequence`` is the turn item's own
  Orca ``sequence`` times ``PHRASE_SLOTS`` plus the index, so it follows the chat's
  order, survives restarts, and live frames and later lists agree on it.
* **The text.** A turn's spoken text is its assistant messages, in Orca's order,
  joined as the turn speaker joins them (``ITEM_SEPARATOR``).
* **The message.** Each phrase belongs to the assistant message (Orca item) its first
  word is in, worked out from its place in the turn's text against the messages' places
  (``ItemSpan``). The splitter finishes a phrase at the end of each message, live and here
  (``canonical_phrases``' bounds), so a phrase spoken since then holds one message only;
  an older logged phrase that ran on into the next message stays with the one it starts in.
  Per-message Replay plays one message's phrases by it.

What is stored, because it cannot be recomputed:

* **Where each spoken phrase ended.** ``SpeechPhraseStream`` cuts the
  same text the same way whatever its deltas, so the canonical split gives back what was
  spoken; older turns were cut by the deltas, and the log keeps those cuts. One line per
  spoken phrase records its end offset in the turn's text and a short hash of the
  phrase, so a later rewrite of the text is detected rather than mis-sliced.
* **The voice it was first spoken in** (voice per chat can change later).

One line per phrase, ``{"t": turnId, "i": index, "e": end, "h": hash, "v": voice}``,
in ``<state>/speech/<chat>.jsonl``. No text and no audio is written. A turn that was
never spoken has no lines: its phrases are the canonical split of its text, in the
chat's current voice.

Bounds (a safety net, not a reach-back limit): a chat's file is compacted, oldest
turns first, once it passes ``FILE_MAX_BYTES`` (about 20,000 phrases), and the whole
folder stays under ``FOLDER_MAX_BYTES`` by dropping the chat spoken least recently.
A dropped line costs only exactness: that turn still replays, split canonically, in
the chat's current voice.
"""

from __future__ import annotations

import hashlib
import json
import logging
import os
import re
import threading
from pathlib import Path
from typing import Iterable, NamedTuple

from fire_engine.speech_artifacts import SpeechArtifact

logger = logging.getLogger(__name__)

#: Between a turn's assistant messages, as the turn speaker feeds them to the splitter.
ITEM_SEPARATOR = "\n\n"

SPEECH_DIR = "speech"
#: Phrases a turn can name; the index is the low part of ``sequence``. A turn of a
#: hundred thousand phrases would be millions of characters, so this never binds.
PHRASE_SLOTS = 100_000
HASH_CHARS = 12
#: A chat's file is compacted past this size, to ``FILE_KEEP_BYTES`` (newest turns kept).
FILE_MAX_BYTES = 4 * 1024 * 1024
FILE_KEEP_BYTES = 3 * 1024 * 1024
#: The whole folder; the chat written least recently is dropped first.
FOLDER_MAX_BYTES = 64 * 1024 * 1024

#: The mime the audio route answers with (``voice.speaker.SPEECH_MIME``, Fire's Ogg Opus).
SPEECH_MIME = "audio/ogg; codecs=opus"

_SAFE_NAME = re.compile(r"^[A-Za-z0-9_.-]{1,120}$")


# ── identity ────────────────────────────────────────────────────────────────


def speech_id(turn_id: str, index: int) -> str:
    return f"{turn_id}#{index}"


def parse_speech_id(value: str) -> tuple[str, int] | None:
    """``(turnId, index)`` of a speech id, or None if it is not one this engine mints."""
    turn_id, sep, index = str(value or "").rpartition("#")
    if not sep or not turn_id or not index.isdigit():
        return None
    number = int(index)
    if number >= PHRASE_SLOTS:
        return None
    return turn_id, number


def speech_sequence(turn_sequence: int, index: int) -> int:
    return int(turn_sequence) * PHRASE_SLOTS + int(index)


def turn_sequence_floor(after_sequence: int) -> int:
    """The Orca sequence of the turn a speech cursor points into."""
    return max(0, int(after_sequence)) // PHRASE_SLOTS


# ── phrases ─────────────────────────────────────────────────────────────────


def phrase_hash(phrase: str) -> str:
    return hashlib.sha256(phrase.encode("utf-8")).hexdigest()[:HASH_CHARS]


def canonical_phrases(text: str, bounds: Iterable[int] = ()) -> list[str]:
    """The phrases the turn speaker's splitter gives for this text fed whole.

    ``bounds``: where a new message begins (its separator's offset in ``text``). The splitter
    is finished there, as the turn speaker finishes it when a message ends, so no phrase
    crosses one.
    """
    from fire_engine.speech_text import SpeechPhraseStream

    edges = [0, *sorted(b for b in set(bounds) if 0 < b < len(text)), len(text)]
    stream = SpeechPhraseStream()
    out: list[str] = []
    for start, end in zip(edges, edges[1:]):
        out += stream.feed(text[start:end]) + stream.finish()
    return out


class Cut(NamedTuple):
    """One spoken phrase, as the log keeps it: where it ended, its hash, its voice."""

    turn_id: str
    index: int
    end: int
    hash: str
    voice: str | None


class ItemSpan(NamedTuple):
    """Where one assistant message's text sits in its turn's text."""

    item_id: str
    start: int
    end: int


def item_spans(texts: Iterable[tuple[str, str]]) -> tuple[ItemSpan, ...]:
    """The places of ``(itemId, text)`` messages in their join by ``ITEM_SEPARATOR``."""
    spans: list[ItemSpan] = []
    at = 0
    for item_id, text in texts:
        if spans:
            at += len(ITEM_SEPARATOR)
        spans.append(ItemSpan(item_id, at, at + len(text)))
        at += len(text)
    return tuple(spans)


def message_bounds(items: Iterable[ItemSpan]) -> list[int]:
    """Where the splitter is finished: the separator before every message but the first."""
    return [span.start - len(ITEM_SEPARATOR) for span in list(items)[1:]]


def message_at(items: Iterable[ItemSpan], offset: int) -> str | None:
    """The message the character at ``offset`` belongs to (the last one starting at or before it)."""
    found = None
    for span in items:
        if found is None or span.start <= offset:
            found = span.item_id
        if span.start > offset:
            break
    return found


class Phrase(NamedTuple):
    index: int
    text: str
    voice: str | None   # the voice it was first spoken in; None = never spoken (use the chat's)
    spoken: bool        # True when its boundaries come from the log
    start: int = -1     # where its first word is in the turn's text (-1: not located)
    message: str | None = None  # the assistant message it belongs to (None: the turn's messages are unknown)


def _placed(text: str, phrases: list[Phrase], items: tuple[ItemSpan, ...]) -> list[Phrase]:
    """Each phrase with its place in ``text`` and its message (phrases are pieces of the text, in order)."""
    out: list[Phrase] = []
    cursor = 0
    for phrase in phrases:
        at = text.find(phrase.text, cursor)
        if at < 0:
            at = cursor
        else:
            cursor = at + len(phrase.text)
        out.append(phrase._replace(start=at, message=message_at(items, at)))
    return out


def turn_phrases(text: str, cuts: Iterable[Cut] = (), items: Iterable[ItemSpan] = ()) -> list[Phrase]:
    """A turn's phrases: the logged ones as they were spoken, then the canonical split of the rest.

    Only an unbroken run of logged phrases from index 0 is used. If a logged phrase no
    longer matches the text (Orca's text was rewritten after it was spoken), the whole
    turn falls back to the canonical split and the log says so. ``items``: the turn's
    messages, so the split finishes at each message's end and every phrase names its message.
    """
    items = tuple(items)
    bounds = message_bounds(items)
    by_index = {cut.index: cut for cut in cuts}
    phrases: list[Phrase] = []
    start = 0
    index = 0
    while index in by_index:
        cut = by_index[index]
        piece = text[start:cut.end].strip() if start <= cut.end <= len(text) else None
        if not piece or phrase_hash(piece) != cut.hash:
            logger.info(
                "speech log: turn %s changed since it was spoken (phrase %d); replay splits it afresh",
                cut.turn_id[-24:], index,
            )
            fresh = [Phrase(i, p, None, False) for i, p in enumerate(canonical_phrases(text, bounds))]
            return _placed(text, fresh, items)
        phrases.append(Phrase(index, piece, cut.voice, True))
        start = cut.end
        index += 1
    rest = canonical_phrases(text[start:], [b - start for b in bounds if b > start])
    for offset, piece in enumerate(rest):
        phrases.append(Phrase(index + offset, piece, None, False))
    return _placed(text, phrases, items)


def cut_after(fed: str, cursor: int, phrase: str) -> int | None:
    """Where a released phrase ends in the text fed so far (searching from ``cursor``), or None."""
    at = fed.find(phrase, cursor)
    return None if at < 0 else at + len(phrase)


# ── the turns of a chat, from Orca's history ────────────────────────────────


class HistoryTurn(NamedTuple):
    turn_id: str
    sequence: int     # the turn item's Orca sequence
    text: str         # its assistant messages, joined as the turn speaker joins them
    ended: bool
    items: tuple[ItemSpan, ...] = ()  # each assistant message's place in ``text``, in order


def _item_text(item: dict) -> str:
    from fire_engine.orca_chat import item_text

    return item_text(item)


def turn_ended(body: dict) -> bool:
    """Orca's turn item is over: a completion time, a terminal state, or an outcome."""
    state = body.get("state")
    return bool(body.get("completedAt")) or (state is not None and state != "running") or bool(body.get("outcome"))


def history_turns(items: Iterable[dict]) -> list[HistoryTurn]:
    """Every turn item in raw Orca history items, oldest first, with its spoken text.

    A turn's text is the non-empty text of its assistant messages in Orca's order,
    separated by ``ITEM_SEPARATOR`` (as ``TurnSpeaker`` feeds them), and ``items`` says
    where each message is in it. Assistant messages whose turn item is not among the
    items are left out: without the turn item there is no sequence to name them by.
    """
    ordered = sorted(
        (i for i in items if isinstance(i, dict) and i.get("itemId")),
        key=lambda i: i.get("sequence") or 0,
    )
    turns: dict[str, dict] = {}
    texts: dict[str, list[tuple[str, str]]] = {}
    for item in ordered:
        body = item.get("body") or {}
        if body.get("kind") == "turn" and isinstance(item.get("sequence"), int):
            turns[item["itemId"]] = item
    for item in ordered:
        body = item.get("body") or {}
        if body.get("kind") != "message" or body.get("role") != "assistant":
            continue
        scope = item.get("turnScope") or {}
        turn_id = scope.get("turnItemId") if scope.get("kind") == "turn" else None
        if turn_id not in turns:
            continue
        text = _item_text(item)
        if text:
            texts.setdefault(turn_id, []).append((item["itemId"], text))
    return [
        HistoryTurn(turn_id, int(item["sequence"]), ITEM_SEPARATOR.join(t for _, t in texts.get(turn_id, ())),
                    turn_ended(item.get("body") or {}), item_spans(texts.get(turn_id, ())))
        for turn_id, item in sorted(turns.items(), key=lambda kv: kv[1]["sequence"])
    ]


def speakable(text: str) -> bool:
    """Does the phrase leave anything to say once the renderer's sanitizer has run (no code-only phrase)?"""
    from fire_engine.speech_text import prepare

    return bool(prepare(text))


def listed_phrases(turn: HistoryTurn, cuts: Iterable[Cut] = ()) -> list[Phrase]:
    """The phrases of a turn that replay offers.

    An ended turn offers all its phrases. A turn still running offers only the phrases
    already logged (spoken or about to be): its unspoken tail may still be re-split as
    text arrives, and an offered phrase must never change. A phrase the renderer would
    say nothing for (only code, a rule) is skipped, as it made no sound live either;
    indexes are kept, so they stay the live ones. Each names its message (``Phrase.message``).
    """
    out: list[Phrase] = []
    for phrase in turn_phrases(turn.text, cuts, turn.items):
        if not turn.ended and not phrase.spoken:
            break
        if speakable(phrase.text):
            out.append(phrase)
    return out


def listed_phrase(turn: HistoryTurn, cuts: Iterable[Cut], index: int) -> Phrase | None:
    return next((p for p in listed_phrases(turn, cuts) if p.index == index), None)


class ListedSpeech(NamedTuple):
    """One entry of the speech list: Fire's ``SpeechArtifact`` fields, plus the phrase's message."""

    speech_id: str
    turn_id: str
    sequence: int
    mime: str
    byte_length: int
    message_id: str | None = None

    @property
    def artifact(self) -> SpeechArtifact:
        return SpeechArtifact(self.speech_id, self.turn_id, self.sequence, self.mime, self.byte_length)


def artifacts_after(
    turns: Iterable[HistoryTurn],
    cuts_by_turn: dict[str, list[Cut]],
    after_sequence: int = 0,
) -> list[ListedSpeech]:
    """Fire's speech list, worked out from history: every offered phrase after the cursor, in order.

    ``byte_length`` is 0: the bytes do not exist until a phrase is rendered, and the page
    does not read it. ``message_id``: the assistant message the phrase belongs to.
    """
    out: list[ListedSpeech] = []
    floor = turn_sequence_floor(after_sequence)
    for turn in turns:
        if turn.sequence < floor:
            continue
        for phrase in listed_phrases(turn, cuts_by_turn.get(turn.turn_id, ())):
            sequence = speech_sequence(turn.sequence, phrase.index)
            if sequence <= after_sequence:
                continue
            out.append(ListedSpeech(speech_id(turn.turn_id, phrase.index), turn.turn_id, sequence, SPEECH_MIME, 0,
                                    phrase.message))
    return out


# ── the store ───────────────────────────────────────────────────────────────


def _file_name(session_id: str) -> str:
    if _SAFE_NAME.match(session_id) and not session_id.startswith("."):
        return f"{session_id}.jsonl"
    return f"sha256-{hashlib.sha256(session_id.encode('utf-8')).hexdigest()[:32]}.jsonl"


def _line(cut: Cut) -> str:
    return json.dumps(
        {"t": cut.turn_id, "i": cut.index, "e": cut.end, "h": cut.hash, "v": cut.voice},
        ensure_ascii=False, separators=(",", ":"),
    ) + "\n"


def _parse(line: str) -> Cut | None:
    try:
        raw = json.loads(line)
    except ValueError:
        return None
    if not isinstance(raw, dict):
        return None
    turn_id, index, end, digest = raw.get("t"), raw.get("i"), raw.get("e"), raw.get("h")
    voice = raw.get("v")
    if not (isinstance(turn_id, str) and turn_id and isinstance(index, int) and 0 <= index < PHRASE_SLOTS
            and isinstance(end, int) and end >= 0 and isinstance(digest, str) and digest):
        return None
    return Cut(turn_id, index, end, digest, voice if isinstance(voice, str) else None)


class SpeechLog:
    """One per engine, shared by every door (like ``ChatVoices``)."""

    def __init__(self, state_root: Path | str | None = None, *, file_max: int = FILE_MAX_BYTES,
                 file_keep: int = FILE_KEEP_BYTES, folder_max: int = FOLDER_MAX_BYTES) -> None:
        if state_root is None:
            from voice.capabilities import DEFAULT_STATE_ROOT

            state_root = DEFAULT_STATE_ROOT
        self._dir = Path(state_root) / SPEECH_DIR
        self._file_max = file_max
        self._file_keep = min(file_keep, file_max)
        self._folder_max = folder_max
        self._lock = threading.Lock()
        #: session -> turnId -> index -> Cut, loaded on first use of a chat.
        self._chats: dict[str, dict[str, dict[int, Cut]]] = {}
        self._folder_bytes: int | None = None

    @property
    def directory(self) -> Path:
        return self._dir

    def _path(self, session_id: str) -> Path:
        return self._dir / _file_name(session_id)

    def _load(self, session_id: str) -> dict[str, dict[int, Cut]]:
        chat = self._chats.get(session_id)
        if chat is not None:
            return chat
        chat = {}
        path = self._path(session_id)
        try:
            lines = path.read_text(encoding="utf-8").splitlines()
        except FileNotFoundError:
            lines = []
        except OSError:
            logger.warning("speech log: %s is unreadable; replay of this chat splits afresh", path)
            lines = []
        bad = 0
        for line in lines:
            cut = _parse(line)
            if cut is None:
                bad += 1
                continue
            chat.setdefault(cut.turn_id, {}).setdefault(cut.index, cut)  # the first write wins
        if bad:
            logger.warning("speech log: %d unreadable line(s) in %s were skipped", bad, path.name)
        self._chats[session_id] = chat
        return chat

    def cuts(self, session_id: str) -> dict[str, list[Cut]]:
        """turnId -> its logged phrases, in index order."""
        with self._lock:
            chat = self._load(session_id)
            return {turn: [cuts[i] for i in sorted(cuts)] for turn, cuts in chat.items()}

    def cut(self, session_id: str, turn_id: str, index: int) -> Cut | None:
        with self._lock:
            return (self._load(session_id).get(turn_id) or {}).get(index)

    def turn_cuts(self, session_id: str, turn_id: str) -> list[Cut]:
        with self._lock:
            cuts = self._load(session_id).get(turn_id) or {}
            return [cuts[i] for i in sorted(cuts)]

    def record(self, session_id: str, cut: Cut) -> bool:
        """Log one phrase before it is rendered. Idempotent: the first record of a phrase wins."""
        if not session_id or not cut.turn_id or not (0 <= cut.index < PHRASE_SLOTS):
            return False
        line = _line(cut)
        with self._lock:
            chat = self._load(session_id)
            if cut.index in chat.get(cut.turn_id, {}):
                return False
            path = self._path(session_id)
            try:
                path.parent.mkdir(parents=True, exist_ok=True)
                with path.open("a", encoding="utf-8") as handle:
                    handle.write(line)
                size = path.stat().st_size
            except OSError:
                logger.exception("speech log: could not write %s; this phrase replays split afresh", path.name)
                return False
            chat.setdefault(cut.turn_id, {})[cut.index] = cut
            if self._folder_bytes is not None:
                self._folder_bytes += len(line.encode("utf-8"))
            if size > self._file_max:
                self._compact(session_id, path)
            self._bound_folder(keep=path)
            return True

    # ── bounds ─────────────────────────────────────────────────────────────

    def _compact(self, session_id: str, path: Path) -> None:
        """Rewrite one chat's file with its newest turns, under ``file_keep`` bytes."""
        chat = self._chats.get(session_id) or {}
        order = list(chat)  # insertion order = the order turns were first spoken
        kept: list[str] = []
        total = 0
        for turn_id in reversed(order):
            lines = [_line(chat[turn_id][i]) for i in sorted(chat[turn_id])]
            size = sum(len(line.encode("utf-8")) for line in lines)
            if kept and total + size > self._file_keep:
                break
            kept.append(turn_id)
            total += size
        kept_set = set(kept)
        dropped = [turn_id for turn_id in order if turn_id not in kept_set]
        tmp = path.with_name(path.name + ".tmp")
        with tmp.open("w", encoding="utf-8") as handle:
            for turn_id in reversed(kept):
                for i in sorted(chat[turn_id]):
                    handle.write(_line(chat[turn_id][i]))
        os.replace(tmp, path)
        for turn_id in dropped:
            chat.pop(turn_id, None)
        self._folder_bytes = None
        logger.info("speech log: compacted %s, dropped the %d oldest spoken turn(s)", path.name, len(dropped))

    def _bound_folder(self, *, keep: Path) -> None:
        if self._folder_bytes is None:
            self._folder_bytes = sum(p.stat().st_size for p in self._dir.glob("*.jsonl"))
        if self._folder_bytes <= self._folder_max:
            return
        files = sorted((p for p in self._dir.glob("*.jsonl") if p != keep), key=lambda p: p.stat().st_mtime)
        for victim in files:
            if self._folder_bytes <= self._folder_max:
                break
            size = victim.stat().st_size
            victim.unlink(missing_ok=True)
            self._folder_bytes -= size
            for session_id in [s for s in self._chats if self._path(s) == victim]:
                del self._chats[session_id]
            logger.info("speech log: folder over %d bytes; dropped %s (spoken least recently)", self._folder_max, victim.name)
