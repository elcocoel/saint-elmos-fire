"""Grok Build's pages: what is read from its own list and its config.toml, and, for cursor-agent, the program it was before,
from the files that one documents; and that a press changes one value and nothing else."""
from __future__ import annotations

import json
import sys
from pathlib import Path

import pytest

import real_acp_apps
from fire_engine.connections import LIBRARY_DIR
from fire_engine.settings_files import form_of
from saint_elmo_kit.host import RpcError

FOLDER = LIBRARY_DIR / "cursor"
FILES = json.loads((FOLDER / "pages.json").read_text(encoding="utf-8"))["files"]


@pytest.fixture
def cursor(monkeypatch, tmp_path):
    monkeypatch.syspath_prepend(str(FOLDER))
    for name in ("CURSOR_CONFIG_DIR", "XDG_CONFIG_HOME"):
        monkeypatch.delenv(name, raising=False)
    import cursor_files

    monkeypatch.setattr(cursor_files, "enterprise_hooks", lambda: tmp_path / "enterprise/hooks.json")
    yield cursor_files
    sys.modules.pop("cursor_files", None)


@pytest.fixture
def grok(cursor, monkeypatch, tmp_path):
    monkeypatch.delenv("GROK_HOME", raising=False)
    import grok_files

    monkeypatch.setattr(grok_files, "system_folder", lambda: tmp_path / "etc")
    monkeypatch.setattr(Path, "home", lambda: tmp_path / "home")
    yield grok_files
    sys.modules.pop("grok_files", None)


@pytest.fixture
def places(tmp_path):
    home, work = tmp_path / "home", tmp_path / "work"
    for root, files in ((home, real_acp_apps.PAGES["cursor-agent"]), (work, real_acp_apps.WORK["cursor-agent"])):
        for name, text in files.items():
            _write(root / name, text)
    return home, work


def _write(path: Path, text: str) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8")
    return path


def _of(cursor, kind, home, work, *fields):
    return [tuple(found["fields"].get(field) for field in fields) for found in cursor.listed(FILES, kind, home, work)]


def test_each_page_has_what_its_files_say(cursor, places):
    home, work = places
    assert _of(cursor, "plugin", home, work, "name", "version") == [("garden", "1.2.0")]
    assert _of(cursor, "memorySource", home, work, "fileName", "origin") == [
        ("AGENTS.md", "Always Apply"), ("beds.mdc", "Apply Intelligently"), ("garden/seeds.mdc", "Apply to Specific Files")]
    assert _of(cursor, "agentSkill", home, work, "name", "description", "origin", "content") == [
        ("planting", "When to plant what", "User", "Plant tulips in autumn.")]
    assert _of(cursor, "profile", home, work, "name", "model") == [("gardener", "fast")]
    [hooks] = cursor.hook_rows(home, work)
    assert hooks["fields"]["label"] == "2 hooks on 2 events"
    assert hooks["fields"]["values"]["hooks.beforeShellExecution"]["records"] == [
        {"source": "Project", "type": "command", "matcher": "rm", "mark": "./check.sh"}]
    [permissions] = cursor.permission_rows(home, work)
    assert {key: reading["value"] for key, reading in permissions["fields"]["values"].items()} == {
        "terminalAllowlist": ["git status", "ls"], "autoRun.block_instructions": ["Never push."]}


def test_a_home_without_cursor_files_has_empty_pages(cursor, tmp_path):
    home, work = tmp_path / "home", tmp_path / "work"
    home.mkdir()
    work.mkdir()
    for folder in (None, work):
        assert not any(cursor.listed(FILES, kind, home, folder) for kind in FILES)
        assert cursor.hook_rows(home, folder) == cursor.permission_rows(home, folder) == []
    assert not any(home.iterdir()) and not any(work.iterdir())


def test_a_rule_says_how_it_applies(cursor):
    assert [cursor.applies(fields) for fields in ({"alwaysApply": True, "globs": "*.ts"}, {"globs": ["*.ts"]}, {"description": "Beds"}, {})] == [
        "Always Apply", "Apply to Specific Files", "Apply Intelligently", "Apply Manually"]


def test_the_projects_own_wins_and_links_and_broken_files_are_left_out(cursor, places, tmp_path):
    home, work = places
    _write(work / ".claude/agents/gardener.md", "---\nname: gardener\n---\nThe project's.\n")
    _write(work / ".cursor/rules/old.md", "Cursor doesn't read this one.\n")
    _write(work / ".cursor/rules/broken.mdc", "---\n: [\n---\nStill a rule.\n")
    secret = _write(tmp_path / "outside/SKILL.md", "---\nname: secret\n---\n")
    (work / ".cursor/skills").mkdir()
    (work / ".cursor/skills/linked").symlink_to(secret.parent)
    (home / ".cursor/plugins/local/linked").symlink_to(secret.parent)
    (home / ".cursor/agents/linked.md").symlink_to(secret)
    _write(home / ".cursor/hooks.json", "{ not json")
    assert _of(cursor, "profile", home, work, "name", "origin", "model") == [("gardener", "Project", "inherit")]
    assert [name for name, in _of(cursor, "memorySource", home, work, "fileName")] == ["AGENTS.md", "beds.mdc", "broken.mdc", "garden/seeds.mdc"]
    assert len(_of(cursor, "agentSkill", home, work, "name")) == len(_of(cursor, "plugin", home, work, "name")) == 1
    assert list(cursor.hook_rows(home, work)[0]["fields"]["values"]) == ["hooks.beforeShellExecution"]


def _row(cursor, home, work, ident):
    return next(row["fields"] for row in cursor.settings_rows(home, work) if row["id"] == f"cursor~{ident}")


def _change(cursor, home, work, ident, **changes):
    named = {key.replace("__", "."): value for key, value in changes.items()}
    return cursor.settings_update(home, work, {"operation": "update", "target": f"cursor~{ident}", "arguments": {
        "changes": named, "revision": _row(cursor, home, work, ident)["revision"]}})


#: As Cursor writes it, with what Fire has no row for.
CONFIG = ('{\n  "permissions": {\n    "allow": [\n      "Shell(ls)"\n    ],\n    "deny": []\n  },\n  "version": 1,\n'
          '  "model": {"modelId": "x"},\n  "authInfo": {"email": "someone"},\n  "editor": {\n    "vimMode": false\n  }\n}')


def test_a_setting_changes_its_own_value_and_not_another_byte(cursor, places):
    home, work = places
    path = _write(home / ".cursor/cli-config.json", CONFIG)
    _change(cursor, home, work, "user", editor__vimMode=True)
    assert path.read_text() == CONFIG.replace('"vimMode": false', '"vimMode": true')
    _change(cursor, home, work, "user", editor__vimMode=False)
    assert path.read_text() == CONFIG
    _change(cursor, home, work, "user", hints=False)
    _change(cursor, home, work, "user", hints=None)
    assert path.read_text() == CONFIG
    assert "someone" not in json.dumps(cursor.settings_rows(home, work)), "what Fire has no row for stays in the file"
    assert [entry.name for entry in path.parent.iterdir() if "lock" in entry.name or entry.name.startswith(".settings")] == []


def test_a_setting_cursor_does_not_document_is_shown_and_never_written(cursor, places):
    home, work = places
    assert "steering" not in _row(cursor, home, work, "user")["values"]
    path = _write(home / ".cursor/cli-config.json", '{"steering": true}')
    assert _row(cursor, home, work, "user")["values"]["steering"] == {"state": "read-only", "stored": True, "value": True}
    with pytest.raises(RpcError):
        _change(cursor, home, work, "user", steering=False)
    assert path.read_text() == '{"steering": true}'


def test_a_projects_file_holds_both_lists_or_cursor_would_not_start_there(cursor, places):
    home, work = places
    project, path = f"project:{work}", work / ".cursor/cli.json"
    assert set(_row(cursor, home, work, project)["values"]) == {"permissions.allow", "permissions.deny"}
    _change(cursor, home, work, project, permissions__deny=["Shell(rm)"])
    assert json.loads(path.read_text()) == {"permissions": {"allow": [], "deny": ["Shell(rm)"]}}
    _change(cursor, home, work, project, permissions__deny=None)
    assert json.loads(path.read_text()) == {"permissions": {"allow": [], "deny": []}}
    with pytest.raises(RpcError):
        _change(cursor, home, work, project, hints=False)


def test_a_projects_file_that_points_out_of_it_is_not_written(cursor, places, tmp_path):
    home, work = places
    other = _write(tmp_path / "outside/cli.json", "{}")
    (work / ".cursor/cli.json").symlink_to(other)
    assert _row(cursor, home, work, f"project:{work}")["access"] == "read-only"
    with pytest.raises(RpcError):
        _change(cursor, home, work, f"project:{work}", permissions__deny=["Shell(rm)"])
    assert other.read_text() == "{}"


def test_a_broken_or_changed_file_is_left_as_it_is(cursor, places):
    home, work = places
    path = _write(home / ".cursor/cli-config.json", CONFIG)
    old = _row(cursor, home, work, "user")["revision"]
    for text in ("{ broken", CONFIG.replace("1", "2")):
        path.write_text(text)
        with pytest.raises(RpcError):
            cursor.settings_update(home, work, {"operation": "update", "target": "cursor~user",
                                                "arguments": {"changes": {"hints": False}, "revision": old}})
        assert path.read_text() == text


def test_its_settings_are_where_cursor_was_told_to_keep_them(cursor, places, monkeypatch, tmp_path):
    home, work = places
    monkeypatch.setenv("XDG_CONFIG_HOME", str(tmp_path / "xdg"))
    assert cursor.config_folder(home) == tmp_path / "xdg/cursor"
    monkeypatch.setenv("CURSOR_CONFIG_DIR", str(tmp_path / "own"))
    _change(cursor, home, work, "user", hints=False)
    assert json.loads((tmp_path / "own/cli-config.json").read_text()) == {"hints": False}


def test_two_hundred_skills_are_read_at_once_and_only_when_asked(cursor, places):
    import time

    home, work = places
    for number in range(200):
        _write(home / f".cursor/skills/skill-{number}/SKILL.md", f"---\nname: skill-{number}\ndescription: One\n---\n" + "text\n" * 200)
    began = time.perf_counter()
    assert len(_of(cursor, "agentSkill", home, work, "name")) == 201
    assert time.perf_counter() - began < 2


# ── Grok Build itself: what `grok inspect --json` (2.0.25) says, and its config.toml ──


@pytest.fixture
def said(grok, tmp_path):
    home, work = tmp_path / "home", tmp_path / "work"

    def at(root, name, text=""):
        return str(_write(root / name, text))

    off = {"vendor": "cursor", "compatibilityStatus": "disabled"}
    return {
        "projectTrusted": True,
        "projectInstructions": [
            {"path": at(work, "AGENTS.md", "Be kind.").replace("AGENTS", "Agents"), "scope": "project", "fileType": "agents_md"},
            {"path": at(work, ".grok/rules/beds/r1.md"), "scope": "project", "fileType": "rules"},
            {"path": at(work, ".cursor/rules/beds.mdc", "---\ndescription: Beds\n---\n"), "scope": "project", "fileType": "rules",
             "vendor": "cursor", "compatibilityStatus": "enabled"},
            {"path": at(work, ".cursor/rules/off.mdc"), "scope": "project", "fileType": "rules", **off}],
        "permissions": {"sources": [
            at(work, ".grok/config.toml", '[permission]\ndeny = ["Bash(rm *)"]\nrules = [{ action = "ask", tool = "edit" }, { action = "deny", tool = "bash", pattern = "sudo *" }]\n') + " (config)",
            at(home, ".claude/settings.json", '{"permissions": {"allow": ["Read", 3], "defaultMode": "auto"}}') + " (settings)",
            at(home, ".grok/broken.toml", "[") + " (config)", "campaign spring"]},
        "hooks": [
            {"event": "pre_tool_use", "hookType": "command", "target": "echo p", "matcher": "Bash", "source": {"type": "project", "path": "x"}},
            {"event": "stop", "hookType": "http", "target": "http://127.0.0.1/", "matcher": None, "source": {"type": "user", "path": "y"}}],
        "hookLoadErrors": ["hook hooks:stop[0] in ~/.cursor/hooks.json: this Cursor hook won't run"],
        "skills": [
            {"name": "dig", "description": "Digs", "source": {"type": "plugin", "plugin_name": "garden", "path": at(home, "p/skills/dig/SKILL.md", "---\nname: dig\n---\nDig.\n")}},
            {"name": "old", "source": {"type": "user", "path": "z"}, **off}],
        "agents": [
            {"name": "plan", "description": "Plans", "source": {"type": "builtin"}},
            {"name": "gardener", "description": "Beds", "source": {"type": "user", "path": at(home, ".grok/agents/g.md", "---\nmodel: fast\n---\n")}}],
        "plugins": [
            {"name": "garden", "scope": "user", "enabled": True, "trusted": True, "path": str(home / "p")},
            {"name": "shed", "scope": "project", "enabled": False, "trusted": True, "path": str(work / "shed")}]}


def test_each_page_has_what_grok_build_says_it_uses(grok, said, tmp_path):
    work = tmp_path / "work"
    _write(tmp_path / "home/p/plugin.json", json.dumps({"name": "garden", "version": "1.2.0"}))

    def of(kind, *fields):
        return [tuple(row["fields"].get(field) for field in fields) for row in grok.rows(said, kind, work)]

    assert of("memorySource", "fileName", "origin") == [
        ("AGENTS.md", "Always Apply"), ("beds/r1.md", "Always Apply"), ("beds.mdc", "Apply Intelligently")]
    assert of("agentSkill", "name", "origin", "content") == [("dig", "Plugin", "Dig.")]
    assert of("profile", "name", "origin", "model") == [("plan", "Built-in", "inherit"), ("gardener", "User", "fast")]
    assert of("plugin", "name", "version", "error") == [("garden", "1.2.0", None), ("shed", None, "Turned off.")]
    [(label, values)] = of("hookScope", "label", "values")
    assert label == "2 hooks on 2 events"
    assert values["hooks.PreToolUse"]["records"] == [{"source": "Project", "type": "command", "matcher": "Bash", "mark": "echo p"}]
    assert "won't run" in values["hooks.notRun"]["records"][0]["mark"]
    assert {label: {key: reading["value"] for key, reading in values.items()} for label, values in of("permissionScope", "label", "values")} == {
        ".grok/config.toml": {"permission.deny": ["Bash(rm *)", "bash(sudo *)"], "permission.ask": ["edit"]},
        "~/.claude/settings.json": {"permission.allow": ["Read"]}}


def test_every_event_and_rule_it_names_has_a_place_on_its_page(grok, said, tmp_path):
    from fire_engine.settings_files import DESCRIPTIONS

    for kind, page in (("hookScope", "hooks"), ("permissionScope", "permissions")):
        spec = json.loads((DESCRIPTIONS / f"cursor/{page}.json").read_text(encoding="utf-8"))
        places = {field["id"] for group in spec["groups"] for field in group["fields"]}
        assert all(set(row["fields"]["values"]) <= places for row in grok.rows(said, kind, tmp_path / "work"))


def test_a_list_it_does_not_give_is_an_empty_page(grok, tmp_path):
    for said in ({}, {"skills": None, "hooks": "x", "permissions": None, "agents": [1]}):
        assert not any(grok.rows(said, kind, tmp_path) for kind in grok.READERS)


TOML = '# mine\n[ui]\npermission_mode = "auto" # quick\n\n[model.own]\napi_key = "secret"\n'


def test_a_setting_of_grok_build_changes_its_own_value_and_not_another_byte(grok, tmp_path):
    home, work = tmp_path / "home", tmp_path / "work"
    path = _write(home / ".grok/config.toml", TOML)
    _change(grok, home, work, "user", ui__permission_mode="ask")
    assert path.read_text() == TOML.replace('"auto"', '"ask"')
    _change(grok, home, work, "user", ui__permission_mode="auto")
    _change(grok, home, work, "user", keys__vim="nav")
    assert path.read_text() == TOML + '\n[keys]\nvim = "nav"\n'
    assert "secret" not in json.dumps(grok.settings_rows(home, work)), "what Fire has no row for stays in the file"
    values = _row(grok, home, work, "user")["values"]
    assert "editor.vimMode" not in values and values["subagents.enabled"]["state"] == "unset"
    _change(grok, home, work, f"project:{work}", permission__deny=["Bash(rm *)"])
    assert (work / ".grok/config.toml").read_text() == '[permission]\ndeny = ["Bash(rm *)"]\n'
    assert set(_row(grok, home, work, f"project:{work}")["values"]) == set(grok.RULES)


def test_what_an_administrator_set_cannot_be_changed(grok, tmp_path):
    home, work = tmp_path / "home", tmp_path / "work"
    path = _write(home / ".grok/config.toml", TOML)
    _write(tmp_path / "etc/requirements.toml", '[ui]\npermission_mode = "ask"\n')
    _write(home / ".grok/managed_config.toml", '[ui]\npermission_mode = "auto"\n[subagents]\nenabled = false\n')
    values = _row(grok, home, work, "user")["values"]
    assert values["ui.permission_mode"] == {"state": "managed", "stored": True, "value": "ask", "source": "Administrator"}
    assert values["subagents.enabled"] == {"state": "unset", "value": False, "source": "Organization"}
    with pytest.raises(RpcError):
        _change(grok, home, work, "user", ui__permission_mode="always-approve")
    assert path.read_text() == TOML


def test_a_config_that_cannot_be_read_is_left_as_it_is(grok, tmp_path):
    home, work = tmp_path / "home", tmp_path / "work"
    path = _write(home / ".grok/config.toml", "[ui\n")
    assert _row(grok, home, work, "user")["values"]["keys.vim"] == {"state": "unavailable"}
    with pytest.raises(RpcError):
        _change(grok, home, work, "user", keys__vim="nav")
    assert path.read_text() == "[ui\n"


def test_grok_build_keeps_its_settings_where_it_was_told_to(grok, monkeypatch, tmp_path):
    monkeypatch.setenv("GROK_HOME", str(tmp_path / "own"))
    _change(grok, tmp_path / "home", None, "user", ui__show_thinking_blocks=False)
    assert (tmp_path / "own/config.toml").read_text() == "[ui]\nshow_thinking_blocks = false\n"


@pytest.mark.parametrize("program", ["grok", "cursor-agent"])
def test_the_settings_page_has_the_groups_of_the_program_that_is_here(grok, cursor, program):
    from test_world_routes import REGISTRY, world_check

    form = form_of({"grok": grok, "cursor-agent": cursor}[program].SETTINGS)
    world_check.validator(REGISTRY, "world.schema.json#/$defs/SettingsForm/properties/groups").validate(form["groups"])
    labels = [page["label"] for page in form["pages"]]
    assert labels == {"grok": ["General", "Permissions", "Cursor\u2019s files"],
                      "cursor-agent": ["General", "Editor", "Permissions", "Attribution"]}[program], "each once"


@pytest.mark.parametrize(("said", "place"), [
    ({"kind": "planUsage", "period": "weekly", "usedPercent": 25.0, "resetsAtMs": 1800000000000}, "weekly"),
    ({"kind": "planUsage", "period": "monthly", "usedPercent": 25.0, "resetsAtMs": None}, "monthly"),
    ({"kind": "planUsage", "period": None, "usedPercent": 25.0, "resetsAtMs": 1800000000000}, "buckets"),
    ({"kind": "planUsage", "period": None, "usedPercent": None}, None),
    ({"kind": "managedByTeam"}, None), ({"kind": "noBillingData"}, None), (None, None)])
def test_its_plans_share_is_a_weeks_or_a_months_only_when_it_says_so(grok, said, place):
    import grok_usage
    found = grok_usage.plan_limits(said)
    if place is None:
        assert found is None
        return
    window = found[place][0] if place == "buckets" else found[place]
    assert found["provider"] == "grok" and window["usedPercent"] == 25.0
    assert {key for key in ("weekly", "monthly", "buckets") if found.get(key)} == {place}
