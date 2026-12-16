"""Doors: one engine, one port per door, Fire's own page on two test ports.

Each door has its own page, guard, lane and voice socket; the resources, chat voices, Orca
connection and closed-chat memory are shared and warmed and closed once. A request on one
door's port can never reach another door's lane or voice socket.
"""

from __future__ import annotations

import os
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
import fire_engine.doors as doors_module
from conftest import THROWAWAY, FakeOrcaChat, FakeResources, FakeStack
from fire_engine.app import create_app
from fire_engine.doors import Door, Engine, default_doors, extra_doors, make_door, parse_doors
from fire_engine.orca_chat import ChatInfo

# The engine worker's test ports; FIRE_TEST_PORTS=a,b moves them (another worker may hold these).
FIRE_PORT, MYAPP_PORT = (int(p) for p in os.environ.get("FIRE_TEST_PORTS", "8850,8851").split(","))
FIRE_BASE, MYAPP_BASE = f"http://127.0.0.1:{FIRE_PORT}", f"http://127.0.0.1:{MYAPP_PORT}"
SECOND = "claude_25e1e0f9_dc89_4ed0_ad92_4a7e448ad788"  # the second test chat
NOT_SELECTED = "That chat is not the selected Orca chat."


class CountingResources(FakeResources):
    def __init__(self) -> None:
        super().__init__()
        self.warms = 0
        self.closes = 0

    async def warm(self) -> None:
        self.warms += 1

    def close(self) -> None:
        self.closes += 1


class HelloModule:
    """A stand-in module: one route on the door that names it."""

    name = "hello"

    def __init__(self) -> None:
        self.closed = 0

    def mount(self, app) -> None:
        @app.get("/api/hello")
        async def hello():
            return {"hello": app.state.door.name}

    async def close(self) -> None:
        self.closed += 1


def _page(tmp_path, name: str):
    folder = tmp_path / name
    (folder / "assets").mkdir(parents=True)
    (folder / "index.html").write_text(f"<!doctype html><title>{name}</title>")
    (folder / "assets" / "app.js").write_text(f"console.log({name!r})")
    return folder


def _origin(base: str) -> dict:
    return {"Origin": base}


def _ws_headers(base: str) -> dict:
    return {"Origin": base, "Host": base.removeprefix("http://")}  # TestClient sends Host: testserver on sockets


def _ws_url(base: str, conversation_id: str) -> str:
    ws = base.replace("http://", "ws://")
    return f"{ws}/api/ws?instance={conversation_id}&conversation_id={conversation_id}&speech_pipeline=nemotron_pvad_candidate"


def _read_until_close(ws) -> tuple[list[dict], int | None]:
    frames = []
    try:
        while True:
            frames.append(ws.receive_json())
    except WebSocketDisconnect as exc:
        return frames, exc.code


@pytest.fixture
def stacks(monkeypatch):
    stack = {"nemotron_pvad_candidate": FakeStack("nemotron_pvad_candidate")}
    monkeypatch.setattr(app_module, "resolve_stack", lambda sid: stack.get((sid or "nemotron_pvad_candidate").lower()))


@pytest.fixture
def two_doors(tmp_path, stacks):
    """Fire's door and a second door ("myapp") on two test ports, one engine, fake Orca."""
    orca = FakeOrcaChat(chats=[ChatInfo(THROWAWAY, "Throwaway", "opencode", "Fire", None, True),
                               ChatInfo(SECOND, "Second", "claude", "Fire", None, True)])
    resources = CountingResources()
    hello = HelloModule()
    doors = [Door("fire", "fire", FIRE_PORT, _page(tmp_path, "fire")),
             Door("myapp", "myapp", MYAPP_PORT, _page(tmp_path, "myapp"), modules=(hello,))]
    engine = Engine(doors, resources=resources, orca=orca, allowed={THROWAWAY, SECOND}, warm=True)
    with TestClient(engine, base_url=FIRE_BASE) as client:
        yield client, engine, resources, hello


def _select(client, base: str, chat_id: str):
    return client.post(f"{base}/api/chats/select", json={"sessionId": chat_id}, headers=_origin(base))


# ── the registry and the command line ──────────────────────────────────────


def test_default_is_fire_alone_on_8848(monkeypatch):
    monkeypatch.delenv("FIRE_PORT", raising=False)
    monkeypatch.delenv("FIRE_WEB_DIST", raising=False)
    (door,) = default_doors()
    assert (door.name, door.kind, door.port, door.modules) == ("fire", "fire", 8848, ())
    assert door.web_dist == doors_module.ROOT / "apps" / "fire" / "dist" == app_module.WEB_DIST
    monkeypatch.setenv("FIRE_PORT", "8852")
    assert [d.port for d in default_doors()] == [8852]
    assert [d.port for d in default_doors(port=8853)] == [8853]


def test_no_doors_file_means_the_doors_of_today(tmp_path, monkeypatch):
    monkeypatch.delenv("FIRE_DIR", raising=False)
    assert extra_doors() == []  # no data folder (a dev or test engine)
    monkeypatch.setenv("FIRE_DIR", str(tmp_path))
    assert extra_doors() == []  # a data folder with no doors.json: a normal install
    (tmp_path / "doors.json").write_text("{not json")
    assert extra_doors() == []  # unreadable: Fire alone, never a crash
    (tmp_path / "doors.json").write_text('{"fire": {"port": 8999}, "nope": {}, "myapp": {"port": "x"}}')
    assert extra_doors() == []  # Fire can't be re-added, unknown kinds and bad ports are skipped


def test_doors_file_adds_myapp_with_its_page_folder(tmp_path, monkeypatch, myapp_kind):
    monkeypatch.delenv("MYAPP_WEB_DIST", raising=False)
    monkeypatch.setenv("FIRE_DIR", str(tmp_path))
    (tmp_path / "doors.json").write_text('{"myapp": {"port": 8847, "page": "/somewhere/myapp/dist"}}')
    (door,) = extra_doors()
    assert (door.name, door.port, door.modules) == ("myapp", 8847, ())
    assert str(door.web_dist) == "/somewhere/myapp/dist"
    (tmp_path / "doors.json").write_text('{"myapp": {}}')
    (door,) = extra_doors()
    assert door.port == 8847 and door.web_dist == doors_module.ROOT / "apps" / "myapp" / "dist"


def test_the_installed_engine_serves_myapp_with_homes_on_and_one_mic_lease(tmp_path, monkeypatch, stacks, myapp_kind):
    data = tmp_path / "data"
    data.mkdir()
    monkeypatch.setenv("FIRE_DIR", str(data))
    monkeypatch.setenv("FIRE_STATE", str(tmp_path / "state"))
    (data / "doors.json").write_text(f'{{"myapp": {{"port": {MYAPP_PORT}, "page": "{_page(tmp_path, "myapp")}"}}}}')
    doors = [Door("fire", "fire", FIRE_PORT, _page(tmp_path, "fire")), *extra_doors()]
    engine = Engine(doors, resources=CountingResources(), orca=FakeOrcaChat(), allowed=set(), warm=False)
    assert engine.homes is not None
    assert engine.app("fire").state.lease is engine.app("myapp").state.lease is engine.lease
    with TestClient(engine, base_url=FIRE_BASE) as client:
        for base in (FIRE_BASE, MYAPP_BASE):
            assert client.get(f"{base}/api/homes").json()["homes"]  # homes on, on this door too
        assert "myapp" in client.get(f"{MYAPP_BASE}/").text


def test_a_browser_door_skips_the_session_cookie_and_nothing_else(tmp_path, monkeypatch, stacks, myapp_kind):
    """doors.json "browser": true (dev only): the other app answers a plain browser; Fire keeps the full guard."""
    data = tmp_path / "data"
    data.mkdir()
    monkeypatch.setenv("FIRE_DIR", str(data))
    monkeypatch.setenv("FIRE_STATE", str(tmp_path / "state"))
    monkeypatch.setenv("FIRE_SESSION_SECRET", "s3cret")
    myapp_page = _page(tmp_path, "myapp")
    (data / "doors.json").write_text(f'{{"myapp": {{"port": {MYAPP_PORT}, "page": "{myapp_page}"}}}}')
    assert extra_doors()[0].browser is False  # not asked for: the full guard
    (data / "doors.json").write_text(
        f'{{"myapp": {{"port": {MYAPP_PORT}, "page": "{myapp_page}", "browser": true}}}}')
    (myapp,) = extra_doors()
    assert myapp.browser is True
    doors = [Door("fire", "fire", FIRE_PORT, _page(tmp_path, "fire")), myapp]
    orca = FakeOrcaChat(chats=[ChatInfo(THROWAWAY, "Throwaway", "opencode", "Fire", None, True)])
    engine = Engine(doors, resources=CountingResources(), orca=orca, allowed={THROWAWAY}, warm=False)
    with TestClient(engine, base_url=FIRE_BASE) as client:
        assert client.get(f"{FIRE_BASE}/api/health").status_code == 403  # no cookie: Fire refuses
        assert client.get(f"{FIRE_BASE}/api/health", cookies={"fire_session": "s3cret"}).status_code == 200
        assert client.get(f"{MYAPP_BASE}/api/health").status_code == 200  # a plain browser, no cookie
        assert client.post(f"{MYAPP_BASE}/api/chats/select", json={"sessionId": THROWAWAY}, headers=_origin(MYAPP_BASE)
                           ).status_code == 200  # same-origin write is admitted
        assert client.post(f"{MYAPP_BASE}/api/chats/select", json={"sessionId": THROWAWAY},
                           headers=_origin("http://evil.example")).status_code == 403
        assert client.post(f"{MYAPP_BASE}/api/chats/select", json={"sessionId": THROWAWAY},
                           headers=_origin(FIRE_BASE)).status_code == 403
        assert client.get(f"{MYAPP_BASE}/api/health", headers={"Host": "evil.example"}).status_code == 403
    assert engine.surface.origins == {"fire": FIRE_BASE}  # a browser door is not reported to the native shell


def test_page_folder_setting_matches_the_old_rule(monkeypatch, tmp_path):
    monkeypatch.setenv("FIRE_WEB_DIST", str(tmp_path))
    assert make_door("fire").web_dist == tmp_path
    monkeypatch.setenv("FIRE_WEB_DIST", "apps/fire/dist-engine")  # relative = to the repo root
    assert make_door("fire").web_dist == doors_module.ROOT / "apps" / "fire" / "dist-engine"


def test_parse_doors():
    doors = parse_doors(["fire=8850", "fire=8851"])
    assert [(d.name, d.kind, d.port) for d in doors] == [("fire", "fire", 8850), ("fire@8851", "fire", 8851)]
    for bad in (["fire"], ["fire=x"], ["nope=8850"], ["fire=8850", "fire=8850"], ["fire=0"], []):
        with pytest.raises(ValueError):
            parse_doors(bad)


# ── one engine, two doors ──────────────────────────────────────────────────


def test_each_door_serves_its_own_page(two_doors):
    client, *_ = two_doors
    assert "<title>fire</title>" in client.get(f"{FIRE_BASE}/").text
    assert "<title>myapp</title>" in client.get(f"{MYAPP_BASE}/").text
    assert client.get(f"{FIRE_BASE}/assets/app.js").text == "console.log('fire')"
    assert client.get(f"{MYAPP_BASE}/assets/app.js").text == "console.log('myapp')"
    assert client.get(f"{MYAPP_BASE}/api/health").status_code == 200  # Fire's API on every door


def test_a_port_without_a_door_answers_404(two_doors):
    client, *_ = two_doors
    assert client.get("http://127.0.0.1:8853/api/health", headers={"Host": "127.0.0.1:8853"}).status_code == 404


def test_each_door_selects_its_own_chat(two_doors):
    client, engine, *_ = two_doors
    assert _select(client, FIRE_BASE, THROWAWAY).status_code == 200
    assert client.get(f"{MYAPP_BASE}/api/health").json()["selected"] is None
    assert _select(client, MYAPP_BASE, SECOND).status_code == 200
    assert client.get(f"{FIRE_BASE}/api/health").json()["selected"] == THROWAWAY
    assert client.get(f"{MYAPP_BASE}/api/health").json()["selected"] == SECOND
    assert engine.app("fire").state.lane is not engine.app("myapp").state.lane


def test_shared_pieces_are_one_object(two_doors):
    _, engine, resources, _ = two_doors
    fire, myapp = engine.app("fire"), engine.app("myapp")
    assert fire.state.resources is myapp.state.resources is resources
    assert fire.state.chat_voices is myapp.state.chat_voices is engine.chat_voices
    assert fire.state.speech_log is myapp.state.speech_log is engine.speech_log  # replay: one log
    assert fire.state.lane._chat is myapp.state.lane._chat is engine.orca
    assert fire.state.lane.lifecycle is myapp.state.lane.lifecycle is engine.lifecycle
    assert fire.state.voice is not myapp.state.voice and fire.state.watches is not myapp.state.watches


def test_a_request_carrying_the_other_doors_host_or_origin_is_refused(two_doors):
    client, *_ = two_doors
    other_host = {"Host": f"127.0.0.1:{MYAPP_PORT}"}
    assert client.get(f"{FIRE_BASE}/api/health", headers=other_host).status_code == 403
    assert client.post(f"{FIRE_BASE}/api/chats/select", json={"sessionId": THROWAWAY},
                       headers=_origin(MYAPP_BASE)).status_code == 403
    assert client.post(f"{MYAPP_BASE}/api/chats/select", json={"sessionId": THROWAWAY},
                       headers=_origin(FIRE_BASE)).status_code == 403
    assert _select(client, FIRE_BASE, THROWAWAY).status_code == 200
    with pytest.raises(WebSocketDisconnect):  # the other app's page opening Fire's voice socket
        with client.websocket_connect(_ws_url(FIRE_BASE, THROWAWAY),
                                      headers={**_ws_headers(FIRE_BASE), "Origin": MYAPP_BASE}) as ws:
            ws.receive_json()
    assert client.get(f"{FIRE_BASE}/api/health").json()["voiceSocket"] is False


def test_myapp_never_reaches_fires_lane_or_voice_socket_and_back(two_doors):
    client, engine, *_ = two_doors
    fire, myapp = engine.app("fire").state, engine.app("myapp").state
    assert _select(client, FIRE_BASE, THROWAWAY).status_code == 200
    # Fire's chat is selected; on the other app's door nothing is, so the other app can't speak to it or send into it.
    with client.websocket_connect(_ws_url(MYAPP_BASE, THROWAWAY), headers=_ws_headers(MYAPP_BASE)) as ws:
        frames, code = _read_until_close(ws)
    assert frames[0]["detail"] == NOT_SELECTED and code == 1000
    assert client.post(f"{MYAPP_BASE}/api/turn", json={"text": "hi"}, headers=_origin(MYAPP_BASE)).status_code == 409
    assert client.post(f"{MYAPP_BASE}/api/cancel", json={"conversationId": THROWAWAY},
                       headers=_origin(MYAPP_BASE)).status_code == 409
    assert engine.orca.sent == [] and engine.orca.cancels == []
    assert myapp.lane.selected is None and myapp.lane.snapshot_items() == [] and myapp.voice.pipeline is None
    # And back: Fire's socket on Fire's chat lives; the other app selecting another chat doesn't touch it.
    with client.websocket_connect(_ws_url(FIRE_BASE, THROWAWAY), headers=_ws_headers(FIRE_BASE)) as fire_ws:
        assert fire_ws.receive_json()["event"] == "state"
        pipeline = fire.voice.pipeline
        assert pipeline is not None and pipeline.conversation_id == THROWAWAY
        assert _select(client, MYAPP_BASE, SECOND).status_code == 200
        with client.websocket_connect(_ws_url(FIRE_BASE, SECOND), headers=_ws_headers(FIRE_BASE)) as ws:
            frames, code = _read_until_close(ws)  # the other app's chat is not Fire's selected chat
        assert frames[0]["detail"] == NOT_SELECTED
        assert fire.voice.pipeline is pipeline and fire.lane.selected.session_id == THROWAWAY
        assert myapp.voice.pipeline is None


def test_a_second_socket_on_one_door_does_not_replace_the_other_doors(two_doors):
    client, engine, *_ = two_doors
    fire, myapp = engine.app("fire").state, engine.app("myapp").state
    assert _select(client, FIRE_BASE, THROWAWAY).status_code == 200
    assert _select(client, MYAPP_BASE, SECOND).status_code == 200
    with client.websocket_connect(_ws_url(FIRE_BASE, THROWAWAY), headers=_ws_headers(FIRE_BASE)) as fire_ws:
        assert fire_ws.receive_json()["event"] == "state"
        fire_pipeline = fire.voice.pipeline
        with client.websocket_connect(_ws_url(MYAPP_BASE, SECOND), headers=_ws_headers(MYAPP_BASE)) as myapp_ws:
            assert myapp_ws.receive_json()["event"] == "state"
            first_myapp = myapp.voice.pipeline
            assert first_myapp is not None and first_myapp.conversation_id == SECOND
            assert fire.voice.pipeline is fire_pipeline  # the other app's socket did not replace Fire's
            with client.websocket_connect(_ws_url(MYAPP_BASE, SECOND), headers=_ws_headers(MYAPP_BASE)) as second:
                assert second.receive_json()["event"] == "state"
                _, code = _read_until_close(myapp_ws)  # a newer socket on the same door replaces the older
                assert code == 1000
                assert myapp.voice.pipeline is not first_myapp
                assert fire.voice.pipeline is fire_pipeline
                fire_ws.send_json({"event": "dispatch", "mode": "auto"})
                assert fire_ws.receive_json() == {"event": "dispatch_state", "mode": "auto"}  # Fire's still answers


def test_modules_mount_on_their_door_only_before_the_page(two_doors):
    client, *_ = two_doors
    assert client.get(f"{MYAPP_BASE}/api/hello").json() == {"hello": "myapp"}
    assert client.get(f"{FIRE_BASE}/api/hello").status_code == 404


def test_shutdown_closes_the_shared_resources_once(tmp_path, stacks):
    resources = CountingResources()
    hello = HelloModule()
    doors = [Door("fire", "fire", FIRE_PORT, _page(tmp_path, "fire")),
             Door("myapp", "myapp", MYAPP_PORT, _page(tmp_path, "myapp"), modules=(hello,))]
    engine = Engine(doors, resources=resources, orca=FakeOrcaChat(), allowed={THROWAWAY}, warm=True)
    with TestClient(engine, base_url=FIRE_BASE) as client:
        assert _select(client, FIRE_BASE, THROWAWAY).status_code == 200
        assert _select(client, MYAPP_BASE, THROWAWAY).status_code == 200
        lanes = [engine.app(n).state.lane for n in ("fire", "myapp")]
        assert all(lane._poller is not None for lane in lanes)
        assert resources.closes == 0
    assert resources.warms == 1 and resources.closes == 1 and hello.closed == 1
    assert all(lane._poller is None for lane in lanes)


def test_the_old_way_owns_its_resources(stacks):
    """create_app(port=...) without the engine: no modules, and it warms and closes its own resources."""
    resources = CountingResources()
    guard, app = create_app(port=FIRE_PORT, lane=None, resources=resources, warm=True)
    assert app.state.modules == []
    with TestClient(guard, base_url=FIRE_BASE) as client:
        assert client.get("/api/hello").status_code == 404
    assert resources.warms == 1 and resources.closes == 1


# ── a real server on two test ports ────────────────────────────────────────


def _port_free(port: int) -> bool:
    with socket.socket() as probe:
        return probe.connect_ex(("127.0.0.1", port)) != 0


def _get(url: str, host: str | None = None) -> tuple[int, str]:
    request = urllib.request.Request(url, headers={"Host": host} if host else {})
    try:
        with urllib.request.urlopen(request, timeout=5) as response:
            return response.status, response.read().decode()
    except urllib.error.HTTPError as exc:
        return exc.code, exc.read().decode()


def _post_json(base: str, path: str, body: str) -> int:
    request = urllib.request.Request(f"{base}{path}", data=body.encode(), method="POST",
                                     headers={"Origin": base, "Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(request, timeout=5) as response:
            return response.status
    except urllib.error.HTTPError as exc:
        return exc.code


def _first_event(base: str) -> str:
    with urllib.request.urlopen(f"{base}/api/events", timeout=5) as response:
        return response.readline().decode()


def test_one_uvicorn_server_on_two_ports(tmp_path, stacks):
    """As __main__ runs it: one server, one bound socket per door, routed by the arrival port."""
    if not (_port_free(FIRE_PORT) and _port_free(MYAPP_PORT)):
        pytest.skip(f"{FIRE_PORT} or {MYAPP_PORT} is in use")
    resources = CountingResources()
    doors = [Door("fire", "fire", FIRE_PORT, _page(tmp_path, "fire")),
             Door("fire@8851", "fire", MYAPP_PORT, _page(tmp_path, "fire-two"))]
    engine = Engine(doors, resources=resources, orca=FakeOrcaChat(), allowed={THROWAWAY}, warm=True)
    server = uvicorn.Server(uvicorn.Config(engine, host="127.0.0.1", port=FIRE_PORT, log_level="warning",
                                           timeout_graceful_shutdown=3))
    sockets = [uvicorn.Config(engine, host="127.0.0.1", port=d.port, log_level="warning").bind_socket() for d in doors]
    thread = threading.Thread(target=server.run, kwargs={"sockets": sockets}, daemon=True)
    thread.start()
    try:
        deadline = time.monotonic() + 10
        while not server.started and time.monotonic() < deadline:
            time.sleep(0.05)
        assert server.started
        assert "<title>fire</title>" in _get(f"{FIRE_BASE}/")[1]
        assert "<title>fire-two</title>" in _get(f"{MYAPP_BASE}/")[1]
        assert _get(f"{FIRE_BASE}/api/health")[0] == 200 and _get(f"{MYAPP_BASE}/api/health")[0] == 200
        assert _get(f"{FIRE_BASE}/api/health", host=f"127.0.0.1:{MYAPP_PORT}")[0] == 403
        assert _post_json(FIRE_BASE, "/api/chats/select", f'{{"sessionId": "{THROWAWAY}"}}') == 200
        assert f'"sessionId": "{THROWAWAY}"' in _first_event(FIRE_BASE)  # each door's own event stream
        assert '"chat": null' in _first_event(MYAPP_BASE)
    finally:
        server.should_exit = True
        thread.join(timeout=10)
    assert not thread.is_alive()
    assert resources.warms == 1 and resources.closes == 1
    assert _port_free(FIRE_PORT) and _port_free(MYAPP_PORT)


def test_a_door_without_the_browser_option_is_reported_to_the_shell(tmp_path, stacks):
    doors = [Door("fire", "fire", FIRE_PORT, _page(tmp_path, "fire")), Door("myapp", "myapp", MYAPP_PORT, _page(tmp_path, "myapp"))]
    engine = Engine(doors, resources=CountingResources(), orca=FakeOrcaChat(chats=[]), allowed=set(), warm=False)
    assert engine.surface.origins == {"fire": FIRE_BASE, "myapp": MYAPP_BASE}


def test_a_module_that_fails_to_start_or_close_never_stops_the_engine(tmp_path, stacks):
    class Starts(HelloModule):
        name = "starts"
        started = 0

        def start(self, app) -> None:
            Starts.started += 1

    class Broken(HelloModule):
        name = "broken"

        def start(self, app) -> None:
            raise RuntimeError("cannot start")

        async def close(self) -> None:
            raise RuntimeError("cannot close")

    good, bad = Starts(), Broken()
    doors = [Door("fire", "fire", FIRE_PORT, _page(tmp_path, "fire")),
             Door("myapp", "myapp", MYAPP_PORT, _page(tmp_path, "myapp"), modules=(bad, good))]
    engine = Engine(doors, resources=CountingResources(), orca=FakeOrcaChat(chats=[]), allowed={THROWAWAY}, warm=True)
    with TestClient(engine, base_url=FIRE_BASE) as client:
        assert client.get(f"{MYAPP_BASE}/api/hello").json() == {"hello": "myapp"}  # it booted and serves
    assert Starts.started == 1 and good.closed == 1  # the next module still started and closed
