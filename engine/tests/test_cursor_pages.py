"""Cursor's pages: what is read from the files Cursor documents, and that a press changes one value and nothing else."""
from __future__ import annotations

import json
import sys
from pathlib import Path

import pytest

import real_acp_apps
from fire_engine.connections import LIBRARY_DIR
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
def places(tmp_path):
    home, work = tmp_path / "home", tmp_path / "work"
    for root, files in ((home, real_acp_apps.PAGES["cursor"]), (work, real_acp_apps.WORK["cursor"])):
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
