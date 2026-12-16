"""The mic lease across doors: the latest claim wins, a dropped stream releases
it, and a door without it gets no mic frames and sends no speech. Nobody holding it means every
door works as before."""

from __future__ import annotations

import os
import json
import socket
import threading
import time
import urllib.error
import urllib.request

import pytest
import uvicorn
from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

import fire_engine.app as app_module
from conftest import THROWAWAY, FakeOrcaChat, FakeResources, FakeStack
from fire_engine.app import create_app
from fire_engine.doors import Door, Engine
from fire_engine.lease import Holder, MicLease
from fire_engine.voice_pipeline import MiniVoicePipeline

# FIRE_TEST_PORTS=a,b moves them (another worker may hold these).
A_PORT, B_PORT = (int(p) for p in os.environ.get("FIRE_TEST_PORTS", "8850,8851").split(","))
A_BASE, B_BASE = f"http://127.0.0.1:{A_PORT}", f"http://127.0.0.1:{B_PORT}"


def _drain(queue) -> list[dict]:
    frames = []
    while not queue.empty():
        frames.append(queue.get_nowait())
    return frames


# ── the lease itself ────────────────────────────────────────────────────────


def test_nobody_holds_it_at_first_so_every_door_works_as_before():
    lease = MicLease()
    assert lease.holder is None and lease.allows("fire") and lease.allows("myapp")
    assert lease.frame("fire", "t1") == {"event": "lease", "door": None, "tab": None, "epoch": 0, "yours": True}


def test_the_hud_keeps_the_lease_while_its_stream_is_open():
    """the HUD claims with keep. A click on another window, of this door or another, waits until it closes."""
    lease = MicLease()
    main, hud, other = lease.open_stream("fire", "main"), lease.open_stream("fire", "hud"), lease.open_stream("other", "p")
    lease.claim("fire", "main")
    lease.claim("fire", "hud", keep=True)
    _drain(main), _drain(hud), _drain(other)
    assert lease.claim("other", "p")["yours"] is False and lease.claim("fire", "main")["yours"] is False
    assert lease.holder == Holder("fire", "hud") and not lease.allows("other") and _drain(hud) == []
    lease.close_stream(hud)  # the HUD closed: the latest claim that waited takes effect
    assert lease.holder == Holder("fire", "main") and [f["yours"] for f in _drain(main)] == [True]
    assert lease.claim("other", "p")["yours"] is True  # nothing kept any more: the latest claim wins again


def test_a_keep_without_an_open_stream_is_an_ordinary_claim():
    lease = MicLease()
    lease.open_stream("fire", "main")
    lease.claim("fire", "hud", keep=True)  # the page's stream is not open (yet, or any more): nothing to keep it by
    assert lease.claim("fire", "main")["yours"] is True


def test_the_latest_claim_wins_and_every_page_is_told():
    lease = MicLease()
    a, b = lease.open_stream("fire", "a"), lease.open_stream("fire@8851", "b")
    lease.claim("fire", "a")
    assert lease.allows("fire") and not lease.allows("fire@8851")
    assert [f["yours"] for f in _drain(a)] == [True] and [f["yours"] for f in _drain(b)] == [False]
    frame = lease.claim("fire@8851", "b")
    assert frame == {"event": "lease", "door": "fire@8851", "tab": "b", "epoch": 2, "yours": True}
    assert not lease.allows("fire") and lease.allows("fire@8851")
    assert [f["yours"] for f in _drain(a)] == [False] and [f["yours"] for f in _drain(b)] == [True]
    lease.claim("fire@8851", "b")  # the holder claiming again changes nothing
    assert lease.epoch == 2 and _drain(a) == []


def test_two_tabs_of_one_door_each_hold_it_in_turn():
    lease = MicLease()
    one, two = lease.open_stream("fire", "one"), lease.open_stream("fire", "two")
    lease.claim("fire", "one")
    lease.claim("fire", "two")
    assert lease.holder == Holder("fire", "two") and lease.allows("fire")
    assert _drain(one)[-1]["yours"] is False and _drain(two)[-1]["yours"] is True


def test_closing_the_holders_tab_releases_it_to_the_last_page_still_open():
    lease = MicLease()
    a, b = lease.open_stream("fire", "a"), lease.open_stream("myapp", "b")
    c = lease.open_stream("fire@8851", "c")
    lease.claim("fire", "a")
    lease.claim("myapp", "b")
    lease.claim("fire@8851", "c")
    lease.close_stream(c)  # the holder's tab closed
    assert lease.holder == Holder("myapp", "b") and _drain(b)[-1]["yours"] is True
    lease.close_stream(a)  # a page that isn't the holder: nothing changes
    assert lease.holder == Holder("myapp", "b")
    lease.close_stream(b)  # the last claimant: nobody holds it, every door works as before
    assert lease.holder is None and lease.allows("fire") and lease.allows("fire@8851")


def test_a_tab_with_two_streams_releases_only_when_both_drop():
    lease = MicLease()
    first, second = lease.open_stream("fire", "a"), lease.open_stream("fire", "a")
    lease.claim("fire", "a")
    lease.close_stream(first)
    assert lease.holder == Holder("fire", "a")
    lease.close_stream(second)
    assert lease.holder is None


# ── the routes, through the engine ─────────────────────────────────────────


@pytest.fixture
def stacks(monkeypatch):
    stack = {"nemotron_pvad_candidate": FakeStack("nemotron_pvad_candidate")}
    monkeypatch.setattr(app_module, "resolve_stack", lambda sid: stack.get((sid or "nemotron_pvad_candidate").lower()))


@pytest.fixture
def two_doors(tmp_path, stacks):
    """Fire's own page on two test ports: two doors, one engine, one lease."""
    page = tmp_path / "page"
    page.mkdir()
    (page / "index.html").write_text("<!doctype html><title>fire</title>")
    engine = Engine([Door("fire", "fire", A_PORT, page), Door("fire@8851", "fire", B_PORT, page)],
                    resources=FakeResources(), orca=FakeOrcaChat(), allowed={THROWAWAY}, warm=False)
    with TestClient(engine, base_url=A_BASE) as client:
        yield client, engine


def _claim(client, base: str, tab: str, origin: str | None = None):
    return client.post(f"{base}/api/lease", json={"tab": tab}, headers={"Origin": origin or base})


def test_claims_go_through_each_doors_guard(two_doors):
    client, engine = two_doors
    assert engine.app("fire").state.lease is engine.app("fire@8851").state.lease is engine.lease
    body = _claim(client, A_BASE, "a").json()
    assert body == {"ok": True, "event": "lease", "door": "fire", "tab": "a", "epoch": 1, "yours": True}
    assert _claim(client, B_BASE, "b").json()["door"] == "fire@8851"
    assert _claim(client, A_BASE, "x", origin=B_BASE).status_code == 403  # B's page can't claim for A
    assert client.post(f"{A_BASE}/api/lease", json={"tab": "a"}).status_code == 403  # no Origin
    assert _claim(client, A_BASE, "").status_code == 400
    assert client.get(f"{A_BASE}/api/lease").status_code == 400  # a stream needs its tab
    assert engine.lease.holder == Holder("fire@8851", "b")


def _ws_url(base: str) -> str:
    return (f"{base.replace('http://', 'ws://')}/api/ws?instance={THROWAWAY}&conversation_id={THROWAWAY}"
            "&speech_pipeline=nemotron_pvad_candidate")


def _ws_headers(base: str) -> dict:
    return {"Origin": base, "Host": base.removeprefix("http://")}


def test_a_door_without_the_lease_gets_no_mic_frames_and_sends_no_speech(two_doors, monkeypatch):
    client, engine = two_doors
    heard: list[str] = []
    original = MiniVoicePipeline.handle_message

    async def record(self, payload):
        heard.append(str(payload.get("event")))
        return await original(self, payload)

    monkeypatch.setattr(MiniVoicePipeline, "handle_message", record)
    assert client.post(f"{B_BASE}/api/chats/select", json={"sessionId": THROWAWAY}, headers={"Origin": B_BASE}).status_code == 200
    _claim(client, A_BASE, "a")  # the other door holds the mic
    with client.websocket_connect(_ws_url(B_BASE), headers=_ws_headers(B_BASE)) as ws:
        assert ws.receive_json()["event"] == "state"
        pipeline = engine.app("fire@8851").state.voice.pipeline
        ws.send_json({"event": "media", "audio": "", "sequence": 1})  # mic audio: ignored
        ws.send_json({"event": "dispatch", "mode": "auto"})  # everything else still works
        assert ws.receive_json() == {"event": "dispatch_state", "mode": "auto"}
        assert heard == ["dispatch"]
        ws.portal.call(pipeline._send, {"event": "media", "mime": "audio/ogg", "audio": "AAAA"})  # speech: held back
        ws.portal.call(pipeline._send, {"event": "media_start", "id": "m1"})
        ws.portal.call(pipeline._send, {"event": "state", "probe": 1})
        assert ws.receive_json() == {"event": "state", "probe": 1}
        _claim(client, B_BASE, "b")  # now this door holds it
        ws.portal.call(pipeline._send, {"event": "media", "mime": "audio/ogg", "audio": "AAAA"})
        assert ws.receive_json()["event"] == "media"
        ws.send_json({"event": "dispatch", "mode": "auto"})
        assert ws.receive_json() == {"event": "dispatch_state", "mode": "auto"}
    assert heard == ["dispatch", "dispatch"]


def test_with_nobody_holding_it_a_door_works_as_before(two_doors, monkeypatch):
    client, engine = two_doors
    heard: list[str] = []
    original = MiniVoicePipeline.handle_message

    async def record(self, payload):
        heard.append(str(payload.get("event")))
        return await original(self, payload)

    monkeypatch.setattr(MiniVoicePipeline, "handle_message", record)
    assert client.post(f"{A_BASE}/api/chats/select", json={"sessionId": THROWAWAY}, headers={"Origin": A_BASE}).status_code == 200
    with client.websocket_connect(_ws_url(A_BASE), headers=_ws_headers(A_BASE)) as ws:
        assert ws.receive_json()["event"] == "state"
        ws.send_json({"event": "media", "audio": "", "sequence": 1})
        ws.send_json({"event": "dispatch", "mode": "auto"})
        assert ws.receive_json() == {"event": "dispatch_state", "mode": "auto"}
    assert heard[:2] == ["media", "dispatch"]


def test_the_old_way_has_its_own_lease(stacks):
    guard, app = create_app(port=A_PORT, resources=FakeResources(), warm=False)
    with TestClient(guard, base_url=A_BASE) as client:
        assert client.post("/api/lease", json={"tab": "t"}, headers={"Origin": A_BASE}).json()["door"] == "fire"
    assert app.state.lease.holder == Holder("fire", "t")


# ── the streams, on a real server ──────────────────────────────────────────


def _port_free(port: int) -> bool:
    with socket.socket() as probe:
        return probe.connect_ex(("127.0.0.1", port)) != 0


def _post_claim(base: str, tab: str) -> dict:
    request = urllib.request.Request(f"{base}/api/lease", data=json.dumps({"tab": tab}).encode(), method="POST",
                                     headers={"Origin": base, "Content-Type": "application/json"})
    with urllib.request.urlopen(request, timeout=5) as response:
        return json.loads(response.read())


def _next_frame(response) -> dict:
    while True:
        line = response.readline().decode()
        if line.startswith("data: "):
            return json.loads(line[6:])


def test_streams_tell_each_page_and_a_closed_tab_releases_it(tmp_path, stacks):
    if not (_port_free(A_PORT) and _port_free(B_PORT)):
        pytest.skip(f"{A_PORT} or {B_PORT} is in use")
    page = tmp_path / "page"
    page.mkdir()
    (page / "index.html").write_text("<!doctype html><title>fire</title>")
    engine = Engine([Door("fire", "fire", A_PORT, page), Door("fire@8851", "fire", B_PORT, page)],
                    resources=FakeResources(), orca=FakeOrcaChat(), allowed={THROWAWAY}, warm=False)
    server = uvicorn.Server(uvicorn.Config(engine, host="127.0.0.1", port=A_PORT, log_level="warning"))
    sockets = [uvicorn.Config(engine, host="127.0.0.1", port=p, log_level="warning").bind_socket() for p in (A_PORT, B_PORT)]
    thread = threading.Thread(target=server.run, kwargs={"sockets": sockets}, daemon=True)
    thread.start()
    try:
        deadline = time.monotonic() + 10
        while not server.started and time.monotonic() < deadline:
            time.sleep(0.05)
        a = urllib.request.urlopen(f"{A_BASE}/api/lease?tab=a", timeout=5)
        b = urllib.request.urlopen(f"{B_BASE}/api/lease?tab=b", timeout=5)
        assert _next_frame(a)["yours"] is True and _next_frame(b)["yours"] is True  # nobody holds it yet
        _post_claim(A_BASE, "a")
        assert _next_frame(a)["yours"] is True and _next_frame(b)["yours"] is False
        _post_claim(B_BASE, "b")
        assert _next_frame(a)["yours"] is False and _next_frame(b)["yours"] is True
        b.close()  # B's tab closes: the lease goes back to A, whose page is still open
        assert _next_frame(a) == {"event": "lease", "door": "fire", "tab": "a", "epoch": 3, "yours": True}
        a.close()
        deadline = time.monotonic() + 5
        while engine.lease.holder is not None and time.monotonic() < deadline:
            time.sleep(0.05)
        assert engine.lease.holder is None
    finally:
        server.should_exit = True
        thread.join(timeout=10)
    assert not thread.is_alive()
