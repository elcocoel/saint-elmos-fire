"""A spoken turn carries the chips waiting in the composer .

Fire host module. Orca has no spoken turns, so this is the plan's own piece; the attachments
themselves are Orca's (store paths, sent by ``ChatLane.submit(…, attachments=)`` exactly as a typed turn sends them).

* The page says what a chat's composer holds: ``POST /api/chats/{chat}/attachments/stage {paths, pending, failed}``
  (``attachment_routes.py``) after every change, ``pending`` being how many are still uploading and ``failed`` how
  many didn't upload; while one is there, spoken words wait in the message box beside it.
* When this door commits a spoken turn into that chat, the voice pipeline takes the staged paths for it
  (``take``), waiting while uploads are still pending (bounded, as a typed send waits), and sends them with the words.
* After the send is admitted it calls ``consumed`` and tells the page ``attachments_consumed`` on the voice socket;
  the page clears those chips. A refused send leaves them staged and on screen.

One store per door (each door is its own ``create_app``), keyed by chat, so two doors' composers never mix.
"""

from __future__ import annotations

import asyncio
from dataclasses import dataclass, field

from fire_engine import attachments as att

# A typed send waits up to 120 s for its chat's uploads (useSwitchBoardVM); a spoken one waits the same.
PENDING_WAIT_S = 120.0


@dataclass
class _Staged:
    paths: list[str] = field(default_factory=list)
    pending: int = 0
    failed: int = 0
    changed: asyncio.Event = field(default_factory=asyncio.Event)


class StagedAttachments:
    """Per chat: the store paths a composer has waiting, and how many more are uploading."""

    def __init__(self) -> None:
        self._by_chat: dict[str, _Staged] = {}

    def _entry(self, chat: str) -> _Staged:
        entry = self._by_chat.get(chat)
        if entry is None:
            entry = self._by_chat[chat] = _Staged()
        return entry

    def stage(self, chat: str, paths: list[str], pending: int = 0, failed: int = 0) -> list[str]:
        """Replace ``chat``'s staged set (store paths only, in order, once each); returns what was kept."""
        kept: list[str] = []
        for path in paths:
            if isinstance(path, str) and att.is_store_path(path) and path not in kept:
                kept.append(path)
        entry = self._entry(chat)
        entry.paths, entry.pending = kept, max(0, int(pending or 0))
        entry.failed = max(0, int(failed or 0))
        entry.changed.set()
        entry.changed = asyncio.Event()
        return kept

    def staged(self, chat: str) -> tuple[list[str], int]:
        entry = self._by_chat.get(chat)
        return (list(entry.paths), entry.pending) if entry else ([], 0)

    def failed(self, chat: str) -> int:
        """How many of this chat's files didn't upload and are still in its composer."""
        entry = self._by_chat.get(chat)
        return entry.failed if entry else 0

    async def take(self, chat: str, *, wait_s: float = PENDING_WAIT_S) -> list[str]:
        """The paths to send with a spoken turn into ``chat``: once nothing is still uploading, or at the bound
        (then what has finished, and the voice leaves the words in the message box). They stay staged until
        ``consumed``."""
        loop = asyncio.get_running_loop()
        deadline = loop.time() + wait_s
        while True:
            entry = self._by_chat.get(chat)
            if entry is None or entry.pending <= 0:
                break
            left = deadline - loop.time()
            if left <= 0:
                break
            try:
                await asyncio.wait_for(entry.changed.wait(), timeout=left)
            except asyncio.TimeoutError:
                break
        return self.staged(chat)[0]

    def consumed(self, chat: str, paths: list[str]) -> None:
        """The turn carrying ``paths`` was admitted: they leave the staged set (anything staged since stays)."""
        entry = self._by_chat.get(chat)
        if entry is None:
            return
        entry.paths = [path for path in entry.paths if path not in paths]
