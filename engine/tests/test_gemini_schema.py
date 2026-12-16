"""Gemini's settings list, read from the installed Gemini (a fake package here): found the way the bridge finds the
command, loaded offline in a scratch home, cached once per version, and written through the same settings files."""
import json
import os
from pathlib import Path
import shutil
import sys

import pytest

from fire_engine.settings_schema import form_fields
from test_world_routes import ENTITY

CONNECTION = Path(__file__).resolve().parents[1] / "connections" / "gemini-cli"
sys.path.insert(0, str(CONNECTION))

import gemini_schema  # noqa: E402
import gemini_settings  # noqa: E402
from store import Store  # noqa: E402

needs_node = pytest.mark.skipif(shutil.which("node") is None, reason="Node runs Gemini CLI; none on this machine")


def entry(kind, label, **extra):
    return {"type": kind, "label": label, "category": extra.pop("category", "General"), "requiresRestart": False,
            "showInDialog": True, "description": label + ".", **extra}


V1 = {"general": entry("object", "General", showInDialog=False, properties={
    "vimMode": entry("boolean", "Vim Mode", default=False),
    "checkpointing": entry("object", "Checkpointing", showInDialog=False, properties={
        "enabled": entry("boolean", "Enable Checkpointing", default=False, requiresRestart=True)}),
}), "mcpServers": entry("object", "MCP Servers", category="MCP", showInDialog=False, default={})}
V1["admin"] = entry("object", "Admin", category="Admin", showInDialog=False,
                   description="Settings configured remotely by enterprise admins.", properties={
                       "secureModeEnabled": entry("boolean", "Secure Mode Enabled", category="Admin", showInDialog=False)})
V2 = {**V1, "ui": entry("object", "UI", category="UI", showInDialog=False, properties={
    "showSpinner": entry("boolean", "Show Spinner", category="UI", default=True)})}


def install(root, version, settings, *, layout="symlink"):
    """A Gemini CLI package as npm installs it, with the command the bridge would be given."""
    package = root / "lib/node_modules/@google/gemini-cli"
    bundle = package / "bundle"
    bundle.mkdir(parents=True, exist_ok=True)
    (package / "package.json").write_text(json.dumps({"name": "@google/gemini-cli", "version": version, "type": "module"}))
    marker = root / "ran-gemini"
    # The entry point runs Gemini; it must never be loaded.
    (bundle / "gemini.js").write_text(f"import fs from 'node:fs'; fs.writeFileSync({json.dumps(str(marker))}, 'ran');\n")
    (bundle / "chunk-OTHER.js").write_text("export const notSettings = 1;\n// mentions getSettingsSchema but does not export it\n")
    probe = """
import net from 'node:net';
import { spawnSync } from 'node:child_process';
import os from 'node:os';
let network = 'open', processes = 'open';
try { net.connect(443, 'example.com'); } catch { network = 'refused'; }
try { spawnSync('true'); } catch { processes = 'refused'; }
const probe = { network, processes, fetch: typeof fetch, home: os.homedir() };
"""
    if settings is not None:
        probe_entry = "{ type: 'object', label: JSON.stringify(probe), category: 'Probe', showInDialog: false, requiresRestart: false }"
        (bundle / "chunk-SETTINGS.js").write_text(probe + "function getSettingsSchema() { return { ..." + json.dumps(settings)
                                                  + ", probe: " + probe_entry + " }; }\nexport { getSettingsSchema };\n")
    else:
        (bundle / "chunk-SETTINGS.js").unlink(missing_ok=True)
    if layout == "symlink":
        command = root / "bin/gemini"
        command.parent.mkdir(exist_ok=True)
        command.unlink(missing_ok=True)
        command.symlink_to(Path("../lib/node_modules/@google/gemini-cli/bundle/gemini.js"))
    else:
        command = root / "lib/gemini.cmd"
        command.write_text("@node \"%~dp0\\node_modules\\@google\\gemini-cli\\bundle\\gemini.js\" %*\n")
    return command, marker


def test_the_package_is_found_behind_the_command_on_any_layout(tmp_path):
    command, _ = install(tmp_path / "nvm", "0.71.1", V1)
    assert gemini_schema.package_root(command) == (tmp_path / "nvm/lib/node_modules/@google/gemini-cli").resolve()
    shim, _ = install(tmp_path / "win", "0.71.1", V1, layout="shim")
    assert gemini_schema.package_root(shim) == tmp_path / "win/lib/node_modules/@google/gemini-cli"
    other = tmp_path / "other/bin/gemini"
    other.parent.mkdir(parents=True)
    other.write_text("#!/bin/sh\n")
    assert gemini_schema.package_root(other) is None
    assert gemini_schema.version(gemini_schema.package_root(command)) == "0.71.1"


@needs_node
def test_the_schema_loads_offline_in_a_scratch_home_and_never_runs_gemini(tmp_path):
    command, marker = install(tmp_path, "0.71.1", V1)
    found, schema = gemini_schema.read_schema(command, tmp_path / "cache")
    assert found == "0.71.1"
    assert schema["general"]["properties"]["vimMode"]["label"] == "Vim Mode"
    probe = json.loads(schema["probe"]["label"])
    assert probe["network"] == "refused" and probe["processes"] == "refused" and probe["fetch"] == "undefined"
    assert Path(probe["home"]) != Path.home() and "fire-gemini-schema-" in probe["home"]
    assert not marker.exists()
    assert not Path(probe["home"]).exists()


@needs_node
def test_each_version_is_read_once_and_cached_in_fires_folder(tmp_path, monkeypatch):
    command, _ = install(tmp_path, "0.71.1", V1)
    cache = tmp_path / "cache"
    gemini_schema.read_schema(command, cache)
    assert json.loads((cache / "gemini-cli-0.71.1.json").read_text())["version"] == "0.71.1"
    monkeypatch.setattr(gemini_schema, "load_schema", lambda *a, **k: pytest.fail("read twice"))
    assert gemini_schema.read_schema(command, cache)[0] == "0.71.1"
    monkeypatch.undo()
    install(tmp_path, "0.72.0", V2)
    found, schema = gemini_schema.read_schema(command, cache)
    assert found == "0.72.0" and "ui" in schema
    assert sorted(path.name for path in cache.iterdir()) == ["gemini-cli-0.71.1.json", "gemini-cli-0.72.0.json"]


@needs_node
def test_an_install_without_the_export_answers_no_schema(tmp_path):
    command, marker = install(tmp_path, "0.1.9", None)
    assert gemini_schema.read_schema(command, tmp_path / "cache") == ("0.1.9", None)
    assert not marker.exists()


def test_a_failed_read_is_not_cached_as_no_schema(tmp_path, monkeypatch):
    command, _ = install(tmp_path, "0.71.1", V1)
    monkeypatch.setattr(gemini_schema, "node_for", lambda *a: str(tmp_path / "no-node"))
    with pytest.raises(RuntimeError):
        gemini_schema.read_schema(command, tmp_path / "cache")
    assert not (tmp_path / "cache" / "gemini-cli-0.71.1.json").exists()


@pytest.fixture
def scratch_gemini(tmp_path, monkeypatch):
    """A scratch Gemini profile and system files, the way the bridge reads them."""
    monkeypatch.setenv("GEMINI_CLI_SYSTEM_SETTINGS_PATH", str(tmp_path / "system/settings.json"))
    monkeypatch.setenv("GEMINI_CLI_SYSTEM_DEFAULTS_PATH", str(tmp_path / "system/defaults.json"))
    gemini_settings._SCHEMAS.clear()
    config = tmp_path / "home/.gemini"
    config.mkdir(parents=True)
    return Store(config)


@needs_node
def test_a_newer_gemini_brings_its_new_setting_with_no_edit_in_fire(tmp_path, scratch_gemini):
    command, _ = install(tmp_path / "install", "0.71.1", V1)
    cache = tmp_path / "cache"
    before = gemini_settings.app_form(scratch_gemini, [], str(command), cache)
    assert (before["origin"], before["version"]) == ("schema", "0.71.1")
    assert "ui.showSpinner" not in {field["id"] for field in form_fields(before)}
    install(tmp_path / "install", "0.72.0", V2)
    os.utime(tmp_path / "install/lib/node_modules/@google/gemini-cli/package.json", ns=(1, 1))
    after = gemini_settings.app_form(scratch_gemini, [], str(command), cache)
    assert after["version"] == "0.72.0"
    assert "ui.showSpinner" in {field["id"] for field in form_fields(after)}
    assert [page["label"] for page in after["pages"]] == ["General", "UI", "MCP", "Admin", "Probe"]
    errors = [error.message for error in ENTITY["settingsForm"].iter_errors({"home": "gemini", "id": "gemini~settings", **after})]
    assert not errors


@needs_node
def test_a_setting_the_old_hand_list_lacked_reads_and_saves_in_the_users_file(tmp_path, scratch_gemini):
    command, _ = install(tmp_path / "install", "0.71.1", V1)
    form = gemini_settings.app_form(scratch_gemini, [], str(command), tmp_path / "cache")
    files = gemini_settings.settings_files(scratch_gemini, [], form_fields(form))
    user = files.rows()[0]
    assert user["fields"]["values"]["general.checkpointing.enabled"] == {"state": "unset", "value": False}
    files.update({"target": "gemini~user", "operation": "update", "arguments": {
        "changes": {"general.checkpointing.enabled": True}, "revision": user["fields"]["revision"]}})
    saved = json.loads((scratch_gemini.config / "settings.json").read_text())
    assert saved == {"general": {"checkpointing": {"enabled": True}}}
    assert files.rows()[0]["fields"]["values"]["general.checkpointing.enabled"] == {"state": "set", "stored": True, "value": True}
    # A map is shown as written and never written through the form.
    assert files.rows()[0]["fields"]["values"]["mcpServers"] == {"state": "read-only", "value": {}}
    with pytest.raises(Exception, match="editable setting"):
        files.update({"target": "gemini~user", "operation": "update", "arguments": {
            "changes": {"mcpServers": {"x": {}}}, "revision": files.rows()[0]["fields"]["revision"]}})


@needs_node
def test_admin_settings_are_read_only_with_geminis_reason(tmp_path, scratch_gemini):
    command, _ = install(tmp_path / "install", "0.71.1", V1)
    form = gemini_settings.app_form(scratch_gemini, [], str(command), tmp_path / "cache")
    admin = next(field for field in form_fields(form) if field["id"] == "admin.secureModeEnabled")
    assert (admin["access"], admin["lockReason"]) == ("read-only", "Settings configured remotely by enterprise admins.")
    assert next(page for page in form["pages"] if page["label"] == "Admin")["description"] == admin["lockReason"]
    (scratch_gemini.config / "settings.json").write_text('{"admin": {"secureModeEnabled": true}}')
    files = gemini_settings.settings_files(scratch_gemini, [], form_fields(form))
    assert files.rows()[0]["fields"]["values"]["admin.secureModeEnabled"]["state"] == "read-only"
    with pytest.raises(Exception, match="editable setting"):
        files.update({"target": "gemini~user", "operation": "update", "arguments": {
            "changes": {"admin.secureModeEnabled": False}, "revision": files.rows()[0]["fields"]["revision"]}})


@needs_node
def test_with_no_schema_the_settings_in_its_files_are_plain_rows(tmp_path, scratch_gemini):
    command, _ = install(tmp_path / "install", "0.1.9", None)
    (scratch_gemini.config / "settings.json").write_text('// mine\n{"general": {"vimMode": true}, "theme": "Dracula"}')
    form = gemini_settings.app_form(scratch_gemini, [], str(command), tmp_path / "cache")
    assert (form["origin"], form["version"]) == ("files", "0.1.9")
    rows = gemini_settings.settings_files(scratch_gemini, [], form_fields(form)).rows()[0]["fields"]["values"]
    assert rows == {"general.vimMode": {"state": "read-only", "stored": True, "value": True},
                    "theme": {"state": "read-only", "stored": True, "value": "Dracula"}}
    missing = gemini_settings.app_form(scratch_gemini, [], None, tmp_path / "cache")
    assert missing["origin"] == "files" and "version" not in missing
