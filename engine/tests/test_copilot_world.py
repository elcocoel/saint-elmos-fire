"""Copilot uses Fire's shared chat surface and retains the provider address."""
from fire_engine import world_home
from test_world_routes import AGENT, ENTITY, ORIGIN, served  # noqa: F401


def test_copilot_chat_identity_is_separate_from_the_hosted_address():
    summary = {"title": "Scratch", "status": 1, "_meta": {
        "saint-elmo/agentRef": {"agent": "copilot", "id": "native-session", "transport": "acp"},
        "saint-elmo/tree": {"workspace": "/tmp/scratch"},
    }}
    rows = world_home.chat_entities("copilot", "copilot~hosted", summary, {}, 0)
    by_kind = {row["ref"]["kind"]: row["entity"] for row in rows}
    assert by_kind["chat"]["id"] == "copilot~hosted"
    assert by_kind["chat"]["workspace"] == "copilot~/tmp/scratch"
    assert by_kind["providerConversation"]["nativeId"] == "native-session"
    assert by_kind["providerConversation"]["transport"] == "acp"
    for row in rows:
        ENTITY[row["ref"]["kind"]].validate(row["entity"])


def test_copilot_agent_cannot_write_using_only_the_route_argument(served):
    client, *_ = served
    response = client.post("/api/commands", headers=AGENT, json={
        "operation": "invoke", "action": "chats.stop",
        "arguments": {"conversationId": "copilot~hosted"},
    })
    assert response.json()["code"] == "action_unavailable"


def test_copilot_command_cannot_address_another_home(served):
    client, *_ = served
    response = client.post("/api/commands", headers=ORIGIN, json={
        "operation": "invoke", "action": "chats.rename",
        "target": {"home": "copilot", "kind": "chat", "id": "copilot~hosted"},
        "arguments": {"id": "codex~different", "title": "Denied"},
    })
    assert response.json()["code"] == "invalid_arguments"


def test_sdk_workspace_catalogue_uses_cwd_and_groups_a_checkout_under_git_root():
    import runpy
    from pathlib import Path

    namespace = runpy.run_path(str(Path(__file__).resolve().parents[1] / "connections/copilot/world.py"))
    result = {"sessions": [
        {"sessionId": "native", "isRemote": False, "context": {"cwd": "/tmp/checkout", "gitRoot": "/tmp/repo"}},
        {"sessionId": "remote", "isRemote": True, "context": {"cwd": "/remote/work"}},
    ]}
    rows = namespace["workspace_rows"](result)
    assert rows == [
        {"kind": "project", "id": "copilot-project:/tmp/repo",
         "fields": {"name": "repo", "path": "/tmp/repo", "kind": "git"}},
        {"kind": "workspace", "id": "copilot~/tmp/checkout", "fields": {
            "name": "checkout", "path": "/tmp/checkout", "kind": "cwd", "project": "copilot-project:/tmp/repo"}},
    ]


def test_native_account_and_settings_projection_omits_sensitive_fields():
    import runpy
    from pathlib import Path

    namespace = runpy.run_path(str(Path(__file__).resolve().parents[1] / "connections/copilot/world.py"))
    account = namespace["account_rows"]({"isAuthenticated": True, "authType": "env", "login": "private"})
    settings = namespace["settings_rows"]({"settings": {
        "defaultMode": {"value": "plan"}, "copilotToken": {"value": "private"},
        "defaultPermissionMode": {"value": {"unexpected": "private"}},
    }})
    assert account == [{"kind": "account", "id": "active",
                        "fields": {"provider": "copilot", "active": True, "authMethod": "env"}}]
    assert settings == [{"kind": "appSettings", "id": "effective",
                         "fields": {"scope": "host", "values": {"defaultMode": "plan"}}}]


def test_native_child_start_and_finish_join_without_inventing_a_child_session():
    import runpy
    from pathlib import Path

    namespace = runpy.run_path(str(Path(__file__).resolve().parents[1] / "connections/copilot/world.py"))
    start = {"type": "subagent.started", "agentId": "child", "timestamp": "2026-11-26T14:04:30.274Z",
             "data": {"toolCallId": "call", "agentDisplayName": "Scratch witness", "model": "scratch/gpt-4.1"}}
    end = {**start, "type": "subagent.completed", "timestamp": "2026-11-26T14:04:30.288Z"}
    assert namespace["child_rows"]([start])["child"]["membership"] == "live"
    child = namespace["child_rows"]([start, end])["child"]
    assert child == {"kind": "agent", "state": "done", "membership": "settled", "title": "Scratch witness",
                     "model": "scratch/gpt-4.1", "startedAt": 1795701870274, "settledAt": 1795701870288}


def test_sessions_project_folder_and_native_recency():
    rows = world_home.chat_entities("copilot", "copilot~hosted", {
        "title": "Survey the coast", "status": 1, "modifiedAt": "2026-11-27T00:00:00Z",
        "_meta": {"saint-elmo/tree": {"workspace": "/tmp/shoreline"}},
    }, {}, 0)
    chat = rows[0]["entity"]
    assert chat["launchDirectory"] == "/tmp/shoreline"
    assert chat["updatedAt"] == 1795737600000
    ENTITY["chat"].validate(chat)


def test_tasks_keep_subagent_and_background_shell_separate(tmp_path):
    import runpy
    from pathlib import Path
    tasks = runpy.run_path(str(Path(__file__).resolve().parents[1] / "connections/copilot/timeline.py"))["task_groups"]
    events = [
        {"type": "subagent.started", "data": {"toolCallId": "child", "agentDisplayName": "Read the map", "model": "gpt-4.1"}},
        {"type": "tool.execution_start", "data": {"toolName": "bash", "toolCallId": "shell", "arguments": {"mode": "async", "description": "Index maps"}}},
        {"type": "subagent.failed", "data": {"toolCallId": "child", "error": "Cancelled"}},
        {"type": "tool.execution_start", "data": {"toolName": "bash", "toolCallId": "sync", "arguments": {"description": "Read a file"}}},
    ]
    path = tmp_path / "events.jsonl"
    import json
    path.write_text("".join(json.dumps(event) + "\n" for event in events))
    groups = tasks(path)
    assert [(row["id"], row["status"]) for row in groups[0]] == [("child", "failed")]
    assert [(row["id"], row["status"]) for row in groups[1]] == [("shell", "running")]


def test_copilot_usage_deduplicates_accounting_and_uses_observed_context(tmp_path):
    import json
    import runpy
    from pathlib import Path

    metrics = runpy.run_path(str(Path(__file__).resolve().parents[1] / "connections/copilot/timeline.py"))["read_session_metrics"]
    usage = {"apiCallId": "one", "model": "gpt-4.1", "inputTokens": 30, "outputTokens": 5,
             "maxPromptTokens": 1000, "duration": 10}
    path = tmp_path / "events.jsonl"
    events = [
        {"type": "session.usage_record", "data": {"usage": usage}},
        {"type": "session.usage_record", "data": {"usage": usage}},
        {"type": "session.shutdown", "data": {"currentModel": "gpt-4.1", "currentTokens": 100,
            "systemTokens": 40, "toolDefinitionsTokens": 30, "conversationTokens": 30}},
    ]
    path.write_text("".join(json.dumps(event) + "\n" for event in events))
    models, context, _ = metrics(path)
    assert models["gpt-4.1"]["inputTokens"] == 30
    assert context["maxPromptTokens"] == 1000
    assert context["currentTokens"] == 100


def test_copilot_diff_preserves_head_comparison_and_filters_paths(tmp_path):
    import runpy
    from pathlib import Path
    import subprocess

    diff = runpy.run_path(str(Path(__file__).resolve().parents[1] / "connections/copilot/diff.py"))
    def git(*args):
        subprocess.run(["git", "-C", str(tmp_path), *args], check=True, capture_output=True)
    git("init")
    route = tmp_path / "route.txt"
    route.write_text("Ridge\n")
    git("add", "route.txt")
    git("-c", "user.name=Scratch", "-c", "user.email=scratch@example.invalid", "commit", "-m", "Initial")
    route.write_text("Shoreline\n")
    (tmp_path / "field-notes.txt").write_text("Tide\n")
    (tmp_path / "secret").write_text("Private\n")
    def readable(path):
        return path.name != "secret"
    snapshot = diff["changes"](tmp_path, readable)
    assert [(entry["path"], entry["added"], entry["removed"]) for entry in snapshot["entries"]] == [
        ("route.txt", 1, 1), ("field-notes.txt", 1, 0)]
    assert diff["file_diff"](tmp_path, readable, "route.txt") == {
        "kind": "text", "originalContent": "Ridge\n", "modifiedContent": "Shoreline\n"}
    assert diff["file_diff"](tmp_path, readable, "../secret") is None


def test_custom_agent_and_skill_inventory_keeps_native_sources_and_omits_bodies():
    import runpy
    from pathlib import Path

    native = runpy.run_path(str(Path(__file__).resolve().parents[1] / "connections/copilot/world.py"))
    agent = native["agent_rows"]({"agents": [{"id": "survey", "name": "survey", "description": "Check maps.",
        "source": "project", "path": "/project/survey.agent.md", "prompt": "private"}]})[0]["fields"]
    assert agent == {"name": "survey", "label": "survey", "description": "Check maps.",
                     "origin": "Project", "path": "/project/survey.agent.md"}
    skill = native["skill_rows"]({"skills": [{"name": "shoreline", "description": "Record tides.",
        "enabled": False, "source": "builtin", "path": "/package/SKILL.md", "body": "private"}]})[0]["fields"]
    assert skill["group"] == "Disabled"
    assert skill["builtin"] is True
    assert "body" not in skill


def test_copilot_integrations_expose_status_and_keep_credentials_out():
    import runpy
    from pathlib import Path

    native = runpy.run_path(str(Path(__file__).resolve().parents[1] / "connections/copilot/world.py"))
    mcp = native["mcp_rows"]({"servers": {"maps": {"type": "http", "url": "https://secret",
        "headers": {"Authorization": "private"}, "tools": ["read_map"]}}})[0]["fields"]
    assert mcp == {"name": "maps", "origin": "User", "transport": "HTTP", "status": "Configured", "tools": "read_map"}
    lsp = native["lsp_rows"]({"projectServers": [{"id": "typescript", "disabled": False,
        "fileExtensions": {".ts": "typescript"}, "launchDescription": "secret command"}]})[0]["fields"]
    assert lsp == {"name": "typescript", "origin": "Project", "languages": "typescript (.ts)", "status": "Enabled"}


def test_rail_inventory_kinds_are_accepted_by_the_world_route(served):
    client, *_ = served
    kinds = "sessionTasks,sessionContext,languageServer,executionEnvironment,instructionScope,memoryScope"
    assert client.get("/api/world", headers=ORIGIN, params={"home": "copilot", "kind": kinds}).status_code == 200


def test_copilot_session_census_retains_native_creation_and_location(tmp_path):
    from pathlib import Path
    import runpy

    world = runpy.run_path(str(Path(__file__).resolve().parents[1] / "connections/copilot/world.py"))
    ident = "bf558f21-7a48-43b5-98ed-30e358013756"
    source = tmp_path / "session-state" / ident
    source.mkdir(parents=True)
    (source / "workspace.yaml").write_text("id: " + ident + "\ncwd: /native/project\n"
                                          "created_at: 2026-11-26T14:17:28.177Z\n")
    metadata = world["local_session_metadata"](tmp_path, ident)
    summary = {"title": "Coastal route", "status": 1, "modifiedAt": "2026-11-27T01:00:00Z",
               "_meta": {"saint-elmo/tree": {"workspace": "/fire/fallback"}, "saint-elmo/sessionIndex": metadata}}
    chat = world_home.chat_entities("copilot", "copilot~hosted", summary, {}, 0)[0]["entity"]
    assert chat["launchDirectory"] == "/native/project"
    assert chat["createdAt"] == 1795702648177
    assert chat["updatedAt"] == 1795741200000
    assert chat["sessionSource"] == "local"
    ENTITY["chat"].validate(chat)


def test_usage_activity_counts_only_top_level_cli_messages_and_formats_session(tmp_path):
    from datetime import date
    import json
    import runpy
    from pathlib import Path

    connector = Path(__file__).resolve().parents[1] / "connections/copilot"
    timeline = runpy.run_path(str(connector / "timeline.py"))
    world = runpy.run_path(str(connector / "world.py"))
    journal = tmp_path / "session-state" / "bf558f21-7a48-43b5-98ed-30e358013756" / "events.jsonl"
    journal.parent.mkdir(parents=True)
    at = "2026-11-26T14:17:28.177Z"
    events = [
        {"type": "session.start", "timestamp": at, "data": {"startTime": at}},
        {"type": "user.message", "timestamp": at, "data": {"content": "Hello", "parentAgentTaskId": "top-level-task"}},
        {"type": "user.message", "timestamp": at, "data": {"source": "internal"}},
        {"type": "user.message", "timestamp": at, "data": {"isAutopilotContinuation": True}},
        {"type": "session.shutdown", "timestamp": "2026-11-26T15:18:33.177Z", "data": {"codeChanges": {"linesAdded": 4, "linesRemoved": 2}}},
    ]
    journal.write_text("".join(json.dumps(event) + "\n" for event in events))
    activity = timeline["local_activity"](tmp_path, date(2026, 11, 26))
    assert sum(day["count"] for day in activity) == 1
    assert len(activity) == 180
    _, _, summary = timeline["read_session_metrics"](journal)
    rows = world["usage_metrics"]("copilot~chat", {"gpt-4.1": {"inputTokens": 150, "outputTokens": 25, "cacheReadTokens": 50,
                                                               "duration": 90, "requests": 2}}, summary=summary, activity=activity)
    chat, model, days = (row["fields"] for row in rows)
    counted = [("Total tokens", 175, None), ("Input tokens", 100, None), ("Output tokens", 25, None), ("Cache read", 50, None),
               ("Model time", 90, "ms")]
    read = lambda fields: [(metric["name"], metric["value"], metric.get("unit")) for metric in fields["metrics"]]
    assert read(chat) == [*counted, ("Time open", 3_665_000, "ms"), ("Requests", 2, None), ("Lines added", 4, None), ("Lines removed", 2, None)]
    assert model["title"] == "gpt-4.1" and read(model) == [*counted, ("Requests", 2, None)]
    assert days["activity"][-1] == {"date": "2026-11-26", "count": 1}
    (overview,) = world["usage_reports"](activity)
    assert overview["id"] == "overview" and overview["fields"]["activityUnit"] == "messages"
    assert read(overview["fields"]) == [("Prompts", 1, None), ("Active days", 1, None)]
    assert world["usage_reports"]([{"date": "2026-11-26", "count": 0}]) == []


def test_copilot_plan_limits_take_the_strips_shape():
    import runpy
    from pathlib import Path

    world = runpy.run_path(str(Path(__file__).resolve().parents[1] / "connections/copilot/world.py"))
    quota = {"entitlementRequests": 300, "remainingPercentage": 72.5, "isUnlimitedEntitlement": False, "resetDate": "2027-01-01T00:00:00Z"}
    unlimited = {**quota, "isUnlimitedEntitlement": True}
    found = world["plan_limits"]({"quotaSnapshots": {"premium_interactions": quota, "chat": unlimited}})
    assert (found["provider"], found["name"], found["session"], found["weekly"]) == ("copilot", "GitHub Copilot", None, None)
    assert found["monthly"] == {"usedPercent": 27.5, "windowMinutes": 43200, "resetsAt": 1798761600000, "resetDescription": None}
    several = world["plan_limits"]({"quotaSnapshots": {"premium_interactions": quota, "chat": quota}})
    assert [window["name"] for window in several["buckets"]] == ["Premium requests", "Chat"]
    assert world["plan_limits"]({"quotaSnapshots": {"chat": unlimited}}) is None and world["plan_limits"]({}) is None
