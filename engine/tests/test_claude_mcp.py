import json
from subprocess import CompletedProcess

import pytest

from fire_engine import mcp_registration

APP = "claude-code"
NATIVE = {"type": "stdio", "command": "notes", "args": []}


@pytest.fixture
def adapter(monkeypatch):
    assert APP in mcp_registration.ARGV_ADAPTERS
    module = mcp_registration.ARGV_ADAPTERS[APP]
    monkeypatch.setattr(module, "LIVE_READBACK", True)
    return module


@pytest.mark.parametrize("raw", [
    {"url": "https://user:secret@example.invalid/mcp"}, {"url": "https://example.invalid/mcp?token=secret"},
    {"url": "https://example.invalid/secret"}, {"command": "notes", "args": ["secret"]},
    {"command": "notes", "env": {"KEY": "secret"}}, {"url": "https://example.invalid/mcp", "headers": {"A": "secret"}},
    {"url": "https://example.invalid/mcp", "oauth": {"clientSecret": "secret"}},
    {"command": "notes", "disabled_tools": ["write"]}, {"command": "notes", "allowedTools": ["read"]},
    {"command": "notes", "enabled_tools": []}, {"type": "sse", "url": "https://example.invalid/mcp"},
])
def test_dim_unsafe_or_unrepresentable_source(adapter, raw):
    config = mcp_registration.portable_config(raw)
    assert not (config and adapter.source_supported(raw) and adapter.native_config("notes", config))


def test_safe_targets(adapter):
    assert adapter.native_config("notes", {"command": "notes"}) == NATIVE
    assert adapter.native_config("notes", {"url": "https://example.invalid/mcp"}) == {
        "type": "http", "url": "https://example.invalid/mcp"}


@pytest.mark.parametrize("scope", ["project", "local", "managed"])
@pytest.mark.parametrize("remove", [False, True])
def test_shadowed_name_never_starts_cli(adapter, tmp_path, monkeypatch, scope, remove):
    profile = tmp_path / "profile"
    project = tmp_path / "project"
    profile.mkdir()
    project.mkdir()
    user = {"mcpServers": {"notes": NATIVE} if remove else {}, "projects": {str(project): {"enabledMcpjsonServers": ["other"]}}}
    if scope == "project":
        (project / ".mcp.json").write_text(json.dumps({"mcpServers": {"notes": NATIVE}}))
    if scope == "local":
        user["projects"][str(project)]["mcpServers"] = {"notes": NATIVE}
    if scope == "managed":
        (tmp_path / "managed-mcp.json").write_text(json.dumps({"mcpServers": {"notes": NATIVE}}))
    path = profile / ".claude.json"
    path.write_text(json.dumps(user))
    before = path.read_bytes()
    monkeypatch.setattr(adapter.subprocess, "run", lambda *a, **k: pytest.fail("CLI started"))
    with pytest.raises(ValueError):
        adapter.change("claude", profile, tmp_path, [project], "notes", NATIVE if remove else {"command": "notes"}, remove)
    assert path.read_bytes() == before


@pytest.mark.parametrize("mutation", ["case", "target", "scope", "race"])
def test_remove_rechecks_exact_user_and_independent_target(adapter, monkeypatch, tmp_path, mutation):
    path = tmp_path / ".claude.json"
    path.write_text(json.dumps({"mcpServers": {"notes": NATIVE}}))
    def run(argv, **kwargs):
        assert argv[-3:] == ["mcp", "get", "notes"]
        assert kwargs["env"]["DISABLE_AUTOUPDATER"] == "1"
        name = "Notes" if mutation == "case" else "notes"
        scope = "Local config" if mutation == "scope" else "User config (available in all your projects)"
        command = "other" if mutation == "target" else "notes"
        out = f"{name}:\n  Scope: {scope}\n  Status: ✘ Failed to connect\n  Type: stdio\n  Command: {command}\n  Args: \n"
        if mutation == "race":
            path.write_text(json.dumps({"mcpServers": {"notes": {**NATIVE, "command": "other"}}}))
        return CompletedProcess(argv, 0, out.encode(), b"")
    monkeypatch.setattr(adapter.subprocess, "run", run)
    with pytest.raises(ValueError):
        adapter.change("claude", tmp_path, tmp_path, [], "notes", NATIVE, True)


def test_without_a_sandbox_the_files_alone_say_what_changed(adapter, monkeypatch, tmp_path):
    """Windows and Linux: Claude Code's own reading would start the server, so it is never asked for one."""
    monkeypatch.setattr(adapter, "LIVE_READBACK", False)
    path, asked, writes = tmp_path / ".claude.json", [], True

    def run(argv, **kwargs):
        asked.append(argv[2:])
        if writes:
            path.write_text(json.dumps({"mcpServers": {"notes": NATIVE} if "add-json" in argv else {}}))
        return CompletedProcess(argv, 0, b"", b"")

    monkeypatch.setattr(adapter.subprocess, "run", run)
    change = lambda remove: adapter.change("claude", tmp_path, tmp_path, [], "notes",
                                            NATIVE if remove else {"command": "notes"}, remove)
    assert change(False) == {"registered": True} and change(True) == {"registered": False}
    assert asked == [["add-json", "--scope", "user", "notes", json.dumps(NATIVE)], ["remove", "--scope", "user", "notes"]]
    writes = False
    with pytest.raises(ValueError):  # it said yes and saved nothing
        change(False)


def test_live_readback_rejects_policy_block_even_when_target_matches(adapter):
    out = ("notes:\n  Scope: User config (available in all your projects)\n"
           "  Status: ✘ Blocked by managed policy\n  Type: stdio\n  Command: notes\n  Args: \n")
    assert not adapter.matches(CompletedProcess([], 0, out.encode(), b""), "notes", NATIVE)


def test_sensitive_vendor_field_stays_private_and_blocks_owner_request(tmp_path, monkeypatch):
    import asyncio
    from types import SimpleNamespace
    from fire_engine import mcp_connectors

    monkeypatch.setenv("HOME", str(tmp_path))
    monkeypatch.setenv("PI_CODING_AGENT_DIR", str(tmp_path))
    (tmp_path / "mcp.json").write_text(json.dumps({"mcpServers": {"notes": {
        "url": "https://example.invalid/mcp", "oauth": {"clientSecret": "secret-value"}}}}))
    app = SimpleNamespace(state=SimpleNamespace())
    row, _ = mcp_connectors.declared_servers(app, "pi", [], {}, [])[0]
    assert APP in row["copyUnavailableIn"]
    assert "secret-value" not in json.dumps(row)
    with pytest.raises(ValueError, match="command line"):
        asyncio.run(mcp_connectors.registration_source(app, [{"id": "pi"}], {
            "home": "pi", "id": row["id"], "identity": row["identity"]}, False, APP))


def test_inventory_and_mutation_select_the_same_legacy_user_file(adapter, tmp_path):
    from fire_engine import mcp_inventory

    (tmp_path / ".claude.json").write_text(json.dumps({"mcpServers": {"new": NATIVE}}))
    legacy = tmp_path / ".config.json"
    legacy.write_text(json.dumps({"mcpServers": {"old": NATIVE}}))
    rows = mcp_inventory.inventory(APP, [], environment={"CLAUDE_CONFIG_DIR": str(tmp_path)})
    assert [row["name"] for row in rows if row["scope"] == "user"] == ["old"]
    assert adapter.profile_file(tmp_path) == legacy


def test_missing_executable_does_not_prevent_removal_of_an_owned_copy(adapter, tmp_path, monkeypatch):
    path = tmp_path / ".claude.json"
    entry = {**NATIVE, "command": str(tmp_path / "uninstalled")}
    path.write_text(json.dumps({"mcpServers": {"notes": entry}}))
    def run(argv, **kwargs):
        if argv[-3:] == ["mcp", "get", "notes"]:
            if not json.loads(path.read_text())["mcpServers"]:
                return CompletedProcess(argv, 1, b"", b'No MCP server named "notes". Run `claude mcp add` to add one.')
            message = ("notes:\n  Scope: User config (available in all your projects)\n  Status: ✘ Failed to connect\n"
                       f"  Type: stdio\n  Command: {entry['command']}\n  Args: \n")
            return CompletedProcess(argv, 0, message.encode(), b"")
        assert argv[1:] == ["mcp", "remove", "--scope", "user", "notes"]
        path.write_text(json.dumps({"mcpServers": {}}))
        return CompletedProcess(argv, 0, b"", b"")
    monkeypatch.setattr(adapter.subprocess, "run", run)
    assert adapter.change("claude", tmp_path, tmp_path, [], "notes", entry, True) == {"registered": False}


@pytest.mark.parametrize("raw", [{"command": "notes", "env": {}, "tools": ["*"]},
                                 {"url": "https://example.invalid/mcp", "headers": {}}])
def test_empty_credential_maps_are_portable(adapter, raw):
    assert adapter.source_supported(raw)
    assert adapter.native_config("notes", mcp_registration.portable_config(raw))
