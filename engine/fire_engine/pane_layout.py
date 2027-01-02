"""The Mac's arrangement of panes, for a paired iPad or iPhone or another app on this computer to take; an iPad's, for
an iPhone.

The page keeps its panes (Orca's groups, their splits, each pane's tabs in order) in its own storage
(packages/transcript/src/orca/store/split-store.ts, the ``fire.split-layout`` keys). Storage is per origin, so Fire on a
paired device (the phone door, fire_engine/phone_door.py) never saw the Mac's and started with every chat in one row.
Here the engine keeps the Mac window's copy, and one for each paired iPad:

  GET  /api/panes/layout    {ok, mac, keeps, stamp, keys: {key: text}}   mac: this door is the Mac's own window;
                            keeps: this page sends its panes (the Mac's window, an iPad). ?opening=1: the page is opening
  PUT  /api/panes/layout    {keys: {key: text}, used}  those only  -> {ok, stamp}
  POST /api/panes/used      a press or a key of the user there  -> {ok}
  POST /api/panes/taken     {stamp}  a paired device or another app, as it takes that arrangement  -> {ok}; 409 when it
                            is not the latest any more

One way, and who takes from whom (``PaneLayout.source``):

  the computer   from nobody
  another app    from the computer (its own door on this machine), as its page opens and at no other moment: a page
                 that does not say it is opening has nothing to take. One limited to a folder of its own (its door's
                 module has a ``desk_folder``) takes the closed chats and keeps its own panes ("panes": false)
  an iPad        from the computer
  an iPhone      from the computer or an iPad, whichever the user used last

Nothing takes from an iPhone or another app: they keep nothing here. The chats closed where a device takes from go with
the arrangement: the device says which one it takes, and its closed chats are those from then on
(fire_engine/hidden_chats.py ``take``).
``stamp`` changes when the arrangement changes: which chats are open or closed, in which groups and splits, in what
order. Which tab or pane has focus (``activeTabId``, ``recentTabIds``, ``focusedGroupId``, the groups' ``focused``)
changes with every click, a voice turn or an agent moving focus; the keys keep the latest, the stamp stays, so an iPad
the user rearranged keeps its own. An iPhone shows one chat, the one in front, so its stamp also says where it takes
from and changes when the user puts another chat in front there. A device takes when the stamp differs from the one it
last took, on open; otherwise it keeps its own (packages/transcript/src/orca/store/split-carry.ts).

"Used" is the user at that screen: a press or a key in the page that the browser says came from a person
(packages/fire-floor/src/pane-carry.ts; an agent's presses in the window do not), or a message spoken or typed there
(``ChatLane.on_user_turn``). An agent at work, or the app merely open, is not.
"""

from __future__ import annotations

import hashlib
import json
import logging
import secrets
import threading
from dataclasses import dataclass, field
from pathlib import Path

from fastapi import Request
from fastapi.responses import JSONResponse

from fire_engine.hidden_chats import PHONE
from fire_engine.paired_device import PairedDevice, paired_device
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


@dataclass
class _Kept:
    """One window's last arrangement. ``front``: where focus was when the user last used it; ``turn`` counts its changes."""

    stamp: str | None = None
    keys: dict[str, str] = field(default_factory=dict)
    front: dict = field(default_factory=dict)
    turn: int = 0

    @classmethod
    def read(cls, raw: object) -> _Kept:
        if not isinstance(raw, dict) or not isinstance(raw.get("keys"), dict) or not isinstance(raw.get("stamp"), str):
            return cls()
        front, turn = raw.get("front"), raw.get("turn")
        keys = {k: v for k, v in raw["keys"].items() if _key(k) and isinstance(v, str)}
        return cls(raw["stamp"], keys, front if isinstance(front, dict) else focus(keys), turn if isinstance(turn, int) else 0)

    def saved(self) -> dict:
        return {"stamp": self.stamp, "keys": self.keys, "front": self.front, "turn": self.turn}

    def touched(self) -> bool:
        """The user used this window: another chat in front since they last did is a change an iPhone takes."""
        front = focus(self.keys)
        if front == self.front:
            return False
        self.front = front
        self.turn += 1
        return True


MAC = ""  # the Mac's window, among the iPads' ids


class PaneLayout:
    """One per engine state folder: the last arrangement of the Mac's window and of each paired iPad, kept in one
    file, and which of them the user used last."""

    def __init__(self, state_root: Path) -> None:
        self.path = Path(state_root) / FILE
        self._kept: dict[str, _Kept] = {MAC: _Kept()}
        self._used: list[str] = []  # the windows the user used, last one first
        try:
            raw = json.loads(self.path.read_text())
            if isinstance(raw, dict):
                ipads, used = raw.get("ipads"), raw.get("used")
                self._kept = {MAC: _Kept.read(raw), **{k: _Kept.read(v) for k, v in (ipads if isinstance(ipads, dict) else {}).items()}}
                self._used = [k for k in used if isinstance(k, str)] if isinstance(used, list) else []
        except FileNotFoundError:
            pass
        except (OSError, ValueError) as exc:
            logger.warning("pane layout: %s can't be read (%s); none kept", self.path, exc)

    def source(self, device: PairedDevice | None = None) -> tuple[str | None, dict]:
        """Where this window takes its panes from (None: the Mac's window, else an iPad's id) and what is there."""
        with _LOCK:
            who = MAC
            if device and device.iphone:
                who = next((k for k in self._used if k in self._kept and self._kept[k].stamp is not None), MAC)
            kept = self._kept[who]
            stamp = kept.stamp
            if stamp is not None and device and device.iphone:
                stamp = hashlib.sha256(json.dumps([who, stamp, kept.turn]).encode()).hexdigest()[:16]
            return who or None, {"stamp": stamp, "keys": dict(kept.keys)}

    def view(self, device: PairedDevice | None = None) -> dict:
        return self.source(device)[1]

    def put(self, keys: dict[str, str], who: str = MAC, *, used: bool = False) -> str | None:
        """Keeps a window's arrangement; a new stamp only when the arrangement differs from the one kept, not where
        focus is. ``used``: the user pressed or typed there since it last sent."""
        with _LOCK:
            kept = self._kept.setdefault(who, _Kept())
            changed = keys != kept.keys or kept.stamp is None
            if changed:
                if kept.stamp is None:
                    kept.front = focus(keys)
                if kept.stamp is None or arrangement(keys) != arrangement(kept.keys):
                    kept.stamp = secrets.token_hex(8)
                kept.keys = dict(keys)
            if used and kept.touched() or changed:
                self._save()
            return kept.stamp

    def used(self, who: str = MAC) -> None:
        """The user did something in that window: it is the one used last."""
        with _LOCK:
            kept = self._kept.get(who)
            moved = bool(kept) and kept.touched()
            if self._used[:1] != [who]:
                self._used = [who, *(k for k in self._used if k != who)]
                moved = True
            if moved:
                self._save()

    def changed(self, who: str = MAC) -> None:
        """A chat closed or brought back there: a new stamp for the arrangement kept (none kept yet: none to take)."""
        with _LOCK:
            kept = self._kept.get(who)
            if kept and kept.stamp is not None:
                kept.stamp = secrets.token_hex(8)
                self._save()

    def forget_device(self, device_id: str) -> None:
        with _LOCK:
            known = self._kept.pop(device_id, None) is not None or device_id in self._used
            if known:
                self._used = [k for k in self._used if k != device_id]
                self._save()

    def _save(self) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        ipads = {who: kept.saved() for who, kept in self._kept.items() if who != MAC}
        write_private_text(self.path, json.dumps({**self._kept[MAC].saved(), "ipads": ipads, "used": self._used},
                                                 ensure_ascii=False, sort_keys=True))


def focus(keys: dict[str, str]) -> dict:
    """Where focus is in each key: the pane or group in front, and the tab in front of each pane."""
    def pick(value, path=""):
        if not isinstance(value, dict):
            return {}
        found = {}
        for k, v in value.items():
            if k in FOCUS and k != "recentTabIds":
                found[f"{path}{k}"] = v
            else:
                found.update(pick(v, f"{path}{k}/"))
        return found
    out = {}
    for key, text in keys.items():
        try:
            out[key] = pick(json.loads(text))
        except ValueError:
            continue
    return out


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


def mount(app, state_root: Path, *, door: str, limited: bool = False) -> None:
    """The routes on every door: the Mac's own window and a paired iPad keep theirs, paired devices and other apps take."""
    layout = store(state_root)
    mac = writes(door)

    def keeper() -> str | None:
        """Whose arrangement this page keeps here: the Mac's window's or an iPad's; None: nobody's (an iPhone, another
        app)."""
        if mac:
            return MAC
        device = paired_device.get()
        return device.id if device and not device.iphone else None

    def used() -> None:
        if (who := keeper()) is not None:
            layout.used(who)

    app.state.lane.on_user_turn = used

    @app.get("/api/panes/layout")
    async def pane_layout(opening: bool = False):
        view = layout.view(paired_device.get())
        if not mac and door != PHONE:  # another app
            if not opening:
                view = {"stamp": None, "keys": {}}
            elif limited:
                view = {"stamp": view["stamp"], "keys": {}, "panes": False}
        return {"ok": True, "mac": mac, "keeps": keeper() is not None, **view}

    @app.put("/api/panes/layout")
    async def set_pane_layout(request: Request):
        who = keeper()
        if who is None or "authorization" in request.headers:
            return JSONResponse({"ok": False, "code": "not_kept", "message": "Only the computer's window and an iPad keep their panes here."},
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
        return {"ok": True, "stamp": layout.put(keys, who, used=body.get("used") is True)}

    @app.post("/api/panes/used")
    async def panes_used(request: Request):
        if keeper() is None or "authorization" in request.headers:
            return JSONResponse({"ok": False, "code": "not_kept", "message": "Nothing takes from here."}, status_code=403)
        used()
        return {"ok": True}

    @app.post("/api/panes/taken")
    async def panes_taken(request: Request):
        device = paired_device.get()
        if mac or (device is None and door == PHONE) or "authorization" in request.headers:
            return JSONResponse({"ok": False, "code": "not_a_device", "message": "Only a paired device or another app takes panes."},
                                status_code=403)
        try:
            body = json.loads(await request.body() or b"{}")
        except ValueError:
            body = None
        stamp = body.get("stamp") if isinstance(body, dict) else None
        if not isinstance(stamp, str) or not stamp:
            return _bad("stamp must be the arrangement's.")
        source, latest = layout.source(device)
        if stamp != latest["stamp"]:
            return JSONResponse({"ok": False, "code": "changed", "message": "The panes changed since."}, status_code=409)
        lane = app.state.lane
        if lane.hidden_chats.take(source, door) and device:
            layout.changed(device.id)
        lane.on_view_change()
        return {"ok": True}


__all__ = ["FILE", "PREFIX", "PaneLayout", "mount", "store", "writes"]
