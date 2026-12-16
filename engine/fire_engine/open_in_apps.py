"""Fire’s app launcher. A confirmed launch names one enabled entry by saved revision."""
from __future__ import annotations

import asyncio
from hashlib import sha256
import json
from pathlib import Path
import re
from threading import Lock

from fastapi import FastAPI, HTTPException, Request

from fire_engine import desktop_platform
from fire_engine.desktop_platform import command_arguments
from fire_engine.worker_process import group_options
from saint_elmo_kit.registry import write_private_text

ROUTE = "/api/settings/open-in"
LIMIT = 8
DEFAULT = [{"id": "vscode", "label": "VS Code", "command": "code", "enabled": True}]


def system_presets() -> list[dict]:
    """This machine's own apps the page offers to add beside the editors: the Mac's Finder and Terminal."""
    return desktop_platform.for_system(mac=[{"id": "finder", "label": "Finder", "command": "open -a Finder"},
                                            {"id": "terminal", "label": "Terminal", "command": "open -a Terminal"}],
                                       windows=[], linux=[])


def validate_apps(value) -> list[dict]:
    if not isinstance(value, list) or len(value) > LIMIT:
        raise ValueError(f"Choose up to {LIMIT} apps.")
    apps, seen = [], set()
    for row in value:
        if not isinstance(row, dict) or set(row) != {"id", "label", "command", "enabled"}:
            raise ValueError("Enter an app name and command.")
        ident, label, command, enabled = (row[key] for key in ("id", "label", "command", "enabled"))
        if not isinstance(ident, str) or not re.fullmatch(r"[a-zA-Z0-9_-]{1,64}", ident) or ident in seen:
            raise ValueError("Each app needs its own ID.")
        if (not isinstance(label, str) or not 0 < len(label.strip()) <= 80 or not isinstance(command, str)
                or not 0 < len(command.strip()) <= 1024 or type(enabled) is not bool
                or any(ord(char) < 32 for char in label + command)):
            raise ValueError("Enter an app name and command.")
        command = command.strip()
        try:
            arguments = command_arguments(command)
        except ValueError:
            raise ValueError("Check the command’s quotes.") from None
        if not arguments or not arguments[0].strip():
            raise ValueError("Enter a terminal command.")
        seen.add(ident)
        apps.append({"id": ident, "label": label.strip(), "command": command, "enabled": enabled})
    return apps


def native_apps(value) -> list[dict] | None:
    """Orca persists the enabled entries and omits disabled ones."""
    if not isinstance(value, list):
        return None
    return [{key: row[key] for key in ("id", "label", "command")}
            for row in value[:LIMIT] if isinstance(row, dict)
            and all(isinstance(row.get(key), str) for key in ("id", "label", "command"))]


class Preferences:
    def __init__(self, root: Path):
        self.path = root / "open-in-apps.json"
        self.lock = Lock()

    def read(self) -> dict:
        try:
            apps = validate_apps(json.loads(self.path.read_text(encoding="utf-8")))
        except FileNotFoundError:
            apps = DEFAULT
        return self.snapshot(apps)

    @staticmethod
    def snapshot(apps: list[dict]) -> dict:
        revision = sha256(json.dumps(apps, sort_keys=True).encode()).hexdigest()
        return {"apps": apps, "revision": revision, "presets": system_presets()}

    def replace(self, revision: str, apps: list[dict]) -> dict:
        with self.lock:
            if self.read()["revision"] != revision:
                raise HTTPException(409, "Open In Apps changed. Reopen Settings.")
            self.path.parent.mkdir(parents=True, exist_ok=True)
            write_private_text(self.path, json.dumps(apps, indent=2) + "\n")
            return self.read()


async def launch_command(args: list[str]) -> None:
    from fire_engine.desktop_platform import refuse_opening
    refuse_opening("an app")  # a scratch world or a test opens nothing on the screen (FIRE_NO_OPEN)
    proc = await asyncio.create_subprocess_exec(*args, **group_options(session=True), stdin=asyncio.subprocess.DEVNULL,
                                               stdout=asyncio.subprocess.DEVNULL, stderr=asyncio.subprocess.DEVNULL)
    try:
        result = await asyncio.wait_for(proc.wait(), 0.5)
    except asyncio.TimeoutError:
        return  # Long-lived GUI processes keep running outside the request.
    if result != 0:
        raise OSError("The command exited unsuccessfully.")


async def resolved_path(app, path: str, workspace: str | None) -> Path:
    from fire_engine import file_discovery, orca_world

    if workspace is None:
        candidate = Path(path)
        if not candidate.is_absolute():
            raise HTTPException(400, "Choose a local file or folder.")
        return candidate.resolve()
    from fire_engine import world_files

    lane = app.state.lane
    if (path and not file_discovery.safe_relative(path)) or not await world_files._permitted(lane, workspace):
        raise HTTPException(400, "Choose a file in this workspace.")
    try:
        result, _ = await orca_world.call(orca_world.rpc_for(app), "worktree.show", {
            "worktree": world_files._selector(workspace), "matchFolderWorkspaces": True,
        })
        worktree = result["worktree"]
        host = (worktree.get("identity") or {}).get("executionHostId") or worktree.get("hostId")
        root = Path(worktree["path"])
        if not root.is_absolute():
            raise ValueError("Workspace path is relative.")
        root = root.resolve()
    except (KeyError, TypeError, ValueError, orca_world.CallFailed):
        raise HTTPException(404, "Workspace unavailable.") from None
    if host != "local":
        raise HTTPException(409, "This workspace is on another host.")
    candidate = (root / path).resolve()
    if not candidate.is_relative_to(root):
        raise HTTPException(400, "Choose a file in this workspace.")
    return candidate


def mount(app: FastAPI, root: Path, *, run=launch_command) -> None:
    preferences = Preferences(root)

    def owner(request: Request) -> None:
        if "authorization" in request.headers or getattr(app.state.lane, "allowed", None) is not None:
            raise HTTPException(403, "Open In Apps requires the owner’s session.")

    @app.get(ROUTE)
    async def read(request: Request):
        owner(request)
        try:
            return await asyncio.to_thread(preferences.read)
        except (OSError, ValueError):
            raise HTTPException(503, "Open In Apps is unavailable.") from None

    @app.put(ROUTE)
    async def update(request: Request, body: dict):
        owner(request)
        if set(body) != {"revision", "apps"} or not isinstance(body["revision"], str):
            raise HTTPException(400, "Choose which apps to save.")
        try:
            apps = validate_apps(body["apps"])
        except ValueError as exc:
            raise HTTPException(400, str(exc)) from None
        try:
            return await asyncio.to_thread(preferences.replace, body["revision"], apps)
        except (OSError, ValueError):
            raise HTTPException(503, "Apps couldn’t be saved.") from None

    @app.post(ROUTE + "/launch")
    async def launch(request: Request, body: dict):
        owner(request)
        workspace = body.get("workspace")
        if (set(body) - {"app", "revision", "path", "workspace"}
                or any(not isinstance(body.get(key), str) for key in ("app", "revision", "path"))
                or len(body["path"]) > 8192 or "\0" in body["path"]
                or workspace is not None and (not isinstance(workspace, str) or not workspace)):
            raise HTTPException(400, "Choose an app and a file or folder.")
        try:
            target = await resolved_path(app, body["path"], workspace)
        except (OSError, RuntimeError, ValueError):
            raise HTTPException(400, "Choose a local file or folder.") from None
        if not target.is_file() and not target.is_dir():
            raise HTTPException(404, "This file or folder is unavailable.")
        saved = await read(request)
        if saved["revision"] != body["revision"]:
            raise HTTPException(409, "Open In Apps changed. Choose the app again.")
        item = next((row for row in saved["apps"] if row["id"] == body["app"] and row["enabled"]), None)
        if item is None:
            raise HTTPException(404, "This app is disabled or removed.")
        try:
            await run([*command_arguments(item["command"]), str(target)])
        except (OSError, ValueError):
            raise HTTPException(422, f"Couldn’t open in {item['label']}.") from None
        return {"ok": True}
