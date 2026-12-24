"""Each app's own settings, changed where the app keeps them: one value at a time, the rest of the user's file as it was,
and "Saved" only for what the file says afterwards."""
from __future__ import annotations

import asyncio
import json
import os
from pathlib import Path
import runpy
import time

import pytest

from fire_engine import settings_files
from fire_engine.desktop_platform import locked_file
from fire_engine.settings_files import SettingsFiles, SettingsScope
from saint_elmo_kit.host import RpcError

CONNECTIONS = Path(__file__).resolve().parents[1] / "connections"


def change(files, changes, scope=None):
    row = next(row for row in files.rows() if scope is None or row["id"].endswith("~" + scope))
    return files.update({"target": row["id"], "operation": "update",
                         "arguments": {"revision": row["fields"]["revision"], "changes": changes}})


def values(files, at=0):
    return files.rows()[at]["fields"]["values"]


def user_file(path, *fields, **options):
    return SettingsFiles("app", fields, (SettingsScope("user", "User Settings", path),), **options)


# ---- the editor every app shares

def test_a_choice_the_app_offers_is_saved_and_one_it_does_not_is_refused(tmp_path):
    path = tmp_path / "settings.json"
    path.write_text('{"model": "their-own"}')
    model = {"id": "model", "kind": "choice", "label": "Model"}
    files = user_file(path, model, options={"model": [{"value": "a", "label": "A"}]})
    # What the user wrote themselves shows as it is, though the list doesn't name it.
    assert values(files)["model"] == {"state": "set", "stored": True, "value": "their-own",
                                      "options": [{"value": "a", "label": "A"}]}
    with pytest.raises(RpcError, match="valid value for Model"):
        change(files, {"model": "b"})
    change(files, {"model": "a"})
    assert json.loads(path.read_text()) == {"model": "a"}
    change(user_file(path, {**model, "allowCustom": True}), {"model": "b"})
    assert json.loads(path.read_text()) == {"model": "b"}


def test_text_the_app_would_not_take_shows_and_can_be_corrected(tmp_path):
    path = tmp_path / "settings.json"
    path.write_text('{"trees": "../wt/{branch}"}')
    files = user_file(path, {"id": "trees", "kind": "text", "label": "Path", "pattern": "~/.*"})
    assert values(files)["trees"] == {"state": "set", "stored": True, "value": "../wt/{branch}"}
    with pytest.raises(RpcError, match="valid value for Path"):
        change(files, {"trees": "wt/{branch}"})
    change(files, {"trees": "~/wt/{branch}"})
    assert json.loads(path.read_text()) == {"trees": "~/wt/{branch}"}


def test_a_field_has_the_files_name_and_null_is_unset(tmp_path):
    path = tmp_path / "settings.json"
    path.write_text('{"new_location": null}')
    files = user_file(path, {"id": "newLocation", "key": "new_location", "kind": "toggle", "default": True})
    assert values(files)["newLocation"]["value"] is True
    change(files, {"newLocation": False})
    assert json.loads(path.read_text()) == {"new_location": False}


def test_saved_is_said_of_what_the_file_says(tmp_path, monkeypatch):
    path = tmp_path / "settings.json"
    path.write_text('{"tips": true}')
    files = user_file(path, {"id": "tips", "kind": "toggle"})
    monkeypatch.setattr(SettingsFiles, "_replace", staticmethod(lambda _path, _text: None))
    with pytest.raises(RpcError, match="didn’t stay"):
        change(files, {"tips": False})


def test_a_folder_lock_holds_and_one_left_behind_does_not(tmp_path):
    path, lock = tmp_path / "settings.json", tmp_path / "settings.json.lock"
    path.write_text('{"tips": true}')
    files = user_file(path, {"id": "tips", "kind": "toggle"})
    lock.mkdir()
    with pytest.raises(RpcError, match="being edited"):
        change(files, {"tips": False})
    assert lock.is_dir() and json.loads(path.read_text()) == {"tips": True}
    old = time.time() - settings_files.STALE_LOCK_S - 5
    os.utime(lock, (old, old))
    change(files, {"tips": False})
    assert json.loads(path.read_text()) == {"tips": False} and not lock.exists()


def test_an_apps_lock_file_may_stay_and_is_waited_for(tmp_path):
    path, lock = tmp_path / "settings.json", tmp_path / "settings.json.lock"
    path.write_text('{"tips": true}')
    lock.touch()  # left there by the app, held by nobody
    files = user_file(path, {"id": "tips", "kind": "toggle"}, lock_file=True)
    change(files, {"tips": False})
    assert json.loads(path.read_text()) == {"tips": False} and lock.is_file()
    with locked_file(lock), pytest.raises(RpcError, match="being edited"):
        change(files, {"tips": True})
    assert json.loads(path.read_text()) == {"tips": False}


# ---- Claude Code

@pytest.fixture
def claude(tmp_path, monkeypatch):
    monkeypatch.syspath_prepend(str(CONNECTIONS / "claude-code"))
    import claude_settings

    config, folder = tmp_path / "claude", tmp_path / "project"
    config.mkdir()
    (folder / ".claude").mkdir(parents=True)
    (config / "settings.json").write_text(
        '{\n  "hooks": {"Stop": []},\n  "showTurnDuration": true,\n  "permissions": {"allow": ["Read"]}\n}\n')

    def settings():
        return claude_settings.ClaudeSettings(config, folder, tmp_path / "managed/managed-settings.json")

    def scope(name):
        return next(row for row, _ in settings().rows() if row["id"].split("~")[1].split(":")[0] == name)

    async def update(name, changes):
        row = scope(name)
        return await settings().update({"target": row["id"], "operation": "update", "arguments": {
            "revision": row["fields"]["revision"], "changes": changes}}, "claude", folder)

    return claude_settings, config, folder, scope, lambda name, changes: asyncio.run(update(name, changes))


def test_claude_keeps_what_else_the_user_has_in_the_file(claude):
    _, config, _, scope, update = claude
    update("user", {"showTurnDuration": False})
    assert (config / "settings.json").read_text() == (
        '{\n  "hooks": {"Stop": []},\n  "showTurnDuration": false,\n  "permissions": {"allow": ["Read"]}\n}\n')
    assert scope("user")["fields"]["values"]["showTurnDuration"]["value"] is False


def test_claudes_local_settings_say_which_file_wins(claude):
    _, _, folder, scope, update = claude
    (folder / ".claude/settings.local.json").write_text('{"showTurnDuration": false}')
    reading = scope("local-settings")["fields"]["values"]["showTurnDuration"]
    assert (reading["state"], reading["value"], reading["source"]) == ("managed", False, "Project local settings")
    with pytest.raises(RpcError, match="editable"):
        update("local-settings", {"showTurnDuration": True})


def test_claudes_own_store_is_only_written_by_claude(claude, monkeypatch):
    module, config, _, scope, update = claude
    store = config / ".claude.json"
    store.write_text('{"oauthAccount": {"token": "sk-mine"}}')
    asked = next(field for field in module.ClaudeSettings(config, config, config / "none.json").asked.values() if "appKey" in field
                 and field["kind"] == "toggle")
    ran = []

    async def silent(*command):
        ran.append(command)

    monkeypatch.setattr(module, "cli_run", silent)
    new = not scope("user")["fields"]["values"][asked["id"]]["value"]
    with pytest.raises(RpcError, match="did not confirm"):
        update("user", {asked["id"]: new})
    assert ran[0][-1] == f"/config {asked['appKey']}={json.dumps(new)}" and "--no-session-persistence" in ran[0]
    assert store.read_text() == '{"oauthAccount": {"token": "sk-mine"}}'  # Fire wrote nothing there itself

    async def obeys(*_command):
        store.write_text(json.dumps({"oauthAccount": {"token": "sk-mine"}, asked["id"]: new}))

    monkeypatch.setattr(module, "cli_run", obeys)
    assert update("user", {asked["id"]: new}) == {"saved": True}
    assert "sk-mine" not in json.dumps(scope("user"))


@pytest.mark.parametrize("where", ["inside", "outside"])
def test_a_projects_file_that_points_elsewhere_is_only_shown(claude, tmp_path, where):
    _, _, folder, scope, _ = claude
    target = (folder if where == "inside" else tmp_path) / "elsewhere.json"
    target.write_text('{"showTurnDuration": false}')
    (folder / ".claude/settings.json").symlink_to(target)
    assert scope("project")["fields"]["access"] == ("editable" if where == "inside" else "read-only")


# ---- Copilot

def copilot(monkeypatch):
    monkeypatch.syspath_prepend(str(CONNECTIONS / "copilot"))
    import copilot_settings
    return copilot_settings


def test_copilots_file_keeps_its_comments_and_its_secrets_stay_there(tmp_path, monkeypatch):
    module = copilot(monkeypatch)
    path = tmp_path / "settings.json"
    original = '{\n  // mine\n  "theme": "dim",\n  "copilotToken": "sk-mine",\n}\n'
    path.write_text(original)
    path.with_name("settings.json.lock").touch()  # Copilot leaves it
    result = {"settings": {"theme": {"value": "dim", "default": "auto"}, "copilotToken": {"value": "sk-mine"}}}
    rows = module.scope_rows(result, tmp_path)
    assert "sk-mine" not in json.dumps(rows)
    settings = next(row for row in rows if row["kind"] == "settingsScope")
    assert settings["fields"]["values"]["theme"]["value"] == "dim"
    module.update(result, tmp_path, (), "settingsScope", {"operation": "update", "target": settings["id"], "arguments": {
        "revision": settings["fields"]["revision"], "changes": {"theme": "github"}}})
    assert path.read_text() == original.replace('"dim"', '"github"')


def test_copilots_answer_decides_whether_it_was_saved(monkeypatch):
    confirmed = copilot(monkeypatch).confirmed
    ruled = {"settings": {"theme": {"value": "dark"}, "footer": {"value": {"showBranch": False}}}}
    assert confirmed(ruled, {"theme": "dark", "footer.showBranch": False}) and confirmed(ruled, {"theme": None})
    assert not confirmed(ruled, {"theme": "light"})


# ---- Codex

class CodexRpc:
    """Codex's config calls over one user file; `stuck` is a value another layer keeps."""

    def __init__(self, config, stuck=None):
        self.config, self.version, self.stuck, self.edits = config, 1, stuck, []

    async def call(self, method, params):
        if method == "config/read":
            user = {"type": "user", "file": "/scratch/config.toml"}
            return {"config": self.config, "origins": {key: {"name": user} for key in self.config},
                    "layers": [{"name": user, "version": str(self.version), "config": self.config}]}
        if method == "configRequirements/read":
            return {"requirements": {"allowedSandboxModes": ["read-only", "workspace-write"]}}
        if method == "account/read":
            return {}
        assert method == "config/batchWrite" and params["expectedVersion"] == str(self.version)
        self.edits += params["edits"]
        for edit in params["edits"] if self.stuck is None else ():
            parent = self.config
            *parts, last = edit["keyPath"].split(".")
            for part in parts:
                parent = parent.setdefault(part, {})
            parent[last] = edit["value"]
        self.version += 1


def codex(config, **options):
    from types import SimpleNamespace

    module = runpy.run_path(str(CONNECTIONS / "codex/section_settings.py"))
    rpc = CodexRpc(config, **options)
    bridge = SimpleNamespace(home_id="codex", host=SimpleNamespace(requests={}),
                             app=SimpleNamespace(rpc=rpc, models=[{"id": "gpt", "name": "GPT"}]))
    settings = module["SectionSettings"](bridge)

    async def update(changes):
        revision = (await settings.read())[0]["revision"]
        return await settings.update(None, {"operation": "update", "target": "codex~config",
                                            "arguments": {"revision": revision, "changes": changes}})
    return rpc, lambda: asyncio.run(settings.read())[0]["values"], lambda changes: asyncio.run(update(changes))


def test_codex_settings_go_through_codex_and_are_read_back():
    rpc, read, update = codex({})
    assert [option["value"] for option in read()["sandboxSettings"]["options"]] == ["read-only", "workspace-write"]
    update({"sandboxSettings": "read-only", "networkAccess": True, "modelDefault": "gpt"})
    assert rpc.config == {"sandbox_mode": "read-only", "sandbox_workspace_write": {"network_access": True}, "model": "gpt"}
    assert read()["networkAccess"]["value"] is True
    for refused in ({"sandboxSettings": "danger-full-access"}, {"modelDefault": "other"}, {"networkAccess": "yes"}, {"configFile": "/x"}):
        with pytest.raises(RpcError, match="unavailable"):
            update(refused)


def test_codex_keeps_the_users_own_approval_rules_and_says_when_a_value_did_not_take():
    rpc, read, update = codex({"approval_policy": {"granular": {"rules": True}}}, stuck=True)
    assert read()["approvalPolicy"]["state"] == "read-only"
    with pytest.raises(RpcError, match="unavailable"):
        update({"approvalPolicy": "never"})
    assert rpc.edits == []
    with pytest.raises(RpcError, match="did not take"):
        update({"webSearch": "live"})


# ---- OpenCode

def test_opencode_writes_the_users_files_and_only_shows_the_others(tmp_path, monkeypatch):
    module = runpy.run_path(str(CONNECTIONS / "opencode/preferences.py"))
    home, workspace, system = (tmp_path / name for name in ("home", "work", "etc"))
    for folder in (home, workspace, system):
        folder.mkdir()
    monkeypatch.setenv("OPENCODE_CONFIG_DIR", str(home))
    own, theirs, outside = home / "opencode.json", system / "opencode.json", workspace / "opencode.json"
    original = '{\n  // mine\n  "share": "manual",\n  "provider": {"x": {"options": {"apiKey": "sk-mine"}}}, // kept\n}\n'
    own.write_text(original)
    theirs.write_text('{"share": "disabled"}')
    outside.symlink_to(theirs)
    files = module["config_files"]([own, theirs, outside], workspace, {})
    access = {scope.path: scope.access for scope in files.scopes}
    assert access == {own: "editable", theirs: "read-only", outside: "read-only"}
    files = module["config_files"]([own], workspace, {})
    assert "sk-mine" not in json.dumps(files.rows())
    change(files, {"share": "auto"})
    assert own.read_text() == original.replace('"manual"', '"auto"')
    with pytest.raises(RpcError):
        change(files, {"provider": None})


# ---- Hermes

def test_hermes_values_go_in_as_hermes_holds_them():
    module = runpy.run_path(str(CONNECTIONS / "hermes/hermes_settings.py"))
    value, text, secret = module["setting_value"], {"type": "string"}, {"type": "string"}
    assert value("agent.max_turns", text, "70", {}) == 70  # no default of Hermes's own: a number where it reads as one
    assert value("agent.name", text, "70", {"agent": {"name": ""}}) == "70"
    assert value("display.compact", {"type": "boolean"}, None, {"display": {"compact": True}}) is True
    assert module["nested"]({"a.b": 1, "a.c": 2, "d": 3}) == {"a": {"b": 1, "c": 2}, "d": 3}
    for key, field, wrong in (("x.api_key", secret, "new"), ("dashboard.password_hash", secret, "new"), ("_config_version", text, "1"),
                              ("fallback_providers", {"type": "list"}, ["a"]), ("n", {"type": "number"}, "abc"),
                              ("n", {"type": "number"}, True), ("s", {"type": "select", "options": ["a"]}, "b")):
        with pytest.raises(ValueError):
            value(key, field, wrong, {})


def test_hermes_secrets_never_leave_and_a_managed_install_is_only_read():
    module = runpy.run_path(str(CONNECTIONS / "hermes/hermes_settings.py"))
    fields = {"x.api_key": {"type": "string"}, "display.compact": {"type": "boolean"}, "model": {"type": "string"}}
    found = module["schema_values"](fields, {"x": {"api_key": "sk-mine"}, "display": {"compact": True}, "model": "mine"})
    facts = {"fields": fields, "values": found, "stored": ["display.compact", "x.api_key"]}
    [row] = module["settings_rows"]("default", "Default", facts, [{"value": "p/m", "name": "M"}])
    readings = row["fields"]["values"]
    assert "sk-mine" not in json.dumps(row) and readings["x.api_key"] == {"state": "read-only", "stored": True}
    assert readings["display.compact"] == {"state": "set", "value": True, "stored": True}
    assert [option["value"] for option in readings["model"]["options"]] == ["mine", "p/m"]
    [row] = module["settings_rows"]("default", "Default", {**facts, "managed": True})
    assert row["fields"]["access"] == "read-only" and {r["state"] for r in row["fields"]["values"].values()} == {"read-only"}


# ---- Pi and Gemini CLI

def test_pis_default_model_is_saved_whole_and_a_pattern_of_the_users_stays():
    changes = runpy.run_path(str(CONNECTIONS / "pi/pi_world.py"))["model_preference_changes"]
    models = [{"id": "fake/one"}, {"id": "fake/two"}]
    assert changes({"defaultModelRef": "fake/one", "hideThinking": True}, models) == {
        "hideThinking": True, "defaultProvider": "fake", "defaultModel": "one"}
    assert changes({"defaultModelRef": None}, models) == {"defaultProvider": None, "defaultModel": None}
    assert changes({"enabledModels": ["fake/two", "mine/*"]}, models, ["mine/*"]) == {"enabledModels": ["fake/two", "mine/*"]}
    for wrong in ({"defaultModelRef": "other/one"}, {"enabledModels": ["mine/*"]}):
        with pytest.raises(ValueError, match="available model"):
            changes(wrong, models)


def test_geminis_model_is_picked_and_may_be_typed(tmp_path, monkeypatch):
    monkeypatch.syspath_prepend(str(CONNECTIONS / "gemini-cli"))
    module = runpy.run_path(str(CONNECTIONS / "gemini-cli/gemini_settings.py"))
    form = module["picked_model"]({"groups": [{"fields": [{"id": "model.name", "kind": "text", "label": "Model"},
                                                         {"id": "general.vimMode", "kind": "toggle"}]}]})
    [model, vim] = form["groups"][0]["fields"]
    assert (model["kind"], model["optionsFromReading"], vim["kind"]) == ("choice", True, "toggle")
    path = tmp_path / "settings.json"
    path.write_text('{ // mine\n  "model": {"name": "gemini-a"}\n}')
    files = user_file(path, model, jsonc=True, options={"model.name": [{"value": "gemini-a", "label": "A"}]})
    change(files, {"model.name": "gemini-b"})
    assert path.read_text() == '{ // mine\n  "model": {"name": "gemini-b"}\n}'
