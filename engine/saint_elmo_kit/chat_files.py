"""For an app that keeps each chat in a file of its own: its files, last written first, a batch at a time (``chat_list.py``).

Only the names and times of the files are gone through, never kept but for the newest ``KEPT``; a file is read when its chat
is shown, or when it can have the words somebody looks for."""

from __future__ import annotations

import asyncio
from collections.abc import Callable, Iterable
from contextlib import suppress
import heapq
from itertools import islice
import os
from pathlib import Path
import threading
from time import monotonic

from saint_elmo_kit.chat_list import BATCH, LOOK_S, matches

#: How many files' names are in memory at a time.
KEPT = 1000
#: How many of the newest are looked in for words before the rest, which come in the disk's order for as long as there is time.
FIRST_LOOKED_IN = 10_000
#: How much of a file is looked at for words.
LOOKED_AT = 1024 * 1024


def listing(folder, wanted: Callable[[str], bool] = lambda name: True) -> Iterable[tuple[int, str]]:
    """The files right in one folder: when each was written, and its path. Links are passed over."""
    try:
        with os.scandir(folder) as entries:
            for entry in entries:
                try:
                    if wanted(entry.name) and entry.is_file(follow_symlinks=False):
                        yield entry.stat(follow_symlinks=False).st_mtime_ns, entry.path
                except OSError:
                    continue
    except OSError:
        return


class Disk:
    """Reading the app's files, off the event loop and one of a kind at a time. A disk that hangs holds one thread for each
    kind, however often it is asked again, and none that anything else in the connection needs, its end included."""

    def __init__(self) -> None:
        self._running: dict[str, asyncio.Future] = {}

    async def run(self, kind: str, work: Callable, *args, **which):
        while (busy := self._running.get(kind)) is not None and not busy.done():
            await asyncio.wait({busy})
        loop = asyncio.get_running_loop()
        self._running[kind] = answer = loop.create_future()
        answer.add_done_callback(lambda done: done.cancelled() or done.exception())  # nobody may be waiting any more

        def tell(set_, value) -> None:
            with suppress(RuntimeError):  # the connection has ended
                loop.call_soon_threadsafe(lambda: answer.done() or set_(value))

        def go() -> None:
            try:
                value = work(*args, **which)
            except BaseException as exc:  # noqa: BLE001 - it is the one who asked who hears of it
                tell(answer.set_exception, exc)
            else:
                tell(answer.set_result, value)

        threading.Thread(target=go, name=f"files-{kind}", daemon=True).start()
        return await asyncio.shield(answer)


class NewestFiles:
    """``walk()`` goes through all of the app's chat files (``listing``), in any order, off the event loop."""

    def __init__(self, walk: Callable[[], Iterable[tuple[int, str]]]) -> None:
        self.walk = walk
        self.disk = Disk()
        #: The names in memory: the newest ``KEPT`` below ``above`` (None: of all), and whether there are more under them.
        self.names: list[tuple[int, str]] = []
        self.above: tuple[int, str] | None = None
        self.more = False

    def _look(self, above):
        names = heapq.nlargest(KEPT, (one for one in self.walk() if above is None or one < above))
        self.names, self.above, self.more = names, above, len(names) == KEPT

    def _page(self, before, limit):
        if before is None or not self.names or self.above is not None and before > self.above:
            self._look(before)
        found = list(islice((one for one in self.names if before is None or one < before), limit))
        if len(found) < limit and self.more:
            self._look(before if not found else self.names[-1])
            found += self.names[:limit - len(found)]
        return found, found[-1] if len(found) == limit else None

    async def page(self, before=None, limit: int = BATCH) -> tuple[list[tuple[int, Path]], tuple[int, str] | None]:
        """The files written before the last one of the batch before, and where the next batch begins."""
        found, below = await self.disk.run("page", self._page, before, limit)
        return [(when, Path(path)) for when, path in found], below

    def _with(self, words, read, title, limit):
        until = monotonic() + LOOK_S - 0.5
        plain = [word.encode() for word in words.casefold().split() if word.isascii() and word.isalnum()]
        newest = heapq.nlargest(FIRST_LOOKED_IN, self.walk())
        found, first = [], {path for _, path in newest}

        def look(when, path):
            try:
                with open(path, "rb") as file:
                    start = file.read(LOOKED_AT).lower()
                if len(start) < LOOKED_AT and not all(word in start for word in plain):
                    return
                row = read(when, Path(path))
            except (OSError, ValueError):
                return
            if row is not None and matches(title(row), words):
                found.append((when, path, row))

        for when, path in newest:
            look(when, path)
            if len(found) >= limit or monotonic() > until:
                break
        else:
            for when, path in () if len(newest) < FIRST_LOOKED_IN else self.walk():
                if path not in first:
                    look(when, path)
                    if monotonic() > until:
                        break
        return [row for _, _, row in sorted(found, key=lambda one: one[:2], reverse=True)[:limit]]

    async def having(self, words: str, read: Callable, title: Callable[[object], str], limit: int) -> list:
        """What ``read(when, path)`` makes of the files whose ``title`` has the words, the newest first, as far as the time goes."""
        return await self.disk.run("words", self._with, words, read, title, limit)

    async def named(self, wanted: Callable[[str], bool]) -> tuple[int, Path] | None:
        """The newest file with such a name."""
        found = await self.disk.run("name", lambda: max((one for one in self.walk() if wanted(os.path.basename(one[1]))), default=None))
        return (found[0], Path(found[1])) if found else None


__all__ = ["Disk", "KEPT", "NewestFiles", "listing"]
