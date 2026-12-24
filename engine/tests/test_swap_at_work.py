"""After an update: which chats keep an older release's bridge, on the shipped bridges with made-up apps.

A turn or a waiting message always does. A chat Codex's bridge knows from a file that stops halfway doesn't, so the rows an
older release showed (Codex's guardian reviews) are never drawn. ``FIRE_OLDER_CONNECTIONS`` names an older release's
``engine/connections`` to take the older bridge from; without it, it is today's, run from another folder's name."""

from __future__ import annotations

import asyncio
import contextlib
import json
import os
import time
import uuid
from pathlib import Path

import pytest

from contract_support import message
from fire_engine.connections import LIBRARY_DIR, Library
from fire_engine.homes import handoff, supervisor
from fire_engine.homes.supervisor import Homes
from test_bridge_handoff import alive, live_pid, posix
from test_codex_helper_chats import Threads, _titles
from test_connections import _program, _shipped, _until, _with_env, root  # noqa: F401 - root is a fixture

OLDER = Path(os.environ.get("FIRE_OLDER_CONNECTIONS") or LIBRARY_DIR)
LONG_AGO = "2026-01-02T10:00:00.000Z"
pytestmark = posix


def started(turn: str, text: str) -> dict:
    return {"type": "chat/turnStarted", "turnId": turn, "startedAt": LONG_AGO, "message": message(text)}


@contextlib.asynccontextmanager
async def taken_over(root, monkeypatch, home_id, fake, before, **env):  # noqa: F811
    """(the older bridge's pid, the engine after the update, every title it ever showed)"""
    folder = {"now": "/payload/old/engine"}
    monkeypatch.setattr(handoff, "release_folder", lambda library: folder["now"])
    monkeypatch.setattr(supervisor, "SWAP_QUIET_S", 0.5)
    program = _program(root, home_id, fake)
    older, newer = (Library(root, shipped=_shipped(home_id, program), library_dir=where) for where in (OLDER, LIBRARY_DIR))
    assert older.connect(home_id)[0] == 200
    _with_env(root, home_id, HOME=str(root), **env)
    first = Homes(root, root / "engine-state", tick_s=0.1, library=older)
    await first.start()
    home = await _until(lambda: first.connected(home_id), 60, "the older bridge")
    old = live_pid(root, home_id)
    await before(first, home.link.client)
    first.arm_handoff()
    await first.close()
    assert alive(old)
    await asyncio.sleep(1)
    folder["now"] = "/payload/new/engine"
    second, seen = Homes(root, root / "engine-state", tick_s=0.1, library=newer), set()
    second.tree_listeners.add(lambda *_: seen.update(_titles(second) if home_id == "codex" else ()))
    await second.start()
    try:
        yield old, second, seen
    finally:
        await second.close()


def codex_chats(root, *, guardians=0):  # noqa: F811
    """The user's chats, one of them left halfway in its file, and guardian reviews (some halfway too)."""
    threads = Threads(root)
    ids = {title: threads.begin(title) for title in ("Plan the tour", "Left halfway")}
    halfway = [ids["Left halfway"]]
    for n in range(guardians):
        ident = threads.begin(f"Guardian review {n}", at=n + 1, source={"subAgent": {"other": "guardian"}},
                              said={"source": {"subagent": {"other": "guardian"}}})
        if n % 50 == 0:
            halfway.append(ident)
    for ident in halfway:
        turn = str(uuid.uuid4())
        with open(next(row["path"] for row in threads.rows if row["id"] == ident), "a", encoding="utf-8") as file:
            for payload in ({"type": "task_started", "turn_id": turn}, {"type": "user_message", "turn_id": turn, "message": "Go on"}):
                file.write(json.dumps({"type": "event_msg", "timestamp": LONG_AGO, "payload": payload}) + "\n")
    return threads, ids, halfway


def working(homes, title):
    link = homes.connected("codex").link
    return any(s["title"] == title and supervisor.tree_state(s)[0] == "working" for s in link.sessions.values())


def test_a_codex_chat_left_halfway_never_keeps_the_older_bridge_or_its_guardian_rows(root, monkeypatch):  # noqa: F811
    threads, _ids, halfway = codex_chats(root, guardians=1000)

    async def look(homes, client):
        await _until(lambda: {"Plan the tour", "Left halfway"} <= {s["title"] for s in homes.connected("codex").link.sessions.values()},
                     30, "the older list")
        for ident in halfway:  # shown once, so the older bridge has read its file and calls it at work
            with contextlib.suppress(Exception):
                await client.subscribe("ahp-chat:/" + ident)
        await _until(lambda: working(homes, "Left halfway"), 10, "a chat at work for ever")

    async def go():
        async with taken_over(root, monkeypatch, "codex", "fake_codex.py", look, FAKE_CODEX_THREADS=str(threads.file)) as (old, second, seen):
            home = await _until(lambda: second.connected("codex"), 60, "Codex after the update")
            assert home.link.pid != old and not alive(old), "gone before the app showed as connected"
            await _until(lambda: {"Plan the tour", "Left halfway"} <= set(_titles(second)), 30, "the user's chats")
            await asyncio.sleep(1)
            seen.update(_titles(second))
            assert seen == {"Plan the tour", "Left halfway"}, "no guardian row was ever drawn"

    asyncio.run(asyncio.wait_for(go(), 180))


@pytest.mark.parametrize("what", ["a turn", "a waiting message"])
def test_what_fire_sent_in_a_codex_chat_keeps_the_older_bridge(root, monkeypatch, what):  # noqa: F811
    """In the app's own chat, with a date from long before the bridge started, beside a chat left halfway."""
    threads, ids, halfway = codex_chats(root)
    unanswered = root / "unanswered"
    unanswered.write_text("turn/start")
    chat = "ahp-chat:/" + ids["Plan the tour"]

    async def send(homes, client):
        await _until(lambda: "Left halfway" in {s["title"] for s in homes.connected("codex").link.sessions.values()}, 30, "the older list")
        await client.subscribe("ahp-chat:/" + halfway[0])
        await client.subscribe(chat)
        await client.dispatch(chat, started("me-0123456789ab", "a long question"))
        await client.wait_for(lambda c: c.states[chat].get("activeTurn"))
        if what == "a waiting message":
            await client.dispatch(chat, {"type": "chat/pendingMessageSet", "kind": "queued", "id": "m1", "message": message("and then this")})
            await client.wait_for(lambda c: c.states[chat].get("queuedMessages"))
            await client.dispatch(chat, {"type": "chat/turnCancelled", "turnId": "me-0123456789ab", "duration": 1})
            await client.wait_for(lambda c: not c.states[chat].get("activeTurn"))

    async def go():
        async with taken_over(root, monkeypatch, "codex", "fake_codex.py", send, FAKE_CODEX_THREADS=str(threads.file),
                              FAKE_CODEX_SILENT=str(unanswered)) as (old, second, _seen):
            home = await _until(lambda: second.connected("codex"), 60, "Codex after the update")
            await asyncio.sleep(2)  # four quiet times
            assert home.link.pid == old and alive(old) and second.connected("codex") is home
            state = await home.link.client.subscribe(chat)
            if what == "a turn":
                assert state["activeTurn"]["id"] == "me-0123456789ab"
            else:
                assert [m["id"] for m in state["queuedMessages"]] == ["m1"]
                await home.link.client.dispatch(chat, {"type": "chat/pendingMessageRemoved", "kind": "queued", "id": "m1"})
                await _until(lambda: live_pid(root, "codex") not in (None, old), 30, "the swap, with nothing left to do")

    asyncio.run(asyncio.wait_for(go(), 120))


def test_an_acp_turn_keeps_the_older_bridge_before_its_first_word(root, monkeypatch):  # noqa: F811
    """The list calls that chat idle until the app says something, and that can take a while."""
    chat = "ahp-chat:/new-test"

    async def send(_homes, client):
        await client.request("createSession", {"channel": "ahp-session:/new-test", "workingDirectories": [root.as_uri()]})
        await client.subscribe(chat)
        await client.dispatch(chat, started("me-0123456789ab", "take your time"))
        await client.wait_for(lambda c: c.states[chat].get("activeTurn"))

    async def go():
        async with taken_over(root, monkeypatch, "hermes", "fake_acp.py", send) as (old, second, _seen):
            home = await _until(lambda: second.connected("hermes"), 30, "the app after the update")
            assert home.link.pid == old
            client = home.link.client
            await client.subscribe(chat)
            until = time.monotonic() + 15
            while not client.states[chat].get("turns") and time.monotonic() < until and alive(old):
                await asyncio.sleep(0.1)
            [turn] = client.states[chat]["turns"]
            assert turn["state"] == "complete" and turn["responseParts"][0]["content"] == "Reply to take your time"
            await _until(lambda: live_pid(root, "hermes") not in (None, old), 30, "the swap after it")

    asyncio.run(asyncio.wait_for(go(), 90))
