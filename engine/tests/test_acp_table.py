"""The shared ACP bridge reads one table (engine/connections/acp/agents.json): every launch-argument shape runs against
a fixture ACP process, the finder is driven by the rows, and a row shows in setup only when its program is found."""

from __future__ import annotations

import asyncio
import json
import os
import subprocess
import sys
from pathlib import Path
from types import SimpleNamespace

import pytest
from jsonschema import Draft202012Validator

from fire_engine import acp_agents, connections
from fire_engine.acp_client import AGENTS, AcpClient
from fire_engine.connections import Library, SHIPPED
from fire_engine.homes.supervisor import Homes
from saint_elmo_kit.host import Host

from test_connections import _program, _shipped, _until, root  # noqa: F401  (the fixture and helpers)

ROWS = acp_agents.rows()
NEW = [key for key in ROWS if key not in ("hermes", "cursor", "opencode")]
SCHEMA = json.loads((acp_agents.TABLE.parents[3] / "packages/saint-elmo-contract/world/schema/acp-agents.schema.json").read_text(encoding="utf-8"))


def test_every_row_and_every_word_of_a_dialect_is_one_the_schema_has():
    table = json.loads(acp_agents.TABLE.read_text(encoding="utf-8"))
    errors = [f"{table['agents'][error.absolute_path[1]]['id'] if len(error.absolute_path) > 1 else 'agents.json'}: "
              f"{'.'.join(map(str, list(error.absolute_path)[2:]))} {error.message}" for error in Draft202012Validator(SCHEMA).iter_errors(table)]
    assert errors == []
    row, dialect = (SCHEMA["$defs"][name]["properties"] for name in ("row", "dialect"))
    code = "".join(path.read_text(encoding="utf-8") for path in Path(acp_agents.__file__).parent.glob("acp_*.py"))
    assert [word for word in dialect if f'"{word}"' not in code] == [], "a word nothing reads"
    assert [word for word in dialect if not any(
        word in (program.get("dialect") or {}) for row in table["agents"] for program in (row, row.get("earlier") or {}))] == [], "a word no app has"
    assert not any(app in dialect or app in row for app in ROWS), "a word names no app"


def test_the_table_is_complete_and_every_row_cites_its_source():
    assert [*ROWS][:3] == ["hermes", "cursor", "opencode"]
    envs = [row["programEnv"] for row in ROWS.values()]
    assert len(set(envs)) == len(envs)
    for key, row in ROWS.items():
        assert row["id"] == key and row["programs"] and isinstance(row["launch"], list)
        assert row["source"].startswith("http") or "registry" in row["source"], key
        assert row["verified"] in (True, False) and isinstance(row["checked"], str) and row["checked"], key
        assert all(kind in ("stamp", "sidecar", "folders") for kind in (hint["kind"] for hint in row["find"]))
    # What the three shipped before is unchanged.
    assert {key: (ROWS[key]["launch"], ROWS[key]["programEnv"]) for key in ("hermes", "cursor", "opencode")} == {
        "hermes": (["acp"], "HERMES_CLI"), "cursor": (["acp"], "CURSOR_CLI"), "opencode": (["acp"], "OPENCODE_CLI")}
    assert AGENTS == {key: row["name"] for key, row in ROWS.items()}
    assert set(AGENTS) <= set(SHIPPED)


def test_each_launch_shape_is_in_the_table():
    shapes = {tuple(row["launch"]) for row in ROWS.values()}
    assert {("acp",), ("--acp",), ()} <= shapes  # `()`: a separate executable (vibe-acp)
    assert ROWS["vibe"]["programs"] == ["vibe-acp"] and ROWS["vibe"]["launch"] == []


@pytest.mark.parametrize("agent", list(ROWS))
def test_the_client_starts_each_agent_the_way_its_row_says(root, monkeypatch, agent):
    """Every row's launch arguments reach the process (the fixture asserts its own argv equals the row's)."""
    monkeypatch.setenv("FAKE_ACP_ARGV", json.dumps((["--no-auto-update"] if agent == "copilot" else []) + ROWS[agent]["launch"]))
    program = _program(root, ROWS[agent]["programs"][0], "fake_acp.py")

    async def run():
        client = AcpClient()
        try:
            info = await client.start(program, dict(os.environ), agent=agent)
            assert info["protocolVersion"] == 1 and client.capabilities["loadSession"]
        finally:
            await client.close()

    asyncio.run(asyncio.wait_for(run(), 10))


@pytest.mark.parametrize("agent", ["hermes", "copilot", "vibe"])  # `acp`, `--acp`, vibe-acp
def test_the_shared_bridge_connects_each_launch_shape_and_runs_a_turn(root, monkeypatch, agent):
    from fire_engine.connection_setup import ConnectionSetup
    from fire_engine.homes.chat import HomesChat

    monkeypatch.setenv("FAKE_ACP_ARGV", json.dumps((["--no-auto-update"] if agent == "copilot" else []) + ROWS[agent]["launch"]))
    monkeypatch.setenv(acp_agents.TRY_ENV, agent)  # a row being checked shows although it isn't verified yet
    library = Library(root, shipped=_shipped(agent, _program(root, ROWS[agent]["programs"][0], "fake_acp.py")))

    async def run():
        homes = Homes(root, root / "engine-state", tick_s=0.05, library=library)
        setup = ConnectionSetup(homes)
        await homes.start()
        try:
            row = next(row for row in await setup.listing() if row["id"] == agent)
            assert row["action"] == "connect" and row["name"] == ROWS[agent]["name"]
            assert (await setup.act(agent, "connect"))[0] == 200
            home = await _until(lambda: homes.connected(agent), 10, "ACP connected")
            entry = json.loads((root / "homes" / f"{agent}.json").read_text())
            assert entry["recipe"]["env"][ROWS[agent]["programEnv"]]
            client = home.link.client
            workspace = root / "sample project"
            workspace.mkdir()
            await client.request("createSession", {"channel": "ahp-session:/shape", "workingDirectories": [workspace.as_uri()]})
            lane = HomesChat(object(), homes)
            sid = f"{agent}~shape"
            where = await lane.chat_where(sid)
            assert (where["checkout"], where["path"], where["branch"], where["head"]) == (
                workspace.name, str(workspace), None, None)
            subprocess.run(["git", "init", "-q", "-b", "feature/sample", str(workspace)], check=True)
            assert (await lane.chat_where(sid))["branch"] == "feature/sample"
            subprocess.run(["git", "-c", "user.name=Test", "-c", "user.email=test@example.invalid",
                            "commit", "-qm", "Initial", "--allow-empty"], cwd=workspace, check=True)
            subprocess.run(["git", "checkout", "-q", "--detach"], cwd=workspace, check=True)
            detached = await lane.chat_where(sid)
            assert detached["branch"] is None and detached["head"] == subprocess.check_output(
                ["git", "rev-parse", "--short", "HEAD"], cwd=workspace, text=True).strip()
            assert (await lane.send(sid, "hello")).ok
            async with asyncio.timeout(5):
                while not (turns := (await client.subscribe("ahp-chat:/shape")).get("turns")):
                    await asyncio.sleep(0.05)
            assert turns[0]["responseParts"][0]["content"] == "Reply to hello"
        finally:
            await setup.close()
            await homes.close()

    asyncio.run(asyncio.wait_for(run(), 25))


@pytest.mark.parametrize("agent", NEW)
def test_a_new_agents_row_shows_only_when_its_program_is_found(root, monkeypatch, tmp_path, agent):
    monkeypatch.setenv("HOME", str(tmp_path / "home"))  # not what this computer's owner has installed
    monkeypatch.delenv("FIRE_LIBRARY", raising=False)
    monkeypatch.setenv(acp_agents.TRY_ENV, agent)  # the finder's part; the verified gate is tested below
    monkeypatch.setattr(connections, "_which", lambda name: None)
    monkeypatch.setattr(connections.desktop, "registered_app", lambda name: None)
    library = Library(root)
    assert agent not in {row["id"] for row in library.rows()}, "not on this machine: no row"
    program = f"/fake/{ROWS[agent]['programs'][-1]}"
    monkeypatch.setattr(connections, "_which", lambda name: program if name in ROWS[agent]["programs"] else None)
    assert connections.find_agent(agent) == program
    assert agent in {row["id"] for row in library.rows()}
    assert library.recipe(agent, program)["env"][ROWS[agent]["programEnv"]] == program
    # Detecting a program never offers an install of it.
    assert ROWS[agent]["installer"] is None


def test_the_finder_follows_the_rows_places(root, monkeypatch, tmp_path):
    """The three shipped agents are found where they were: PATH names, the Cursor install folders, OpenCode's sidecar."""
    monkeypatch.setattr(connections, "_which", lambda name: None)
    home = tmp_path / "home"
    share = home / ".local/share/cursor-agent/versions/1"
    share.mkdir(parents=True)
    real = share / "cursor-agent"
    real.write_text("#!/bin/sh\n")
    real.chmod(0o755)
    (home / ".local/bin").mkdir(parents=True)
    (home / ".local/bin/agent").symlink_to(real)
    monkeypatch.setenv("HOME", str(home))
    monkeypatch.setattr(connections.desktop, "registered_app", lambda name: None)
    assert connections.find_cursor() == str(home / ".local/bin/agent")
    # A generic `agent` that doesn't point into Cursor's install is not Cursor.
    (home / ".local/bin/agent").unlink()
    other = tmp_path / "other-agent"
    other.write_text("#!/bin/sh\n")
    other.chmod(0o755)
    (home / ".local/bin/agent").symlink_to(other)
    assert connections.find_cursor() is None


def test_the_installers_cursor_agent_link_is_grok_build(monkeypatch, tmp_path):
    """On a machine without the earlier program, Grok Build's installer links its old name to itself."""
    home = tmp_path / "home"
    commands = home / ".local/bin"
    release = _made(home / ".grok/downloads/agent-host-2.0.25-linux-aarch64")
    commands.mkdir(parents=True)
    (commands / "grok").symlink_to(release)
    (commands / "cursor-agent").symlink_to("grok")
    monkeypatch.setenv("HOME", str(home))
    monkeypatch.delenv(connections.OTHER_PROGRAM, raising=False)
    monkeypatch.setattr(connections, "_which", lambda name, **_: str(commands / name) if (commands / name).exists() else None)
    monkeypatch.setattr(connections.desktop, "registered_app", lambda name: None)
    assert connections.find_cursor() == str(commands / "grok")
    assert connections.other_program("cursor", str(commands / "grok")) is None, "no earlier program is here"
    assert acp_agents.is_present(ROWS["cursor"], str(commands / "cursor-agent"))
    earlier = _made(home / ".local/share/cursor-agent/versions/1/cursor-agent")
    (commands / "cursor-agent").unlink()
    (commands / "cursor-agent").symlink_to(earlier)
    assert connections.other_program("cursor", str(commands / "grok")) == str(commands / "cursor-agent")


def _made(path, words="#!/bin/sh\n"):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(words)
    path.chmod(0o755)
    return path


@pytest.mark.parametrize("system, app, inside", [
    ("darwin", "Goose.app", "Contents/Resources/bin/goose"),
    ("win32", "Goose/Goose.exe", "Goose/resources/bin/goose.exe"),
    ("linux", "goose/Goose", "goose/resources/bin/goose")])
def test_goose_is_found_when_only_its_desktop_app_is_here(root, monkeypatch, tmp_path, system, app, inside):
    """The desktop app brings its own goose: nothing else has to be installed."""
    monkeypatch.setenv("HOME", str(tmp_path / "home"))
    monkeypatch.setattr(connections, "_which", lambda name: None)
    monkeypatch.setattr(connections.sys, "platform", system)
    here = tmp_path / app
    here.mkdir(parents=True) if system == "darwin" else _made(here)
    program = _made(here / inside if system == "darwin" else tmp_path / inside)
    monkeypatch.setattr(connections.desktop, "registered_app", lambda name: here if name == "goose" else None)
    assert connections.find_agent("goose") == str(program)


def test_a_linux_package_linking_the_app_as_goose_still_gives_the_program(root, monkeypatch, tmp_path):
    """Goose's .deb makes /usr/bin/goose the desktop app: started with "acp" it would open a window."""
    monkeypatch.setenv("HOME", str(tmp_path / "home"))
    monkeypatch.setattr(connections.sys, "platform", "linux")
    app = _made(tmp_path / "lib/goose/Goose")
    _made(app.parent / "resources/app.asar")
    program = _made(app.parent / "resources/bin/goose")
    (tmp_path / "bin").mkdir()
    (tmp_path / "bin/goose").symlink_to(app)
    monkeypatch.setattr(connections, "_which", lambda name: str(tmp_path / "bin/goose"))
    monkeypatch.setattr(connections.desktop, "registered_app", lambda name: app if name == "goose" else None)
    assert connections.find_agent("goose") == str(program)
    # The maker's command-line tool beside it is taken first: the one the user runs in a terminal.
    own = _made(tmp_path / "home/.local/bin/goose")
    assert connections.find_agent("goose") == str(own)


def test_the_package_of_opencodes_app_gives_its_program_and_not_its_window(root, monkeypatch, tmp_path):
    """OpenCode's .deb and .rpm make /usr/bin/opencode the window and put the program in /usr/share: Connect started the window."""
    monkeypatch.setenv("HOME", str(tmp_path / "home"))
    monkeypatch.setattr(connections.sys, "platform", "linux")
    window = _made(tmp_path / "usr/bin/opencode")
    monkeypatch.setattr(connections, "_which", lambda name: str(window))
    monkeypatch.setattr(connections.desktop, "registered_app", lambda name: window if name == "opencode" else None)
    program = _made(tmp_path / "usr/share/opencode/opencode-cli")
    assert connections.find_agent("opencode") == str(program)
    assert "opencode" in {row["id"] for row in connections.bridge_suggestions([])}
    # The maker's command-line tool is taken first, wherever the PATH has it.
    own = _made(tmp_path / "home/.opencode/bin/opencode")
    monkeypatch.setattr(connections, "_which", lambda name: str(own))
    assert connections.find_agent("opencode") == str(own)


@pytest.mark.parametrize("window, program", [("opencode-desktop.exe", "opencode-cli.exe"),
                                             ("OpenCode.exe", "resources/opencode-cli.exe")])
def test_opencodes_windows_app_gives_the_program_it_brings(root, monkeypatch, tmp_path, window, program):
    """OpenCode's Windows installer names its window opencode-desktop.exe and puts the program beside it; the one
    before named it OpenCode.exe and kept the program in resources."""
    monkeypatch.setenv("LOCALAPPDATA", str(tmp_path))
    folder = tmp_path / "Programs/ai.opencode.desktop"
    app, own = _made(folder / window), _made(folder / program)
    connections.desktop._registered_app.cache_clear()
    found = connections.desktop._registered_app("opencode", "win32", -5)
    connections.desktop._registered_app.cache_clear()
    assert found == app
    monkeypatch.setattr(connections.sys, "platform", "win32")
    monkeypatch.setattr(connections, "_which", lambda name: None)
    monkeypatch.setattr(connections.desktop, "registered_app", lambda name: app if name == "opencode" else None)
    assert connections.find_agent("opencode") == str(own)


def test_the_database_tool_called_goose_is_not_goose(root, monkeypatch, tmp_path):
    """Another program has the name (github.com/pressly/goose): Fire passes it over, without running it."""
    monkeypatch.setenv("HOME", str(tmp_path / "home"))
    monkeypatch.setattr(connections.desktop, "registered_app", lambda name: None)
    other = _made(tmp_path / "go/bin/goose", "\x7fELF … path\tgithub.com/pressly/goose/v3/cmd/goose …")
    monkeypatch.setattr(connections, "_which", lambda name: str(other))
    assert connections.find_agent("goose") is None
    own = _made(tmp_path / "home/.local/bin/goose")
    assert connections.find_agent("goose") == str(own)


@pytest.mark.parametrize("system, entry", [("linux", "goose.desktop"), ("linux", "Goose.desktop"), ("win32", None)])
def test_the_goose_app_is_known_where_its_installer_puts_it(monkeypatch, tmp_path, system, entry):
    app = _made(tmp_path / ("Programs/Goose/Goose.exe" if system == "win32" else "lib/goose/Goose"))
    if entry:
        _made(tmp_path / "share/applications" / entry, f"[Desktop Entry]\nName=Goose\nExec={app} %U\n")
    monkeypatch.setenv("LOCALAPPDATA", str(tmp_path))
    monkeypatch.setenv("XDG_DATA_HOME", str(tmp_path / "share"))
    connections.desktop._registered_app.cache_clear()
    assert connections.desktop._registered_app("goose", system, -3) == app.resolve()


@pytest.mark.parametrize("app, name, program, own", [
    ("goose", "io.github.block.Goose", "lib/io.github.block.Goose/Goose", "lib/io.github.block.Goose/resources/bin/goose"),
    ("nod", "io.n8n.Nod", "nod/nod", None)])
def test_an_app_installed_as_a_flatpak_is_found_with_its_own_folders(root, monkeypatch, tmp_path, app, name, program, own):
    """Its entry starts flatpak, not the app; and its settings are in the sandbox's folders, wherever its program runs."""
    home = tmp_path / "home"
    flatpak = home / ".local/share/flatpak"
    window = _made(flatpak / "app" / name / "current/active/files" / program)
    entry = _made(flatpak / "exports/share/applications" / f"{name}.desktop", "[Desktop Entry]\nExec=/bin/sh run app %U\n")
    monkeypatch.setattr(connections.desktop.Path, "home", staticmethod(lambda: home))
    monkeypatch.setenv("HOME", str(home))
    monkeypatch.setenv("XDG_DATA_HOME", str(home / ".local/share"))
    monkeypatch.setenv("XDG_DATA_DIRS", str(flatpak / "exports/share"))
    connections.desktop._registered_app.cache_clear()
    try:
        assert connections.desktop._registered_app(app, "linux", -6) == window
    finally:
        connections.desktop._registered_app.cache_clear()
    assert connections.desktop.desktop_entry(app) == entry
    if own is None:
        return
    inside = _made(flatpak / "app" / name / "current/active/files" / own)
    monkeypatch.setattr(connections.desktop, "registered_app", lambda wanted: window if wanted == app else None)
    monkeypatch.setattr(connections.desktop, "node_platform", lambda: "linux")
    monkeypatch.setattr(connections.desktop, "for_system", lambda *, mac, windows, linux: linux)
    monkeypatch.setattr(connections, "_which", lambda name: None)
    assert connections.find_agent(app) == str(inside)
    kept = home / ".var/app" / name
    library = Library(root)
    recipe = library.recipe(app, str(inside))
    assert (recipe["env"]["XDG_CONFIG_HOME"], recipe["env"]["XDG_DATA_HOME"], recipe["env"]["XDG_STATE_HOME"]) == (
        str(kept / "config"), str(kept / "data"), str(kept / ".local/state"))
    # Another copy later: the sandbox's folders go with the Flatpak.
    after = library.recipe(app, str(_made(home / ".local/bin/goose")), previous=recipe)
    assert not [key for key in after["env"] if key.startswith("XDG_")]


@pytest.mark.parametrize("app, program", [("goose", "Goose.exe"), ("cursor", "Cursor.exe"), ("opencode", "OpenCode.exe"),
                                          ("claude", "Claude.exe"), ("orca", "Orca.exe")])
@pytest.mark.parametrize("field, value", [("InstallLocation", "{folder}"), ("DisplayIcon", "{folder}/{program},0"),
                                          ("DisplayIcon", '"{folder}/{program}"')])
def test_a_windows_app_in_a_folder_the_user_chose_is_found(monkeypatch, tmp_path, app, program, field, value):
    """Its installer lets the user choose the folder and writes it down for the system's own list of apps."""
    import contextlib
    import types

    window = _made(tmp_path / "D/Tools, mine" / app / program)
    listed = {"{other}": {"DisplayIcon": str(tmp_path / "gone/Other.exe")}, "{nothing}": {},
              "{app}": {field: value.format(folder=window.parent, program=program)}}
    uninstall = connections.desktop.UNINSTALL

    def open_key(hive, name):
        below = name.removeprefix(uninstall).lstrip("\\")
        if hive != "user" or not name.startswith(uninstall) or below and below not in listed:
            raise FileNotFoundError(name)
        return contextlib.nullcontext(below)

    def read(key, name):
        if name not in listed[key]:
            raise FileNotFoundError(name)
        return listed[key][name], 1

    monkeypatch.setitem(sys.modules, "winreg", types.SimpleNamespace(
        HKEY_CURRENT_USER="user", HKEY_LOCAL_MACHINE="system", OpenKey=open_key, QueryValueEx=read,
        QueryInfoKey=lambda key: (len(listed), 0, 0), EnumKey=lambda key, index: list(listed)[index]))
    monkeypatch.setenv("LOCALAPPDATA", str(tmp_path / "local"))
    monkeypatch.setenv("ProgramFiles", str(tmp_path / "programs"))
    connections.desktop._registered_app.cache_clear()
    try:
        assert connections.desktop._registered_app(app, "win32", -6) == window
    finally:
        connections.desktop._registered_app.cache_clear()


@pytest.mark.parametrize("action", ["install", "update"])
def test_a_step_on_the_makers_page_keeps_its_button_and_is_seen_when_done(root, monkeypatch, action):
    """No installer of Fire's for this app: its button opens its maker's page, and stays to open it again."""
    from fire_engine import connection_setup

    monkeypatch.setenv(acp_agents.TRY_ENV, "copilot")
    monkeypatch.setattr(connections, "_which", lambda name: None)
    monkeypatch.setattr(connections.desktop, "registered_app", lambda name: None)

    async def run():
        homes = Homes(root, root / "engine-state", tick_s=0.05, library=Library(root))
        setup = connection_setup.ConnectionSetup(homes)
        checked = asyncio.Event()

        async def resume(key):
            checked.set()

        try:
            setup.running = True
            setup._set("copilot", action)
            status, answer = await setup.act("copilot", action)
            assert status == 200 and answer["url"] == connection_setup.VENDOR_SETUP["copilot"]
            assert setup.pending["copilot"][0] == action
            row = next(row for row in setup.rows(homes.listing()) if row["id"] == "copilot")
            assert row["action"] == action and row["reason"] != "Finish this in the app"
            monkeypatch.setattr(setup, "resume", resume)
            await asyncio.wait_for(checked.wait(), 10)
        finally:
            await setup.close()
            await homes.close()

    asyncio.run(asyncio.wait_for(run(), 20))


def test_the_sign_in_check_is_the_rows_own_command(root, monkeypatch):
    from fire_engine import connection_setup

    calls = []

    async def fake_command(*args, **kwargs):
        calls.append(args)
        return 1, "", "Not logged in"

    monkeypatch.setattr(connection_setup, "command", fake_command)
    # A made-up check whose exit code alone says nothing: the words do.
    monkeypatch.setitem(ROWS["kimi"]["signIn"], "check", {"args": ["whoami", "--format", "json"], "exitMeansSignedOut": False})
    assert asyncio.run(connection_setup.account("kimi", "/fake/kimi")) == ("sign-in", None)
    assert calls == [("/fake/kimi", "whoami", "--format", "json")]
    # An agent whose row has no check command starts ACP and reads its auth methods (nothing is sent).
    monkeypatch.setenv("FAKE_ACP_ARGV", json.dumps(["--no-auto-update", *ROWS["copilot"]["launch"]]))
    program = _program(root, "copilot", "fake_acp.py")
    calls.clear()
    assert asyncio.run(connection_setup.account("copilot", program)) == (None, None)
    assert calls == []


def test_one_login_shell_answers_for_every_name_in_the_table(tmp_path, monkeypatch):
    """Many names must not mean as many shell startups: a counting shell is started once for the whole library."""
    count = tmp_path / "count"
    cli = tmp_path / "bin/gemini"
    cli.parent.mkdir()
    cli.write_text("#!/bin/sh\n")
    cli.chmod(0o755)
    shell = tmp_path / "shell"
    shell.write_text(f'#!/bin/sh\necho x >> "{count}"\nexport PATH="{cli.parent}:/usr/bin:/bin"\neval "$2"\n')
    shell.chmod(0o755)
    monkeypatch.setattr(connections, "PLACES", [])
    monkeypatch.setenv("HOME", str(tmp_path))
    monkeypatch.setenv("SHELL", str(shell))
    monkeypatch.setenv("PATH", "")
    monkeypatch.setattr(connections, "time", SimpleNamespace(monotonic=lambda: 100.0))  # its answer holds for ten seconds
    connections.rescan()
    found = {name: connections._which(name) for name in sorted(connections._login_names())}
    assert found["gemini"] == str(cli) and not [n for n, p in found.items() if p and n != "gemini"]
    assert count.read_text().count("x") == 1
    assert connections.program_env(str(cli))["PATH"].startswith(str(cli.parent))
    connections.rescan()


# ── sign-in: told apart from ready, for the agents that answer it ──────────────────────────────────────────────


def test_a_signed_out_cursor_is_told_by_its_own_status_command(root, monkeypatch):
    from fire_engine import connection_setup

    program = _program(root, "cursor-agent", "fake_acp.py")
    monkeypatch.delenv("CURSOR_API_KEY", raising=False)
    monkeypatch.delenv("CURSOR_AUTH_TOKEN", raising=False)
    monkeypatch.setenv("FAKE_ACP_SIGNED_OUT", "auth")
    assert asyncio.run(connection_setup.account("cursor", program)) == ("sign-in", None)
    monkeypatch.delenv("FAKE_ACP_SIGNED_OUT")
    assert asyncio.run(connection_setup.account("cursor", program)) == (None, None)


@pytest.mark.parametrize("how", ["403", "auth"])
def test_a_signed_out_copilot_is_told_by_the_session_it_refuses(root, monkeypatch, how):
    """Copilot has no account command: a signed-out one answers initialize, then refuses a new session."""
    from fire_engine import connection_setup

    log = root / "log"
    monkeypatch.setenv("FAKE_ACP_ARGV", json.dumps(["--no-auto-update", *ROWS["copilot"]["launch"]]))
    monkeypatch.setenv("FAKE_ACP_LOG", str(log))
    program = _program(root, "copilot", "fake_acp.py")
    monkeypatch.setenv("FAKE_ACP_SIGNED_OUT", how)
    assert asyncio.run(connection_setup.account("copilot", program)) == ("sign-in", None)
    monkeypatch.delenv("FAKE_ACP_SIGNED_OUT")
    monkeypatch.setenv("FAKE_ACP_CLOSE", "1")
    assert asyncio.run(connection_setup.account("copilot", program)) == (None, None)
    assert log.read_text().split() == ["new", "close"], "the probe session is closed again"


def test_the_probe_is_only_for_rows_that_ask_for_it(root, monkeypatch):
    """OpenCode and Hermes behave as before: initialize is the whole check."""
    from fire_engine import connection_setup

    monkeypatch.setenv("FAKE_ACP_SIGNED_OUT", "auth")
    program = _program(root, "opencode", "fake_acp.py")
    assert asyncio.run(connection_setup.account("opencode", program)) == (None, None)
    assert [key for key, row in ROWS.items() if row["signIn"].get("probe")] == ["cursor", "copilot", "gemini"]
    assert not acp_agents.earlier(ROWS["cursor"])["signIn"].get("probe")  # Cursor Agent, before Grok Build: its status says it all


@pytest.mark.parametrize("settings, asked", [
    (None, True), ('{"security": {"auth": {"selectedType": "gemini-api-key"}}} // the key', True),
    ('{"security": {"auth": {"selectedType": "oauth-personal"}}}', False), ("not settings", False)])
def test_a_gemini_whose_key_is_missing_is_told_by_the_session_it_refuses(root, monkeypatch, settings, asked):
    """With its key as the way to sign in, Gemini refuses a new session without one. With a Google login it would open the
    browser instead of refusing, so there Setup never asks."""
    from fire_engine import connection_setup

    monkeypatch.setenv("GEMINI_CLI_HOME", str(root / "gemini"))
    if settings:
        (root / "gemini/.gemini").mkdir(parents=True)
        (root / "gemini/.gemini/settings.json").write_text(settings)
    log = root / "log"
    monkeypatch.setenv("FAKE_ACP_ARGV", json.dumps(ROWS["gemini"]["launch"]))
    monkeypatch.setenv("FAKE_ACP_LOG", str(log))
    program = _program(root, "gemini", "fake_acp.py")
    monkeypatch.setenv("FAKE_ACP_SIGNED_OUT", "auth")
    assert asyncio.run(connection_setup.account("gemini", program)) == ("sign-in" if asked else None, None)
    monkeypatch.delenv("FAKE_ACP_SIGNED_OUT")
    monkeypatch.setenv("FAKE_ACP_CLOSE", "1")
    assert asyncio.run(connection_setup.account("gemini", program)) == (None, None)
    assert (log.read_text().split() if log.exists() else []) == (["new", "close"] if asked else [])
    assert acp_agents.probe_env("gemini", {"GEMINI_CLI_HOME": str(root / "gemini")}) == ({"NO_BROWSER": "true"} if asked else None)


@pytest.mark.parametrize("kept, needs", [({"providerId": None, "modelId": None}, "sign-in"), ({"providerId": "ollama", "modelId": None}, "sign-in"),
                                         ({"providerId": "ollama", "modelId": "m"}, None), (None, None)])
def test_a_goose_without_a_provider_asks_for_one_before_it_connects(root, monkeypatch, kept, needs):
    """It starts, answers and refuses only the first chat ("Internal error"): its own word for what it is set up with says so
    before. One without that word (None) connects."""
    from fire_engine import connection_setup

    method = ROWS["goose"]["signIn"]["asks"]["method"]
    script = root / "script.json"
    script.write_text(json.dumps({"initialize": {"protocolVersion": 1}, "own": {} if kept is None else {method: {"asked": {"result": kept}}}}))
    monkeypatch.setenv("RECORDED_ACP", str(script))
    monkeypatch.setenv("RECORDED_ACP_LOG", str(root / "heard.jsonl"))
    assert asyncio.run(connection_setup.account("goose", _program(root, "goose", "recorded_acp.py"))) == (needs, None)
    assert '"session/new"' not in (root / "heard.jsonl").read_text(), "no chat is made in goose to find out"


def test_an_app_with_a_setup_instead_of_a_sign_in_says_so_in_its_own_words():
    from fire_engine.connection_setup import ConnectionSetup, own_words

    assert ConnectionSetup._row("goose", "sign-in")["reason"] == "Choose a provider in Goose."
    assert own_words("goose", "sign-in", "step") == "Set up" and own_words("goose", "install", "step") is None
    assert ConnectionSetup._row("copilot", "sign-in")["reason"] == "Signed out"
    assert own_words("orca", "sign-in", "step") is None


@pytest.mark.parametrize("agent", ["cursor", "copilot"])
def test_a_signed_out_agent_shows_sign_in_and_is_not_connected(root, monkeypatch, agent):
    from fire_engine.connection_setup import ConnectionSetup

    monkeypatch.setenv("FAKE_ACP_ARGV", json.dumps((["--no-auto-update"] if agent == "copilot" else []) + ROWS[agent]["launch"]))
    monkeypatch.setenv(acp_agents.TRY_ENV, agent)  # Copilot isn't verified: shown here as the live check shows it
    monkeypatch.setenv("FAKE_ACP_SIGNED_OUT", "auth" if agent == "cursor" else "403")
    monkeypatch.delenv("CURSOR_API_KEY", raising=False)
    monkeypatch.delenv("CURSOR_AUTH_TOKEN", raising=False)
    library = Library(root, shipped=_shipped(agent, _program(root, "cursor-agent" if agent == "cursor" else agent, "fake_acp.py")))

    async def run():
        homes = Homes(root, root / "engine-state", tick_s=0.05, library=library)
        setup = ConnectionSetup(homes)
        await homes.start()
        try:
            assert (await setup.act(agent, "connect"))[0] == 200
            row = next(row for row in await setup.listing() if row["id"] == agent)
            assert row["state"] == "available" and row["action"] == "sign-in"
            assert not (root / "homes" / f"{agent}.json").exists()
        finally:
            await setup.close()
            await homes.close()

    asyncio.run(asyncio.wait_for(run(), 20))


# ── models: reported by the agent, chosen per chat through ACP ─────────────────────────────────────────────────


@pytest.mark.parametrize("legacy", [False, True])
def test_the_bridge_publishes_the_agents_models_and_switches_one_chat_only(root, monkeypatch, legacy):
    from fire_engine.connection_setup import ConnectionSetup
    from fire_engine.homes.chat import HomesChat, OptionRefused

    if legacy:
        monkeypatch.setenv("FAKE_ACP_LEGACY_MODELS", "1")
    library = Library(root, shipped=_shipped("hermes", _program(root, "hermes", "fake_acp.py")))

    async def reply(client, lane, session, channel, text, count):
        assert (await lane.send(session, text)).ok
        async with asyncio.timeout(5):
            while len(turns := (await client.subscribe(channel)).get("turns") or []) < count or \
                    (await client.subscribe(channel)).get("activeTurn"):
                await asyncio.sleep(0.05)
        return turns[-1]["responseParts"][-1]["content"]

    async def run():
        homes = Homes(root, root / "engine-state", tick_s=0.05, library=library)
        setup = ConnectionSetup(homes)
        await homes.start()
        try:
            assert (await setup.act("hermes", "connect"))[0] == 200
            home = await _until(lambda: homes.connected("hermes"), 10, "connected")
            client, lane = home.link.client, HomesChat(object(), homes)
            await client.request("createSession", {"channel": "ahp-session:/a", "workingDirectories": [root.as_uri()]})
            options = await lane.chat_options("hermes~a")
            assert [m["id"] for m in options["models"]] == ["m-default", "m-fast", "m-deep"]
            assert [m["label"] for m in options["models"]][:2] == ["Default model", "Fast model"]
            assert options["model"] == "m-default"
            assert not any(s["key"] == "model" for s in options["settings"]), "the model is the picker's, not a loose setting"
            # one chat switches; its sibling and a later chat stay on the agent's own default
            await client.request("createSession", {"channel": "ahp-session:/b", "workingDirectories": [root.as_uri()]})
            switched = await lane.set_chat_option("hermes~a", "model", "m-fast")
            assert switched["ok"] and switched["options"]["model"] == "m-fast"
            assert await reply(client, lane, "hermes~a", "ahp-chat:/a", "which model", 1) == "model:m-fast"
            assert (await lane.chat_options("hermes~b"))["model"] == "m-default"
            assert await reply(client, lane, "hermes~b", "ahp-chat:/b", "which model", 1) == "model:m-default"
            with pytest.raises(OptionRefused):
                await lane.set_chat_option("hermes~a", "model", "not-a-model")
            # a chat started with a model begins on it
            await client.request("createSession", {"channel": "ahp-session:/c", "workingDirectories": [root.as_uri()],
                                                   "config": {"model": "m-deep"}})
            assert (await lane.chat_options("hermes~c"))["model"] == "m-deep"
            assert await reply(client, lane, "hermes~c", "ahp-chat:/c", "which model", 1) == "model:m-deep"
            # back to the default
            await lane.set_chat_option("hermes~a", "model", "m-default")
            assert await reply(client, lane, "hermes~a", "ahp-chat:/a", "which model", 2) == "model:m-default"
        finally:
            await setup.close()
            await homes.close()

    asyncio.run(asyncio.wait_for(run(), 40))
    # remembered for the next start, in the bridge's own state folder (never the agent's)
    cache = json.loads((root / "state" / "hermes" / "models.json").read_text())
    assert [m["id"] for m in cache["models"]] == ["m-default", "m-fast", "m-deep"]
    assert cache["how"] == (["legacy"] if legacy else ["config", "model"])


def test_an_agent_with_no_models_shows_no_picker(root, monkeypatch):
    from fire_engine.connection_setup import ConnectionSetup
    from fire_engine.homes.chat import HomesChat

    monkeypatch.setenv("FAKE_ACP_NO_MODELS", "1")
    library = Library(root, shipped=_shipped("hermes", _program(root, "hermes", "fake_acp.py")))

    async def run():
        homes = Homes(root, root / "engine-state", tick_s=0.05, library=library)
        setup = ConnectionSetup(homes)
        await homes.start()
        try:
            assert (await setup.act("hermes", "connect"))[0] == 200
            home = await _until(lambda: homes.connected("hermes"), 10, "connected")
            await home.link.client.request("createSession", {"channel": "ahp-session:/a", "workingDirectories": [root.as_uri()]})
            assert (await HomesChat(object(), homes).chat_options("hermes~a"))["models"] == []
        finally:
            await setup.close()
            await homes.close()

    asyncio.run(asyncio.wait_for(run(), 20))


def test_the_first_start_opens_no_session_and_the_first_new_chat_tells_the_models(root, monkeypatch):
    """Not even an empty one to read the models from, though the agent could close it: the app may keep it as a chat."""
    from fire_engine.acp_home import AcpHome
    from fire_engine import acp_home

    log = root / "log"
    monkeypatch.setenv("FAKE_ACP_LOG", str(log))
    monkeypatch.setenv("FAKE_ACP_CLOSE", "1")
    program = _program(root, "hermes", "fake_acp.py")

    async def run():
        client = acp_home.AcpClient()
        try:
            await client.start(program, dict(os.environ), agent="hermes")
            host = Host(token="scratch", server_info={}, profile={})
            home = AcpHome(host, client, "hermes", root / "sessions.json")
            await home.start()
            assert home.models == [] and not log.exists()
            await home.create_session(None, {"channel": "ahp-session:/first", "workingDirectories": [root.as_uri()]})
            return [m["id"] for m in home.models]
        finally:
            await client.close()

    assert asyncio.run(run()) == ["m-default", "m-fast", "m-deep"]
    assert log.read_text().split() == ["new"]


# ── only verified rows reach a list the user sees ─────────────────────────────────


VERIFIED = [key for key, row in ROWS.items() if row["verified"] is True]
UNVERIFIED = [key for key, row in ROWS.items() if row["verified"] is not True]


def test_a_row_is_verified_only_by_the_live_check():
    """True only for the rows engine/tests/live/test_acp_live.py passed on a real program (Cursor, OpenCode and
    Goose; Hermes was kept as it was shown, outside that night's scope). Every other row stays in the table."""
    assert VERIFIED == ["hermes", "cursor", "opencode", "goose"]
    for key in ("cursor", "opencode", "goose"):
        assert ROWS[key]["checked"].startswith("Passed engine/tests/live/test_acp_live.py"), key
    assert "copilot" in UNVERIFIED and "gemini" in UNVERIFIED


def test_the_live_check_fails_when_the_stopped_answer_comes_back():
    """Live with Goose, "Reply with the single word: done" after a stop was answered with the whole count, and passed."""
    from live.test_acp_live import old_answer

    stopped, count = "1\n2\n3\n4\n5\n6\n7\n8\n9\n", lambda first: "\n".join(map(str, range(first, 301)))
    assert "began again: stopped at 9, now 1 to 300" in old_answer(stopped, count(1), "done")
    assert "went on: stopped at 9, now 10 to 300" in old_answer(stopped, count(10), "done")
    assert "went on" in old_answer(stopped, count(10) + "\ndone", "done")  # late words in front of the right answer
    assert "not the word asked for" in old_answer("", "done", "pong")
    assert old_answer(stopped, "Done.", "done") is None


@pytest.mark.parametrize("agent", UNVERIFIED)
def test_an_unverified_row_reaches_no_list_the_user_sees(root, monkeypatch, agent):
    """Found on this machine, an unverified agent is still never offered, suggested, listed, connected, signed in or
    shown as a card, and an entry written for it before stays stopped and out of the listing."""
    from saint_elmo_kit import registry
    from fire_engine.connection_setup import ConnectionSetup

    monkeypatch.delenv(acp_agents.TRY_ENV, raising=False)
    monkeypatch.delenv("FIRE_LIBRARY", raising=False)
    monkeypatch.setenv("FAKE_ACP_ARGV", json.dumps((["--no-auto-update"] if agent == "copilot" else []) + ROWS[agent]["launch"]))
    program = _program(root, ROWS[agent]["programs"][0], "fake_acp.py")
    monkeypatch.setattr(connections, "_which", lambda name: program if name in ROWS[agent]["programs"] else None)
    monkeypatch.setattr(connections.desktop, "registered_app", lambda name: None)
    library = Library(root)
    assert connections.find_agent(agent) == program and agent in library.shipped  # in the table, and found
    assert acp_agents.hidden(agent)
    assert agent not in {row["id"] for row in library.rows()}
    assert agent not in {row["id"] for row in connections.bridge_suggestions([])}
    assert library.connect(agent)[0] == 404 and not (root / "homes" / f"{agent}.json").exists()

    async def run():
        homes = Homes(root, root / "engine-state", tick_s=0.05, library=library)
        setup = ConnectionSetup(homes)
        await homes.start()
        try:
            listed = {row["id"] for row in await setup.listing()}
            assert agent not in listed
            for action in ("connect", "sign-in", "install", "retry"):
                assert (await setup.act(agent, action))[0] == 404, action
            assert (await setup.connect(agent))[0] == 404
            setup.pending[agent] = ("sign-in", "Signed out")  # a step left from before
            assert agent not in {row["id"] for row in setup.rows(homes.listing())}
            setup.tick()
            assert agent not in setup.jobs  # and nobody starts the app again to ask
            # An entry written before (an older build, or before the row lost its flag): never started, never listed.
            registry.ensure_private_dir(root / "homes")
            registry.write_private_json(registry.entry_path(root / "homes", agent), {
                "name": ROWS[agent]["name"], "agent": agent, "library": agent, "recipe": library.recipe(agent, program)})
            await asyncio.sleep(0.6)
            assert homes.homes[agent].state == "hidden" and homes.connected(agent) is None
            assert not registry.live_path(root / "homes", agent).exists()
            assert agent not in {row["id"] for row in homes.listing()}
            assert agent not in {row["id"] for row in await setup.listing()}
        finally:
            await setup.close()
            await homes.close()

    asyncio.run(asyncio.wait_for(run(), 20))


def test_the_live_checks_override_shows_the_row_it_checks(root, monkeypatch):
    """FIRE_ACP_TRY=<id> (the live check, the fixture tests): that row shows and connects; the others stay hidden."""
    monkeypatch.setenv(acp_agents.TRY_ENV, "copilot")
    assert acp_agents.shown("copilot") and acp_agents.hidden("gemini")
    monkeypatch.setenv(acp_agents.TRY_ENV, "all")
    assert all(acp_agents.shown(key) for key in ROWS)
    monkeypatch.delenv(acp_agents.TRY_ENV)
    assert [key for key in ROWS if acp_agents.shown(key)] == VERIFIED
    assert acp_agents.shown("codex") and acp_agents.shown("claude-code") and acp_agents.shown("orca")  # not this table's


def test_a_verified_row_with_its_app_here_is_suggested_and_the_same_row_unverified_is_not(tmp_path, monkeypatch):
    apps = tmp_path / "Applications"
    (apps / "Cursor.app").mkdir(parents=True)
    monkeypatch.setattr(connections, "APP_DIRS", (apps,))
    monkeypatch.setattr(connections, "_which", lambda name: None)
    monkeypatch.delenv(acp_agents.TRY_ENV, raising=False)
    assert "cursor" in {row["id"] for row in connections.bridge_suggestions([])}
    monkeypatch.setitem(ROWS["cursor"], "verified", False)
    assert "cursor" not in {row["id"] for row in connections.bridge_suggestions([])}



# ── what the live check found, kept by the shared bridge ────────────────────────────────────────────────────────


def test_a_chat_keeps_its_turns_across_a_restart_and_a_listed_chat_whose_folder_is_gone_opens_in_the_fire_folder(root, monkeypatch):
    """Live, Cursor's replay after a restart held fewer turns than the chat (a stopped turn merges into the next): the
    bridge keeps the turns it saved unless the replay holds more. Every session the app lists shows; one whose folder
    no longer exists opens in the Fire folder (Hermes loads such a thread there). The tree names where a chat starts."""
    from fire_engine.connection_setup import ConnectionSetup
    from fire_engine.fire_folder import fire_folder
    from fire_engine.homes.chat import HomesChat

    monkeypatch.setenv("FAKE_ACP_LISTED", json.dumps([
        {"sessionId": "from-desktop", "title": "Desktop chat", "cwd": "/tmp"},
        {"sessionId": "lost", "title": "Lost chat", "cwd": str(root / "deleted-folder")}]))
    library = Library(root, shipped=_shipped("cursor", _program(root, "cursor-agent", "fake_acp.py")))

    async def connected(homes):
        home = await _until(lambda: homes.connected("cursor"), 10, "ACP connected")
        await _until(lambda: any(r["title"] == "Desktop chat" for r in home.link.sessions.values()), 5, "listed")
        return home

    async def run():
        homes = Homes(root, root / "engine-state", tick_s=0.05, library=library)
        setup = ConnectionSetup(homes)
        await homes.start()
        try:
            assert (await setup.act("cursor", "connect"))[0] == 200
            home = await connected(homes)
            folder = str(fire_folder())
            lost = next(r for r in home.link.sessions.values() if r["title"] == "Lost chat")
            assert lost["workingDirectories"] == [Path(folder).as_uri()]
            assert homes.tree("cursor")["start"] == {"worktreeId": f"cursor~{folder}", "name": Path(folder).name,
                                                     "path": folder}
            client = home.link.client
            await client.request("createSession", {"channel": "ahp-session:/kept", "workingDirectories": [root.as_uri()]})
            lane = HomesChat(object(), homes)
            for count, text in enumerate(("first", "second"), 1):
                assert (await lane.send("cursor~kept", text)).ok
                async with asyncio.timeout(5):
                    while len((await client.subscribe("ahp-chat:/kept")).get("turns") or []) < count:
                        await asyncio.sleep(0.05)
        finally:
            await setup.close()
            await homes.close()
        homes = Homes(root, root / "engine-state", tick_s=0.05, library=library)  # the engine starts again
        await homes.start()
        try:
            home = await connected(homes)
            state = await home.link.client.subscribe("ahp-chat:/kept")  # loads it: the app replays one turn only
            assert [t["message"]["text"] for t in state["turns"]] == ["first", "second"]
            assert state["turns"][1]["responseParts"][0]["content"] == "Reply to second"
            listed = await home.link.client.subscribe("ahp-chat:/acp-from-desktop")  # nothing saved: the replay
            assert [t["message"]["text"] for t in listed["turns"]] == ["Earlier question"]
        finally:
            await homes.close()

    asyncio.run(asyncio.wait_for(run(), 30))


def test_a_chat_its_app_cannot_open_says_so_in_words(root, monkeypatch):
    """The app refusing session/load (-32603) reached the page as a 500 for every listed Hermes chat; now its words."""
    from fire_engine.connection_setup import ConnectionSetup
    from fire_engine.homes.chat import HomesChat
    from fire_engine.orca_chat import OrcaCallError

    monkeypatch.setenv("FAKE_ACP_LOAD_ERROR", "1")
    library = Library(root, shipped=_shipped("opencode", _program(root, "opencode", "fake_acp.py")))

    async def run():
        homes = Homes(root, root / "engine-state", tick_s=0.05, library=library)
        setup = ConnectionSetup(homes)
        await homes.start()
        try:
            assert (await setup.act("opencode", "connect"))[0] == 200
            home = await _until(lambda: homes.connected("opencode"), 10, "ACP connected")
            await _until(lambda: home.link.sessions, 5, "listed")
            with pytest.raises(OrcaCallError, match="The app couldn't open this chat: Internal error"):
                await HomesChat(object(), homes).chat_options("opencode~acp-from-desktop")
        finally:
            await setup.close()
            await homes.close()

    asyncio.run(asyncio.wait_for(run(), 20))


def test_the_apps_mode_is_a_chat_setting_switched_per_chat_and_kept_across_a_restart(root, monkeypatch):
    """Parity: Cursor (Agent, Plan, Ask) and OpenCode (build, plan) offer a mode; the chat
    shows it in the permission control, and a switch is that chat's, through the app."""
    from fire_engine.connection_setup import ConnectionSetup
    from fire_engine.homes.chat import HomesChat

    library = Library(root, shipped=_shipped("opencode", _program(root, "opencode", "fake_acp.py")))

    async def reply(client, lane, session, channel, count):
        assert (await lane.send(session, "which mode")).ok
        async with asyncio.timeout(5):
            while len(turns := (await client.subscribe(channel)).get("turns") or []) < count or \
                    (await client.subscribe(channel)).get("activeTurn"):
                await asyncio.sleep(0.05)
        return turns[-1]["responseParts"][-1]["content"]

    async def run():
        homes = Homes(root, root / "engine-state", tick_s=0.05, library=library)
        setup = ConnectionSetup(homes)
        await homes.start()
        try:
            assert (await setup.act("opencode", "connect"))[0] == 200
            home = await _until(lambda: homes.connected("opencode"), 10, "connected")
            client, lane = home.link.client, HomesChat(object(), homes)
            for name in ("a", "b"):
                await client.request("createSession", {"channel": f"ahp-session:/{name}", "workingDirectories": [root.as_uri()]})
            options = await lane.chat_options("opencode~a")
            mode = options["permission"]
            assert mode["key"] == "mode" and options["settings"] == [], "in the control, and not beside the model too"
            assert mode["title"] == "Mode" and mode["value"] == "build" and mode["editable"]
            assert [(c["value"], c["label"]) for c in mode["choices"]] == [("build", "Build"), ("plan", "Plan")]
            switched = await lane.set_chat_option("opencode~a", "permissionMode", "plan")
            assert switched["key"] == "mode" and switched["options"]["permission"]["value"] == "plan"
            assert await reply(client, lane, "opencode~a", "ahp-chat:/a", 1) == "mode:plan"
            assert await reply(client, lane, "opencode~b", "ahp-chat:/b", 1) == "mode:build"  # its sibling: the default
        finally:
            await setup.close()
            await homes.close()
        homes = Homes(root, root / "engine-state", tick_s=0.05, library=library)  # the engine starts again
        await homes.start()
        try:
            home = await _until(lambda: homes.connected("opencode"), 10, "connected again")
            client, lane = home.link.client, HomesChat(object(), homes)
            assert (await lane.chat_options("opencode~a"))["permission"]["value"] == "plan"
            assert await reply(client, lane, "opencode~a", "ahp-chat:/a", 2) == "mode:plan"  # the app was told again
        finally:
            await homes.close()

    asyncio.run(asyncio.wait_for(run(), 40))
