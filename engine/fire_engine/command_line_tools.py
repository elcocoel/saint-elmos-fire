"""Fire's shell registration and the connected apps' existing command paths."""
from __future__ import annotations

import asyncio
from hashlib import sha256
import json
import os
from pathlib import Path
import shlex
import shutil
import stat
import tempfile

from fastapi import FastAPI, HTTPException, Request

from fire_engine import acp_agents, connected_updates, desktop_platform

ROUTE = "/api/settings/command-line"
PROGRAMS = {"orca": "orca", "codex": "codex", "claude-code": "claude", "copilot": "copilot", "gemini": "gemini",
            "pi": "pi", "opencode": "opencode", "hermes": "hermes", "nod": "nod", "goose": "goose", "cursor": "grok"}
#: Found by their row of the ACP table: another vendor has a goose, an older program was called grok, and an app may keep its
#: command inside itself.
BY_ROW = {"copilot", "gemini", "opencode", "hermes", "goose", "cursor"}
#: Connected through the app itself: it can be on this machine with no command at all.
APPS = {"orca", "nod"}
PREFIX = "#!/bin/sh\n# Fire shell command\nexec "
SUFFIX = ' "$@"\n'


def _bundled_orca_cli() -> Path | None:
    """Orca's command inside its Mac app bundle (the bundle its own installer writes)."""
    from fire_engine.orca_keeper import CLI
    from fire_engine.orca_live import APP_ENV, APP_PATHS

    if override := os.environ.get(APP_ENV):
        bundles = (Path(override),)
    else:
        bundles = APP_PATHS
    return next((bundle / CLI for bundle in bundles if executable(bundle / CLI)), None)


def installed_path(app: str, command: str) -> Path | None:
    from fire_engine.connections import _which, find_agent, find_claude, find_codex

    # Where Orca keeps its command: inside its app bundle on the Mac; on PATH elsewhere.
    if app == "orca" and (bundled := desktop_platform.for_system(mac=_bundled_orca_cli, windows=None, linux=None)):
        return bundled()
    path = find_agent(app, login=False) if app in BY_ROW else _which(command, login=False)
    # Where Fire connects them from, inside ChatGPT's or Claude's own app or an editor, when no command is on the PATH.
    if not path and (inside := {"codex": find_codex, "claude-code": find_claude}.get(app)):
        path = inside(login=False)
    return Path(path).absolute() if path else None


def executable(path: Path | None) -> bool:
    return path is not None and path.is_file() and os.access(path, os.X_OK)


def read_launcher(path: Path) -> tuple[Path | None, tuple | None]:
    """Recognize only regular launchers authored by Fire, including ones needing repair."""
    try:
        info = path.lstat()
    except FileNotFoundError:
        return None, None
    identity = (info.st_dev, info.st_ino, info.st_mtime_ns, info.st_size, info.st_mode)
    if not stat.S_ISREG(info.st_mode) or info.st_size > 8192:
        return None, identity
    try:
        text = path.read_text(encoding="utf-8")
        if text.startswith(PREFIX) and text.endswith(SUFFIX):
            arguments = shlex.split(text[len(PREFIX):-len(SUFFIX)])
            if len(arguments) == 1 and Path(arguments[0]).is_absolute() and text == launcher_text(Path(arguments[0])):
                return Path(arguments[0]), identity
    except (OSError, ValueError):
        pass
    return None, identity


def launcher_text(source: Path) -> str:
    return PREFIX + shlex.quote(str(source)) + SUFFIX


def registration(home: Path, platform: str, app: str) -> dict:
    command = PROGRAMS[app] if app != "orca" or platform != "linux" else "orca-ide"
    source = installed_path(app, command)
    if app in BY_ROW and source:
        command = acp_agents.command_name(app, str(source))
    supported = platform in {"darwin", "linux"}
    target = home / ".local/bin" / command if supported else None
    previous, identity = read_launcher(target) if target else (None, None)
    # The app's own installer put its command there (Goose, Cursor, Hermes): it is the app's, and Fire leaves it alone.
    own = bool(target and not previous and executable(source) and source.resolve() == target.resolve())
    if target and source and source.resolve() == target.resolve():
        source = previous if previous != target else None
    if not executable(source):
        source = None
    on_path = shutil.which(command)
    native = on_path if on_path and Path(on_path).absolute() != target else None
    if previous:
        state = "registered" if previous == source and executable(target) else "repair"
    elif own:
        state = "registered"
    elif identity:
        state = "conflict"
    elif native:
        state = "registered" if not source or Path(native).resolve() == source.resolve() else "conflict"
    elif source:
        state = "missing" if supported else "unavailable"
    elif app in APPS and connected_updates.desktop_app(app):
        state = "unavailable"  # the app is here; it brings no command Fire could register
    else:
        state = "uninstalled"
    mutable = supported and bool(previous or source and state == "missing")
    can_register = bool(mutable and source and state in {"missing", "repair"})
    evidence = [app, state, str(target), identity, str(source), native]
    current_path = str(target) if target and (identity or not native and source) else native
    path_configured = bool(on_path and (not previous or native is None))
    skill_invocation = shlex.quote(str(source)) if source and supported else None
    if path_configured and state == "registered":
        skill_invocation = command
    return {
        "id": app, "name": connected_updates.sources()[app]["name"], "command": command, "state": state,
        "commandPath": current_path,
        "nativeCommandPath": native, "source": str(source) if source else None,
        "pathConfigured": path_configured,
        "mutable": mutable, "canRegister": can_register, "managed": previous is not None,
        "skillCommand": f"{skill_invocation} skills install orca-cli" if app == "orca" and skill_invocation else None,
        "revision": sha256(json.dumps(evidence).encode()).hexdigest(),
    }


def write_launcher(path: Path, source: Path, *, repair: bool) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    descriptor, temporary = tempfile.mkstemp(prefix=".fire-command-", dir=path.parent)
    try:
        with os.fdopen(descriptor, "w", encoding="utf-8") as file:
            file.write(launcher_text(source))
            file.flush()
            os.fchmod(file.fileno(), 0o700)
            os.fsync(file.fileno())
        if repair:
            os.replace(temporary, path)
        else:
            os.link(temporary, path)
    finally:
        Path(temporary).unlink(missing_ok=True)


def mount(app: FastAPI, *, home: Path | None = None, platform: str | None = None) -> None:
    home = home if home is not None else Path.home()
    platform = platform or desktop_platform.node_platform()
    lock = asyncio.Lock()

    def owner(request: Request) -> None:
        lane = getattr(app.state, "lane", None)
        if "authorization" in request.headers or getattr(lane, "allowed", None) is not None:
            raise HTTPException(403, "Open Command-line tools in Fire Settings.")

    @app.get(ROUTE)
    async def read(request: Request):
        owner(request)
        try:
            apps = await asyncio.to_thread(lambda: [registration(home, platform, ident) for ident in PROGRAMS])
        except OSError:
            raise HTTPException(503, "Command paths couldn’t be read.") from None
        return {"apps": apps, "platform": platform}

    @app.post(ROUTE)
    async def update(request: Request, body: dict):
        owner(request)
        if (set(body) != {"app", "action", "revision"} or not isinstance(body["app"], str)
                or body["app"] not in PROGRAMS or body["action"] not in ("register", "remove")):
            raise HTTPException(400, "Choose a shell command.")
        async with lock:
            def apply():
                row = registration(home, platform, body["app"])
                remove = body["action"] == "remove"
                if row["revision"] != body["revision"] or not (row["managed"] if remove else row["canRegister"]):
                    raise HTTPException(409, "The shell command changed. Refresh status.")
                path = Path(row["commandPath"])
                if remove:
                    path.unlink()
                else:
                    write_launcher(path, Path(row["source"]), repair=row["managed"])
                return registration(home, platform, body["app"])

            try:
                return await asyncio.to_thread(apply)
            except OSError:
                raise HTTPException(409, "The shell command couldn’t be changed.") from None
