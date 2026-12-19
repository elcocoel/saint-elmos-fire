"""The Mac's arrangement of panes, for a paired iPad to take.

The page keeps its panes (Orca's groups, their splits, each pane's tabs in order) in its own storage
(packages/transcript/src/orca/store/split-store.ts, the ``fire.split-layout`` keys). Storage is per origin, so Fire on a
paired iPad (the phone door, fire_engine/phone_door.py) never saw the Mac's and started with every chat in one row. Here
the engine keeps the Mac window's copy:

  GET  /api/panes/layout    {ok, mac, stamp, keys: {key: text}}   mac: this door is the Mac's own window
  PUT  /api/panes/layout    {keys: {key: text}}  the Mac's window only  -> {ok, stamp}

One way: the Mac's window writes (after a pause in its changes), a paired device only reads. ``stamp`` changes when the
Mac's arrangement changes: which chats are open, in which groups and splits, in what order. Which tab or pane has focus
(``activeTabId``, ``recentTabIds``, ``focusedGroupId``, the groups' ``focused``) changes with every click, a voice turn
or an agent moving focus; the keys keep the latest, the stamp stays, so an iPad the user rearranged keeps its own. A device takes the Mac's arrangement when the stamp differs from the one it last took, on
open; otherwise it keeps its own, and nothing it rearranges goes back (packages/transcript/src/orca/store/split-carry.ts).
"""

from __future__ import annotations

import json
import logging
import secrets
import threading
from pathlib import Path

from fastapi import Request
from fastapi.responses import JSONResponse

from saint_elmo_kit.registry import write_private_text

logger = logging.getLogger(__name__)

FILE = "pane_layout.json"
PREFIX = "fire.split-layout"
MAX_BODY = 1024 * 1024
MAX_KEYS = 512
_LOCK = threading.Lock()
# Where focus is, not what is open: kept with the keys, never a new stamp by itself.
FOCUS = frozenset({"activeTabId", "recentTabIds", "focusedGroupId", "focused"})


def writes(door: str) -> bool:
    """The Mac's own window: Fire's door and its other windows on this machine, never the phone door."""
    return door == "fire" or door.startswith("fire@")


class PaneLayout:
    """One per engine state folder: the Mac's last arrangement and its stamp, kept in one file."""

    def __init__(self, state_root: Path) -> None:
        self.path = Path(state_root) / FILE
        self.keys: dict[str, str] = {}
        self.stamp: str | None = None
        try:
            raw = json.loads(self.path.read_text())
            if isinstance(raw, dict) and isinstance(raw.get("keys"), dict) and isinstance(raw.get("stamp"), str):
                self.keys = {k: v for k, v in raw["keys"].items() if _key(k) and isinstance(v, str)}
                self.stamp = raw["stamp"]
        except FileNotFoundError:
            pass
        except (OSError, ValueError) as exc:
            logger.warning("pane layout: %s can't be read (%s); none kept", self.path, exc)

    def view(self) -> dict:
        with _LOCK:
            return {"stamp": self.stamp, "keys": dict(self.keys)}

    def put(self, keys: dict[str, str]) -> str | None:
        """Keeps the Mac's arrangement; a new stamp only when the arrangement differs from the one kept, not where
        focus is."""
        with _LOCK:
            if keys != self.keys or self.stamp is None:
                if self.stamp is None or arrangement(keys) != arrangement(self.keys):
                    self.stamp = secrets.token_hex(8)
                self.keys = dict(keys)
                self.path.parent.mkdir(parents=True, exist_ok=True)
                write_private_text(self.path, json.dumps({"stamp": self.stamp, "keys": self.keys},
                                                         ensure_ascii=False, sort_keys=True))
            return self.stamp


def arrangement(keys: dict[str, str]) -> dict:
    """The keys without where focus is: what the stamp follows."""
    def strip(value):
        if isinstance(value, dict):
            return {k: strip(v) for k, v in value.items() if k not in FOCUS}
        if isinstance(value, list):
            return [strip(v) for v in value]
        return value
    out = {}
    for key, text in keys.items():
        try:
            out[key] = strip(json.loads(text))
        except ValueError:
            out[key] = text
    return out


def _key(key: object) -> bool:
    return isinstance(key, str) and (key == PREFIX or key.startswith(PREFIX + ".")) and len(key) <= 512


_stores: dict[Path, PaneLayout] = {}


def store(state_root: Path) -> PaneLayout:
    root = Path(state_root).resolve()
    with _LOCK:
        made = _stores.get(root)
        if made is None:
            made = _stores[root] = PaneLayout(root)
        return made


def _bad(message: str, status: int = 400) -> JSONResponse:
    return JSONResponse({"ok": False, "code": "invalid_arguments", "message": message}, status_code=status)


def mount(app, state_root: Path, *, door: str) -> None:
    """The routes on a door of Fire's kind; only the Mac's own window writes."""
    layout = store(state_root)
    mac = writes(door)

    @app.get("/api/panes/layout")
    async def pane_layout():
        return {"ok": True, "mac": mac, **layout.view()}

    @app.put("/api/panes/layout")
    async def set_pane_layout(request: Request):
        if not mac or "authorization" in request.headers:
            return JSONResponse({"ok": False, "code": "not_the_mac", "message": "Only the Mac's window keeps its panes here."},
                                status_code=403)
        raw = await request.body()
        if len(raw) > MAX_BODY:
            return _bad("The arrangement is too large.", 413)
        try:
            body = json.loads(raw or b"{}")
        except ValueError:
            body = None
        keys = body.get("keys") if isinstance(body, dict) else None
        if not isinstance(keys, dict) or len(keys) > MAX_KEYS:
            return _bad("keys must be the page's pane keys and their text.")
        if not all(_key(k) and isinstance(v, str) for k, v in keys.items()):
            return _bad(f"Each key starts with {PREFIX} and holds text.")
        return {"ok": True, "stamp": layout.put(keys)}


__all__ = ["FILE", "PREFIX", "PaneLayout", "mount", "store", "writes"]
