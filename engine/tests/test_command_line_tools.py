from pathlib import Path
import subprocess
from types import SimpleNamespace

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from fire_engine import command_line_tools


def test_register_repair_and_remove_only_the_managed_launcher(tmp_path, monkeypatch):
    binary = tmp_path / "app bundle" / "orca"
    binary.parent.mkdir()
    binary.write_text('#!/bin/sh\nprintf "%s" "$1"\n')
    binary.chmod(0o700)
    monkeypatch.setenv("PATH", str(tmp_path / ".local/bin"))
    monkeypatch.setattr(command_line_tools, "installed_path", lambda _app, _command: binary)
    app = FastAPI()
    app.state.lane = SimpleNamespace(allowed=None)
    command_line_tools.mount(app, home=tmp_path, platform="darwin")
    client = TestClient(app)
    route = "/api/settings/command-line"

    def status():
        return next(row for row in client.get(route).json()["apps"] if row["id"] == "orca")

    def write(row, action="register", **kwargs):
        return client.post(route, json={"app": "orca", "revision": row["revision"], "action": action}, **kwargs)

    missing = status()
    assert missing["state"] == "missing" and missing["mutable"] is True
    assert missing["skillCommand"] == f"'{binary}' skills install orca-cli"
    assert write(missing, headers={"Authorization": "Bearer agent"}).status_code == 403
    assert write(missing).status_code == 200
    launcher = Path(status()["commandPath"])
    assert launcher.is_file() and status()["state"] == "registered"
    assert status()["skillCommand"] == "orca skills install orca-cli"
    assert subprocess.check_output([launcher, "path with spaces"], text=True) == "path with spaces"
    assert write(missing).status_code == 409

    launcher.chmod(0o600)
    stale = status()
    assert stale["state"] == "repair"
    assert write(stale).status_code == 200 and status()["state"] == "registered"
    assert write(status(), "remove").status_code == 200
    assert status()["state"] == "missing" and not launcher.exists()

    launcher.write_text("Owner’s command")
    conflict = status()
    assert conflict["state"] == "conflict" and conflict["mutable"] is False
    assert write(conflict).status_code == 409
    assert launcher.read_text() == "Owner’s command"


def test_existing_native_command_stays_read_only(tmp_path, monkeypatch):
    binary = tmp_path / "codex"
    binary.touch(mode=0o700)
    monkeypatch.setenv("PATH", str(tmp_path))
    monkeypatch.setattr(command_line_tools, "installed_path", lambda _app, _command: binary)
    row = command_line_tools.registration(tmp_path, "linux", "codex")
    assert row["state"] == "registered" and row["mutable"] is False
    assert row["nativeCommandPath"] == str(binary)
    assert row["commandPath"] == str(binary)


@pytest.mark.parametrize("app, command, link", [
    ("cursor", "grok", True), *((app, command, link) for link in (False, True)
                                for app, command in (("cursor", "cursor-agent"), ("goose", "goose"), ("hermes", "hermes")))])
def test_a_command_the_apps_own_installer_put_there_is_registered_and_left_alone(tmp_path, monkeypatch, app, command, link):
    monkeypatch.setenv("HOME", str(tmp_path))
    monkeypatch.setenv("PATH", str(tmp_path / ".local/bin"))
    monkeypatch.setattr(command_line_tools, "installed_path", lambda *a: here)
    here = tmp_path / ".local/bin" / command
    # Grok Build is told from an older grok by its release file, as its installer links it.
    release = Path(".grok/downloads/agent-host-2.0.25-macos-aarch64") if command == "grok" else Path("share/versions/1") / command
    program = tmp_path / release if link else here
    for path in (here, program):
        path.parent.mkdir(parents=True, exist_ok=True)
    program.write_text("#!/bin/sh\n")
    program.chmod(0o755)
    if link:
        here.symlink_to(program)
    row = command_line_tools.registration(tmp_path, "darwin", app)
    assert (row["state"], row["commandPath"]) == ("registered", str(here))
    assert row["command"] == command
    assert not (row["mutable"] or row["canRegister"] or row["managed"])  # nothing for Fire to remove or write over


@pytest.mark.parametrize("app, command", [("codex", "codex"), ("claude-code", "claude")])
@pytest.mark.parametrize("system, state", [("darwin", "missing"), ("linux", "missing"), ("win32", "unavailable")])
def test_an_app_fire_connects_from_inside_another_app_is_installed(tmp_path, monkeypatch, app, command, system, state):
    """Codex inside ChatGPT, Claude Code inside Claude's own app: no command on the PATH, and the app is connected."""
    from fire_engine import connections

    program = tmp_path / "app" / command
    program.parent.mkdir()
    program.write_text("must not run")
    program.chmod(0o755)
    monkeypatch.setenv("PATH", str(tmp_path / "none"))
    monkeypatch.setattr(connections, "_which", lambda name, *, login=True: pytest.fail("asked the login shell") if login else None)
    monkeypatch.setattr(connections, "_extension_cli", lambda name: None)
    if app == "codex":
        monkeypatch.setattr(connections.desktop, "registered_app", lambda name: None)
        for finder in ("_codex_mac", "_codex_windows", "_codex_linux"):
            monkeypatch.setattr(connections, finder, lambda found: [program])
    else:
        monkeypatch.setattr(connections, "find_claude", lambda *, login=True: str(program))
    row = command_line_tools.registration(tmp_path, system, app)
    assert (row["state"], row["source"]) == (state, str(program))


@pytest.mark.parametrize("app", ["orca", "nod"])
@pytest.mark.parametrize("here, state", [(True, "unavailable"), (False, "uninstalled")])
def test_an_app_without_a_command_is_not_called_uninstalled(tmp_path, monkeypatch, app, here, state):
    monkeypatch.setenv("PATH", str(tmp_path / "none"))
    monkeypatch.setattr(command_line_tools, "installed_path", lambda *_: None)
    monkeypatch.setattr(command_line_tools.connected_updates, "desktop_app", lambda name: tmp_path if here else None)
    assert command_line_tools.registration(tmp_path, "win32", app)["state"] == state
