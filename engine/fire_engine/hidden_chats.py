"""Hidden chats: closing hides a chat, it never stops it.

In Orca, closing a working chat stops it (Orca asks first, then cancels the turn).
Fire does better than Orca here:

* The x on a pane tab and the side panel's close **hide** the chat. It leaves the door's panes and ordinary chat
  list and keeps running: nothing is sent to Orca, where the chat stays open. The door lists it in a "hidden" fold in
  its workspace (GET /api/tree: the workspace's ``hidden``, each row with its live status), and a click there brings
  it back into a pane (POST .../show).
* **"Stop and close"** is Orca's close (chat_lifecycle.py), asked first when the chat works; it drops the chat from
  this set, and so does a reopen from the closed fold.
* **A chat Orca closes on its own** (from Orca's side) drops out too: once it is missing from session.tabs.listAll on
  two reads ``GONE_GRACE_S`` apart (one read is no evidence: Orca may be starting; an empty list never is).

The set lives in the engine, ``state/hidden_chats.json`` (``$FIRE_STATE``), one file for every door, so the doors
share it and, at the contract stage, agents can use it (voice "hide", "show", "undo" come then). Each entry names the
doors it is hidden in: an unqualified arrangement reaches the current door; naming doors ("do that
in the other app too") extends it. A route with no ``doors`` acts on the door that served it.
"""

from __future__ import annotations

import json
import logging
import os
import tempfile
import threading
import time
from pathlib import Path
from typing import Callable, Iterable

from fastapi import Request
from fastapi.responses import JSONResponse

logger = logging.getLogger(__name__)

STATE_FILE = "hidden_chats.json"
VERSION = 1
#: A hidden chat missing from Orca's open tabs this long, on a second read, was closed by Orca.
GONE_GRACE_S = 10.0
MAX_DOORS = 16


class HiddenChats:
    """One per engine (like ``HeardMarks``): sessionId -> {doors, hiddenAt}, written whole on every change."""

    def __init__(self, state_root: Path | str | None = None, *, now: Callable[[], float] = time.time) -> None:
        if state_root is None:
            from voice.capabilities import DEFAULT_STATE_ROOT

            state_root = DEFAULT_STATE_ROOT
        self.path = Path(state_root) / STATE_FILE
        self._now = now
        self._lock = threading.Lock()
        self._entries: dict[str, dict] | None = None
        self._gone_since: dict[str, float] = {}

    # ── reads ───────────────────────────────────────────────────────────────

    def _load(self) -> dict[str, dict]:
        if self._entries is None:
            entries: dict[str, dict] = {}
            try:
                saved = json.loads(self.path.read_text())
                for session_id, entry in (saved.get("hidden") or {}).items():
                    doors = [d for d in entry.get("doors") or [] if isinstance(d, str) and d]
                    if isinstance(session_id, str) and session_id and doors:
                        entries[session_id] = {"doors": sorted(set(doors)), "hiddenAt": entry.get("hiddenAt")}
            except FileNotFoundError:
                pass
            except (OSError, ValueError, AttributeError) as exc:
                logger.warning("hidden chats: %s unreadable (%s); starting empty", self.path, exc)
            self._entries = entries
        return self._entries

    def hidden_in(self, door: str) -> set[str]:
        with self._lock:
            return {sid for sid, entry in self._load().items() if door in entry["doors"]}

    def invalidate(self) -> bool:
        with self._lock:
            kept = self._entries
            self._entries = None
            return kept is not None and kept != self._load()

    def doors_of(self, session_id: str) -> list[str]:
        with self._lock:
            return list((self._load().get(session_id) or {}).get("doors") or [])

    def view(self, door: str) -> list[dict]:
        """What GET /api/hidden answers: this door's hidden chats, newest first."""
        with self._lock:
            rows = [{"sessionId": sid, "doors": list(e["doors"]), "hiddenAt": e.get("hiddenAt")}
                    for sid, e in self._load().items() if door in e["doors"]]
        return sorted(rows, key=lambda r: -(r["hiddenAt"] or 0))

    # ── writes ──────────────────────────────────────────────────────────────

    def _save(self) -> None:
        entries = self._entries or {}
        payload = json.dumps({"version": VERSION, "hidden": entries}, indent=2, sort_keys=True)
        self.path.parent.mkdir(parents=True, exist_ok=True)
        handle, temp = tempfile.mkstemp(prefix=".hidden_chats.", suffix=".tmp", dir=self.path.parent)
        try:
            with os.fdopen(handle, "w") as out:
                out.write(payload + "\n")
            os.replace(temp, self.path)
        except BaseException:
            Path(temp).unlink(missing_ok=True)
            raise

    def hide(self, session_id: str, doors: Iterable[str]) -> list[str]:
        with self._lock:
            entries = self._load()
            entry = entries.get(session_id)
            merged = sorted(set((entry or {}).get("doors") or []) | set(doors))
            entries[session_id] = {"doors": merged, "hiddenAt": int(self._now() * 1000)}
            self._gone_since.pop(session_id, None)
            self._save()
            logger.info("hide: %s in %s", session_id, ", ".join(merged))
            return merged

    def show(self, session_id: str, doors: Iterable[str]) -> list[str]:
        """Show the chat again in ``doors``; answers the doors it is still hidden in."""
        with self._lock:
            entries = self._load()
            entry = entries.get(session_id)
            if entry is None:
                return []
            left = sorted(set(entry["doors"]) - set(doors))
            if left:
                entry["doors"] = left
            else:
                entries.pop(session_id, None)
            self._save()
            logger.info("show: %s (still hidden in: %s)", session_id, ", ".join(left) or "none")
            return left

    def forget(self, session_id: str) -> bool:
        """Out of the set in every door (Stop and close, a reopen)."""
        with self._lock:
            entries = self._load()
            self._gone_since.pop(session_id, None)
            if entries.pop(session_id, None) is None:
                return False
            self._save()
            return True

    def prune(self, open_ids: set[str]) -> list[str]:
        """Drop chats Orca closed on its own side: missing from its open tabs on two reads GONE_GRACE_S apart.
        An empty list (Orca starting, or no chats) proves nothing and changes nothing."""
        if not open_ids:
            return []
        now = self._now()
        dropped: list[str] = []
        with self._lock:
            entries = self._load()
            for session_id in list(entries):
                if session_id in open_ids:
                    self._gone_since.pop(session_id, None)
                    continue
                first = self._gone_since.setdefault(session_id, now)
                if now - first >= GONE_GRACE_S:
                    entries.pop(session_id, None)
                    self._gone_since.pop(session_id, None)
                    dropped.append(session_id)
            if dropped:
                self._save()
                logger.info("hidden chats: Orca closed %s; dropped from the hidden set", ", ".join(dropped))
        return dropped


def _doors(body: dict, door: str) -> list[str] | None:
    """The body's ``doors`` (a list of names), or this door when there is none; None when malformed."""
    if "doors" not in body or body["doors"] is None:
        return [door]
    doors = body["doors"]
    if not isinstance(doors, list) or not doors or len(doors) > MAX_DOORS:
        return None
    if not all(isinstance(d, str) and d.strip() and len(d) <= 64 for d in doors):
        return None
    return sorted({d.strip() for d in doors})


def mount(app, lane, *, door: str | None) -> None:
    """GET /api/hidden, POST /api/chats/{id}/hide and .../show, for the door ``app`` serves (the tree is the
    lane's: GET /api/tree moves this door's hidden chats into their workspace's ``hidden`` fold)."""
    from fire_engine.app import _json_body
    from fire_engine.handoff import HandoffChatMissing
    from fire_engine.lane import ChatNotAllowed
    from fire_engine.orca_chat import OrcaCallError
    from fire_engine.orca_rpc import OrcaUnavailable

    name = door or "fire"
    lane.door = name

    @app.get("/api/hidden")
    async def hidden_chats():
        """This door's hidden chats (they keep running in Orca), newest first."""
        return {"door": name, "hidden": lane.hidden_chats.view(name)}

    @app.post("/api/chats/{session_id}/hide")
    async def hide_chat(session_id: str, request: Request):
        """Hide the chat in this door (or the named ``doors``): it leaves the panes and the ordinary list and keeps
        running; nothing is sent to Orca. Answers the doors it is hidden in."""
        doors = _doors(await _json_body(request), name)
        if doors is None:
            return JSONResponse({"ok": False, "error": "doors must be a list of door names."}, status_code=400)
        try:
            return await lane.hide_chat(session_id, doors)
        except ChatNotAllowed as exc:
            return JSONResponse({"ok": False, "error": str(exc)}, status_code=403)
        except HandoffChatMissing as exc:
            return JSONResponse({"ok": False, "error": str(exc)}, status_code=404)
        except (OrcaUnavailable, OrcaCallError) as exc:
            return JSONResponse({"ok": False, "error": str(exc)}, status_code=503)

    @app.post("/api/chats/{session_id}/show")
    async def show_chat(session_id: str, request: Request):
        """Show a hidden chat again in this door (or the named ``doors``). Answers the doors it is still hidden in."""
        doors = _doors(await _json_body(request), name)
        if doors is None:
            return JSONResponse({"ok": False, "error": "doors must be a list of door names."}, status_code=400)
        try:
            return lane.show_chat(session_id, doors)
        except ChatNotAllowed as exc:
            return JSONResponse({"ok": False, "error": str(exc)}, status_code=403)

    # A new chat in any folder: the New chat dialog's "Add project" routes sit with the lifecycle's own
    # (fire_engine/projects.py).
    from fire_engine import projects

    projects.mount(app, lane)
