"""Every door on one engine: doors from the data folder, opened while the engine runs, and the window tool's calls
reaching the door that shows their chat.

- ``<FIRE_DIR>/doors/<name>.json`` names a door the user keeps on this machine (fire_engine/doors.py). The engine serves
  it at start and opens, reopens and closes such doors while it runs, each on its own listener, as their files come,
  change and go. A wrong file, a taken name or a taken port is skipped, never fatal.
- A call that names its chat (the window tool sends it: fire_engine/window_mcp.py) reaches the door whose page shows
  that chat; one that no open door shows reaches the current door, and the answer says so (fire_engine/surface.py).
"""

from __future__ import annotations

import asyncio
import json
import socket
import threading
import time
import urllib.error
import urllib.request
from pathlib import Path

import pytest
import uvicorn
from fastapi.testclient import TestClient

import fire_engine.app as app_module
import fire_engine.doors as doors_module
from conftest import THROWAWAY, FakeOrcaChat, FakeResources, FakeStack
from conftest import own_port as _free_port
from fire_engine.doors import Door, Engine, read_folder
from fire_engine.lease import MicLease
from fire_engine.orca_chat import ChatInfo
from fire_engine.surface import SurfaceRelay

SECOND = "claude_25e1e0f9_dc89_4ed0_ad92_4a7e448ad788"


def _port_free(port: int) -> bool:
    with socket.socket() as probe:
        return probe.connect_ex(("127.0.0.1", port)) != 0


def _page(tmp_path: Path, name: str) -> Path:
    folder = tmp_path / name
    folder.mkdir(parents=True)
    (folder / "index.html").write_text(f"<!doctype html><title>{name}</title>")
    return folder


def _get(url: str, host: str | None = None) -> tuple[int, str]:
    request = urllib.request.Request(url, headers={"Host": host} if host else {})
    try:
        with urllib.request.urlopen(request, timeout=5) as response:
            return response.status, response.read().decode()
    except urllib.error.HTTPError as exc:
        return exc.code, exc.read().decode()
    except (urllib.error.URLError, OSError):
        return 0, ""


def _until(check, seconds: float = 60.0):
    deadline = time.monotonic() + seconds
    while time.monotonic() < deadline:
        if value := check():
            return value
        time.sleep(0.05)
    return check()


MODULE = '''
class Desk:
    name = "desk"
    def __init__(self, engine, config):
        self.engine, self.config = engine, config
    def mount(self, app):
        @app.get("/api/desk")
        async def desk():
            return {"door": app.state.door.name, "config": self.config}
    async def close(self):
        (__import__("pathlib").Path(self.config["closed"])).write_text("closed")

def make(engine, config=None):
    return Desk(engine, config)
'''


@pytest.fixture
def stacks(monkeypatch):
    stack = {"nemotron_pvad_candidate": FakeStack("nemotron_pvad_candidate")}
    monkeypatch.setattr(app_module, "resolve_stack", lambda sid: stack.get((sid or "nemotron_pvad_candidate").lower()))


def _write(folder: Path, name: str, entry: dict) -> Path:
    folder.mkdir(parents=True, exist_ok=True)
    temp = folder / f".{name}.tmp"
    temp.write_text(json.dumps(entry))
    temp.replace(folder / f"{name}.json")  # as a keeper writes it: whole, in one step
    return folder / f"{name}.json"


# ── the folder ──────────────────────────────────────────────────────────────


def test_the_folder_names_doors_and_skips_wrong_files(tmp_path, caplog):
    folder = tmp_path / "doors"
    page = str(tmp_path / "page")
    _write(folder, "desk", {"port": 8899, "page": page, "module": str(tmp_path / "m.py"), "config": {"a": 1}})
    _write(folder, "plain", {"port": 8898, "page": page})
    _write(folder, "fire", {"port": 8897, "page": page})            # a shipped door's name
    _write(folder, "phone", {"port": 8897, "page": page})           # the phone door's
    _write(folder, "relative", {"port": 8897, "page": "apps/x"})
    _write(folder, "noport", {"page": page})
    _write(folder, "boolport", {"port": True, "page": page})
    _write(folder, "badmodule", {"port": 8897, "page": page, "module": "m.txt"})
    _write(folder, "badconfig", {"port": 8897, "page": page, "config": [1]})
    _write(folder, "not-a-name", {"port": 8897, "page": page})
    (folder / "broken.json").write_text("{")                       # half written: looked at again next time
    warned: set = set()
    found = read_folder(folder, warned=warned)
    assert set(found) == {"desk", "plain"}
    desk = found["desk"]
    assert (desk.door.name, desk.door.kind, desk.door.port, desk.door.web_dist) == ("desk", "desk", 8899, Path(page))
    assert desk.door.browser is True and desk.module == tmp_path / "m.py" and desk.config == {"a": 1}
    assert found["plain"].module is None and found["plain"].config is None
    assert caplog.text.count("not a door entry") == 8
    read_folder(folder, warned=warned)
    assert caplog.text.count("not a door entry") == 8  # each wrong file is said once
    assert read_folder(None) == {} and read_folder(tmp_path / "absent") == {}


def test_the_folder_is_in_the_data_folder():
    assert doors_module.door_folder({"FIRE_DIR": "/data/Fire"}) == Path("/data/Fire/doors")
    assert doors_module.door_folder({}) is None


# ── a running engine ────────────────────────────────────────────────────────


class _Running:
    """The engine as __main__ runs it: one server on Fire's port; the folder's doors on their own listeners."""

    def __init__(self, engine: Engine, port: int) -> None:
        self.engine = engine
        self.server = uvicorn.Server(uvicorn.Config(engine, host="127.0.0.1", port=port, log_level="warning",
                                                    timeout_graceful_shutdown=3))
        sockets = [uvicorn.Config(engine, host="127.0.0.1", port=port, log_level="warning").bind_socket()]
        self.thread = threading.Thread(target=self.server.run, kwargs={"sockets": sockets}, daemon=True)

    def __enter__(self):
        self.thread.start()
        assert _until(lambda: self.server.started)
        return self

    def __exit__(self, *exc):
        self.server.should_exit = True
        self.thread.join(timeout=15)
        assert not self.thread.is_alive()


def test_a_door_file_opens_changes_and_closes_a_door_on_the_running_engine(tmp_path, monkeypatch, stacks):
    monkeypatch.setattr(doors_module, "FOLLOW_S", 0.1)
    fire, desk = _free_port(), _free_port()
    folder = tmp_path / "data" / "doors"
    module = tmp_path / "desk_door.py"
    module.write_text(MODULE)
    closed = tmp_path / "closed"

    def module_closed() -> bool:
        # the engine drops a door before its module's close() has written the file
        return closed.exists() and closed.read_text() == "closed"

    resources = FakeResources()
    engine = Engine([Door("fire", "fire", fire, _page(tmp_path, "fire"))], resources=resources, orca=FakeOrcaChat(),
                    allowed={THROWAWAY}, warm=False, folder=folder)
    with _Running(engine, fire):
        assert _port_free(desk)
        _write(folder, "desk", {"port": desk, "page": str(_page(tmp_path, "desk")), "module": str(module),
                                "config": {"engine_url": "http://127.0.0.1:1", "closed": str(closed)}})
        assert _until(lambda: _get(f"http://127.0.0.1:{desk}/")[0] == 200)
        assert "<title>desk</title>" in _get(f"http://127.0.0.1:{desk}/")[1]
        status, body = _get(f"http://127.0.0.1:{desk}/api/desk")
        assert status == 200 and json.loads(body)["door"] == "desk"
        assert json.loads(body)["config"]["engine_url"] == "http://127.0.0.1:1"
        assert _get(f"http://127.0.0.1:{desk}/api/health")[0] == 200  # Fire's API on the new door
        assert _get(f"http://127.0.0.1:{desk}/api/health", host=f"127.0.0.1:{fire}")[0] == 403  # its own guard
        assert _get(f"http://127.0.0.1:{fire}/api/desk")[0] != 200  # the module is on its door only
        # one engine: the new door shares the lease, the relay and the resources
        assert engine.app("desk").state.lease is engine.lease and "desk" in engine.surface.doors
        # a changed file reopens the door with its new page
        _write(folder, "desk", {"port": desk, "page": str(_page(tmp_path, "desk-two")), "module": str(module),
                                "config": {"closed": str(closed)}})
        assert _until(lambda: "<title>desk-two</title>" in _get(f"http://127.0.0.1:{desk}/")[1])
        assert _until(module_closed)  # the old door's module closed
        closed.unlink()
        # no file: the door closes and its port is free again
        (folder / "desk.json").unlink()
        assert _until(lambda: _port_free(desk) and "desk" not in engine.by_name)
        assert _until(module_closed) and "desk" not in engine.surface.doors
        assert _get(f"http://127.0.0.1:{fire}/api/health")[0] == 200  # Fire's door never moved
    assert _port_free(fire) and _port_free(desk)


def test_a_door_in_the_folder_at_start_is_served_from_the_start_and_closed_at_shutdown(tmp_path, stacks):
    fire, desk = _free_port(), _free_port()
    folder = tmp_path / "doors"
    _write(folder, "desk", {"port": desk, "page": str(_page(tmp_path, "desk"))})
    engine = Engine([Door("fire", "fire", fire, _page(tmp_path, "fire"))], resources=FakeResources(),
                    orca=FakeOrcaChat(), allowed=set(), warm=False, folder=folder)
    with _Running(engine, fire):
        assert "<title>desk</title>" in _get(f"http://127.0.0.1:{desk}/")[1]  # open once the engine says it started
    assert _port_free(desk)


def test_a_door_that_cannot_open_is_skipped_and_never_stops_the_engine(tmp_path, monkeypatch, stacks, caplog):
    monkeypatch.setattr(doors_module, "FOLLOW_S", 0.05)
    fire, held = _free_port(), _free_port()
    folder = tmp_path / "doors"
    holder = socket.socket()
    holder.bind(("127.0.0.1", held))
    holder.listen()
    try:
        _write(folder, "taken", {"port": held, "page": str(_page(tmp_path, "taken"))})
        _write(folder, "same", {"port": fire, "page": str(_page(tmp_path, "same"))})  # Fire's own port
        broken = tmp_path / "broken.py"
        broken.write_text("raise RuntimeError('no')\n")
        _write(folder, "broken", {"port": _free_port(), "page": str(_page(tmp_path, "broken")), "module": str(broken)})
        engine = Engine([Door("fire", "fire", fire, _page(tmp_path, "fire"))], resources=FakeResources(),
                        orca=FakeOrcaChat(), allowed=set(), warm=False, folder=folder)
        with _Running(engine, fire):
            assert _until(lambda: caplog.text.count("not opened") >= 3)
            time.sleep(0.4)  # several looks more
            assert _get(f"http://127.0.0.1:{fire}/api/health")[0] == 200
            assert set(engine.by_name) == {"fire"}
            assert caplog.text.count("not opened") == 3  # once each, not on every look
    finally:
        holder.close()


OFFERING = '''
class Desk:
    name = "desk"
    def __init__(self, engine, config):
        self.engine, self.config = engine, config
    def mount(self, app):
        async def note(params, chat):
            return {"ok": True}
        self.engine.surface.offer("desk", {"desk.note": ({"description": "A note"}, note)})
        tries = __import__("pathlib").Path(self.config["tries"])
        tries.write_text(tries.read_text() + "x" if tries.exists() else "x")
        if self.config.get("fails") and tries.read_text() == "x":
            raise RuntimeError("not yet")

def make(engine, config=None):
    return Desk(engine, config)
'''


@pytest.mark.parametrize("why", ["its module fails", "its port is taken", "it is closed"])
def test_a_door_that_failed_to_open_or_closed_opens_again_with_its_commands(tmp_path, stacks, why):
    """The engine forgets the commands of a door that is not open, so its next try is not refused as a name taken."""
    module = tmp_path / "desk_door.py"
    module.write_text(OFFERING)
    fire, desk = _free_port(), _free_port()
    folder = tmp_path / "doors"
    engine = Engine([Door("fire", "fire", fire, _page(tmp_path, "fire"))], resources=FakeResources(),
                    orca=FakeOrcaChat(), allowed=set(), warm=False, folder=folder)
    holder = socket.socket() if why == "its port is taken" else None
    if holder:
        holder.bind(("127.0.0.1", desk))
        holder.listen()

    async def two_tries():
        entry = {"port": desk, "page": str(_page(tmp_path, "desk")), "module": str(module),
                 "config": {"tries": str(tmp_path / "tries"), "fails": why == "its module fails"}}
        file = _write(folder, "desk", entry)
        await engine.sync_folder()
        if why == "it is closed":
            assert "desk" in engine.by_name and "desk.note" in engine.surface.commands
            file.unlink()
            await engine.sync_folder()
        assert "desk" not in engine.by_name
        assert "desk.note" not in engine.surface.commands
        if holder:
            holder.close()
        engine._folder_failed.clear()  # the wait before a failed door's next try
        _write(folder, "desk", entry)
        await engine.sync_folder()
        assert "desk" in engine.by_name and "desk.note" in engine.surface.commands
        assert await engine.close_door("desk")

    asyncio.run(two_tries())


# ── the window tool's calls reach the door that shows their chat ───────────


def test_a_chat_shown_in_one_door_takes_its_calls_there():
    relay = SurfaceRelay(MicLease(), doors=["fire", "desk"])
    shown = {"fire": {"a"}, "desk": {"b"}}
    relay.shows = lambda door: shown[door]
    relay.open("fire", "t1")
    relay.open("desk", "t2")
    assert relay.route(None, arrived="fire", chat="b") == ("desk", None)
    assert relay.route(None, arrived="desk", chat="a") == ("fire", None)
    assert relay.route("fire", arrived="fire", chat="b") == ("fire", None)  # a named door wins
    target, note = relay.route(None, arrived="fire", chat="c")  # shown nowhere: the current door, said so
    assert target == "fire" and "not shown" in note and "c" in note
    assert relay.route(None, arrived="fire", chat=None) == ("fire", None)


def test_a_chat_named_by_its_apps_own_id_is_found_in_fires_list():
    from types import SimpleNamespace

    from fire_engine.homes.supervisor import Homes
    link = SimpleNamespace(sessions={"ahp-session:/me-1": {"_meta": {"saint-elmo/agentRef": {"id": "ses_a"}}}, "ahp-session:/ses_b": {}})
    homes = SimpleNamespace(homes={"opencode": SimpleNamespace(id="opencode", link=link)}, _find=Homes._find)
    relay = SurfaceRelay(MicLease(), doors=["fire"])
    assert relay.named("opencode~ses_a") == "opencode~ses_a"  # an engine with no apps
    relay.names = lambda chat: Homes.chat_named(homes, chat)
    assert [relay.named(f"opencode~{it}") for it in ("ses_a", "me-1", "ses_b", "gone")] == [
        "opencode~me-1", "opencode~me-1", "opencode~ses_b", "opencode~gone"]
    assert relay.named("codex_1") == "codex_1" and relay.named(None) is None


def test_a_chat_shown_in_two_doors_goes_where_the_user_is():
    lease = MicLease()
    relay = SurfaceRelay(lease, doors=["fire", "desk"])
    relay.shows = lambda door: {"a"}
    relay.open("fire", "t1")
    relay.open("desk", "t2")
    lease.claim("fire", "t1")
    assert relay.route(None, arrived="desk", chat="a") == ("fire", None)
    lease.claim("desk", "t2")
    assert relay.route(None, arrived="fire", chat="a") == ("desk", None)


def test_a_door_without_an_open_page_does_not_take_the_call():
    relay = SurfaceRelay(MicLease(), doors=["fire", "desk"])
    relay.shows = lambda door: {"b"} if door == "desk" else set()
    relay.open("fire", "t1")  # the desk's lane still has the chat, but its page is closed
    target, note = relay.route(None, arrived="fire", chat="b")
    assert target == "fire" and note


def test_the_engine_says_which_chats_each_door_shows(tmp_path, stacks):
    """A chat the desk's page selected is shown there; Fire's page shows another; the surface route follows."""
    fire, desk = 8850, 8852
    orca = FakeOrcaChat(chats=[ChatInfo(THROWAWAY, "Throwaway", "opencode", "Fire", None, True),
                               ChatInfo(SECOND, "Second", "claude", "Fire", None, True)])
    doors = [Door("fire", "fire", fire, _page(tmp_path, "fire")),
             Door("desk", "desk", desk, _page(tmp_path, "desk"), browser=True)]
    engine = Engine(doors, resources=FakeResources(), orca=orca, allowed={THROWAWAY, SECOND}, warm=False, folder=None)
    fire_base, desk_base = f"http://127.0.0.1:{fire}", f"http://127.0.0.1:{desk}"
    with TestClient(engine, base_url=fire_base) as client:
        for base, chat in ((fire_base, THROWAWAY), (desk_base, SECOND)):
            response = client.post(f"{base}/api/chats/select", json={"sessionId": chat}, headers={"Origin": base})
            assert response.status_code == 200, response.text
        assert engine.shows("fire") == {THROWAWAY} and engine.shows("desk") == {SECOND}
        assert engine.shows("nowhere") == set()
        engine.surface.open("fire", "t1")
        engine.surface.open("desk", "t2")
        # the window tool's call arrives on Fire's door, as it always does; it reaches the door showing its chat
        seen = client.get(f"{fire_base}/api/surface", params={"chat": SECOND}).json()
        assert seen["current"] == "desk" and "note" not in seen
        seen = client.get(f"{fire_base}/api/surface", params={"chat": THROWAWAY}).json()
        assert seen["current"] == "fire"
        seen = client.get(f"{fire_base}/api/surface", params={"chat": "orca-elsewhere"}).json()
        assert seen["current"] == "fire" and "not shown" in seen["note"]


def test_the_window_tool_names_its_chat_on_every_call(monkeypatch):
    from fire_engine import window_mcp

    sent: list[dict] = []

    class _Response:
        def __init__(self, body):
            self.body = body

        def __enter__(self):
            return self

        def __exit__(self, *exc):
            return False

        def read(self):
            return json.dumps({"ok": True, "code": "ok", "message": "", "door": "desk"}).encode()

    def fake_open(_opener, request, timeout=None):
        sent.append(json.loads(request.data))
        return _Response(request.data)

    monkeypatch.setenv(window_mcp.URL_ENV, "http://127.0.0.1:1")
    monkeypatch.delenv(window_mcp.DIR_ENV, raising=False)
    monkeypatch.setattr(window_mcp.urllib.request.OpenerDirector, "open", fake_open)
    monkeypatch.setenv(window_mcp.CHAT_ENV, "claude~abc")
    window_mcp.surface({"operation": "discover"})
    assert sent[-1]["chat"] == "claude~abc"
    monkeypatch.delenv(window_mcp.CHAT_ENV)
    monkeypatch.setenv("ORCA_AGENT_SESSION_ID", "orca-session-1")
    window_mcp.surface({"operation": "discover"})
    assert sent[-1]["chat"] == "orca-session-1"
    window_mcp.surface({"operation": "discover", "door": "fire"})  # a named door still learns who calls
    assert sent[-1]["chat"] == "orca-session-1"
    monkeypatch.delenv("ORCA_AGENT_SESSION_ID")
    window_mcp.surface({"operation": "discover"})
    assert "chat" not in sent[-1]
