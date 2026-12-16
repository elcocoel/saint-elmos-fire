"""Real Fire app, isolated fixture chats, a deterministic reply, and no model or Orca process.

HUD v1 grew it:

* chats in two workspaces: two the user uses, a coordinator's two workers (one the user has talked in, from Fire's
  record ``state/user_turns.json``), a chat waiting for the user; who started whom is Orca's own orchestration store
  (a scratch ``orchestration.db``, FIRE_ORCA_ORCHESTRATION_DB), read by the real crew route;
* a reply that is spoken: the stand-in stack answers each phrase with a short silent WAV, so the page decodes and
  plays it (the browser runs muted);
* a second door (``other``, on FIRE_HUD_E2E_PORT + 1) on the same mic lease: another app's window the user clicks.
"""
import asyncio
import copy
import io
import json
import os
import sqlite3
import sys
import tempfile
import atexit
import shutil
import time
import wave
from pathlib import Path

ROOT = Path(__file__).resolve().parents[4]
sys.path[:0] = [str(ROOT / "engine/tests"), str(ROOT / "engine")]
from conftest import FakeOrcaChat, FakeResources, FakeStack, FakeStackSession  # noqa: E402
sys.path.append(str(ROOT / "tools"))
from engine_env import fence  # noqa: E402
fence()  # live, keep and the installed Orca off before the engine reads them (tools/engine_env.py)
os.environ["FIRE_DIR"] = tempfile.mkdtemp(prefix="hud-home-")
atexit.register(shutil.rmtree, os.environ["FIRE_DIR"], ignore_errors=True)
atexit.register(shutil.rmtree, os.environ["FIRE_STATE"], ignore_errors=True)
from fire_engine import app as routes  # noqa: E402
from fire_engine.lane import ChatLane  # noqa: E402
from fire_engine.lease import MicLease  # noqa: E402
from fire_engine.orca_chat import ChatInfo, build_tree  # noqa: E402
import uvicorn  # noqa: E402

PORT = int(os.environ.get("FIRE_HUD_E2E_PORT", "8950"))
OTHER_PORT = PORT + 1
IDS = ("codex_hud_a", "codex_hud_b")
WORKER, TALKED, WAITING = "codex_hud_worker", "codex_hud_talked", "codex_hud_waiting"
CHATS = [  # id, title, workspace, state
    ("codex_hud_a", "Notebook", "HUD", "done"),
    ("codex_hud_b", "Coordinator", "HUD", "done"),
    (WORKER, "Fix the flaky tests", "HUD", "working"),
    (TALKED, "Picker rows", "HUD", "done"),
    (WAITING, "Release notes", "Docs", "waiting"),
]
NOW_MS = int(time.time() * 1000)


def orchestration_db(path: Path) -> None:
    """Orca's orchestration store, as crew.py reads it: the coordinator started both workers."""
    db = sqlite3.connect(path)
    db.executescript("""
        create table tasks (id text, task_title text);
        create table dispatch_contexts (id text, run_id text, task_id text, status text, assignee_handle text,
            creator_orca_session_id text, assignee_orca_session_id text, created_at text);
        create table runs (id text, objective text, coordinator_orca_session_id text, updated_at text);
        create table messages (from_handle text, to_handle text, created_at text);
    """)
    for n, worker in enumerate((WORKER, TALKED)):
        db.execute("insert into tasks values (?, ?)", (f"task{n}", f"Task {n}"))
        db.execute("insert into dispatch_contexts values (?, 'run1', ?, 'running', ?, 'codex_hud_b', ?, ?)",
                   (f"d{n}", f"task{n}", f"h{n}", worker, f"2026-12-14T10:0{n}:00Z"))
    db.commit()
    db.close()


def silent_wav(seconds: float = 1.2, rate: int = 16_000) -> bytes:
    out = io.BytesIO()
    with wave.open(out, "wb") as clip:
        clip.setnchannels(1)
        clip.setsampwidth(2)
        clip.setframerate(rate)
        clip.writeframes(b"\0\0" * int(seconds * rate))
    return out.getvalue()


SPOKEN: list[str] = []  # every phrase any voice socket was asked to say, for the whole run


class SpeakingSession(FakeStackSession):
    """Each phrase is a short silent WAV the page can decode and play."""
    clip = silent_wav()

    async def speak(self, text, *, generation, send_media, cancelled, voice_id=None) -> bool:
        if cancelled():
            return False
        self.spoken.append((text, generation))
        SPOKEN.append(text)
        return await send_media(self.clip, "audio/wav", generation)


class HudChat(FakeOrcaChat):
    def __init__(self, chats=CHATS):
        super().__init__(chats=[ChatInfo(key, title, "codex", workspace, state, True) for key, title, workspace, state in chats])
        self.places = {key: workspace for key, _, workspace, _ in chats}
        self.records = {key: {"items": [], "working": False} for key, *_ in chats}

    async def list_tree(self, *, allowed=None, selected=None):
        workspaces = sorted(set(self.places.values()))
        tabs = {w: [] for w in workspaces}
        for n, chat in enumerate(self.chats):
            tabs[self.places[chat.session_id]].append({
                "type": "agent-session", "sessionId": chat.session_id, "title": chat.title, "agent": chat.agent,
                "chatStatus": {"state": chat.state or "done", "mainAgent": {"stateStartedAt": NOW_MS - n * 60_000}}})
        return build_tree([{"worktree": f"r1::/tmp/{w}", "tabs": tabs[w]} for w in workspaces],
                          [{"id": f"r1::/tmp/{w}", "repoId": "r1", "projectId": "repo:r1", "displayName": w} for w in workspaces],
                          [{"id": "r1", "path": "/tmp/HUD", "displayName": "HUD"}],
                          allowed=allowed, selected=selected, captured_at=NOW_MS)

    async def history(self, session_id, limit=30):
        return copy.deepcopy(self.records[session_id])

    async def home_outline(self, session_id):
        return {"entries": []}

    async def send(self, session_id, text, *, queue=False):
        receipt = await super().send(session_id, text, queue=queue)
        page = self.records[session_id]
        def message(item_id, role, words):
            page["items"].append({"itemId": item_id, "revision": 0, "sequence": len(page["items"]) + 1,
                                  "body": {"kind": "message", "role": role, "blocks": [{"type": "text", "text": words}]}})
        message(receipt.user_item_id, "user", text)
        page["working"] = True
        def reply():
            message("answer-" + receipt.user_item_id, "assistant", "Yes. The notes are ready for review.")
        loop = asyncio.get_running_loop()
        loop.call_later(.4, reply)
        loop.call_later(2, lambda: page.update(working=False))
        return receipt


async def serve(apps):
    servers = [uvicorn.Server(uvicorn.Config(app, host="127.0.0.1", port=port, log_level="warning")) for app, port in apps]
    await asyncio.gather(*(server.serve() for server in servers))


if __name__ == "__main__":
    scratch = Path(os.environ["FIRE_STATE"])
    orchestration_db(scratch / "orchestration.db")
    os.environ["FIRE_ORCA_ORCHESTRATION_DB"] = str(scratch / "orchestration.db")
    (scratch / "user_turns.json").write_text(json.dumps({"version": 1, "chats": {
        "codex_hud_a": NOW_MS - 600_000, TALKED: NOW_MS - 300_000}}))
    fixture = HudChat()
    lane = ChatLane(fixture, allowed={key for key, *_ in CHATS})
    routes.resolve_stack = lambda _: FakeStack(session=SpeakingSession())
    lease = MicLease()
    speech_reads: list[str] = []

    class Observation:
        name = "hud-fixture"

        def mount(self, app):
            @app.middleware("http")
            async def count_speech(request, call_next):
                # The bytes of a phrase are read only to play it (a live phrase rides the voice socket).
                if "/speech/" in request.url.path:
                    speech_reads.append(request.url.path)
                return await call_next(request)

            @app.post("/test-fixture/clear-history")
            async def clear_history():
                # Preserve the id selected in the real main pane for the next fresh capture.
                selected = lane.selected.session_id
                await lane.deselect()
                fixture.records[selected] = {"items": [], "working": False}
                await lane.select(selected)
                return {"selected": selected}

            @app.get("/test-fixture/lease")
            async def lease_holder():
                holder = app.state.lease.holder
                return {"tab": holder.tab if holder else None, "door": holder.door if holder else None}

            @app.get("/test-fixture/sent")
            async def sent():
                return fixture.sent

            @app.get("/test-fixture/speech-reads")
            async def reads():
                return speech_reads

            @app.get("/test-fixture/spoken")
            async def spoken():
                return SPOKEN

    guard, _ = routes.create_app(port=PORT, resources=FakeResources(), lane=lane, warm=False, lease=lease,
                                 web_dist=Path(sys.argv[1]), modules=[Observation()])
    other = HudChat(chats=[("codex_other", "Elsewhere", "Other", "done")])
    other_guard, _ = routes.create_app(port=OTHER_PORT, resources=FakeResources(), warm=False, lease=lease, name="other",
                                       owns_resources=False, lane=ChatLane(other, allowed={"codex_other"}),
                                       web_dist=Path(sys.argv[1]))
    asyncio.run(serve([(guard, PORT), (other_guard, OTHER_PORT)]))
