"""Native Claude Code inventories with a disposable profile."""
from pathlib import Path

CONNECTION = Path(__file__).resolve().parents[1] / "connections" / "claude-code"


def test_background_agents_use_native_buckets_and_ignore_terminal_sessions(monkeypatch):
    monkeypatch.syspath_prepend(str(CONNECTION))
    from claude_sections import background_agent_groups

    rows = dict(background_agent_groups([
        {"kind": "interactive", "state": "working"},
        {"kind": "background", "id": "abc", "state": "working", "status": "waiting",
         "waitingFor": "input needed", "title": "Survey tide pools", "cwd": "/scratch"},
        {"kind": "background", "id": "xyz", "state": "done", "title": "Review the map"},
    ]))
    assert list(rows) == ["blocked", "done"]
    assert rows["blocked"]["items"][0]["waitingFor"] == "input needed"
    assert rows["done"]["items"][0]["name"] == "Review the map"


def test_tasks_keep_the_native_task_state_and_separate_tool_id(monkeypatch):
    monkeypatch.syspath_prepend(str(CONNECTION))
    from claude_sections import task_view

    result = task_view("claude-code~talk", {
        "task1": {"title": "Review the map", "state": "done", "outcome": "failed",
                  "startedAt": 1000, "lastMessage": "No chart found.", "raw": {"toolUseId": "tool_1"}},
        "task2": {"title": "Check the tide table", "state": "unverifiable"},
    })
    assert [task["status"] for task in result["tasks"]] == ["failed", "unverifiable"]
    assert result["tasks"][0]["id"] == "task1"
    assert result["tasks"][0]["summary"] == "No chart found."


def test_diff_compares_the_worktree_against_head_and_does_not_follow_symlinks(tmp_path, monkeypatch):
    import subprocess

    monkeypatch.syspath_prepend(str(CONNECTION))
    from claude_sections import changes, file_diff

    repo = tmp_path / "repo"
    repo.mkdir()
    subprocess.run(["git", "init", "-q", str(repo)], check=True)
    note = repo / "map notes.md"
    note.write_text("North\n")
    subprocess.run(["git", "-C", str(repo), "add", "."], check=True)
    subprocess.run(["git", "-C", str(repo), "-c", "user.name=Scratch", "-c", "user.email=proof@example.test",
                    "commit", "-qm", "Base"], check=True)
    note.write_text("South\nWest\n")
    assert changes(repo) == [{"path": note.name, "area": "unstaged", "status": "modified", "added": 2, "removed": 1}]
    assert file_diff(repo, note.name) == {"kind": "text", "originalContent": "North\n", "modifiedContent": "South\nWest\n"}
    note.unlink()
    note.symlink_to(tmp_path / "outside")
    assert file_diff(repo, note.name)["kind"] == "unavailable"
    assert file_diff(repo, "../outside")["kind"] == "unavailable"


def test_checkpoints_omit_tool_results_and_label_prompts_without_a_backup(monkeypatch):
    monkeypatch.syspath_prepend(str(CONNECTION))
    from claude_sections import checkpoints

    rows = dict(checkpoints([
        {"type": "user", "uuid": "first", "message": {"content": "Survey the shoreline."}},
        {"type": "user", "uuid": "tool", "message": {"content": [{"type": "tool_result", "content": "Omit this."}]}},
        {"type": "file-history-snapshot", "snapshot": {"messageId": "first",
         "trackedFileBackups": {"map.md": {"backupFileName": "abc", "version": 1}}}},
        {"type": "user", "uuid": "next", "message": {"content": "Check the tide table."}},
    ]))
    assert list(rows) == ["first", "next"]
    assert rows["first"]["files"] == ["map.md"]
    assert rows["next"]["group"] == "No code restore"


def test_agent_and_skill_scopes_preserve_their_native_priority(tmp_path, monkeypatch):
    monkeypatch.syspath_prepend(str(CONNECTION))
    from claude_sections import agent_definitions, skill_definitions

    config, project = tmp_path / "user", tmp_path / "project"
    for root, scope in ((config, "personal"), (project / ".claude", "project")):
        agent = root / "agents/map-reader.md"
        agent.parent.mkdir(parents=True)
        agent.write_text(f"---\nname: map-reader\ndescription: {scope}\nmodel: haiku\ntools: [Read, Grep]\n---\nRead the map.\n")
        skill = root / "skills/field-notes/SKILL.md"
        skill.parent.mkdir(parents=True)
        skill.write_text(f"---\nname: field-notes\ndescription: {scope}\n---\nPrivate body")
    agent = dict(agent_definitions(config, project, {}))["map-reader"]
    assert agent["description"] == "project"
    assert agent["prompt"] == "Read the map."
    assert agent["tools"] == "Read, Grep"
    skill = dict(skill_definitions(config, project, {}))["field-notes"]
    assert skill["description"] == "personal"
    assert "Private body" not in str(skill)


def test_memory_sources_include_rules_and_do_not_follow_symlinks(tmp_path, monkeypatch):
    monkeypatch.syspath_prepend(str(CONNECTION))
    from claude_sections import memory_files

    config, project = tmp_path / "user", tmp_path / "project"
    config.mkdir()
    rules = project / ".claude/rules"
    rules.mkdir(parents=True)
    (project / "CLAUDE.md").write_text("Project rules")
    (config / "CLAUDE.md").write_text("Personal rules")
    (rules / "maps.md").write_text("Use compass directions")
    (rules / "outside.md").symlink_to(config / "CLAUDE.md")
    assert [(path.name, source) for path, source in memory_files(config, project, project)] == [
        ("CLAUDE.md", "User instructions"), ("CLAUDE.md", "Project instructions"), ("maps.md", "Project rules")
    ]


def test_hooks_show_native_count_order_and_labels_without_unrelated_config(tmp_path, monkeypatch):
    monkeypatch.syspath_prepend(str(CONNECTION))
    from claude_sections import hook_scope, settings_scopes

    config = tmp_path / "claude"
    config.mkdir()
    project = tmp_path / "repo"
    (project / ".claude").mkdir(parents=True)
    (config / "settings.json").write_text('{"showTurnDuration":false,"env":{"ANTHROPIC_API_KEY":"secret"},'
        '"hooks":{"PreToolUse":[{"matcher":"Read","hooks":[{"type":"command","command":"/usr/bin/true"}]}]}}')
    (project / ".claude/settings.json").write_text(
        '{"hooks":{"PreToolUse":[{"matcher":"Grep","hooks":[{"type":"command","command":"printf example"}]}]}}')
    settings = dict(settings_scopes(config, project))["user"]["values"]
    hooks = hook_scope(config, project)
    assert settings["showTurnDuration"]["value"] is False
    assert hooks["label"] == "2 hooks on 1 event"
    assert hooks["values"]["hooks.PreToolUse"]["records"] == [
        {"source": "User", "mark": "/usr/bin/true", "matcher": "Read", "type": "command"},
        {"source": "Project", "mark": "printf example", "matcher": "Grep", "type": "command"},
    ]
    assert "secret" not in str((settings, hooks))


def test_running_hook_inventory_preserves_native_order_and_display_text(tmp_path, monkeypatch):
    monkeypatch.syspath_prepend(str(CONNECTION))
    from claude_sections import hook_scope

    runtime = {"hooks": [
        {"event": "PreToolUse", "source": "userSettings", "sourceLabel": "User settings (~/.claude/settings.json)", "matcher": "Read",
         "type": "command", "displayText": "Read audit", "commandText": "/usr/bin/true",
         "editable": {"config": {"ignored": "private"}}},
        {"event": "PreToolUse", "source": "pluginHook", "sourceLabel": "Plugin: trail-notes",
         "type": "command", "commandText": "true"},
    ], "policy": {"allDisabled": False}}
    hooks = hook_scope(tmp_path, None, runtime)
    assert hooks["label"] == "2 hooks on 1 event"
    assert hooks["values"]["hooks.PreToolUse"]["records"] == [
        {"source": "User", "mark": "/usr/bin/true", "matcher": "Read", "type": "command"},
        {"source": "Plugin: trail-notes", "mark": "true", "matcher": "", "type": "command"},
    ]
    assert "private" not in str(hooks)
    assert list(hooks["values"]) == ["hooks.PreToolUse"]


def test_mcp_uses_observed_status_and_omits_connection_material(tmp_path, monkeypatch):
    monkeypatch.syspath_prepend(str(CONNECTION))
    from claude_sections import mcp_servers

    project = tmp_path / "project"
    project.mkdir()
    (project / ".mcp.json").write_text('{"mcpServers":{"maps":{"type":"http","url":"secret"}}}')
    rows = dict(mcp_servers(tmp_path, project, [
        {"name": "maps", "status": "connected", "scope": "project",
         "config": {"type": "http", "url": "secret"}, "tools": [{"name": "get_map"}]},
    ]))
    assert rows["maps"]["status"] == "Connected"
    assert rows["maps"]["tools"] == "get_map"
    assert "secret" not in str(rows)


def test_plugins_keep_native_ids_scopes_and_group_order(monkeypatch):
    monkeypatch.syspath_prepend(str(CONNECTION))
    from claude_sections import plugin_rows

    rows = dict(plugin_rows({"installed": [{"id": "maps@sample", "scope": "user",
        "version": "1.0", "enabled": False}], "available": [{"pluginId": "maps@sample",
        "name": "maps", "marketplaceName": "sample", "description": "Read maps.", "installCount": 42}]},
        [{"name": "sample", "source": "directory", "path": "/scratch/plugins"}]))
    assert [row["group"] for row in rows.values()] == ["Discover", "Installed", "Marketplaces"]
    assert rows["discover:maps@sample"]["installCount"] == 42
    assert rows["installed:user:maps@sample"]["status"] == "Disabled"
    assert rows["installed:user:maps@sample"]["description"] == "Read maps."


def test_native_usage_deduplicates_streamed_messages_and_shows_rate_window_separately(monkeypatch):
    monkeypatch.syspath_prepend(str(CONNECTION))
    from claude_sections import usage_rows

    assistant = {"type": "assistant", "message": {"id": "message-1", "model": "haiku",
                 "usage": {"input_tokens": 100, "output_tokens": 3}}}
    rows = dict(usage_rows("claude-code~talk", [assistant, assistant], {},
                           {"five_hour": {"usedPercent": 25, "resetDescription": "13:00"}}))
    assert rows["session"]["metrics"] == [{"id": "inputTokens", "name": "Input tokens", "value": 100},
                                          {"id": "outputTokens", "name": "Output tokens", "value": 3}]
    assert rows["five_hour"]["metrics"][0]["value"] == 25


def test_schedules_only_report_the_project_store_and_do_not_guess_next_run(tmp_path, monkeypatch):
    monkeypatch.syspath_prepend(str(CONNECTION))
    from claude_sections import scheduled_tasks

    (tmp_path / ".claude").mkdir()
    (tmp_path / ".claude/scheduled_tasks.json").write_text('{"tasks":[{"id":"deadbeef","cron":"0 9 * * *",'
                   '"prompt":"Check tide.","recurring":true}]}')
    row = dict(scheduled_tasks(tmp_path))["deadbeef"]
    assert row["schedule"] == "0 9 * * *"
    assert row["scheduleLabel"] == "Recurring"
    assert row["scheduleDescription"] == "Every day at 9:00 AM"
    assert row["providerId"] == "deadbeef"
    assert "nextRunAt" not in row


def test_local_settings_show_defaults_and_the_winning_saved_source(tmp_path, monkeypatch):
    monkeypatch.syspath_prepend(str(CONNECTION))
    from claude_sections import settings_scopes

    config = tmp_path / "user"
    folder = tmp_path / "project"
    config.mkdir()
    (folder / ".claude").mkdir(parents=True)
    (config / "settings.json").write_text('{"showTurnDuration":true}')
    (folder / ".claude/settings.local.json").write_text('{"showTurnDuration":false}')
    scopes = dict(settings_scopes(config, folder))
    observed = scopes["local-settings"]["values"]
    assert observed["idleCompaction"]["value"] is True
    assert observed["showTurnDuration"] == {"state": "set", "value": False, "source": "Project local settings"}
    assert "idleCompaction" not in scopes["user"]["values"]


def test_diff_includes_untracked_text_as_an_addition(tmp_path, monkeypatch):
    import subprocess

    monkeypatch.syspath_prepend(str(CONNECTION))
    from claude_sections import changes, file_diff

    subprocess.run(["git", "init", "-q", str(tmp_path)], check=True)
    subprocess.run(["git", "-C", str(tmp_path), "-c", "user.name=Proof", "-c", "user.email=proof@example.test",
                    "commit", "--allow-empty", "-qm", "Base"], check=True)
    (tmp_path / "new map.md").write_text("North\n")
    assert changes(tmp_path) == [{"path": "new map.md", "area": "untracked", "status": "untracked", "added": 1, "removed": 0}]
    assert file_diff(tmp_path, "new map.md")["modifiedContent"] == "North\n"
