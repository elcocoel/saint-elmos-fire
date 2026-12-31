"""What Fire shows of a chat begun in Codex is what the chat runs with, never Fire's guess: Codex's list says the model and
effort, the chat's own file the rest, and Codex itself once Fire takes the chat. The page that has it open is told."""

from __future__ import annotations

import asyncio
import json
from pathlib import Path
from types import SimpleNamespace

import pytest

from fire_engine.homes.chat import HomesChat
from fire_engine.homes.supervisor import Homes
from test_codex_borrowed import bridge  # noqa: F401 - a fixture
from test_codex_helper_chats import Threads
from test_codex_journals import _turn
from test_codex_reasoning import _read
from test_codex_steer import _until_said
from test_connections import _chats, _log, _until, root  # noqa: F401

READ, WRITE = {"path": {"type": "special", "value": {"kind": "root"}}, "access": "read"}, {"path": {"type": "path", "path": "/w"}, "access": "write"}
PROFILES = {"ask": {"type": "managed", "file_system": {"type": "restricted", "entries": [READ]}},
            "workspace": {"type": "managed", "file_system": {"type": "restricted", "entries": [READ, WRITE]}},
            "full-access": {"type": "disabled"}}
clock = iter(range(1, 60))


def _settings(kind, *, model, effort, permissions, speed=None, mode=None, reviewer="user"):
    """One line of the chat's file as Codex 0.180.0 writes it, later than all before."""
    said = {"model": model, "approval_policy": "never" if permissions == "full-access" else "on-request", "approvals_reviewer": reviewer,
            "permission_profile": PROFILES[permissions], **({"service_tier": speed} if speed else {}),
            **({"collaboration_mode": {"mode": mode}} if mode else {})}
    payload = {"turn_id": "t", "effort": effort, **said} if kind == "turn_context" else {
        "type": kind, "thread_settings": {**said, "reasoning_effort": effort}}
    return json.dumps({"timestamp": f"2099-01-01T00:00:{next(clock):02}.000Z", "ordinal": 1,
                       "type": kind if kind == "turn_context" else "event_msg", "payload": payload}) + "\n"


def _begun(root, **runs):
    """A chat begun in Codex's own terminal."""
    threads = Threads(root)
    ident = threads.begin("Begun there", at=1)
    threads.rows[0].update({"model": runs["model"], "reasoningEffort": runs["effort"]})
    threads.file.write_text(json.dumps(threads.rows))
    file = Path(threads.rows[0]["path"])
    with file.open("a") as journal:
        journal.write(_settings("thread_settings_applied", **runs) + _turn("one"))
    return threads, ident, file


def _shown(homes, ident):
    """What the open page has, without asking again."""
    return homes.homes["codex"].link.client.states[f"ahp-chat:/{ident}"]["config"]["values"]


OWN = {"model": "a-model-codex-does-not-list", "effort": "tiny", "permissions": "full-access", "speed": "fast", "mode": "plan"}


def test_a_chat_begun_in_codex_shows_what_it_runs_with(root):  # noqa: F811
    threads, ident, file = _begun(root, **{**OWN, "speed": "priority"})
    chat, log = "codex~" + ident, root / "codex-calls.jsonl"

    async def show(homes, lane):
        await _until(lambda: chat in _chats(homes, "codex"), 20, "the chat")
        options = await lane.chat_options(chat)  # it opens, before any message
        assert (options["model"], options["effort"], options["permission"]["value"]) == (OWN["model"], "tiny", "full-access")
        assert _shown(homes, ident) == OWN
        # changed in Codex itself while it is open here; Codex's own window keeps the file open
        now = {**OWN, "model": "fake-small", "effort": "high", "permissions": "ask"}
        with file.open("a", buffering=1) as window:
            window.write(_settings("turn_context", model="fake-small", effort="high", permissions="ask"))
            await _until(lambda: _shown(homes, ident) == now, 10, "the change")
            window.write(_turn("two", answer="Said there."))
            await _until_said(lane, chat, "Said there.")
        threads.rows[0].update(model="fake-small", reasoningEffort="high")
        threads.file.write_text(json.dumps(threads.rows))
        # and the next message runs with that
        assert (await lane.send(chat, "hello")).ok
        await _until_said(lane, chat, "ok: hello", ended=True)
        turn = next(m["params"] for m in _log(log) if m.get("method") == "turn/start")
        assert (turn["model"], turn["effort"], turn["serviceTier"], turn["collaborationMode"]["mode"]) == ("fake-small", "high", "priority", "plan")
        assert _shown(homes, ident) == now

    _read(root, show, FAKE_LOG=str(log), FAKE_CODEX_THREADS=str(threads.file))


def test_the_list_alone_says_the_model_where_the_file_is_packed(root):  # noqa: F811
    threads, ident, file = _begun(root, **{**OWN, "speed": "priority"})
    file.unlink()

    async def show(homes, lane):
        await _until(lambda: "codex~" + ident in _chats(homes, "codex"), 20, "the chat")
        options = await lane.chat_options("codex~" + ident)
        assert (options["model"], options["effort"]) == (OWN["model"], "tiny")

    _read(root, show, FAKE_CODEX_THREADS=str(threads.file))


@pytest.mark.parametrize("since", ["nothing", "changed in Codex"])
def test_permissions_picked_in_fire_stand_after_a_restart_until_codex_has_others(root, since):  # noqa: F811
    threads, ident, file = _begun(root, model="fake-big", effort="low", permissions="ask")
    chat, log = "codex~" + ident, root / "codex-calls.jsonl"

    async def pick(homes, lane):
        await _until(lambda: chat in _chats(homes, "codex"), 20, "the chat")
        await lane.set_chat_option(chat, "permissionMode", "workspace")
        assert _shown(homes, ident)["permissions"] == "workspace"

    _read(root, pick, FAKE_LOG=str(log), FAKE_CODEX_THREADS=str(threads.file))
    with file.open("a") as journal:  # Codex writes it down; and then, perhaps, somebody chooses in Codex
        journal.write(_settings("thread_settings_applied", model="fake-big", effort="low", permissions="workspace"))
        if since != "nothing":
            journal.write(_settings("thread_settings_applied", model="fake-big", effort="low", permissions="ask"))
    log.unlink()
    kept = "workspace" if since == "nothing" else "ask"

    async def again():
        homes = Homes(root, root / "engine-state", tick_s=0.2)
        await homes.start()
        try:
            await _until(lambda: homes.connected("codex") and chat in _chats(homes, "codex"), 60, "Codex connected again")
            lane = HomesChat(object(), homes)
            assert (await lane.chat_options(chat))["permission"]["value"] == kept
            assert (await lane.send(chat, "hello")).ok
            await _until_said(lane, chat, "ok: hello", ended=True)
            assert _shown(homes, ident)["permissions"] == kept
        finally:
            await homes.close()

    asyncio.run(asyncio.wait_for(again(), 90))
    said = [m["params"]["sandboxPolicy"]["type"] for m in _log(log) if m.get("method") == "thread/settings/update"]
    assert set(said) == ({"workspaceWrite"} if since == "nothing" else set())


def test_taking_a_chat_never_widens_what_it_may_do(bridge):  # noqa: F811
    """Codex can open a chat with other permissions than its file says. Narrower ones in the file are said again; wider ones
    only where the user picked them in Fire."""
    asked = []

    async def call(method, params, wait=0):
        asked.append((method, (params.get("sandboxPolicy") or {}).get("type")))
        return {"approvalPolicy": "on-request", "sandbox": {"type": "workspaceWrite"}} if method == "thread/resume" else {}

    async def taken(**known):
        app, shown = bridge.CodexApp({}), []
        app.rpc, app.chats, app.native = SimpleNamespace(call=call), [bridge.AppChat("t", "T", Path("/tmp"))], {"t": "t"}
        app.on_taken = lambda cid, runs: shown.append(runs["permissions"])
        for name, mode in known.items():
            setattr(app, name, {"t": mode})
        asked.clear()
        await app.take("t")
        return shown[0], [sandbox for method, sandbox in asked if method == "thread/settings/update"]

    assert asyncio.run(taken(recorded="full-access")) == ("workspace", [])
    assert asyncio.run(taken(recorded="ask")) == ("ask", ["readOnly"])
    assert asyncio.run(taken(picked="full-access", recorded="workspace")) == ("full-access", ["dangerFullAccess"])
