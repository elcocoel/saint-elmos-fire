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


@pytest.mark.parametrize("app, command", [("cursor", "cursor-agent"), ("goose", "goose"), ("hermes", "hermes")])
@pytest.mark.parametrize("link", [False, True])
def test_a_command_the_apps_own_installer_put_there_is_registered_and_left_alone(tmp_path, monkeypatch, app, command, link):
    monkeypatch.setenv("HOME", str(tmp_path))
    monkeypatch.setenv("PATH", str(tmp_path / ".local/bin"))
    monkeypatch.setattr(command_line_tools, "installed_path", lambda *a: here)
    here = tmp_path / ".local/bin" / command
    program = tmp_path / "share/versions/1" / command if link else here
    for path in (here, program):
        path.parent.mkdir(parents=True, exist_ok=True)
    program.write_text("#!/bin/sh\n")
    program.chmod(0o755)
    if link:
        here.symlink_to(program)
    row = command_line_tools.registration(tmp_path, "darwin", app)
    assert (row["state"], row["commandPath"]) == ("registered", str(here))
    assert not (row["mutable"] or row["canRegister"] or row["managed"])  # nothing for Fire to remove or write over
