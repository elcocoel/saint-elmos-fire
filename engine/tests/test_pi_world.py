import json
import os
import subprocess
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "connections/pi"))
from pi_world import dialog_options, session_catalog, session_replay, subagent_rows, user_settings, workspace_rows
from fire_engine import world_home
from test_world_routes import AGENT, ORIGIN, served  # noqa: F401


def test_external_catalog_uses_header_id_and_active_branch(tmp_path):
    profile = tmp_path / "sessions"
    profile.mkdir()
    folder = tmp_path / "work"
    folder.mkdir()
    native = "1bd92b67-6212-43a5-b83e-b6c8682a49fe"
    timestamp = "2026-11-26T14:00:00.000Z"
    file = profile / "unrelated-filename.jsonl"

    def message(ident, parent, role, text):
        return {"type": "message", "id": ident, "parentId": parent, "timestamp": timestamp,
                "message": {"role": role, "content": [{"type": "text", "text": text}]}}

    rows = [{"type": "session", "id": native, "version": 3, "cwd": str(folder), "timestamp": timestamp},
            message("u", None, "user", "Prompt"), message("a", "u", "assistant", "Old branch"),
            message("b", "u", "assistant", "Active branch")]
    file.write_text("".join(json.dumps(row) + "\n" for row in rows) + '{"partial":')
    (profile / "link.jsonl").symlink_to(tmp_path / "foreign.jsonl")
    [record] = session_catalog(profile)
    assert (record.id, record.path, record.cwd, record.title) == (native, file, folder, "Prompt")
    [turn] = session_replay(file).turns
    assert turn["id"] == "pi-u"
    assert turn["responseParts"][0]["content"] == "Active branch"
    project, workspace = workspace_rows([folder, folder])
    assert project["kind"] == "project"
    assert workspace["id"] == f"pi~{folder}"
    assert workspace["fields"]["project"] == project["id"]


def test_extension_select_keeps_original_values_and_only_confirms_its_own_id():
    frame = {"id": "dialog-id", "method": "select", "options": ["Do it once", "Any other choice"]}
    options, responses = dialog_options(frame)
    assert [choice["label"] for choice in options] == frame["options"]
    assert responses[options[1]["id"]] == {
        "type": "extension_ui_response", "id": "dialog-id", "value": "Any other choice"}
    assert dialog_options({"id": "notice-id", "method": "notify"}) == ([], {})


@pytest.mark.parametrize("action,arguments", [
    ("chats.start", {"agent": "pi", "worktree": "pi~/tmp/scratch"}),
    ("chats.stop", {"conversationId": "pi~chat"}),
])
def test_pi_world_write_rejects_agent_bearer(served, action, arguments):
    client, *_ = served
    result = client.post("/api/commands", headers=AGENT,
                         json={"operation": "invoke", "action": action, "arguments": arguments}).json()
    assert result["code"] == "action_unavailable"
    assert action in world_home.APPS["pi"].commands


def test_pi_child_uses_result_position_and_keeps_start_time():
    start = {"mode": "parallel", "results": [{"agent": "witness", "status": "running"},
                                               {"agent": "witness", "status": "pending"}]}
    running = subagent_rows("call", start, 101, {})
    assert list(running) == ["call:0", "call:1"]
    assert running["call:1"]["state"] == "waiting"
    settled = subagent_rows("call", {"mode": "parallel", "results": [
        {"agent": "witness", "status": "completed", "model": "local/test"}]}, 103, running)
    assert settled["call:0"] == {"kind": "agent", "title": "witness", "state": "done",
                                 "membership": "settled", "startedAt": 101, "settledAt": 103,
                                 "outcome": "completed", "model": "local/test"}


def test_pi_settings_exclude_credentials_and_package_tokens(tmp_path):
    path = tmp_path / "settings.json"
    path.write_text(json.dumps({"defaultModel": "local", "defaultThinkingLevel": "off",
                                "apiKey": "private", "packages": ["hidden"], "quietStartup": True}))
    assert user_settings(path) == {"defaultModel": "local", "defaultThinkingLevel": "off", "quietStartup": True}


def test_session_tree_retains_sibling_branches_labels_and_active_path(tmp_path):
    from pi_world import session_tree, session_branch

    path = tmp_path / "session.jsonl"
    def message(ident, parent, role, text):
        return {"type": "message", "id": ident, "parentId": parent, "message": {"role": role, "content": text}}

    journal = [
        {"type": "session", "version": 3, "id": "one"},
        message("q", None, "user", "Compare the two trails"),
        message("a", "q", "assistant", "The coast trail"),
        message("b", "q", "assistant", "The ridge trail"),
        {"type": "label", "id": "tag", "parentId": "b", "targetId": "a", "label": "Coast"},
    ]
    path.write_text("".join(json.dumps(row) + "\n" for row in journal) + '{"partial":')
    nodes = session_tree(path)
    assert [(row["entryId"], row["parentEntryId"], row["onActivePath"]) for row in nodes] == [
        ("q", None, True), ("a", "q", False), ("b", "q", True), ("tag", "b", True),
    ]
    assert nodes[1]["label"] == "Coast"
    assert [row["text"] for row in session_branch(nodes, "a")] == ["Compare the two trails", "The coast trail"]
    assert session_branch(nodes, "unlisted") is None


def test_pi_settings_write_requires_user_and_uses_scope(served):
    client, *_ = served
    action = "settings.pi.update"
    result = client.post("/api/commands", headers=AGENT, json={
        "operation": "invoke", "action": action,
        "target": {"home": "pi", "id": "pi~user", "kind": "settingsScope"},
        "arguments": {"changes": {"quietStartup": "header"}, "revision": "old"},
    }).json()
    assert result["code"] == "action_unavailable"
    assert action in world_home.APPS["pi"].commands


def test_pi_session_rows_expose_folder_message_count_and_named_filter():
    stamp = "2026-11-26T14:00:00.000Z"
    summary = {"title": "Coast route", "modifiedAt": stamp, "_meta": {
        "saint-elmo/tree": {"workspace": "/scratch/coast"},
        "saint-elmo/sessionIndex": {"name": "Coast route", "messageCount": 4},
    }}
    row = world_home.chat_entities("pi", "pi~test", summary, {}, 0)[0]["entity"]
    assert row["launchDirectory"] == "/scratch/coast"
    assert row["updatedAt"] == 1795701600000
    assert row["messageCount"] == 4
    assert row["sessionNameState"] == "named"


def test_pi_statistics_and_context_keep_cache_and_window_distinct():
    from pi_world import session_measurements

    stats = {"sessionId": "native-id", "sessionFile": "/scratch/pi.jsonl", "totalMessages": 4,
             "userMessages": 1, "assistantMessages": 2, "toolCalls": 1, "toolResults": 1,
             "tokens": {"input": 25, "output": 8, "cacheRead": 40, "cacheWrite": 5, "total": 78},
             "cost": .012, "contextUsage": {"tokens": None, "contextWindow": 4096, "percent": None}}
    state = {"sessionName": "Coast route", "model": {"provider": "scratch", "id": "local"},
             "thinkingLevel": "off", "autoCompactionEnabled": True}
    usage, context = session_measurements("pi~chat", stats, state,
                                          {"tokensBefore": 3800, "timestamp": "2026-11-26T14:00:00Z"}, "idle")
    by_id = {metric["id"]: metric for row in usage for metric in row["fields"]["metrics"]}
    assert by_id["inputTokens"]["value"] == 25 and by_id["cacheReadTokens"]["value"] == 40
    assert (by_id["cacheShare"]["value"], by_id["cacheShare"]["unit"]) == (57.1, "%")
    assert by_id["tokens"]["value"] == 78 and by_id["cost"]["value"] == .012
    assert by_id["file"]["machineValue"] is True
    context_metrics = {metric["id"]: metric for metric in context["fields"]["metrics"]}
    assert context_metrics["contextWindow"]["value"] == 4096
    assert context_metrics["contextTokens"]["display"] == "Unknown"
    assert context_metrics["last-compaction"]["display"] == "3,800 tokens before compaction"


def test_pi_models_form_lists_the_native_catalogue_without_provider_secrets():
    from pi_world import model_catalog_reading

    reading = model_catalog_reading([
        {"id": "scratch/local-fast", "label": "Fast local model", "apiKey": "secret"},
        {"id": "scratch/local-deep", "label": "Deep local model"},
    ])
    assert [(row["source"], row["mark"], row["matcher"]) for row in reading["records"]] == [
        ("Fast local model", "local-fast", "scratch"), ("Deep local model", "local-deep", "scratch")]
    assert "secret" not in json.dumps(reading)


def test_pi_native_inventory_only_surfaces_allowlisted_resource_metadata():
    from pi_native import project_inventory

    packages = project_inventory("plugin", [
        {"source": "npm:example@1", "scope": "user", "filtered": True,
         "installedPath": "/scratch/example", "unrelated": "secret"}])
    assert packages[0]["fields"]["group"] == "User packages"
    assert packages[0]["fields"]["status"] == "Filtered"
    mcp = project_inventory("mcpServer", [
        {"name": "reference", "scope": "global", "enabled": False, "transport": "stdio",
         "source": "/scratch/mcp.json", "exposure": "codemode", "headers": {"secret": "credential"}}])
    assert mcp[0]["fields"]["status"] == "Disabled"
    assert mcp[0]["fields"]["exposure"] == "codemode"
    assert "secret" not in json.dumps([packages, mcp])


def test_pi_subagent_details_preserve_native_result_order_and_output():
    from pi_world import subagent_details

    native = {"mode": "chain", "results": [
        {"agent": "scout", "agentSource": "user", "status": "completed", "task": "Check the road",
         "model": "scratch/local", "messages": [{"role": "assistant", "content": "The road is open."}]},
        {"agent": "writer", "status": "pending"},
    ]}
    details = subagent_details("session:call", native)
    assert list(details) == ["session:call:0", "session:call:1"]
    assert details["session:call:0"]["summary"] == "Check the road"
    assert details["session:call:0"]["output"] == "The road is open."
    assert details["session:call:1"]["status"] == "pending"


def test_pi_default_model_choice_publishes_both_native_settings():
    from pi_world import model_preference_changes

    models = [{"id": "scratch/model/name", "name": "Local preview"}]
    assert model_preference_changes({"defaultModelRef": "scratch/model/name"}, models) == {
        "defaultProvider": "scratch", "defaultModel": "model/name"}
    assert model_preference_changes({"defaultModelRef": None}, models) == {"defaultProvider": None, "defaultModel": None}
    with pytest.raises(ValueError, match="available model"):
        model_preference_changes({"defaultModelRef": "other/model"}, models)


@pytest.fixture
def pi_bridge():
    import importlib.util

    path = Path(__file__).resolve().parents[1] / "connections/pi/bridge.py"
    spec = importlib.util.spec_from_file_location("pi_bridge_under_test", path)
    bridge = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(bridge)
    return bridge


def test_pi_session_metadata_declares_a_working_directory(tmp_path, pi_bridge):
    from types import SimpleNamespace

    home = object.__new__(pi_bridge.PiHome)
    home.external, home.account_scope = {}, "test"
    chat = SimpleNamespace(vendor_id="native", folder=tmp_path, listed=True)
    assert home.summary_metadata(chat, False)["saint-elmo/tree"] == {
        "workspace": str(tmp_path), "workspaceKind": "cwd"}


def test_listed_pi_session_reports_its_active_branch_model(tmp_path, monkeypatch, pi_bridge):
    import asyncio
    from saint_elmo_kit.host import Host

    monkeypatch.setenv("PI_CODING_AGENT_SESSION_DIR", str(tmp_path))
    host = Host(token="test", server_info={})
    home = pi_bridge.PiHome(host, None, tmp_path / "state.json")
    path = tmp_path / "coast.jsonl"
    timestamp = "2026-11-26T14:00:00Z"
    rows = [
        {"type": "session", "id": "coast", "cwd": str(tmp_path), "timestamp": timestamp},
        {"type": "message", "id": "a", "parentId": None, "message": {
            "role": "assistant", "provider": "scratch", "model": "first"}},
        {"type": "model_change", "id": "b", "parentId": "a", "provider": "scratch", "modelId": "sibling"},
        {"type": "session_info", "id": "c", "parentId": "a", "name": "Coast"},
    ]
    path.write_text("".join(json.dumps(row) + "\n" for row in rows))
    [chats] = home.list_lane(home.primary)
    home.primary.lists = (chats,)
    asyncio.run(chats.refresh())
    chat = home.by_vendor[("", "coast")]
    asyncio.run(home.load(chat))
    state = host.states[chat.channel]
    assert state["interactivity"] == "read-only"
    assert state.get("config", {}).get("values") == {"model": "scratch/first"}
    assert not state["config"]["schema"]["properties"]["model"]["chatMutable"]

    with path.open("a") as journal:
        journal.write(json.dumps({"type": "model_change", "id": "d", "parentId": "c",
                                  "provider": "scratch", "modelId": "next"}) + "\n")
    asyncio.run(home.load(chat))
    assert host.states[chat.channel]["config"]["values"] == {"model": "scratch/next"}


def test_pi_cost_breakdown_retains_the_response_model_and_summary(tmp_path):
    from pi_world import usage_by_model

    path = tmp_path / "usage.jsonl"
    usage = {"input": 7, "output": 2, "cacheRead": 11, "cacheWrite": 1, "cost": {"total": .012}}
    data = [
        {"type": "message", "message": {"role": "assistant", "provider": "router",
         "model": "auto", "responseModel": "local-selected", "usage": usage}},
        {"type": "compaction", "usage": {**usage, "cost": {"total": .007}}},
    ]
    path.write_text("".join(json.dumps(row) + "\n" for row in data))
    counted = {"input": 7, "output": 2, "cache_read": 11, "cache_write": 1}
    assert usage_by_model(path) == [("router/local-selected", {**counted, "cost": .012}), ("Tools/summaries", {**counted, "cost": .007})]


def test_pi_catalog_resolves_parent_journal_to_native_session_identity(tmp_path):
    paths = [tmp_path / name for name in ("renamed.jsonl", "fork.jsonl")]
    for path, ident, parent in zip(paths, ("first", "second"), (None, str(paths[0]))):
        path.write_text(json.dumps({"type": "session", "id": ident, "cwd": str(tmp_path),
                                    "timestamp": "2026-11-26T14:00:00.000Z", "parentSession": parent}) + "\n")
    found = {record.id: record for record in session_catalog(tmp_path)}
    assert found["second"].parent_id == "first"


def test_pi_session_info_marks_paths_and_identifiers_only_when_present():
    from pi_world import session_measurements

    stats = {"sessionId": "full-session-id", "tokens": {"input": 0, "output": 0, "cacheRead": 0, "cacheWrite": 0, "total": 0},
             "totalMessages": 0, "userMessages": 0, "assistantMessages": 0, "toolCalls": 0, "toolResults": 0}
    for path in (None, "/scratch/session.jsonl"):
        usage, _ = session_measurements("pi~chat", {**stats, "sessionFile": path}, {"autoCompactionEnabled": True}, None, "idle")
        identity = {row["id"]: row for group in usage if group["fields"]["title"] == "File" for row in group["fields"]["metrics"]}
        assert identity["file"].get("valueMark") == ("file" if path else None)
        assert identity["id"]["valueMark"] == "short-id"


def test_pi_mcp_keeps_header_references_and_rejects_unrepresentable_options():
    from connections.pi.mcp import native_config as registration

    config = {"url": "https://example.invalid/mcp", "bearer_token_env_var": "TOKEN",
              "env_http_headers": {"X-Account": "ACCOUNT"}, "http_headers": {"X-Scope": "notes"}}
    assert registration("notes", config) == {"url": config["url"], "headers": {
        "Authorization": "Bearer ${TOKEN}", "X-Account": "${ACCOUNT}", "X-Scope": "notes"}}
    assert registration("notes", {**config, "enabled_tools": []}) is None
    assert registration("notes", {**config, "http_headers": {"authorization": "existing"}}) is None
    assert registration("notes", {"command": "notes", "env": {"SCOPE": "!literal"}}) is None
    assert registration("--local", {"command": "notes"}) is None


def test_pi_mcp_cli_keeps_registration_fields_out_of_process_arguments(monkeypatch, tmp_path):
    import asyncio
    from connections.pi import mcp as pi_registration

    recorded = {}
    class Process:
        returncode = 0

        async def communicate(self, payload):
            recorded["payload"] = json.loads(payload)

    async def spawn(*argv, **kwargs):
        recorded.update(argv=argv, **kwargs)
        return Process()

    monkeypatch.setattr(pi_registration, "sdk_root", lambda _: ("node", tmp_path, {"PI_OFFLINE": "1"}))
    monkeypatch.setattr(asyncio, "create_subprocess_exec", spawn)
    params = {"name": "notes", "config": {"url": "https://example.invalid/opaque-secret",
              "http_headers": {"Authorization": "opaque-secret"}}, "remove": False}
    assert asyncio.run(pi_registration.change("pi", tmp_path, params)) == {"registered": True}
    assert recorded["payload"] == {**params, "config": {"url": params["config"]["url"],
                                    "headers": params["config"]["http_headers"]}}
    assert "opaque-secret" not in repr(recorded["argv"])
    assert recorded["stdout"] == recorded["stderr"] == asyncio.subprocess.DEVNULL
    assert recorded["env"]["PI_OFFLINE"] == "1"


def test_pi_mcp_copy_ownership_is_independent_of_existing_codex_ownership(tmp_path):
    import asyncio
    from fire_engine.mcp_registration import Registrations, digest

    store = Registrations(tmp_path)
    config = {"command": "notes"}
    source = {"home": "fire", "id": "notes"}
    async def native(params):
        return {"registered": not params["remove"]}

    async def exercise():
        state = store.read()
        state["copies"]["notes"] = digest(config)
        state["approved"].append("codex")
        store.save(state)
        remove = {"app": "pi", "source": {"home": "pi", "id": "notes"}, "remove": True}
        with pytest.raises(ValueError, match="original copy"):
            await store.change(remove, ("notes", config), native)
        action = {"app": "pi", "source": source}
        ticket = await store.change(action, ("notes", config), native)
        assert store.read() == state
        assert await store.change({**action, **ticket}, ("notes", config), native) == {"registered": True}
        with pytest.raises(ValueError, match="original copy"):
            await store.change(remove, ("notes", {"command": "changed"}), native)
        ticket = await store.change(remove, ("notes", config), native)
        await store.change({**remove, **ticket}, ("notes", config), native)
        assert store.read()["copies"] == state["copies"]
    asyncio.run(exercise())


def test_pi_composer_prompts_preserve_native_names_and_extension_provenance():
    from pi_native import composer_prompts

    info = {"scope": "project", "source": "git:https://x:secret@example.org/p?token=secret",
            "origin": "package", "path": "/pkg/extension.ts", "irrelevant": "secret"}
    rows = composer_prompts([
        {"name": "notes:save", "source": "extension", "description": "Save a note", "sourceInfo": info},
        {"name": "notes:save", "source": "prompt", "description": "Shadowed template", "sourceInfo": info},
        {"name": "notes-review", "source": "prompt", "description": "Review notes", "sourceInfo": info},
        {"name": "skill:notes", "source": "skill", "sourceInfo": info},
        {"name": "model", "source": "extension", "sourceInfo": info},
        {"name": "model:2", "source": "extension", "sourceInfo": info},
    ])
    assert [(row["name"], row["source"]) for row in rows] == [("notes-review", "prompt"), ("notes:save", "extension")]
    assert rows[1]["description"] == "Save a note"
    assert rows[1]["sourceTag"] == "p"
    assert rows[0]["sourceInfo"]["source"] == "git:https://example.org/p"
    assert "secret" not in json.dumps(rows)


def test_pi_prompt_listing_and_execution_refuse_agents(served):
    client, *_ = served
    target = {"kind": "chat", "id": "pi~session", "home": "pi"}
    refused = client.post("/api/commands", headers=AGENT, json={
        "operation": "invoke", "action": "chats.send", "target": target, "arguments": {"text": "/notes-review"}}).json()
    assert refused["code"] == "action_unavailable"
    assert client.get("/api/chats/pi~session/commands", headers=AGENT).status_code == 403


def test_pi_handled_command_drains_output_after_an_inner_model_run(pi_bridge):
    import asyncio
    from types import SimpleNamespace

    async def run():
        home = object.__new__(pi_bridge.PiHome)
        notices = []
        home.emit = lambda *args, part: notices.append(part["content"])
        rpc = SimpleNamespace(events=asyncio.Queue())
        for event in [{"type": "agent_start"}, {"type": "agent_settled", "aborted": False},
                      {"type": "extension_ui_request", "id": "done", "method": "notify", "message": "Saved"},
                      {"type": "fire/promptReply", "running": False}]:
            rpc.events.put_nowait(event)
        assert await asyncio.wait_for(home.turn_events(None, "turn", rpc, slash=True), 1) == (False, None)
        assert notices == ["Saved"]
    asyncio.run(run())


def test_an_edit_without_pis_patch_is_made_from_its_replaced_texts():
    from pi_world import tool_changes

    pair = {"oldText": "old", "newText": "new"}
    for args in ({"edits": [pair]}, {"edits": json.dumps([pair])}, {"edits": pair}, pair):
        [change] = tool_changes("edit", {"path": "a.txt", **args}, None)
        assert (change["path"], change["kind"], change["patch"]) == ("a.txt", "update", "@@ -1 +1 @@\n-old\n+new\n")
    assert tool_changes("edit", {"path": "a.txt", "edits": "not json"}, None) == []
    assert tool_changes("read", {"path": "a.txt"}, None) == tool_changes("write", "{", None) == []


def test_a_level_a_model_does_not_offer_runs_at_the_nearest_as_in_pi():
    from pi_world import nearest_level, thinking_levels

    levels = thinking_levels({"reasoning": True, "thinkingLevelMap": {"minimal": None, "max": "max"}})
    assert levels == ["off", "low", "medium", "high", "max"]
    assert [nearest_level(level, levels) for level in ("minimal", "xhigh", "high", "unknown")] == ["low", "max", "high", None]
    assert nearest_level("max", ["off", "low"]) == "low"
    assert thinking_levels({"reasoning": False}) == []


def test_the_context_after_a_compaction_waits_for_the_next_reply(tmp_path):
    def row(ident, parent, **fields):
        return {"id": ident, "parentId": parent, "timestamp": "2026-12-01T10:00:00Z", **fields}

    reply = {"role": "assistant", "provider": "p", "model": "m", "content": "Hi", "stopReason": "stop",
             "usage": {"input": 5, "output": 2, "cacheRead": 3, "cacheWrite": 0}}
    rows = [row("a", None, type="message", message={"role": "user", "content": "Hello"}),
            row("b", "a", type="message", message=reply), row("c", "b", type="compaction", tokensBefore=10)]
    path = tmp_path / "s.jsonl"
    path.write_text("".join(json.dumps(line) + "\n" for line in rows[:2]))
    [turn] = session_replay(path, {"p/m": 100}).turns
    assert turn["usage"]["_meta"] == {"contextTokens": 10, "contextWindow": 100}
    path.write_text("".join(json.dumps(line) + "\n" for line in rows))
    assert "usage" not in session_replay(path, {"p/m": 100}).turns[0]


def test_a_chats_tool_servers_are_registered_for_that_run_alone():
    """chat_servers.mjs hands Pi each server Fire gives the chat; a Pi that can't take one goes on without."""
    script = Path(__file__).resolve().parents[1] / "connections/pi/chat_servers.mjs"
    run = "const { default: load } = await import(process.argv[1]); load({}); load({ registerMcpServer: (...a) => console.log(JSON.stringify(a)) })"
    out = subprocess.run(["node", "--input-type=module", "-e", run, script.as_uri()], capture_output=True, text=True, timeout=30, check=True,
                         env={"PATH": os.environ["PATH"], "FIRE_CHAT_SERVERS": json.dumps([{"name": "fire_browser", "command": "python", "args": ["-E"]}])})
    assert json.loads(out.stdout) == ["fire_browser", {"command": "python", "args": ["-E"]}]
