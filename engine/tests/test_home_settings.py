"""A chat's own settings, for another app's chats (the new connections' chats came without the permission
chip; Orca's show "Ask for approval"). The options route reads the chat's config as its app declares it (AHP
ChatState.config: each setting's enum, its labels, chatMutable) and answers the chip (``permission``), the effort rows
and every other setting the app reports (``settings``); a pick goes back to the app as ``chat/configChanged``, and the
app's answer is what counts: its refusal comes back in its own words. The home is the contract's fixture home over a
real AHP wire (test_layers)."""

from __future__ import annotations

from saint_elmo_kit import fixture_home
from test_layers import HISTORY, ORIGIN, _read_only, _until, fixture_door, run

CHAT = "ahp-chat:/fixture-history"
MODE = {"type": "string", "title": "Mode", "enum": ["default", "plan"], "enumLabels": ["Default", "Plan"],
        "chatMutable": True, "default": "default"}


def _values(fixture) -> dict:
    return fixture.state(fixture.chats[CHAT])["config"]["values"]


def test_the_permission_chip_and_the_effort_row_come_from_the_chats_own_settings(tmp_path):
    async def scenario():
        async with fixture_door(tmp_path) as (client, _lane, fixture, _homes, _orca):
            options = (await client.get(f"/api/chats/{HISTORY}/options")).json()
            assert options["permission"] == {
                "key": "permissions", "title": "Permissions", "value": _values(fixture)["permissions"], "editable": True,
                "choices": [{"value": "ask", "label": "Ask"}, {"value": "auto", "label": "Auto"}]}, "the app's own words"
            model = next(m for m in options["models"] if m["id"] == options["model"])
            assert model["effortOptions"] == [{"value": "low", "label": "low"}, {"value": "high", "label": "high"}]
            assert model["efforts"] == ["low", "high"]
            assert options["settings"] == [], "nothing else declared"

            answer = (await client.post(f"/api/chats/{HISTORY}/options", headers=ORIGIN,
                                        json={"key": "permissionMode", "value": "auto"})).json()
            assert answer["ok"], answer
            assert answer["options"]["permission"]["value"] == "auto", "read back after the app took it"
            assert _values(fixture)["permissions"] == "auto", "written through the app"

    run(scenario())


def test_any_other_setting_its_app_reports_is_drawn_and_written_back(tmp_path, monkeypatch):
    monkeypatch.setitem(fixture_home.CONFIG_SCHEMA["properties"], "mode", MODE)

    async def scenario():
        async with fixture_door(tmp_path) as (client, _lane, fixture, _homes, _orca):
            options = (await client.get(f"/api/chats/{HISTORY}/options")).json()
            (mode,) = options["settings"]
            assert {k: mode[k] for k in ("key", "title", "editable", "choices")} == {
                "key": "mode", "title": "Mode", "editable": True,
                "choices": [{"value": "default", "label": "Default"}, {"value": "plan", "label": "Plan"}]}
            answer = (await client.post(f"/api/chats/{HISTORY}/options", headers=ORIGIN,
                                        json={"key": "mode", "value": "plan"})).json()
            assert answer["ok"] and answer["options"]["settings"][0]["value"] == "plan"
            assert _values(fixture)["mode"] == "plan"

    run(scenario())


def test_the_apps_no_comes_back_in_its_own_words(tmp_path):
    async def scenario():
        async with fixture_door(tmp_path) as (client, _lane, fixture, _homes, _orca):
            before = _values(fixture)["permissions"]
            refused = await client.post(f"/api/chats/{HISTORY}/options", headers=ORIGIN,
                                        json={"key": "permissions", "value": "nope"})
            assert refused.status_code == 409
            assert refused.json()["error"] == "'nope' is not a permissions.", "the fixture's own refusal"
            assert _values(fixture)["permissions"] == before

    run(scenario())


def test_a_read_only_chat_shows_its_settings_without_changing_them(tmp_path):
    async def scenario():
        async with fixture_door(tmp_path) as (client, _lane, fixture, _homes, _orca):
            _read_only(fixture)
            await _until(lambda: True, "the mark")
            options = (await client.get(f"/api/chats/{HISTORY}/options")).json()
            assert options["permission"]["editable"] is False and options["permission"]["choices"]

    run(scenario())
