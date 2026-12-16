"""Orca's streams, live, in the engine (fire_engine/orca_live.py), against recorded frames: no Orca runs here.

The fixture is a slice of a scratch Codex session recorded through Orca's own client
(paths anonymised): the status stream, the tab census and one chat's
journal, in the sidecar's output shape. The stand-in (fake_apps/orca_live_standin.py) speaks the sidecar's protocol.
"""

from __future__ import annotations

import asyncio
import json
import logging
import plistlib
import sys
from pathlib import Path

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from fire_engine import orca_live
from fire_engine.orca_live import LiveState, OrcaLive, find_orca, offer_path

HERE = Path(__file__).parent
FRAMES = HERE / "fixtures/orca-live-frames.jsonl"
STANDIN = HERE / "fake_apps/orca_live_standin.py"
CHAT = "codex_03425f56_3769_4313_97f9_1ba72cfe0500"


def frames() -> list[dict]:
    return [json.loads(line) for line in FRAMES.read_text().splitlines() if line.strip()]


# ── the state ──────────────────────────────────────────────────────────────────


def test_the_recording_builds_every_scope():
    state = LiveState()
    edges = []
    for event in frames():
        before = state.status.get(CHAT, {}).get("status")
        state.apply(event)
        after = state.status.get(CHAT, {}).get("status")
        if after != before:
            edges.append(after)
    assert edges[:3] == ["working", "idle", "working"]
    assert state.status[CHAT]["model"] == "gpt-6-luna"
    assert list(state.tabs) == ["ace82605-5355-4877-bda5-7802662939fb::/tmp/scratch/test-repo"]
    chat = state.chats[CHAT]
    assert len(chat["order"]) == len(chat["items"]) > 3
    assert chat["working"] is True
    assert state.runtime_id


def test_naming_snapshots_never_empty_the_chats():
    """Orca's status stream sends `snapshot` frames that only carry chat names, with `sessions` empty."""
    state = LiveState()
    session = {"sessionId": "a", "status": "idle"}
    state.apply({"t": "frame", "stream": "agentSession.subscribeStatus", "key": "status", "runtimeId": "r1",
                 "result": {"type": "snapshot", "sessions": [session]}})
    out = state.apply({"t": "frame", "stream": "agentSession.subscribeStatus", "key": "status", "runtimeId": "r1",
                       "result": {"type": "snapshot", "sessions": [], "namingActiveSessionIds": [],
                                  "conversationNames": [{"sessionId": "a", "conversationName": "Named"}]}})
    assert state.status["a"]["conversationName"] == "Named"
    assert out[0]["replace"] is False


def test_a_removed_frame_takes_the_chats_out_of_the_census():
    """Orca 1.4.301's status stream names chats that left Orca (a deleted chat) in a `removed` frame."""
    state = LiveState()
    status = {"t": "frame", "stream": "agentSession.subscribeStatus", "key": "status", "runtimeId": "r1"}
    state.apply({**status, "result": {"type": "snapshot", "sessions": [
        {"sessionId": "a", "status": "idle"}, {"sessionId": "b", "status": "idle"}]}})
    out = state.apply({**status, "result": {"type": "removed", "sessionIds": ["a", "unknown"]}})
    assert list(state.status) == ["b"]
    assert out == [{"type": "status", "replace": True, "sessions": {"b": {"sessionId": "b", "status": "idle"}}}]
    assert state.apply({**status, "result": {"type": "removed", "sessionIds": ["a"]}}) == []


def test_growing_text_is_put_back_together():
    state = LiveState()
    item = {"itemId": "i1", "body": {"kind": "message", "role": "assistant", "blocks": [{"type": "text", "text": "Hel"}]}}
    chat = {"t": "frame", "stream": "agentSession.subscribe", "key": "chat:c", "runtimeId": "r"}
    state.apply({**chat, "result": {"type": "snapshot", "sessionId": "c", "page": {"items": [item], "working": True}}})
    grown = {"itemId": "i1", "body": {"kind": "message", "role": "assistant", "blocks": [{"type": "text", "text": ""}]},
             "textAppend": {"from": 3, "text": "lo there"}}
    state.apply({**chat, "result": {"type": "batch", "sessionId": "c", "batch": {"items": [grown]}, "working": False}})
    got = state.chats["c"]
    assert got["items"]["i1"]["body"]["blocks"][0]["text"] == "Hello there"
    assert "textAppend" not in got["items"]["i1"]
    assert got["working"] is False


def test_every_open_replaces_and_a_new_runtime_drops_everything():
    state = LiveState()
    for event in frames():
        state.apply(event)
    assert state.status and state.chats
    first = state.runtime_id
    out = state.apply({"t": "frame", "stream": "session.tabs.subscribeAll", "key": "tabs", "runtimeId": "new",
                       "result": {"type": "snapshots", "authoritative": True, "snapshots": []}})
    assert out[0] == {"type": "runtime", "runtimeId": "new", "restarted": True}
    assert first != "new" and not state.status and not state.chats and not state.tabs


# ── finding Orca ───────────────────────────────────────────────────────────────


def _app(tmp_path: Path, version: str, *, client: bool = True) -> Path:
    app = tmp_path / "Orca.app"
    (app / "Contents/MacOS").mkdir(parents=True)
    (app / "Contents/MacOS/Orca").write_text("")
    (app / "Contents/Info.plist").write_bytes(plistlib.dumps({"CFBundleShortVersionString": version}))
    if client:
        entry = app / "Contents/Resources/app.asar.unpacked/out/shared" / "remote-runtime/remote-runtime-client.js"
        entry.parent.mkdir(parents=True)
        entry.write_text("")
    framework = app / "Contents/Frameworks/Electron Framework.framework/Electron Framework"
    framework.parent.mkdir(parents=True)
    framework.write_bytes(b"dL7pKGdnNz796PbbjQWNKmHXBZaB9tsX\x01\x011")
    return app


@pytest.mark.parametrize("version", ["1.4.255", "1.4.282", "9.9.9"])
def test_orca_is_found_whatever_its_version(tmp_path, version):
    app = _app(tmp_path, version)
    got = find_orca((app,), platform="darwin")
    assert isinstance(got, orca_live.OrcaInstall) and got.binary.name == "Orca" and got.version == version


@pytest.mark.parametrize("case, says", [
    ("no-client", "has no client files"),
    ("absent", "isn't installed"),
    ("linux", "Mac only"),
])
def test_anything_else_is_one_line(tmp_path, case, says):
    app = _app(tmp_path, "9.9.9", client=case != "no-client")
    got = find_orca((tmp_path / "none.app",) if case == "absent" else (app,),
                    platform="linux" if case == "linux" else "darwin")
    assert isinstance(got, str) and says in got and "polling only" in got


def test_live_is_on_by_default():
    """Fire ships with the live connection on; the user's own "live": false still turns it off."""
    assert orca_live.LIVE_DEFAULT is True


@pytest.mark.parametrize("default", [False, True])
def test_one_switch_with_one_default(tmp_path, monkeypatch, default):
    """The user's own word ("live": true or false) is kept; with none, LIVE_DEFAULT decides; the environment always
    wins."""
    from voice import capabilities

    monkeypatch.setattr(capabilities, "DEFAULT_STATE_ROOT", tmp_path)
    monkeypatch.setattr(orca_live, "LIVE_DEFAULT", default)
    monkeypatch.delenv(orca_live.ENV, raising=False)
    by_default = orca_live.DEFAULT_OFFER if default else None
    assert offer_path() == by_default  # a fresh install, or a move from the old app: no setting yet
    for setting, expected in (({"live": False}, None), ({"live": True}, orca_live.DEFAULT_OFFER),
                              ({"live": "yes"}, by_default), ({"keep": False}, by_default),
                              ("not a setting", by_default)):
        (tmp_path / "orca_live.json").write_text(json.dumps(setting))
        assert offer_path() == expected, setting
    (tmp_path / "orca_live.json").write_text("{")  # unreadable: as if none
    assert offer_path() == by_default
    assert offer_path("") is None and offer_path("0") is None
    assert offer_path("1") == orca_live.DEFAULT_OFFER
    assert offer_path(str(tmp_path / "serve.out")) == tmp_path / "serve.out"


@pytest.mark.parametrize("enabled,override,expected", [
    (True, None, "default"), (True, "0", None), (True, "", None),
    (True, "custom", "custom"), (False, "1", "default"), (False, None, None), (None, None, "by default"),
])
@pytest.mark.parametrize("default", [False, True])
def test_start_uses_configured_offer(tmp_path, monkeypatch, enabled, override, expected, default):
    from voice import capabilities

    monkeypatch.setattr(capabilities, "DEFAULT_STATE_ROOT", tmp_path)
    monkeypatch.setattr(orca_live, "LIVE_DEFAULT", default)
    if expected == "by default":
        expected = "default" if default else None
    if enabled is not None:
        (tmp_path / "orca_live.json").write_text(json.dumps({"live": enabled}))
    if override is None:
        monkeypatch.delenv(orca_live.ENV, raising=False)
    else:
        monkeypatch.setenv(orca_live.ENV, str(tmp_path / "offer") if override == "custom" else override)
    started = []
    monkeypatch.setattr(OrcaLive, "start", lambda self: started.append(self.offer))
    modules = orca_live.modules()
    assert bool(modules) == (expected is not None)
    if expected is None:
        assert started == []
        return
    module, = modules
    try:
        module.start(None)
        assert started == [tmp_path / "offer" if expected == "custom" else orca_live.DEFAULT_OFFER]
    finally:
        asyncio.run(module.close())


# ── the supervisor, with the recorded-frame stand-in ───────────────────────────


def _standin(tmp_path: Path, mode: str = "hold") -> list[str]:
    return [sys.executable, str(STANDIN), str(FRAMES), str(tmp_path / "ops.log"), mode]


async def _until(check, timeout: float = 10.0) -> None:
    deadline = asyncio.get_running_loop().time() + timeout
    while not check():
        if asyncio.get_running_loop().time() > deadline:
            raise AssertionError("timed out")
        await asyncio.sleep(0.02)


def test_the_sidecar_feeds_the_state_and_the_pages(tmp_path, caplog):
    async def run():
        live = OrcaLive(None, command=_standin(tmp_path))
        queue = live.listen()
        live.want("page-1", [CHAT])
        live.start()
        try:
            await _until(lambda: CHAT in live.state.chats and live.state.tabs)
            assert live.connected
            assert live.state.streams["status"] == "open"
            seen = []
            while not queue.empty():
                seen.append(queue.get_nowait()["type"])
            assert {"status", "tabs", "chat", "runtime", "stream"} <= set(seen)
            # The chats on screen reach the sidecar; a page that leaves takes its chats with it.
            await _until(lambda: (tmp_path / "ops.log").exists() and CHAT in (tmp_path / "ops.log").read_text())
            live.want("page-1", [])
            await _until(lambda: (tmp_path / "ops.log").read_text().strip().endswith('"ids": []}'))
            assert CHAT not in live.state.chats
        finally:
            await live.close()

    with caplog.at_level(logging.INFO, logger="fire_engine.orca_live"):
        asyncio.run(run())
    assert [r.getMessage() for r in caplog.records] == ["orca live: connected to Orca's streams"]


def test_a_sidecar_that_dies_is_started_again(tmp_path, caplog):
    async def run():
        live = OrcaLive(None, command=_standin(tmp_path, "exit"), restart_s=(0.05,))
        live.start()
        try:
            await _until(lambda: (tmp_path / "ops.log").exists()
                         and (tmp_path / "ops.log").read_text().count("\n") >= 2)
            assert live.state.status
        finally:
            await live.close()

    with caplog.at_level(logging.INFO, logger="fire_engine.orca_live"):
        asyncio.run(run())
    assert any("the sidecar stopped" in r.getMessage() for r in caplog.records)


def test_a_missing_offer_is_one_line_and_nothing_else(tmp_path, caplog, monkeypatch):
    """No offer: one line, no sidecar; Fire waits for Orca to change and says nothing more while it waits."""
    app = _app(tmp_path, "1.4.282")
    monkeypatch.setattr(orca_live, "CHANGE_CHECK_S", 0.01)

    async def run():
        live = OrcaLive(tmp_path / "missing.out", install=find_orca((app,), platform="darwin"))
        live.start()
        for _ in range(100):  # several looks at Orca, nothing changed
            await asyncio.sleep(0.01)
        assert live.proc is None and not live.connected and not live.task.done()
        await live.close()

    with caplog.at_level(logging.INFO, logger="fire_engine.orca_live"):
        asyncio.run(run())
    lines = [r.getMessage() for r in caplog.records]
    assert len(lines) == 1 and "no Orca pairing offer" in lines[0] and "polling only" in lines[0]


def test_orca_server_gone_is_said_once(caplog):
    live = OrcaLive(None)
    with caplog.at_level(logging.INFO, logger="fire_engine.orca_live"):
        live.on_event({"t": "frame", "stream": "agentSession.subscribeStatus", "key": "status", "runtimeId": "r",
                       "result": {"type": "snapshot", "sessions": []}})
        for _ in range(5):
            live.on_event({"t": "close", "stream": "agentSession.subscribeStatus", "key": "status"})
            live.on_event({"t": "down", "stream": "agentSession.subscribeStatus", "key": "status",
                           "code": "remote_runtime_unavailable"})
    lines = [r.getMessage() for r in caplog.records]
    assert lines == ["orca live: connected to Orca's streams",
                     "orca live: Orca's server is not answering; retrying, polling carries on"]
    assert not live.connected


# ── the routes ─────────────────────────────────────────────────────────────────


def test_off_means_no_module_on_the_doors(monkeypatch, tmp_path):
    monkeypatch.setenv(orca_live.ENV, "0")
    assert orca_live.modules() == []
    monkeypatch.setenv(orca_live.ENV, str(tmp_path / "serve.out"))
    assert [m.name for m in orca_live.modules()] == ["orca-live"]


def test_routes_answer_off_when_the_hub_is_not_running(monkeypatch):
    monkeypatch.setenv(orca_live.ENV, "0")
    app = FastAPI()
    module = orca_live.module()
    module.mount(app)
    module.start(app)
    client = TestClient(app)
    assert client.get("/api/orca/live/state").json() == {"enabled": False}
    assert client.post("/api/orca/live/chats", json={"client": "p", "chats": ["x"]}).json() == {"enabled": False}
    assert client.get("/api/orca/live").status_code == 404


def test_routes_serve_the_state(monkeypatch, tmp_path):
    live = OrcaLive(None)
    for event in frames():
        live.on_event(event)
    monkeypatch.setattr(orca_live, "_hub", live)
    app = FastAPI()
    orca_live.module().mount(app)
    client = TestClient(app)
    state = client.get("/api/orca/live/state").json()
    assert state["enabled"] and state["connected"] and CHAT in state["status"]
    assert client.post("/api/orca/live/chats", json={"client": "p", "chats": [CHAT]}).json()["chats"] == [CHAT]
    assert client.post("/api/orca/live/chats", json={"chats": []}).status_code == 400


# ── off means nothing at all ───────────────────────────────────────────────────

OFF_PROBE = r'''
import asyncio, os, socket, subprocess, sys
sys.path.insert(0, sys.argv[1])
spawned, connected, built = [], [], []
real_exec, real_popen, real_connect = asyncio.create_subprocess_exec, subprocess.Popen.__init__, socket.socket.connect
async def fake_exec(*argv, **kw):
    spawned.append([str(a) for a in argv])
    return await real_exec(*argv, **kw)
def fake_popen(self, argv, *a, **kw):
    spawned.append([str(x) for x in (argv if isinstance(argv, (list, tuple)) else [argv])])
    return real_popen(self, argv, *a, **kw)
def fake_connect(self, address):
    connected.append(repr(address))
    return real_connect(self, address)
asyncio.create_subprocess_exec, subprocess.Popen.__init__, socket.socket.connect = fake_exec, fake_popen, fake_connect

from conftest import FakeOrcaChat, FakeResources  # the engine tests' own fakes: no Orca, no models
from pathlib import Path
os.environ.pop("FIRE_ORCA_LIVE", None)  # conftest turns live off for unit tests; each case here sets its own
if sys.argv[2] in ("off", "on"):
    (Path(os.environ["FIRE_STATE"]) / "orca_live.json").write_text('{"live": %s}' % ("false" if sys.argv[2] == "off" else "true"))
if sys.argv[2] == "env-off":
    os.environ["FIRE_ORCA_LIVE"] = "0"
import fire_engine.app
from fire_engine import orca_live
orca_live.LIVE_DEFAULT = sys.argv[3] == "on"
real_init = orca_live.OrcaLive.__init__
def counted(self, *a, **kw):
    built.append(1)
    real_init(self, *a, **kw)
orca_live.OrcaLive.__init__ = counted
from fastapi.testclient import TestClient
from fire_engine.lane import ChatLane

guard, app = fire_engine.app.create_app(port=18999, lane=ChatLane(FakeOrcaChat()), resources=FakeResources(), warm=False)
with TestClient(guard, base_url="http://127.0.0.1:18999") as client:
    paths = {getattr(r, "path", "") for r in app.routes}
    assert not [p for p in paths if p.startswith("/api/orca/live")], paths
    assert client.get("/api/orca/live/state").status_code == 404  # (/api/orca/live would be an endless stream)
    assert [m for m in app.state.modules if getattr(m, "name", "") == "orca-live"] == []
assert orca_live.hub() is None
assert built == [], "an OrcaLive was made"
assert spawned == [], spawned
assert connected == [], connected
print("nothing live")
'''


@pytest.mark.parametrize("setting,default", [("off", "on"), ("env-off", "on"), ("absent", "off")])
def test_off_nothing_starts_on_import_or_build(tmp_path, setting, default):
    """Live off ("live": false, FIRE_ORCA_LIVE=0, or no word while LIVE_DEFAULT is off): importing the engine and
    building and running an app makes no OrcaLive, starts no process, opens no socket and mounts no route (a fresh
    interpreter, so import side effects count)."""
    import os
    import subprocess as sp

    env = {k: v for k, v in os.environ.items() if k != orca_live.ENV}
    probe = tmp_path / "probe.py"
    probe.write_text(OFF_PROBE)
    done = sp.run([sys.executable, str(probe), str(HERE), setting, default], cwd=HERE.parent, env=env,
                  capture_output=True, text=True, timeout=120)
    assert done.returncode == 0, done.stdout[-2000:] + done.stderr[-4000:]
    assert done.stdout.strip().endswith("nothing live")


def test_file_watch_is_shared_and_invalidates_only_the_open_path():
    live = OrcaLive(None)
    a = live.watch_file("ws", "/src/a.md")
    b = live.watch_file("ws", "/src/b.md")
    def send(kind, events=()):
        live.on_event({"t": "frame", "stream": "files.watch", "key": "files:ws",
                       "result": {"type": kind, "events": list(events)}})
    send("ready")
    assert a.get_nowait() == b.get_nowait() == "ready"
    send("changed", [{"kind": "rename", "oldAbsolutePath": "/src/a.md", "absolutePath": "/src/c.md"}])
    assert a.get_nowait() == "changed" and b.empty()
    send("changed", [{"kind": "delete", "isDirectory": True, "absolutePath": "/src"}])
    assert a.get_nowait() == b.get_nowait() == "changed"
    live.unwatch_file("ws", a)
    send("changed", [{"kind": "overflow", "absolutePath": ""}])
    assert a.empty() and b.get_nowait() == "changed"
    live.unwatch_file("ws", b)
    assert not live.file_watchers


def test_journal_context_uses_the_same_view_as_options_and_survives_unrelated_batches():
    state = LiveState()
    base = {"t": "frame", "stream": "agentSession.subscribe"}
    usage = {"used": {"kind": "report", "windowTokens": 200, "usedTokens": 24, "percentage": 12}}
    latest = {"turn": {"contextUsage": usage}}
    def apply(**fields):
        return state.apply({**base, "result": {"sessionId": CHAT, **fields}})[-1]
    assert apply(type="snapshot", page={"latestTurn": latest})["chat"]["context"]["percentage"] == 12
    usage["used"]["percentage"] = 18
    assert apply(type="batch", batch={}, latestTurn=latest)["context"]["percentage"] == 18
    assert "context" not in apply(type="batch", batch={})
    assert state.chats[CHAT]["context"]["percentage"] == 18
    assert apply(type="reset", page={})["chat"].get("context") is None


def test_journal_context_facts_pass_through_as_orca_sent_them():
    """Orca 1.4.309: the page runs Orca's own selector on the latest turn's facts, so they reach it untouched."""
    state = LiveState()
    base = {"t": "frame", "stream": "agentSession.subscribe"}
    usage = {"used": {"kind": "percentage", "percentage": 41.26, "capturedAt": 5}, "window": {"tokens": 9, "capturedAt": 5}}
    latest = {"turn": {"contextUsage": usage}}
    def apply(**fields):
        return state.apply({**base, "result": {"sessionId": CHAT, **fields}})[-1]
    assert apply(type="snapshot", page={"latestTurn": latest})["chat"]["contextFacts"] == usage
    newer = {"used": {"kind": "unknown", "capturedAt": 9}}
    assert apply(type="batch", batch={}, latestTurn={"turn": {"contextUsage": newer}})["contextFacts"] == newer
    assert "contextFacts" not in apply(type="batch", batch={})
    assert state.chats[CHAT]["contextFacts"] == newer
    assert apply(type="batch", batch={}, latestTurn={"turn": {}})["contextFacts"] is None
    assert apply(type="reset", page={})["chat"].get("contextFacts") is None


def test_terminal_frames_are_scoped_and_multiplex_acks_count_payload_bytes(monkeypatch):
    live = orca_live.OrcaLive(None)
    sent = []
    monkeypatch.setattr(live, "_send", sent.append)
    key, queue = live.watch_terminal("terminal.multiplex", {}, ["term_one", "term_two"])
    other, other_queue = live.watch_terminal("terminal.subscribe", {"terminal": "term_two"}, [])
    binary = {"opcode": "Output", "streamId": 2, "seq": 4294967300,
              "payloadBase64": "G1szMW1oZWxsbw=="}
    event = {"t": "binary", "stream": "terminal.multiplex", "key": key,
             "attempt": 1, "binary": binary}
    live.on_event(event)
    frame, raw = queue.get_nowait()
    assert frame == {"type": "binary", "stream": "terminal.multiplex", "binary": binary}
    assert other_queue.empty()
    assert sent[-1]["op"] == "terminalWatch"
    live.ack_terminal(key, raw)
    assert sent[-1] == {"op": "terminalAck", "key": key, "attempt": 1, "streamId": 2, "bytes": 10}
    live.unwatch_terminal(key)
    assert sent[-1] == {"op": "terminalUnwatch", "key": key}
    live.on_event(event)
    assert queue.empty() and other_queue.empty()
    live.unwatch_terminal(other)


ON_PROBE = OFF_PROBE.split("import fire_engine.app\n")[0] + r'''
import logging
lines = []
class Keep(logging.Handler):
    def emit(self, record):
        if record.name.startswith("fire_engine.orca"):
            lines.append(record.getMessage())
logging.getLogger().addHandler(Keep())
logging.getLogger().setLevel(logging.INFO)
import fire_engine.app
from fire_engine import orca_live
orca_live.LIVE_DEFAULT = sys.argv[3] == "on"
real_init = orca_live.OrcaLive.__init__
def counted(self, *a, **kw):
    built.append(1)
    real_init(self, *a, **kw)
orca_live.OrcaLive.__init__ = counted
from fastapi.testclient import TestClient
from fire_engine.lane import ChatLane
import time

guard, app = fire_engine.app.create_app(port=18999, lane=ChatLane(FakeOrcaChat()), resources=FakeResources(), warm=False)
with TestClient(guard, base_url="http://127.0.0.1:18999") as client:
    paths = {getattr(r, "path", "") for r in app.routes}
    assert "/api/orca/live/state" in paths, paths
    hub = orca_live.hub()
    assert hub is not None and hub.keeper is not None  # live on, and the keeper with it
    for _ in range(50):  # the supervisor says it once, then waits for Orca to change (it never ends on its own)
        if any(line.startswith("orca live:") for line in lines):
            break
        time.sleep(0.1)
    time.sleep(0.5)  # and says nothing more
    state = client.get("/api/orca/live/state").json()
    assert state["enabled"] and not state["connected"], state
    assert hub.keeper.state == "idle", hub.keeper.state  # nothing started, nothing failed
assert built == [1], built
assert spawned == [], spawned  # no Orca here: no sidecar, no headless server
assert connected == [], connected  # and no runtime socket asked
said = [line for line in lines if line.startswith("orca live:") or line.startswith("orca keeper:")]
assert said == ["orca live: Orca isn't installed; polling only"], lines
print("live, quiet")
'''


@pytest.mark.parametrize("setting,default", [("absent", "on"), ("on", "off")])
def test_on_with_nothing_to_connect_to_polls_quietly(tmp_path, setting, default):
    """Live on (no word while LIVE_DEFAULT is on, or the user's "live": true) and no Orca on this machine: the live
    connection and its keeper are on, the routes answer, and nothing starts, no socket is asked, and it is said once in
    the log; the page sees live off."""
    import os
    import subprocess as sp

    env = {k: v for k, v in os.environ.items() if k != orca_live.ENV}
    env["FIRE_ORCA_RUNTIME"] = str(tmp_path / "no-orca" / "orca-runtime.json")
    probe = tmp_path / "probe.py"
    probe.write_text(ON_PROBE)
    done = sp.run([sys.executable, str(probe), str(HERE), setting, default], cwd=HERE.parent, env=env,
                  capture_output=True, text=True, timeout=120)
    assert done.returncode == 0, done.stdout[-2000:] + done.stderr[-4000:]
    assert done.stdout.strip().endswith("live, quiet")


def test_a_chat_tab_without_status_takes_its_record_on_the_status_stream():
    """Orca 1.4.291's tab stream sends chat tabs without chatStatus (listAll still has it): the tree reads the chat's
    record on the status stream instead, as the panel does. A tab with its own chatStatus keeps it."""
    state = LiveState()
    state.tabs = {"w": {"worktree": "w", "tabs": [
        {"type": "agent-session", "sessionId": "busy"}, {"type": "agent-session", "sessionId": "asks"},
        {"type": "agent-session", "sessionId": "done"}, {"type": "agent-session", "sessionId": "quiet"},
        {"type": "agent-session", "sessionId": "unknown"},
        {"type": "agent-session", "sessionId": "own", "chatStatus": {"state": "waiting"}},
        {"type": "terminal", "id": "t"}]}}
    state.status = {"busy": {"sessionId": "busy", "status": "working", "statusStartedAt": 5},
                    "asks": {"sessionId": "asks", "status": "attention", "updatedAt": 6},
                    "done": {"sessionId": "done", "status": "idle", "turnOutcome": "failed", "updatedAt": 7},
                    "quiet": {"sessionId": "quiet", "status": None},
                    "own": {"sessionId": "own", "status": "working"}}
    tabs = {tab.get("sessionId") or tab.get("id"): tab for tab in state.tab_snapshots()[0]["tabs"]}
    assert tabs["busy"]["chatStatus"] == {"state": "working", "mainAgent": {"stateStartedAt": 5, "outcome": None}}
    assert tabs["asks"]["chatStatus"]["state"] == "blocked"
    assert tabs["done"]["chatStatus"] == {"state": "done", "mainAgent": {"stateStartedAt": 7, "outcome": "failed"}}
    assert "chatStatus" not in tabs["quiet"] and "chatStatus" not in tabs["unknown"] and "chatStatus" not in tabs["t"]
    assert tabs["own"]["chatStatus"] == {"state": "waiting"}
    assert "chatStatus" not in state.tabs["w"]["tabs"][0]  # the census itself is left as Orca sent it
    from fire_engine.orca_chat import _chat_view
    assert _chat_view(tabs["busy"], None)["state"] == "working" and _chat_view(tabs["busy"], None)["lastActiveAt"] == 5
