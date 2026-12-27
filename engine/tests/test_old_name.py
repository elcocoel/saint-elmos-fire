"""The contract's old name at one connection (saint_elmo_kit/old_name.py): deleted together with it.

A bridge from before the new name, taken over in the middle of a chat and then swapped; an older engine on a new bridge
(a rollback); and an agent's own bridge for the old name, which Fire says needs to be made again. The old side is
today's kit and client with the names turned back, written to a scratch folder."""

from __future__ import annotations

import asyncio
import importlib
import json
import os
import subprocess
import sys
from pathlib import Path

import pytest

from contract_support import CHECK_CHAT, CHECK_SESSION, client_for, completed_turns, message, run, served, turn_started
from fire_engine.homes import handoff, supervisor
from fire_engine.homes.supervisor import Homes
from test_bridge_handoff import ENGINE, alive, connected, live_pid, posix, root, until  # noqa: F401 (root: a fixture)

BACK = (("saint_elmo", "mini_elmo"), ("SAINT_ELMO", "MINI_ELMO"), ("saint-elmo", "mini-elmo"))


def turned_back(source: Path, target: Path) -> None:
    text = source.read_text(encoding="utf-8")
    for new, old in BACK:
        text = text.replace(new, old)
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(text, encoding="utf-8")


def old_kit(folder: Path) -> Path:
    """A folder to put on PYTHONPATH, holding the kit as it was: ``mini_elmo_kit``, speaking only the old name."""
    for source in (ENGINE / "saint_elmo_kit").glob("*.py"):
        turned_back(source, folder / "mini_elmo_kit" / source.name)
    return folder


def recipe(root: Path, kit: str, path: Path) -> dict:
    folder = root / "scratch" / "fx"
    folder.mkdir(parents=True, exist_ok=True)
    return {"command": [sys.executable, "-m", f"{kit}.fixture_home", "--folder", str(folder), "--id", "fx", "--delta-ms", "60"],
            "cwd": str(root), "log": str(root / "fx.log"), "env": {"PYTHONPATH": str(path)}}


def register(root: Path, entry: dict) -> None:
    homes = root / "homes"
    homes.mkdir(mode=0o700, exist_ok=True)
    fd = os.open(homes / "fx.json", os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w") as handle:
        json.dump({"name": "Fixture", "agent": "fixture", **entry}, handle)


async def left_running(root: Path) -> int:
    """An old bridge the engine before the update started and left running, with its ownership record."""
    kit = old_kit(root / "old")
    homes = root / "homes"
    made = recipe(root, "mini_elmo_kit", kit)
    with open(root / "fx.log", "ab") as log:
        proc = subprocess.Popen(made["command"], cwd=made["cwd"], stdin=subprocess.DEVNULL, stdout=log, stderr=log,
                                start_new_session=True, env={**os.environ, **made["env"], "MINI_ELMO_HOMES": str(homes),
                                                             "MINI_ELMO_HOME_ID": "fx"})
    await until(lambda: live_pid(root) == proc.pid, 30, "the old bridge")
    record = handoff.record_start(homes, "fx", proc.pid, "old code", "/payload/old/engine")
    handoff.write_owner(homes, "fx", {**record, "leftRunningAt": handoff.now_iso()})
    return proc.pid


@posix
def test_an_old_bridge_taken_over_mid_chat_finishes_its_turns_and_is_then_swapped(root, monkeypatch):
    monkeypatch.setattr(supervisor, "SWAP_QUIET_S", 0.5)
    monkeypatch.setattr(handoff, "code_digest", lambda library, home_id, entry: "new code")

    async def go():
        register(root, {"library": "fx", "recipe": recipe(root, "saint_elmo_kit", ENGINE)})
        old = await left_running(root)
        live = json.loads((root / "homes" / "fx.live.json").read_text())
        before = await client_for(live["url"], live["token"])  # the chat is at work when the engine changes
        await before.subscribe(CHECK_CHAT)
        # Its turn asks something, so it lasts until the new engine is there and has seen it, however long that takes.
        await before.dispatch(CHECK_CHAT, turn_started("t1", "ask me something, then a long answer please"))
        await before.wait_for(lambda c: c.states[CHECK_CHAT].get("activeTurn"))
        await before.close()

        engine = Homes(root, tick_s=0.2)
        await engine.start()
        try:
            home = await connected(engine)
            client = home.link.client
            assert home.adopted["pid"] == old and home.stale and client.old_names
            assert client.profile["profile"] == "saint-elmo/1.0" and "workspaces" in client.profile["capabilities"]
            meta = home.link.sessions[CHECK_SESSION]["_meta"]
            assert meta["saint-elmo/check"] is True and not any(key.startswith("mini-elmo") for key in meta)

            await client.subscribe(CHECK_CHAT)
            assert client.states[CHECK_CHAT]["activeTurn"]["id"] == "t1", "still in its turn"
            await client.dispatch(CHECK_CHAT, {"type": "chat/pendingMessageSet", "kind": "queued", "id": "m1",
                                               "message": message("mini-elmo/tree")})
            await client.wait_for(lambda c: (c.states[CHECK_CHAT].get("_meta") or {}).get("saint-elmo/queue"))
            where = await client.request("x-saint-elmo/where", {"channel": CHECK_CHAT})
            assert where and live_pid(root) == old
            await client.dispatch(CHECK_CHAT, {"type": "chat/inputCompleted", "requestId": "t1-q", "response": "accept", "answers": {
                "name": {"state": "submitted", "value": {"kind": "text", "value": "a friend"}}}})
            states = client.states
            await until(lambda: len((states[CHECK_CHAT].get("turns") or [])) == 2, 60, "both turns")
            turns = states[CHECK_CHAT]["turns"]
            assert [t["state"] for t in turns] == ["complete", "complete"]
            assert turns[1]["message"]["text"] == "mini-elmo/tree", "someone's words are never translated"

            await until(lambda: live_pid(root) not in (None, old) and engine.connected("fx"), 60, "the swap")
            assert not alive(old) and not engine.homes["fx"].link.client.old_names and not engine.homes["fx"].stale
        finally:
            await engine.close()
    asyncio.run(asyncio.wait_for(go(), 180))


def test_an_older_engine_on_a_new_bridge_sees_the_names_it_knows(tmp_path, monkeypatch):
    """A rollback: the older Fire takes the new bridge over until it swaps it for its own."""
    old_kit(tmp_path)
    turned_back(ENGINE / "fire_engine" / "homes" / "client.py", tmp_path / "older_engine_client.py")
    monkeypatch.syspath_prepend(str(tmp_path))
    older = importlib.import_module("older_engine_client")
    assert older.PROFILE == "mini-elmo/1.0"

    async def go():
        async with served() as (_host, _home, url, token):
            client = older.HomeClient(url, token)
            new = await client_for(url, token)  # an engine of today on the same bridge, in its own names
            await client.connect()
            listed = (await client.request("listSessions", {"channel": "ahp-root://"}))["items"]
            check = next(s for s in listed if s["resource"] == CHECK_SESSION)
            assert client.profile["profile"] == "mini-elmo/1.0" and check["_meta"]["mini-elmo/check"] is True
            await client.subscribe(CHECK_CHAT)
            await new.subscribe(CHECK_CHAT)
            await client.dispatch(CHECK_CHAT, turn_started("t1", "hello"))
            await client.wait_for(lambda c: c.states[CHECK_CHAT].get("activeTurn"))
            await client.dispatch(CHECK_CHAT, {"type": "chat/pendingMessageSet", "kind": "queued", "id": "m1",
                                               "message": message("second")})
            await client.wait_for(lambda c: "mini-elmo/queue" in (c.states[CHECK_CHAT].get("_meta") or {}))
            assert await client.request("x-mini-elmo/where", {"channel": CHECK_CHAT})
            with pytest.raises(older.HomeRpcError) as refused:
                await client.request("x-mini-elmo/gitStatus", {"channel": CHECK_CHAT})
            assert refused.value.data["kind"] == "mini-elmo/notOffered"
            await client.wait_for(lambda c: len(completed_turns(c)) == 2, timeout_s=15)
            await new.wait_for(lambda c: len(completed_turns(c)) == 2, timeout_s=15)
            assert "saint-elmo/queue" in new.states[CHECK_CHAT]["_meta"] and not new.old_names
            await client.close()
            await new.close()
    run(go())


@posix
@pytest.mark.parametrize("entry", [{"profile": "mini-elmo/1.0"}, {}], ids=["its entry says so", "only its handshake does"])
def test_an_agents_own_bridge_for_the_old_name_is_told_plainly(root, entry):
    async def go():
        kit = old_kit(root / "old")
        made = recipe(root, "mini_elmo_kit", kit)
        made["env"]["MINI_ELMO_HOMES"] = str(root / "homes")
        register(root, {**entry, "recipe": made})
        engine = Homes(root, tick_s=0.2)
        await engine.start()
        try:
            home = await until(lambda: (h := engine.homes.get("fx")) and h.cause == "old" and h, 30,
                               "the plain message")
            assert home.as_json()["state"] == "unreachable" and "older Fire" in home.as_json()["reason"]
            await asyncio.sleep(1)
            assert home.cause == "old" and home.link is None and not home.bridge_running()
            register(root, {"profile": "saint-elmo/1.0", "recipe": recipe(root, "saint_elmo_kit", ENGINE)})
            home.next_start = home.next_link = 0  # its minute's pause
            await connected(engine)
        finally:
            await engine.close()
    asyncio.run(asyncio.wait_for(go(), 120))


@posix
def test_a_bridge_that_imports_the_old_kit_says_it_needs_to_be_made_again(root):
    """The old kit isn't in connect/kit-py any more, so such a bridge stops on its import."""
    async def go():
        made = {"command": [sys.executable, "-c", "import mini_elmo_kit.host"], "cwd": str(root), "log": str(root / "fx.log")}
        register(root, {"recipe": made})
        engine = Homes(root, tick_s=0.2)
        await engine.start()
        try:
            await until(lambda: (h := engine.homes.get("fx")) and h.cause == "old", 30, "the plain message")
        finally:
            await engine.close()
    asyncio.run(asyncio.wait_for(go(), 60))
