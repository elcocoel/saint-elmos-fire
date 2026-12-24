"""Hermes's settings pages from Hermes's own schema (GET /api/config/schema), named and ordered as Hermes names them."""
import json
from pathlib import Path
import runpy
import sys

from fire_engine.settings_schema import form_fields
from test_world_routes import ENTITY

HERMES = Path(__file__).resolve().parents[1] / "connections" / "hermes"

FACTS = {
    "version": "0.23.2",
    "categoryOrder": ["general", "display", "tts"],
    "fields": {
        "model": {"type": "string", "description": "Default model (e.g. anthropic/claude-sonnet-4.6)", "category": "general"},
        "fallback_providers": {"type": "list", "description": "Fallback Providers", "category": "general"},
        "toolsets": {"type": "list", "description": "Toolsets", "category": "general"},
        "worktrees.cleanup_days": {"type": "number", "description": "Worktrees → Cleanup Days", "category": "worktrees"},
        "display.show_reasoning": {"type": "boolean", "description": "Display → Show Reasoning", "category": "display"},
        "agent.service_tier": {"type": "select", "description": "Agent → Service Tier", "category": "agent",
                               "options": ["", "normal", "fast"]},
        "tts.provider": {"type": "select", "description": "Tts → Provider", "category": "tts", "options": ["edge", "openai"]},
        "tts.edge.voice": {"type": "string", "description": "Tts → Edge → Voice", "category": "tts"},
        "tts.openai.voice": {"type": "string", "description": "Tts → Openai → Voice", "category": "tts"},
    },
    "defaults": {"toolsets": ["web", "terminal"], "fallback_providers": [{"provider": "openrouter"}],
                 "display.show_reasoning": True, "tts.provider": "edge"},
    "values": {"display.show_reasoning": False, "toolsets": ["web"]},
}


def hermes_form():
    sys.path.insert(0, str(HERMES))
    try:
        return runpy.run_path(str(HERMES / "hermes_schema.py"))["hermes_form"]
    finally:
        sys.path.remove(str(HERMES))


def test_pages_follow_hermes_category_order_then_the_rest_alphabetically():
    form = hermes_form()(FACTS)
    assert [page["label"] for page in form["pages"]] == ["General", "Display", "TTS", "Agent", "Worktrees"]
    assert (form["origin"], form["version"]) == ("schema", "0.23.2")


def test_fields_are_named_and_described_as_hermes_names_them():
    fields = {field["id"]: field for field in form_fields(hermes_form()(FACTS))}
    # The key's last part, capitalised (Hermes's prettyName); a description that only repeats the key is dropped.
    assert (fields["display.show_reasoning"]["label"], fields["display.show_reasoning"]["help"]) == ("Show Reasoning", "")
    assert fields["model"]["help"] == "Default model (e.g. anthropic/claude-sonnet-4.6)"
    assert fields["worktrees.cleanup_days"]["kind"] == "number"
    assert fields["agent.service_tier"]["options"] == [
        {"value": "", "label": "None"}, {"value": "normal", "label": "normal"}, {"value": "fast", "label": "fast"}]
    assert (fields["tts.provider"]["kind"], fields["tts.provider"]["default"]) == ("choice", "edge")
    # A list of strings is a list; a list of objects (fallback providers) is shown as written.
    assert (fields["toolsets"]["kind"], fields["toolsets"]["default"]) == ("list", ["web", "terminal"])
    assert fields["fallback_providers"]["kind"] == "json"
    # Named alike on one page: each keeps its parent's name.
    assert (fields["tts.edge.voice"]["label"], fields["tts.openai.voice"]["label"]) == ("Edge Voice", "Openai Voice")


def test_the_row_fits_the_world_contract():
    form = hermes_form()(FACTS)
    errors = [error.message for error in ENTITY["settingsForm"].iter_errors({"home": "hermes", "id": "hermes~settings", **form})]
    assert not errors


def test_the_bridge_serves_hermes_list_from_its_settings_read(monkeypatch, tmp_path):
    from asyncio import Lock, run
    from connections.hermes import catalogue, hermes_mcp, world

    monkeypatch.syspath_prepend(str(HERMES))
    for module in (world, catalogue, hermes_mcp):
        monkeypatch.setitem(sys.modules, module.__name__.rsplit(".", 1)[-1], module)
    HermesHome = runpy.run_path(str(HERMES / "bridge.py"))["HermesHome"]
    home = HermesHome.__new__(HermesHome)
    home.profiles = lambda: {"default": "Default", "witness": "Witness"}
    home.data_root = tmp_path
    home.chats, home.grouped, home.settings_lock, home.settings_schema = {}, False, Lock(), None
    home.settings_model_lists = {}
    (tmp_path / "profiles/witness").mkdir(parents=True)
    calls = []

    async def native(_api, operation, profile, _name, _args, **_):
        if operation == "models":
            return {"models": []}
        calls.append((operation, profile))
        return FACTS

    home.native_call = native
    answer = run(home.read_inventory(None, {"kinds": ["settingsForm"]}))
    form = next(row for row in answer["rows"] if row["kind"] == "settingsForm")
    assert form["id"] == "hermes~settings" and [page["label"] for page in form["fields"]["pages"]][0] == "General"
    assert calls == [("settings", "default")]
    # Values come with the list: the scope rows carry every setting, a value nobody set as Hermes's own.
    answer = run(home.read_inventory(None, {"kinds": ["settingsScope", "settingsForm"]}))
    scope = next(row for row in answer["rows"] if row["kind"] == "settingsScope")
    values = scope["fields"]["values"]
    assert values["display.show_reasoning"] == {"state": "unset", "value": False}
    assert values["tts.provider"]["state"] == "unset"
    assert json.dumps(answer).count('"settingsForm"') == 1


def test_categories_take_hermes_dashboard_names_where_it_has_them():
    facts = {"fields": {"tts.voice": {"type": "string", "category": "tts"}, "moa.enabled": {"type": "boolean", "category": "moa"}},
             "categoryOrder": ["tts", "moa"], "categoryLabels": {"tts": "Text-to-Speech"}}
    assert [page["label"] for page in hermes_form()(facts)["pages"]] == ["Text-to-Speech", "MoA"]


def test_category_labels_come_from_hermes_english_strings(tmp_path):
    category_labels = runpy.run_path(str(HERMES / "world.py"))["category_labels"]

    strings = tmp_path / "web" / "src" / "i18n"
    strings.mkdir(parents=True)
    (strings / "en.ts").write_text('export default {\n  common: {\n    categories: {\n      x: "No",\n    },\n  },\n'
                                   '  config: {\n    categories: {\n      tts: "Text-to-Speech",\n      stt: "Speech-to-Text",\n'
                                   '    },\n  },\n};\n')
    assert category_labels(tmp_path) == {"tts": "Text-to-Speech", "stt": "Speech-to-Text"}
    assert category_labels(tmp_path / "missing") == {}
