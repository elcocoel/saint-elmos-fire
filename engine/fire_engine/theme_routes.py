"""The themes the user made, kept per user.

The user says "make a Coca-Cola theme" and their agent makes one (``connect/THEMES.md``). A made theme is one JSON file
in the Fire folder, ``<FIRE_DIR>/themes/<id>.json`` (an engine with no Fire folder, a test engine, keeps
them in its state folder), beside the roster and never changing it. Every door lists it after the roster's five:

  GET    /api/themes        {ok, folder, version, themes: [<file's JSON>…], unreadable: [{file, error}]}
  GET    /api/themes/<id>   {ok, theme} or 404
  PUT    /api/themes/<id>   <the theme's JSON>  -> {ok, id, path}
  DELETE /api/themes/<id>   -> {ok, removed}

**Shipped themes** (built in, so a fresh install shows them in Appearance): the files in ``fire_engine/themes/``, listed
before the user's own. First Fire's own, in ``FIRST``'s order, then the classics by name: palettes other people made,
each file naming its maker and the group "Classics" (their licences: THIRD-PARTY-NOTICES.md). A user's file of the same id
takes its place; a shipped one is never removed.

The engine only keeps the files. The page compiles them with the roster's own code (``@elmo/tokens/made-themes.ts``:
read, built on its base, gated, nudged), so the engine checks nothing about what a theme says. What it keeps to is the
user's data: a file is at most ``MAX_BODY``, a JSON object, owner-only (folder 0700, files 0600), written whole (a
temporary file, then a rename), and named by an id that can't leave the folder. An agent may also write a file there
itself: the next read lists it.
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
from fire_engine import editions
from fire_engine.homes.supervisor import fire_dir

logger = logging.getLogger(__name__)

MAX_BODY = 64 * 1024
ID = re.compile(r"^[a-z0-9][a-z0-9-]{0,47}$")
#: The roster's ids (packages/tokens/src/layer.ts THEMES): a made theme never takes one.
ROSTER = frozenset({"pitch", "saint-elmo", "constellation", "meridian", "brush-legacy"})
#: The made themes that ship with the app (read only).
SHIPPED = Path(__file__).resolve().parent / "themes"
#: Fire's own of them, in the order they are listed, after the roster's five; every other follows by name.
FIRST = ("blood-guild", "guild-atlas", "raidguild", "riso", "solarpunk", "vaporwave", "deep-sea", "e-ink")


def themes_folder(state_root: Path) -> Path:
    """Where made themes live: the Fire folder's ``themes/`` (per user), else this engine's state folder's."""
    root = fire_dir()
    return (root if root is not None else Path(state_root)) / "themes"


def _bad_id(theme_id: str) -> str | None:
    if not ID.match(theme_id):
        return "A theme's id is lower case letters, digits and dashes (at most 48), as made-themes.ts makes it."
    if theme_id in ROSTER:
        return f"“{theme_id}” is one of the shipped themes, which a made theme never replaces; save it under another id."
    return None


def _ensure(folder: Path) -> Path:
    folder.mkdir(parents=True, exist_ok=True)
    try:
        os.chmod(folder, 0o700)
    except OSError:
        pass
    return folder


def _read(path: Path) -> dict:
    with path.open("r", encoding="utf-8") as handle:
        data = json.load(handle)
    if not isinstance(data, dict):
        raise ValueError("not a JSON object")
    return data


def _theme_files(folder: Path, *, by_name: bool = False) -> list[Path]:
    if not folder.is_dir():
        return []
    by = (lambda p: (FIRST.index(p.stem) if p.stem in FIRST else len(FIRST), p.name)) if by_name else (lambda p: (p.stat().st_mtime, p.name))
    return sorted(folder.glob("*.json"), key=by)


def list_themes(folder: Path, shipped: Path | None = None) -> dict:
    """The shipped themes (``shipped``, in their order), then every theme file in the folder, newest last, with a version that
    changes when any file does. A file in the folder takes the place of a shipped theme of the same id."""
    read: list[tuple[Path, dict]] = []
    unreadable: list[dict] = []
    stamp = hashlib.sha1()
    own = _theme_files(folder)
    taken = {path.stem for path in own}
    ships = [p for p in _theme_files(shipped, by_name=True) if p.stem not in taken and editions.ships_file(p)] \
        if shipped is not None else []
    for path in ships + own:
        info = path.stat()
        stamp.update(f"{path.name}:{info.st_mtime_ns}:{info.st_size};".encode())
        if info.st_size > MAX_BODY:
            unreadable.append({"file": path.name, "error": f"larger than {MAX_BODY // 1024} KB"})
            continue
        try:
            data = _read(path)
        except (OSError, ValueError) as exc:
            unreadable.append({"file": path.name, "error": str(exc)})
            continue
        # The file's own name is its id when it says none (an agent wrote it by hand).
        data.setdefault("id", path.stem)
        read.append((path, data))
    # A file of the user's that says a shipped theme's id under another file name is that theme too: theirs, once.
    said = {str(data["id"]).strip().lower() for path, data in read if path in own}
    ships = [path for path in ships if path.stem not in said]
    themes = [data for path, data in read if path in own or path in ships]
    return {"ok": True, "folder": str(folder), "version": stamp.hexdigest(), "themes": themes, "unreadable": unreadable,
            "shipped": [path.stem for path in ships], "roster": editions.offered_themes()}


def write_theme(folder: Path, theme_id: str, data: dict) -> Path:
    """The theme's file, written whole and owner-only."""
    _ensure(folder)
    path = folder / f"{theme_id}.json"
    temporary = folder / f".{theme_id}.json.tmp"
    text = json.dumps({**data, "id": theme_id}, ensure_ascii=False, indent=2) + "\n"
    descriptor = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(descriptor, "w", encoding="utf-8") as handle:
        handle.write(text)
    os.replace(temporary, path)
    return path


def mount(app: FastAPI, folder: Callable[[], Path]) -> None:
    """``/api/themes``: the made themes' files in ``folder()``, read on every call (an agent may write one itself)."""

    @app.get("/api/themes")
    async def themes_list():
        return JSONResponse(list_themes(folder(), SHIPPED))

    @app.get("/api/themes/{theme_id}")
    async def theme_one(theme_id: str):
        if _bad_id(theme_id) and theme_id not in ROSTER:
            return JSONResponse({"ok": False, "error": _bad_id(theme_id)}, status_code=400)
        path = folder() / f"{theme_id}.json"
        if not path.is_file() and editions.ships_file(SHIPPED / f"{theme_id}.json"):
            path = SHIPPED / f"{theme_id}.json"
        if not path.is_file():
            return JSONResponse({"ok": False, "error": f"No made theme is called “{theme_id}”."}, status_code=404)
        try:
            return JSONResponse({"ok": True, "theme": _read(path)})
        except (OSError, ValueError) as exc:
            return JSONResponse({"ok": False, "error": f"{path.name} can't be read: {exc}"}, status_code=422)

    @app.put("/api/themes/{theme_id}")
    async def theme_put(theme_id: str, request: Request):
        refused = _bad_id(theme_id)
        if refused:
            return JSONResponse({"ok": False, "error": refused}, status_code=400)
        raw = await request.body()
        if len(raw) > MAX_BODY:
            return JSONResponse({"ok": False, "error": f"A theme is at most {MAX_BODY // 1024} KB."}, status_code=413)
        try:
            data = json.loads(raw or b"null")
        except ValueError:
            data = None
        if not isinstance(data, dict):
            return JSONResponse({"ok": False, "error": "The body is the theme: one JSON object."}, status_code=400)
        try:
            path = write_theme(folder(), theme_id, data)
        except OSError as exc:
            logger.warning("themes: could not write %s: %s", theme_id, exc)
            return JSONResponse({"ok": False, "error": why(exc, "Theme not saved")}, status_code=500)
        return JSONResponse({"ok": True, "id": theme_id, "path": str(path)})

    @app.delete("/api/themes/{theme_id}")
    async def theme_delete(theme_id: str):
        refused = _bad_id(theme_id)
        if refused:
            return JSONResponse({"ok": False, "error": refused}, status_code=400)
        path = folder() / f"{theme_id}.json"
        removed = path.is_file()
        if removed:
            path.unlink()
        # A shipped theme stays (it is the app's); the user's own copy of it, if any, is what goes.
        return JSONResponse({"ok": True, "removed": removed})


__all__ = ["MAX_BODY", "ROSTER", "SHIPPED", "list_themes", "mount", "themes_folder", "write_theme"]
