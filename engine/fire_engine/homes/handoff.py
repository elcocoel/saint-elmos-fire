"""Restarts that leave the bridges running (§4's first step).

A bridge the engine starts is its own program in its own session, and it owns the agent, the turn, the queue and any
approval. A restart used to stop it because the engine's shutdown did. Now, for a restart the person asked for to
take an update ("restart for update", armed by the page or by the engine itself just before), the engine leaves its
bridges running, and the next engine takes them over, the way Orca's app leaves its terminal daemon running across an
update and adopts it again (stablyai/orca @ ccd4592, src/main/startup/main-process-quit.ts: disconnect, not shutdown).

What this module keeps:

- **The ownership record**, ``<homes>/<id>.owner.json``: the bridge's pid, its process group and start time (the
  proof, as Orca proves a provider group before it kills one), the engine that owns it, a fingerprint of its code, and
  the runtime it runs on (its Python environment, that environment's bootstrap stamp, the Python and the lock).
  Written when the engine starts a bridge; removed when the engine stops it; kept when it leaves it running. The next
  engine takes a bridge over only when its environment is unchanged; otherwise it stops it (the honest outcome).
  Who writes it: the engine it names, while that runs; once that is gone, the bridge (``stoppingAt``: its engine is gone
  and it stops) or the next engine (which takes it over), whichever holds the records first (``registry.records_held``).
  The other reads that and gives way: a bridge that stops isn't taken over, and one taken over doesn't stop.
- **Whether the bridges may stay** for this restart: never for an app update (the new app may start another release), and
  on a Mac only when the next release needs the same Python and the same packages. Every Mac release shares one Python environment (``engine/bootstrap``: ``rt/.venv``),
  and a release with another ``requirements.lock`` re-syncs it in place, under a bridge still running from it. On Windows
  and Linux each release keeps its own environment (``fire_engine/desktop_bootstrap.py``), so nothing changes under a bridge.
- **The code fingerprint** of a shipped bridge, so the next engine can tell a bridge on older code and swap it once
  it's idle (supervisor.py).

On Windows the shell ends the engine's whole process tree, so a shipped bridge starts outside it
(``desktop_platform.start_bridge``). An agent's own bridge there still ends with the engine, and has no record.

Nothing here starts, stops or signals a program: the supervisor does, after the proof here.
"""

from __future__ import annotations

import hashlib
import json
import logging
import os
import platform
import re
import sys
from datetime import datetime, timezone
from pathlib import Path

from saint_elmo_kit import registry

from fire_engine import worker_process

logger = logging.getLogger(__name__)

#: How long a "restart for update" stays armed: long enough for the shell to stop the engine (it does within moments
#: of the press; the 0.1.1 relauncher within a second), short enough that a restart that never happened doesn't turn
#: a later plain Quit into one that leaves the bridges running. The page also disarms it when the app refuses.
HANDOFF_S = 15.0
#: In the environment of every bridge the engine starts (saint_elmo_kit/host.py): the engine's pid and the bridge's
#: ownership record. A bridge whose engine is gone stops within seconds, a turn running or not, unless its record says
#: it was left running for the next engine ("leftRunningAt"), or its engine went while a hand-off was armed
#: ("handoffUntil").
ENGINE_ENV = "SAINT_ELMO_ENGINE_PID"
OWNER_ENV = "SAINT_ELMO_OWNER_FILE"
#: A bridge left running for the next engine stops itself with no client and no turn for this long, so bridges left for
#: an engine that never comes back don't run for ever.
ORPHAN_ENV = "SAINT_ELMO_ORPHAN_EXIT_S"  # read by the shared kit (saint_elmo_kit/host.py)
ORPHAN_EXIT_S = 900
#: The engine's own folder (the payload's engine/, or the repo's engine/ when run from source).
ENGINE_DIR = Path(__file__).resolve().parents[2]
#: The engine modules a shipped bridge imports (connections/acp/bridge.py, codex/native.py, claude-code/bridge.py).
SHARED_MODULES = ("__init__.py", "acp_home.py", "acp_client.py", "acp_agents.py", "cli_launch.py", "desktop_platform.py",
                  "store_watch.py")


def now_iso() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


# ── the proof: a process group and its leader's start time ────────────────────


#: probe()'s answer when a live process's group and start time couldn't be read (``ps`` failed or timed out): not
#: "gone". A record is never removed, and nothing is adopted or signalled, on this answer; the next tick looks again.
UNKNOWN = "unknown"


def probe(pid):
    """``{"pgid", "started"}`` of a live process, None when it's gone, or UNKNOWN when it's alive but couldn't be read.
    ``started`` is its start time (to the second from ``ps`` on a Mac, in boot ticks on Linux, as the system keeps it on
    Windows); with the group, it names one process, not a reused pid."""
    if not isinstance(pid, int) or isinstance(pid, bool) or pid <= 0 or not registry.pid_alive(pid):
        return None
    found = worker_process.group_and_start(pid)
    if found is not None:
        return found
    return UNKNOWN if registry.pid_alive(pid) else None


def identity(pid) -> dict | None:
    """The process's group and start time, or None when it's gone or couldn't be read."""
    found = probe(pid)
    return found if isinstance(found, dict) else None


def proven(record: dict | None) -> bool | None:
    """True: the record's bridge is still that process, leading its own group (it was started in its own session).
    False: it's gone, or another process has its pid. None: it's alive but couldn't be read; ask again later."""
    if not isinstance(record, dict):
        return False
    pid = record.get("pid")
    now = probe(pid)
    if now == UNKNOWN:
        return None
    return now is not None and now["pgid"] == record.get("pgid") == pid and now["started"] == record.get("started")


def other_engine_alive(record: dict) -> bool:
    """The engine the record names is still running and isn't this one (it still owns the bridge). Unreadable counts
    as alive: never take over a bridge an engine may still own."""
    engine = record.get("engine")
    if engine == os.getpid():
        return False
    now = probe(engine)
    return now == UNKNOWN or (now is not None and now["started"] == record.get("engineStarted"))


# ── the runtime a bridge runs on ──────────────────────────────────────────────

#: Written by engine/bootstrap (Mac) and fire_engine/desktop_bootstrap.py (Windows, Linux) once an environment is set up.
STAMP = ".fire-bootstrap"


def runtime_identity(engine_dir: Path = ENGINE_DIR) -> dict:
    """What a bridge this engine starts runs on: its Python environment's folder (every Mac release shares one), that
    environment's bootstrap stamp, the Python version and the release's requirements.lock."""
    environment = Path(sys.prefix).resolve()
    try:
        stamp = (environment / STAMP).read_text().strip()
    except OSError:
        stamp = None
    return {"environment": str(environment), "stamp": stamp, "python": platform.python_version(),
            "lock": _sha256(engine_dir / "requirements.lock")}


def runtime_changed(record: dict, engine_dir: Path = ENGINE_DIR) -> str | None:
    """Why the Python environment a recorded bridge runs on may have changed under it since it started, or None.
    A release with other packages sets the shared environment up again before its engine starts (its bootstrap
    rewrites the stamp), whichever path started it: the update that was checked, an app update, or a rollback."""
    then = record.get("runtime")
    if not isinstance(then, dict) or not then.get("environment"):
        return "Its runtime wasn't recorded."
    try:
        stamp = (Path(then["environment"]) / STAMP).read_text().strip()
    except OSError:
        stamp = None
    if stamp != then.get("stamp"):
        return "Its Python environment was set up again since it started."
    now = runtime_identity(engine_dir)
    if now["environment"] == then["environment"] and (now["python"], now["lock"]) != (then.get("python"), then.get("lock")):
        return "This release runs another Python or other packages in the same environment."
    return None


# ── the record ───────────────────────────────────────────────────────────────


def owner_path(homes_dir: Path, home_id: str) -> Path:
    # <id>.owner.json has a dot in its id part, so the watcher never reads it as an entry (supervisor._entries).
    return Path(homes_dir) / f"{home_id}.owner.json"


def read_owner(homes_dir: Path, home_id: str) -> dict | None:
    record = registry.read_json(owner_path(homes_dir, home_id))
    return record if isinstance(record, dict) else None


def write_owner(homes_dir: Path, home_id: str, record: dict) -> dict:
    me = identity(os.getpid()) or {}
    record = {**record, "engine": os.getpid(), "engineStarted": me.get("started")}
    registry.write_private_json(owner_path(homes_dir, home_id), record)
    return record


def release_folder(library) -> str | None:
    """The release folder (its ``engine/``) a shipped bridge runs from, resolved. The fingerprint above ignores it on
    purpose (the same code built elsewhere is the same code), but a bridge still runs from files in it, and
    Fire deletes its old versions (old_versions.py; never one a bridge's record names), so a bridge must run from the
    current release: one from another folder is swapped, whatever its code."""
    folder = getattr(library, "library_dir", None)
    return str(Path(folder).resolve().parent) if folder is not None else None


def record_start(homes_dir: Path, home_id: str, pid: int, code: str | None, folder: str | None = None) -> dict | None:
    """The ownership record of a bridge this engine just started. None when its proof can't be read (then the
    bridge is stopped by this engine at its shutdown, as before, and never left running)."""
    found = identity(pid)
    if found is None or found["pgid"] != pid:
        return None
    return write_owner(homes_dir, home_id, {"pid": pid, "pgid": found["pgid"], "started": found["started"],
                                            "code": code, "folder": folder, "runtime": runtime_identity(),
                                            "at": now_iso()})


def mark_handoff(homes_dir: Path, home_id: str, until: float | None) -> None:
    """A hand-off armed until ``until`` (seconds since the epoch), or disarmed (None), in a bridge's record: an engine
    the app has to kill before its shutdown ends still leaves that bridge to the next one."""
    record = read_owner(homes_dir, home_id)
    if record is None or record.get("engine") != os.getpid() or record.get("handoffUntil") == until:
        return
    kept = {key: value for key, value in record.items() if key != "handoffUntil"}
    registry.write_private_json(owner_path(homes_dir, home_id), kept if until is None else {**kept, "handoffUntil": until})


def remove_owner(homes_dir: Path, home_id: str, pid: int | None = None) -> None:
    """Remove the record (only the one naming ``pid``, when given: a newer bridge may own it since)."""
    path = owner_path(homes_dir, home_id)
    record = read_owner(homes_dir, home_id)
    if record is None or pid is None or record.get("pid") == pid:
        path.unlink(missing_ok=True)


# ── may the bridges stay for this restart? ────────────────────────────────────


def _sha256(path: Path) -> str | None:
    try:
        return hashlib.sha256(path.read_bytes()).hexdigest()
    except OSError:
        return None


def _bootstrap_python(bootstrap: Path) -> str | None:
    """The Python version a release's ``engine/bootstrap`` installs (its ``version=`` line)."""
    try:
        found = re.search(r"^version=([0-9][0-9.]*)\s*$", bootstrap.read_text(), re.M)
    except OSError:
        return None
    return found.group(1) if found else None


def bridges_stay(kind: str = "payload", env=os.environ, engine_dir: Path = ENGINE_DIR) -> tuple[bool, str]:
    """Whether a restart into the ready update leaves the engine's bridges running, and why, in words."""
    if kind == "frame":
        return False, "An app update may start another release, so the bridges stop with it."
    runtime = str(env.get("FIRE_RUNTIME") or "")
    if "/rt/environments" in runtime.replace(os.sep, "/"):  # environments-arm64 on Windows on ARM
        return True, "Each release keeps its own Python environment."
    data = env.get("FIRE_DIR")
    pending = Path(data) / "payload" / "pending" if data else None
    if pending is None or not (pending.exists() or pending.is_symlink()):
        return True, "The same release starts again."
    nxt = pending.resolve() / "engine"
    lock_now, lock_next = _sha256(engine_dir / "requirements.lock"), _sha256(nxt / "requirements.lock")
    if lock_now is None or lock_next is None or lock_now != lock_next:
        return False, "The update changes the app's Python packages, so the bridges stop with the restart."
    if _bootstrap_python(nxt / "bootstrap") != platform.python_version():
        return False, "The update changes the app's Python, so the bridges stop with the restart."
    return True, "The update keeps the same Python and packages."


# ── a shipped bridge's code ───────────────────────────────────────────────────


#: Bytecode files begin with a 16-byte header (magic, flags, the source's time and size or its hash): the code is after it.
PYC_HEADER = 16
CODE_SUFFIXES = (".py", ".pyc", ".json")


def code_digest(library, home_id: str, entry: dict | None) -> str | None:
    """A fingerprint of the code a shipped bridge runs with this engine's recipe: its folder, the kit, the engine
    modules bridges import, and the recipe's folder and environment. A release ships compiled code (apps/mac/scripts/
    compile-payload.py: every module a ``.pyc`` beside where its source was, the entry points two-line stubs), so the
    ``.pyc`` bodies count, not only the sources. None for an agent's own bridge (its agent's to change) or when there's
    no library."""
    entry = entry or {}
    if library is None or entry.get("library") != home_id or home_id not in library:
        return None
    bridge_dir = library.bridge(home_id).parent
    engine = Path(library.library_dir).parent
    kit = engine / "saint_elmo_kit"
    files = [p for p in sorted(bridge_dir.rglob("*")) if p.suffix in CODE_SUFFIXES and "__pycache__" not in p.parts]
    files += sorted(p for p in kit.iterdir() if p.suffix in (".py", ".pyc")) if kit.is_dir() else []
    shared = [engine / "fire_engine" / name for name in SHARED_MODULES]
    files += [path for module in shared for path in (module, module.with_suffix(".pyc")) if path.is_file()]
    digest = hashlib.sha256()
    for path in files:
        digest.update(path.relative_to(engine).as_posix().encode() + b"\0")
        try:
            body = path.read_bytes()
            digest.update(body[PYC_HEADER:] if path.suffix == ".pyc" else body)
        except OSError:
            digest.update(b"<unreadable>")
        digest.update(b"\0")
    recipe = entry.get("recipe") if isinstance(entry.get("recipe"), dict) else {}
    digest.update(json.dumps({"cwd": recipe.get("cwd"), "env": recipe.get("env")}, sort_keys=True).encode())
    return digest.hexdigest()


__all__ = ["ENGINE_ENV", "HANDOFF_S", "ORPHAN_ENV", "ORPHAN_EXIT_S", "OWNER_ENV", "UNKNOWN", "bridges_stay", "code_digest",
           "identity", "mark_handoff", "other_engine_alive", "owner_path", "probe", "proven", "read_owner", "record_start",
           "release_folder", "remove_owner", "runtime_changed", "runtime_identity", "write_owner"]
