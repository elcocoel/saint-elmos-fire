"""Wait for a detached process to leave without taking ownership of it."""
from __future__ import annotations

import asyncio
from contextlib import contextmanager
import os
import select


@contextmanager
def exit_notification(pid: int):
    """An event where the OS can notify us about this PID, or None on list-only platforms."""
    loop = asyncio.get_running_loop()
    exited = asyncio.Event()
    watcher, fd = None, None
    subscribed = False
    try:
        try:
            if hasattr(os, "pidfd_open"):
                fd = os.pidfd_open(pid)
            elif hasattr(select, "kqueue"):
                watcher = select.kqueue()
                watcher.control([select.kevent(pid, filter=select.KQ_FILTER_PROC,
                                               flags=select.KQ_EV_ADD | select.KQ_EV_ONESHOT,
                                               fflags=select.KQ_NOTE_EXIT)], 0)
                fd = watcher.fileno()
            if fd is not None:
                def ready():
                    exited.set()
                    loop.remove_reader(fd)
                loop.add_reader(fd, ready)
                subscribed = True
        except ProcessLookupError:
            exited.set()
        except (OSError, NotImplementedError):
            pass  # this runner can only check a PID
        yield exited if subscribed or exited.is_set() else None
    finally:
        if subscribed:
            loop.remove_reader(fd)
        if watcher is not None:
            watcher.close()
        elif fd is not None:
            os.close(fd)
