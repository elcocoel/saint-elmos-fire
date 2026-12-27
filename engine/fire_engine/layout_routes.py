"""The window's layouts the user (or their agent) made.

A layout is the whole window as a tree of named parts, in Herdr's node vocabulary (``packages/layout/src/schema.ts``).
Fire's own, ``fire``, ships in the page and never changes. A personal one is one JSON file in the Fire folder,
``<FIRE_DIR>/layouts/<name>.json`` (an engine with no Fire folder, a test engine, keeps them in its state
folder), made by ``layout.clone`` and then edited by hand or by an agent while the app runs:

  GET    /api/layouts                {ok, folder, version, layouts: [{name, file, version, error}], unreadable: [...]}
  GET    /api/layouts/<name>         {ok, name, file, version, text} or 404   (text: the file as it is, for the page to check)
  PUT    /api/layouts/<name>         <the layout's JSON>  ?create=1 refuses a name in use (409)  -> {ok, name, file, version}
  DELETE /api/layouts/<name>         ?version=<v> removes it only while it is still that version (409 otherwise)
  POST   /api/layouts/<name>/error   {reason}: writes <name>.error beside the file (Herdr's habit); {reason: null} removes it

The engine only keeps the files; the page checks them with the one schema (``schema.ts``), so nothing here reads what
a layout says. What it keeps to is the user's data: a file is at most ``MAX_BODY``, written whole (a temporary file,
then a rename), owner-only (folder 0700, files 0600), named by a name that can't leave the folder, and never one of the
shipped names. A hand-made file with a shipped name is moved aside to ``<name>-edited.json`` when the folder is read
(Herdr: an edited shipped file becomes ``<name>-edited``), so the shipped layout stays what it is. ``version`` is a hash
of a file's bytes, so "still the copy that was made" means exactly that.
"""

from __future__ import annotations

import hashlib
import json
import logging
import os
import re
from collections.abc import Callable
from pathlib import Path

from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse

from fire_engine.boxes.said import why
from fire_engine.homes.supervisor import fire_dir

logger = logging.getLogger(__name__)

MAX_BODY = 64 * 1024
MAX_REASON = 2_000
NAME = re.compile(r"^[a-z0-9][a-z0-9-]{0,47}$")
#: The layouts that ship in the page (packages/layout/layouts/): a personal file never takes one of their names.
SHIPPED = frozenset({"fire"})


def layouts_folder(state_root: Path) -> Path:
    """Where personal layouts live: the Fire folder's ``layouts/`` (per user), else this engine's state folder's."""
    root = fire_dir()
    return (root if root is not None else Path(state_root)) / "layouts"


def _bad_name(name: str) -> str | None:
    if not NAME.match(name):
        return "A layout's name is lower case letters, digits and dashes (at most 48), e.g. panel-right."
    if name in SHIPPED:
        return f"“{name}” is a shipped layout, which never changes; copy it with layout.clone and edit the copy."
    return None


def _version(data: bytes) -> str:
    return hashlib.sha1(data).hexdigest()[:16]


def _ensure(folder: Path) -> Path:
    folder.mkdir(parents=True, exist_ok=True)
    try:
        os.chmod(folder, 0o700)
    except OSError:
        pass
    return folder


def _write(path: Path, text: str) -> None:
    temporary = path.with_name(f".{path.name}.tmp")
    descriptor = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(descriptor, "w", encoding="utf-8") as handle:
        handle.write(text)
    os.replace(temporary, path)


def _set_aside(folder: Path, name: str) -> Path | None:
    """A hand-made file with a shipped name goes to ``<name>-edited.json`` (a number added if taken)."""
    path = folder / f"{name}.json"
    if not path.is_file():
        return None
    for n in range(1, 100):
        target = folder / (f"{name}-edited.json" if n == 1 else f"{name}-edited-{n}.json")
        if not target.exists():
            os.replace(path, target)
            logger.info("layouts: %s is a shipped name; moved the file to %s", path.name, target.name)
            return target
    return None


def list_layouts(folder: Path) -> dict:
    """Every personal layout file, newest last, with its error file's reason, and a version that changes when any does."""
    layouts: list[dict] = []
    unreadable: list[dict] = []
    stamp = hashlib.sha1()
    if folder.is_dir():
        for name in SHIPPED:
            _set_aside(folder, name)
        files = sorted(folder.glob("*.json"), key=lambda p: (p.stat().st_mtime, p.name))
    else:
        files = []
    for path in files:
        if not NAME.match(path.stem):
            unreadable.append({"file": path.name, "error": "its name isn't lower case letters, digits and dashes"})
            continue
        info = path.stat()
        if info.st_size > MAX_BODY:
            unreadable.append({"file": path.name, "error": f"larger than {MAX_BODY // 1024} KB"})
            continue
        try:
            data = path.read_bytes()
        except OSError as exc:
            unreadable.append({"file": path.name, "error": str(exc)})
            continue
        version = _version(data)
        stamp.update(f"{path.name}:{version};".encode())
        error_file = path.with_suffix(".error")
        error = None
        if error_file.is_file():
            try:
                error = error_file.read_text(encoding="utf-8").strip() or None
            except OSError:
                error = None
        layouts.append({"name": path.stem, "file": str(path), "version": version, "error": error})
    return {"ok": True, "folder": str(folder), "version": stamp.hexdigest(), "layouts": layouts, "unreadable": unreadable}


def read_layout(folder: Path, name: str) -> dict | None:
    """One layout file's text and version, or None when there is none."""
    path = folder / f"{name}.json"
    if not path.is_file():
        return None
    data = path.read_bytes()
    if len(data) > MAX_BODY:
        raise ValueError(f"{path.name} is larger than {MAX_BODY // 1024} KB")
    return {"ok": True, "name": name, "file": str(path), "version": _version(data), "text": data.decode("utf-8", errors="replace")}


def write_layout(folder: Path, name: str, data: dict) -> tuple[Path, str]:
    """The layout's file, written whole and owner-only, as readable JSON."""
    _ensure(folder)
    path = folder / f"{name}.json"
    text = json.dumps(data, ensure_ascii=False, indent=2) + "\n"
    _write(path, text)
    return path, _version(text.encode("utf-8"))


def mount(app: FastAPI, folder: Callable[[], Path]) -> None:
    """``/api/layouts``: the personal layouts' files in ``folder()``, read on every call (an agent may edit one itself)."""

    @app.get("/api/layouts")
    async def layouts_list():
        return JSONResponse(list_layouts(folder()))

    @app.get("/api/layouts/{name}")
    async def layout_one(name: str):
        if not NAME.match(name):
            return JSONResponse({"ok": False, "error": _bad_name(name)}, status_code=400)
        if name in SHIPPED:
            return JSONResponse({"ok": False, "error": f"“{name}” ships in the page; layout.read shows it."}, status_code=404)
        try:
            found = read_layout(folder(), name)
        except (OSError, ValueError) as exc:
            return JSONResponse({"ok": False, "error": f"{name}.json can't be read: {exc}"}, status_code=422)
        if found is None:
            return JSONResponse({"ok": False, "error": f"No layout is called “{name}”."}, status_code=404)
        return JSONResponse(found)

    @app.put("/api/layouts/{name}")
    async def layout_put(name: str, request: Request):
        refused = _bad_name(name)
        if refused:
            return JSONResponse({"ok": False, "error": refused}, status_code=400)
        raw = await request.body()
        if len(raw) > MAX_BODY:
            return JSONResponse({"ok": False, "error": f"A layout is at most {MAX_BODY // 1024} KB."}, status_code=413)
        try:
            data = json.loads(raw or b"null")
        except ValueError:
            data = None
        if not isinstance(data, dict):
            return JSONResponse({"ok": False, "error": "The body is the layout: one JSON object, its root node."}, status_code=400)
        target = folder() / f"{name}.json"
        if request.query_params.get("create") == "1" and target.exists():
            return JSONResponse({"ok": False, "exists": True, "error": f"There is already a layout called “{name}”."}, status_code=409)
        try:
            path, version = write_layout(folder(), name, data)
        except OSError as exc:
            logger.warning("layouts: could not write %s: %s", name, exc)
            return JSONResponse({"ok": False, "error": why(exc, "Layout not saved")}, status_code=500)
        return JSONResponse({"ok": True, "name": name, "file": str(path), "version": version})

    @app.delete("/api/layouts/{name}")
    async def layout_delete(name: str, request: Request):
        refused = _bad_name(name)
        if refused:
            return JSONResponse({"ok": False, "error": refused}, status_code=400)
        path = folder() / f"{name}.json"
        if not path.is_file():
            return JSONResponse({"ok": True, "removed": False})
        wanted = request.query_params.get("version")
        if wanted is not None and _version(path.read_bytes()) != wanted:
            return JSONResponse({"ok": False, "removed": False, "error": f"{name} was edited since; it stays."}, status_code=409)
        path.unlink()
        path.with_suffix(".error").unlink(missing_ok=True)
        return JSONResponse({"ok": True, "removed": True})

    @app.post("/api/layouts/{name}/error")
    async def layout_error(name: str, request: Request):
        refused = _bad_name(name)
        if refused:
            return JSONResponse({"ok": False, "error": refused}, status_code=400)
        try:
            body = json.loads((await request.body()) or b"{}")
        except ValueError:
            body = None
        reason = body.get("reason") if isinstance(body, dict) else None
        if reason is not None and not isinstance(reason, str):
            return JSONResponse({"ok": False, "error": "reason is text, or null to clear it."}, status_code=400)
        path = folder() / f"{name}.json"
        error_file = folder() / f"{name}.error"
        if reason is None or not path.is_file():
            error_file.unlink(missing_ok=True)
            return JSONResponse({"ok": True, "written": False})
        try:
            _write(error_file, reason[:MAX_REASON].rstrip() + "\n")
        except OSError as exc:
            return JSONResponse({"ok": False, "error": why(exc, "Reason not saved")}, status_code=500)
        return JSONResponse({"ok": True, "written": True, "file": str(error_file)})


__all__ = ["MAX_BODY", "SHIPPED", "layouts_folder", "list_layouts", "mount", "read_layout", "write_layout"]
