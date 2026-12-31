"""The kit's platform layer: what differs between Windows and POSIX for a bridge, in one place. The kit stands alone
(no fire_engine), so it keeps its own; fire_engine/desktop_platform.py asks this one where they overlap. Windows' access
lists live in windows_registry.py."""
from __future__ import annotations

import contextlib
import os
import stat
import sys
import time
from pathlib import Path


def unix_sockets() -> bool:
    """Whether a bridge here listens on a socket file (POSIX); on Windows it listens on loopback TCP."""
    return os.name != "nt"


def own_leaders() -> tuple[int, ...]:
    """The pids the engine that started this bridge may know it by: its group's leader (POSIX); on Windows itself, or the
    virtual environment's python.exe, which only starts the real Python and waits for it."""
    return (os.getpid(), os.getppid()) if os.name == "nt" else (os.getpgrp(),)


def stop_own_group(leader: int | None) -> None:
    """Stop as Fire stops this bridge, with what it started: SIGTERM to the whole group, SIGKILL after 3 s; on Windows
    its tree at once. ``leader`` None: this process alone, which leads no group."""
    if os.name == "nt":
        import psutil
        for child in psutil.Process().children(recursive=True):
            with contextlib.suppress(psutil.Error):
                child.kill()
        os._exit(0)
    import signal
    import threading
    stop = (lambda sent: os.killpg(leader, sent)) if leader else (lambda sent: os.kill(os.getpid(), sent))
    kill = threading.Timer(3, stop, (signal.SIGKILL,))
    kill.daemon = True  # gone with a bridge that stops in time
    kill.start()
    stop(signal.SIGTERM)


def ask_to_stop() -> None:
    """End this bridge as a SIGTERM does: it stops what it started itself. Windows has no such signal: its tree ends."""
    if os.name == "nt":
        stop_own_group(None)
    import signal
    os.kill(os.getpid(), signal.SIGTERM)


def replace(source: str, target: Path) -> None:
    """``os.replace``, waiting a moment for a reader to let go of ``target``: Windows refuses until then."""
    for _ in range(50 if os.name == "nt" else 0):
        try:
            return os.replace(source, target)
        except PermissionError:
            time.sleep(0.02)
    os.replace(source, target)


@contextlib.contextmanager
def folder_to_lock(folder: Path):
    """What ``lock_exclusive`` holds for a whole folder: the folder itself; on Windows, which locks no folder, a file in
    it."""
    if os.name == "nt":
        with open(folder / ".lock", "ab") as handle:
            yield handle
        return
    fd = os.open(folder, os.O_RDONLY)
    try:
        yield fd
    finally:
        os.close(fd)


def restrict_dir(path: Path) -> None:
    """Owner-only folder: an access list for the user alone on Windows, mode 0700 elsewhere."""
    if os.name == "nt":
        from saint_elmo_kit.windows_registry import protect
        protect(path, True)
    else:
        os.chmod(path, 0o700)


def restrict_new_file(path: str, fd: int) -> None:
    """Owner-only file, before anything is written to it: an access list on Windows, mode 0600 elsewhere."""
    if os.name == "nt":
        from saint_elmo_kit.windows_registry import protect
        protect(path, False)
    else:
        os.fchmod(fd, 0o600)


def owner_problems(path: Path, info: os.stat_result, *, folder: bool) -> list[str]:
    """Why an existing path isn't the user's alone ([] when it is): its access list on Windows, owner and mode
    elsewhere."""
    if os.name == "nt":
        from saint_elmo_kit.windows_registry import problems
        return problems(path)
    found = []
    if info.st_uid != os.getuid():
        found.append(f"{path} is owned by uid {info.st_uid}, not the user")
    mode = stat.S_IMODE(info.st_mode)
    want = 0o700 if folder else 0o600
    if mode & 0o077:
        found.append(f"{path} is {oct(mode)}; it must be {oct(want)} (no access for others)")
    return found


def pid_alive(pid: int) -> bool:
    if os.name == "nt":
        import psutil
        return isinstance(pid, int) and pid > 0 and psutil.pid_exists(pid)
    try:
        os.kill(int(pid), 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True  # alive, but not ours: the engine refuses it on its owner check
    except (TypeError, ValueError):
        return False
    return not _ended(pid)


def pid_started(pid: int) -> float | None:
    """When a process started, in seconds since 1970, as the system wrote it down then. None where that can't be read, and
    on Linux: it counts from the machine's start, so a clock put right since (a woken virtual machine) moves it, and a
    bridge that runs would look younger than its own file."""
    try:
        if os.name == "nt":
            import psutil
            return psutil.Process(pid).create_time()
        if sys.platform == "darwin":
            return _mac_started(pid)
    except Exception:  # noqa: BLE001 - gone since, not ours to read, or no psutil
        pass
    return None


def _mac_started(pid: int) -> float | None:
    """The kernel's own entry for the process (sysctl kern.proc.pid): it begins with its start time."""
    import ctypes
    name = (ctypes.c_int * 4)(1, 14, 1, pid)  # CTL_KERN, KERN_PROC, KERN_PROC_PID
    entry, size = (ctypes.c_int64 * 128)(), ctypes.c_size_t(1024)
    if ctypes.CDLL(None).sysctl(name, 4, entry, ctypes.byref(size), None, ctypes.c_size_t(0)) or not size.value:
        return None
    return float(entry[0]) or None


def _ended(pid) -> bool:
    """Linux: a process that has ended, whose parent hasn't collected it yet. It still answers a signal, for ever under a
    parent that never collects it (a container's first program). The Mac's own launchd always does."""
    try:
        stat = Path(f"/proc/{int(pid)}/stat").read_text()
    except (OSError, UnicodeDecodeError):
        return False
    return stat[stat.rfind(")") + 2:][:1] in ("Z", "X")


def lock_exclusive(handle) -> None:
    """Hold an open file (or, on POSIX, a folder's descriptor) as this process's alone, without waiting: BlockingIOError when another process holds it (msvcrt's
    byte lock on Windows, flock elsewhere). The lock goes with the file's close."""
    if os.name == "nt":
        import msvcrt
        handle.seek(0)
        try:
            msvcrt.locking(handle.fileno(), msvcrt.LK_NBLCK, 1)
        except PermissionError as exc:  # its answer when another holds the byte
            raise BlockingIOError(exc.errno, exc.strerror) from exc
    else:
        import fcntl
        fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
