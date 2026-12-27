"""Orca as an app like any other: found if present, Disconnect and Connect again, and
Fire runs without it. No real Orca: Orca's runtime file and app bundle are pointed at a scratch folder."""

from __future__ import annotations

import asyncio
from types import SimpleNamespace
import json
import os
import shutil
import tempfile
from pathlib import Path

import pytest

from fire_engine.orca_chat import ChatInfo
from fire_engine.orca_rpc import OrcaUnavailable


@pytest.fixture
def mac(monkeypatch):
    """A scratch Mac: no Orca.app, no runtime file, unless a test puts them there. A short path, for unix sockets."""
    path = Path(tempfile.mkdtemp(prefix="oh-", dir="/tmp"))
    monkeypatch.setenv("FIRE_ORCA_RUNTIME", str(path / "orca-runtime.json"))
    monkeypatch.setenv("FIRE_ORCA_APPS", str(path / "Orca.app"))
    monkeypatch.delenv("FIRE_DIR", raising=False)
    yield path
    shutil.rmtree(path, ignore_errors=True)


def own_row(row: dict) -> dict:
    """Orca's rail row without the Settings pages Fire adds for it (Command-line tools, MCP servers)."""
    assert row["settings"]["commandLine"] is True
    return {key: value for key, value in row.items() if key != "settings"}


def _install(mac: Path) -> None:
    (mac / "Orca.app").mkdir()


async def _open(mac: Path):
    """Orca running: its runtime file names a unix socket that accepts."""
    sock = mac / "o.sock"
    async def answer(reader, writer):
        request = json.loads(await reader.readline())
        assert request["authToken"] == "t" and request["method"] == "session.tabs.listAll"
        writer.write(b'{"ok":true,"result":{}}\n')
        await writer.drain()
        writer.close()
    server = await asyncio.start_unix_server(answer, path=str(sock))
    (mac / "orca-runtime.json").write_text(json.dumps({"authToken": "t", "transports": [{"kind": "unix", "endpoint": str(sock)}]}))
    return server


class _DownRpc:
    async def call(self, method, params=None, *, timeout_s=8.0):
        raise OrcaUnavailable("Orca runtime file not found (is Orca running?)")


class _OrcaDown:
    """Orca's side of the lane, unreachable."""

    rpc = _DownRpc()

    async def list_chats(self):
        raise OrcaUnavailable("Orca runtime file not found (is Orca running?)")


# ── the one real bug: other apps without Orca ───────────────────────────────


def test_without_orca_another_apps_chat_can_still_be_selected(tmp_path):
    """HomesChat.list_chats let Orca's error out, so lane.select failed for every chat, other apps' too."""
    from test_homes import _fake_connected

    from fire_engine.homes.chat import HomesChat
    from fire_engine.homes.supervisor import Homes
    from fire_engine.lane import ChatLane

    homes = Homes(tmp_path, tmp_path / "state")
    _fake_connected(homes, "app", {"ahp-session:/t1": {"resource": "ahp-session:/t1", "provider": "x", "status": 1,
                                                       "title": "Fix the form", "workingDirectories": ["file:///x"]}},
                    profile={"profile": "saint-elmo/1.0", "dialect": {"otherWriters": "none"}},
                    states={"ahp-session:/t1": {"defaultChat": "ahp-chat:/t1"},
                            "ahp-chat:/t1": {"interactivity": "full", "turns": [], "status": 1}})
    chat = HomesChat(_OrcaDown(), homes)

    async def run():
        assert [c.session_id for c in await chat.list_chats()] == ["app~t1"]
        lane = ChatLane(chat, allowed=None)
        try:
            assert (await lane.select("app~t1")).title == "Fix the form"
        finally:
            await lane.close()

    asyncio.run(run())


def test_another_apps_chat_outline_and_older_history_never_go_to_orca(tmp_path):
    """The navigator's two reads for a home's chat come from the engine's mirror: with Orca away they answered 503."""
    from test_homes import _fake_connected

    from fire_engine.homes.chat import HomesChat
    from fire_engine.homes.supervisor import Homes
    from fire_engine.lane import ChatLane

    turns = [{"id": f"t{i}", "state": "complete", "startedAt": 1_795_000_000_000 + i, "message": {"text": f"question {i}"},
              "responseParts": [{"kind": "markdown", "id": "p", "content": f"answer {i}"}]} for i in range(3)]
    homes = Homes(tmp_path, tmp_path / "state")
    _fake_connected(homes, "app", {"ahp-session:/t1": {"resource": "ahp-session:/t1", "provider": "x", "status": 1,
                                                       "title": "Fix the form", "workingDirectories": ["file:///x"]}},
                    profile={"profile": "saint-elmo/1.0", "dialect": {"otherWriters": "none"}},
                    states={"ahp-session:/t1": {"defaultChat": "ahp-chat:/t1"},
                            "ahp-chat:/t1": {"interactivity": "full", "turns": turns, "status": 1}})
    lane = ChatLane(HomesChat(_OrcaDown(), homes), allowed=None)

    async def run():
        outline = await lane.chat_outline("app~t1")
        assert [(e["preview"], e.get("reply")) for e in outline["entries"]] == [
            ("question 0", "answer 0"), ("question 1", "answer 1"), ("question 2", "answer 2")]
        last = outline["entries"][-1]["sequence"]
        older = await lane.older_history("app~t1", last, 2)
        assert len(older["items"]) == 2 and older["hasOlder"] is True
        assert older["items"][-1]["sequence"] == last - 1 and older["oldestSequence"] == last - 2
        with pytest.raises(OrcaUnavailable):
            await lane.chat_outline("claude_abc")  # Orca's own chat still asks Orca (here: away)
        await lane.close()

    asyncio.run(run())


# ── the switch: on this Mac, open, the user's choice ───────────────────────


def test_a_person_without_orca_is_never_told_to_install_it(mac, tmp_path, monkeypatch):
    from fire_engine.orca_home import OrcaHome

    monkeypatch.setenv("FIRE_ORCA_CONNECTED", "0")  # a fresh install, whatever this machine has
    fresh = OrcaHome(tmp_path / "fresh")
    assert fresh.refusal() == "Connect an app to see its chats"
    (tmp_path / "cut").mkdir()
    (tmp_path / "cut/orca.json").write_text('{"conn')  # cut off by a power cut
    assert OrcaHome(tmp_path / "cut").refusal() == fresh.refusal()
    (tmp_path / "had").mkdir()
    (tmp_path / "had/orca.json").write_text('{"connected": true}')  # its Orca is gone from this machine
    assert OrcaHome(tmp_path / "had").refusal().startswith("Orca isn’t installed")


def test_orca_is_found_if_present_and_listed_nowhere_if_not(mac, tmp_path):
    from fire_engine.homes.supervisor import ORCA
    from fire_engine.orca_home import OrcaHome

    async def run():
        home = OrcaHome(tmp_path)
        await home.refresh(force=True)
        assert home.status() == "absent" and home.entry() is None, "a Mac without Orca: nothing about it anywhere"
        _install(mac)
        await home.refresh(force=True)
        assert home.status() == "closed"
        row = home.entry()
        assert row["state"] == "not connected" and row["reason"] == "Orca is closed. Open it"
        server = await _open(mac)
        try:
            await home.refresh(force=True)
            assert home.status() == "open" and home.entry() == ORCA
        finally:
            server.close()
            await server.wait_closed()
        (mac / "o.sock").unlink(missing_ok=True)
        await home.refresh(force=True)
        assert home.status() == "closed", "Orca quit: its socket refuses, it's closed again"

    asyncio.run(run())


def test_disconnect_is_remembered_and_connect_turns_it_back_on(mac, tmp_path):
    from fire_engine.homes.supervisor import ORCA
    from fire_engine.orca_home import OrcaHome

    changes = []
    home = OrcaHome(tmp_path, stand_in=True)
    home.on_change(changes.append)
    assert home.entry() == ORCA
    home.switch(False)
    assert json.loads((tmp_path / "orca.json").read_text()) == {"connected": False}
    assert home.status() == "off" and home.entry()["state"] == "available"
    assert OrcaHome(tmp_path, stand_in=True).status() == "off", "kept across restarts"
    home.switch(True)
    assert home.entry() == ORCA and OrcaHome(tmp_path, stand_in=True).status() == "open"
    assert changes == [False, True]


def test_paired_health_comes_from_verified_status_and_survives_a_runtime_gap(mac, tmp_path, monkeypatch):
    from fire_engine import orca_connection, orca_live
    from fire_engine.orca_home import GatedOrcaChat, OrcaHome

    _install(mac)
    live = orca_live.OrcaLive(tmp_path / "offer")
    live.proc = SimpleNamespace(returncode=None)  # its sidecar runs: the paired status stream reports Orca's health
    monkeypatch.setattr(orca_live, "_hub", live)
    home = OrcaHome(tmp_path)
    chat = GatedOrcaChat(None, home)

    async def unwanted_probe():
        pytest.fail("paired Orca health tried to probe the Unix RPC")

    async def probe_open():
        return True

    monkeypatch.setattr(home, "_probe", unwanted_probe)

    def status_frame(runtime):
        live.on_event({"t": "frame", "key": "status", "stream": "agentSession.subscribeStatus",
                       "runtimeId": runtime, "result": {"type": "snapshot", "sessions": []}})

    async def run():
        monkeypatch.setattr(home, "_probe", probe_open)
        await home.refresh(force=True)
        assert home.status() == "open", "before the stream's first answer, the shared Unix read decides"
        monkeypatch.setattr(home, "_probe", unwanted_probe)
        live.on_event({"t": "open", "key": "status"})
        assert home.paired() is None, "only a verified frame makes the stream speak for Orca"
        status_frame("first")
        assert home.status() == "open"
        live.on_event({"t": "close", "key": "status"})
        assert home.entry()["state"] == "reconnecting"
        assert (await chat.list_tree(selected="chosen"))["selected"] == "chosen"
        status_frame("first")
        assert home.status() == "open"
        live.on_event({"t": "down", "key": "status"})
        assert home.status() == "reconnecting"
        status_frame("first")
        live.on_event({"t": "frame", "key": "tabs", "runtimeId": "second", "result": {}})
        assert home.status() == "reconnecting"
        status_frame("second")
        assert home.status() == "open"
        live.on_event({"t": "close", "key": "status"})
        assert home.status() == "reconnecting"
        monkeypatch.setattr(orca_connection, "RECONNECT_S", 0.0)  # a gap longer than a reconnect: no word from it
        monkeypatch.setattr(home, "_probe", probe_open)
        await home.refresh(force=True)
        assert home.status() == "open", "an Orca that answers on its socket is reached"
        monkeypatch.setattr(orca_connection, "RECONNECT_S", 30.0)
        status_frame("second")
        live.proc = SimpleNamespace(returncode=0)  # the sidecar stopped: one shared Unix read answers instead
        monkeypatch.setattr(home, "_probe", probe_open)
        await home.refresh(force=True)
        assert home.status() == "open"
        home.switch(False)
        assert home.entry()["state"] == "available"

    asyncio.run(run())


def test_unpaired_health_reads_share_one_probe_and_back_off(mac, tmp_path, monkeypatch):
    from fire_engine.orca_home import OrcaHome

    _install(mac)
    home = OrcaHome(tmp_path)
    calls = 0

    async def probe():
        nonlocal calls
        calls += 1
        await asyncio.sleep(0.01)
        return False

    monkeypatch.setattr(home, "_probe", probe)

    async def run():
        await asyncio.gather(*(home.refresh() for _ in range(10)))
        assert calls == 1
        assert home.status() == "closed"

    asyncio.run(run())


def test_every_orca_call_is_refused_while_orca_is_off_or_away(mac, tmp_path):
    """The one choke point: the engine's single OrcaRpc. Off, absent or closed, a call raises OrcaOff (an
    OrcaUnavailable, which every Orca-direct module already answers in words) and never reaches the socket."""
    from fire_engine.orca_home import GatedRpc, OrcaHome, OrcaOff

    calls = []

    class Rpc:
        async def call(self, method, params=None, *, timeout_s=8.0):
            calls.append(method)
            return {"ok": True, "result": {}}

    async def run():
        home = OrcaHome(tmp_path)
        rpc = GatedRpc(Rpc(), home)
        with pytest.raises(OrcaOff, match="isn’t installed"):
            await rpc.call("session.tabs.listAll", {})
        _install(mac)
        await home.refresh(force=True)
        with pytest.raises(OrcaOff, match="Orca is closed"):
            await rpc.call("session.tabs.listAll", {})
        server = await _open(mac)
        try:
            await home.refresh(force=True)
            assert (await rpc.call("session.tabs.listAll", {}))["ok"]
            home.switch(False)
            with pytest.raises(OrcaOff, match="disconnected"):
                await rpc.call("agentSession.send", {})
            assert isinstance(OrcaOff("x"), OrcaUnavailable)
        finally:
            server.close()
            await server.wait_closed()
        assert calls == ["session.tabs.listAll"]

    asyncio.run(run())


# ── the engine, end to end (no Orca touched) ───────────────────────────────


def _page(tmp_path: Path) -> Path:
    page = tmp_path / "page"
    page.mkdir()
    (page / "index.html").write_text("<!doctype html><title>page</title>")
    return page


def test_a_mac_without_orca_starts_clean(mac, tmp_path):
    """The page's first reads on a Mac with no Orca at all: every one answers 200, with nothing about Orca in it."""
    from fastapi.testclient import TestClient

    from conftest import FakeResources
    from fire_engine.doors import Door, Engine

    from fire_engine.chat_voices import ChatVoices

    engine = Engine([Door("fire", "fire", 8884, _page(tmp_path))], resources=FakeResources(), allowed=None, warm=False,
                    chat_voices=ChatVoices(tmp_path / "state"))
    base = "http://127.0.0.1:8884"
    with TestClient(engine, base_url=base) as client:
        assert client.get(f"{base}/api/homes").json() == {"homes": []}
        tree = client.get(f"{base}/api/tree")
        assert tree.status_code == 200 and tree.json()["projects"] == [] and tree.json()["connected"] is False
        assert tree.json()["homeState"] == "absent"
        chats = client.get(f"{base}/api/chats")
        assert chats.status_code == 200 and chats.json()["chats"] == []
        usage = client.get(f"{base}/api/usage")
        assert usage.status_code == 200 and usage.json() == {"ok": True, "off": True}
        assert client.get(f"{base}/api/crew").status_code == 200
        assert client.get(f"{base}/api/health").json()["orca"]["reachable"] is False


@pytest.mark.parametrize("homes_on", [True, False])
def test_orca_disconnects_and_connects_again_like_any_app(mac, tmp_path, monkeypatch, homes_on):
    """The rail's right-click (and apps.disconnect by voice) disconnects Orca as it does any app: Orca leaves the panel,
    the chat it had selected is let go, Orca's reads go quiet, and the "+" card can connect it again in one click."""
    from fastapi.testclient import TestClient

    from conftest import FakeOrcaChat, FakeResources
    from fire_engine.doors import Door, Engine
    from fire_engine.homes.supervisor import ORCA

    if homes_on:
        folder = Path(tempfile.mkdtemp(prefix="oh-me-", dir="/tmp"))
        os.chmod(folder, 0o700)
        monkeypatch.setenv("FIRE_DIR", str(folder))
    orca = FakeOrcaChat(chats=[ChatInfo("claude_abc", "Plan the week", "claude", "/tmp/Fire", "done", False)])
    from fire_engine.chat_voices import ChatVoices

    # Its own state folder: the switch is kept there (orca.json), never in the session's shared one.
    engine = Engine([Door("fire", "fire", 8884, _page(tmp_path))], resources=FakeResources(), orca=orca, allowed=None,
                    warm=False, chat_voices=ChatVoices(tmp_path / "state"))
    base = "http://127.0.0.1:8884"
    post = lambda client, path, body=None: client.post(f"{base}{path}", json=body or {}, headers={"Origin": base})  # noqa: E731
    try:
        with TestClient(engine, base_url=base) as client:
            assert own_row(client.get(f"{base}/api/homes").json()["homes"][0]) == ORCA
            assert post(client, "/api/chats/select", {"sessionId": "claude_abc"}).json()["ok"]
            assert client.post(f"{base}/api/homes/orca/disconnect").status_code == 403, "a page elsewhere can't do it"
            answer = post(client, "/api/homes/orca/disconnect")
            assert answer.status_code == 200 and answer.json() == {"ok": True, "id": "orca", "name": "Orca"}
            row = client.get(f"{base}/api/homes").json()["homes"][0]
            assert row["id"] == "orca" and row["state"] == "available"
            assert json.loads((tmp_path / "state" / "orca.json").read_text()) == {"connected": False}
            assert client.get(f"{base}/api/health").json()["selected"] is None, "Orca's chat was let go"
            tree = client.get(f"{base}/api/tree").json()
            assert tree["projects"] == [] and tree["connected"] is False
            assert client.get(f"{base}/api/chats").json()["chats"] == []
            assert post(client, "/api/chats/select", {"sessionId": "claude_abc"}).status_code == 404
            assert post(client, "/api/homes/someapp/connect").status_code == 400, "other apps connect by their agent"
            answer = post(client, "/api/homes/orca/connect")
            assert answer.status_code == 200 and answer.json() == {"ok": True, "id": "orca", "name": "Orca"}
            assert own_row(client.get(f"{base}/api/homes").json()["homes"][0]) == ORCA
            assert [c["sessionId"] for c in client.get(f"{base}/api/chats").json()["chats"]] == ["claude_abc"]
    finally:
        if homes_on:
            shutil.rmtree(folder, ignore_errors=True)
