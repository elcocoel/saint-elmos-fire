"""The list of every app Fire connects has the user's chats, and none of the helpers an app starts for itself: Orca's rule
(``saint_elmo_kit/helper_chats.py``), checked for every connection, found by ``every_connection.py``. A new app fails here until its
``features.json`` says in ``helperChats`` how the app marks its helpers, or why none can come into the list, or that Orca has no
rule for it; and it fails when it says so and a helper is in the list all the same.
"""
from __future__ import annotations

import asyncio

import pytest

import every_connection
from fire_engine.connections import Library
from fire_engine.homes.layers import Layers
from fire_engine.homes.supervisor import Homes
from saint_elmo_kit import helper_chats
from test_acp_bridge import _new_chat
from test_any_number_of_chats import FILES, many_chats
from test_connections import _shipped, _until, _with_env, root  # noqa: F401 - root is a fixture

#: More than one page, and more than the panel shows.
AHEAD, ALL = 1000, 1300


def declared(app: str) -> dict:
    return helper_chats.declared(every_connection.folder(app) / "features.json", app)


def wrong(said: dict) -> str | None:
    """What is wrong with a ``helperChats``, or None."""
    given = [name for name in helper_chats.ANSWERS if said.get(name)]
    if len(given) != 1:
        return f"helperChats says one of {', '.join(helper_chats.ANSWERS)}: it says {given or 'nothing'}"
    if given == ["helper"] and not all(words and all(isinstance(word, str) for word in words) for words in said["helper"].values()):
        return "helper: a field, and the words in it that mark a helper"
    return None if said.get("orca") else "orca: the file in Orca this comes from"


@pytest.mark.parametrize("app", every_connection.apps())
def test_every_app_says_which_of_its_chats_are_helpers(app):
    assert (why := wrong(declared(app))) is None, f"{app}: {why}"


def test_an_app_that_says_nothing_fails():
    assert wrong({}) and wrong({"never": "a", "noRule": "b", "orca": "c"}) and wrong({"helper": {"kind": []}, "orca": "c"})


def _rows(homes: Homes, app: str, part: str = "projects") -> list[str]:
    return [c["title"] for p in (homes.tree(app) or {}).get(part, []) for w in p["workspaces"] for c in w["chats"]]


def _numbers(titles: list[str]) -> list[int]:
    return [int(title[7:16]) for title in titles if title.startswith("Oldchat")]


async def _play(root, app: str, monkeypatch) -> None:  # noqa: F811
    home, work, starts = root / "app", root / "work", root / "chats-start"
    work.mkdir()
    program, env = every_connection.install(app, home, work)
    made_up = {"FIRE_MANY_CHATS": str(ALL), "FIRE_HELPER_CHATS": str(AHEAD), "FIRE_CHATS_START": str(starts)}
    for name, value in made_up.items():
        monkeypatch.setenv(name, value)
    if app in FILES:
        FILES[app](home, work, range(ALL))
    else:
        env = {**env, **made_up}
    library = Library(root, shipped=_shipped(app, str(program)))
    assert library.connect(app)[0] == 200
    _with_env(root, app, **env)
    homes, seen = Homes(root, root / "engine-state", tick_s=0.05, library=library), set()
    homes.tree_listeners.add(lambda *_: seen.update(_rows(homes, app)))
    await homes.start()
    try:
        await _until(lambda: homes.connected(app), 30, f"{app} connected")
        await _new_chat(homes, app, work)  # waits for no list
        first = await _until(lambda: _numbers(_rows(homes, app)), 30, "the first of the user's chats, past the helpers")
        assert first[0] == AHEAD + 1, "the newest of the user's chats is first"
        layers = Layers(homes)
        await layers.look_further(app)
        await layers.look_further(app)
        await _until(lambda: ALL - 1 in _numbers(_rows(homes, app)), 30, "the oldest one, further down")
        await layers.look_further(app, many_chats.title(5)[:16])
        await layers.look_further(app, many_chats.title(AHEAD + 5)[:16])
        starts.touch()
        if app in FILES:
            await asyncio.to_thread(FILES[app], home, work, many_chats.started())
        await _until(lambda: many_chats.STARTED in _numbers(_rows(homes, app)), 30, "a chat of the user that starts")
        await asyncio.sleep(1)
        seen.update(_rows(homes, app))
        runs = () if declared(app).get("runs") else helper_chats.OPENINGS  # it says why Orca's own runs can't be told there
        helpers = [title for title in seen if title.startswith(runs) or any(map(many_chats.helper, _numbers([title])))]
        assert not helpers, f"{app} has helpers in its list: {helpers[:3]}"
        assert set(_numbers(_rows(homes, app))) == {*range(AHEAD + 1, ALL), many_chats.STARTED}, "and every chat of the user"
        if run := next((path for path in home.rglob("*.jsonl") if helper_chats.OPENINGS[0] in path.read_text(encoding="utf-8")), None):
            [*_, words] = run.read_text(encoding="utf-8").splitlines()
            with open(run, "a", encoding="utf-8") as file:
                file.write(words.replace(f'"u{AHEAD}"', '"more"') + "\n")
            await _until(lambda: any(title.startswith(helper_chats.OPENINGS) for title in _rows(homes, app)), 30, "a run somebody went on with")
    finally:
        await homes.close()


#: Every app that has helpers of its own: its stand-in, or ``FILES``, keeps them as the app does. Orca has no rule for the rest.
PLAYED = [app for app in every_connection.apps() if not declared(app).get("noRule") and app != "nod"]  # Nod has no list


@pytest.mark.parametrize("app", PLAYED)
def test_no_helper_is_ever_in_the_list(root, app, monkeypatch):  # noqa: F811
    monkeypatch.setenv("FIRE_ACP_TRY", "all")
    asyncio.run(asyncio.wait_for(_play(root, app, monkeypatch), 120))
