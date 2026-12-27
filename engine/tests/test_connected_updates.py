import json

import pytest

from fire_engine.cli_launch import launch


@pytest.mark.parametrize(
    ("app", "env_key", "value"),
    [("claude-code", "DISABLE_AUTOUPDATER", "1"), ("pi", "PI_OFFLINE", "1"),
     ("opencode", "OPENCODE_DISABLE_AUTOUPDATE", "1")],
)
def test_child_cannot_inherit_an_enabled_updater(app, env_key, value):
    argv, env = launch(["/test/custom-program", "subcommand"], {env_key: "false"}, app=app)
    assert argv == ["/test/custom-program", "subcommand"]
    assert env[env_key] == value


def test_codex_disables_its_startup_update_prompt():
    argv, _ = launch(["/test/custom-program", "app-server", "--listen", "stdio://"], {}, app="codex")
    assert argv[1:4] == ["-c", "check_for_update_on_startup=false", "app-server"]
    assert argv[4:] == ["--listen", "stdio://"]


def test_copilot_disables_cached_version_handoff():
    argv, env = launch(["/test/custom-program", "mcp", "list"], {"COPILOT_AUTO_UPDATE": "true"}, app="copilot")
    assert argv[:3] == ["/test/custom-program", "--no-auto-update", "mcp"]
    assert env["COPILOT_AUTO_UPDATE"] == "false"


def test_gemini_uses_fire_copy_of_system_settings(tmp_path):
    original = tmp_path / "vendor" / "settings.json"
    original.parent.mkdir()
    original.write_text('{ // policy\n "general": {"enableAutoUpdate": true, "vimMode": true}, "tools": {"exclude": ["x"]}, }')
    argv, env = launch(["gemini", "--acp"], {"GEMINI_CLI_SYSTEM_SETTINGS_PATH": str(original),
                                           "FIRE_STATE": str(tmp_path / "fire")}, app="gemini")
    assert argv == ["gemini", "--acp"]
    overlay = env["GEMINI_CLI_SYSTEM_SETTINGS_PATH"]
    assert overlay.startswith(str(tmp_path / "fire"))
    assert env["GEMINI_CLI_SYSTEM_DEFAULTS_PATH"] == str(original.with_name("system-defaults.json"))
    assert json.loads(open(overlay).read()) == {
        "general": {"enableAutoUpdate": False, "enableAutoUpdateNotification": False, "vimMode": True},
        "tools": {"exclude": ["x"]},
    }
    assert '"enableAutoUpdate": true' in original.read_text()


def test_installed_metadata_is_read_without_launching(tmp_path):
    from fire_engine.connected_updates import npm_version

    root = tmp_path / "node_modules" / "@openai" / "codex"
    binary = root / "bin" / "codex.js"
    binary.parent.mkdir(parents=True)
    binary.write_text("throw new Error('must not run')")
    (root / "package.json").write_text('{"name":"@openai/codex","version":"0.172.0"}')
    assert npm_version(binary, ("@openai/codex",)) == "0.172.0"


def test_orca_browser_helper_prevents_full_update_hold(tmp_path, monkeypatch):
    import plistlib

    from fire_engine import connected_updates

    app = tmp_path / "Orca.app"
    info = app / "Contents" / "Info.plist"
    info.parent.mkdir(parents=True)
    info.write_bytes(plistlib.dumps({"CFBundleShortVersionString": "1.4.255"}))
    monkeypatch.setattr(connected_updates, "_discover", lambda *_: {"orca": app})

    row = next(row for row in connected_updates.inventory(home=tmp_path) if row["id"] == "orca")

    assert row["hold"] == "external"
    assert row["launchHeld"] is False
    assert "browser helper still checks for updates" in row["reason"]


@pytest.mark.parametrize("marker", ['"Copilot binary version: 1.0.31"', 'process.env.COPILOT_CLI_BINARY_VERSION="1.0.129";'])
def test_a_standalone_copilots_version_is_read_from_the_program_itself(tmp_path, marker):
    from fire_engine import connected_updates

    program = tmp_path / "copilot"
    program.write_bytes(b"\0" * 1024 + b'join(ae,"9.9.9")' + marker.encode() + b"\0" * 64)
    found = connected_updates.installation(connected_updates.sources()["copilot"], program, tmp_path)
    assert found["version"] == ("1.0.31" if "1.0.31" in marker else "1.0.129")


def test_opencodes_version_is_read_from_the_program_its_own_installer_puts_in_place(tmp_path):
    """Its installer leaves no package.json beside the program; the maker's build script writes the version into it."""
    from fire_engine import connected_updates

    program = tmp_path / ".opencode/bin/opencode"
    program.parent.mkdir(parents=True)
    _program(program)
    row = connected_updates.sources()["opencode"]
    program.write_bytes(b"\0" * 1024 + b"opencode/9.9.9 --smol --user-agent=opencode/latest/2.6.7/cli --use-system-ca --\0")
    assert connected_updates.installation(row, program, tmp_path)["version"] == "2.6.7"
    program.write_bytes(b"\0" * 64)
    assert connected_updates.installation(row, program, tmp_path)["version"] is None


def test_gooses_version_is_read_from_the_program_itself(tmp_path):
    from fire_engine import connected_updates

    program = _program(tmp_path / "goose")
    program.write_bytes(b"\0" * 1024 + b"goose-tutorial1.2.3 image/pnggoose/1.64.0 (+https://github.com/aaif-goose/goose)https" + b"\0" * 64)
    row = connected_updates.sources()["goose"]
    assert connected_updates.installation(row, program, tmp_path)["version"] == "1.64.0"
    program.write_bytes(b"\0" * 64)
    assert connected_updates.installation(row, program, tmp_path)["version"] is None


def test_pis_version_is_read_where_its_own_installer_writes_it(tmp_path):
    from fire_engine import connected_updates

    row, program = connected_updates.sources()["pi"], _program(tmp_path / "agent/bin/pi")
    assert connected_updates.installation(row, program, tmp_path)["version"] is None
    (tmp_path / "agent/install").mkdir()
    (tmp_path / "agent/install/current-version").write_text("1.12.0\n")
    assert connected_updates.installation(row, program, tmp_path)["version"] == "1.12.0"


def test_cursors_version_is_its_release_folder_on_each_system(tmp_path):
    from fire_engine import connected_updates

    row = connected_updates.sources()["cursor"]
    # Mac and Linux: ~/.local/bin/agent links to versions/<release>/cursor-agent.
    for release in ("2026.11.22-aaaaaaa", "2026.12.23-045d656"):
        _program(tmp_path / "share/versions" / release / "cursor-agent")
    link = tmp_path / "bin/agent"
    link.parent.mkdir()
    link.symlink_to(tmp_path / "share/versions/2026.11.22-aaaaaaa/cursor-agent")
    assert connected_updates.installation(row, link, tmp_path)["version"] == "2026.11.22-aaaaaaa"
    # Windows: agent.cmd beside versions starts the newest of them.
    shim = _program(tmp_path / "share/agent.cmd")
    (tmp_path / "share/versions/pending-launchers").mkdir()
    assert connected_updates.installation(row, shim, tmp_path)["version"] == "2026.12.23-045d656"
    assert connected_updates.installation(row, _program(tmp_path / "else/agent"), tmp_path)["version"] is None


def test_grok_builds_version_is_its_release_file_on_each_system(tmp_path):
    from fire_engine import connected_updates

    row = connected_updates.sources()["cursor"]
    # Mac and Linux: ~/.local/bin/grok -> ~/.grok/bin/grok -> ../downloads/agent-host-<release>-<system>.
    for release in ("2.0.9-linux-aarch64", "2.0.25-linux-aarch64"):
        _program(tmp_path / ".grok/downloads" / f"agent-host-{release}")
    link = tmp_path / ".grok/bin/grok"
    link.parent.mkdir()
    link.symlink_to("../downloads/agent-host-2.0.9-linux-aarch64")
    assert connected_updates.installation(row, link, tmp_path)["version"] == "2.0.9"
    # Windows: a copy beside the downloads; the newest of them is what the installer copied.
    assert connected_updates.installation(row, _program(tmp_path / ".grok/bin/agent-host.exe"), tmp_path)["version"] == "2.0.25"


def test_updates_names_the_newest_of_the_program_that_is_here(tmp_path, monkeypatch):
    import asyncio

    from fire_engine import connected_updates, connections

    present = _program(tmp_path / "downloads/agent-host-2.0.25-macos-aarch64")
    before = _program(tmp_path / "versions/2026.12.15-99da7c2/cursor-agent")
    asked = []
    monkeypatch.setattr(connected_updates, "release_endpoint", lambda kind, source, _: asked.append(source))
    for here, page in ((present, "https://x.ai/cli/unified/latest"), (before, "https://cursor.com/install"),
                       (None, "https://x.ai/cli/unified/latest")):
        asked.clear()
        monkeypatch.setattr(connections, "find_agent", lambda ident, login=True, here=here: str(here) if here else None)
        asyncio.run(connected_updates.latest_versions())
        assert [url for url, _ in (source for source in asked if isinstance(source, tuple))] == [page]


def test_the_newest_cursor_is_read_from_its_makers_install_page(monkeypatch):
    import contextlib
    import io

    from fire_engine import connected_updates

    page = b"#!/bin/bash\necho 'Installing...'\nDOWNLOAD_URL=\"https://downloads.cursor.com/lab/2026.12.23-045d656/${OS}/${ARCH}/a.tar.gz\"\n"
    row = connected_updates.sources()["cursor"]
    before, now = row["earlier"]["releaseScript"], row["releaseScript"]
    for script, body, said in ((before, page, "2026.12.23-045d656"), (before, b"<html>busy</html>", None),
                               (now, b"2.0.25\n", "2.0.25"), (now, b"<html>1.2.3</html>", None)):
        monkeypatch.setattr(connected_updates, "urlopen", lambda url, timeout, context: contextlib.closing(io.BytesIO(body)))
        connected_updates.release_endpoint.cache_clear()
        assert connected_updates.release_endpoint("script", (script["url"], script["version"]), 0) == said
    connected_updates.release_endpoint.cache_clear()


def test_what_fire_starts_of_goose_and_grok_build_never_updates_itself():
    from fire_engine import connected_updates

    for app, held in (("goose", {}), ("cursor", {"GROK_DISABLE_AUTOUPDATER": "1"})):
        command, env = [f"/x/{app}", "acp"], {"A": "b"}
        connected_updates.hold_updates(command, env, app)
        assert (command, env) == ([f"/x/{app}", "acp"], {"A": "b", **held})


def test_status_reads_are_owner_only_and_have_no_write_route(monkeypatch):
    from fastapi import FastAPI
    from fastapi.testclient import TestClient

    from fire_engine import connected_updates
    from fire_engine.homes.client import agent_request

    app = FastAPI()
    connected_updates.mount(app)
    monkeypatch.setattr(connected_updates, "inventory", lambda: [
        {"id": "codex", "installed": {"path": "/private/bin/codex", "version": "0.172.0"}}
    ])
    with TestClient(app) as client:
        response = client.get("/api/settings/updates")
        assert response.status_code == 200
        assert response.json() == {"apps": [{"id": "codex", "installed": {"version": "0.172.0"}}]}
        assert client.post("/api/settings/updates").status_code == 405
        token = agent_request.set(True)
        try:
            assert client.get("/api/settings/updates").status_code == 403
            assert client.get("/api/settings/updates/latest").status_code == 403
        finally:
            agent_request.reset(token)


def test_gemini_fails_closed_when_managed_settings_are_unreadable(tmp_path):
    system = tmp_path / "settings.json"
    system.write_text('{"general":')
    with pytest.raises(ValueError):
        launch(["gemini", "--acp"], {"GEMINI_CLI_SYSTEM_SETTINGS_PATH": str(system),
                                      "FIRE_STATE": str(tmp_path / "fire")}, app="gemini")
    assert not (tmp_path / "fire").exists()
    assert system.read_text() == '{"general":'


def test_paired_update_inventory_uses_the_configured_profile(tmp_path):
    from types import SimpleNamespace

    from fastapi import FastAPI
    from fastapi.testclient import TestClient

    from fire_engine import connected_updates

    (tmp_path / "orca-environments.json").write_text(json.dumps({
        "version": 1, "environments": [
            {"id": "scratch-pair", "name": "Scratch server", "orcadDeployment": {"sshTargetId": "private"}},
            {"id": "scratch-external", "name": "Outside Fire"},
        ],
    }))
    app = FastAPI()
    lane = SimpleNamespace(allowed=None, _chat=SimpleNamespace(rpc=SimpleNamespace(
        runtime_json=tmp_path / "orca-runtime.json")))
    app.state.lane = lane
    connected_updates.mount(app)
    with TestClient(app) as client:
        route = "/api/settings/updates/servers"
        assert client.get(route).json() == {"servers": [
            {"id": "scratch-pair", "name": "Scratch server", "managed": True},
            {"id": "scratch-external", "name": "Outside Fire", "managed": False},
        ]}
        assert client.get(route, headers={"Authorization": "Bearer scratch"}).status_code == 403
        lane.allowed = set()
        assert client.get(route).status_code == 403


def test_orca_release_choices_are_read_from_their_native_documents(tmp_path):
    import asyncio
    import sqlite3
    from types import SimpleNamespace

    from fire_engine.orca_screen_settings import desktop_preferences

    profile = tmp_path / "profiles" / "scratch"
    profile.mkdir(parents=True)
    (tmp_path / "orca-profile-index.json").write_text('{"activeProfileId":"scratch"}')
    with sqlite3.connect(profile / "profile-state.db") as db:
        db.execute("CREATE TABLE profile_state_documents(domain TEXT PRIMARY KEY, payload TEXT)")
        db.executemany("INSERT INTO profile_state_documents VALUES (?, ?)", [
            ("settings", json.dumps({"updateDelayDays": 7, "releaseChannel": "bad"})),
            ("ui", json.dumps({"releaseChannelOverride": "rc", "unrelated": "private"})),
        ])
    prefs = asyncio.run(desktop_preferences(SimpleNamespace(runtime_json=tmp_path / "orca-runtime.json")))
    assert prefs == {"updateDelayDays": 7, "releaseChannel": "rc"}


def _electron_app(root, executable, version):
    """An Electron app laid out the way electron-builder packages it: the executable beside resources/app.asar."""
    import struct

    program = root / executable
    program.parent.mkdir(parents=True, exist_ok=True)
    program.write_text("must not run")
    program.chmod(0o755)
    package = json.dumps({"name": "orca", "productName": "Orca", "version": version}).encode()
    header = json.dumps({"files": {"out": {"files": {}}, "package.json": {"size": len(package), "offset": "0"}}}).encode()
    padded = header + b"\0" * (-len(header) % 4)
    archive = root / "resources" / "app.asar"
    archive.parent.mkdir(parents=True, exist_ok=True)
    archive.write_bytes(struct.pack("<4I", 4, len(padded) + 8, len(padded) + 4, len(header)) + padded + package)
    return program


def _orca_row(tmp_path, monkeypatch, system):
    # This system's branch, and the platform layer's own lookup for it; the rest of the inventory runs as it is here.
    _as_system(monkeypatch, system)
    return _rows(tmp_path)["orca"]


def test_orca_is_found_where_its_linux_package_installs_it(tmp_path, monkeypatch):
    # deb and rpm: /opt/Orca/orca-ide, registered by orca-ide.desktop (electron-builder's linux.executableName).
    program = _electron_app(tmp_path / "opt" / "Orca", "orca-ide", "1.4.301")
    data = tmp_path / "share"
    (data / "applications").mkdir(parents=True)
    (data / "applications" / "orca-ide.desktop").write_text(f"[Desktop Entry]\nName=Orca\nExec={program} %U\n")
    monkeypatch.setenv("XDG_DATA_HOME", str(data))
    monkeypatch.setenv("XDG_DATA_DIRS", str(tmp_path / "none"))

    row = _orca_row(tmp_path, monkeypatch, "linux")

    assert row["installed"] == {"path": str(program), "version": "1.4.301", "available": True}
    assert row["hold"] == "external"


def test_orca_version_is_read_through_its_command_line_shim(tmp_path, monkeypatch):
    # The package's after-install links /usr/bin/orca-ide to /opt/Orca/resources/bin/orca-ide.
    from fire_engine import connected_updates

    _electron_app(tmp_path / "opt" / "Orca", "orca-ide", "1.4.301")
    shim = tmp_path / "opt" / "Orca" / "resources" / "bin" / "orca-ide"
    shim.parent.mkdir()
    shim.write_text("#!/bin/sh\n")
    assert connected_updates._asar_version(shim) == "1.4.301"


def test_orca_is_found_where_its_windows_installer_puts_it(tmp_path, monkeypatch):
    # NSIS, per user: %LOCALAPPDATA%\Programs\Orca\Orca.exe (electron-builder's win.executableName).
    local = tmp_path / "local"
    program = _electron_app(local / "Programs" / "Orca", "Orca.exe", "1.4.302")
    monkeypatch.setenv("LOCALAPPDATA", str(local))
    monkeypatch.setenv("APPDATA", str(tmp_path / "roaming"))

    row = _orca_row(tmp_path, monkeypatch, "win32")

    assert row["installed"]["path"] == str(program)
    assert row["installed"]["version"] == "1.4.302"


def test_a_damaged_app_archive_reads_as_no_version(tmp_path):
    from fire_engine import connected_updates

    program = _electron_app(tmp_path / "Orca", "Orca.exe", "1.4.302")
    (tmp_path / "Orca" / "resources" / "app.asar").write_bytes(b"\4\0\0\0\xff\xff\xff\x7f" + b"\0" * 8)
    assert connected_updates._asar_version(program) is None


def test_native_claude_code_version_comes_from_its_versions_folder(tmp_path, monkeypatch):
    # The native installer keeps each build at ~/.local/share/claude/versions/<version> and links ~/.local/bin/claude to it.
    from fire_engine import connected_updates

    build = tmp_path / ".local" / "share" / "claude" / "versions" / "2.1.42"
    build.parent.mkdir(parents=True)
    build.write_text("must not run")
    build.chmod(0o755)
    launcher = tmp_path / ".local" / "bin" / "claude"
    launcher.parent.mkdir(parents=True)
    launcher.symlink_to(build)
    monkeypatch.setattr(connected_updates, "_discover", lambda *_: {"claude-code": launcher})

    row = next(row for row in connected_updates.inventory(home=tmp_path) if row["id"] == "claude-code")

    assert row["installed"] == {"path": str(launcher), "version": "2.1.42", "available": True}


# Settings › Updates finds every app it lists the same way on every system, or platform_data.json says why not.
UPDATE_SYSTEMS = {"darwin": ("mac-arm64",), "win32": ("win-x64",), "linux": ("linux-x64", "linux-arm64")}


def _platform_data():
    from pathlib import Path

    return json.loads((Path(__file__).resolve().parents[1] / "fire_engine" / "platform_data.json").read_text())


def _program(path, text="must not run"):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text)
    path.chmod(0o755)
    return path


class _Registry:
    """winreg, holding only the values a test gives it."""
    HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE = "HKCU", "HKLM"

    def __init__(self, values=None):
        self.values = values or {}

    def OpenKey(self, hive, name):  # noqa: N802 (winreg's own name)
        import contextlib

        if (hive, name) not in self.values:
            raise FileNotFoundError(name)
        return contextlib.nullcontext((hive, name))

    def QueryValueEx(self, key, name):  # noqa: N802
        return self.values[key][name], 1


def _as_system(monkeypatch, system, registered=None):
    """The inventory as this system runs it: its branch of per-system data, the platform layer's own lookup for it."""
    import sys

    from fire_engine import connected_updates, desktop_platform

    keys = {"darwin": "mac", "win32": "windows", "linux": "linux"}
    monkeypatch.setattr(connected_updates, "for_system", lambda **cells: cells[keys[system]])
    monkeypatch.setattr(desktop_platform, "registered_app", lambda app: (registered or {}).get(app)
                        or desktop_platform._registered_app(app, system, -1))
    if system == "win32" and "winreg" not in sys.modules:
        monkeypatch.setitem(sys.modules, "winreg", _Registry())
    desktop_platform._registered_app.cache_clear()


def _rows(tmp_path):
    from fire_engine import connected_updates, desktop_platform

    try:
        rows = connected_updates.inventory(home=tmp_path / "home", paths=(tmp_path / "Applications",))
    finally:
        desktop_platform._registered_app.cache_clear()
    return {row["id"]: row for row in rows}


def _world(tmp_path, monkeypatch, system):
    """Every app Updates lists that ships on this system, installed where its own installer puts it.
    Returns {app: the program Updates should find}; no app is installed any other way."""
    import plistlib

    home, apps, commands = tmp_path / "home", tmp_path / "Applications", tmp_path / "bin"
    monkeypatch.setenv("HOME", str(home))
    monkeypatch.setenv("PATH", str(commands))
    for name in ("PNPM_HOME", "NVM_SYMLINK", "FNM_MULTISHELL_PATH", "VOLTA_HOME", "BUN_INSTALL", "NPM_CONFIG_PREFIX",
                 "npm_config_prefix", "XDG_CONFIG_HOME"):
        monkeypatch.delenv(name, raising=False)
    found = {ident: _program(commands / ident) for ident in ("codex", "copilot", "gemini", "pi", "opencode", "hermes", "goose")}
    release = _program(home / ".grok/downloads/agent-host-2.0.25-any")
    found["cursor"] = commands / "grok"
    found["cursor"].symlink_to(release)
    registered = {}
    if system != "win32":
        # Hermes's installer keeps its own Node in $HERMES_HOME/node/bin (hermes-agent tests/hermes_cli/test_uninstall_node_symlinks.py).
        for ident, program in (("hermes-codex", "codex"), ("hermes-claude", "claude"), ("hermes-gemini", "gemini")):
            found[ident] = _program(home / ".hermes" / "node" / "bin" / program)
    if system == "darwin":
        for name in ("Orca", "Nod"):
            info = apps / f"{name}.app" / "Contents" / "Info.plist"
            info.parent.mkdir(parents=True)
            info.write_bytes(plistlib.dumps({"CFBundleShortVersionString": "1.0.0"}))
            found[name.lower()] = apps / f"{name}.app"
        found["chatgpt-codex"] = _program(apps / "ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex")
        found["claude-code"] = _program(home / "Library/Application Support/Claude/claude-code/2.1.326/c4434d650cb3"
                                        / "claude.app/Contents/MacOS/claude")
    elif system == "win32":
        local, roaming = tmp_path / "local", tmp_path / "roaming"
        monkeypatch.setenv("LOCALAPPDATA", str(local))
        monkeypatch.setenv("APPDATA", str(roaming))
        found["orca"] = _program(local / "Programs/Orca/Orca.exe")
        # Nod's NSIS installer: InstallDir "$LOCALAPPDATA\Programs\nod" (n8n-io/nod desktop/scripts/windows-installer.nsi).
        found["nod"] = _program(local / "Programs/nod/nod.exe")
        # The Store package OpenAI.Codex carries app\resources\codex.exe (openai/codex#40843, #43162).
        package = tmp_path / "WindowsApps" / "OpenAI.Codex_26.901.6511.0_x64__2p2nqsd0c76g0"
        found["chatgpt-codex"] = _program(package / "app/resources/codex.exe")
        registered["codex"] = package
        # Claude's MSIX data root since 3.1623.0 (anthropics/claude-code#103860), holding its own Code download.
        found["claude-code"] = _program(local / "Claude-Data/claude_pzs8sxrjxfjjc/claude-code/2.1.150/claude.exe")
    else:
        data = tmp_path / "share"
        monkeypatch.setenv("XDG_DATA_HOME", str(data))
        monkeypatch.setenv("XDG_DATA_DIRS", str(tmp_path / "none"))
        orca = _program(tmp_path / "opt/Orca/orca-ide")
        chatgpt = _program(tmp_path / "usr/lib/chatgpt/chatgpt")
        for entry, program in (("orca-ide.desktop", orca), ("chatgpt.desktop", chatgpt)):
            (data / "applications").mkdir(parents=True, exist_ok=True)
            (data / "applications" / entry).write_text(f"[Desktop Entry]\nExec={program} %U\n")
        found["orca"] = orca
        # ChatGPT's Linux package keeps Codex at resources/codex beside the app (openai/codex#48417).
        found["chatgpt-codex"] = _program(chatgpt.parent / "resources/codex")
        # Claude's Linux app downloads Code to ~/.config/Claude/claude-code/<version>/claude (anthropics/claude-code#62720).
        found["claude-code"] = _program(home / ".config/Claude/claude-code/2.1.149/claude")
        # Nod's Flatpak, installed per user: /app/nod/nod (n8n-io/nod desktop/flatpak/io.n8n.Nod.yml).
        found["nod"] = _program(home / ".local/share/flatpak/app/io.n8n.Nod/current/active/files/nod/nod")
    _as_system(monkeypatch, system, registered)
    return found


def test_every_app_updates_lists_says_how_it_is_found_on_every_platform():
    from fire_engine.connected_updates import sources
    from fire_engine.desktop_platform import PLATFORM_KEYS

    data = _platform_data()
    updates = data["updates"]
    assert set(updates) == set(sources()), "each app Settings › Updates lists needs an \"updates\" entry, no more"
    for app, cells in updates.items():
        assert set(cells) == set(PLATFORM_KEYS), app
        for platform, cell in cells.items():
            assert ("found" in cell) != ("reason" in cell), f"{app} on {platform}: found, or a reason"
            if "reason" in cell:
                assert cell["reason"] in data["reasons"], f"{app} on {platform}"


@pytest.mark.parametrize("system", UPDATE_SYSTEMS)
def test_every_app_updates_lists_is_found_where_it_ships(tmp_path, monkeypatch, system):
    updates = _platform_data()["updates"]
    installed = _world(tmp_path, monkeypatch, system)
    ships = {app for app, cells in updates.items() if any("found" in cells[p] for p in UPDATE_SYSTEMS[system])}
    # An app declared found here has a made-up install in _world, and discovery finds it there; one that doesn't
    # ship here has a reason in platform_data.json instead.
    assert set(installed) == ships

    rows = _rows(tmp_path)

    for app in sorted(ships):
        assert rows[app]["installed"], f"{app} is not found on {system}"
        assert rows[app]["installed"]["path"] == str(installed[app]), app


def test_nod_is_found_in_the_folder_its_windows_installer_remembers(tmp_path, monkeypatch):
    # The installer lets the user choose the folder and keeps it in HKCU\Software\nod InstallDir; the app is unpacked.
    import sys

    folder = tmp_path / "D" / "Apps" / "Nod"
    program = _program(folder / "nod.exe")
    (folder / "resources/app").mkdir(parents=True)
    (folder / "resources/app/package.json").write_text('{"name":"nod-desktop","version":"0.10.15"}')
    monkeypatch.setenv("LOCALAPPDATA", str(tmp_path / "local"))
    monkeypatch.setenv("APPDATA", str(tmp_path / "roaming"))
    monkeypatch.setitem(sys.modules, "winreg", _Registry({("HKCU", r"Software\nod"): {"InstallDir": str(folder)}}))
    _as_system(monkeypatch, "win32")

    row = _rows(tmp_path)["nod"]

    assert row["installed"] == {"path": str(program), "version": "0.10.15", "available": True}


@pytest.mark.parametrize("chosen", [None, "Apps/hermes", "Apps/hermes/profiles/work"])
@pytest.mark.parametrize("system, own", [("win32", "local/hermes"), ("darwin", "home/.hermes"), ("linux", "home/.hermes")])
def test_hermes_version_is_read_where_hermes_lives(tmp_path, monkeypatch, system, own, chosen):
    # install.ps1 puts Hermes in %LOCALAPPDATA%\hermes, install.sh in ~/.hermes; HERMES_HOME moves it in both.
    installed = _world(tmp_path, monkeypatch, system)
    monkeypatch.delenv("HERMES_HOME", raising=False)
    if chosen:
        monkeypatch.setenv("HERMES_HOME", str(tmp_path / chosen))
    for folder, release in ((own, "1.1.1"), ("Apps/hermes", "1.2.0")):
        stamp = tmp_path / folder / "hermes-agent/install-stamp.json"
        stamp.parent.mkdir(parents=True)
        stamp.write_text(json.dumps({"displayVersion": release}))

    row = _rows(tmp_path)["hermes"]

    assert row["installed"] == {"path": str(installed["hermes"]), "version": "1.2.0" if chosen else "1.1.1", "available": True}


def test_nod_version_is_read_from_its_linux_flatpak(tmp_path, monkeypatch):
    files = tmp_path / "home/.local/share/flatpak/app/io.n8n.Nod/current/active/files/nod"
    program = _program(files / "nod")
    (files / "resources/app").mkdir(parents=True)
    (files / "resources/app/package.json").write_text('{"name":"nod-desktop","version":"0.10.15"}')
    monkeypatch.setenv("HOME", str(tmp_path / "home"))
    _as_system(monkeypatch, "linux")

    row = _rows(tmp_path)["nod"]

    assert row["installed"] == {"path": str(program), "version": "0.10.15", "available": True}


def test_claude_codes_newest_download_in_the_windows_app_is_found_with_its_version(tmp_path, monkeypatch):
    # The app keeps each Code release under claude-code/<version>/, some with a checksum folder inside.
    local = tmp_path / "local"
    monkeypatch.setenv("LOCALAPPDATA", str(local))
    monkeypatch.setenv("APPDATA", str(tmp_path / "roaming"))
    monkeypatch.setenv("PATH", str(tmp_path / "none"))
    root = local / "Claude-Data/claude_pzs8sxrjxfjjc/claude-code"
    _program(root / "2.1.99/claude.exe")
    newest = _program(root / "2.1.150/c141a31688d6/claude.exe")
    (root / "2.1.200").mkdir()  # a download still in progress has no program yet
    _as_system(monkeypatch, "win32")

    row = _rows(tmp_path)["claude-code"]

    assert row["installed"] == {"path": str(newest), "version": "2.1.150", "available": True}


def _installed(tmp_path, monkeypatch, ident, path):
    from fire_engine import connected_updates

    monkeypatch.setattr(connected_updates, "_discover", lambda *_: {ident: path})
    return next(row for row in connected_updates.inventory(home=tmp_path) if row["id"] == ident)["installed"]["version"]


@pytest.mark.parametrize("release", ["2.1.358", "2.2.0-beta.1"])
def test_claude_codes_version_is_read_from_the_copy_its_windows_installer_makes(tmp_path, monkeypatch, release):
    # On Windows ~/.local/bin/claude.exe is a copy, not a link to versions/<version>. The words are 2.1.358's own.
    words = f"third-party providersClaude-User (claude-code/{release}; +https://support.anthropic.com/)[gateway"
    program = _program(tmp_path / ".local/bin/claude.exe", "update available: 9.9.9\0" + words)
    assert _installed(tmp_path, monkeypatch, "claude-code", program) == release


@pytest.mark.parametrize("ident", ["codex", "chatgpt-codex"])
@pytest.mark.parametrize("release, after", [("0.180.0-alpha.5.1", "version response exceeds"), ("0.179.0", "version response exceeds"),
                                            ("0.180.0", "cli\\src\\doctor\\updates.rs")])
def test_codexs_version_is_read_from_the_program_when_nothing_is_written_beside_it(tmp_path, monkeypatch, ident, release, after):
    # ChatGPT for Linux and Windows brings resources/codex alone. What follows the number is what follows it in those programs.
    program = _program(tmp_path / "usr/lib/chatgpt/resources/codex", f"~0.1.0`\0codex-doctor/{release}{after}")
    assert _installed(tmp_path, monkeypatch, ident, program) == release


@pytest.mark.parametrize("ident, inside", [("chatgpt-codex", "CodexCLI.app/Contents/MacOS/codex"), ("codex", "bin/codex")])
def test_codexs_version_is_read_where_its_package_writes_it(tmp_path, monkeypatch, ident, inside):
    # ChatGPT.app's codex-cli, and OpenAI's own installer: ~/.codex/packages/standalone/releases/<release>/bin/codex.
    program = _program(tmp_path / "codex-cli" / inside)
    if ident == "chatgpt-codex":
        program = _program(tmp_path / "codex-cli/CodexCLI.app/Contents/MacOS/codex")
    (tmp_path / "codex-cli/codex-package.json").write_text('{"version": "0.180.0-alpha.5.1"}')
    assert _installed(tmp_path, monkeypatch, ident, program) == "0.180.0-alpha.5.1"


def test_a_command_fire_registered_is_not_another_codex(tmp_path, monkeypatch):
    from fire_engine import command_line_tools

    found = _world(tmp_path, monkeypatch, "linux")
    found["codex"].write_text(command_line_tools.launcher_text(found["chatgpt-codex"]))
    rows = _rows(tmp_path)
    assert rows["codex"]["installed"] is None and rows["chatgpt-codex"]["installed"]["path"] == str(found["chatgpt-codex"])
