"""A first-run test engine (test_first_run.py): the real engine, ``python -m fire_engine``, as on a fresh Mac, with three
stand-ins for what this Mac can't be:

* **No voice box installed** until the first run downloads it. The downloads seam's routes are stubbed here: a download
  goes queued → downloading → verifying → setting-up → ready over ``FIRE_TEST_DOWNLOAD_S`` seconds, and a ready
  box counts as installed (Voice settings' rows, the first run's ``fresh`` and setup's receipt read the same). The core
  box is here from the start (on a fresh machine it comes with setup's press, as the rest do); every other
  box is not, whatever this machine has on disk: a checkout's engine/models would make the core box "installed" while a
  release archive asks to download it, which this stub answers 404. Nothing is downloaded.
  Speaking (the voice socket) still runs on this machine's own speech runtime: test_first_run.py checks it first.
* **One shipped app found**: Echo, the guide's toy app (no agent, no tokens), as a shipped connection whose bridge is
  ``FIRE_TEST_LIBRARY/echo/bridge.py``: offered on the apps pane, connected in one click from the library.
* **The Mac**: ``FIRE_TEST_MAC`` (JSON: chip, memoryGb, languages), not this one (unset: this Mac, sensed, for a
  demo).

    .venv/bin/python apps/fire/tests/e2e/first_run_engine.py --door fire=<port>   (from engine/, like python -m fire_engine)
"""

from __future__ import annotations

import asyncio
import functools
import json
import os
import sys
import time
from pathlib import Path

ENGINE = Path(__file__).resolve().parents[4] / "engine"
sys.path.insert(0, str(ENGINE))
sys.path.append(str(Path(__file__).resolve().parents[4] / "tools"))
from engine_env import fence  # noqa: E402
fence(world=False)  # no Orca on this fresh machine, not even a scratch world's; never the installed one (tools/engine_env.py)

from fastapi.responses import JSONResponse  # noqa: E402

from fire_engine import connections, first_run, voice_boxes  # noqa: E402
from fire_engine.boxes import receipts, recipes  # noqa: E402
from fire_engine.homes import routes  # noqa: E402

SECONDS = float(os.environ.get("FIRE_TEST_DOWNLOAD_S") or 4)
READY: set[str] = {"core"}  # the box every voice needs, here before setup opens
DOWNLOADS: dict[str, dict] = {}


def _installed(box_id: str) -> bool:
    """Ready once its download has run its time, whoever asks (a real runner works on its own, not on being polled)."""
    row = DOWNLOADS.get(box_id)
    if row is not None:
        _now(row)
    return box_id in READY


# ── no box installed until it is "downloaded" ──
voice_boxes.BOX_LIST = tuple(voice_boxes.Box(**{**box.__dict__, "installed": (lambda key=box.id: _installed(key))})
                             for box in voice_boxes.BOX_LIST)
voice_boxes.BY_ID = {box.id: box for box in voice_boxes.BOX_LIST}
_box_status = receipts.box_status


def _status(box_id: str, layout=None) -> receipts.Status:
    """A box with a recipe is available once its stubbed download is ready (the core box from the start), never from the
    files on this disk."""
    if box_id in recipes.ORDER:
        return receipts.Status("ready" if _installed(box_id) else "missing")
    return _box_status(box_id, layout)


receipts.box_status = _status


def _size(box_id: str) -> int | None:
    """What a box's download weighs: the voice box's figure, else its recipe's (the core box); None: no such box."""
    box = voice_boxes.BY_ID.get(box_id)
    if box is not None:
        return int(box.size_gb * 1e9)
    if box_id in recipes.ORDER:
        return int(recipes.load(box_id).bytes_total)
    return None


def _now(row: dict) -> dict:
    """A download where it stands now: a fifth waiting, three fifths downloading, then checking and setting up."""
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
    def snapshot():
        return [{k: v for k, v in _now(row).items() if k != "since"} for row in DOWNLOADS.values()]

    def publish():
        app.state.view_changes.publish("downloads", value=snapshot())

    def progress(box_id, row):
        if DOWNLOADS.get(box_id) is row:
            publish()

    @app.post("/api/voice-boxes/{box_id}/download")
    async def download(box_id: str):
        size = _size(box_id)
        if size is None:  # as the real route answers a box with no recipe
            return JSONResponse({"error": f"there is no voice engine {box_id!r}"}, status_code=404)
        if box_id not in DOWNLOADS or DOWNLOADS[box_id]["state"] == "failed":  # join one in flight
            DOWNLOADS[box_id] = {"id": box_id, "state": "queued", "bytesDone": 0, "bytesTotal": size,
                                 "since": time.monotonic()}
            loop = asyncio.get_running_loop()
            for at in (0.21, 0.5, 0.81, 0.91, 1.02):
                loop.call_later(SECONDS * at, progress, box_id, DOWNLOADS[box_id])
            publish()
        return {"ok": True, "id": box_id}

    app.state.stub_download = download

    @app.post("/api/voice-boxes/{box_id}/cancel")
    async def cancel(box_id: str):
        """As the runner's cancel (runner.Downloads.cancel): a box still on its way is dropped; a finished one stays listed
        and isn't cancelled (a failed one is cleared)."""
        row = DOWNLOADS.get(box_id)
        if row is None or _now(row)["state"] == "ready":
            return {"id": box_id, "cancelled": False}
        DOWNLOADS.pop(box_id, None)
        publish()
        return {"id": box_id, "cancelled": True}

    @app.get("/api/voice-boxes/downloads")
    async def downloads():
        return snapshot()


_mount = voice_boxes.mount


def _mount_with_stub(app) -> None:
    _stub_routes(app)  # first, so a runner landed in the engine meanwhile doesn't answer instead
    _mount(app)

    async def start(box_ids: list[str]) -> list[dict]:  # setup's one press (POST /api/first-run/start), on the same stub
        for box_id in box_ids:
            await app.state.stub_download(box_id)
        return [{"id": box_id, "state": "queued"} for box_id in box_ids]

    app.state.start_voice_boxes = start


voice_boxes.mount = _mount_with_stub

# ── Echo, found on this Mac, its connection shipped ──
ECHO = connections.Shipped("echo", "Echo", "echo", "ECHO_APP", lambda: sys.executable, lambda: True,
                           "Echo isn't on this computer.")
routes.Library = functools.partial(connections.Library, shipped={"echo": ECHO},
                                   library_dir=Path(os.environ["FIRE_TEST_LIBRARY"]))


class EchoSetup(routes.ConnectionSetup):
    """Echo connects through the library; this fixture cannot invoke native setup actions."""

    async def act(self, key, action):
        return 403, {"error": "Native app actions are disabled in the setup fixture."}

    async def download(self, key):
        return 403, {"error": "Native app actions are disabled in the setup fixture."}

    async def handoff(self, key, failed=False):
        return 403, {"error": "Native app actions are disabled in the setup fixture."}


routes.ConnectionSetup = EchoSetup

# ── the Mac: a given one, or (a demo for a person) this one, sensed ──
if os.environ.get("FIRE_TEST_MAC"):
    MAC = json.loads(os.environ["FIRE_TEST_MAC"])
    first_run.sense_mac = lambda: dict(MAC)

if __name__ == "__main__":
    from fire_engine.__main__ import main

    raise SystemExit(main())
