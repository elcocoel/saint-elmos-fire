"""Pi's settings list from the JSON Schema its installed package ships (schemas/settings.schema.json)."""
import json
from pathlib import Path
import runpy
import sys

from fire_engine.settings_schema import form_fields, json_schema_entries
from test_world_routes import ENTITY

PI = Path(__file__).resolve().parents[1] / "connections" / "pi"

SCHEMA = {
    "$schema": "https://json-schema.org/draft/2020-12/schema", "type": "object", "additionalProperties": False,
    "$defs": {"ModelThinkingLevel": {"anyOf": [{"type": "string", "const": "off"}, {"type": "string", "const": "low"},
                                               {"type": "string", "const": "high"}]}},
    "properties": {
        "$schema": {"type": "string", "description": "JSON Schema reference."},
        "defaultThinkingLevel": {"$ref": "#/$defs/ModelThinkingLevel"},
        "transport": {"anyOf": [{"type": "string", "const": "auto"}, {"type": "string", "const": "sse"}], "default": "auto"},
        "modelThinkingLevels": {"type": "object", "patternProperties": {"^.*$": {"$ref": "#/$defs/ModelThinkingLevel"}}},
        "compaction": {"type": "object", "properties": {
            "enabled": {"type": "boolean", "default": True},
            "reserveTokens": {"type": "number", "minimum": 0, "description": "Tokens kept free."}}},
        "shellPath": {"type": ["string", "null"]},
        "enabledModels": {"type": "array", "items": {"type": "string"}},
        "enableInstallTelemetry": {"type": "boolean"},
        "quietStartup": {"anyOf": [{"type": "boolean"}, {"type": "string", "const": "header"}], "default": False},
        "fullscreenWheelScrollLines": {"anyOf": [{"type": "number"}, {"type": "string", "const": "auto"}], "default": "auto"},
    },
}


def pi_schema():
    sys.path.insert(0, str(PI))
    try:
        return runpy.run_path(str(PI / "pi_schema.py"))
    finally:
        sys.path.remove(str(PI))


def install(root, version, schema):
    package = root / "lib/node_modules/@earendil-works/pi-coding-agent"
    (package / "dist/bundle").mkdir(parents=True, exist_ok=True)
    (package / "dist/bundle/cli.js").write_text("// Pi; never run by the reader\n")
    (package / "package.json").write_text(json.dumps({"name": "@earendil-works/pi-coding-agent", "version": version}))
    if schema is None:
        (package / "schemas/settings.schema.json").unlink(missing_ok=True)
    else:
        (package / "schemas").mkdir(exist_ok=True)
        (package / "schemas/settings.schema.json").write_text(json.dumps(schema))
    command = root / "bin/pi"
    command.parent.mkdir(exist_ok=True)
    command.unlink(missing_ok=True)
    command.symlink_to(Path("../lib/node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js"))
    return command


def test_json_schema_refs_constants_nullables_and_maps_become_fields():
    entries = json_schema_entries(SCHEMA)
    assert "$schema" not in entries
    assert entries["defaultThinkingLevel"]["enum"] == ["off", "low", "high"]
    assert (entries["transport"]["enum"], entries["transport"]["default"]) == (["auto", "sse"], "auto")
    assert entries["shellPath"]["type"] == "string"
    assert entries["compaction"]["properties"]["reserveTokens"]["minimum"] == 0


def test_the_installed_pi_gives_its_pages_with_no_list_in_fire(tmp_path):
    names = pi_schema()
    command = install(tmp_path, "1.6.1", SCHEMA)
    assert names["package_root"](command) == (tmp_path / "lib/node_modules/@earendil-works/pi-coding-agent").resolve()
    form = names["app_form"](str(command), tmp_path / "settings.json", lambda _path: None)
    fields = {field["id"]: field for field in form_fields(form)}
    assert (form["origin"], form["version"], [page["label"] for page in form["pages"]]) == ("schema", "1.6.1", ["Settings"])
    assert {key: (field["kind"], field["label"]) for key, field in fields.items()} == {
        "defaultThinkingLevel": ("choice", "Default thinking level"), "transport": ("choice", "Transport"),
        "modelThinkingLevels": ("json", "Model thinking levels"), "compaction.enabled": ("toggle", "Compaction enabled"),
        "compaction.reserveTokens": ("number", "Compaction reserve tokens"), "shellPath": ("text", "Shell path"),
        "enabledModels": ("list", "Enabled models"), "enableInstallTelemetry": ("toggle", "Enable install telemetry"),
        "quietStartup": ("choice", "Quiet startup"), "fullscreenWheelScrollLines": ("json", "Fullscreen wheel scroll lines")}
    # true, false or "header" is one choice; a number or "auto" can't be drawn as either alone, so it's shown as written.
    assert [option["value"] for option in fields["quietStartup"]["options"]] == [True, False, "header"]
    assert fields["compaction.reserveTokens"]["minimum"] == 0
    assert not [error.message for error in ENTITY["settingsForm"].iter_errors({"home": "pi", "id": "pi~settings", **form})]
    # Pi 1.7.0 dropped enableInstallTelemetry: it disappears with no edit in Fire.
    newer = {**SCHEMA, "properties": {k: v for k, v in SCHEMA["properties"].items() if k != "enableInstallTelemetry"}}
    install(tmp_path, "1.7.0", newer)
    form = names["app_form"](str(command), tmp_path / "settings.json", lambda _path: None)
    assert form["version"] == "1.7.0" and "enableInstallTelemetry" not in {f["id"] for f in form_fields(form)}


def test_without_a_schema_the_settings_in_its_file_are_plain_rows(tmp_path):
    from fire_engine.settings_files import _read

    command = install(tmp_path, "0.9.0", None)
    (tmp_path / "settings.json").write_text('{"theme": "dark", "compaction": {"enabled": false}}')
    form = pi_schema()["app_form"](str(command), tmp_path / "settings.json", lambda path: _read(path, False))
    assert form["origin"] == "files"
    assert [(f["id"], f["access"]) for f in form_fields(form)] == [("theme", "read-only"), ("compaction.enabled", "read-only")]


def test_a_setting_the_old_list_lacked_saves_in_pis_settings_file(tmp_path, monkeypatch):
    monkeypatch.syspath_prepend(str(PI))
    PiHome = runpy.run_path(str(PI / "bridge.py"))["PiHome"]
    home = PiHome.__new__(PiHome)
    home.program = str(install(tmp_path / "install", "1.7.0", SCHEMA))
    home.profile_dir = tmp_path / "agent"
    home.profile_dir.mkdir()
    (home.profile_dir / "settings.json").write_text('{\n  "theme": "dark"\n}\n')
    files = home.settings_files()
    user = files.rows()[0]
    assert user["fields"]["values"]["compaction.reserveTokens"] == {"state": "unset"}
    files.update({"target": "pi~user", "operation": "update", "arguments": {
        "changes": {"compaction.reserveTokens": 4096, "transport": "sse"}, "revision": user["fields"]["revision"]}})
    assert json.loads((home.profile_dir / "settings.json").read_text()) == {
        "theme": "dark", "compaction": {"reserveTokens": 4096}, "transport": "sse"}
    # The Models and Thinking section keeps its own fields (its own names, from homes/pi/models.json).
    models = json.loads((PI.parents[2] / "packages/saint-elmo-contract/world/homes/pi/models.json").read_text())
    enabled = next(f for g in models["groups"] for f in g["fields"] if f["id"] == "enabledModels")
    assert files.fields["enabledModels"]["label"] == enabled["label"]
