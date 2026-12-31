"""A value Fire shows about a chat comes from its app, never from a default Fire filled in: the model, the effort, the
permissions or mode, and every other setting of the chat.

The apps are found by ``every_connection.py``, so a new connection is held to this without a line here: its stand-in has to
hear ``fake_apps/runs_on.py``, a change of the chat's settings made in the app itself. The chat then runs on something else
than the app's defaults, and Fire must show just that: at once in the open page, after Fire was started again, and as a chat
of the app's own, which Fire opens for the first time. A bridge does it with ``Host.settings_are`` (saint_elmo_kit/host.py).
"""
from __future__ import annotations

import asyncio
import json

import pytest

import every_connection
import real_acp_apps
from fire_engine.acp_home import READ_ONLY
from fire_engine.connections import Library
from fire_engine.homes.chat import HomesChat
from fire_engine.homes.supervisor import Homes
from test_acp_bridge import _new_chat
from test_acp_recordings import NOTES
from test_connections import _shipped, _until, _with_env, root  # noqa: F401 - root is a fixture

#: What an app doesn't say, and when. "now": of a change made in the app while the chat is open; "own": of a chat of its own.
NOT_SAID = {
    "gemini": {"now": {"model": "its ACP has a word for another mode, none for another model"},
               "again": {"model": "as above: the chat isn't opened in the app again before the next message"},
               "own": {"mode": "its record of a chat has the model alone, and opening the chat to ask would change the record"}},
}


def shown(options: dict) -> dict:
    """What the page has of a chat's settings, by the key it sets each with."""
    rows = [*([options["permission"]] if options["permission"] else []), *options["settings"]]
    rows = [row for row in rows if not row["key"].startswith("remember:")]  # what the app starts its next chat with
    return {"model": options["model"], "effort": options["effort"], **{row["key"]: row["value"] for row in rows}}


def others(options: dict) -> dict:
    """For each setting another value than the one it has, of those the app offers."""
    now, out = shown(options), {}
    models = [model["id"] for model in options["models"]]
    out["model"] = next((model for model in models if model not in (now["model"], "default", "auto")), None)
    row = next((model for model in options["models"] if model["id"] == (out["model"] or now["model"])), {})
    out["effort"] = next((effort for effort in row.get("efforts") or [] if effort not in (now["effort"], "default")), None)
    for setting in [*([options["permission"]] if options["permission"] else []), *options["settings"]]:
        out[setting["key"]] = setting["key"] in now and next((choice["value"] for choice in reversed(setting["choices"])
                                    if choice["value"] not in (setting["value"], "ask", "default")), None)
    return {key: value for key, value in out.items() if value}


def as_the_apps_own(app: str, root) -> None:  # noqa: F811
    """Fire forgets the chat, and the app's own record of it is all there is, as if it was begun in the app."""
    real_acp_apps.leave_to_the_app(root, root / "app", root / "app")
    for kept in root.glob("state/*/hosted.json"):
        kept.unlink()
    for transcript in root.glob("app/home/.claude/projects/*/*.jsonl"):  # who wrote it is in Claude Code's own lines
        transcript.write_text(transcript.read_text(encoding="utf-8").replace('"entrypoint": "sdk-py"', '"entrypoint": "cli"'), encoding="utf-8")


@pytest.mark.parametrize("app", every_connection.apps())
def test_every_app_shows_what_its_chat_runs_on(root, app, monkeypatch):  # noqa: F811
    if app == "codex":
        pytest.skip("Codex has its own bridge and its own test of this: test_codex_borrowed.py")
    monkeypatch.setenv("FIRE_ACP_TRY", "all")
    if every_connection.features(app)["messageBox"].get("notPlayed"):
        pytest.skip(f"{app} has no stand-in")
    work = root / "work"
    (work / "notes").mkdir(parents=True)
    for name in NOTES:
        (work / "notes" / name).write_text("")
    program, env = every_connection.install(app, root / "app", work)
    chosen: dict = {}
    wrong: list[str] = []

    async def session(chat, script):
        library = Library(root, shipped=_shipped(app, str(program)))
        homes = Homes(root, root / "engine-state", tick_s=0.05, library=library)
        await homes.start()
        try:
            if chat is None:
                assert library.connect(app)[0] == 200
                _with_env(root, app, **env)
            home = await _until(lambda: homes.connected(app), 60, f"{app} connected")
            if chat is None:
                chat = await _new_chat(homes, app, work)
            else:
                listed = await _until(lambda: list(home.link.sessions), 60, "the chat in the list")
                chat = chat if "ahp-session:/" + chat.partition("~")[2] in listed else f"{app}~{listed[0].removeprefix('ahp-session:/')}"
            await script(HomesChat(object(), homes), chat)
            return chat
        finally:
            await homes.close()

    async def look(chats, chat, moment):
        """What the page has of the chat now. It is told of a change: nothing here asks the app again."""
        silent = NOT_SAID.get(app, {}).get(moment, {})
        wanted = {key: value for key, value in chosen.items() if key not in silent}
        for _ in range(50):
            options = await chats.chat_options(chat)
            now = shown(options)
            if not any(len(row["efforts"]) > 1 for row in options["models"]):
                wanted.pop("effort", None)  # this model has none to choose
            if all(now.get(key) == value for key, value in wanted.items()):
                return
            await asyncio.sleep(0.1)
        wrong.extend(f"{moment}: {key} is {value}, and Fire shows {now.get(key)}" for key, value in wanted.items() if now.get(key) != value)

    async def at_rest(chats, chat):
        for _ in range(300):
            page = await chats.history(chat, 0)
            if not page["working"] and len(page["items"]) > 1:
                return
            await asyncio.sleep(0.1)
        raise AssertionError(f"{app}'s turn never ended: {json.dumps(page["items"])[-800:]}")

    async def said(chats, chat, words):
        receipt = await chats.send(chat, words)
        assert receipt.ok, receipt
        await at_rest(chats, chat)

    async def first(chats, chat):
        await said(chats, chat, "Hello")
        chosen.update(others(await chats.chat_options(chat)))
        assert chosen, f"{app} offers nothing to choose"
        model = {key: chosen.pop(key) for key in ("model",) if key in chosen}
        if chosen:
            await said(chats, chat, f"RUNS_ON {json.dumps(chosen)}")
            await look(chats, chat, "now")
        if model:
            chosen.update(model)
            await said(chats, chat, f"RUNS_ON {json.dumps(chosen)}")
            await look(chats, chat, "now")

    async def again(chats, chat):
        await look(chats, chat, "again")

    async def own(chats, chat):
        await look(chats, chat, "own")
        await at_rest(chats, chat)
        if (await chats.send(chat, "Hello")).error == READ_ONLY:
            return  # the app's own chats go on in a copy
        await at_rest(chats, chat)
        await look(chats, chat, "own")

    try:
        chat = asyncio.run(asyncio.wait_for(session(None, first), 120))
        asyncio.run(asyncio.wait_for(session(chat, again), 120))
        as_the_apps_own(app, root)
        asyncio.run(asyncio.wait_for(session(chat, own), 120))
    finally:
        real_acp_apps.close(root / "app")
    print(app, chosen)
    assert not wrong, "\n".join(wrong)
