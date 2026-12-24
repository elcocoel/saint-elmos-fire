"""Gemini's native Gemini CLI store alongside Fire's existing chat transport."""
import json
import runpy
from pathlib import Path

from fire_engine import connections, world_home
from test_world_routes import AGENT, ENTITY, served  # noqa: F401

SESSION = "9e834a3d-7122-4bc8-8d76-f147be55a593"
CHILD = "be1e9603-5942-4936-a4bc-10e022707036"
CHAT = "gemini~fire-turn"
CONNECTION = Path(__file__).resolve().parents[1] / "connections" / "gemini-cli"


def test_library_uses_the_native_gemini_adapter(tmp_path):
    assert connections.Library(tmp_path).bridge("gemini") == CONNECTION / "bridge.py"


def test_agent_writes_cannot_use_explicit_or_inferred_gemini_targets(served):
    client, *_ = served
    for action, args, target in (
        ("chats.setOption", {"session_id": CHAT, "key": "model", "value": "other"}, None),
        ("chats.setOption", {"session_id": CHAT, "key": "remember:model", "value": "auto"}, None),
        ("chats.start", {"worktree": "gemini~/tmp/scratch", "agent": "gemini"}, None),
        ("chats.send", {"text": "agent write"}, {"home": "gemini", "kind": "chat", "id": CHAT}),
    ):
        body = {"operation": "invoke", "action": action, "arguments": args}
        if target:
            body["target"] = target
        outcome = client.post("/api/commands", headers=AGENT, json=body).json()
        assert outcome["code"] == "action_unavailable", (action, outcome)


def test_gemini_transport_keeps_native_identity_and_scope_in_world():
    summary = {"title": "Scratch", "status": 1, "_meta": {
        "saint-elmo/agentRef": {"agent": "gemini", "id": SESSION, "transport": "gemini-acp",
                              "accountScope": "local:project"},
        "saint-elmo/tree": {"workspace": "/tmp/scratch"},
    }}
    rows = world_home.chat_entities("gemini", CHAT, summary, {}, 0)
    by_kind = {row["ref"]["kind"]: row["entity"] for row in rows}
    assert by_kind["chat"]["id"] == CHAT
    assert by_kind["chat"]["workspace"] == "gemini~/tmp/scratch"
    assert by_kind["chat"]["conversations"][0] == {
        "agent": "gemini", "nativeId": SESSION, "transport": "gemini-acp", "accountScope": "local:project",
    }
    for row in rows:
        ENTITY[row["ref"]["kind"]].validate(row["entity"])


def write_journal(path, lines):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("".join(json.dumps(line) + "\n" for line in lines))


def test_native_store_catalogue_replays_rewind_and_session_checkpoint(tmp_path):
    native = CONNECTION / "store.py"
    assert native.is_file()
    Store = runpy.run_path(str(native))["Store"]
    folder = tmp_path / "project"
    folder.mkdir()
    config = tmp_path / "profile" / ".gemini"
    chats = config / "tmp" / "project" / "chats"
    stamp = "2026-11-26T14:00:00.000Z"
    metadata = {"sessionId": SESSION, "projectHash": "hash", "kind": "main",
                "startTime": stamp, "lastUpdated": stamp}
    message = {"id": "user-1", "timestamp": stamp, "type": "user", "content": [{"text": "Scratch prompt"}]}
    write_journal(chats / "session-date-partial.jsonl", [
        metadata, {"$set": {"messages": [{**message, "content": "<session_context>internal"}]}},
        message, {**message, "id": "rewind"}, {"$rewindTo": "rewind"},
        {**message, "id": "answer-1", "type": "gemini", "content": "Scratch reply"},
        {**message, "id": "user-2", "content": [{"text": "Stopped at once"}]},
    ])
    write_journal(chats / SESSION / f"{CHILD}.jsonl", [
        {**metadata, "sessionId": CHILD, "kind": "subagent"},
        {**message, "id": "child-answer", "type": "gemini", "content": "Witness"},
    ])
    (chats.parent / ".project_root").write_text(str(folder))
    (config / "projects.json").write_text(json.dumps({"projects": {
        str(folder): "project", "/foreign": "../outside",
    }}))
    store = Store(config)
    [(session, children)] = store.sessions([Path(path) for _, path in store.walk()])
    assert session.id == SESSION
    answered, stopped = session.turns()
    assert (answered["id"], answered["message"]["text"], answered["responseParts"][0]["content"]) == ("user-1", "Scratch prompt", "Scratch reply")
    assert (answered["state"], stopped["state"], stopped["responseParts"]) == ("complete", "cancelled", []), "it says it was stopped"
    assert [child.id for child in children] == [CHILD]


def test_gemini_is_not_asked_for_a_chat_of_its_own_files_that_is_only_looked_at(tmp_path, monkeypatch):
    """Gemini writes a chat's file anew when it opens it: every old chat in the list would read as used just now."""
    import asyncio

    from fire_engine import acp_home
    from saint_elmo_kit.host import FOR_ROW

    monkeypatch.setenv("GEMINI_CLI_HOME", str(tmp_path))
    monkeypatch.syspath_prepend(str(CONNECTION))
    home_of = runpy.run_path(str(CONNECTION / "bridge.py"))["GeminiHome"]
    asked = []

    class App:
        capabilities = {"loadSession": True}

        async def call(self, method, params, **_kwargs):
            asked.append((method, params.get("sessionId")))
            return {}

    async def run():
        host = acp_home.AcpHost(token="t", server_info={}, profile={})
        home = home_of(host, App(), "gemini", tmp_path / "sessions.json")
        for name in ("old", "here"):
            home.add(acp_home.Chat(name, name, tmp_path, "Chat", listed=name == "old"), modified="2026-11-01T10:00:00.000Z")
        monkeypatch.setattr(acp_home.Host, "_dispatch_request", lambda *_: asyncio.sleep(0))
        for name in ("old", "here"):
            for meta in ({FOR_ROW: True}, {}):
                await host._dispatch_request(None, "subscribe", {"channel": home.by_vendor[("", name)].channel, "_meta": meta})

    asyncio.run(run())
    assert {session for _method, session in asked} == {"here"}


def test_agent_transport_cannot_dispatch_or_create_a_gemini_chat():
    import asyncio

    import pytest

    from fire_engine.homes import client as transport

    async def verify():
        client = transport.HomeClient("ws://127.0.0.1:1", "scratch")
        client.profile = {"home": {"id": "gemini"}, "userWritesOnly": True}
        token = transport.agent_request.set(True)
        try:
            with pytest.raises(transport.HomeWriteRefused):
                await client.dispatch("ahp-chat:/scratch", {"type": "chat/turnStarted"})
            with pytest.raises(transport.HomeWriteRefused):
                await client.request("createSession")
        finally:
            transport.agent_request.reset(token)

    assert hasattr(transport, "agent_request")
    asyncio.run(verify())


def test_gemini_discards_untrusted_system_settings(tmp_path, monkeypatch):
    import sys


    monkeypatch.syspath_prepend(str(CONNECTION))
    from gemini_settings import settings_files
    from store import Store

    monkeypatch.setenv("FIRE_USER_FOLDER", str(tmp_path / "work"))
    config = tmp_path / "gemini"
    config.mkdir()
    (config / "settings.json").write_text('{"general":{"vimMode":false}}')
    system = tmp_path / "system.json"
    system.write_text('{"general":{"vimMode":true}}')
    system.chmod(0o666)
    monkeypatch.setenv("GEMINI_CLI_SYSTEM_SETTINGS_PATH", str(system))
    if sys.platform == "win32":
        expected = {"state": "unavailable"}
    else:
        expected = {"state": "set", "stored": True, "value": False}
    fields = [{"id": "general.vimMode", "kind": "toggle", "label": "Vim Mode", "help": ""}]
    user, *_, managed = settings_files(Store(config), [], fields).rows()
    assert user["fields"]["values"]["general.vimMode"] == expected
    assert managed["fields"]["values"]["general.vimMode"] == {"state": "unavailable"}


def test_workspace_directories_preserve_native_order_and_skip_missing(tmp_path, monkeypatch):
    monkeypatch.syspath_prepend(str(CONNECTION))
    from gemini_settings import workspace_directories

    folder = tmp_path / "project"
    config = tmp_path / "profile" / ".gemini"
    for directory in (config, folder / ".gemini", folder / "docs", folder / "reference"):
        directory.mkdir(parents=True)
    (config / "settings.json").write_text(
        '// Scratch profile\n{"security":{"folderTrust":{"enabled":false}},'
        '"context":{"includeDirectories":["docs","missing","."]}}'
    )
    (folder / ".gemini/settings.json").write_text('{"context":{"includeDirectories":["reference","docs"]}}')
    monkeypatch.setenv("GEMINI_CLI_SYSTEM_SETTINGS_PATH", str(tmp_path / "system.json"))
    monkeypatch.setenv("GEMINI_CLI_SYSTEM_DEFAULTS_PATH", str(tmp_path / "defaults.json"))

    assert workspace_directories(config, folder) == [folder.resolve(), folder / "docs", folder / "reference"]

    (config / "settings.json").write_text('{"context":{"includeDirectories":["docs"]}}')
    assert workspace_directories(config, folder) == [folder.resolve(), folder / "docs"]


def test_permission_inventory_reports_native_scopes_without_rule_arguments(tmp_path, monkeypatch):
    monkeypatch.syspath_prepend(str(CONNECTION))
    from gemini_settings import permissions

    config = tmp_path / ".gemini"
    folder = tmp_path / "workspace"
    directory = config / "policies"
    directory.mkdir(parents=True)
    folder.mkdir()
    (config / "trustedFolders.json").write_text(json.dumps({str(folder.parent): "TRUST_FOLDER"}))
    (directory / "local.toml").write_text(
        '[[rule]]\ntoolName = "read_file"\ndecision = "ask_user"\n'
        'modes = ["default", "plan"]\nargsPattern = "private-match-data"\n'
        '[[rule]]\ntoolName = ["replace", "write_file"]\ndecision = "deny"\nmodes = ["plan"]\n'
    )
    values = permissions(config, folder)
    assert values["trust.level"]["value"] == "Not Set"
    assert values["trust.effective"]["value"] == "Trusted"
    assert values["policy.normal"]["value"] == ["ASK_USER · read_file · User · local.toml"]
    assert values["policy.plan"]["value"] == ["DENY · replace, write_file · User · local.toml"]
    assert "private-match-data" not in str(values)


def test_agent_inventory_projects_native_metadata_without_instructions(tmp_path, monkeypatch):
    monkeypatch.syspath_prepend(str(CONNECTION))
    from gemini_inventory import agents

    config = tmp_path / ".gemini"
    folder = tmp_path / "workspace"
    (config / "agents").mkdir(parents=True)
    (folder / ".gemini/agents").mkdir(parents=True)
    (config / "settings.json").write_text('{"agents":{"overrides":{"shoreline_reader":{"enabled":false}}}}')
    file = "---\nname: shoreline_reader\ndisplay_name: Shoreline reader\ndescription: Reads field notes.\n---\nKeep this prompt private."
    (config / "agents/reader.md").write_text(file)
    (config / "agents/_hidden.md").write_text(file.replace("shoreline_reader", "hidden_agent"))
    (folder / ".gemini/agents/project.md").write_text(file.replace("shoreline_reader", "project_agent"))
    found = dict(agents(config, folder))
    assert list(found)[:3] == ["codebase_investigator", "cli_help", "generalist"]
    assert found["shoreline_reader"] == {
        "name": "shoreline_reader", "label": "Shoreline reader", "description": "Reads field notes.",
        "group": "Local Agents", "origin": "User", "enabled": False,
    }
    assert "hidden_agent" not in found and "project_agent" not in found
    assert "Keep this prompt private" not in str(found)


def test_usage_retains_observed_token_counters_and_deduplicates_tools(monkeypatch):
    monkeypatch.syspath_prepend(str(CONNECTION))
    from gemini_inventory import usage_groups

    tool = {"id": "one", "name": "read_file", "status": "success", "args": {"path": "private"}}
    result = {group["id"]: group for group in usage_groups([
        {"type": "user", "model": "untrusted", "tokens": {"total": 1}},
        {"type": "gemini", "model": "gemini-test", "tokens": {"input": 15, "output": 2, "cached": 3, "total": 17},
         "toolCalls": [tool]},
        {"type": "gemini", "model": "gemini-test", "tokens": {"input": 10, "output": 1, "cached": True, "total": 11},
         "toolCalls": [tool]},
    ])}
    tokens = {item["id"]: item["value"] for item in result["model:gemini-test"]["metrics"]}
    assert tokens == {"replies": 2, "inputTokens": 22, "cacheReadTokens": 3, "outputTokens": 3, "tokens": 28}
    assert {item["id"]: item["value"] for item in result["session"]["metrics"]} == {
        **tokens, "toolCalls": 1, "toolsSucceeded": 1, "toolsFailed": 0}
    assert result["tool:read_file"]["metrics"][0]["value"] == 1
    assert "private" not in str(result)


def test_extension_inventory_uses_last_matching_native_override(tmp_path, monkeypatch):
    monkeypatch.syspath_prepend(str(CONNECTION))
    from gemini_inventory import extensions
    import importlib.util

    spec = importlib.util.spec_from_file_location("gemini_store_test", CONNECTION / "store.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    store = module.Store(tmp_path / ".gemini")
    root = store.config / "extensions"
    manifest = root / "trail-notes/gemini-extension.json"
    manifest.parent.mkdir(parents=True)
    manifest.write_text('{"name":"trail-notes","version":"1.2.0","description":"Field notebook.","mcpServers":{"apiKey":"sentinel-secret"}}')
    folder = tmp_path / "workspace"
    (root / "extension-enablement.json").write_text(json.dumps({
        "trail-notes": {"overrides": ["!/*", str(folder) + "/"]}
    }))
    selected = dict(extensions(store, folder))["trail-notes"]
    assert selected["enabled"] is True
    assert selected["description"] == "Field notebook."
    assert "sentinel-secret" not in str(selected)
    assert dict(extensions(store, tmp_path / "other"))["trail-notes"]["enabled"] is False


def test_immediate_new_session_honors_user_choice_and_workspace_override(tmp_path, monkeypatch):
    import asyncio
    import time
    from types import SimpleNamespace
    from unittest.mock import AsyncMock

    monkeypatch.syspath_prepend(str(CONNECTION))
    home_type = runpy.run_path(str(CONNECTION / "bridge.py"))["GeminiHome"]
    from fire_engine.acp_home import AcpHome
    from gemini_settings import save_model

    config = tmp_path / "user/.gemini"
    folder = tmp_path / "project"
    (folder / ".gemini").mkdir(parents=True)
    save_model(config, "flash")
    monkeypatch.delenv("GEMINI_MODEL", raising=False)
    monkeypatch.setenv("GEMINI_CLI_TRUST_WORKSPACE", "true")
    monkeypatch.setenv("GEMINI_CLI_SYSTEM_SETTINGS_PATH", str(tmp_path / "system.json"))
    monkeypatch.setenv("GEMINI_CLI_SYSTEM_DEFAULTS_PATH", str(tmp_path / "defaults.json"))
    home = home_type.__new__(home_type)
    home.catalogue = SimpleNamespace(config=config)
    home.saved_model = "flash"
    home.model_cache_expires = time.monotonic() + 10
    lane = SimpleNamespace(client=SimpleNamespace(call=AsyncMock()))

    def native_reply(*args):
        return {"sessionId": "new", "models": {"currentModelId": "auto",
                "availableModels": [{"modelId": "auto"}, {"modelId": "flash"}]}}
    monkeypatch.setattr(AcpHome, "new_vendor_session", AsyncMock(side_effect=native_reply))
    result = asyncio.run(home.new_vendor_session(lane, folder, "new"))
    assert result["models"]["currentModelId"] == "flash"
    lane.client.call.assert_awaited_once_with("session/set_model", {"sessionId": "new", "modelId": "flash"})
    (folder / ".gemini/settings.json").write_text('{"model":{"name":"auto"}}')
    result = asyncio.run(home.new_vendor_session(lane, folder, "other"))
    assert result["models"]["currentModelId"] == "auto"
    assert lane.client.call.await_count == 1
