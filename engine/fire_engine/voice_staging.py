"""A spoken turn carries the chips waiting in the composer .

Fire host module. Orca has no spoken turns, so this is the plan's own piece; the attachments
themselves are Orca's (store paths, sent by ``ChatLane.submit(…, attachments=)`` exactly as a typed turn sends them).

* The page says what a chat's composer holds: ``POST /api/chats/{chat}/attachments/stage {paths, pending, failed, page}``
  (``attachment_routes.py``) after every change, ``pending`` being how many are still uploading and ``failed`` how
  many didn't upload; while one is there, spoken words wait in the message box beside it.
* When a door commits a spoken turn into that chat, the voice pipeline takes the staged paths for it
  (``take``), waiting while that door's uploads are still pending (bounded, as a typed send waits), and sends them with
  the words.
* After the send is admitted it calls ``consumed`` and tells the page ``attachments_consumed`` on the voice socket;
  the page clears those chips. A refused send leaves them staged and on screen.

One set of boxes per engine (``Boxes``), and each door's view of it (``StagedAttachments``). A spoken turn takes what
waits in any box of its chat: the door that hears the words is often not the one whose box holds the picture (the mic
lease passes back to the computer while the phone's page is behind its photo picker, and a message it is hearing stays
with it). Each page's box is its own (``page``), so an iPad's empty box leaves an iPhone's picture alone. A box whose
picture went with words heard elsewhere is told so (``gone``) each time it says it still holds it.
What is still uploading or failed holds only the words its own door hears.

The line to a device can drop while its file uploads (signal lost, a locked phone). Its page sends the file again by itself
once it is back, so words that wait for it wait on while no page of their door is there, and the wait's bound counts again
from its return. The voice connects anew meanwhile, and more may be said: a door's spoken turns into a chat go one after
another (``in_turn``), so the first words take the file, once, and the later ones follow them.
"""

from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator, Callable
from contextlib import asynccontextmanager
from dataclasses import dataclass, field

from fire_engine import attachments as att

# How often a wait asks whether its door's page is back.
AWAY_POLL_S = 1.0
# A typed send waits up to 120 s for its chat's uploads (useSwitchBoardVM); a spoken one waits the same.
PENDING_WAIT_S = 120.0


@dataclass
class _Uploads:
    """What a door's pages last said is not stored yet, for one chat."""

    pending: int = 0
    failed: int = 0
    changed: asyncio.Event = field(default_factory=asyncio.Event)


@dataclass
class _Box:
    """One page's message box for one chat: what waits in it, and what it still shows that has been sent."""

    paths: list[str] = field(default_factory=list)
    gone: set[str] = field(default_factory=set)


class Boxes:
    """Every message box of the engine's pages. ``on_gone(door)``: a box of that door's holds what has been sent."""

    def __init__(self, on_gone: Callable[[str], None] | None = None) -> None:
        self.by_chat: dict[str, dict[tuple[str, str], _Box]] = {}  # chat -> (door, page) -> box
        self.on_gone = on_gone


class StagedAttachments:
    """One door's view, per chat: the store paths waiting, and how many more its own pages are uploading."""

    def __init__(self, boxes: Boxes | None = None, door: str = "fire",
                 here: Callable[[], bool] = lambda: True) -> None:
        self.boxes = boxes if boxes is not None else Boxes()
        self.door = door
        self.here = here  # is a page of this door connected?
        self._turns: dict[str, asyncio.Lock] = {}
        self._uploads: dict[str, _Uploads] = {}

    def stage(self, chat: str, paths: list, pending: int = 0, failed: int = 0, *, page: str = "",
              stored: Callable[[str], bool] = att.is_store_path) -> list[str]:
        """Replace what ``page``'s composer holds for ``chat``. Only stored files count (the send refuses the rest);
        order kept."""
        kept: list[str] = []
        for path in paths:
            if isinstance(path, str) and stored(path) and path not in kept:
                kept.append(path)
        boxes = self.boxes.by_chat.setdefault(chat, {})
        box = boxes.setdefault((self.door, page), _Box())
        box.gone &= set(kept)  # the box let go of the rest: put back in it later (a rewind), one goes again
        box.paths = [path for path in kept if path not in box.gone]
        if not box.paths and not box.gone:
            del boxes[(self.door, page)]
            if not boxes:
                del self.boxes.by_chat[chat]
        uploads = self._uploads.setdefault(chat, _Uploads())
        uploads.pending, uploads.failed = max(0, int(pending or 0)), max(0, int(failed or 0))
        uploads.changed.set()
        uploads.changed = asyncio.Event()
        return list(box.paths)

    def gone(self, chat: str, page: str = "") -> list[str]:
        """What ``page``'s box still shows and a spoken turn has carried."""
        box = self.boxes.by_chat.get(chat, {}).get((self.door, page))
        return sorted(box.gone) if box else []

    def staged(self, chat: str) -> tuple[list[str], int]:
        """The paths waiting in any box of this chat, this door's first, and how many this door still uploads."""
        boxes = self.boxes.by_chat.get(chat, {})
        paths = [path for (door, _), box in sorted(boxes.items(), key=lambda item: item[0][0] != self.door)
                 for path in box.paths]
        uploads = self._uploads.get(chat)
        return list(dict.fromkeys(paths)), uploads.pending if uploads else 0

    def failed(self, chat: str) -> int:
        """How many of this chat's files didn't upload and are still in its composer."""
        uploads = self._uploads.get(chat)
        return uploads.failed if uploads else 0

    @asynccontextmanager
    async def in_turn(self, chat: str) -> AsyncIterator[None]:
        """One spoken turn into ``chat`` at a time, in the order they were spoken: from its wait for the files to its
        send."""
        async with self._turns.setdefault(chat, asyncio.Lock()):
            yield

    async def take(self, chat: str, *, wait_s: float = PENDING_WAIT_S) -> list[str]:
        """The paths to send with a spoken turn into ``chat``: once nothing is still uploading, or at the bound, which
        counts only while a page of this door is here
        (then what has finished, and the voice leaves the words in the message box). They stay staged until
        ``consumed``."""
        loop = asyncio.get_running_loop()
        deadline = loop.time() + wait_s
        while True:
            uploads = self._uploads.get(chat)
            if uploads is None or uploads.pending <= 0:
                break
            if not self.here():
                deadline = loop.time() + wait_s
            left = deadline - loop.time()
            if left <= 0:
                break
            try:
                await asyncio.wait_for(uploads.changed.wait(), timeout=min(left, AWAY_POLL_S))
            except asyncio.TimeoutError:
                continue
        return self.staged(chat)[0]

    def consumed(self, chat: str, paths: list[str]) -> None:
        """The turn carrying ``paths`` was admitted: they leave every box (anything staged since stays)."""
        told = set()
        for (door, _), box in self.boxes.by_chat.get(chat, {}).items():
            taken = {path for path in box.paths if path in paths}
            if taken:
                box.paths = [path for path in box.paths if path not in taken]
                box.gone |= taken
                told.add(door)
        if self.boxes.on_gone is not None:
            for door in told:
                self.boxes.on_gone(door)
