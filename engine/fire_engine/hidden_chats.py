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

The computer is the parent. Every paired iPad and iPhone keeps its own closed chats (``devices`` in the file, by the
id it paired with; fire_engine/paired_device.py says which one asks): an iPad's never change an iPhone's, nor the Mac's
window's (the door ``fire``). A device starts from another's, together with its panes and under the same stamp
(fire_engine/pane_layout.py says whose): when it takes that arrangement, ``take`` makes its closed chats the same. What
is closed or brought back on it afterwards is its own until the next take.

Any other app's door on this computer takes from the Mac's window the same way (its closed chats are its door's name in
``doors``), and closes and brings back for itself alone: Fire takes nothing from it.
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

from fire_engine.paired_device import paired_device

logger = logging.getLogger(__name__)

STATE_FILE = "hidden_chats.json"
VERSION = 1
#: A hidden chat missing from Orca's open tabs this long, on a second read, was closed by Orca.
GONE_GRACE_S = 10.0
MAX_DOORS = 16
#: The computer's window, and the door of the paired devices that branch from it.
MAC, PHONE = "fire", "phone"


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
        self._devices: dict[str, dict[str, int | None]] = {}  # paired device -> its closed chats: sessionId -> hiddenAt

    # ── reads ───────────────────────────────────────────────────────────────

    def _load(self) -> dict[str, dict]:
        if self._entries is None:
            entries: dict[str, dict] = {}
            devices: dict[str, dict[str, int | None]] = {}
            try:
                saved = json.loads(self.path.read_text())
                for session_id, entry in (saved.get("hidden") or {}).items():
                    doors = [d for d in entry.get("doors") or [] if isinstance(d, str) and d]
                    if isinstance(session_id, str) and session_id and doors:
                        entries[session_id] = {"doors": sorted(set(doors)), "hiddenAt": entry.get("hiddenAt")}
                devices = {device: dict(chats) for device, chats in (saved.get("devices") or {}).items()}
            except FileNotFoundError:
                pass
            except (OSError, ValueError, AttributeError, TypeError) as exc:
                logger.warning("hidden chats: %s unreadable (%s); starting empty", self.path, exc)
            self._devices = devices
            self._entries = entries
        return self._entries

    def _device(self) -> dict[str, int | None]:
        """The closed chats of the paired device that asks. One seen for the first time starts with those the Mac's
        window has closed, and those a build before each device had its own kept for the phone door."""
        entries = self._load()
        device = paired_device.get().id
        if device not in self._devices:
            self._devices[device] = {sid: e.get("hiddenAt") for sid, e in entries.items() if {MAC, PHONE} & set(e["doors"])}
            self._save()
        return self._devices[device]

    def _chats(self, door: str) -> dict[str, int | None]:
        """The door's closed chats, each with when; on the phone door, those of the device that asks."""
        if door == PHONE and paired_device.get():
            return self._device()
        return {sid: e.get("hiddenAt") for sid, e in self._load().items() if door in e["doors"]}

    def _doors_of(self, session_id: str) -> list[str]:
        doors = set((self._load().get(session_id) or {}).get("doors") or [])
        if paired_device.get():
            doors = doors - {PHONE} | ({PHONE} if session_id in self._device() else set())
        return sorted(doors)

    def hidden_in(self, door: str) -> set[str]:
        with self._lock:
            return set(self._chats(door))

    def invalidate(self) -> bool:
        with self._lock:
            kept = None if self._entries is None else (self._entries, self._devices)
            self._entries = None
            self._load()
            return kept is not None and kept != (self._entries, self._devices)

    def doors_of(self, session_id: str) -> list[str]:
        with self._lock:
            return self._doors_of(session_id)

    def view(self, door: str) -> list[dict]:
        """What GET /api/hidden answers: this door's hidden chats, newest first."""
        with self._lock:
            rows = [{"sessionId": sid, "doors": self._doors_of(sid), "hiddenAt": at} for sid, at in self._chats(door).items()]
        return sorted(rows, key=lambda r: -(r["hiddenAt"] or 0))

    # ── writes ──────────────────────────────────────────────────────────────

    def _save(self) -> None:
        entries = self._entries or {}
        payload = json.dumps({"version": VERSION, "hidden": entries, "devices": self._devices}, indent=2, sort_keys=True)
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
        doors = set(doors)
        device = paired_device.get()
        with self._lock:
            entries = self._load()
            before = set((entries.get(session_id) or {}).get("doors") or [])
            at = int(self._now() * 1000)
            if PHONE in doors:
                for chats in self._named_devices():
                    chats[session_id] = at
            if named := doors - {PHONE} if device else doors:
                # Closed in Fire already: when that was is Fire's, not another app's to change.
                when = entries[session_id].get("hiddenAt") if MAC in before - named else at
                entries[session_id] = {"doors": sorted(before | named), "hiddenAt": when}
            self._gone_since.pop(session_id, None)
            self._save()
            merged = self._doors_of(session_id)
            logger.info("hide: %s in %s", session_id, ", ".join(merged))
        self._changed(MAC in doors - before, PHONE in doors)
        return merged

    def show(self, session_id: str, doors: Iterable[str]) -> list[str]:
        """Show the chat again in ``doors``; answers the doors it is still hidden in."""
        doors = set(doors)
        device = paired_device.get()
        with self._lock:
            entries = self._load()
            before = set((entries.get(session_id) or {}).get("doors") or [])
            if PHONE in doors:
                for chats in self._named_devices():
                    chats.pop(session_id, None)
            if session_id in entries:
                left = before - (doors - {PHONE} if device else doors)
                if left:
                    entries[session_id]["doors"] = sorted(left)
                else:
                    entries.pop(session_id)
            self._save()
            still = self._doors_of(session_id)
            logger.info("show: %s (still hidden in: %s)", session_id, ", ".join(still) or "none")
        self._changed(MAC in doors & before, PHONE in doors)
        return still

    def _named_devices(self) -> list[dict[str, int | None]]:
        """Whose closed chats the door ``phone`` names: the asking device's own; from this machine, every one's."""
        return [self._device()] if paired_device.get() else list(self._devices.values())

    def _changed(self, mac: bool, phone: bool) -> None:
        """A chat closed or brought back, in a pane or not: a new stamp for the panes it goes with, so a device that
        takes them takes it."""
        from fire_engine import pane_layout

        device = paired_device.get()
        if mac:
            pane_layout.store(self.path.parent).changed()
        if phone and device:
            pane_layout.store(self.path.parent).changed(device.id)

    def take(self, source: str | None, door: str = PHONE) -> bool:
        """The device that asks (on another app's ``door``: that app) takes an arrangement: its closed chats become
        those of the Mac's window (None) or of the iPad ``source``. Whether that changed them."""
        with self._lock:
            if door != PHONE:
                return self._door_takes(door)
            mine = self._device()
            theirs = dict(self._devices[source] if source in self._devices else self._chats(MAC))
            if mine == theirs:
                return False
            mine.clear()
            mine.update(theirs)
            self._save()
            return True

    def _door_takes(self, door: str) -> bool:
        entries = self._load()
        changed = [sid for sid, e in entries.items() if (MAC in e["doors"]) != (door in e["doors"])]
        for sid in changed:
            doors = set(entries[sid]["doors"]) ^ {door}
            if doors:
                entries[sid]["doors"] = sorted(doors)
            else:
                entries.pop(sid)
        if changed:
            self._save()
        return bool(changed)

    def forget_device(self, device_id: str) -> None:
        with self._lock:
            self._load()
            if self._devices.pop(device_id, None) is not None:
                self._save()

    def forget(self, session_id: str) -> bool:
        """Out of the set in every door (Stop and close, a reopen)."""
        with self._lock:
            entries = self._load()
            self._gone_since.pop(session_id, None)
            if not self._drop(entries, session_id):
                return False
            self._save()
            return True

    def _drop(self, entries: dict[str, dict], session_id: str) -> bool:
        found = entries.pop(session_id, None) is not None
        for chats in self._devices.values():
            found = session_id in chats or found
            chats.pop(session_id, None)
        return found

    def prune(self, open_ids: set[str]) -> list[str]:
        """Drop chats Orca closed on its own side: missing from its open tabs on two reads GONE_GRACE_S apart.
        An empty list (Orca starting, or no chats) proves nothing and changes nothing."""
        if not open_ids:
            return []
        now = self._now()
        dropped: list[str] = []
        with self._lock:
            entries = self._load()
            for session_id in {*entries, *(sid for chats in self._devices.values() for sid in chats)}:
                if session_id in open_ids:
                    self._gone_since.pop(session_id, None)
                    continue
                first = self._gone_since.setdefault(session_id, now)
                if now - first >= GONE_GRACE_S:
                    self._drop(entries, session_id)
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
    from fire_engine import pane_layout
    from fire_engine.app import _json_body
    from fire_engine.handoff import HandoffChatMissing
    from fire_engine.lane import ChatNotAllowed
    from fire_engine.orca_chat import OrcaCallError
    from fire_engine.orca_rpc import OrcaUnavailable

    name = door or "fire"
    lane.door = name

    def reaches_out(doors: list[str]) -> JSONResponse | None:
        """What a paired device or another app closes or brings back stays there: only Fire's window names other doors."""
        if pane_layout.writes(name) or doors == [name]:
            return None
        who = "A phone or iPad" if name == PHONE else "This app"
        return JSONResponse({"ok": False, "error": f"{who} closes and shows chats for itself only."}, status_code=403)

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
        if (refused := reaches_out(doors)) is not None:
            return refused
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
        if (refused := reaches_out(doors)) is not None:
            return refused
        try:
            return lane.show_chat(session_id, doors)
        except ChatNotAllowed as exc:
            return JSONResponse({"ok": False, "error": str(exc)}, status_code=403)

    # A new chat in any folder: the New chat dialog's "Add project" routes sit with the lifecycle's own
    # (fire_engine/projects.py).
    from fire_engine import projects

    projects.mount(app, lane)
