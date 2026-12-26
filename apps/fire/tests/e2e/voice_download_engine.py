"""The voice's download, replayed on the real engine (voice_download_replay.py): its queue, its order, its one answer to
"is the voice ready?" and its routes are the engine's own; only the bytes, the setting up and the checks are played by the
clock, so nothing is fetched, no model loads and nothing speaks.

    POST /api/replay {"voice": "light"|"better", "fail": box id?, "have": [box ids], "speed": n, "press": false?}
        a fresh machine again, with ``have`` already on it, then the person's press (unless ``press`` is false). ``speed``:
        how many times faster than life it is played; the time left stays the one a person would read.
    POST /api/replay/go   {"to": box id, "at": "downloading"|"setting-up"|"checking"|"ready", "part": 0-1}
        straight there, and hold, for a picture; {} plays on
    GET  /replay          the page to watch it on (voice_download_replay.html)

The sizes are the recipes' own; the network is a steady 12 MB a second, and a voice takes 20 seconds to set up and 25 to
check. Those three are made up.
"""

from __future__ import annotations

import sys
import threading
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
ENGINE = HERE.parents[3] / "engine"
sys.path.insert(0, str(ENGINE))
sys.path.append(str(HERE.parents[3] / "tools"))
from engine_env import fence  # noqa: E402
fence(world=False)

from fastapi import Request  # noqa: E402
from fastapi.responses import FileResponse, HTMLResponse  # noqa: E402

from fire_engine import chat_speech, first_run, voice_boxes, voice_engines, voice_ready  # noqa: E402
from fire_engine.boxes import receipts, recipes, routes, runner, tiers  # noqa: E402

NETWORK, SETTING_UP_S, CHECKING_S, STEP_S = 12e6, 20.0, 25.0, 0.05
first_run.sense_mac = lambda: {"chip": "Apple M4", "memoryGb": 16, "languages": ["en-US"]}

READY: set[str] = set()
FAIL: set[str] = set()


class Replay(runner.Downloads):
    """The engine's queue; what a box's install does is played by a clock that can stop and jump."""

    def __init__(self) -> None:
        super().__init__(start_reason=lambda box_id: None)
        self.speed_up = 20.0
        self.hold = threading.Event()
        self.hold.set()
        self.target: tuple[str, str, float] | None = None
        self.life = 0.0  # seconds of a person's time
        self._pace = runner.Pace(lambda: self.life)

    def _there(self, box: str, state: str, part: float) -> bool:
        """Whether a jump ends here; until then nothing waits."""
        if self.target is None or self.target[0] != box or self.target[1] != state or part < self.target[2]:
            return self.target is None
        self.target = None
        self.hold.clear()
        return True

    def _spend(self, job: runner.Job, state: str, seconds: float, at) -> None:
        begun, steps = 0.0, 0
        while begun < seconds:
            if job.abort.aborted:
                raise runner.Aborted("Aborted")
            still = self._there(job.recipe.id, state, begun / seconds)
            at(begun / seconds)
            if still:
                self.hold.wait()
                time.sleep(STEP_S)
            # The pace counts what one read of the network brings, so a step of life is never longer than that.
            step = STEP_S * self.speed_up if state != "downloading" else min(STEP_S * self.speed_up, seconds - begun)
            begun, self.life, steps = begun + step, self.life + step, steps + 1
        at(1.0)

    def _run(self, job: runner.Job) -> None:
        box, layout = job.recipe.id, self.layout()
        total = tiers.size(box)
        try:
            self._spend(job, "downloading", total / NETWORK, lambda part: self._report(job, "downloading", int(total * part), total))
            self._spend(job, "setting-up", SETTING_UP_S, lambda part: self._report(job, "setting-up", total, total))
            self._spend(job, "checking", CHECKING_S, lambda part: self._report(job, "verifying", total, total))
            if box in FAIL:
                FAIL.discard(box)
                raise runner.BoxError("The network went away.")
            READY.add(box)
            receipts.unproven_path(layout, box).unlink(missing_ok=True)
            with self._lock:
                job.entry.state = "ready"
        except runner.Aborted:
            pass
        except runner.BoxError as err:
            with self._lock:
                job.entry.state, job.entry.error = "failed", str(err)
        finally:
            receipts.coming(layout, box, False)
            self._changed(settled=True)


runner.CHUNK = 1 << 30  # a step of the played clock brings many reads at once
manager = Replay()
routes._downloads = manager


def _status(box_id: str, layout=None) -> receipts.Status:
    return receipts.Status("ready") if box_id in READY else receipts.Status("missing", "It isn't here yet.")


receipts.box_status = _status
receipts.status = lambda layout, recipe: _status(recipe.id)
runner.Downloads._here = staticmethod(lambda layout, recipe: recipe.id in READY)
voice_boxes.BOX_LIST = tuple(voice_boxes.Box(**{**box.__dict__, "installed": (lambda key=box.id: key in READY)}) for box in voice_boxes.BOX_LIST)
voice_boxes.BY_ID = {box.id: box for box in voice_boxes.BOX_LIST}
voice_ready._opens = lambda ears, voice: receipts.boxes_ready(["core", ears, voice])
voice_ready.answer.__kwdefaults__["opens"] = voice_ready._opens
chat_speech._engine_available = lambda engine: engine in READY
chat_speech._ears_installed = lambda ears: ears in READY

#: No voice's files are here to be listed, so each engine has one voice, a name; its sample is a recorded clip.
VOICES = {"chatterbox": {"id": "chatterbox:en-ada", "name": "Ada"}, "kitten": {"id": "kitten:en.ada", "name": "Ada"}}
_stores = voice_engines.stores


def stores(*args, **kwargs) -> dict:
    found = _stores(*args, **kwargs)
    for engine, voice in VOICES.items():
        row = {**voice, "lang": "English", "language": "en", "gender": "", "vibe": "", "default": True}
        found[engine].catalog = lambda row=row: [dict(row)]
        found[engine].pool = lambda row=row: {row["id"]}
        found[engine].default_voice = lambda row=row: row["id"]
    return found


voice_engines.stores = stores
SAMPLE = ENGINE / "fire_engine/boxes/samples/check.wav"

_mount = voice_boxes.mount


def _again(have: list[str]) -> None:
    """A fresh machine: nothing on its way, nothing here but ``have``."""
    manager.target = None
    manager.hold.set()
    for row in manager.list():
        manager.cancel(row["id"])
    manager.wait_idle(10)
    manager._entries.clear()
    manager._ran.clear()
    manager._pace = runner.Pace(lambda: manager.life)
    READY.clear()
    READY.update(have)
    FAIL.clear()
    layout = manager.layout()
    for path in layout.receipts.glob("*.json"):
        path.unlink()


def _mount_replay(app) -> None:
    @app.get("/api/voices/{voice_id}/preview")
    async def hear(voice_id: str):  # no model is here to speak: a recorded clip stands in for the voice
        return FileResponse(SAMPLE)

    _mount(app)

    @app.get("/replay")
    async def page():
        return HTMLResponse((HERE / "voice_download_replay.html").read_text())

    @app.post("/api/replay")
    def begin(body: dict):
        _again(list(body.get("have") or []))
        manager.speed_up = float(body.get("speed") or 20)
        if body.get("fail"):
            FAIL.add(body["fail"])
        if body.get("press", True):
            voice = {"light": "kitten", "better": "chatterbox"}[body.get("voice") or "better"]
            if not READY:
                manager.first_launch(lambda: {"language": "en", "group": "EN", "boxes": ["core", "unified", "kitten"]})
            if voice not in READY:
                manager.start(voice)
        manager._changed(settled=True)
        return {"ok": True}

    @app.post("/api/replay/go")
    async def go(request: Request):
        body = await request.json()
        manager.target = (body["to"], body["at"], float(body.get("part") or 0)) if body.get("to") else None
        manager.hold.set()
        return {"ok": True}


voice_boxes.mount = _mount_replay

if __name__ == "__main__":
    from fire_engine.__main__ import main

    raise SystemExit(main())
