"""A short desktop PATH must not change which vendor launcher the user runs."""
from pathlib import Path

import pytest

from fire_engine import connections
from fire_engine.cli_launch import launch


def executable(path, source="#!/bin/sh\nexit 0\n"):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(source)
    path.chmod(0o700)
    return path


def test_login_shell_selection_beats_inactive_nvm_install(tmp_path, monkeypatch):
    active = executable(tmp_path / "custom prefix/bin/claude")
    inactive = executable(tmp_path / ".nvm/versions/node/v99/bin/claude")
    shell = executable(tmp_path / "shell", f"#!/bin/sh\nprintf '\\n__MINI_CLI__\\n%s\\n__MINI_PATH__%s\\n' '{active}' '{active.parent}'\n")
    monkeypatch.setattr(Path, "home", lambda: tmp_path)
    monkeypatch.setattr(connections, "PLACES", [inactive.parent])
    monkeypatch.setenv("PATH", "/usr/bin:/bin")
    monkeypatch.setenv("SHELL", str(shell))
    assert connections._which("claude") == str(active)
    assert connections.program_env(str(active))["PATH"] == str(active.parent)


def test_moved_launcher_rewrites_only_recipe(tmp_path):
    current = executable(tmp_path / "new/codex")
    original = connections.SHIPPED["codex"]
    from dataclasses import replace
    library = connections.Library(tmp_path, shipped={"codex": replace(original, find=lambda: str(current))})
    entry = {"name": "Work Codex", "agent": "codex", "setup": {"chat": "existing"}, "library": "codex",
             "recipe": library.recipe("codex", str(tmp_path / "old/codex"))}
    entry["recipe"]["env"]["CODEX_HOME"] = str(tmp_path / "work-profile")
    library._write("codex", entry)
    assert hasattr(library, "refresh_recipe")
    updated = library.refresh_recipe("codex", entry, failed=True)
    assert updated["setup"] == entry["setup"]
    assert updated["name"] == entry["name"]
    assert updated["recipe"]["env"]["CODEX_HOME"] == str(tmp_path / "work-profile")
    assert updated["recipe"]["env"]["CODEX_CLI"] == str(current)
    assert library._entry("codex") == updated


def test_windows_npm_shim_uses_matching_node_with_spaces(tmp_path, monkeypatch):
    import importlib.util
    spec = importlib.util.find_spec("fire_engine.cli_launch")
    assert spec is not None
    from fire_engine.cli_launch import launch
    prefix = tmp_path / "User Profile"
    node = executable(prefix / "node.exe")
    shim = executable(prefix / "codex.cmd", '@ECHO off\n"%dp0%\\node.exe" "%dp0%\\node_modules\\@openai\\codex\\bin\\codex.js" %*\n')
    entry = executable(prefix / "node_modules/@openai/codex/bin/codex.js")
    command, _ = launch([str(shim), "app-server"], system="win32")
    assert command == [str(node), str(entry), "app-server"]


#: What npm 11 writes for a package whose program is an .exe (its cmd-shim 8).
NPM_EXE_SHIM = ('@ECHO off\r\nGOTO start\r\n:find_dp0\r\nSET dp0=%~dp0\r\nEXIT /b\r\n:start\r\nSETLOCAL\r\n'
                'CALL :find_dp0\r\n"%dp0%\\node_modules\\{entry}"   %*\r\n')
#: What Fire sends an agent app, and what cmd cannot carry.
HARD_ARGUMENTS = ["-p", "--settings", '{"a": "b & c"}', 'He said "go"\nthen 100% | ^stop!']


@pytest.mark.parametrize("name, entry", [("claude", "@anthropic-ai\\claude-code\\bin\\claude.exe"),
                                         ("opencode", "opencode-ai\\bin\\opencode.exe")])
def test_windows_npm_shim_of_an_exe_runs_the_exe_itself(tmp_path, name, entry):
    prefix = tmp_path / "User Profile/npm"
    shim = executable(prefix / f"{name}.cmd", NPM_EXE_SHIM.format(entry=entry))
    program = executable(prefix.joinpath("node_modules", *entry.split("\\")))
    command, _ = launch([str(shim), *HARD_ARGUMENTS], system="win32")
    assert command == [str(program), *HARD_ARGUMENTS]


@pytest.mark.parametrize("entry, place", [
    ("gone\\bin\\gone.exe", None),  # the package is not there
    ("..\\outside.exe", "outside.exe"),  # there, and outside node_modules
])
def test_windows_npm_shim_never_runs_an_exe_that_is_missing_or_outside_node_modules(tmp_path, entry, place):
    shim = executable(tmp_path / "npm/tool.cmd", NPM_EXE_SHIM.format(entry=entry))
    (tmp_path / "npm/node_modules").mkdir()
    if place:
        executable(tmp_path / "npm" / place)
    with pytest.raises(ValueError):
        launch([str(shim), *HARD_ARGUMENTS], system="win32")


def test_private_npm_prefix_without_login_shell(tmp_path, monkeypatch):
    prefix = tmp_path / "My tools"
    cli = executable(prefix / "bin/claude")
    (tmp_path / ".npmrc").write_text("prefix=${MY_TOOL_PREFIX}\n")
    monkeypatch.setattr(Path, "home", lambda: tmp_path)
    monkeypatch.setattr(connections, "PLACES", [])
    monkeypatch.setenv("MY_TOOL_PREFIX", str(prefix))
    monkeypatch.setenv("PATH", "/usr/bin:/bin")
    monkeypatch.setenv("SHELL", "/bin/false")
    assert connections._which("claude") == str(cli)


def test_existing_custom_pin_survives_a_failed_launch(tmp_path):
    preferred = executable(tmp_path / "configured/wrapper")
    other = executable(tmp_path / "desktop/codex")
    from dataclasses import replace
    app = replace(connections.SHIPPED["codex"], find=lambda: str(other))
    library = connections.Library(tmp_path, shipped={"codex": app})
    assert library.connect("codex", program=str(preferred))[0] == 200
    entry = library._entry("codex")
    assert library.refresh_recipe("codex", entry, failed=True)["recipe"]["env"]["CODEX_CLI"] == str(preferred)


def test_codex_discovers_the_newest_compatible_local_editor_extension(tmp_path, monkeypatch):
    monkeypatch.setattr(Path, "home", lambda: tmp_path)
    monkeypatch.setattr(connections, "APP_DIRS", ())
    monkeypatch.setattr(connections, "_which", lambda name: None)
    monkeypatch.setattr(connections.desktop, "registered_app", lambda name: None)
    monkeypatch.setattr(connections.sys, "platform", "darwin")
    monkeypatch.setattr(connections.desktop.platform, "machine", lambda: "arm64")
    extensions = tmp_path / ".vscode/extensions"
    selected = executable(extensions / "openai.chatgpt-1.10.0-darwin-arm64/bin/aarch64-apple-darwin/codex")
    executable(extensions / "openai.chatgpt-1.9.0-darwin-arm64/bin/aarch64-apple-darwin/codex")
    executable(extensions / "openai.chatgpt-2.0.0-linux-arm64/bin/aarch64-unknown-linux-gnu/codex")
    assert connections.find_codex() == str(selected)
