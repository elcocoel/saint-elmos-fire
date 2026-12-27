"""Shared code asks an app what it can do and names none: ``offers`` in its catalogue (world/homes/<app>.json), read by
fire_engine/app_catalogue.py. Who may start a chat is the user's safety, so it is written out here, app by app."""

from __future__ import annotations

import json

import pytest
from fastapi.testclient import TestClient
from jsonschema import Draft202012Validator

from conftest import THROWAWAY, FakeResources
from fire_engine import app_catalogue, world_home, world_routes
from fire_engine.app import create_app
from fire_engine.app_catalogue import APPS, CATALOGS, says
from fire_engine.chat_voices import ChatVoices
from fire_engine.lane import ChatLane

BASE = "http://127.0.0.1:8848"
SCHEMA = json.loads((CATALOGS.parent / "schema/app-offers.schema.json").read_text(encoding="utf-8"))
START = next(entry for entry in json.loads((world_routes.FAMILIES / "chats.json").read_text(encoding="utf-8"))["commands"]
             if entry["name"] == "chats.start")

#: An app -> whether its name alone makes a start its own. The other names go to Orca, which has its own agents by them.
BY_NAME = {"claude-code": False, "codex": False, "copilot": True, "cursor": False, "gemini": True, "goose": False, "hermes": True, "nod": False,
           "opencode": True, "pi": True}


def _offers() -> dict[str, dict]:
    found = {path.stem: json.loads(path.read_text(encoding="utf-8")) for path in CATALOGS.glob("*.json")}
    return {app: data.get("offers") for app, data in found.items() if "families" in data}


def test_every_app_says_what_it_offers_in_the_words_the_schema_has():
    offers = _offers()
    assert set(offers) == set(BY_NAME) == set(APPS)
    check = Draft202012Validator(SCHEMA)
    wrong = {app: [error.message for error in check.iter_errors(said)] for app, said in offers.items()}
    assert {app: errors for app, errors in wrong.items() if errors} == {}
    known = {choice["const"] for choice in SCHEMA["properties"]["traits"]["items"]["oneOf"]}
    assert known == {trait for said in offers.values() for trait in said.get("traits", [])}, "a trait no app has is dead"


def test_a_start_by_name_is_the_apps_own_for_the_same_apps_as_ever():
    assert {app: said["startedByName"] for app, said in _offers().items()} == BY_NAME
    for app, own in BY_NAME.items():
        for arguments in ({"agent": app}, {"agent": app, "worktree": "repo::/w"}):
            assert world_home.command_target(None, START, arguments, None) == (arguments, None, own), app
        # In one of the app's own folders it is always the app's.
        arguments = {"agent": app, "worktree": f"{app}~/w"}
        assert world_home.command_target(None, START, arguments, None) == (arguments, None, True), app
    for name in ("claude", "made-up", None, ["pi"]):
        assert world_home.command_target(None, START, {"agent": name}, None) == ({"agent": name}, None, False)


@pytest.fixture
def agent(tmp_path):
    class NoOrca:
        async def list_chats(self):
            return []

        async def close(self):
            return None

    guard, _app = create_app(port=8848, lane=ChatLane(NoOrca(), allowed={THROWAWAY}), resources=FakeResources(), warm=False,
                             name="fire", chat_voices=ChatVoices(tmp_path))
    client = TestClient(guard, base_url=BASE, raise_server_exceptions=False)

    def refused(**arguments) -> bool:
        """An agent's start is refused as the user's own; else it goes on to Orca, which this door hasn't got."""
        answer = client.post("/api/commands", headers={"Origin": BASE, "Authorization": "Bearer x"},
                             json={"operation": "invoke", "action": "chats.start", "arguments": arguments})
        return answer.status_code == 200 and answer.json().get("message") == world_routes.AGENT_REFUSAL

    return refused


def test_an_agent_is_refused_the_same_starts_as_ever(agent):
    assert {app: agent(agent=app, worktree="repo::/w") for app in BY_NAME} == BY_NAME
    assert all(agent(agent=app, worktree=f"{app}~/w") for app in BY_NAME)


def test_a_new_app_that_doesnt_say_is_taken_for_one_whose_starts_are_the_users(tmp_path, monkeypatch, agent):
    path = tmp_path / "mango.json"
    path.write_text(json.dumps({"home": "mango", "families": {"chats": {"entities": ["Chat"], "commands": ["chats.start"]}}}))
    monkeypatch.setitem(APPS, "mango", app_catalogue._read(path))
    assert agent(agent="mango", worktree="repo::/w")


def test_only_the_user_connects_the_app_that_says_so():
    assert [app for app in APPS if says(app, "userConnects")] == ["claude-code"]
    assert not says("made-up", "userConnects")
