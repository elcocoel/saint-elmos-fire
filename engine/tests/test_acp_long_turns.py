"""How long a turn may take in an app on the shared ACP bridge: as long as it takes. It waits for the user without a limit,
and for the app for as long as the app is there; one that ended, or stands still, is said. The bridge runs in this process,
so the test sets the pace (acp_client's QUIET_S, THERE_S, LAST_WORDS_S, STOP_S); a scripted app plays each case."""
from __future__ import annotations

import asyncio
import json
import os
import time

import pytest

from fire_engine import acp_client, acp_home
from saint_elmo_kit.host import Conn
from test_acp_bridge import END, FORM, words
from test_connections import _program, _until, root  # noqa: F401 - root is a fixture

CHOICES = [{"optionId": "yes", "name": "Allow", "kind": "allow_once"}, {"optionId": "no", "name": "Reject", "kind": "reject_once"}]
MAY_I = {"ask": "session/request_permission", "params": {
    "sessionId": "{session}", "toolCall": {"toolCallId": "t1", "title": "rm notes.txt"}, "options": CHOICES}}
LISTS = {"loadSession": True, "sessionCapabilities": {"list": {}}}


@pytest.fixture(autouse=True)
def _pace(monkeypatch):
    for name, seconds in {"QUIET_S": 0.5, "THERE_S": 1.0, "LAST_WORDS_S": 0.5, "STOP_S": 1.0}.items():
        monkeypatch.setattr(acp_client, name, seconds)


def _turns(root, monkeypatch, prompts, play, agent="goose", capabilities=LISTS):  # noqa: F811
    """Play ``prompts`` in an app of ``agent``'s; ``play(say, chat, home)``. What Fire sent the app, by method."""
    from fire_engine import acp_agents

    script, log = root / "script.json", root / "heard.jsonl"
    script.write_text(json.dumps({"initialize": {"protocolVersion": 1, "agentCapabilities": capabilities}, "list": {"sessions": []},
                                  "launch": acp_agents.launch_args(agent), "prompts": prompts}))
    monkeypatch.setenv("HOME", str(root))
    monkeypatch.setenv("RECORDED_ACP", str(script))
    monkeypatch.setenv("RECORDED_ACP_LOG", str(log))
    program = _program(root, agent, "recorded_acp.py")

    async def run():
        client = acp_client.AcpClient()
        try:
            await client.start(program, dict(os.environ), agent=agent)
            host = acp_home.AcpHost(token="t", server_info={}, profile={})
            home = acp_home.AcpHome(host, client, agent, root / "sessions.json")
            await home.create_session(None, {"channel": "ahp-session:/one", "workingDirectories": [root.as_uri()]})
            chat = home.chats["ahp-chat:/one"]

            async def say(kind, **action):
                await home.dispatch(Conn(None), chat.channel, {"type": f"chat/{kind}", **action}, 1)

            await play(say, chat, home)
        finally:
            if client.process.returncode is None:
                client.process.kill()  # one that stands still doesn't hear a polite end
            await client.close()
            client.process._transport.close()  # what a program the app started still holds open

    asyncio.run(asyncio.wait_for(run(), 40))
    return [message.get("method") for message in map(json.loads, log.read_text().splitlines())]


async def _begin(say, word, turn="t"):
    await say("turnStarted", turnId=turn, startedAt=acp_home.now(), message={"text": word})


async def _ended(home, chat, turns=1, within=15):
    """How the last turn ended: its state, and its last words."""
    def last():
        kept = home.host.states[chat.channel]["turns"]
        return kept[-1] if len(kept) >= turns and chat.task is None else None
    turn = await _until(last, within, "the turn's end")
    part = turn["responseParts"][-1] if turn["responseParts"] else {}
    return turn["state"], (part.get("error") or {}).get("message") or part.get("content")


# ── no limit ──────────────────────────────────────────────────────────────────────────────────────────────────


@pytest.mark.parametrize("asked", ["permission", "question"])
def test_a_request_waits_for_the_user_however_long(root, monkeypatch, asked):  # noqa: F811
    """The user comes back after a long time: the request still stands, and the turn goes on with their answer."""
    ask = MAY_I if asked == "permission" else {"ask": "elicitation/create", "params": FORM}

    async def play(say, chat, home):
        await _begin(say, "ASK")
        waits = await _until(lambda: chat.permissions or chat.questions, 5, "the request")
        await asyncio.sleep(2)
        assert waits and chat.task is not None, await _ended(home, chat)
        if asked == "permission":
            await say("toolCallConfirmed", turnId="t", toolCallId="t1", approved=True, selectedOptionId="yes")
        else:
            await say("inputCompleted", requestId=next(iter(chat.questions)), response="decline")
        assert await _ended(home, chat) == ("complete", "Went on.")

    # an app that reads nothing while it waits for the user is not asked whether it is there
    methods = _turns(root, monkeypatch, {"ASK": [ask, words("Went on."), END]}, play)
    assert "session/list" not in methods


@pytest.mark.parametrize("agent", ["goose", "copilot", "cursor"])
@pytest.mark.parametrize("silent", [False, True], ids=["it writes", "it says nothing"])
def test_long_work_goes_on(root, monkeypatch, agent, silent):  # noqa: F811
    work = [{"pause": 2}] if silent else [step for n in range(20) for step in (words(f"{n} "), {"pause": 0.1})]

    async def play(say, chat, home):
        await _begin(say, "WORK")
        assert await _ended(home, chat) == ("complete", "Done." if silent else "".join(f"{n} " for n in range(20)) + "Done.")

    methods = _turns(root, monkeypatch, {"WORK": [*work, words("Done."), END]}, play, agent)
    assert ("session/list" in methods) == silent, "one that says nothing is asked something that changes nothing"


def test_long_silent_work_goes_on_in_an_app_that_has_nothing_to_be_asked(root, monkeypatch):  # noqa: F811
    async def play(say, chat, home):
        await _begin(say, "WORK")
        assert await _ended(home, chat) == ("complete", "Done.")

    assert "session/list" not in _turns(root, monkeypatch, {"WORK": [{"pause": 2}, words("Done."), END]}, play, "gemini", {"loadSession": True})


# ── and still an end ──────────────────────────────────────────────────────────────────────────────────────────


def test_an_app_that_stands_still_is_said(root, monkeypatch):  # noqa: F811
    async def play(say, chat, home):
        await _begin(say, "STILL")
        began = time.monotonic()
        assert await _ended(home, chat) == ("error", "Goose stopped answering.")
        assert time.monotonic() - began < 5

    _turns(root, monkeypatch, {"STILL": [words("Working."), {"hang": 30}, END]}, play)


@pytest.mark.parametrize("leaves", [0, 30], ids=["whole", "a program it started runs on"])
def test_an_app_that_ended_is_said(root, monkeypatch, leaves):  # noqa: F811
    """What an app started (a server, a build) can keep its output open: the app's own end counts."""
    async def play(say, chat, home):
        await _begin(say, "END")
        assert await _ended(home, chat, within=8) == ("error", "Goose stopped before it finished this turn.")
        await asyncio.wait_for(asyncio.wait({home.primary.client.reader}), 5)  # so the bridge starts it again

    _turns(root, monkeypatch, {"END": [words("Working."), {"exit": 3, "leaves": leaves}]}, play)


def test_a_stop_ends_the_turn_of_an_app_that_does_not_hear_it(root, monkeypatch):  # noqa: F811
    """As in Claude Code's chats: a while after the stop, the chat goes on without the app's word."""
    monkeypatch.setattr(acp_client, "QUIET_S", 60)

    async def play(say, chat, home):
        await _begin(say, "STILL")
        await _until(lambda: (home.host.states[chat.channel].get("activeTurn") or {}).get("responseParts"), 5, "its first words")
        await say("turnCancelled", turnId="t")
        await _until(lambda: chat.task is None, 6, "the chat free again")
        assert home.host.states[chat.channel]["turns"][-1]["state"] == "cancelled"

    _turns(root, monkeypatch, {"STILL": [words("Working."), {"hang": 30}, END]}, play)
