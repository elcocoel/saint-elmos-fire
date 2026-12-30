"""Fire's own settings, the same on every device Fire is open on.

Fire's window on the Mac and Fire on a paired iPad or iPhone (the phone door, fire_engine/phone_door.py) load the same page
from this engine, but each kept its settings in its own browser: a new device started on the default voice box, voice
and theme, and the user set everything again. The settings live here instead, one set for every door of Fire's kind
(not another app's), and every open Fire page follows a change made on any of them within a second.

  GET  /api/settings/shared            {ok, revision, values: {key: text}}
  POST /api/settings/shared            {values: {key: text | null}, writer?: id}  -> {ok, revision, values}
                                       a key set to null goes back to its default; the last write wins per key

After a change, every open Fire page gets ``{event: "shared_settings", revision, values, writer}`` on the socket it
already holds (fire_engine/surface.py), and puts the new values in place (packages/surface/src/shared-settings.ts). The
page keeps them in its own storage too, so it draws with them before the engine answers.

Only the keys in ``KEYS`` are kept: Fire's settings, not what differs by device (the panel's width, which panel is
open, unsent drafts) and not the arrangement of panes (that is another change). Each value is the page's own text for
the key, at most ``MAX_VALUE`` bytes.
"""

from __future__ import annotations

import json
import logging
import threading
from pathlib import Path

from fastapi import Request
from fastapi.responses import JSONResponse

from saint_elmo_kit.registry import write_private_text

logger = logging.getLogger(__name__)

FILE = "fire_settings.json"
VOICE_BOX = "switchboard:speech-pipeline"
#: The settings every Fire device shares (the page's storage keys; packages/surface/src/shared-settings.ts SHARED_KEYS).
KEYS = frozenset({
    # the voice: the voice box (Kokoro, Kitten…), conversation or push-to-talk, the voice picker's "this chat / all"
    VOICE_BOX, "switchboard:voice-mode", "fire:voice-picker-scope",
    # the look: theme and mode, Fire's appearance (text size, fonts, contrast…), the chosen theme's
    # compiled copy when it is a made one (the themes themselves are files: theme_routes.py)
    "constellation.appearance.themeId", "constellation.appearance.mode", "fire.appearance", "fire:made-themes:v1",
    # the chat and the panel: the chat's width, the model line, the workspace list's options
    "fire.chat-width", "fire.panel-model-line", "fire.sidebar.duplicate-pins",
    "fire.sidebar.hide-other-devices",
    # the terminal: its behaviour and its look (its GPU and Option key stay each device's own: fire.terminal.device)
    "fire.terminal.preferences", "fire.terminal.appearance",
})
MAX_VALUE = 256 * 1024
MAX_BODY = 1024 * 1024
_LOCK = threading.Lock()


class FireSettings:
    """One per engine state folder, shared by every Fire door: the values and their revision, kept in one file."""

    def __init__(self, state_root: Path) -> None:
        self.path = Path(state_root) / FILE
        self.doors: set[str] = set()
        self._values: dict[str, str] = {}
        self.revision = 0
        try:
            raw = json.loads(self.path.read_text())
            values = raw.get("values") if isinstance(raw, dict) else None
            if isinstance(values, dict):
                self._values = {k: v for k, v in values.items() if k in KEYS and isinstance(v, str)}
            if isinstance(raw, dict) and isinstance(raw.get("revision"), int):
                self.revision = raw["revision"]
        except FileNotFoundError:
            pass
        except (OSError, ValueError) as exc:
            logger.warning("fire settings: %s can't be read (%s); starting from the defaults", self.path, exc)

    def view(self) -> dict:
        with _LOCK:
            return {"revision": self.revision, "values": dict(self._values)}

    def apply(self, values: dict[str, str | None]) -> tuple[dict, dict[str, str | None]]:
        """Applies the keys that change; answers the store now and what changed (null: back to the default)."""
        with _LOCK:
            changed: dict[str, str | None] = {}
            for key, value in values.items():
                if value is None:
                    if key in self._values:
                        del self._values[key]
                        changed[key] = None
                elif self._values.get(key) != value:
                    self._values[key] = value
                    changed[key] = value
            if changed:
                self.revision += 1
                self.path.parent.mkdir(parents=True, exist_ok=True)
                write_private_text(self.path, json.dumps({"revision": self.revision, "values": self._values},
                                                         ensure_ascii=False, sort_keys=True))
            return {"revision": self.revision, "values": dict(self._values)}, changed


_stores: dict[Path, FireSettings] = {}


def store(state_root: Path) -> FireSettings:
    """The engine's store for this state folder: every door that shares the folder shares it."""
    root = Path(state_root).resolve()
    with _LOCK:
        made = _stores.get(root)
        if made is None:
            made = _stores[root] = FireSettings(root)
        return made


def _bad(message: str, status: int = 400) -> JSONResponse:
    return JSONResponse({"ok": False, "code": "invalid_arguments", "message": message}, status_code=status)


def mount(app, state_root: Path, *, door: str) -> None:
    """The routes on a door of Fire's kind; its pages follow every change through the engine's surface relay."""
    settings = store(state_root)
    settings.doors.add(door)

    @app.get("/api/settings/shared")
    async def shared_settings():
        return {"ok": True, **settings.view()}

    @app.post("/api/settings/shared")
    async def set_shared_settings(request: Request):
        raw = await request.body()
        if len(raw) > MAX_BODY:
            return _bad("The settings are too large.", 413)
        try:
            body = json.loads(raw or b"{}")
        except ValueError:
            body = None
        values = body.get("values") if isinstance(body, dict) else None
        if not isinstance(values, dict) or not values:
            return _bad("values must name at least one setting.")
        unknown = sorted(k for k in values if k not in KEYS)
        if unknown:
            return _bad(f"Not a shared setting: {', '.join(unknown)}.")
        if any(v is not None and (not isinstance(v, str) or len(v.encode()) > MAX_VALUE) for v in values.values()):
            return _bad(f"Each value is text of at most {MAX_VALUE // 1024} KB, or null.")
        writer = body.get("writer") if isinstance(body.get("writer"), str) else None
        now, changed = settings.apply(values)
        if VOICE_BOX in changed:
            from fire_engine.boxes.routes import voice_chosen
            voice_chosen()
        if changed:
            relay = getattr(request.app.state, "surface", None)
            if relay is not None:
                relay.broadcast({"event": "shared_settings", "revision": now["revision"], "values": changed,
                                 **({"writer": writer[:64]} if writer else {})}, doors=settings.doors)
        return {"ok": True, **now}
