"""What a chat shows, for every app Fire connects: a sent message with its files, its own title, an error as the app's one
sentence with the clock stopped, a hand-off that knows the chat is up to date, and the same messages, once, after the app's
bridge has started again.

The apps and their stand-ins are ``every_connection.py``'s, so a new connection is asked all of it without a line here. The
stand-ins play a refused turn themselves (``fake_apps/refused.py``); ``REAL_ACP_APPS`` plays the real apps.
"""
from __future__ import annotations

import asyncio
import base64
import json
import os
import signal
import struct
import sys
import zlib
from pathlib import Path

import pytest

import every_connection
import real_acp_apps
from fire_engine.connections import Library
from fire_engine.homes.supervisor import Homes
from fire_engine.lane import POLL_SLOW_S, AssistantText
from test_acp_bridge import _new_chat
from test_acp_recordings import NOTES, made_up_model
from test_app_behaviours import Play, door
from test_connections import _shipped, _until, _with_env, root  # noqa: F401 - root is a fixture

sys.path.append(str(Path(__file__).parent / "fake_apps"))
import refused  # noqa: E402

FIRST = "Look at\n  these two files"


def picture() -> bytes:
    """A one-pixel PNG."""
    part = lambda kind, data: struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))  # noqa: E731
    return (b"\x89PNG\r\n\x1a\n" + part(b"IHDR", struct.pack(">IIBBBBB", 1, 1, 8, 2, 0, 0, 0))
            + part(b"IDAT", zlib.compress(b"\0\xe0\x5f\x1f")) + part(b"IEND", b""))


async def attach(play: Play, name: str, data: bytes) -> dict | None:
    """The file in the app's own store, as the page puts it there; None for an app that takes none."""
    started = await play.post("attachments/start", name=name, byteLength=len(data))
    if started.status_code != 200:
        return None
    upload = started.json()["uploadId"]
    await play.post("attachments/append", uploadId=upload, offset=0, contentBase64=base64.b64encode(data).decode())
    return {"path": (await play.post("attachments/commit", uploadId=upload)).json()["path"], "name": name}


async def page(play: Play) -> dict:
    return await play.lane._chat.history(play.chat, 0)


async def said(play: Play, words: str, files: list | None = None) -> list[dict]:
    """The chat's items once this message's turn has ended."""
    before = {item["itemId"] for item in (await page(play))["items"]}
    receipt = await play.lane._chat.send(play.chat, words, attachments=files)
    assert receipt.ok, receipt.error
    for _ in range(200):
        now = await page(play)
        if not now["working"] and any(i["body"]["kind"] == "turn" and i["itemId"] not in before for i in now["items"]):
            return now["items"]
        await asyncio.sleep(0.05)
    raise AssertionError(f"{play.app}'s turn never ended: {now['items'][-3:]}")


def told(items: list[dict]) -> list[tuple]:
    """What the user sees of the chat, without the ids: each message with its files, each error, and how each turn ended."""
    out = []
    for item in items:
        body = item["body"]
        if body["kind"] == "turn":
            out.append(("turn", body["state"]))
        elif body["kind"] == "message" and body["role"] in ("user", "assistant"):
            out.append((body["role"], *((b["type"], (b.get("text") or b.get("name") or b.get("alt")).strip()) for b in body["blocks"])))
        elif body.get("tone") == "error":
            out.append(("error", body["text"]))
    return out


def aloud(voice: asyncio.Queue) -> list[str]:
    """What the lane gave the voice to read since the last look."""
    out = []
    while not voice.empty():
        if isinstance(event := voice.get_nowait(), AssistantText):
            out.append(event.delta)
    return out


def row(play: Play) -> dict:
    return next(c for p in play.homes.tree(play.app)["projects"] for w in p["workspaces"] for c in w["chats"] if c["sessionId"] == play.chat)


def title(play: Play) -> str:
    return row(play)["title"]


async def look(play: Play, homes_folder: Path) -> None:
    app, features = play.app, every_connection.features(play.app)
    yes = {name for part in ("capabilities", "behaviours") for name, answer in features[part].items() if answer[0] == "yes"}
    untitled = title(play)

    # a sent message keeps its picture and its file, and each can be opened
    files = [await attach(play, "harbour.png", picture()), await attach(play, "notes.md", b"# Notes\n")]
    items = await said(play, FIRST, [f for f in files if f] or None)
    mine = next(i["body"] for i in items if i["body"].get("role") == "user")
    assert mine["blocks"][0]["text"] == FIRST
    if "attachments" in yes or files[0]:
        assert [(b["type"], b.get("alt") or b.get("name")) for b in mine["blocks"][1:]] == [("image-ref", "harbour.png"), ("file-ref", "notes.md")]
        assert (await play.get("image", path=mine["blocks"][1]["path"])).content[:4] == b"\x89PNG"

    # the chat is called what it is about: its first message, or the app's own name for it
    await _until(lambda: title(play) != untitled, 10, f"{app}'s chat gets a title of its own (it is {untitled!r})")
    assert title(play) and "\n" not in title(play)

    # a refused turn ends, and says why in one line: the app's own sentence, with no code around it
    items = await said(play, refused.ASKED)
    turn = [i["body"] for i in items if i["body"]["kind"] == "turn"][-1]
    assert (turn["state"], turn["outcome"]) == ("failed", "failure") and turn["completedAt"] >= turn["startedAt"], turn
    assert [i["body"]["text"] for i in items if i["body"].get("tone") == "error"] == [refused.SAYS]
    lines = [i["body"].get("shown", "".join(b.get("text", "") for b in i["body"]["blocks"])) for i in items if i["body"].get("role") == "assistant"]
    assert not any("credit balance" in line for line in lines), f"the error is not said a second time as the reply: {lines}"

    # and the list marks it, by Orca's own words for a chat that failed (orca-tree.ts, rowState)
    await _until(lambda: (row(play)["state"], row(play)["outcome"]) == ("done", "failure"), 10, f"{app}'s row says it failed: {row(play)}")

    # a hand-off knows the chat it is given is up to date
    if "handoff" in yes:
        context = await play.lane.layers.handoff_context(play.chat)
        assert context["status"] == "current" and context["agents"] and refused.ASKED in context["capturedText"], context

    # the app's bridge starts again: the same messages, once, no finished turn cut off, and nothing new to read aloud
    await said(play, "Good morning")
    await play.lane.select(play.chat)
    before, voice = told((await page(play))["items"]), play.lane.subscribe()
    old = play.homes.connected(app).link
    os.kill(json.loads((homes_folder / f"{app}.live.json").read_text())["pid"], signal.SIGKILL)
    await _until(lambda: (new := play.homes.connected(app)) is not None and new.link is not old, 30, f"{app} connected again")
    for _ in range(100):
        after = told((await page(play))["items"])
        if after == before:
            break
        await asyncio.sleep(0.1)
    assert after == before
    await asyncio.sleep(POLL_SLOW_S + 0.2)
    assert aloud(voice) == [], "nothing the user has heard is read aloud again"
    items = await said(play, "Good evening")
    assert told(items)[:len(before)] == before, "and after the next message"


@pytest.mark.parametrize("app", every_connection.apps())
def test_a_chat_shows_what_was_said(root, app, monkeypatch):  # noqa: F811
    monkeypatch.setenv("FIRE_ACP_TRY", "all")
    if not_played := every_connection.features(app)["messageBox"].get("notPlayed"):
        pytest.skip(f"{app}: {not_played}")
    work = root / "work"
    (work / "notes").mkdir(parents=True)
    for name in NOTES:
        (work / "notes" / name).write_text("")

    async def scenario(program, env):
        library = Library(root, shipped=_shipped(app, str(program)))
        homes = Homes(root, root / "engine-state", tick_s=0.05, library=library)
        await homes.start()
        try:
            assert library.connect(app)[0] == 200
            _with_env(root, app, **env)
            await _until(lambda: homes.connected(app), 60, f"{app} connected")
            async with door(homes) as (client, lane):
                await look(Play(app, client, lane, homes, await _new_chat(homes, app, work), work), root / "homes")
        finally:
            await homes.close()

    try:
        with made_up_model(work, root / "model.jsonl") as model:
            asyncio.run(asyncio.wait_for(scenario(*every_connection.install(app, root / "app", work, model)), 120))
    finally:
        real_acp_apps.close(root / "app")
