"""Native file notifications for a bridge's external store."""

import asyncio
import logging
import os
import select
from collections.abc import AsyncIterator, Callable
from contextlib import aclosing, suppress
from pathlib import Path

from watchfiles import Change, awatch

REPAIR_S = 120.0
logger = logging.getLogger(__name__)


class OpenFileChanges:
    """On macOS, notice writes to a file that another process keeps open, such as a SQLite WAL."""

    def __init__(self, changed: Callable[[set[Path]], None]):
        self.changed = changed
        self.loop = asyncio.get_running_loop()
        self.queue = None
        self.files: dict[Path, int] = {}
        if hasattr(select, "kqueue"):
            with suppress(OSError, NotImplementedError):
                queue = select.kqueue()
                try:
                    self.loop.add_reader(queue.fileno(), self._ready)
                except BaseException:
                    queue.close()
                    raise
                self.queue = queue

    def follow(self, paths: set[Path]) -> None:
        if self.queue is None:
            return
        for path in self.files.keys() - paths:
            os.close(self.files.pop(path))
        for path in paths - self.files.keys():
            with suppress(OSError):
                fd = os.open(path, getattr(os, "O_EVTONLY", os.O_RDONLY))
                try:
                    self.queue.control([select.kevent(fd, filter=select.KQ_FILTER_VNODE,
                                                       flags=select.KQ_EV_ADD | select.KQ_EV_CLEAR,
                                                       fflags=select.KQ_NOTE_WRITE | select.KQ_NOTE_EXTEND |
                                                       select.KQ_NOTE_DELETE | select.KQ_NOTE_RENAME)], 0)
                except OSError:
                    os.close(fd)
                else:
                    self.files[path] = fd

    def _ready(self) -> None:
        events = self.queue.control(None, len(self.files) or 1, 0)
        by_fd = {fd: path for path, fd in self.files.items()}
        changed = set()
        for event in events:
            if path := by_fd.get(event.ident):
                changed.add(path)
                if event.fflags & (select.KQ_NOTE_DELETE | select.KQ_NOTE_RENAME):
                    if (fd := self.files.pop(path, None)) is not None:
                        os.close(fd)
        if changed:
            self.changed(changed)

    def close(self) -> None:
        self.follow(set())
        if self.queue is not None:
            self.loop.remove_reader(self.queue.fileno())
            self.queue.close()


async def store_changes(folder: Path, *, accept: Callable[[Path], bool] = lambda _: True,
                        recursive: bool = True) -> AsyncIterator[set[Path] | None]:
    """Yield a batch of paths. None calls for a snapshot at attach and after a watcher gap.

    An app can create its store after the bridge starts. Watch the nearest parent until
    the store exists. Losing a file watch falls back to one slow read per retry.
    """
    folder = folder.resolve()
    while True:
        anchor = folder
        while not anchor.is_dir() and anchor.parent != anchor:
            anchor = anchor.parent
        child = anchor / folder.relative_to(anchor).parts[0] if anchor != folder else None

        def wanted(_, name: str) -> bool:
            path = Path(name)
            return path in (anchor, folder) or (path == child if child is not None else accept(path))

        events = awatch(anchor, recursive=recursive and child is None, watch_filter=wanted, debounce=120, step=45)
        pending = asyncio.create_task(anext(events))
        try:
            await asyncio.sleep(0)  # arm the filesystem watch before the caller takes its snapshot
            if pending.done():  # watcher setup can fail synchronously
                pending.result()
            yield None
            while True:
                batch = await pending
                if (child is not None and child.is_dir()) or any(
                    kind == Change.deleted and Path(name) in (anchor, folder) for kind, name in batch
                ):
                    break
                pending = asyncio.create_task(anext(events))
                if paths := {Path(name) for _, name in batch if Path(name) not in (anchor, folder)}:
                    yield paths
        except (OSError, RuntimeError, StopAsyncIteration):
            logger.warning("Bridge file watch interrupted for %s", folder)
            await asyncio.sleep(REPAIR_S)
            yield None
        finally:
            if not pending.done():
                pending.cancel()
                await asyncio.gather(pending, return_exceptions=True)
            await events.aclose()


async def file_changes(path: Path) -> AsyncIterator[None]:
    """Signal attach and changes to a named file, including writes through a held-open descriptor."""
    path = path.resolve()
    ready = asyncio.Event()
    changed = asyncio.Event()
    descriptor = OpenFileChanges(lambda _: changed.set())

    def reattach():
        # An atomic save can replace this inode before its descriptor reports the rename.
        descriptor.follow(set())
        descriptor.follow({path})

    async def directory():
        async with aclosing(store_changes(path.parent, accept=lambda candidate: candidate == path,
                                          recursive=False)) as changes:
            async for _ in changes:
                reattach()
                if ready.is_set():
                    changed.set()
                else:
                    ready.set()

    reattach()
    watcher = asyncio.create_task(directory())
    try:
        await ready.wait()
        yield
        while True:
            await changed.wait()
            # Merge the directory and descriptor's notifications for one save.
            await asyncio.sleep(0.045)
            changed.clear()
            yield
    finally:
        watcher.cancel()
        descriptor.close()
        await asyncio.gather(watcher, return_exceptions=True)
