"""Fire's own default model and effort per app: the store, the New chat dialog's pin, the
composer's pin, and every new chat starting on the pin through the app's own launch channel (createSession config).
The app's own settings are never written: the pin lives in Fire's state folder only."""

from __future__ import annotations

import json

from fire_engine.app_defaults import AppDefaults, scope_of
from test_layers import ALL, ORIGIN, WORKSPACE, _orca_free, fixture_door, run


def test_the_store_keeps_a_pin_per_app_and_per_profile_and_unpins(tmp_path):
    store = AppDefaults(tmp_path)
    assert store.get("claude-code") == {}, "nothing stored until the user picks: the app's own default holds"
    store.pin("claude-code", "model", "opus")
    store.pin("claude-code", "effort", "high")
    store.pin(scope_of("hermes", "group/inanna"), "model", "anthropic:claude-haiku-5-5")
    again = AppDefaults(tmp_path)  # read back from the file, as after a restart
    assert again.get("claude-code") == {"model": "opus", "effort": "high"}
    assert again.get("hermes/group/inanna") == {"model": "anthropic:claude-haiku-5-5"}
    assert again.get("hermes") == {}, "a profile's pin is that profile's alone"
    assert scope_of("cursor", "/some/folder") == "cursor", "a folder workspace is the app itself"
    again.pin("claude-code", "model", None)
    assert AppDefaults(tmp_path).get("claude-code") == {"effort": "high"}
    saved = json.loads((tmp_path / "app_defaults.json").read_text())
    assert saved["version"] == 1 and set(saved["defaults"]) == {"claude-code", "hermes/group/inanna"}


def _chat_values(homes, session_id):
    async def read():
        link = homes.homes["fx"].link
        session = "ahp-session:/" + session_id.split("~", 1)[1]
        await link.client.subscribe(session)
        chat = (link.client.states.get(session) or {}).get("defaultChat")
        await link.client.subscribe(chat)
        return ((link.client.states.get(chat) or {}).get("config") or {}).get("values") or {}
    return read()


def test_a_pinned_default_marks_the_dialog_and_every_new_chat_starts_on_it(tmp_path):
    async def scenario():
        async with fixture_door(tmp_path, capabilities=ALL + ("models",)) as (client, lane, _fixture, homes, orca):
            before = (await client.get("/api/workspaces/models", params={"worktree": WORKSPACE, "agent": "fixture"})).json()
            assert before["pinsDefault"] and before["pinned"] == {}
            assert [m["id"] for m in before["models"] if m["isDefault"]] == ["fixture-small"], "the app's own default"
            pinned = (await client.post("/api/workspaces/default", headers=ORIGIN, json={
                "worktree": WORKSPACE, "agent": "fixture", "key": "model", "value": "fixture-large"})).json()
            assert [m["id"] for m in pinned["models"] if m["isDefault"]] == ["fixture-large"]
            pinned = (await client.post("/api/workspaces/default", headers=ORIGIN, json={
                "worktree": WORKSPACE, "agent": "fixture", "key": "effort", "value": "high"})).json()
            assert pinned["pinned"] == {"model": "fixture-large", "effort": "high"}
            assert all(m["defaultEffort"] == "high" for m in pinned["models"])
            refused = await client.post("/api/workspaces/default", headers=ORIGIN, json={
                "worktree": WORKSPACE, "agent": "fixture", "key": "model", "value": "not-a-model"})
            assert refused.status_code == 503 and "not one of" in refused.json()["error"]
            # A new chat with nothing chosen (voice, the panel's +, a first-run chat) starts on the pin.
            started = (await client.post("/api/workspaces/start", headers=ORIGIN,
                                         json={"worktree": WORKSPACE, "agent": "fixture"})).json()
            assert started["ok"], started
            values = await _chat_values(homes, started["sessionId"])
            assert values.get("model") == "fixture-large" and values.get("effort") == "high"
            # A choice made in the dialog still wins over the pin.
            chosen = (await client.post("/api/workspaces/start", headers=ORIGIN, json={
                "worktree": WORKSPACE, "agent": "fixture", "model": "fixture-small", "effort": "low"})).json()
            values = await _chat_values(homes, chosen["sessionId"])
            assert values.get("model") == "fixture-small" and values.get("effort") == "low"
            # The pin is Fire's: in its own state file, nothing sent to the app beyond the new chat's config.
            assert lane.layers.defaults.get("fx") == {"model": "fixture-large", "effort": "high"}
            _orca_free(orca)

    run(scenario())


def test_the_composer_pins_the_chats_model_as_the_apps_default(tmp_path):
    async def scenario():
        async with fixture_door(tmp_path, capabilities=ALL + ("models",)) as (client, lane, _fixture, homes, orca):
            started = (await client.post("/api/workspaces/start", headers=ORIGIN, json={
                "worktree": WORKSPACE, "agent": "fixture", "model": "fixture-large"})).json()
            sid = started["sessionId"]
            options = (await client.get(f"/api/chats/{sid}/options")).json()
            assert options["pinsDefault"] and options["pinned"] == {}
            answer = (await client.post(f"/api/chats/{sid}/options", headers=ORIGIN,
                                        json={"key": "default:model", "value": "fixture-large"})).json()
            assert answer["ok"], answer
            assert answer["options"]["pinned"] == {"model": "fixture-large"}
            assert [m["id"] for m in answer["options"]["models"] if m["isDefault"]] == ["fixture-large"]
            assert answer["options"]["model"] == "fixture-large", "pinning doesn't change the chat itself"
            unpinned = (await client.post(f"/api/chats/{sid}/options", headers=ORIGIN,
                                          json={"key": "default:model", "value": ""})).json()
            assert unpinned["options"]["pinned"] == {}
            _orca_free(orca)

    run(scenario())


def test_without_the_models_layer_there_is_no_pin(tmp_path):
    async def scenario():
        async with fixture_door(tmp_path) as (client, _lane, _fixture, _homes, _orca):
            started = (await client.post("/api/workspaces/start", headers=ORIGIN,
                                         json={"worktree": WORKSPACE, "agent": "fixture"})).json()
            options = (await client.get(f"/api/chats/{started['sessionId']}/options")).json()
            assert "pinsDefault" not in options

    run(scenario())


def test_an_app_that_saves_any_model_as_its_own_default_gets_no_pin_and_none_applied(tmp_path):
    """Cursor (agents.json ``modelDefault: app``): its ACP server saves any model set on it as its own default, so Fire
    holds none for it: no pin in the dialog or the menu, a pin refused, a new chat left on the app's own default."""
    async def scenario():
        async with fixture_door(tmp_path, capabilities=ALL + ("models",)) as (client, lane, _fixture, homes, orca):
            lane.layers.defaults.pin("fx", "model", "fixture-large")  # e.g. a pin kept from before the row said so
            root = homes.homes["fx"].link.client.states["ahp-root://"]
            root["agents"][0]["_meta"] = {**(root["agents"][0].get("_meta") or {}), "saint-elmo/defaultHeldBy": "app"}
            listed = (await client.get("/api/workspaces/models", params={"worktree": WORKSPACE, "agent": "fixture"})).json()
            assert listed["pinsDefault"] is False and listed["pinned"] == {}
            assert [m["id"] for m in listed["models"] if m["isDefault"]] == ["fixture-small"], "the app's own default"
            refused = await client.post("/api/workspaces/default", headers=ORIGIN, json={
                "worktree": WORKSPACE, "agent": "fixture", "key": "model", "value": "fixture-large"})
            assert refused.status_code == 503 and "keeps its own default" in refused.json()["error"]
            started = (await client.post("/api/workspaces/start", headers=ORIGIN,
                                         json={"worktree": WORKSPACE, "agent": "fixture"})).json()
            values = await _chat_values(homes, started["sessionId"])
            assert values.get("model") != "fixture-large", "the stored pin isn't applied to an app that holds its own"
            options = (await client.get(f"/api/chats/{started['sessionId']}/options")).json()
            assert "pinsDefault" not in options
            answer = await client.post(f"/api/chats/{started['sessionId']}/options", headers=ORIGIN,
                                       json={"key": "default:model", "value": "fixture-large"})
            assert answer.status_code == 503
            _orca_free(orca)

    run(scenario())


def test_orcas_own_chats_keep_orcas_default_refused_with_its_reason_not_a_crash(tmp_path):
    """The pin is refused for Orca's own workspaces (Orca's settings hold its default): a 400 with the reason, as the
    route says, where a missing import made it a 500 (found by an agent's agents.setDefault)."""
    from fastapi.testclient import TestClient

    from conftest import THROWAWAY, FakeResources
    from fire_engine.app import create_app
    from fire_engine.chat_voices import ChatVoices
    from fire_engine.lane import ChatLane

    class _NoOrca:
        async def list_chats(self):
            return []

        async def close(self):
            return None

    guard, _app = create_app(port=8848, lane=ChatLane(_NoOrca(), allowed={THROWAWAY}), resources=FakeResources(),
                             warm=False, name="fire", chat_voices=ChatVoices(tmp_path))
    client = TestClient(guard, base_url="http://127.0.0.1:8848")
    answer = client.post("/api/workspaces/default", headers={"Origin": "http://127.0.0.1:8848"},
                         json={"worktree": "repo::/somewhere", "agent": "codex", "key": "model", "value": "m"})
    assert answer.status_code == 400 and "Orca keeps its own default model" in answer.json()["error"], answer.text
