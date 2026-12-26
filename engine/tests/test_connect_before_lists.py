"""An app is connected once it can take a chat. Its old chats come after that, and a call that fails or never answers there
takes nothing down. (Codex 0.174 and 0.177.4 were seen to read 24,000 chats page by page before Fire said "connected".)"""

import asyncio
import json
import os
import time

import pytest

from fire_engine.connections import Library
from fire_engine.homes.supervisor import Homes
from test_connections import _chats, _log, _new_chat, _program, _shipped, _until, _with_env, root  # noqa: F401

#: The person has waited long enough by then; the engine itself gives a bridge 30 s.
SOON = 15


def _codex(root, monkeypatch, silent, own=None):
    """A made-up Codex that never answers ``silent``; ``own``: the chats Fire has there from before."""
    (root / "silent").write_text("\n".join(silent))
    if own:
        state = root / "state" / "codex"
        state.mkdir(parents=True)
        (state / "hosted.json").write_text(json.dumps({cid: f"thread-{cid}" for cid in own}))
        (state / "chat-info.json").write_text(json.dumps(
            {cid: {"title": f"Mine {cid}", "folder": str(root / "work")} for cid in own}))
    (root / "work").mkdir(exist_ok=True)
    library = Library(root, shipped=_shipped("codex", _program(root, "codex", "fake_codex.py")))
    assert library.connect("codex")[0] == 200
    _with_env(root, "codex", FAKE_LOG=str(root / "calls.jsonl"), HOME=str(root), FAKE_CODEX_SILENT=str(root / "silent"))
    return Homes(root, root / "engine-state", tick_s=0.2)


def _with_homes(homes, run):
    async def whole():
        await homes.start()
        try:
            await run()
        finally:
            await homes.close()
    asyncio.run(asyncio.wait_for(whole(), 120))


@pytest.mark.parametrize("silent", [["project/list"], ["thread/list"], ["project/list", "thread/list", "thread/resume"]])
def test_codex_connects_and_takes_a_new_chat_while_its_lists_never_answer(root, monkeypatch, silent):
    from fire_engine.homes.chat import HomesChat

    homes = _codex(root, monkeypatch, silent, own=["before"])

    async def run():
        began = time.monotonic()
        await _until(lambda: homes.connected("codex"), SOON, "Codex connected")
        chat = await _new_chat(homes, "codex", root / "work")
        receipt = await HomesChat(object(), homes).send(chat, "hello there")
        assert receipt.ok, receipt.error
        await _until(lambda: any(m.get("method") == "turn/start" for m in _log(root / "calls.jsonl")), 10, "the turn")
        assert time.monotonic() - began < SOON
        assert "codex~before" in _chats(homes, "codex"), "the chats Fire already had are there meanwhile"
        if "thread/list" not in silent:
            await _until(lambda: "codex~thread-from-the-app" in _chats(homes, "codex"), 10, "the app's chats, without its projects")

    _with_homes(homes, run)


def test_codex_keeps_its_connection_when_one_of_fires_own_chats_will_not_open(root, monkeypatch):
    """A thread another program holds: that chat says so when it is used, and everything else works."""
    from fire_engine.homes.chat import HomesChat

    homes = _codex(root, monkeypatch, [], own=["held", "free"])
    _with_env(root, "codex", FAKE_CODEX_HELD="thread-held")

    async def run():
        await _until(lambda: homes.connected("codex"), SOON, "Codex connected")
        assert {"codex~held", "codex~free"} <= set(_chats(homes, "codex"))
        lane = HomesChat(object(), homes)
        assert (await lane.send("codex~free", "hello")).ok
        turns = lambda: [m["params"]["threadId"] for m in _log(root / "calls.jsonl") if m.get("method") == "turn/start"]
        await _until(lambda: turns() == ["thread-free"], 10, "the free chat's turn")
        await lane.send("codex~held", "hello")
        await _until(lambda: "active writer" in str((homes.homes["codex"].last_error or {}).get("text")), 10, "why, in Codex's words")
        assert homes.connected("codex") and turns() == ["thread-free"]

    _with_homes(homes, run)


def test_a_setting_changed_before_the_thread_is_open_comes_before_the_message_sent_after_it(root, monkeypatch):
    homes = _codex(root, monkeypatch, ["thread/resume"], own=["mine"])

    async def run():
        await _until(lambda: homes.connected("codex"), SOON, "Codex connected")
        client = homes.homes["codex"].link.client
        channel = "ahp-chat:/mine"
        await client.subscribe(channel)
        asked = lambda: [m for m in _log(root / "calls.jsonl") if m.get("method") in ("thread/settings/update", "turn/start")
                         and m["params"]["threadId"] == "thread-mine"]
        await client.dispatch(channel, {"type": "chat/configChanged", "config": {"model": "fake-small"}})
        await client.dispatch(channel, {"type": "chat/turnStarted", "turnId": "t-1", "startedAt": "2026-01-01T00:00:00.000Z",
                                        "message": {"text": "after it"}})
        await _new_chat(homes, "codex", root / "work")  # nothing else waits with them
        assert asked() == []
        (root / "silent").write_text("")
        await client.request("x-saint-elmo/accountUsage", {"channel": "ahp-root://"})
        await _until(lambda: len(asked()) == 2, 10, "both")
        assert [m["method"] for m in asked()] == ["thread/settings/update", "turn/start"]
        assert asked()[1]["params"]["model"] == "fake-small"

    _with_homes(homes, run)


def test_a_codex_that_never_answers_says_so_beside_try_again_and_which_program_fire_picked(root, monkeypatch):
    from fire_engine.connection_setup import ConnectionSetup
    from fire_engine.homes import supervisor

    monkeypatch.setattr(supervisor, "START_WAIT_S", 2.0)
    homes = _codex(root, monkeypatch, ["model/list"])
    homes.library = Library(root, shipped=_shipped("codex", str(root / "bin" / "codex")))
    setup = ConnectionSetup(homes)

    async def run():
        row = lambda: next((r for r in setup.rows(homes.listing()) if r["id"] == "codex" and r.get("action") == "retry"), None)
        told = await _until(row, SOON, "Try again")
        assert told["reason"] == "Codex didn’t answer. Check that it opens by itself, then press Try again."
        assert told["short"] == "Didn’t answer. Check it opens by itself."
        assert told["details"].splitlines()[-2] == f"program: {root / 'bin' / 'codex'}"  # behind Copy, not in the tile

    _with_homes(homes, run)


def test_a_bridge_is_seen_on_a_machine_that_is_out_of_file_watches(root, monkeypatch):
    """Linux gives each user so many, and an editor can take them all: nothing says then that the live file is there."""
    from fire_engine.homes import supervisor

    async def says_nothing(*_, **__):
        yield None
        await asyncio.Event().wait()

    monkeypatch.setattr(supervisor, "store_changes", says_nothing)
    homes = _codex(root, monkeypatch, [])
    _with_homes(homes, lambda: _until(lambda: homes.connected("codex"), SOON, "Codex connected"))


def test_setup_does_not_stop_a_codex_that_is_still_putting_its_old_chats_in_its_index(root, monkeypatch):
    """Codex answers nothing before its index is done, and one that is stopped halfway refuses the next starts for minutes."""
    from fire_engine import connection_setup

    class Codex:
        async def start(self, *_, wait, **__):
            assert wait >= 300
            await asyncio.sleep(0.3)

        async def call(self, method, _):
            if self.silent:
                await asyncio.sleep(30)
            return {"account": {"type": "apiKey"}}

        async def close(self):
            pass

    async def never_starts():
        rpc = connection_setup.RPC()
        try:
            await rpc.start(_program(root, "codex", "fake_codex.py"), quiet=True, wait=0.5,
                            env={**os.environ, "HOME": str(root), "FAKE_LOG": str(root / "calls.jsonl"), "FAKE_CODEX_SILENT": str(root / "silent")})
        finally:
            await rpc.close()

    (root / "silent").write_text("initialize")
    with pytest.raises(TimeoutError, match="Codex didn’t answer"):
        asyncio.run(asyncio.wait_for(never_starts(), SOON))
    monkeypatch.setattr(connection_setup, "RPC", Codex)
    monkeypatch.setattr(connection_setup, "CODEX_ACCOUNT_S", 0.1)
    Codex.silent = False
    assert asyncio.run(connection_setup.account("codex", "/fake/codex")) == (None, "API billing")
    Codex.silent = True
    with pytest.raises(TimeoutError):
        asyncio.run(connection_setup.account("codex", "/fake/codex"))


def test_a_bridge_whose_program_only_starts_another_is_seen_as_soon_as_it_is_ready(root, monkeypatch):
    """Windows: a virtual environment's python.exe starts the real Python, which writes its own pid in the live file.
    Every connect and every start of Fire waited the whole 30 s there."""
    import sys

    homes = _codex(root, monkeypatch, [])
    path = root / "homes" / "codex.json"
    entry = json.loads(path.read_text())
    starter = "import subprocess, sys; sys.exit(subprocess.call(sys.argv[1:]))"
    entry["recipe"]["command"] = [sys.executable, "-c", starter, *entry["recipe"]["command"]]
    entry.pop("library", None)  # its recipe stays the one written here
    path.write_text(json.dumps(entry))

    async def run():
        await _until(lambda: homes.connected("codex"), SOON, "Codex connected")
        live = json.loads((root / "homes" / "codex.live.json").read_text())
        assert live["pid"] != homes.homes["codex"].proc.pid, "the starter is not the bridge"

    _with_homes(homes, run)
