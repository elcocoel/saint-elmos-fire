"""Fire's engine and page for the squeezed-text check (tools/check-squeeze.mjs), on a machine as small and as unlucky as
a test asks.

    .venv/bin/python apps/fire/tests/e2e/squeeze_engine.py orca <web-dist> <port> <world.json>   a made-up Orca, its five
                                                            screens and its bots (orca_screens_engine.py), no composer
    .venv/bin/python apps/fire/tests/e2e/squeeze_engine.py chats <web-dist> <port>   chats with their composer and every
                                                            state a row can show (tools/ui-gate/fixture_engine.py)

* **The machine** has ``FIRE_SQUEEZE_MEMORY_GB`` of memory (8 unless set), never this one's.
* **No voice engine is on it**, whatever this disk has, until a test says so: ``POST /test-fixture/boxes`` with
  ``{"<box id>": {"state": "ready" | "queued" | "downloading" | "verifying" | "setting-up" | "failed", "error": "..."}}``
  replaces what the engine's download queue says. Nothing is downloaded, and a press on Download changes nothing.
"""
import atexit
import os
import runpy
import shutil
import sys
import tempfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[3]
sys.path[:0] = [str(ROOT / "engine/tests"), str(ROOT / "engine")]
sys.path.append(str(ROOT / "tools"))
from engine_env import fence  # noqa: E402

fence()  # live, keep and the installed Orca off before the engine reads them
for name in ("HOME", "FIRE_DIR", "FIRE_STATE", "FIRE_MODELS"):
    os.environ[name] = tempfile.mkdtemp(prefix=f"squeeze-{name.lower()}-")
    atexit.register(shutil.rmtree, os.environ[name], ignore_errors=True)

from fastapi import Request  # noqa: E402

from fire_engine import app as routes  # noqa: E402
from fire_engine import first_run, voice_boxes  # noqa: E402
from fire_engine.boxes import recipes  # noqa: E402
from fire_engine.boxes import routes as box_routes  # noqa: E402

MEMORY = float(os.environ.get("FIRE_SQUEEZE_MEMORY_GB") or 8)
STATES: dict[str, dict] = {}


def _entry(box_id: str) -> dict:
    total = int(recipes.load(box_id).bytes_total) if box_id in recipes.ORDER else 3_100_000_000
    given = STATES[box_id]
    done = {"queued": 0, "downloading": total * 4 // 10}.get(given["state"], total)
    return {"id": box_id, "bytesDone": done, "bytesTotal": total, **given}


class Queue:
    """The download queue's answers, as a test set them."""

    def __init__(self) -> None:
        self.listeners: set = set()  # view_changes.running adds its own

    def list(self) -> list[dict]:
        return [_entry(box_id) for box_id in STATES]

    def start(self, box_id: str) -> dict:
        return {"ok": True, "id": box_id}

    def cancel(self, box_id: str) -> bool:
        return False


QUEUE = Queue()
box_routes.downloads = lambda: QUEUE
voice_boxes.this_macs_memory_gb = lambda: MEMORY
first_run.sense_mac = lambda: {"chip": "Apple M1", "memoryGb": round(MEMORY), "languages": ["en-US"]}
voice_boxes.BOX_LIST = tuple(
    voice_boxes.Box(**{**box.__dict__, "installed": (lambda key=box.id: STATES.get(key, {}).get("state") == "ready")})
    for box in voice_boxes.BOX_LIST)
voice_boxes.BY_ID = {box.id: box for box in voice_boxes.BOX_LIST}


class Boxes:
    def mount(self, app) -> None:
        @app.post("/test-fixture/boxes")
        async def boxes(request: Request):
            STATES.clear()
            STATES.update(await request.json())
            for heard in tuple(QUEUE.listeners):
                heard(True)
            return {"downloads": QUEUE.list()}


_create = routes.create_app
routes.create_app = lambda *args, modules=(), **kwargs: _create(*args, modules=[*modules, Boxes()], **kwargs)

if __name__ == "__main__":
    kind, dist, port, *world = sys.argv[1:]
    script, args = {"orca": (HERE / "orca_screens_engine.py", [*world, dist, port]),
                    "chats": (ROOT / "tools/ui-gate/fixture_engine.py", [str(ROOT), dist, port])}[kind]
    sys.argv = [str(script), *args]
    runpy.run_path(str(script), run_name="__main__")
