import asyncio
import json
import os
from pathlib import Path

import pytest

from connections.opencode import mcp
from fire_engine import mcp_connectors, mcp_registration
from saint_elmo_kit.host import RpcError


LOCAL = {"type": "local", "command": ["/bin/echo"]}
SOURCE = {"command": "/bin/echo"}


@pytest.fixture
def profile(tmp_path, monkeypatch):
    config = tmp_path / "config" / "opencode"
    config.mkdir(parents=True)
    monkeypatch.setenv("HOME", str(tmp_path / "home"))
    monkeypatch.setenv("XDG_CONFIG_HOME", str(config.parent))
    for key in ("OPENCODE_CONFIG", "OPENCODE_CONFIG_CONTENT", "OPENCODE_CONFIG_DIR",
                "OPENCODE_CONFIG_PROJECT_DISABLE", "OPENCODE_DISABLE_PROJECT_CONFIG"):
        monkeypatch.delenv(key, raising=False)
    return config


def change(profile, *, remove=False, config=None, folders=(), program="opencode"):
    args = {"name": "notes", "config": config or (LOCAL if remove else SOURCE), "remove": remove}
    return asyncio.run(mcp.change(program, folders, args))


def test_open_code_is_a_native_destination():
    assert mcp_registration.NATIVE_APPS["opencode"] == "OpenCode"
    assert "opencode" in mcp_registration.APPS


@pytest.mark.parametrize("raw", [
    {"command": "notes", "args": ["credential"]},
    {"command": "notes", "env": {"SECRET": "credential"}},
    {"url": "https://example.invalid/mcp", "headers": {"Authorization": "credential"}},
    {"url": "https://example.invalid/mcp?key=credential"},
    {"url": "https://user:credential@example.invalid/mcp"},
    {"url": "https://example.invalid/mcp", "oauth": {"clientSecret": "credential"}},
    {"url": "https://example.invalid/mcp", "type": "sse"},
    {"command": "notes", "enabled_tools": ["read"]},
])
def test_unrepresentable_or_sensitive_targets_are_refused(raw):
    portable = mcp_registration.portable_config(raw)
    assert not (portable and mcp.source_supported(raw) and mcp.native_config("notes", portable))


@pytest.mark.parametrize("relative", ["opencode.json", ".opencode/opencode.jsonc"])
@pytest.mark.parametrize("remove", [False, True])
def test_refuses_project_shadow_before_launch(profile, tmp_path, monkeypatch, relative, remove):
    path = profile / "opencode.json"
    path.write_text(json.dumps({"mcp": {"servers": {"notes": LOCAL}}} if remove else {}))
    before = path.read_bytes()
    folder = tmp_path / "workspace" / "packages" / "app"
    folder.mkdir(parents=True)
    collision = tmp_path / "workspace" / relative
    collision.parent.mkdir(exist_ok=True)
    collision.write_text('{"mcp":{"notes":{"type":"local","command":["false"],"enabled":false}}}')
    monkeypatch.setattr(mcp, "run_cli", lambda *args: pytest.fail("OpenCode was launched"))
    with pytest.raises(RpcError, match="project"):
        change(profile, remove=remove, folders=[folder])
    assert path.read_bytes() == before


def test_inventory_matches_v2_file_names_and_mixed_flat_and_nested_mcp(profile):
    (profile / "config.json").write_text('{"mcp":{"ignored":{"type":"local","command":["ignored"]}}}')
    (profile / "opencode.jsonc").write_text(
        '{"mcp":{"flat":{"type":"local","command":["flat"]},'
        '"servers":{"enabled":{"type":"local","command":["nested"]}}, "timeout":{}}}')
    rows = mcp_connectors.inventory("opencode", [])
    assert [(row["name"], row["sourceFile"]) for row in rows] == [
        ("flat", "opencode.jsonc"), ("enabled", "opencode.jsonc")]


def test_remove_refuses_changed_exact_entry_before_launch(profile, monkeypatch):
    path = profile / "opencode.json"
    path.write_text('{"mcp":{"servers":{"notes":{"type":"local","command":["changed"]}}}}')
    before = path.read_bytes()
    monkeypatch.setattr(mcp, "run_cli", lambda *args: pytest.fail("OpenCode was launched"))
    with pytest.raises(RpcError, match="changed"):
        change(profile, remove=True)
    assert path.read_bytes() == before


def test_remove_preserves_concurrent_edit(profile, monkeypatch):
    path = profile / "opencode.jsonc"
    initial = json.dumps({"mcp": {"servers": {"notes": LOCAL}}})
    path.write_text(initial)
    concurrent = initial + "\n// another editor\n"

    def readback(*args):
        path.write_text(concurrent)

    monkeypatch.setattr(mcp, "run_cli", lambda *args: b"opencode v2.3.2")
    monkeypatch.setattr(mcp, "verify", readback)
    with pytest.raises(RpcError, match="changed"):
        change(profile, remove=True)
    assert path.read_text() == concurrent


@pytest.mark.skipif(not os.environ.get("FIRE_TEST_OPENCODE"), reason="Installed OpenCode not selected")
@pytest.mark.parametrize("has_both", [False, True])
def test_native_global_writer_uses_opencode_json_and_keeps_retired_config(profile, has_both):
    cli = os.environ["FIRE_TEST_OPENCODE"]
    retired = profile / "config.json"
    legacy = '{"mcp":{"notes":{"type":"local","command":["/bin/false"]}}}\n'
    retired.write_text(legacy)
    plain = profile / "opencode.json"
    annotated = profile / "opencode.jsonc"
    if has_both:
        plain.write_text('{"mcp":{"servers":{}}}\n')
        annotated.write_text('// Unrelated higher-precedence configuration.\n{}\n')
    assert change(profile, config={"url": "https://example.invalid/mcp"}, program=cli) == {"registered": True}
    rows = mcp_connectors.inventory("opencode", [])
    assert [(row["name"], row["sourceFile"]) for row in rows] == [("notes", "opencode.json")]
    assert retired.read_text() == legacy
    assert annotated.exists() == has_both
    expected = {"type": "remote", "url": "https://example.invalid/mcp"}
    assert change(profile, remove=True, config=expected, program=cli) == {"registered": False}
    assert not mcp_connectors.inventory("opencode", [])
    assert retired.read_text() == legacy


@pytest.mark.skipif(not os.environ.get("FIRE_TEST_OPENCODE"), reason="Installed OpenCode not selected")
def test_native_add_and_remove_preserve_jsonc_and_never_start_marker(profile, tmp_path):
    cli = os.environ["FIRE_TEST_OPENCODE"]
    assert Path.home() == tmp_path / "home"
    project = tmp_path / "project"
    project.mkdir()
    marker = tmp_path / "started"
    script = tmp_path / "mark"
    script.write_text(f"#!/bin/sh\ntouch '{marker}'\n")
    script.chmod(0o700)
    config = {"command": str(script)}
    expected = {"type": "local", "command": [str(script)]}
    path = profile / "opencode.jsonc"
    original = ('// keep this header\r\n{\r\n  "update": "disable",\r\n  "mcp": {\r\n'
                '    "legacy": {"type":"local","command":["/bin/false"],"enabled":false},\r\n'
                '    "servers": {\r\n'
                '      // Keep this comment and this old entry exactly.\r\n'
                '      "other" : {"type":"local","command":["/bin/false"],"disabled":true},\r\n'
                '    },\r\n  },\r\n}\r\n').encode()
    path.write_bytes(original)
    assert change(profile, config=config, folders=[project], program=cli) == {"registered": True}
    assert not marker.exists()
    after_add = path.read_bytes()
    assert after_add.replace(b',\r\n      "notes": ' + json.dumps(expected).encode(), b"") == original
    assert change(profile, remove=True, config=expected, folders=[project], program=cli) == {"registered": False}
    assert path.read_bytes() == original
    assert not marker.exists()
