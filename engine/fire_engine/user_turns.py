"""The chats the user talks in (HUD v1): Fire's own record of the user's turns.

The HUD's chat list shows the chats the user uses, most recent first, and leaves out the chats a coordinator started
for its workers (Orca's record of who started a chat: ``fire_engine/crew.py``) unless the user has talked in them.
Orca can't tell those apart by their messages: a coordinator's dispatch arrives in its worker's chat as a user message.
Fire can: every message the user sends, typed or spoken, goes out through the lane (``ChatLane.submit`` and
``submit_to``), and the lane marks it here.

* ``state/user_turns.json`` (``$FIRE_STATE``) holds one time per chat, in milliseconds: the user's last message there.
  Nothing else: not the words, not the door.
* A message Orca refused is not marked. The chats the user creates in Fire are marked by their first message.
* Messages the user types in Orca's own window are not seen here; such a chat is ordered by its last activity.

    GET /api/user-turns   {ok, chats: {sessionId: lastAtMs}}
"""

from __future__ import annotations

import json
import logging
import os
import tempfile
import threading
import time
from collections.abc import Callable
from pathlib import Path

logger = logging.getLogger(__name__)

STATE_FILE = "user_turns.json"
VERSION = 1
#: A safety bound: the chats talked in least recently go first.
MAX_CHATS = 5_000


class UserTurns:
    """One per engine, shared by every door: sessionId -> the user's last message there (ms), written whole on every
    change."""

    def __init__(self, state_root: Path | str | None = None, *, clock: Callable[[], float] = time.time) -> None:
        if state_root is None:
            from voice.capabilities import DEFAULT_STATE_ROOT

            state_root = DEFAULT_STATE_ROOT
        self.path = Path(state_root) / STATE_FILE
        self._clock = clock
        self._lock = threading.Lock()
        self._chats: dict[str, int] | None = None

    def _load(self) -> dict[str, int]:
        if self._chats is None:
            chats: dict[str, int] = {}
            try:
                saved = json.loads(self.path.read_text())
                for session_id, at in (saved.get("chats") or {}).items():
                    if isinstance(session_id, str) and session_id and isinstance(at, int) and not isinstance(at, bool):
                        chats[session_id] = at
            except FileNotFoundError:
                pass
            except (OSError, ValueError, AttributeError) as exc:
                logger.warning("user turns: %s unreadable, starting empty: %s", self.path, exc)
            self._chats = chats
        return self._chats

    def _save(self, chats: dict[str, int]) -> None:
        payload = json.dumps({"version": VERSION, "chats": chats}, indent=2, sort_keys=True)
        self.path.parent.mkdir(parents=True, exist_ok=True)
        handle, temp = tempfile.mkstemp(prefix=".user_turns.", suffix=".tmp", dir=self.path.parent)
        try:
            with os.fdopen(handle, "w") as out:
                out.write(payload + "\n")
            os.replace(temp, self.path)
        except BaseException:
            Path(temp).unlink(missing_ok=True)
            raise

    def mark(self, session_id: str | None) -> None:
        """The user sent a message into this chat now."""
        if not session_id:
            return
        with self._lock:
            chats = self._load()
            chats[session_id] = int(self._clock() * 1000)
            if len(chats) > MAX_CHATS:
                for stale, _ in sorted(chats.items(), key=lambda row: row[1])[: len(chats) - MAX_CHATS]:
                    del chats[stale]
            try:
                self._save(chats)
            except OSError as exc:
                logger.warning("user turns: could not write %s: %s", self.path, exc)

    def read(self) -> dict[str, int]:
        with self._lock:
            return dict(self._load())


def mount(app, turns: UserTurns) -> None:
    @app.get("/api/user-turns")
    async def user_turns():
        """The chats the user has talked in from Fire, each with the time of their last message there (ms)."""
        return {"ok": True, "chats": turns.read()}


__all__ = ["UserTurns", "mount"]
