"""Codex in the chat panel, as every app is: the projects Codex keeps, also one without a chat, and the chats with the words
the user filters by, also where only a message has them."""

from __future__ import annotations

import asyncio

from fire_engine.homes.chat import page_of
from fire_engine.homes.layers import Layers
from test_codex_reasoning import OLD, _read
from test_connections import _new_chat, _until, root  # noqa: F401


def _projects(homes):
    return {p["name"]: [(w["id"], w.get("keep"), len(w["chats"])) for w in p["workspaces"]] for p in homes.tree("codex")["projects"]}


def test_a_project_without_a_chat_is_in_the_panel_as_soon_as_codex_has_it(root):  # noqa: F811
    folder, used = root.resolve() / "lantern", root.resolve() / "used"
    folder.mkdir()
    used.mkdir()

    async def add(homes, _lane):
        chat = await _new_chat(homes, "codex", used)
        assert "lantern" not in _projects(homes)
        told = []
        homes.tree_listeners.add(lambda *change: told.append(change))
        for path in (folder, used):
            await homes.connected("codex").link.client.request(
                "x-saint-elmo/codexProjects", {"channel": "ahp-root://", "operation": "add", "arguments": {"folder": str(path)}})
        await _until(lambda: _projects(homes).get("lantern"), 5, "the new project")
        assert told, "and the page is told"
        assert _projects(homes)["lantern"] == [(f"codex~{folder}", True, 0)], "a new chat starts in its folder"
        await _until(lambda: _projects(homes).get("used") == [(f"codex~{used}", True, 1)], 5, "the chat that was there is in it")
        assert chat in [c["sessionId"] for p in homes.tree("codex")["projects"] for w in p["workspaces"] for c in w["chats"]]
        assert [p["name"] for p in homes.tree("codex")["projects"]].count("used") == 1

    _read(root, add)


def test_the_filter_finds_a_chat_by_what_was_said_in_it(root):  # noqa: F811
    async def look(homes, _lane):
        layers = Layers(homes)
        await _until(lambda: "ahp-session:/thread-from-the-app" in homes.connected("codex").link.sessions, 10, "the app's chat")
        assert (await layers.look_further("codex", "witness"))["found"] == [OLD]
        assert (await layers.look_further("codex", "ChatGPT"))["found"] == [OLD], "by its name, as before"
        assert (await layers.look_further("codex", "nowhere"))["found"] == []
        assert "found" not in await layers.look_further("codex")

    _read(root, look)


def test_a_chat_begun_in_fire_takes_its_first_message_as_its_title(root):  # noqa: F811
    async def say(homes, lane):
        title = lambda: next(c["title"] for p in homes.tree("codex")["projects"] for w in p["workspaces"]  # noqa: E731
                             for c in w["chats"] if c["sessionId"] == chat)
        chat = await _new_chat(homes, "codex", root)
        assert title() == "New chat"
        assert (await lane.send(chat, "Tidy the\n  notes")).ok
        await _until(lambda: title() == "Tidy the notes", 5, "the chat's own title")
        await _until(lambda: not (homes.connected("codex").link.client.states.get(f"ahp-chat:/{chat.split('~', 1)[1]}") or {}).get("activeTurn"),
                     10, "the turn's end")
        assert (await lane.send(chat, "And the harbor")).ok
        await asyncio.sleep(0.5)
        assert title() == "Tidy the notes", "a later message doesn't name it again"

    _read(root, say)


def test_a_turn_that_ended_in_an_error_has_ended():
    """The words the page's clock knows for it (Orca's own): any other one runs on."""
    turn = {"id": "t", "startedAt": "2026-01-01T00:00:00Z", "duration": 3000, "message": {"text": "hi"}, "responseParts": []}
    for ended in ("error", None):
        body = page_of({"turns": [{**turn, "state": ended}]})["latestTurn"]["turn"]
        assert (body["state"], body["outcome"]) == ("failed", "failure")
        assert body["completedAt"] - body["startedAt"] == 3000
