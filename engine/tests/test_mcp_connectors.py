import asyncio
import json

import pytest

from fire_engine import mcp_configs, mcp_connectors, window_mcp


def test_project_config_reports_errors_and_transports_without_credentials():
    file = mcp_configs.files({"orca"})[0]
    content = json.dumps({"mcpServers": {
        "terminal": {"command": "my-secret-command", "args": ["private-args"],
                     "env": {"TOKEN": "private-token"}},
        "notes": {"type": "sse", "url": "https://example.invalid/?key=private-key", "disabled": True},
        "broken": {"type": "http"},
        "invalid": [],
    }})
    result = mcp_configs.inspect(file, content)
    assert result["status"] == "valid"
    assert result["servers"] == [
        {"name": "terminal", "transport": "stdio", "status": "enabled"},
        {"name": "notes", "transport": "http", "status": "disabled"},
        {"name": "broken", "transport": "http", "status": "invalid", "issue": "Missing URL."},
        {"name": "invalid", "transport": "unknown", "status": "invalid", "issue": "Server entry must be an object."},
    ]
    assert "private-" not in str(result) and "my-secret-command" not in str(result)
    broken = mcp_configs.inspect(file, ' {"mcpServers": "private-malformed-value" ')
    assert (broken["status"], broken["error"]) == ("invalid", "Invalid JSON.")
    assert broken["line"] == 1 and broken["column"] > 1
    assert "private-malformed-value" not in str(broken)


def test_project_config_deduplicates_shared_file_and_reads_native_formats():
    catalog = mcp_configs.files({"orca", "claude-code", "codex", "opencode"})
    paths = [file.path for file in catalog]
    assert paths.count(".mcp.json") == 1
    assert ".github/mcp.json" not in paths
    codex = next(file for file in catalog if file.path == ".codex/config.toml")
    assert mcp_configs.inspect(codex, '[mcp_servers.worker]\ncommand = "private"')['servers'] == [
        {"name": "worker", "transport": "stdio", "status": "enabled"}]
    [_, grok] = mcp_configs.files({"cursor"})
    assert grok.path == ".grok/config.toml"
    assert mcp_configs.inspect(grok, '[mcp_servers.worker]\nurl = "https://example.invalid"\nenabled = false')['servers'] == [
        {"name": "worker", "transport": "http", "status": "disabled"}]
    opencode = next(file for file in catalog if file.path == ".opencode/opencode.jsonc")
    assert mcp_configs.inspect(opencode, '{"mcp":{"servers":{"notes":{"type":"remote","url":"https://example.invalid"}},}}')['servers'] == [
        {"name": "notes", "transport": "http", "status": "enabled"}]


@pytest.mark.parametrize("wrong_root", ["[]", "null", '["private-root"]'])
def test_project_config_distinguishes_wrong_roots_from_empty_objects(wrong_root):
    file = mcp_configs.files({"orca"})[0]
    result = mcp_configs.inspect(file, wrong_root)
    assert result["status"] == "invalid"
    assert result["error"] == "Config root must be an object."
    assert "private-root" not in str(result)
    empty = mcp_configs.inspect(file, "{}")
    assert empty["status"] == "valid" and empty["servers"] == []


def test_project_configs_read_only_existing_files_on_the_requested_host():
    calls = []

    class Files:
        async def call(self, method, params, **kwargs):
            calls.append((method, params))
            assert params["worktree"] == "id:repo::/project"
            if method == "worktree.show":
                result = {"worktree": {"identity": {"executionHostId": "ssh:host"}}}
            elif method == "files.pathsExist":
                assert params["relativePaths"] == [".mcp.json", ".cursor/mcp.json", ".claude.json", ".claude/mcp.json"]
                result = [{"exists": True}, {"exists": False}, {"error": "private error"}, {"exists": False}]
            else:
                assert method == "files.read" and params["relativePath"] == ".mcp.json"
                result = {"content": '{"mcpServers": {}}', "truncated": False}
            return {"ok": True, "result": result}

    rows = asyncio.run(mcp_configs.project_configs(Files(), "repo::/project", {"orca"}))["configs"]
    assert [row["status"] for row in rows] == ["valid", "missing", "unreadable", "missing"]
    assert not any(row["canReveal"] for row in rows)
    assert "private error" not in str(rows)
    assert len(calls) == 3


@pytest.mark.parametrize(("app", "relative", "body"), [
    ("claude-code", ".claude.json", '{"mcpServers":{"sample":{"command":"test"}}}'),
    ("codex", ".codex/config.toml", '[mcp_servers.sample]\ncommand = "test"\nenabled_tools = ["read"]'),
    ("copilot", ".copilot/mcp-config.json", '{"mcpServers":{"sample":{"type":"local","tools":["read"]}}}'),
    ("gemini", ".gemini/settings.json", '{"mcpServers":{"sample":{"includeTools":["read"]}}}'),
    ("hermes", ".hermes/config.yaml", 'mcp_servers:\n  sample:\n    command: test\n'),
    ("opencode", ".config/opencode/opencode.jsonc", '{"mcp":{ /* comment */ "sample":{"type":"local","command":["test"]},}}'),
    ("cursor", ".grok/config.toml", '[mcp_servers.sample]\ncommand = "test"\n'),
    ("cursor", ".cursor/mcp.json", '{"mcpServers":{"sample":{"command":"test"}}}'),
    ("pi", ".pi/agent/mcp.json", '{"mcpServers":{"sample":{"command":"test","toolExposure":{"read":"direct"}}}}'),
    ("orca", "project/.mcp.json", '{"mcpServers":{"sample":{"command":"test"}}}'),
])
def test_inventory_does_not_launch_or_rewrite_configs(tmp_path, monkeypatch, app, relative, body):
    monkeypatch.setenv("HOME", str(tmp_path))
    for key in ("CODEX_HOME", "CLAUDE_CONFIG_DIR", "GEMINI_CLI_HOME", "HERMES_HOME", "COPILOT_HOME",
                "PI_CODING_AGENT_DIR", "XDG_CONFIG_HOME", "OPENCODE_CONFIG_DIR", "OPENCODE_CONFIG", "GROK_HOME"):
        monkeypatch.delenv(key, raising=False)
    path = tmp_path / relative
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(body)
    project = tmp_path / "project"
    project.mkdir(exist_ok=True)
    inventory = mcp_connectors.inventory(app, [project])
    assert [row["name"] for row in inventory] == ["sample"]
    assert inventory[0]["scope"] == ("workspace" if app == "orca" else "user")
    assert path.read_text() == body


def test_config_filters_preserve_native_limits():
    choice = {"sample": ["read", "write", "native-disabled"]}
    native = {
        "sample": {"enabled_tools": ["read", "native-disabled"], "disabled_tools": ["native-disabled"]},
        "another": {},
        "already-off": {"enabled": False},
    }
    assert mcp_connectors.codex_overrides(native, choice) == {
        "mcp_servers.sample.enabled_tools": ["read"],
        "mcp_servers.another.enabled": False,
    }


def test_named_default_and_override_survive_restart(tmp_path):
    store = mcp_connectors.Preferences(tmp_path)
    store.update({"default": {"mode": "set", "name": "Reading", "tools": {
        "fire": {"fire_window": ["chats_panes_view"]}, "codex": {"sample": ["read"]},
    }}})
    store.update({"app": "codex", "choice": {"mode": "all"}})
    reopened = mcp_connectors.Preferences(tmp_path).read()
    assert mcp_connectors.selected(reopened, "fire") == {"fire_window": ["chats_panes_view"]}
    assert mcp_connectors.selected(reopened, "codex") is None
    with pytest.raises(ValueError):
        store.update({"app": "orca", "choice": {"mode": "all"}})


def test_fire_window_selection_reaches_listing_and_invocation(tmp_path, monkeypatch):
    store = mcp_connectors.Preferences(tmp_path)
    store.update({"app": "fire", "choice": {"mode": "some", "tools": {"fire_window": ["chats_panes_view"]}}})
    monkeypatch.setenv(window_mcp.MCP_PREFS_ENV, str(store.path))
    monkeypatch.setattr(window_mcp, "surface", lambda *_args, **_kw: {"ok": False})
    assert [tool["name"] for tool in window_mcp.handle({"id": 1, "method": "tools/list"})["result"]["tools"]] == [
        "chats_panes_view"]
    call = window_mcp.handle({"id": 2, "method": "tools/call", "params": {"name": "chats_panes_act", "arguments": {}}})
    assert call["error"]["code"] == -32602
    assert json.loads(store.path.read_text())["version"] == 1


def test_usage_counts_distinct_mcp_calls_in_loaded_transcripts():
    call = lambda name, ident: {"kind": "toolCall", "toolCall": {"toolName": name, "toolCallId": ident}}
    turn = {"id": "turn", "responseParts": [call("mcp__fire_window__chats_panes_view", "a"), call("Bash", "b"),
                                           call("mcpToolCall", "c")]}
    pages = [{"sessionId": "saved", "items": [
        {"itemId": "a", "body": {"kind": "tool-call", "name": "mcp__notes__read"}},
    ]}]
    assert mcp_connectors.transcript_usage({"codex": [{"turns": [turn], "activeTurn": turn}]}, pages) == {
        "codex": 2, "fire": 1, "orca": 1,
    }


@pytest.mark.parametrize("unexpected", ["plain text", {"itemId": "legacy", "body": "old transcript text"}])
def test_usage_skips_unexpected_orca_transcript_lines(unexpected):
    pages = [{"sessionId": "saved", "items": [
        unexpected,
        {"itemId": "call", "body": {"kind": "tool-call", "name": "mcp__notes__read"}},
    ]}]
    counts, servers = mcp_connectors.transcript_counts({}, pages)
    assert counts == {"orca": 1}
    assert servers == {("orca", "notes"): 1}


def test_usage_skips_unexpected_acp_transcript_parts():
    turn = {"responseParts": ["plain text", {"kind": "toolCall", "toolCall": {
        "toolName": "mcp__notes__read", "toolCallId": "call",
    }}]}
    counts, servers = mcp_connectors.transcript_counts({"codex": [{"turns": [turn]}]}, [])
    assert counts == {"codex": 1}
    assert servers == {("codex", "notes"): 1}


def test_server_identity_matches_equivalent_commands_and_http_declarations():
    from fire_engine.mcp_inventory import server_identity

    assert server_identity("notes", {"command": ["node", "notes.js"]}) == server_identity(
        "notes", {"command": "node", "args": ["notes.js"], "env": {"KEY": "hidden"}})
    assert server_identity("notes", {"command": ["node", "notes.js"]}) != server_identity(
        "notes", {"command": ["node", "different.js"]})
    assert server_identity("notes", {"url": "https://example.invalid"}) == server_identity(
        "notes", {"httpUrl": "https://example.invalid"})
    assert server_identity("notes", {"url": "https://example.invalid"}) != server_identity(
        "other", {"url": "https://example.invalid"})
    assert server_identity("notes", {}) is None


def test_server_rules_keep_unlisted_tools_and_other_native_servers(tmp_path):
    from fire_engine.mcp_inventory import server_identity

    native = {
        "sample": {"command": "test", "args": ["sample"], "disabled_tools": ["native-off"]},
        "other": {"command": "test", "args": ["other"]},
        "limited": {"command": "test", "enabled_tools": ["a", "b"], "disabled_tools": ["old"]},
    }
    identity = server_identity("sample", native["sample"])
    store = mcp_connectors.Preferences(tmp_path)
    saved = store.update({"app": "codex", "choice": {"mode": "some", "tools": {
        "*": {"except": []}, identity: [], "limited": {"except": ["b"]},
    }}})
    assert mcp_connectors.codex_overrides(native, mcp_connectors.selected(saved, "codex")) == {
        "mcp_servers.sample.enabled": False,
        "mcp_servers.limited.disabled_tools": ["old", "b"],
    }
    replaced = {**native, "sample": {"command": "test", "args": ["replacement"]}}
    assert "mcp_servers.sample.enabled" not in mcp_connectors.codex_overrides(
        replaced, mcp_connectors.selected(store.read(), "codex"))


def test_window_rules_keep_native_tools_outside_the_selected_exclusions(tmp_path, monkeypatch):
    store = mcp_connectors.Preferences(tmp_path)
    monkeypatch.setenv(window_mcp.MCP_PREFS_ENV, str(store.path))
    store.update({"app": "fire", "choice": {"mode": "some", "tools": {
        "*": {"except": []}, "fire_window": {"except": ["chats_panes_act"]},
    }}})
    assert window_mcp.allowed_tools() == ("chats_panes_view",)
    store.update({"app": "fire", "choice": {"mode": "some", "tools": {
        "*": {"except": []}, "fire_window": [],
    }}})
    assert window_mcp.allowed_tools() == ()


def test_usage_attributes_distinct_calls_to_named_servers():
    call = lambda name, ident, **fields: {"kind": "toolCall", "toolCall": {
        "toolName": name, "toolCallId": ident, **fields}}
    turn = {"id": "turn", "responseParts": [
        call("mcp__notes__read", "a"), call("mcpToolCall", "b", _meta={"mcpServer": "notes"}),
        call("mcpToolCall", "c"), call("mcp__fire_window__read", "d"),
    ]}
    pages = [{"sessionId": "saved", "items": [
        {"itemId": "a", "body": {"kind": "tool-call", "name": "mcp__notes__read"}},
    ]}]
    _, servers = mcp_connectors.transcript_counts({"codex": [{"turns": [turn], "activeTurn": turn}]}, pages)
    assert servers == {("codex", "notes"): 2, ("fire", "fire_window"): 1, ("orca", "notes"): 1}


def test_registration_copies_a_declaration_only_after_confirmation_and_can_remove_it(tmp_path):
    import asyncio

    from fire_engine import mcp_registration

    async def exercise():
        store = mcp_registration.Registrations(tmp_path)
        source = {"home": "pi", "id": "notes"}
        declaration = ("notes", {"command": "/bin/echo", "args": ["notes"]})
        action = {"app": "fire", "source": source}
        prepare = await store.change(action, declaration, None)
        ticket = prepare["confirmation"]
        assert not store.path.exists()
        with pytest.raises(ValueError):
            await store.change({**action, "confirmation": ticket}, ("notes", {"command": "/bin/false"}), None)
        prepare = await store.change(action, declaration, None)
        added = await store.change({**action, "confirmation": prepare["confirmation"]}, declaration, None)
        assert added == {"registered": True}
        assert store.fire_servers() == {"notes": declaration[1]}

        second = {"app": "fire", "source": {"home": "pi", "id": "other"}}
        assert await store.change(second, ("other", {"command": "/bin/echo"}), None) == {"registered": True}
        before = store.path.read_bytes()
        removal = {"app": "fire", "source": {"home": "fire", "id": "notes"}, "remove": True}
        prepare = await store.change(removal, declaration, None)
        assert store.path.read_bytes() == before
        assert await store.change({**removal, "confirmation": prepare["confirmation"]}, declaration, None) == {"registered": False}
        assert store.fire_servers() == {"other": {"command": "/bin/echo"}}

    asyncio.run(exercise())


def test_portable_config_keeps_transport_and_filters_without_leaking_unknown_fields():
    from fire_engine.mcp_registration import portable_config

    assert portable_config({"command": ["/usr/bin/env", "notes"], "env": {"SCOPE": "personal"},
                            "includeTools": ["read"], "excludeTools": ["write"], "extra": "irrelevant"}) == {
        "command": "/usr/bin/env", "args": ["notes"], "env": {"SCOPE": "personal"},
        "enabled_tools": ["read"], "disabled_tools": ["write"],
    }
    assert portable_config({"httpUrl": "https://example.invalid", "headers": {"X-Scope": "personal"}}) == {
        "url": "https://example.invalid", "http_headers": {"X-Scope": "personal"},
    }
    assert portable_config({"url": "https://example.invalid/sse", "type": "sse"}) is None


def test_registration_schema_lists_every_destination():
    from pathlib import Path
    from fire_engine import mcp_registration

    root = Path(__file__).resolve().parents[2]
    schema = root / "packages/saint-elmo-contract/world/schema/mcp-registration.schema.json"
    assert set(json.loads(schema.read_text())["properties"]["app"]["enum"]) == mcp_registration.APPS


def test_registration_preserves_destination_specific_restrictions(tmp_path, monkeypatch):
    import asyncio
    from types import SimpleNamespace

    monkeypatch.setenv("HOME", str(tmp_path))
    monkeypatch.setenv("CLAUDE_CONFIG_DIR", str(tmp_path))
    path = tmp_path / ".claude.json"
    raw = {"url": "https://example.invalid/mcp", "headers": {"X-Account": "private"}}
    app = SimpleNamespace(state=SimpleNamespace())
    credential_restricted = {"claude-code", "copilot", "gemini", "opencode", "hermes", "orca", "goose", "cursor"}
    for config, unavailable in [(raw, credential_restricted), ({**raw, "exposure": "direct"}, credential_restricted | {"pi"})]:
        path.write_text(json.dumps({"mcpServers": {"notes": config}}))
        [(row, _)] = mcp_connectors.declared_servers(app, "claude-code", [], {}, [])
        assert set(row["copyUnavailableIn"]) == unavailable
        source = {"home": "claude-code", "id": row["id"], "identity": row["identity"]}
        for app_id in unavailable:
            reason = {"pi": "Pi cannot preserve", "orca": "Orca project",
                      **dict.fromkeys(("hermes", "goose", "cursor"), "without credentials")}.get(app_id, "command line")
            with pytest.raises(ValueError, match=reason):
                asyncio.run(mcp_connectors.registration_source(app, [{"id": "claude-code"}], source, False, app_id))


def test_a_default_never_hides_fires_window(tmp_path, monkeypatch):
    """A named default is made for the apps' own servers: it never hides Fire's window tools, whatever it
    names for Fire; only a choice made for Fire itself narrows them."""
    store = mcp_connectors.Preferences(tmp_path)
    monkeypatch.setenv(window_mcp.MCP_PREFS_ENV, str(store.path))
    store.update({"default": {"mode": "set", "name": "Lean", "tools": {"codex": {"*": []}}}})
    assert window_mcp.allowed_tools() == window_mcp.TOOLS
    store.update({"default": {"mode": "set", "name": "Reading", "tools": {"fire": {"fire_window": []}}}})
    assert window_mcp.allowed_tools() == window_mcp.TOOLS
    store.update({"app": "fire", "choice": {"mode": "inherit"}})
    assert window_mcp.allowed_tools() == window_mcp.TOOLS
    assert [t["name"] for t in window_mcp.handle({"id": 1, "method": "tools/list"})["result"]["tools"]] == list(
        window_mcp.TOOLS)


def _claude_folder(monkeypatch, uri):
    """The project folders Fire checks for a Claude Code chat whose project is ``uri``."""
    from types import SimpleNamespace

    home = SimpleNamespace(entry={}, link=SimpleNamespace(sessions={"a": {"project": {"uri": uri}}}, client=SimpleNamespace(states={})))
    app = SimpleNamespace(state=SimpleNamespace(world_homes=SimpleNamespace(connected=lambda _id: home)))
    return mcp_connectors.app_rows(app, [{"id": "claude-code"}], [], 0)[0][1]


def test_a_chats_folder_is_the_path_its_address_names_on_each_system(monkeypatch):
    """/C:/Users/… is no folder on Windows: reading .mcp.json in it is an error, not a file that isn't there."""
    from fire_engine import desktop_paths, desktop_platform

    assert [str(p) for p in _claude_folder(monkeypatch, "file:///home/someone/My%20Fire")] == ["/home/someone/My Fire"]
    monkeypatch.setattr(desktop_platform, "path_from_uri", desktop_paths.from_uri)
    assert [str(p) for p in _claude_folder(monkeypatch, "file:///C:/work/Fire")] == ["C:/work/Fire"]


@pytest.mark.parametrize("settings", [True, False])
def test_fires_window_seen_in_a_chat_is_the_one_in_the_apps_settings(settings):
    from fire_engine.mcp_inventory import server_identity

    window = {"command": "/fire/window"}
    identity = server_identity(window_mcp.NAME, window)
    own = {"id": "user:1", "scope": "user", "origin": "User", "name": window_mcp.NAME, "identity": identity, "enabled": True,
           "status": "Configured", "toolDefinitions": [], "toolInventory": "unavailable"}
    notes = {**own, "id": "user:2", "name": "notes", "identity": "@notes"}
    rows = [own, notes] if settings else [notes]
    seen = {"origin": "Session", "status": "Connected", "toolInventory": "listed"}
    mcp_connectors.add_observed(rows, [
        {**seen, "name": window_mcp.NAME, "toolDefinitions": [{"name": "chats_panes_act", "enabled": True, "estimatedTokens": None}]},
        {**seen, "name": "notes", "toolDefinitions": [{"name": "read", "enabled": True, "estimatedTokens": None}]}], window)
    windows = [row for row in rows if row["name"] == window_mcp.NAME]
    assert [(row["identity"], row["status"], [t["name"] for t in row["toolDefinitions"]]) for row in windows] == [
        (identity, "Connected", ["chats_panes_act"])]
    assert len([row for row in rows if row["name"] == "notes"]) == 2  # any other server of that name stays apart
