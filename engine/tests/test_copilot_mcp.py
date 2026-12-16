import asyncio
import json
from subprocess import CompletedProcess

import pytest

from connections.copilot import mcp
from fire_engine import mcp_connectors, mcp_registration

PUBLIC = {"command": "notes", "enabled_tools": ["read"]}
NATIVE = {"command": "notes", "args": [], "tools": ["read"], "type": "local"}


@pytest.mark.parametrize("declaration", [
    {"url": "https://reader:secret@example.invalid/mcp"},
    {"url": "https://example.invalid/mcp?token=secret"},
    {"url": "https://example.invalid/secret"},
    {"url": "https://example.invalid/mcp", "http_headers": {"Authorization": "secret"}},
    {"command": "notes", "env": {"API_KEY": "secret"}},
    {"command": "notes", "args": ["--token", "secret"]},
    {"command": "notes", "args": ["secret"]},
    {"command": "notes", "disabled_tools": ["write"]},
    {"command": "notes", "enabled_tools": ["read,write"]},
    {"command": "notes", "cwd": "/project"},
])
def test_unsupported_or_credential_bearing_inputs_never_start_cli(monkeypatch, tmp_path, declaration):
    monkeypatch.setattr(mcp.subprocess, "run", lambda *a, **kw: pytest.fail("CLI started"))
    with pytest.raises(ValueError):
        mcp.change("copilot", tmp_path, "notes", declaration, False)


@pytest.mark.parametrize("identity,source", [("notes", "plugin"), ("notes", "organization"),
                                            ("notes", "workspace"), ("Notes", "user")])
def test_requires_exact_user_readback_before_remove(monkeypatch, tmp_path, identity, source):
    (tmp_path / "mcp-config.json").write_text(json.dumps({"mcpServers": {"notes": NATIVE}}))
    def get(command, **kwargs):
        assert command[1:] == ["--no-auto-update", "mcp", "get", "notes", "--json"]
        assert kwargs["cwd"] != str(tmp_path)
        assert kwargs["env"]["COPILOT_HOME"] == str(tmp_path)
        assert kwargs["env"]["COPILOT_AUTO_UPDATE"] == "false"
        out = json.dumps({identity: {**NATIVE, "source": source, "enabled": True}}).encode()
        return CompletedProcess(command, 0, out, b"")
    monkeypatch.setattr(mcp.subprocess, "run", get)
    with pytest.raises(ValueError):
        mcp.change("copilot", tmp_path, "notes", NATIVE, True)


def test_independent_consent_and_exact_native_ownership(tmp_path, monkeypatch):
    async def run():
        store = mcp_registration.Registrations(tmp_path)
        store.save({**store.read(), "approved": ["codex"], "copies": {"notes": "codex-ownership"}})
        calls = []
        async def native(params):
            calls.append(params)
            return {"registered": not params["remove"]}
        add = {"app": "copilot", "source": {"home": "pi", "id": "notes"}}
        original = store.path.read_bytes()
        pending = await store.change(add, ("notes", PUBLIC), native)
        assert calls == [] and store.path.read_bytes() == original
        await store.change({**add, **pending}, ("notes", PUBLIC), native)
        assert store.read()["copies"] == {"notes": "codex-ownership", "copilot:notes": mcp_registration.digest(NATIVE)}
        remove = {"app": "copilot", "source": {"home": "copilot", "id": "notes"}, "remove": True}
        with pytest.raises(ValueError):
            await store.change(remove, ("notes", {**NATIVE, "tools": ["*"]}), native)
        pending = await store.change(remove, ("notes", NATIVE), native)
        await store.change({**remove, **pending}, ("notes", NATIVE), native)
        assert store.read()["copies"] == {"notes": "codex-ownership"}
        assert await store.change(add, ("notes", PUBLIC), native) == {"registered": True}
    asyncio.run(run())


def test_empty_allowlist_and_compatible_http_url():
    assert mcp.native_config("notes", {"url": "https://example.invalid/mcp", "enabled_tools": []}) == {
        "type": "http", "url": "https://example.invalid/mcp", "tools": []}
    assert "copilot" not in mcp_connectors.WRITABLE
