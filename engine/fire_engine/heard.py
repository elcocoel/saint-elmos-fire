"""Unheard replies (audio replay R2): Fire's "Audio queued — select to play", for every app's chats.

Fire keeps one conversation audible, the one in view. Live speech for another conversation is
admitted and waits; its row gets a dot, "Audio queued — select to play", and the speech plays
the moment that conversation is selected. Fire only
queues audio for a conversation whose voice session is live.

Here the engine keeps that fact, once for every door:

* A chat is **unheard** when Orca says it is ``done`` (its turn finished), the turn finished
  after the chat was last heard, it finished while a voice session was open in some door (Fire
  queued audio only then), and the chat is not in view in any door.
* Another app's list doesn't say when a turn finished (its row goes back to idle, and its time moves with a new title
  too), so the engine notes the moment it sees such a chat stop working (``home_changed``), and that is its finish.
* **Heard** is set when the chat is selected or left (it was in view), and while it is in view
  (a reply that finishes in view is heard as it is spoken). A chat first seen by this log counts
  as heard up to the moment the log was created (``since``), so old replies never light up.
* ``heard.json`` in the speech folder holds one time per chat (milliseconds), nothing else. The
  voice-open intervals and those finishes live in memory: after a restart, only replies finished since a voice
  session opened again can be unheard.
"""

from __future__ import annotations

import json
import logging
import os
import threading
import time
from pathlib import Path

from fire_engine.speech_log import SPEECH_DIR

logger = logging.getLogger(__name__)

HEARD_FILE = "heard.json"
#: Voice-open intervals kept in memory (a safety bound; one per voice session).
MAX_INTERVALS = 1_000
#: The per-chat times kept on disk (a safety bound; the chats heard least recently go first).
MAX_CHATS = 10_000


def _now_ms() -> int:
    return int(time.time() * 1000)


class HeardMarks:
    """One per engine (like ``SpeechLog``)."""

    def __init__(self, state_root: Path | str | None = None, *, clock=_now_ms) -> None:
        if state_root is None:
            from voice.capabilities import DEFAULT_STATE_ROOT

            state_root = DEFAULT_STATE_ROOT
        self._path = Path(state_root) / SPEECH_DIR / HEARD_FILE
        self._clock = clock
        self._lock = threading.Lock()
        self._lanes: list = []
        self._open = 0
        self._intervals: list[list] = []  # [start ms, end ms or None], oldest first
        self._finished: dict[str, int] = {}  # another app's chat -> when it was seen to stop working
        self._since, self._chats = self._load()

    # ── persistence ────────────────────────────────────────────────────────

    def _load(self) -> tuple[int, dict[str, int]]:
        try:
            raw = json.loads(self._path.read_text())
        except FileNotFoundError:
            raw = None
        except (OSError, ValueError):
            logger.warning("heard marks: %s is unreadable; starting again from now", self._path)
            raw = None
        if isinstance(raw, dict) and isinstance(raw.get("since"), int):
            chats = raw.get("chats") if isinstance(raw.get("chats"), dict) else {}
            return raw["since"], {str(k): v for k, v in chats.items() if isinstance(v, int)}
        since = self._clock()
        self._save_raw(since, {})
        return since, {}

    def _save_raw(self, since: int, chats: dict[str, int]) -> None:
        try:
            self._path.parent.mkdir(parents=True, exist_ok=True)
            tmp = self._path.with_name(self._path.name + ".tmp")
            tmp.write_text(json.dumps({"since": since, "chats": chats}, sort_keys=True))
            os.replace(tmp, self._path)
        except OSError:
            logger.exception("heard marks: could not write %s", self._path)

    def _save(self) -> None:
        if len(self._chats) > MAX_CHATS:
            for session_id, _ in sorted(self._chats.items(), key=lambda kv: kv[1])[: len(self._chats) - MAX_CHATS]:
                del self._chats[session_id]
        self._save_raw(self._since, dict(self._chats))

    # ── what the doors tell it ─────────────────────────────────────────────

    def watch(self, lane) -> None:
        """A door's lane: the chat it has selected is in view."""
        self._lanes.append(lane)

    def viewing(self) -> set[str]:
        return {chat.session_id for lane in self._lanes
                if (chat := getattr(lane, "viewing", getattr(lane, "selected", None))) is not None}

    def voice_opened(self) -> None:
        with self._lock:
            self._open += 1
            if self._open == 1:
                self._intervals.append([self._clock(), None])
                del self._intervals[:-MAX_INTERVALS]

    def voice_closed(self) -> None:
        with self._lock:
            self._open = max(0, self._open - 1)
            if self._open == 0 and self._intervals and self._intervals[-1][1] is None:
                self._intervals[-1][1] = self._clock()

    @property
    def voice_open(self) -> bool:
        return self._open > 0

    def home_changed(self, home: str, session: str, before: dict, summary: dict, _revision: str = "") -> None:
        """Another app's chat changed in its list (``Homes.summary_listeners``): did it stop working?"""
        from fire_engine.homes.supervisor import BUSY, chat_id, tree_state

        if tree_state(before)[0] in BUSY and tree_state(summary)[0] not in BUSY:
            session_id = chat_id(home, session)
            self._finished.pop(session_id, None)  # newest last, so the bound drops the oldest
            self._finished[session_id] = self._clock()
            while len(self._finished) > MAX_CHATS:
                del self._finished[next(iter(self._finished))]

    def heard(self, *session_ids: str | None) -> None:
        """These chats were in view now: every reply they have finished is heard."""
        now = self._clock()
        with self._lock:
            changed = False
            for session_id in session_ids:
                if session_id and self._chats.get(session_id, 0) < now:
                    self._chats[session_id] = now
                    changed = True
            if changed:
                self._save()

    # ── what it answers ────────────────────────────────────────────────────

    def _voice_open_at(self, at: int) -> bool:
        return any(start <= at and (end is None or at <= end) for start, end in self._intervals)

    def unheard(self, session_id: str, finished_at, *, done: bool = True) -> bool:
        """Did this chat finish a reply, while voice was on, that nobody has heard?"""
        if not done or session_id in self.viewing():
            return False
        return self.pending(session_id, finished_at)

    def pending(self, session_id: str, finished_at) -> bool:
        """A reply finished after the chat was last heard, while voice was on (in view or not)."""
        if not isinstance(finished_at, (int, float)):
            return False
        heard_at = max(self._chats.get(session_id, 0), self._since)
        return finished_at > heard_at and self._voice_open_at(int(finished_at))

    def annotate(self, tree: dict, home: str = "orca") -> dict:
        """Set ``unheard`` on every open chat row of one app's tree in the panel (closed chats get none)."""
        # A reply that finished in view was heard as it came. Another app's: only when there is one, so a frame with
        # many apps' lists writes nothing.
        self.heard(*(chat for chat in self.viewing()
                     if home == "orca" or self._finished.get(chat, 0) > self._chats.get(chat, 0)))

        def walk(node) -> None:
            if isinstance(node, dict):
                for chat in node.get("chats") or []:
                    if isinstance(chat, dict) and chat.get("sessionId"):
                        session_id, state = str(chat["sessionId"]), chat.get("state")
                        finished, done = (chat.get("lastActiveAt"), state == "done") if home == "orca" else (
                            self._finished.get(session_id), state in ("done", "idle"))
                        chat["unheard"] = self.unheard(session_id, finished, done=done)
                for key in ("projects", "workspaces", "children"):
                    for child in node.get(key) or []:
                        walk(child)

        walk(tree)
        return tree
