"""The kit's platform layer: what differs between Windows and POSIX for a bridge, in one place. The kit stands alone
(no fire_engine), so it keeps its own; fire_engine/desktop_platform.py asks this one where they overlap. Windows' access
lists live in windows_registry.py."""
from __future__ import annotations

import os
import stat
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
    return True


def lock_exclusive(handle) -> None:
    """Hold an open file as this process's alone, without waiting: OSError when another process holds it (msvcrt's
    byte lock on Windows, flock elsewhere). The lock goes with the file's close."""
    if os.name == "nt":
        import msvcrt
        handle.seek(0)
        msvcrt.locking(handle.fileno(), msvcrt.LK_NBLCK, 1)
    else:
        import fcntl
        fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
