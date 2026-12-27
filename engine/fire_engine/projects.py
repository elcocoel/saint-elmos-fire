"""A new chat in any folder: the New chat dialog's
"Add project", each app its own way.

* ``POST /api/folders/pick {start?}``: the Mac's own folder picker (``choose folder``, the counterpart of Orca's
  ``window.api.repos.pickFolder``; it has its own New Folder button and ⌘⇧G to type a path). ``{ok, path}``, or
  ``{ok: false, cancelled: true}``.
* ``POST /api/projects/add {folder, kind?, app?}``: Orca (no ``app``, or ``orca``) adds the folder as a project
  (``repo.add``, Git first). When Orca answers "Not a valid git repository" the route says so (409 ``notGit``) and the
  page asks "Open as Folder" as Orca does; the yes comes back with ``kind: "folder"``. An app that keeps projects of its
  own declares the command that adds one (``addProject`` in its world description) and this route calls it; any other
  app needs no add: its chat starts in the folder (``<app>~<folder>``, createSession). Answers the workspace to start in:
  ``{ok, worktreeId, name, path, added}`` (``added``: project, folder or existing; another app's ``project`` is in its own
  list, its ``folder`` only a place for a chat).
* ``POST /api/projects/create {name, parent?, app?}``: Orca's "Create new project" (``repo.create``, a Git project in
  Orca's default ``~/orca/projects``); for another app the folder is made, then started in as above.
* ``GET /api/projects/defaults``: where a new project goes by default.

Whatever Orca or the app answers is passed on in its own words. Orca looks at the folder itself; for another app the
folder is looked at here, as its chat would only fail in it later.
Mounted with the lifecycle's other routes (``hidden_chats.mount``).
"""

from __future__ import annotations

import asyncio
import logging
import os

from fastapi import Request
from fastapi.responses import JSONResponse

from fire_engine.boxes.said import why
from fire_engine.chat_lifecycle import NotGitFolder
from fire_engine.homes import said
from fire_engine.orca_chat import OrcaCallError
from fire_engine.orca_rpc import OrcaUnavailable

logger = logging.getLogger(__name__)

#: Orca's default parent for "Create new project" (repo-creation-handlers.ts getDefaultCreateProjectParent, untouched).
DEFAULT_PARENT = "~/orca/projects"
#: Orca's id on the page's rail (packages/orca-client/src/homes.ts ORCA_HOME): any other id is another app's.
ORCA_APP = "orca"
#: How long the Mac's folder picker may stay open.
PICK_TIMEOUT_S = 900.0
PICK_PROMPT = "Choose a folder"


def folder_path(value: object) -> str | None:
    """An absolute folder path from what was picked or typed (``~`` expanded, no trailing slash), or None."""
    if not isinstance(value, str) or not value.strip():
        return None
    path = os.path.expanduser(value.strip())
    if not os.path.isabs(path):
        path = os.path.join(os.path.expanduser("~"), path)
    return os.path.normpath(path)


async def choose_folder(start: str | None) -> str | None:
    """The system's folder picker, in front of the page; the folder's path, or None when cancelled."""
    from fire_engine.desktop_platform import PickerFailed, pick_folder
    try:
        return await pick_folder(start, PICK_PROMPT, PICK_TIMEOUT_S)
    except PickerFailed as error:
        raise OrcaCallError(str(error)) from error
    except OSError as error:
        from fire_engine.desktop_platform import NO_PICKER
        raise OrcaCallError(NO_PICKER) from error


# ── each app its own way ──────────────────────────────────────────────────


async def add_folder(lane, folder: str, *, kind: str | None = None, app: str | None = None, server=None) -> dict:
    """The workspace to start a chat in for this folder: Orca adds it as a project (repo.add); another app adds it with
    the command it declares, or needs no add (its chat starts in the folder)."""
    if app and app != ORCA_APP:
        return await _app_project(lane, app, folder, server)
    result = await lane.lifecycle.add_project(lane._chat.rpc, folder, kind)
    _forget_orca_lists(lane)
    return result


async def create_folder(lane, parent: str, name: str, *, app: str | None = None, server=None) -> dict:
    """Orca's "Create new project" (repo.create); for another app the folder is made, then added as above."""
    if app and app != ORCA_APP:
        path = os.path.normpath(os.path.join(parent, name))
        os.makedirs(path, exist_ok=True)
        return await _app_project(lane, app, path, server)
    result = await lane.lifecycle.create_project(lane._chat.rpc, parent, name)
    _forget_orca_lists(lane)
    return result


#: What a home's command answers when this version of the app keeps no projects.
KEEPS_NONE = 501


async def _app_project(lane, app: str, folder: str, server) -> dict:
    """The folder in the app's own projects, when the app declares a command for it; else the folder as it is."""
    from fire_engine import world_home
    from fire_engine.world_routes import load_commands

    here = _app_folder(lane, app, folder)
    if not await asyncio.to_thread(os.path.isdir, folder):
        there = await asyncio.to_thread(os.path.exists, folder)
        raise OrcaCallError(f"{folder} is a file" if there else f"{folder} doesn’t exist")
    command = world_home.add_project_command(app) if server is not None else None
    if command is None:
        return here
    status, answer = await world_home.home_command(server, load_commands()[command], None, {"folder": folder})
    if status == KEEPS_NONE:
        return here
    if status != 200:
        raise OrcaCallError(str(answer.get("error") or f"{said.name_of(app, None)} couldn’t add it"))
    # The app may know the folder by its real path (a link followed): its chats are listed under that one.
    return {**_app_folder(lane, app, str(answer.get("path") or folder)), "added": "project"}


def _app_folder(lane, app: str, folder: str) -> dict:
    """Another app's workspace for a folder (``<app>~<folder>``, the key homes/layers.py reads as the folder itself);
    nothing is sent until its chat starts there (createSession), and its tree then lists the new folder."""
    layers = getattr(lane, "layers", None)
    if layers is None or layers.homes.connected(app) is None:
        raise OrcaCallError(layers.homes.away(app) if layers is not None else
                            said.AWAY.format(name=said.name_of(app, None)))
    return {"ok": True, "worktreeId": f"{app}~{folder}", "name": os.path.basename(folder) or folder, "path": folder,
            "added": "folder"}


def _forget_orca_lists(lane) -> None:
    """Orca's worktree and repo lists are cached for 30 s (OrcaChat._lists): the new project shows at once."""
    # The lane's Orca is wrapped (HomesChat › GatedOrcaChat › OrcaChat), each delegating attribute reads: reset the
    # real cache, never a new attribute on a wrapper.
    found = getattr(lane, "_chat", None)
    for _ in range(6):
        own = vars(found) if found is not None and hasattr(found, "__dict__") else {}
        if "_tree_cache" in own:
            found._tree_cache = None
            return
        found = own.get("_orca") or own.get("_inner")
        if found is None:
            return


async def _body(request: Request) -> dict:
    try:
        data = await request.json()
    except ValueError:
        return {}
    return data if isinstance(data, dict) else {}


def _app(body: dict) -> str | None:
    app = body.get("app")
    return app.strip() if isinstance(app, str) and app.strip() else None


def mount(app, lane) -> None:
    @app.get("/api/projects/defaults")
    async def project_defaults():
        return {"parent": folder_path(DEFAULT_PARENT)}

    @app.post("/api/folders/pick")
    async def pick_folder(request: Request):
        """The Mac's folder picker (a person's choice; the page waits while it is open)."""
        body = await _body(request)
        try:
            chosen = await choose_folder(folder_path(body.get("start")))
        except OrcaCallError as exc:
            return JSONResponse({"ok": False, "error": why(exc, "Orca didn’t answer")}, status_code=503)
        if not chosen:
            return {"ok": False, "cancelled": True}
        return {"ok": True, "path": folder_path(chosen)}

    @app.post("/api/projects/add")
    async def add_project(request: Request):
        body = await _body(request)
        folder = folder_path(body.get("folder"))
        if folder is None:
            return JSONResponse({"ok": False, "error": "Choose a folder."}, status_code=400)
        kind = body.get("kind") if body.get("kind") in ("git", "folder") else None
        try:
            return await add_folder(lane, folder, kind=kind, app=_app(body), server=request.app)
        except NotGitFolder as exc:  # Orca's "Not a valid git repository": the page asks "Open as Folder"
            return JSONResponse({"ok": False, "notGit": True, "folder": folder, "error": str(exc)}, status_code=409)
        except (OrcaUnavailable, OrcaCallError, OSError) as exc:
            return JSONResponse({"ok": False, "error": why(exc, "Orca didn’t answer")}, status_code=503)

    @app.post("/api/projects/create")
    async def create_project(request: Request):
        body = await _body(request)
        name = body.get("name").strip() if isinstance(body.get("name"), str) else ""
        if not name:
            return JSONResponse({"ok": False, "error": "Name the project."}, status_code=400)
        parent = folder_path(body.get("parent")) or folder_path(DEFAULT_PARENT)
        try:
            return await create_folder(lane, parent, name, app=_app(body), server=request.app)
        except (OrcaUnavailable, OrcaCallError, OSError) as exc:
            return JSONResponse({"ok": False, "error": why(exc, "Orca didn’t answer")}, status_code=503)


__all__ = ["DEFAULT_PARENT", "choose_folder", "folder_path", "mount"]
