"""Setup's preview engine: the real engine, ``python -m fire_engine``, as on a fresh machine, with the stand-ins a person
needs to judge setup without touching this one:

* **The machine**: ``FIRE_TEST_MAC`` (JSON: chip, memoryGb, languages), never this one.
* **No voice box installed** until setup downloads it: the downloads seam's routes are stubbed as in
  first_run_engine.py (queued → downloading → verifying → setting-up → ready over ``FIRE_TEST_DOWNLOAD_S`` seconds).
  Nothing is downloaded.
* **The agent apps**: ``FIRE_TEST_APPS`` (JSON: a list of ``{"id", "state"}``; ``state`` is ``connected``,
  ``signed-in`` (on this machine, ready to connect), ``signed-out`` (on this machine, its sign-in waiting; Hermes's own
  step is finishing its setup) or ``missing`` (not on this machine: offered with its install). Rows have the engine's
  own shape (connection_setup). A sign-in pressed in setup lands ``FIRE_TEST_SIGN_IN_S`` seconds later, as if the
  person finished it in the app; an install lands after ``FIRE_TEST_INSTALL_S`` seconds, signed out; Connect connects
  after ``FIRE_TEST_JOIN_S`` seconds.
  No app is started, opened or installed. ``POST /api/preview/reset`` puts it all back as it started.

    .venv/bin/python apps/fire/tests/e2e/setup_preview_engine.py --door fire=<port> --no-warm   (from engine/)

``FIRE_ENGINE_ROOT`` runs another checkout's engine (an older release's, for a side-by-side).
"""

from __future__ import annotations

import asyncio
import json
import os
import sys
import time
from pathlib import Path

ENGINE = Path(os.environ.get("FIRE_ENGINE_ROOT") or Path(__file__).resolve().parents[4] / "engine")
sys.path.insert(0, str(ENGINE))
sys.path.append(str(Path(__file__).resolve().parents[4] / "tools"))
from engine_env import fence  # noqa: E402
fence(world=False)  # no Orca on this fresh machine, not even a scratch world's; never the installed one (tools/engine_env.py)

from fastapi.responses import JSONResponse  # noqa: E402

from fire_engine import connection_setup, first_run, language_addon, voice_boxes  # noqa: E402
from fire_engine.boxes import libraries, receipts, recipes  # noqa: E402
from fire_engine.homes import routes  # noqa: E402

SECONDS = float(os.environ.get("FIRE_TEST_DOWNLOAD_S") or 4)
SIGN_IN_S = float(os.environ.get("FIRE_TEST_SIGN_IN_S") or 6)
INSTALL_S = float(os.environ.get("FIRE_TEST_INSTALL_S") or 5)
JOIN_S = float(os.environ.get("FIRE_TEST_JOIN_S") or 1)
READY: set[str] = set()  # nothing is downloaded before the press
DOWNLOADS: dict[str, dict] = {}


def _installed(box_id: str) -> bool:
    row = DOWNLOADS.get(box_id)
    if row is not None:
        _now(row)
    return box_id in READY


voice_boxes.BOX_LIST = tuple(voice_boxes.Box(**{**box.__dict__, "installed": (lambda key=box.id: _installed(key))})
                             for box in voice_boxes.BOX_LIST)
voice_boxes.BY_ID = {box.id: box for box in voice_boxes.BOX_LIST}
_box_status = receipts.box_status


def _status(box_id: str, layout=None) -> receipts.Status:
    if box_id in recipes.ORDER:
        return receipts.Status("ready" if _installed(box_id) else "missing")
    return _box_status(box_id, layout)


receipts.box_status = _status


# The window's Python as a download of Fire brings it: turn detection's layer still to come with the first boxes. (This
# checkout's own venv has it already, and the page would show less than a person downloads.)
_wanting = libraries.wanting
libraries.wanting = lambda venv, name, *more: ([(name, "", "")] if not READY else []) if name == "turn" else _wanting(venv, name, *more)


def _size(box_id: str) -> int | None:
    box = voice_boxes.BY_ID.get(box_id)
    if box is not None:
        return int(box.size_gb * 1e9)
    if box_id in recipes.ORDER:
        return int(recipes.load(box_id).bytes_total)
    return None


def _now(row: dict) -> dict:
    if row["state"] in ("ready", "failed"):
        return row
    t = (time.monotonic() - row["since"]) / SECONDS
    total = row["bytesTotal"]
    if t >= 1:
        READY.add(row["id"])
        row.update(state="ready", bytesDone=total)
    elif t >= 0.9:
        row.update(state="setting-up", bytesDone=total)
    elif t >= 0.8:
        row.update(state="verifying", bytesDone=total)
    elif t >= 0.2:
        row.update(state="downloading", bytesDone=int(total * (t - 0.2) / 0.6))
    return row


def _stub_routes(app) -> None:
    @app.post("/api/voice-boxes/{box_id}/download")
    async def download(box_id: str):
        size = _size(box_id)
        if size is None:
            return JSONResponse({"error": f"there is no voice engine {box_id!r}"}, status_code=404)
        if box_id not in DOWNLOADS or DOWNLOADS[box_id]["state"] == "failed":
            DOWNLOADS[box_id] = {"id": box_id, "state": "queued", "bytesDone": 0, "bytesTotal": size,
                                 "since": time.monotonic()}
        return {"ok": True, "id": box_id}

    app.state.stub_download = download

    @app.post("/api/voice-boxes/{box_id}/cancel")
    async def cancel(box_id: str):
        row = DOWNLOADS.get(box_id)
        if row is None or _now(row)["state"] == "ready":
            return {"id": box_id, "cancelled": False}
        DOWNLOADS.pop(box_id, None)
        return {"id": box_id, "cancelled": True}

    @app.get("/api/voice-boxes/downloads")
    async def downloads():
        return [{k: v for k, v in _now(row).items() if k != "since"} for row in DOWNLOADS.values()]

    @app.post("/api/preview/reset")
    async def reset():
        """Back to the start, for the next look: nothing downloaded, the apps as given, no languages kept."""
        DOWNLOADS.clear()
        READY.clear()
        APPS[:] = [dict(row) for row in START]
        for path in (first_run._memory_path(), language_addon._path(), language_addon._path().with_name("outside_setup.json")):
            path.unlink(missing_ok=True)
        language_addon._kept.clear()
        return {"ok": True}


_mount = voice_boxes.mount


def _mount_with_stub(app) -> None:
    _stub_routes(app)
    _mount(app)

    async def start(box_ids: list[str]) -> list[dict]:  # setup's one press (POST /api/first-run/start), on the same stub
        for box_id in box_ids:
            await app.state.stub_download(box_id)
        return [{"id": box_id, "state": "queued"} for box_id in box_ids]

    app.state.start_voice_boxes = start


voice_boxes.mount = _mount_with_stub

# ── the agent apps, in the engine's row shape ──
NAMES = connection_setup.NAMES
AGENTS = connection_setup.AGENTS
SIGN_IN = {"hermes": "finish-hermes"}


def _really(app: dict) -> bool:
    """Whether this Fire would show that app in that state (the agents' table, the installers it has here): the stand-ins
    say how an app stands, never which apps there are."""
    key = app["id"]
    if key not in NAMES or connection_setup.acp_agents.hidden(key):
        return False
    return app["state"] != "missing" or (key in connection_setup.DOWNLOADS and connection_setup._offered(key)
                                         and connection_setup.installs_here(key))


START: list[dict] = [app for app in json.loads(os.environ.get("FIRE_TEST_APPS") or "[]") if _really(app)]
APPS: list[dict] = [dict(row) for row in START]


def _installer(key: str) -> dict:
    """What the app is and the space it takes, from platform_data where Fire has its installer."""
    try:
        app = connection_setup.platform_data.data()["installers"]["apps"][key]
        cell = connection_setup._app_cell(key) or {}
        return {"what": app["what"], **({"bytes": cell["mb"] * 1_000_000} if cell.get("mb") else {})}
    except (KeyError, TypeError):
        return {"what": "Command line"}




class PreviewSetup(routes.ConnectionSetup):
    """The apps of ``FIRE_TEST_APPS``: listed, signed in, installed and connected by the clock, never for real."""

    def __init__(self, homes, **given):
        super().__init__(homes, **given)

    def _start(self, app: dict, state: str, seconds: float) -> None:
        """A step that lands by the clock: the page hears of it then, as it does from the real engine."""
        app.update(state=state, since=time.monotonic())
        self.changed()
        asyncio.get_running_loop().call_later(seconds + 0.05, self.changed)

    def _advance(self, app: dict) -> None:
        since, now = app.get("since"), time.monotonic()
        if since is None:
            return
        if app["state"] == "signing" and now - since >= SIGN_IN_S:
            app.update(state="signed-in", since=None)
        elif app["state"] == "installing" and now - since >= INSTALL_S:
            app.update(state="signed-out", since=None)
        elif app["state"] == "joining" and now - since >= JOIN_S:
            app.update(state="connected", since=None)

    def _preview_row(self, app: dict) -> dict | None:
        key, state = app["id"], app["state"]
        if state == "missing":
            return None
        if state in ("connected", "joining"):
            row = {"id": key, "name": NAMES[key], "agent": AGENTS[key], "state": "connected" if state == "connected" else "starting",
                   "reason": "", "builtIn": True}
            return row if state == "connected" else {**row, "action": "joining", "reason": "Connecting to the app."}
        if state == "signed-in":
            reason = "Use this agent in Fire." if key in connection_setup.ACP_AGENTS else "Bring your chats here."
            return {**self._row(key, "connect", reason)}
        if state == "installing":
            return self._row(key, "installing", "Installing.")
        return self._row(key, SIGN_IN.get(key, "sign-in"))  # signed out, or signing in

    def tick(self):
        for app in APPS:
            self._advance(app)

    async def listing(self):
        self.tick()
        return [row for row in (self._preview_row(app) for app in APPS) if row]

    async def downloads(self, listed):
        return [{"id": app["id"], "name": NAMES[app["id"]], "agent": AGENTS[app["id"]], **_installer(app["id"])}
                for app in APPS if app["state"] == "missing"]

    def _app(self, key):
        return next((app for app in APPS if app["id"] == key), None)

    async def download(self, key):
        app = self._app(key)
        if app is None or app["state"] != "missing":
            return 409, {"error": "The app is already on this machine."}
        self._start(app, "installing", INSTALL_S)
        return 200, {"ok": True, "id": key, "name": NAMES[key]}

    async def act(self, key, action):
        app = self._app(key)
        if app is None:
            return 404, {"error": "Unknown app."}
        if action == "connect":
            return await self.connect(key)
        if app["state"] in ("signed-out", "signing"):
            self._start(app, "signing", SIGN_IN_S)  # the person finishes it in the app; then it lands
        return 200, {"ok": True, "id": key, "name": NAMES[key]}

    async def connect(self, key):
        app = self._app(key)
        if app is None:
            return 404, {"error": "Unknown app."}
        if app["state"] == "signed-in":
            self._start(app, "joining", JOIN_S)
        return 200, {"ok": True, "id": key, "name": NAMES[key]}

    async def handoff(self, key, failed=False):
        return 200, {"ok": True, "id": key, "name": NAMES[key]}

    async def cancel(self, key):
        return None


routes.ConnectionSetup = PreviewSetup

if os.environ.get("FIRE_TEST_MAC"):
    MAC = json.loads(os.environ["FIRE_TEST_MAC"])
    first_run.sense_mac = lambda: dict(MAC)

if __name__ == "__main__":
    from fire_engine.__main__ import main

    raise SystemExit(main())
