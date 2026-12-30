"""The read-only preview: this checkout's engine shows the user's real apps and changes nothing of theirs.

A development switch, never part of a shipped build: ``FIRE_READ_ONLY_PREVIEW=1`` on an engine that runs from a
checkout (an installed payload refuses to start with it). The engine then reads the user's real HOME, their running
Orca through its runtime RPC and the bridges their own Fire already runs; every change is refused with one line,
``Read-only preview``. Fire's own settings still save, into the preview's state folder only.

The refusal is layered, so a missed route can't write:

1. **Commands and routes** (``refused_request``, ``command_allowed``): every command whose effect isn't ``read`` is
   listed as unavailable and refused, except Fire's own settings; every other request that isn't a read is refused,
   except the routes that store Fire's own state. The voice, terminal and agent sockets are closed.
2. **Orca** (``orca_method_allowed``): only Orca RPC methods that read pass the one RPC client.
3. **Bridges** (``bridge_request_allowed``): only reads pass the one bridge client; no action is dispatched.
4. **The process itself** (``install_guard``): a Python audit hook refuses any file write outside the preview's own
   folders, any process start but a few read-only system tools, any signal but "are you there", and any SQLite
   database outside those folders (a read-only WAL reader still marks the -shm file). Every refusal is logged and kept
   in ``refusals``.
"""

from __future__ import annotations

import json
import logging
import os
import re
import sys
from pathlib import Path

logger = logging.getLogger(__name__)

ENV = "FIRE_READ_ONLY_PREVIEW"
MESSAGE = "Read-only preview"
#: Folders the preview may write (its state, its Fire folder, its temp folder): ``:``-separated, set by the launcher.
WRITABLE_ENV = "FIRE_READ_ONLY_WRITABLE"

refusals: list[str] = []


def requested() -> bool:
    return os.environ.get(ENV, "").strip() == "1"


def shipped() -> bool:
    """An installed payload or a shell-started engine: the switch is never honoured there."""
    from fire_engine.desktop_platform import programs_folder
    engine = Path(__file__).resolve().parents[1]
    return bool(os.environ.get("FIRE_SHELL_VERSION") or os.environ.get("FIRE_PAYLOAD_VERSION")
                or programs_folder("payload") in engine.parts)


def on() -> bool:
    return requested() and not shipped()


def check_start() -> None:
    """Called once at engine start: a shipped engine asked to run read-only doesn't start at all."""
    if requested() and shipped():
        raise SystemExit(f"{ENV} is for a development checkout only.")


def _caller() -> str:
    """The engine line that asked (the first frame outside this module and the standard library)."""
    frame = sys._getframe(2)
    while frame is not None:
        name = frame.f_code.co_filename
        if "fire_engine" in name and not name.endswith("preview_mode.py") or "saint_elmo_kit" in name:
            return f"{Path(name).name}:{frame.f_lineno}"
        frame = frame.f_back
    return "?"


def _refuse(what: str) -> None:
    line = f"{MESSAGE}: refused {what} (from {_caller()})"
    refusals.append(what)
    del refusals[:-500]
    logger.warning(line)


# ── 1. commands and routes ──────────────────────────────────────────────────────────────────────────────────────────

#: Fire's own settings commands: they store in Fire's state folder (the guard keeps them there).
FIRE_COMMANDS = frozenset({"settings.rail.setVisibility", "settings.mcp.update", "settings.shortcuts.update"})


def command_allowed(entry: dict) -> bool:
    return entry.get("effect") == "read" or entry.get("name") in FIRE_COMMANDS


READS = frozenset({"GET", "HEAD", "OPTIONS"})
#: Requests that change only Fire's own state (its layouts, themes, roles, hidden chats, its own settings files), or
#: that read with a POST body. Everything else that isn't a read is refused.
FIRE_ROUTES = [re.compile(pattern) for pattern in (
    r"/api/commands", r"/api/lease", r"/api/consent", r"/api/chats/select", r"/api/close-ask(/clear)?",
    r"/api/layouts/[^/]+(/error)?", r"/api/themes/[^/]+", r"/api/roles(/forget)?", r"/api/first-run/language",
    r"/api/chats/[^/]+/(hide|show)", r"/api/chats/[^/]+/attachments/stage", r"/api/settings/session-search(/refresh|/query)?", r"/api/settings/workspaces",
    r"/api/settings/open-in", r"/api/notifications", r"/api/world/streams/[^/]+", r"/api/orca/world-calls/[^/]+",
    r"/api/orca/world-stream/[^/]+",
    r"/api/usage/refresh", r"/api/orca/live/chats",
)]
#: Sockets that only push views to the page; the voice, terminal, agent-surface and notification sockets are closed.
READ_SOCKETS = frozenset({"/api/companion-projection", "/ws/view-changes", "/api/missions/events", "/api/streams"})


def refused_request(scope: dict) -> bool:
    path = scope.get("path") or ""
    if scope["type"] == "websocket":
        return path not in READ_SOCKETS
    if scope["type"] != "http" or scope.get("method") in READS:
        return False
    return not any(pattern.fullmatch(path) for pattern in FIRE_ROUTES)


class Gate:
    """ASGI wrapper: a refused request answers ``{"ok": false, "error": "Read-only preview"}`` with 403."""

    def __init__(self, app) -> None:
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] in ("http", "websocket") and refused_request(scope):
            _refuse(f"{scope.get('method', 'WEBSOCKET')} {scope.get('path')}")
            if scope["type"] == "websocket":
                await receive()
                await send({"type": "websocket.close", "code": 1008, "reason": MESSAGE})
                return
            body = json.dumps({"ok": False, "code": "read_only_preview", "error": MESSAGE, "message": MESSAGE}).encode()
            await send({"type": "http.response.start", "status": 403,
                        "headers": [(b"content-type", b"application/json"), (b"content-length", str(len(body)).encode())]})
            await send({"type": "http.response.body", "body": body})
            return
        await self.app(scope, receive, send)


# ── 2. Orca ─────────────────────────────────────────────────────────────────────────────────────────────────────────

_ORCA_READ = re.compile(
    r"(list\w*|get\w*|read\w*|show|status|\w+Status|history|search\w*|subscribe\w*|unsubscribe|watch|platform"
    r"|catalogList|agents|commands|options|item|modelCatalog|accountUsage|runs|diff|repoSlug|repoUpstream|prChecks"
    r"|prCheckDetails|prComments|issueDetail|workItemDetails|jobTrace|baseRefDefault|gitAvailable|hooks|sparsePresets"
    r"|searchRefs|sessionAddress|partyLocation|forBranch|teamMembers|limit|resolveSessionTitles|initialize"
    r"|continuationContext|conversationOutline|summary|plan\w*|hooksCheck|\w+Show|\w+List|\w+Read)")
#: Reads in name only: Orca's orchestration inbox and check mark messages as read.
_ORCA_WRITES = frozenset({"orchestration.check", "orchestration.inbox", "aiVault.setSearchEnabled"})


def orca_method_allowed(method: str) -> bool:
    if method in _ORCA_WRITES:
        return False
    return _ORCA_READ.fullmatch(method.rsplit(".", 1)[-1]) is not None


def refuse_orca(method: str) -> None:
    _refuse(f"Orca {method}")


# ── 3. bridges ──────────────────────────────────────────────────────────────────────────────────────────────────────

_BRIDGE_READS = frozenset({"initialize", "reconnect", "subscribe", "listSessions", "fetchTurns", "resourceRead",
                           "x-saint-elmo/world", "x-saint-elmo/sessionTree", "x-saint-elmo/where", "x-saint-elmo/toolDetail",
                           "x-saint-elmo/accountUsage", "x-saint-elmo/closed", "x-saint-elmo/crew", "x-saint-elmo/outline",
                           "x-saint-elmo/handoffContext"})
_BRIDGE_READ_OPERATIONS = frozenset({"read", "list", "detail", "page", "output", "preview"})


def bridge_request_allowed(method: str, params: dict | None) -> bool:
    if (params or {}).get("probeMcp"):
        return False  # Codex starts its MCP servers to list their tools
    operation = (params or {}).get("operation")
    if operation is not None:
        return isinstance(operation, str) and operation in _BRIDGE_READ_OPERATIONS
    return method in _BRIDGE_READS


def refuse_bridge(method: str) -> None:
    _refuse(f"bridge {method}")


# ── 4. the process ──────────────────────────────────────────────────────────────────────────────────────────────────

#: Read-only system tools the engine asks (process lists, sockets, memory, the login shell's PATH, git with no locks).
TOOLS = frozenset({"ps", "lsof", "sysctl", "ifconfig", "scutil", "zsh", "bash", "sh", "git", "sw_vers", "uname",
                   "defaults", "mdfind", "plutil", "id", "dscl", "which"})
_WRITE_FLAGS = os.O_WRONLY | os.O_RDWR | os.O_CREAT | os.O_TRUNC | os.O_APPEND
_ROOTS: tuple[str, ...] = ()
#: An app's own settings reader (Gemini's Node, Hermes's launcher and Python: fire_engine/preview_settings.py). It may
#: start only with its HOME and its working folder inside the preview's folders, never with the user's home.
_READERS: set[str] = set()


def allow_reader(path) -> None:
    text = os.fsdecode(path)
    _READERS.update({text, os.path.realpath(text)})


def _reader(program, cwd, env) -> bool:
    if not isinstance(program, (str, bytes, os.PathLike)) or not isinstance(env, dict):
        return False
    text = os.fsdecode(program)
    if text not in _READERS and os.path.realpath(text) not in _READERS:
        return False
    home = env.get("HOME") or env.get(b"HOME")
    return bool(home) and _inside(os.fsdecode(home)) and cwd is not None and _inside(cwd)


def _folder_of(dir_fd) -> str | None:
    """The folder an open directory descriptor names (macOS F_GETPATH; elsewhere /proc or /dev/fd)."""
    try:
        import fcntl
        if hasattr(fcntl, "F_GETPATH"):
            return os.fsdecode(fcntl.fcntl(dir_fd, fcntl.F_GETPATH, bytes(1024))).rstrip("\0")
        return os.readlink(f"/proc/self/fd/{dir_fd}")
    except (OSError, ValueError, TypeError):
        return None


def _inside(path, dir_fd=None) -> bool:
    if isinstance(path, int):
        return True  # a file descriptor the process already holds
    try:
        text = os.fsdecode(path)
    except TypeError:
        return False
    if text in ("/dev/null", "/dev/tty") or text.startswith("/dev/fd/"):
        return True
    if isinstance(dir_fd, int) and not os.path.isabs(text):
        folder = _folder_of(dir_fd)
        if folder is None:
            return False
        text = os.path.join(folder, text)
    real = os.path.realpath(os.path.abspath(text))
    return any(real == root or real.startswith(root + os.sep) for root in _ROOTS)


def _writes(mode, flags) -> bool:
    if isinstance(mode, str) and any(c in mode for c in "wax+"):
        return True
    return isinstance(flags, int) and flags & _WRITE_FLAGS != 0


def _hook(event: str, args: tuple) -> None:
    if event == "open":
        path, mode, flags = (tuple(args) + (None, None, None))[:3]
        if path is not None and _writes(mode, flags) and not _inside(path):
            _refuse(f"writing {os.fsdecode(path) if not isinstance(path, int) else path}")
            raise PermissionError(MESSAGE)
    elif event in ("os.remove", "os.rmdir", "os.mkdir", "os.chmod", "os.chown", "os.utime", "os.truncate",
                   "shutil.rmtree", "os.chflags", "os.lchflags", "os.setxattr", "os.removexattr"):
        dir_fd = args[-1] if len(args) > 1 and event in ("os.remove", "os.rmdir", "os.mkdir", "os.chmod", "os.chown", "os.utime") else None
        if args and not _inside(args[0], dir_fd if isinstance(dir_fd, int) else None):
            _refuse(f"{event} {args[0]}")
            raise PermissionError(MESSAGE)
    elif event in ("os.rename", "os.symlink", "os.link", "shutil.copyfile", "shutil.copytree", "shutil.move"):
        src_fd, dst_fd = (args[2], args[3]) if event == "os.rename" and len(args) > 3 else (None, None)
        if len(args) > 1 and not _inside(args[1], dst_fd) or args and event in ("os.rename", "shutil.move") and not _inside(args[0], src_fd):
            _refuse(f"{event} {args[:2]}")
            raise PermissionError(MESSAGE)
    elif event == "subprocess.Popen":
        executable, argv = args[0], args[1]
        program = executable or (argv[0] if isinstance(argv, (list, tuple)) and argv else argv)
        name = os.path.basename(os.fsdecode(program)) if isinstance(program, (str, bytes, os.PathLike)) else ""
        if name not in TOOLS and not _reader(program, args[2] if len(args) > 2 else None, args[3] if len(args) > 3 else None):
            _refuse(f"starting {name or program!r}")
            raise PermissionError(MESSAGE)
    elif event in ("os.system", "os.posix_spawn", "os.spawn", "os.exec", "os.fork", "os.forkpty", "os.startfile",
                   "webbrowser.open"):
        _refuse(f"{event} {args[:1]}")
        raise PermissionError(MESSAGE)
    elif event in ("os.kill", "os.killpg"):
        pid, sig = args[0], args[1]
        if sig != 0 and pid != os.getpid():
            _refuse(f"{event} {pid} {sig}")
            raise PermissionError(MESSAGE)
    elif event == "sqlite3.connect":
        # Any database outside the preview's folders, even read-only: a WAL reader writes its marks into the -shm file.
        database = os.fsdecode(args[0]) if args and isinstance(args[0], (str, bytes, os.PathLike)) else ""
        if database in ("", ":memory:"):
            return
        query = database.split("?", 1)[1].split("&") if "?" in database else []
        if "mode=ro" in query and "immutable=1" in query:
            return  # read-only and immutable: no lock, no -shm, no journal; SQLite writes nothing
        location = database.removeprefix("file://").removeprefix("file:").split("?", 1)[0]
        if not _inside(location):
            _refuse(f"opening database {location}")
            raise PermissionError(MESSAGE)


def install_guard() -> None:
    """Once, before anything else starts: from here on this process can only write into the preview's folders."""
    global _ROOTS
    if not on() or _ROOTS:
        return
    roots = [entry for entry in (os.environ.get(WRITABLE_ENV) or "").split(":") if entry.strip()]
    if not roots:
        raise SystemExit(f"{ENV} needs {WRITABLE_ENV}: the folders the preview may write.")
    _ROOTS = tuple(os.path.realpath(os.path.abspath(os.path.expanduser(root))) for root in roots)
    sys.addaudithook(_hook)
    logger.warning("%s: writes only under %s", MESSAGE, ", ".join(_ROOTS))


__all__ = ["ENV", "MESSAGE", "Gate", "bridge_request_allowed", "check_start", "command_allowed", "install_guard",
           "on", "orca_method_allowed", "refusals", "refused_request"]
