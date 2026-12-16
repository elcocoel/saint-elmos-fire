"""The read-only preview (fire_engine/preview_mode.py): off by default, never in a shipped build, and every write layer
refuses: routes, commands, Orca's RPC, the bridges, and the process itself."""
import json
import os
import subprocess
import sys
import textwrap
from pathlib import Path

import pytest

from fire_engine import preview_mode

ENGINE = Path(__file__).resolve().parents[1]


@pytest.fixture
def preview(monkeypatch):
    for name in ("FIRE_SHELL_VERSION", "FIRE_PAYLOAD_VERSION"):
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setenv(preview_mode.ENV, "1")


def test_off_by_default(monkeypatch):
    monkeypatch.delenv(preview_mode.ENV, raising=False)
    assert not preview_mode.on()


def test_a_shipped_engine_refuses_to_start_read_only(monkeypatch, preview):
    monkeypatch.setenv("FIRE_SHELL_VERSION", "0.1.4")
    assert not preview_mode.on()
    with pytest.raises(SystemExit):
        preview_mode.check_start()


def test_routes(preview):
    http = lambda method, path: {"type": "http", "method": method, "path": path}
    assert not preview_mode.refused_request(http("GET", "/api/settings/command-line"))
    for method, path in [("POST", "/api/settings/command-line"), ("POST", "/api/turn"), ("POST", "/api/projects/add"),
                         ("POST", "/api/homes/codex/window-tools"), ("POST", "/api/phone/pair"), ("PUT", "/api/voice-id"),
                         ("POST", "/api/update/restart"), ("POST", "/api/chats/x/rename"), ("POST", "/api/orca/open")]:
        assert preview_mode.refused_request(http(method, path)), path
    for path in ("/api/commands", "/api/settings/workspaces", "/api/layouts/main", "/api/chats/x/hide"):
        assert not preview_mode.refused_request(http("POST", path)), path
    socket = lambda path: {"type": "websocket", "path": path}
    assert preview_mode.refused_request(socket("/api/ws"))
    assert preview_mode.refused_request(socket("/api/terminals/ws"))
    assert not preview_mode.refused_request(socket("/ws/view-changes"))


def test_commands(preview):
    from fire_engine.world_routes import discover_entry
    write = {"name": "settings.codex.update", "effect": "write", "engine": "POST /api/commands", "family": "settings",
             "target": "settingsScope", "authority": "home"}
    listed = discover_entry(write, agent=False)
    assert listed["support"] == {"state": "supported", "note": preview_mode.MESSAGE}  # drawn as writable, refused on use

    assert preview_mode.command_allowed({"name": "chats.history", "effect": "read"})
    assert not preview_mode.command_allowed({"name": "settings.codex.update", "effect": "write"})
    assert not preview_mode.command_allowed({"name": "settings.mcp.register", "effect": "write"})
    assert preview_mode.command_allowed({"name": "settings.mcp.update", "effect": "write"})  # Fire's own tool choices


def test_orca_reads_only():
    for method in ("repo.list", "settings.get", "accounts.list", "agentSession.history", "stats.summary", "git.status",
                   "session.tabs.listAll", "agentSession.subscribe", "agentSession.conversationOutline"):
        assert preview_mode.orca_method_allowed(method), method
    for method in ("agentSession.send", "agentSession.create", "repo.add", "repo.update", "settings.set",
                   "project.update", "orchestration.check", "orchestration.inbox", "session.tabs.close", "agent.launch",
                   "aiVault.setSearchEnabled", "worktree.create", "sshTargets.update"):
        assert not preview_mode.orca_method_allowed(method), method


def test_bridges_reads_only():
    assert preview_mode.bridge_request_allowed("x-saint-elmo/world", {"kinds": ["settingsScope"]})
    assert preview_mode.bridge_request_allowed("x-saint-elmo/diff", {"operation": "read"})
    assert not preview_mode.bridge_request_allowed("x-saint-elmo/settings", {"operation": "update"})
    assert preview_mode.bridge_request_allowed("x-saint-elmo/closed", {"channel": "ahp-root://"})  # the closed fold
    assert not preview_mode.bridge_request_allowed("x-saint-elmo/close", {})
    assert not preview_mode.bridge_request_allowed("x-saint-elmo/reveal", {})
    assert not preview_mode.bridge_request_allowed("x-saint-elmo/queueResume", {})
    assert not preview_mode.bridge_request_allowed("x-saint-elmo/world", {"kinds": ["mcpServer"], "probeMcp": True})


def test_the_process_writes_only_into_its_folders(tmp_path):
    allowed, outside = tmp_path / "preview", tmp_path / "user"
    allowed.mkdir()
    outside.mkdir()
    (outside / "config.toml").write_text("model = 'x'\n")
    import sqlite3
    with sqlite3.connect(outside / "x.db") as db:
        db.execute("create table t (x)")
    script = textwrap.dedent(f"""
        import json, os, signal, sqlite3, subprocess, sys
        from fire_engine import preview_mode
        preview_mode.install_guard()
        out = {{}}
        def attempt(name, action):
            try:
                action()
                out[name] = "done"
            except PermissionError as exc:
                out[name] = str(exc)
        attempt("write inside", lambda: open({str(allowed / 'state.json')!r}, "w").write("{{}}"))
        attempt("write outside", lambda: open({str(outside / 'config.toml')!r}, "w").write("changed"))
        attempt("append outside", lambda: open({str(outside / 'config.toml')!r}, "a").write("changed"))
        attempt("read outside", lambda: open({str(outside / 'config.toml')!r}).read())
        attempt("rename outside", lambda: os.rename({str(outside / 'config.toml')!r}, {str(outside / 'moved')!r}))
        attempt("remove outside", lambda: os.remove({str(outside / 'config.toml')!r}))
        attempt("start an app", lambda: subprocess.run(["codex", "--version"]))
        attempt("ask ps", lambda: subprocess.run(["ps", "-p", str(os.getpid())], capture_output=True))
        attempt("signal another process", lambda: os.kill(1, signal.SIGTERM))
        attempt("database outside", lambda: sqlite3.connect("file:" + {str(outside / 'x.db')!r} + "?mode=ro", uri=True))
        attempt("database inside", lambda: sqlite3.connect({str(allowed / 'x.db')!r}).close())
        attempt("immutable read outside", lambda: sqlite3.connect("file:" + {str(outside / 'x.db')!r} + "?mode=ro&immutable=1", uri=True).close())
        # A settings reader (fire_engine/preview_settings.py) runs only as allowed, with HOME and its folder in the preview's.
        preview_mode.allow_reader("/bin/echo")
        inside_env = {{"HOME": {str(allowed)!r}, "PATH": "/bin"}}
        attempt("allowed reader", lambda: subprocess.run(["/bin/echo"], env=inside_env, cwd={str(allowed)!r}, capture_output=True))
        attempt("reader with the user's home", lambda: subprocess.run(["/bin/echo"], env={{"HOME": {str(outside)!r}}}, cwd={str(allowed)!r}))
        attempt("reader in the user's folder", lambda: subprocess.run(["/bin/echo"], env=inside_env, cwd={str(outside)!r}))
        attempt("reader without its env", lambda: subprocess.run(["/bin/echo"], cwd={str(allowed)!r}))
        print(json.dumps(out))
    """)
    env = {**os.environ, preview_mode.ENV: "1", preview_mode.WRITABLE_ENV: str(allowed)}
    for name in ("FIRE_SHELL_VERSION", "FIRE_PAYLOAD_VERSION"):
        env.pop(name, None)
    done = subprocess.run([sys.executable, "-c", script], cwd=ENGINE, env=env, capture_output=True, text=True, timeout=60)
    result = json.loads(done.stdout.strip().splitlines()[-1])
    refused = preview_mode.MESSAGE
    assert result == {
        "write inside": "done", "write outside": refused, "append outside": refused, "read outside": "done",
        "rename outside": refused, "remove outside": refused, "start an app": refused, "ask ps": "done",
        "signal another process": refused, "database outside": refused, "database inside": "done",
        "immutable read outside": "done", "allowed reader": "done", "reader with the user's home": refused,
        "reader in the user's folder": refused, "reader without its env": refused,
    }
    assert (outside / "config.toml").read_text() == "model = 'x'\n"
