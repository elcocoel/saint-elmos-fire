"""The kit's platform layer: what differs between Windows and POSIX for a bridge, in one place. The kit stands alone
(no fire_engine), so it keeps its own; fire_engine/desktop_platform.py asks this one where they overlap. Windows' access
lists live in windows_registry.py."""
from __future__ import annotations

import os
import stat
import sys
from pathlib import Path


def unix_sockets() -> bool:
    """Whether a bridge here listens on a socket file (POSIX); on Windows it listens on loopback TCP."""
    return os.name != "nt"


def process_groups() -> bool:
    """Whether a bridge here can lead its own session and outlive the engine that started it (POSIX). On Windows the
    engine's job ends its whole tree."""
    return os.name != "nt"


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
    """Hold an open file (or, on POSIX, a folder's descriptor) as this process's alone, without waiting: OSError when another process holds it (msvcrt's
    byte lock on Windows, flock elsewhere). The lock goes with the file's close."""
    if os.name == "nt":
        import msvcrt
        handle.seek(0)
        msvcrt.locking(handle.fileno(), msvcrt.LK_NBLCK, 1)
    else:
        import fcntl
        fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
