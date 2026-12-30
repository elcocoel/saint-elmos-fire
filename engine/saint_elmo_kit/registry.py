"""Fire's registry, from a bridge's side (contract.json → registry; schema/registry.schema.json).

``~/.fire/homes/`` (``SAINT_ELMO_HOMES`` overrides; tests always set it to a scratch folder) holds, per home,
``<id>.json`` (the agent wrote it) and ``<id>.live.json`` (the running bridge writes it and removes it on stop). The
folder is 0700 and the files 0600, owned by the user; the token lives only in the live file.
"""

from __future__ import annotations

import contextlib
import json
import os
import secrets
import tempfile
from datetime import datetime, timezone
from pathlib import Path

from saint_elmo_kit import kit_platform

#: macOS caps sun_path at 104 bytes, terminator included.
UNIX_PATH_MAX = 103
#: A live file says when it was written in whole seconds.
ROUNDING_S = 5


def homes_dir(env: dict | None = None) -> Path:
    env = os.environ if env is None else env
    raw = (env.get("SAINT_ELMO_HOMES") or "").strip()
    return Path(raw).expanduser() if raw else Path.home() / ".fire" / "homes"


def ensure_private_dir(path: Path) -> Path:
    path.mkdir(parents=True, exist_ok=True, mode=0o700)
    kit_platform.restrict_dir(path)
    return path


def private_problems(path: Path, *, folder: bool) -> list[str]:
    """Why a registry path isn't owner-only ([] when it is)."""
    try:
        info = path.stat()
    except FileNotFoundError:
        return [f"{path} is missing"]
    return kit_platform.owner_problems(path, info, folder=folder)


def new_token() -> str:
    """32 random bytes, hex: fresh at every bridge start."""
    return secrets.token_hex(32)


def now_iso() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def write_private_json(path: Path, value: dict) -> None:
    """Atomic, 0600 from the first byte."""
    ensure_private_dir(path.parent)
    write_private_text(path, json.dumps(value, indent=1) + "\n")


def write_private_text(path: Path, text: str) -> None:
    """Publish a complete file; restrict the temporary file before writing any contents."""
    fd, tmp = tempfile.mkstemp(prefix=f".{path.name}.", dir=str(path.parent))
    try:
        with os.fdopen(fd, "w", encoding="utf-8", newline="\n") as handle:
            kit_platform.restrict_new_file(tmp, handle.fileno())
            handle.write(text)
        os.replace(tmp, path)
    except BaseException:
        try:
            os.unlink(tmp)
        except FileNotFoundError:
            pass
        raise


@contextlib.contextmanager
def records_held(homes: Path):
    """The ownership records in this folder, for this process alone while it reads one, decides and writes it: a bridge
    that stops because its engine is gone, and an engine that takes a bridge over, each do that in here, so the second
    of two at once reads what the first one wrote. Yields False when another process is at it (nothing is waited for:
    ask again in a moment). It is the folder that is locked: no file to leave behind, and the system lets go of it when
    a process dies. A disk that knows no locks holds nobody up."""
    try:
        folder = os.open(homes, os.O_RDONLY)
    except OSError:
        yield True
        return
    try:
        held = True
        try:
            kit_platform.lock_exclusive(folder)
        except BlockingIOError:
            held = False
        except OSError:
            pass
        yield held
    finally:
        os.close(folder)


def entry_path(homes: Path, home_id: str) -> Path:
    return homes / f"{home_id}.json"


def live_path(homes: Path, home_id: str) -> Path:
    return homes / f"{home_id}.live.json"


def read_json(path: Path) -> dict | None:
    try:
        return json.loads(path.read_text())
    except (FileNotFoundError, json.JSONDecodeError):
        return None


def pid_alive(pid: int) -> bool:
    return kit_platform.pid_alive(pid)


def writer_alive(live: dict) -> bool:
    """Whether the bridge that wrote this live file still runs. A program that started after the file was written has only
    its number: the bridge was ended before it could remove the file. Without both times, the number alone decides."""
    pid = live.get("pid", 0)
    if not pid_alive(pid):
        return False
    try:
        written = datetime.fromisoformat(live["startedAt"])
    except (KeyError, TypeError, ValueError):
        return True
    started = kit_platform.pid_started(pid) if written.tzinfo else None
    return started is None or started <= written.timestamp() + ROUNDING_S


def clear_stale_live(homes: Path, home_id: str) -> bool:
    """A bridge removes its own stale live file when it starts. True when one was removed."""
    path = live_path(homes, home_id)
    live = read_json(path)
    if live is None:
        if path.exists():
            path.unlink()
            return True
        return False
    if not writer_alive(live) or live.get("pid") == os.getpid():
        path.unlink(missing_ok=True)
        return True
    return False


def socket_path_for(homes: Path, home_id: str) -> Path:
    """The bridge's unix socket: in the registry folder, or, when that path is too long for the OS, in a short
    owner-only folder of its own (the live file names it either way)."""
    candidate = homes / f"{home_id}.sock"
    if len(str(candidate).encode()) <= UNIX_PATH_MAX:
        return candidate
    base = Path(os.environ.get("TMPDIR") or "/tmp")
    folder = ensure_private_dir(base / f"fire-{os.getuid()}-{home_id}")
    candidate = folder / f"{home_id}.sock"
    if len(str(candidate).encode()) > UNIX_PATH_MAX:
        folder = ensure_private_dir(Path("/tmp") / f"fire-{os.getuid()}-{home_id}")
        candidate = folder / f"{home_id}.sock"
    return candidate


def write_live(homes: Path, home_id: str, *, url: str, token: str, home_version: str | None = None,
               bridge_version: str = "0.1.0") -> Path:
    path = live_path(homes, home_id)
    write_private_json(path, {"url": url, "token": token, "pid": os.getpid(), "startedAt": now_iso(),
                              "homeVersion": home_version, "bridgeVersion": bridge_version})
    return path


def remove_live(homes: Path, home_id: str) -> None:
    path = live_path(homes, home_id)
    live = read_json(path)
    if live is None or live.get("pid") == os.getpid():
        path.unlink(missing_ok=True)
