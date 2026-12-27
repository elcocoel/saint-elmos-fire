"""The message box's control row, for every app Fire connects: what an app sends has its place in the row, and a place that
stays empty says why in the app's features.json.

The row is ``message_box_row.json``; the apps are found by ``every_connection.py``, so a new connection is checked without a
line here. This half plays each app's recording (or fake) through Fire's own bridge and engine, and reads what the page is
given at each moment. What the page draws with it (the order, the equal spaces, name and effort as one piece, every step of
the ladder) needs a browser: apps/fire/tests/e2e/test_message_box_row.py.
"""
from __future__ import annotations

import asyncio
import json

import pytest

import every_connection
import real_acp_apps
from every_connection import ROW
from fire_engine.connections import Library
from fire_engine.homes.chat import ASKING_KEYS, HomesChat
from fire_engine.homes.supervisor import Homes
from test_acp_bridge import _new_chat
from test_acp_recordings import NOTES
from test_agent_cards import _item, _said
from test_connections import _shipped, _until, _with_env, root  # noqa: F401 - root is a fixture


def filled(options: dict) -> dict[str, bool]:
    return {place: bool(options.get(rule["option"])) for place, rule in ROW["places"].items()}


def lost(state: dict, options: dict) -> list[str]:
    """What the app sent and the page isn't given in its place."""
    sent = ((state.get("config") or {}).get("schema") or {}).get("properties") or {}
    control = options["permission"] or {}
    given = {"model", "effort", control.get("key"), *(row["key"] for row in options["settings"])}
    out = [f"the app sent {key}, and the page isn't given it" for key in sent if key not in given]
    if (asks := [key for key in ASKING_KEYS if key in sent]) and not control:
        out.append(f"the app sent {asks[0]}, and it isn't in the permission control")
    turns = [*(state.get("turns") or []), *([state["activeTurn"]] if state.get("activeTurn") else [])]
    if any(((turn.get("usage") or {}).get("_meta") or {}).get("contextWindow") for turn in turns) and not options["context"]:
        out.append("the app said how full its context is, and there is no ring")
    return out


@pytest.mark.parametrize("played", every_connection.programs())
def test_every_app_fills_its_row_or_says_why_not(root, played, monkeypatch):  # noqa: F811
    app = every_connection.home_of(played)
    monkeypatch.setenv("FIRE_ACP_TRY", "all")
    if not_played := every_connection.features(played)["messageBox"].get("notPlayed"):
        with pytest.raises(LookupError):  # with a stand-in, the reason goes and the row is checked
            every_connection.install(played, root / "app", root)
        pytest.skip(f"{app}: {not_played}")
    work = root / "work"
    (work / "notes").mkdir(parents=True)
    for name in NOTES:
        (work / "notes" / name).write_text("")
    program, env = every_connection.install(played, root / "app", work)
    found, seen = [], {}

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
                listed = await _until(lambda: list(home.link.sessions), 60, "the old chat in the app's own list")
                chat = chat if "ahp-session:/" + chat.partition("~")[2] in listed else f"{app}~{listed[0].removeprefix('ahp-session:/')}"
            chats = HomesChat(object(), homes)

            async def look(moment):
                async def settled():
                    _, state = await chats._chat_state(home, "ahp-session:/" + chat.partition("~")[2])
                    options = await chats.chat_options(chat)
                    return options, [*every_connection.wrong(played, moment, filled(options)), *(f"{app}, {moment}: {what}" for what in lost(state, options))]
                for _ in range(30):  # an app may say it a moment later
                    options, bad = await settled()
                    if not bad:
                        break
                    await asyncio.sleep(0.1)
                seen[moment] = {place: options.get(rule["option"]) and True for place, rule in ROW["places"].items()}
                found.extend(bad)

            await script(chats, chat, look)
            return chat
        finally:
            await homes.close()

    async def ended(chats, chat):
        for _ in range(300):
            page = await chats.history(chat, 0)
            waiting = next((i for i in page["items"] if i["body"]["kind"] == "approval" and i["itemId"] in page["actionablePromptIds"]), None)
            if waiting is not None:
                once = next(o["id"] for o in waiting["body"]["options"] if o["kind"] == "approve" and "always" not in o["id"])
                await chats.respond_approval(chat, waiting["itemId"], waiting["revision"], once)
            elif not page["working"] and len(page["items"]) > 1:
                return
            await asyncio.sleep(0.1)
        raise AssertionError(f"{app}'s turn never ended: {json.dumps(page['items'])[-800:]}")

    async def first(chats, chat, look):
        await look("new")
        assert (await chats.send(chat, "WAVE2_A_COMMAND_OUTPUT")).ok
        await ended(chats, chat)
        await look("after")
        assert (await chats.send(chat, "Count from one to thirty")).ok
        await _item(chats, chat, _said("One, two"), "the second turn's words")
        assert (await chats.history(chat, 0))["working"]
        await look("during")
        await chats.cancel(chat)

    async def again(chats, chat, look):
        for _ in range(100):
            if (await chats.history(chat, 0))["items"]:
                break
            await asyncio.sleep(0.1)
        await look("old")

    try:
        chat = asyncio.run(asyncio.wait_for(session(None, first), 120))
        real_acp_apps.leave_to_the_app(root, root / "app", root / "app")
        asyncio.run(asyncio.wait_for(session(chat, again), 120))
    finally:
        real_acp_apps.close(root / "app")
    assert set(seen) == set(ROW["moments"])
    print(json.dumps(seen, indent=1))
    assert found == []
