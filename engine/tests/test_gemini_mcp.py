import asyncio
import json
from subprocess import CompletedProcess, DEVNULL, STDOUT

import pytest

from fire_engine import mcp_registration

mcp = mcp_registration.gemini_mcp
NATIVE = {"command": "notes", "args": []}
HEADER = "Warning: MCP servers are configured but disabled because this folder is untrusted.\nConfigured MCP servers:\n"
ROW = "○ notes: notes  (stdio) - Disabled"
EMPTY = "No MCP servers configured.\n"


def write(path, data):
    path.parent.mkdir(exist_ok=True, parents=True)
    path.write_text(json.dumps(data))


@pytest.mark.parametrize("config", [
    {"url": "https://user:SECRET@example.invalid/mcp"}, {"url": "https://example.invalid/mcp?key=SECRET"},
    {"url": "https://example.invalid/SECRET"}, {"url": "https://example.invalid/mcp", "http_headers": {"key": "SECRET"}},
    {"command": "notes", "args": ["SECRET"]}, {"command": "notes", "env": {"key": "SECRET"}},
    {"command": "notes", "env_vars": ["SECRET"]}, {"command": "notes", "cwd": "/project"},
    {"command": "notes", "enabled_tools": []}, {"command": "notes", "disabled_tools": ["--trust"]},
])
def test_secrets_and_unrepresentable_settings_stay_out_of_argv(tmp_path, monkeypatch, config):
    monkeypatch.setattr(mcp.subprocess, "run", lambda *a, **kw: pytest.fail("CLI started"))
    assert mcp.native_config("notes", config) is None
    with pytest.raises(ValueError, match="safely"):
        mcp.change("gemini", tmp_path, (), "notes", config, False)


@pytest.mark.parametrize("listing", [EMPTY, HEADER + ROW.replace("notes:", "Notes:"),
                                     HEADER + ROW.replace("notes:", "notes (from library):"),
                                     HEADER + ROW.replace("notes  (stdio)", "other  (stdio)"),
                                     ROW.replace("Disabled", "Connected"), "unexpected output"])
def test_remove_requires_exact_independent_config_read(monkeypatch, tmp_path, listing):
    path = tmp_path / "settings.json"
    write(path, {"mcpServers": {"notes": NATIVE}})
    before = path.read_bytes()
    def run(argv, **kwargs):
        assert argv == ["gemini", "mcp", "list"]
        assert kwargs["stderr"] == STDOUT and kwargs["stdin"] == DEVNULL
        assert kwargs["env"]["GEMINI_CLI_TRUST_WORKSPACE"] == "false"
        assert kwargs["env"]["GEMINI_CLI_HOME"] == str(tmp_path.parent)
        return CompletedProcess(argv, 0, listing.encode())
    monkeypatch.setattr(mcp.subprocess, "run", run)
    with pytest.raises(ValueError):
        mcp.change("gemini", tmp_path, (), "notes", NATIVE, True)
    assert path.read_bytes() == before


@pytest.mark.parametrize("source", ["system", "defaults", "extension", "linked", "admin"])
@pytest.mark.parametrize("remove", [True, False])
def test_other_scopes_own_the_name_even_if_cli_prefers_user(monkeypatch, tmp_path, source, remove):
    profile = tmp_path / ".gemini"
    system, defaults = tmp_path / "system.json", tmp_path / "defaults.json"
    extension = profile / "extensions/demo"
    layer = {"system": system, "defaults": defaults, "extension": extension / "gemini-extension.json",
             "linked": tmp_path / "linked/gemini-extension.json", "admin": system}[source]
    if source == "linked":
        write(extension / ".gemini-extension-install.json", {"type": "link", "source": str(layer.parent)})
    write(layer, {"admin": {"mcp": {"requiredConfig": {"notes": {}}}}} if source == "admin" else {"mcpServers": {"notes": NATIVE}})
    if remove:
        write(profile / "settings.json", {"mcpServers": {"notes": NATIVE}})
    def run(argv, **kwargs):
        assert argv[1:] == ["mcp", "list"]
        return CompletedProcess(argv, 0, ((HEADER + ROW) if remove else EMPTY).encode())
    monkeypatch.setattr(mcp.subprocess, "run", run)
    with pytest.raises(ValueError):
        mcp.change("gemini", profile, (system, defaults), "notes", NATIVE, remove)


def test_digest_covers_native_shape_and_confirmation_covers_source(tmp_path):
    async def exercise():
        store = mcp_registration.Registrations(tmp_path)
        source = {"home": "pi", "id": "notes", "identity": "@original"}
        add = {"app": "gemini", "source": source}
        calls = []
        async def native(params):
            calls.append(params)
            return {"registered": not params["remove"]}
        config = {"command": "notes", "enabled_tools": ["read"]}
        ticket = await store.change(add, ("notes", config), native)
        assert calls == [] and not store.path.exists()
        with pytest.raises(ValueError):
            await store.change({**add, **ticket, "source": {**source, "identity": "@different"}}, ("notes", config), native)
        ticket = await store.change(add, ("notes", config), native)
        await store.change({**add, **ticket}, ("notes", config), native)
        assert store.read()["copies"] == {"gemini:notes": mcp_registration.digest({**NATIVE, "includeTools": ["read"]})}
        with pytest.raises(ValueError):
            await store.change({**add, "remove": True}, ("notes", NATIVE), native)
    asyncio.run(exercise())


def test_vendor_credentials_omitted_by_portable_projection_still_dim_gemini(monkeypatch, tmp_path):
    from fire_engine import mcp_connectors
    from types import SimpleNamespace
    monkeypatch.setenv("HOME", str(tmp_path))
    monkeypatch.setenv("XDG_CONFIG_HOME", str(tmp_path / ".config"))  # the registration reads this process's own
    monkeypatch.delenv("OPENCODE_CONFIG_DIR", raising=False)
    raw = {"type": "remote", "url": "https://example.invalid/mcp", "oauth": {"clientSecret": "PRIVATE"}}
    write(tmp_path / ".config/opencode/opencode.json", {"mcp": {"notes": raw}})
    app = SimpleNamespace(state=SimpleNamespace())
    public, _ = mcp_connectors.declared_servers(app, "opencode", [], {"XDG_CONFIG_HOME": str(tmp_path / ".config")}, [])[0]
    assert "gemini" in public["copyUnavailableIn"]
    assert "PRIVATE" not in json.dumps(public)
    with pytest.raises(ValueError, match="safely"):
        asyncio.run(mcp_connectors.registration_source(app, [{"id": "opencode"}], {
            "home": "opencode", "id": public["id"], "identity": public["identity"]}, False, "gemini"))


@pytest.mark.parametrize("policy", [{"allowed": []}, {"allowed": ["other"]}, {"excluded": [" Notes "]}])
def test_existing_policy_blocks_before_add(tmp_path, policy):
    write(tmp_path / "settings.json", {"mcp": policy})
    with pytest.raises(ValueError, match="policy blocks"):
        mcp.saved(tmp_path, (), "notes")


def test_edit_during_recheck_preserves_new_user_config(tmp_path, monkeypatch):
    path = tmp_path / "settings.json"
    write(path, {"mcpServers": {"notes": NATIVE}})
    def run(argv, **kwargs):
        assert argv[1:] == ["mcp", "list"]
        write(path, {"mcpServers": {"notes": {**NATIVE, "trust": True}}})
        return CompletedProcess(argv, 0, (HEADER + ROW).encode())
    monkeypatch.setattr(mcp.subprocess, "run", run)
    with pytest.raises(ValueError, match="changed"):
        mcp.change("gemini", tmp_path, (), "notes", NATIVE, True)
    assert json.loads(path.read_text())["mcpServers"]["notes"]["trust"] is True
