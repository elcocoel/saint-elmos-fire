"""Native file notifications for a bridge's external store."""

import asyncio
import logging
import os
import select
import threading
from collections.abc import AsyncIterator, Callable
from contextlib import aclosing, suppress
from pathlib import Path

from watchfiles import Change, awatch

from fire_engine.desktop_platform import watch_visits_folders

REPAIR_S = 120.0
#: How long a snapshot waits for the watch, so that one reading does for both.
ATTACH_S = 1.0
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


def _walk(folders: list[Path], stop: threading.Event) -> None:
    """Look into every folder once. Attaching a recursive watch on Linux does the same, and holds up the whole program
    until it is through: after this it finds the folders in memory, however slow the disk is."""
    found = [str(folder) for folder in folders]
    while found and not stop.is_set():
        with suppress(OSError), os.scandir(found.pop()) as entries:
            found.extend(entry.path for entry in entries if entry.is_dir(follow_symlinks=False))


async def store_changes(folder: Path, *, accept: Callable[[Path], bool] = lambda _: True,
                        recursive: bool = True, inside: tuple[str, ...] | None = None) -> AsyncIterator[set[Path] | None]:
    """Yield a batch of paths. None calls for a snapshot at attach and after a watcher gap.

    ``inside``: the only subfolders of ``folder`` whose whole contents matter; of the rest, just what is directly in it.
    For an app's home folder, which can hold whole projects with everything they installed.

    An app can create its store after the bridge starts. Watch the nearest parent until
    the store exists. A watch that is slow to attach, or can't (Linux allows a user only so many),
    holds no snapshot up. Losing a file watch falls back to one slow read per retry.
    """
    folder = folder.resolve()
    parts = {folder / name for name in inside or ()}
    while True:
        anchor = folder
        while not anchor.is_dir() and anchor.parent != anchor:
            anchor = anchor.parent
        child = anchor / folder.relative_to(anchor).parts[0] if anchor != folder else None
        deep = [] if child is not None or not recursive else [anchor] if inside is None else sorted(filter(Path.is_dir, parts))

        def ours(path: Path) -> bool:
            return path.is_relative_to(folder) and accept(path)  # a link's own contents can come under another path

        def wanted(_, name: str) -> bool:
            path = Path(name)
            return path in (anchor, folder) or (path == child if child is not None else path in parts or ours(path))

        def watch(paths, whole):
            events = awatch(*paths, recursive=whole, watch_filter=wanted, debounce=120, step=45)
            watches.append(events)
            pending[asyncio.create_task(anext(events))] = events

        def another_store(kind, path) -> bool:
            if child is not None:
                return child.is_dir()
            return kind == Change.deleted and path in {folder, *parts} or path in parts and path not in deep and path.is_dir()

        watches, pending, told, stop = [], {}, False, threading.Event()
        walked = asyncio.create_task(asyncio.to_thread(_walk, deep if watch_visits_folders() else [], stop))
        try:
            await asyncio.wait({walked}, timeout=ATTACH_S)
            if not walked.done():
                told = True
                yield None
            await walked
            if anchor not in deep:
                watch([anchor], False)
            if deep:
                watch(deep, True)
            await asyncio.sleep(0)  # arm the filesystem watch before the caller takes its snapshot
            for task in pending:
                if task.done():  # watcher setup can fail synchronously
                    task.result()
            told = True
            yield None
            while True:
                done, _ = await asyncio.wait(pending, return_when=asyncio.FIRST_COMPLETED)
                batch = set()
                for task in done:
                    batch |= {(kind, Path(name)) for kind, name in task.result()}
                if any(another_store(kind, path) for kind, path in batch):
                    break
                for task in done:
                    events = pending.pop(task)
                    pending[asyncio.create_task(anext(events))] = events
                if paths := {path for _, path in batch if path not in (anchor, folder) and (child is not None or ours(path))}:
                    yield paths
        except (OSError, RuntimeError, StopAsyncIteration) as exc:
            logger.warning("Bridge file watch interrupted for %s: %s", folder, str(exc)[:200])
            if not told:
                yield None
            await asyncio.sleep(REPAIR_S)
        finally:
            stop.set()
            for task in (walked, *pending):
                task.cancel()
            await asyncio.gather(walked, *pending, return_exceptions=True)
            for events in watches:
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
