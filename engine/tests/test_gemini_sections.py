"""Native Gemini panel projections using disposable profiles."""
from pathlib import Path

CONNECTION = Path(__file__).resolve().parents[1] / "connections" / "gemini-cli"


def test_skill_inventory_prefers_trusted_workspace_and_omits_body(tmp_path, monkeypatch):
    monkeypatch.syspath_prepend(str(CONNECTION))
    from gemini_sections import skills
    from store import Store

    config = tmp_path / "profile/.gemini"
    workspace = tmp_path / "workspace"
    for folder, location in ((config, "User"), (workspace / ".gemini", "Workspace")):
        skill = folder / "skills/map-notes/SKILL.md"
        skill.parent.mkdir(parents=True)
        skill.write_text(f"---\nname: map-notes\ndescription: {location} map notes\n---\nPrivate skill instructions.")
    (config / "settings.json").write_text('{"security":{"folderTrust":{"enabled":false}},"skills":{"disabled":["map-notes"]}}')
    rows = dict(skills(Store(config), workspace, tmp_path / "bundle", tmp_path / "home"))
    assert rows["map-notes"]["description"] == "Workspace map notes"
    assert rows["map-notes"]["group"] == "Disabled Skills"
    assert "Private skill instructions" not in str(rows)


def test_model_inventory_preserves_recorded_model_and_read_only_scope(monkeypatch):
    monkeypatch.syspath_prepend(str(CONNECTION))
    from gemini_sections import model_choices

    offered = [{"id": "auto", "name": "Auto"}, {"id": "flash", "name": "Flash"}]
    rows = dict(model_choices(offered, "saved-model", "gemini~native-1", False))
    assert [row["name"] for row in rows.values()] == ["Auto", "Flash", "saved-model"]
    assert rows["saved-model"]["current"]
    assert all(not row["editable"] for row in rows.values())
    assert dict(model_choices(offered, "auto", "gemini~hosted-1", True))["flash"]["editable"]


def test_model_inventory_preserves_geminis_auto_explanation(monkeypatch):
    from fire_engine.acp_home import read_models

    monkeypatch.syspath_prepend(str(CONNECTION))
    from gemini_sections import model_choices

    explanation = "Let Gemini CLI decide the best model for the task: gemini-3.1-pro-preview, gemini-3.8-flash"
    raw = [
        {"modelId": "auto", "name": "Auto", "description": explanation},
        {"modelId": "gemini-3-flash-preview"},
        {"modelId": "gemini-2.5-pro"},
        {"modelId": "gemini-3.8-flash"},
        {"modelId": "gemini-3.5-flash-lite"},
    ]
    sources = [
        {"models": {"availableModels": raw, "currentModelId": "auto"}},
        {"configOptions": [{"id": "model", "category": "model", "currentValue": "auto",
                            "options": [{"options": [{**entry, "value": entry["modelId"]} for entry in raw]}]}]},
    ]
    for source in sources:
        offered, current, _ = read_models(source)
        rows = dict(model_choices(offered, current, "gemini~hosted-1", True))
        assert rows["auto"]["group"] == "Auto"
        assert rows["auto"]["description"] == explanation
        assert rows["auto"]["current"] and not rows["auto"]["editable"]
        assert rows["gemini-3.8-flash"]["group"] == "Manual"
        assert rows["gemini-3.8-flash"]["editable"]
        assert list(rows) == ["auto", "gemini-3-flash-preview", "gemini-2.5-pro",
                              "gemini-3.5-flash-lite", "gemini-3.8-flash"]
    dynamic = [{**entry, "tier": "custom"} for entry in raw]
    dynamic[0]["tier"] = "auto"
    offered, current, _ = read_models({"models": {"availableModels": dynamic, "currentModelId": "auto"}})
    assert [key for key, _ in model_choices(offered, current, None, False)] == [entry["modelId"] for entry in raw]


def test_mcp_inventory_redacts_transport_data_and_shows_saved_disable(tmp_path, monkeypatch):
    monkeypatch.syspath_prepend(str(CONNECTION))
    from gemini_sections import mcp_servers
    from store import Store

    config = tmp_path / ".gemini"
    config.mkdir()
    (config / "settings.json").write_text(
        '{"mcpServers":{"Example":{"httpUrl":"https://secret.invalid/secret","headers":{"Authorization":"secret"}}}}'
    )
    (config / "mcp-server-enablement.json").write_text('{"example":{"enabled":false}}')
    assert dict(mcp_servers(Store(config), tmp_path)) == {
        "Example": {"name": "Example", "origin": "User", "transport": "HTTP", "status": "Disabled"}
    }


def test_hook_summary_groups_events_and_excludes_command_bodies(tmp_path, monkeypatch):
    monkeypatch.syspath_prepend(str(CONNECTION))
    from gemini_sections import hooks
    from store import Store

    config = tmp_path / ".gemini"
    config.mkdir()
    (config / "settings.json").write_text(
        '{"hooks":{"disabled":["audit"],"BeforeTool":[{"matcher":"read_file","hooks":'
        '[{"type":"command","name":"audit","command":"secret-witness"}]}]}}'
    )
    result = hooks(Store(config), tmp_path)
    assert result["hooks.BeforeTool"] == ["audit · User · Disabled"]
    assert "secret-witness" not in str(result)


def test_auth_projection_reads_only_a_native_method(tmp_path, monkeypatch):
    monkeypatch.syspath_prepend(str(CONNECTION))
    from gemini_sections import auth_method

    config = tmp_path / ".gemini"
    config.mkdir()
    file = config / "settings.json"
    file.write_text('{"security":{"auth":{"selectedType":"gemini-api-key","secret":"witness"}}}')
    assert auth_method(config, tmp_path) == "gemini-api-key"
    file.write_text('{"security":{"auth":{"selectedType":"witness"}}}')
    assert auth_method(config, tmp_path) is None


def test_memory_inventory_stops_at_the_native_repository_boundary(tmp_path, monkeypatch):
    monkeypatch.syspath_prepend(str(CONNECTION))
    from gemini_sections import memory_sources

    config = tmp_path / "profile/.gemini"
    project = tmp_path / "repo"
    folder = project / "nested"
    config.mkdir(parents=True)
    folder.mkdir(parents=True)
    (project / ".git").mkdir()
    for root in (config, tmp_path, project, folder):
        (root / "GEMINI.md").write_text(root.name)
    paths = [item[0] for item in memory_sources(config, folder)]
    assert paths == [config / "GEMINI.md", project / "GEMINI.md", folder / "GEMINI.md"]


def test_checkpoint_inventory_distinguishes_rewind_prompts_and_stored_files(tmp_path, monkeypatch):
    monkeypatch.syspath_prepend(str(CONNECTION))
    from gemini_sections import checkpoints

    (tmp_path / "checkpoint-read_file.json").write_text('{"private":"payload"}')
    (tmp_path / "ignored.txt").write_text("ignore")
    rows = dict(checkpoints(tmp_path, [
        {"type":"user", "id":"1", "content":[{"text":"First prompt\nDetails"}]},
        {"type":"gemini", "id":"2", "content":"reply"},
    ]))
    assert list(rows) == ["turn:1", "file:checkpoint-read_file"]
    assert rows["turn:1"]["name"] == "First prompt"
    assert "payload" not in str(rows)


def test_plan_inventory_reads_latest_successful_todos_in_native_order(monkeypatch):
    monkeypatch.syspath_prepend(str(CONNECTION))
    from gemini_sections import planned_tasks

    def call(status, todos):
        return {"type": "gemini", "toolCalls": [{"name": "write_todos", "status": status, "args": {"todos": todos}}]}

    messages = [call("success", [{"description": "Old", "status": "pending"}]),
                call("success", [{"description": "Review map", "status": "in_progress"},
                                 {"description": "Take notes", "status": "pending"}]),
                call("error", [])]
    assert planned_tasks(messages, "plan") == [
        {"id":"mode","name":"Plan Mode","status":"plan"},
        {"id":"todo:0","name":"Review map","status":"in_progress"},
        {"id":"todo:1","name":"Take notes","status":"pending"},
    ]


def test_tool_inventory_only_reports_observed_names_and_counts(monkeypatch):
    monkeypatch.syspath_prepend(str(CONNECTION))
    from gemini_sections import recorded_tools

    saved = [{"type":"gemini","toolCalls":[
        {"id":"1","name":"read_file","args":{"path":"witness"}},
        {"id":"1","name":"read_file","status":"success"},
        {"id":"2","name":"read_file","status":"error"},
    ]}]
    assert list(recorded_tools(saved)) == [("read_file", {"name":"read_file", "calls":2})]


def test_commands_inventory_preserves_protocol_order_and_safe_fields(monkeypatch):
    monkeypatch.syspath_prepend(str(CONNECTION))
    from gemini_sections import advertised_commands

    rows = advertised_commands([
        {"name": "memory", "description": "Manage memory", "unknown": "witness"},
        {"name": "help", "description": "Show help"},
        {"name": "../bad", "description": ""},
        {"name": "memory", "description": "duplicate"},
    ])
    assert rows == {
        "memory": {"name": "/memory", "description": "Manage memory"},
        "help": {"name": "/help", "description": "Show help"},
    }


def test_remember_model_edits_only_native_user_key_and_reads_jsonc(tmp_path, monkeypatch):
    import pytest
    from saint_elmo_kit.host import RpcError

    monkeypatch.syspath_prepend(str(CONNECTION))
    from gemini_settings import remembered_model, save_model

    config = tmp_path / ".gemini"
    assert remembered_model(config) is None
    config.mkdir()
    file = config / "settings.json"
    file.write_text('{\n  // local preference\n  "model": {"maxSessionTurns": 7}, "other": true\n}\n')
    save_model(config, "gemini-3.5-flash-lite")
    assert remembered_model(config) == "gemini-3.5-flash-lite"
    assert '// local preference' in file.read_text() and '"maxSessionTurns": 7' in file.read_text()
    file.write_text('{"unfinished":')
    with pytest.raises(RpcError):
        save_model(config, "auto")
    assert file.read_text() == '{"unfinished":'


def test_remembered_model_is_distinct_from_current_and_offered(monkeypatch):
    monkeypatch.syspath_prepend(str(CONNECTION))
    from gemini_sections import model_choices

    rows = dict(model_choices([{"id": "auto", "name": "Auto"}], "auto", "chat", True, "older"))
    assert rows["auto"]["current"] and not rows["auto"]["remembered"]
    assert rows["older"]["remembered"] and not rows["older"]["current"] and not rows["older"]["editable"]
