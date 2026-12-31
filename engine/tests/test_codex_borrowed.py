"""A chat begun in Codex itself is Codex's: Fire takes it for every input, not only for a message, and lets it go after.
The made-up Codex answers "thread not found" to anything asked of a chat that isn't open, as the real one does."""

from __future__ import annotations

import asyncio
import importlib
import re
import sys
from pathlib import Path
from types import SimpleNamespace

import pytest

from fire_engine.connections import LIBRARY_DIR
from fire_engine.homes.chat import HomesChat, OptionRefused
from fire_engine.homes.layers import Layers
from test_agent_cards import _item
from test_codex_reasoning import OLD, _read, _said
from test_codex_steer import _until_said
from test_connections import _chats, _log, _until, root  # noqa: F401

THREAD = OLD.partition("~")[2]
#: Asked of a chat with no input of the user's behind it (reads), or part of taking a chat and of opening Fire's own.
NO_INPUT = {"thread/list", "thread/read", "thread/turns/list", "thread/search", "thread/backgroundTerminals/list",
            "thread/start", "thread/resume", "thread/unsubscribe"}


def _calls(log):
    """What Codex was asked about the chat, in order, without the reads."""
    return [(m["method"], m["params"]) for m in _log(log) if (m.get("params") or {}).get("threadId") == THREAD and "method" in m
            and m["method"] not in ("thread/read", "thread/backgroundTerminals/list")]


async def _let_go(log, since=0):
    """The calls since then, once Fire has let the chat go: taken once, and held for all of it."""
    await _until(lambda: _calls(log)[since:] and _calls(log)[-1][0] == "thread/unsubscribe", 20, "the chat let go")
    return _calls(log)[since:]


async def _chat(homes):
    await _until(lambda: OLD in _chats(homes, "codex"), 20, "the app's own chat")


async def _message(homes, lane):
    assert (await lane.send(OLD, "hello")).ok
    await _until_said(lane, OLD, "ok: hello", ended=True)


async def _begun(lane, words="wait"):
    assert (await lane.send(OLD, words)).ok
    for _ in range(100):  # its own words, not those of a turn before
        working, said = await _said(lane, OLD)
        if working and said[-1] == ("assistant", "Working."):
            return
        await asyncio.sleep(0.1)
    raise AssertionError(said)


async def _steer(homes, lane):
    await _begun(lane)
    assert (await lane.send(OLD, "also this")).ok
    await _until_said(lane, OLD, "Seen.", ended=True)


async def _stop(homes, lane):
    await _begun(lane)
    assert (await lane.cancel(OLD)) == {"value": {"cancelled": True}}


async def _waiting(homes, lane):
    await _begun(lane)
    assert (await lane.send(OLD, "then this", queue=True)).queued
    assert (await lane.send(OLD, "go on")).ok
    await _until_said(lane, OLD, "ok: then this", ended=True)


async def _approval(homes, lane):
    await _begun(lane, "wait-approval")
    card = await _item(lane, OLD, lambda body: body["kind"] == "approval" and body["resolution"]["state"] == "pending", "the approval")
    await lane.respond_approval(OLD, card["itemId"], card["revision"], "accept")


async def _rewind(homes, lane):
    await _message(homes, lane)
    mine = [item for item in (await lane.history(OLD))["items"] if item["body"]["kind"] == "message" and item["body"]["role"] == "user"]
    await lane.rewind(OLD, mine[-1]["itemId"])
    left = [item for item in (await lane.history(OLD))["items"] if item["itemId"] == mine[-1]["itemId"]]
    assert not left


def _command(words):
    async def idle(lane):
        for _ in range(100):
            if not (await lane.history(OLD))["working"]:
                return
            await asyncio.sleep(0.1)
        raise AssertionError(words)

    async def send(homes, lane):
        await idle(lane)  # Codex lets the chat go a moment before the turn before this one has ended here
        assert (await lane.send(OLD, words)).ok
        await idle(lane)
    return send


def _set(key, value):
    async def pick(homes, lane):
        assert (await lane.set_chat_option(OLD, key, value))["ok"]
    return pick


async def _rename(homes, lane):
    assert (await Layers(homes).rename(OLD, "Another name"))["ok"]


async def _close(homes, lane):
    assert (await Layers(homes).close(OLD, stop=False))["ok"]


async def _reopen(homes, lane):
    assert (await Layers(homes).reopen(OLD))["ok"]


#: Every input: what the user does, what Codex is asked for it, and whether Codex needs the chat open for that.
INPUTS = {
    "message": (_message, ["turn/start"], True), "steer": (_steer, ["turn/start", "turn/steer"], True),
    "stop": (_stop, ["turn/start", "turn/interrupt"], True), "waiting": (_waiting, ["turn/start", "turn/steer", "turn/start"], True),
    "rewind": (_rewind, ["turn/start", "thread/revert"], True),
    "approval": (_approval, ["turn/start"], True),
    "/compact": (_command("/compact"), ["thread/compact/start"], True), "/review": (_command("/review"), ["review/start"], True),
    "/stop": (_command("/stop"), ["thread/backgroundTerminals/clean"], True),
    "/goal": (_command("/goal"), ["thread/goal/get"], True), "/goal pause": (_command("/goal pause"), ["thread/goal/set"], True),
    "/goal clear": (_command("/goal clear"), ["thread/goal/clear"], True),
    "model": (_set("model", "fake-small"), ["thread/settings/update"], True), "effort": (_set("effort", "high"), ["thread/settings/update"], True),
    "mode": (_set("mode", "plan"), ["thread/settings/update"], True), "speed": (_set("speed", "fast"), ["thread/settings/update"], True),
    "permissions": (_set("permissionMode", "workspace"), ["thread/settings/update"], True),  # last: from here on taking the chat says them again
    "rename": (_rename, ["thread/name/set"], False), "close": (_close, ["thread/archive"], False), "reopen": (_reopen, ["thread/unarchive"], False),
}


def test_the_list_has_every_input():
    """An input that asks Codex something new is added above; one that goes around ``on_thread`` isn't let through."""
    code = "\n".join(path.read_text() for path in sorted((LIBRARY_DIR / "codex").glob("*.py")))
    asked = {"through": set(re.findall(r"on_thread\([^'\"]*['\"]((?:thread|turn|review)/[\w/]+)", code)) | {"thread/unarchive"},
             "around": set(re.findall(r"rpc\.call\(\s*['\"]((?:thread|turn|review)/[\w/]+)", code))}
    assert asked["through"] - NO_INPUT == {method for _, methods, _ in INPUTS.values() for method in methods}
    assert asked["around"] | {"thread/turns/list"} == NO_INPUT | {"thread/settings/update"}, "the last only in take(), which says the permissions again"
    assert code.count("rpc.call('thread/settings/update'") == 1


@pytest.mark.parametrize("continued", [False, True], ids=["untouched", "after-a-message"])
def test_every_input_takes_the_chat_and_lets_it_go(root, continued):  # noqa: F811
    log = root / "codex-calls.jsonl"

    async def each(homes, lane):
        await _chat(homes)
        if continued:
            await _message(homes, lane)
            await _let_go(log)
        for name, (do, methods, needs_open) in INPUTS.items():
            since = len(_calls(log))
            await do(homes, lane)
            if not needs_open:
                assert [method for method, _ in _calls(log)[since:]] == methods, name
                continue
            await _until(lambda: [m for m, _ in _calls(log)[since:] if not m.startswith("thread/") or m in methods] == methods, 20, name)
            told = [method for method, _ in await _let_go(log, since)]
            held = 0
            for method in told:
                held += {"thread/resume": 1, "thread/unsubscribe": -1}.get(method, 0)
                assert held in (0, 1) and (held or method not in methods), (name, told)
            assert not held, (name, told)

    _read(root, each, FAKE_LOG=str(log))


def test_an_input_in_a_running_turn_leaves_the_chat_to_the_turn(root):  # noqa: F811
    log = root / "codex-calls.jsonl"

    async def during(homes, lane):
        await _chat(homes)
        await _message(homes, lane)
        since = len(await _let_go(log))
        await _begun(lane)
        await _set("model", "fake-small")(homes, lane)
        await _set("effort", "high")(homes, lane)
        assert (await lane.send(OLD, "also this")).ok
        await _until_said(lane, OLD, "Seen.", ended=True)
        assert [method for method, _ in await _let_go(log, since)] == [
            "thread/resume", "turn/start", "thread/settings/update", "thread/settings/update", "turn/steer", "thread/unsubscribe"]

    _read(root, during, FAKE_LOG=str(log))


def test_a_choice_stays_when_codex_has_closed_the_chat(root):  # noqa: F811
    """The next message uses all of it. Codex forgets the sandbox when it closes a chat, so Fire says the permissions again;
    of permissions the user never picked here, it says nothing."""
    log = root / "codex-calls.jsonl"

    async def pick(homes, lane):
        await _chat(homes)
        await _set("model", "fake-small")(homes, lane)
        assert not {"approvalPolicy", "sandboxPolicy"} & (await _let_go(log))[-2][1].keys(), "a model is only a model"
        await _set("effort", "high")(homes, lane)
        await _set("permissionMode", "workspace")(homes, lane)
        since = len(await _let_go(log))
        await _message(homes, lane)
        taken, allowed, turn, _ = await _let_go(log, since)
        assert (taken[0], allowed[0], turn[0]) == ("thread/resume", "thread/settings/update", "turn/start")
        assert allowed[1]["sandboxPolicy"]["type"] == "workspaceWrite" and allowed[1]["approvalPolicy"] == "on-request"
        assert (turn[1]["model"], turn[1]["effort"]) == ("fake-small", "high")

    _read(root, pick, FAKE_LOG=str(log))


def test_a_chat_busy_in_another_program_refuses_a_setting_in_the_same_words(root):  # noqa: F811
    async def busy(homes, lane):
        await _chat(homes)
        with pytest.raises(OptionRefused, match="This chat is busy in another program. Codex: .*active writer"):
            await lane.set_chat_option(OLD, "model", "fake-small")

    _read(root, busy, FAKE_CODEX_HELD=THREAD)


@pytest.fixture
def bridge(monkeypatch):
    """The bridge's own module, as it runs; other connections have files of the same names."""
    folder = LIBRARY_DIR / "codex"
    monkeypatch.syspath_prepend(str(folder))
    names = {path.stem for path in folder.glob("*.py")}
    before = {name: sys.modules.pop(name) for name in names & sys.modules.keys()}
    yield importlib.import_module("bridge")
    for name in names:
        sys.modules.pop(name, None)
    sys.modules.update(before)


def test_two_inputs_at_once_take_the_chat_once(bridge):
    """And one that is stopped while Codex still opens the chat lets it go too."""
    asked, opens = [], asyncio.Event()

    async def call(method, params, wait=0):
        if method == "config/read":
            return {}
        asked.append(method)
        if method == "thread/resume":
            await opens.wait()
        return {"thread": {"id": "t"}}

    async def run():
        app = bridge.CodexApp({})
        app.rpc = SimpleNamespace(call=call)
        app.shared, app.native, app.chats = {"t"}, {"t": "t"}, [bridge.AppChat("t", "T", Path("/tmp"))]
        both = [asyncio.create_task(app.on_thread("t", f"turn/{n}")) for n in "ab"]
        await asyncio.sleep(0.05)
        opens.set()
        await asyncio.gather(*both)
        assert asked == ["thread/resume", "turn/a", "turn/b", "thread/unsubscribe"]
        asked.clear()
        opens.clear()
        stopped = asyncio.create_task(app.on_thread("t", "turn/c"))
        await asyncio.sleep(0.05)
        stopped.cancel()
        await asyncio.gather(stopped, return_exceptions=True)
        assert asked == ["thread/resume", "thread/unsubscribe"]

    asyncio.run(run())
