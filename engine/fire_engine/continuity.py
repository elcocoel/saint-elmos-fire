"""One latest state for every app: where the user is in Fire, kept for the other apps, and theirs read back.

Fire keeps one neutral record (``state/continuity.json``): the chat in front of the user, the chats open in its panes in
order, Fire's split as it is, and which app, workspace and folder each chat belongs to. Whatever the user touched last
wins. Each connected app has an adapter that maps the record onto its own way of organising work; an app that can't take
it is skipped, and says why.

Only at switch moments, never on a timer:

- **Leaving Fire** (``POST /api/continuity/leave``): Fire's window loses focus or hides, or its page goes to the
  background. The page sends the record; the engine saves it (only when it changed) and hands it to each adapter
  (``take``).
- **Coming back** (``POST /api/continuity/return``): Fire's window comes to the front. Each adapter is read once
  (``give``). When the user changed something there since Fire last looked, the newest such change is answered, and the
  page shows that chat within Fire's own model (the pane holding it takes focus, else it opens in the focused pane).

``seen`` keeps, per app, what Fire last read from it and last handed to it, so a change is the user's only when the app
now shows something that is neither. The first read after a start is a baseline: it changes nothing in Fire.
"""

from __future__ import annotations

import json
import logging
import os
import tempfile
import threading
import time
from pathlib import Path
from typing import Callable, Protocol

from fastapi import Request

logger = logging.getLogger(__name__)

STATE_FILE = "continuity.json"
VERSION = 1
MAX_OPEN = 64
FIELD = 512


class Adapter(Protocol):
    """One connected app. ``take`` maps the record onto the app; ``give`` reads where the user is there, as
    ``{"workspace", "chat", "tab"}`` (``chat`` None when what the app shows isn't a chat), or None when it can't say."""

    app: str

    async def take(self, record: dict, seen: dict) -> dict | None: ...

    async def give(self) -> dict | None: ...


def _text(value, limit: int = FIELD) -> str | None:
    return value[:limit] if isinstance(value, str) and value else None


def _chat(entry) -> dict | None:
    if not isinstance(entry, dict) or not _text(entry.get("chat")):
        return None
    return {key: _text(entry.get(key)) for key in ("app", "chat", "workspace", "folder", "pane")}


def clean(body: dict) -> dict:
    """The page's record, kept to the fields Fire knows: anything else is dropped, never stored."""
    focused = _chat(body.get("focused"))
    open_chats = [chat for chat in (_chat(e) for e in (body.get("open") or [])[:MAX_OPEN]) if chat]
    panes = body.get("panes") if isinstance(body.get("panes"), dict) else None
    if panes is not None and len(json.dumps(panes)) > 64 * 1024:
        panes = None
    return {"focused": focused, "open": open_chats, "panes": panes}


def place(view: dict | None) -> tuple | None:
    """What an app shows, as a comparable value."""
    return None if not view else (view.get("workspace"), view.get("tab"))


class Continuity:
    """One per engine. Reads and writes its file only at the switch moments."""

    def __init__(self, state_root: Path | str | None = None, *, now: Callable[[], float] = time.time) -> None:
        if state_root is None:
            from voice.capabilities import DEFAULT_STATE_ROOT

            state_root = DEFAULT_STATE_ROOT
        self.path = Path(state_root) / STATE_FILE
        self._now = now
        self._lock = threading.Lock()
        self._data: dict | None = None
        self.adapters: list[Adapter] = []
        #: What it cost: files written, and calls the adapters made (each adapter counts its own).
        self.writes = 0

    # ── the record ──────────────────────────────────────────────────────────

    def _load(self) -> dict:
        if self._data is None:
            data: dict = {"version": VERSION, "record": None, "seen": {}}
            try:
                saved = json.loads(self.path.read_text())
                if isinstance(saved, dict) and saved.get("version") == VERSION:
                    data["record"] = saved.get("record") if isinstance(saved.get("record"), dict) else None
                    data["seen"] = saved.get("seen") if isinstance(saved.get("seen"), dict) else {}
            except FileNotFoundError:
                pass
            except (OSError, ValueError) as exc:
                logger.warning("continuity: %s unreadable (%s); starting empty", self.path, exc)
            self._data = data
        return self._data

    @property
    def record(self) -> dict | None:
        with self._lock:
            return self._load()["record"]

    def seen(self, app: str) -> dict:
        with self._lock:
            return dict(self._load()["seen"].get(app) or {})

    def _save(self) -> None:
        payload = json.dumps(self._data, indent=1, sort_keys=True)
        self.path.parent.mkdir(parents=True, exist_ok=True)
        handle, temp = tempfile.mkstemp(prefix=".continuity.", suffix=".tmp", dir=self.path.parent)
        try:
            with os.fdopen(handle, "w") as out:
                out.write(payload + "\n")
            os.replace(temp, self.path)
        except BaseException:
            Path(temp).unlink(missing_ok=True)
            raise
        self.writes += 1

    def _set_seen(self, app: str, **values) -> None:
        with self._lock:
            data = self._load()
            entry = dict(data["seen"].get(app) or {})
            entry.update(values)
            if entry != data["seen"].get(app):
                data["seen"][app] = entry
                self._save()

    def focused(self, app: str) -> dict | None:
        """The record's chat in front of the user when it is ``app``'s, with when the record was saved."""
        record = self.record
        focused = (record or {}).get("focused")
        if not focused or focused.get("app") != app:
            return None
        return {**focused, "at": record.get("at")}

    # ── the switch moments ─────────────────────────────────────────────────

    async def leave(self, body: dict) -> dict:
        """Fire is left: keep the record (a file write only when it changed) and hand it to each app."""
        state = clean(body)
        with self._lock:
            data = self._load()
            before = data["record"]
            if before is None or any(before.get(k) != state[k] for k in state):
                data["record"] = {**state, "at": self._now(), "by": "fire"}
                self._save()
            record = data["record"]
        taken = {}
        for adapter in self.adapters:
            try:
                taken[adapter.app] = await adapter.take(record, self.seen(adapter.app)) or {"taken": False}
            except Exception as exc:  # one app's trouble never stops the others
                logger.info("continuity: %s could not take the record (%s)", adapter.app, exc)
                taken[adapter.app] = {"taken": False, "why": "unreachable"}
            if taken[adapter.app].get("pushed") is not None:
                self._set_seen(adapter.app, pushed=taken[adapter.app]["pushed"])
        return {"ok": True, "apps": taken}

    async def come_back(self) -> dict:
        """Fire is in front again: read each app once; answer the newest change the user made elsewhere."""
        show = None
        for adapter in self.adapters:
            try:
                view = await adapter.give()
            except Exception as exc:
                logger.info("continuity: %s could not be read (%s)", adapter.app, exc)
                continue
            if view is None:
                continue
            now = list(place(view))
            seen = self.seen(adapter.app)
            changed = "read" in seen and now != seen.get("read") and now != seen.get("pushed")
            self._set_seen(adapter.app, read=now)
            if changed and view.get("chat"):
                show = {"app": adapter.app, "chat": view["chat"], "workspace": view.get("workspace")}
        return {"ok": True, "show": show}


_continuity: Continuity | None = None


def continuity() -> Continuity:
    """The engine's one record (doors share it, as they share the apps)."""
    global _continuity
    if _continuity is None:
        _continuity = Continuity()
        from fire_engine.orca_landing import OrcaAdapter

        _continuity.adapters.append(OrcaAdapter(_continuity))
    return _continuity


def mount(app) -> None:
    """POST /api/continuity/leave and /api/continuity/return, for Fire's door."""
    from fire_engine.app import _json_body

    @app.post("/api/continuity/leave")
    async def leave(request: Request):
        body = await _json_body(request)
        return await continuity().leave(body if isinstance(body, dict) else {})

    @app.post("/api/continuity/return")
    async def come_back():
        return await continuity().come_back()


__all__ = ["Adapter", "Continuity", "clean", "continuity", "mount", "place"]
