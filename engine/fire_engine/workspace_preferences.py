"""Fire's workspace defaults applied when it creates and displays worktrees."""
from __future__ import annotations

from hashlib import sha256
import json
from pathlib import Path, PurePosixPath, PureWindowsPath
import re
from threading import RLock

from fastapi import Request
from fastapi.responses import JSONResponse
from saint_elmo_kit.registry import write_private_json

from fire_engine.home_sections import orca_profile_documents
from fire_engine.orca_rpc import runtime_json_path


PATH = "/api/settings/workspaces"
BUILT_INS = {"claude", "gsd"}
DIRECTIONS = ("show", "hide")
_LOCK = RLock()


def _source(candidate: object) -> tuple[str, str, str]:
    if not isinstance(candidate, dict):
        raise ValueError("Choose a worktree source.")
    key, raw = candidate.get("id"), candidate.get("rootPath")
    if not isinstance(key, str) or not re.fullmatch(r"[A-Za-z0-9_-]{1,128}", key):
        raise ValueError("Choose a worktree source.")
    if not isinstance(raw, str) or not 0 < len(raw.strip()) <= 4096 or "\0" in raw:
        raise ValueError("Enter an absolute folder path.")
    path = raw.strip()
    windows = PureWindowsPath(path)
    if windows.is_absolute():
        return key, path, "windows:" + str(windows).lower()
    posix = PurePosixPath(path)
    if posix.is_absolute():
        return key, path, "posix:" + str(posix)
    raise ValueError("Enter an absolute folder path.")


def _sources(sources: object, *, strict: bool) -> list[dict]:
    if not isinstance(sources, list) or (strict and len(sources) > 32):
        if strict:
            raise ValueError("Add up to 32 worktree sources.")
        return []
    ids, roots, rows = set(), set(), []
    for candidate in sources:
        try:
            if strict and (not isinstance(candidate, dict) or candidate.keys() != {"id", "rootPath"}):
                raise ValueError("Choose a worktree source.")
            key, path, root = _source(candidate)
            if key in ids or root in roots:
                raise ValueError("That worktree source is already listed.")
        except ValueError:
            if strict:
                raise
            continue
        ids.add(key)
        roots.add(root)
        rows.append({"id": key, "rootPath": path})
        if len(rows) == 32:
            break
    return rows


def visibility(value: object) -> dict:
    if not isinstance(value, dict) or value.keys() - {"external", "sourcePreferences", "customSources"}:
        raise ValueError("Choose external worktree sources.")
    if value.get("external") not in DIRECTIONS:
        raise ValueError("Choose whether to show external worktrees.")
    rows = _sources(value.get("customSources", []), strict=True)
    ids = {source["id"] for source in rows}
    values = value.get("sourcePreferences", {})
    if not isinstance(values, dict) or values.keys() - {"builtIn", "custom"}:
        raise ValueError("Choose worktree source visibility.")
    settings = {}
    for kind, allowed in (("builtIn", BUILT_INS), ("custom", ids)):
        group = values.get(kind, {})
        if not isinstance(group, dict) or group.keys() - allowed or any(flag not in DIRECTIONS for flag in group.values()):
            raise ValueError("Choose worktree source visibility.")
        settings[kind] = group
    return {"external": value["external"], "sourcePreferences": settings, "customSources": rows}


def _native_visibility(value: object) -> dict:
    raw = value if isinstance(value, dict) else {}
    external = raw.get("external")
    sources = _sources(raw.get("customSources"), strict=False)
    preferences = raw.get("sourcePreferences")
    preferences = preferences if isinstance(preferences, dict) else {}
    selected = {}
    for key, supported in (("builtIn", BUILT_INS), ("custom", {source["id"] for source in sources})):
        group = preferences.get(key)
        selected[key] = {name: flag for name, flag in group.items()
                         if name in supported and flag in DIRECTIONS} if isinstance(group, dict) else {}
    return {"external": external if external in DIRECTIONS else "show",
            "sourcePreferences": selected, "customSources": sources}


def _revision(data: dict) -> str:
    return sha256(json.dumps(data, sort_keys=True).encode()).hexdigest()


class WorkspacePreferences:
    def __init__(self, root: Path) -> None:
        self.path = root / "workspace-defaults.json"

    def read(self) -> dict:
        try:
            data = json.loads(self.path.read_text())
        except FileNotFoundError:
            native = orca_profile_documents(runtime_json_path(), "settings").get("settings")
            native = native if isinstance(native, dict) else {}
            return {"nestWorkspaces": native.get("nestWorkspaces") is True,
                    "allowArtifactPublishing": False,
                    "worktreeVisibilityDefaults": _native_visibility(native.get("worktreeVisibilityDefaults"))}
        if not isinstance(data, dict) or type(data.get("nestWorkspaces")) is not bool:
            raise ValueError("Workspace settings could not be read.")
        return {"nestWorkspaces": data["nestWorkspaces"], "allowArtifactPublishing": data.get("allowArtifactPublishing") is True,
                "worktreeVisibilityDefaults": visibility(data.get("worktreeVisibilityDefaults"))}

    def update(self, patch: object) -> dict:
        if not isinstance(patch, dict) or patch.keys() - {
            "revision", "nestWorkspaces", "allowArtifactPublishing", "worktreeVisibilityDefaults", "confirmed"
        }:
            raise ValueError("Choose a workspace setting.")
        with _LOCK:
            before = self.read()
            if patch.get("revision") != _revision(before):
                raise LookupError("Workspace settings changed. Try again.")
            nest = patch.get("nestWorkspaces", before["nestWorkspaces"])
            if type(nest) is not bool:
                raise ValueError("Choose whether to nest workspaces.")
            publish = patch.get("allowArtifactPublishing", before["allowArtifactPublishing"])
            if type(publish) is not bool:
                raise ValueError("Choose whether to allow publishing artifact links.")
            sources = visibility(patch.get("worktreeVisibilityDefaults", before["worktreeVisibilityDefaults"]))
            retired = {item["id"] for item in before["worktreeVisibilityDefaults"]["customSources"]} - {
                item["id"] for item in sources["customSources"]
            }
            if retired and patch.get("confirmed") is not True:
                raise ValueError("Confirm the removal of the worktree source.")
            next_state = {"nestWorkspaces": nest, "allowArtifactPublishing": publish, "worktreeVisibilityDefaults": sources}
            write_private_json(self.path, next_state)
            return next_state


def mount(app) -> None:
    storage = WorkspacePreferences(app.state.chat_voices.state_root)

    @app.get(PATH)
    async def workspace_settings():
        try:
            data = storage.read()
        except (OSError, ValueError):
            return JSONResponse({"error": "Could not read workspace settings."}, status_code=503)
        return {**data, "revision": _revision(data)}

    @app.post(PATH)
    async def save_workspace_settings(request: Request):
        if "authorization" in request.headers or app.state.lane.allowed is not None:
            return JSONResponse({"error": "Workspace settings need the user in Fire."}, status_code=403)
        try:
            data = storage.update(await request.json())
            return {**data, "revision": _revision(data)}
        except LookupError as error:
            return JSONResponse({"error": str(error)}, status_code=409)
        except OSError:
            return JSONResponse({"error": "Could not save workspace settings."}, status_code=503)
        except ValueError as error:
            return JSONResponse({"error": str(error)}, status_code=400)
