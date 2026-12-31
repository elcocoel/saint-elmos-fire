"""Fire's window tools in every connected app's own settings, by default (fire_engine/window_tools.py): the data folder's
launcher; Claude Code's entry and allow rules through its own command; and the reconciler: added when an app is
connected (the app itself: Orca says nothing about the others), never twice, put back when missing, an entry changed by hand left alone, taken
out exactly on disconnect, and nothing written outside the settings fence or by an engine that isn't the app's own.
The stand-in ``claude`` and ``codex`` keep their user files as the real ones do; every path is in tmp_path."""

from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

from fire_engine import window_tools

pytestmark = pytest.mark.skipif(os.name == "nt", reason="the stand-in apps are POSIX scripts")

FAKE_CLAUDE = """#!{python}
import json, os, sys
from pathlib import Path
user = Path(os.environ["CLAUDE_CONFIG_DIR"]) / ".claude.json"
data = json.loads(user.read_text()) if user.exists() else {{}}
args = sys.argv[1:]
assert args[:4] in (["mcp", "add", "--scope", "user"], ["mcp", "remove", "--scope", "user"]), args
servers = data.setdefault("mcpServers", {{}})
if args[1] == "add":
    assert args[4] not in servers, "added twice"
    servers[args[4]] = {{"type": "stdio", "command": args[6], "args": [], "env": {{}}}}
else:
    servers.pop(args[4])
user.write_text(json.dumps(data))
with open(user.with_name("calls.log"), "a") as log:
    log.write(" ".join(args[:2]) + "\\n")
"""

FAKE_CODEX = """#!{python}
# Only `codex mcp remove`, Fire's fallback when its table isn't there as it wrote it; like the real one, it rewrites the
# whole file (here: drops the table by name). Every other call fails: Fire writes config.toml itself.
import os, re, sys
from pathlib import Path
args = sys.argv[1:]
while args[:1] == ["-c"]:  # Fire holds Codex's own update check (-c check_for_update_on_startup=false)
    args = args[2:]
assert args[:2] == ["mcp", "remove"], args
config = Path(os.environ["CODEX_HOME"]) / "config.toml"
text = config.read_text()
config.write_text(re.sub(r"\\n?\\[mcp_servers\\." + args[2] + r"\\](?:\\n(?!\\n?\\[)[^\\n]*)*", "", text))
"""


def _fake(path: Path, body: str) -> Path:
    path.write_text(body.format(python=sys.executable))
    path.chmod(0o755)
    return path


class Orca:
    def __init__(self, status: str) -> None:
        self.value = status

    def status(self) -> str:
        return self.value


@pytest.fixture
def world(tmp_path, monkeypatch):
    home = tmp_path / "home"
    root = home / "Library" / "Application Support" / "Fire"
    (root / "homes").mkdir(parents=True)
    claude_dir, codex_dir = home / ".claude", home / ".codex"
    claude_dir.mkdir(parents=True)
    env = {"PATH": os.environ.get("PATH", ""), "HOME": str(home), "CLAUDE_CONFIG_DIR": str(claude_dir),
           "CODEX_HOME": str(codex_dir), window_tools.ENABLED_ENV: "on", window_tools.FENCE_ENV: str(tmp_path),
           "CLAUDE_CODE_CLI": str(_fake(tmp_path / "claude", FAKE_CLAUDE)),
           "CODEX_CLI": str(_fake(tmp_path / "codex", FAKE_CODEX))}
    # Only the two stand-ins: no other app on this machine is looked for or run.
    monkeypatch.setattr(window_tools, "APPS", {k: window_tools.APPS[k] for k in ("claude-code", "codex")})
    window_tools.install_launcher(root, "http://127.0.0.1:1")
    tools = window_tools.WindowTools(root, root / "homes", orca_home=Orca("off"), env=env)
    return tools, env, home


def claude_servers(home: Path) -> dict:
    path = home / ".claude" / ".claude.json"
    return json.loads(path.read_text()).get("mcpServers", {}) if path.exists() else {}


def claude_rules(home: Path) -> list:
    path = home / ".claude" / "settings.json"
    return json.loads(path.read_text())["permissions"]["allow"] if path.exists() else []


def codex_servers(home: Path) -> dict:
    import tomllib

    path = home / ".codex" / "config.toml"
    return tomllib.loads(path.read_text()).get("mcp_servers", {}) if path.exists() else {}


def test_claude_code_gets_the_server_and_two_rules_and_gives_them_back(tmp_path):
    root, config = tmp_path / "data", tmp_path / "claude"
    config.mkdir()
    (config / "settings.json").write_text(json.dumps({"permissions": {"allow": ["Bash(ls:*)"]}, "theme": "dark"},
                                                     indent=2) + "\n")
    fake = _fake(tmp_path / "claude-cli", FAKE_CLAUDE)
    launcher = window_tools.install_launcher(root, "http://127.0.0.1:1")
    app = window_tools.ClaudeCode({**os.environ, "CLAUDE_CONFIG_DIR": str(config)})
    assert app.inspect(str(fake), launcher) == window_tools.ABSENT
    app.add(str(fake), launcher)
    assert app.complete(str(fake), launcher)
    settings = json.loads((config / "settings.json").read_text())
    assert settings["permissions"]["allow"] == ["Bash(ls:*)", *window_tools.RULES] and settings["theme"] == "dark"
    app.add(str(fake), launcher)  # again: one entry, the rules once
    assert json.loads((config / "settings.json").read_text())["permissions"]["allow"].count(window_tools.RULES[0]) == 1
    app.remove(str(fake), launcher)
    assert app.inspect(str(fake), launcher) == window_tools.ABSENT
    assert json.loads((config / "settings.json").read_text())["permissions"]["allow"] == ["Bash(ls:*)"]


def test_the_launcher_starts_the_server_with_fires_door(tmp_path):
    launcher = window_tools.install_launcher(tmp_path, "http://127.0.0.1:1")
    hello = {"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {"protocolVersion": "2025-06-18"}}
    listed = {"jsonrpc": "2.0", "id": 2, "method": "tools/list"}
    out = subprocess.run([str(launcher)], input=f"{json.dumps(hello)}\n{json.dumps(listed)}\n", capture_output=True,
                         text=True, timeout=30, env={})
    answers = [json.loads(line) for line in out.stdout.splitlines()]
    assert answers[0]["result"]["serverInfo"]["name"] == "fire_window"
    assert [t["name"] for t in answers[1]["result"]["tools"]] == list(window_tools.window_mcp.TOOLS)
    assert "http://127.0.0.1:1" in launcher.read_text() and (tmp_path / "bin" / "window_mcp.py").is_file()


def test_a_connected_app_gets_them_once_and_loses_exactly_them_on_disconnect(world):
    tools, env, home = world
    launcher = str(window_tools.launcher_path(tools.root))
    assert tools.reconcile() == {}  # nothing connected, Orca off: nothing written
    assert not (home / ".claude" / ".claude.json").exists()
    entry = tools.homes_dir / "claude-code.json"
    entry.write_text(json.dumps({"name": "Claude Code", "recipe": {"env": {}}}))
    assert tools.reconcile() == {"claude-code": "ours"}
    assert claude_servers(home)["fire_window"]["command"] == launcher and claude_rules(home) == list(window_tools.RULES)
    for _ in range(2):  # restarts: no second entry, no second rule
        assert tools.reconcile() == {"claude-code": "ours"}
    assert list(claude_servers(home)) == ["fire_window"] and claude_rules(home) == list(window_tools.RULES)
    assert (home / ".claude" / "calls.log").read_text().splitlines() == ["mcp add"]
    entry.unlink()  # disconnected
    assert tools.reconcile() == {"claude-code": "removed"}
    assert claude_servers(home) == {} and claude_rules(home) == []
    assert tools.read_ledger()["apps"] == {}


def connect(tools, *apps: str) -> None:
    """Each app's own entry in homes/, as the press on Connect writes it."""
    for app in apps:
        (tools.homes_dir / f"{app}.json").write_text(json.dumps({"name": app}))


def disconnect(tools, *apps: str) -> None:
    for app in apps:
        (tools.homes_dir / f"{app}.json").unlink()


def test_orca_on_this_machine_changes_no_other_apps_settings(world):
    tools, env, home = world
    for value in ("open", "closed", "absent", "off"):
        tools.orca_home.value = value
        assert tools.reconcile() == {}
    assert not (home / ".claude" / ".claude.json").exists() and not (home / ".codex").exists()


def test_connecting_one_app_changes_only_that_app(world):
    tools, env, home = world
    tools.orca_home.value = "open"
    connect(tools, "codex")
    assert tools.reconcile() == {"codex": "ours"}
    assert codex_servers(home)["fire_window"]["command"] == str(window_tools.launcher_path(tools.root))
    assert not (home / ".claude" / ".claude.json").exists()
    disconnect(tools, "codex")
    assert tools.reconcile() == {"codex": "removed"} and codex_servers(home) == {}


def set_up_before(tools, *apps: str) -> None:
    """An install an earlier version set up with Orca connected: every app on the machine has Fire's tools, in records
    that don't say whose press they came from."""
    connect(tools, *apps)
    tools.reconcile()
    disconnect(tools, *apps)
    ledger = tools.read_ledger()
    ledger.pop("throughOrca", None)
    for record in ledger["apps"].values():
        record.pop("by", None)
    tools.ledger_path.write_text(json.dumps(ledger))


def test_an_install_set_up_before_keeps_its_tools_in_every_app(world):
    tools, env, home = world
    set_up_before(tools, "claude-code", "codex")
    tools.orca_home.value = "open"
    ledger = tools.read_ledger()
    ledger["apps"]["codex"], kept = {"files": {}}, ledger["apps"]["codex"]  # one whose app had refused them
    tools.ledger_path.write_text(json.dumps(ledger))
    assert set(tools.wanted()) == set(), "nothing is kept before the pass that reads the old records"
    tools._keep_earlier(ledger)
    assert ledger["throughOrca"] == ["claude-code"]
    ledger = {"version": 1, "apps": {"claude-code": ledger["apps"]["claude-code"], "codex": kept}}
    for record in ledger["apps"].values():
        record.pop("by", None)
    tools.ledger_path.write_text(json.dumps(ledger))
    calls = (home / ".claude" / "calls.log").read_text()
    codex = (home / ".codex" / "config.toml").read_bytes()
    for _ in range(2):
        assert tools.reconcile() == {"claude-code": "ours", "codex": "ours"}
    assert (home / ".claude" / "calls.log").read_text() == calls, "nothing taken out and added again"
    assert (home / ".codex" / "config.toml").read_bytes() == codex

    tools.orca_home.value = "absent"  # Orca gone for a moment (its own update): they come back with it
    tools.reconcile()
    tools.orca_home.value = "closed"
    assert tools.reconcile() == {"claude-code": "ours", "codex": "ours"}

    connect(tools, "codex")  # its own connection decides for it from here on
    assert tools.reconcile() == {"claude-code": "ours", "codex": "ours"}
    disconnect(tools, "codex")
    assert tools.reconcile() == {"claude-code": "ours", "codex": "removed"}

    tools.orca_home.value = "off"  # the user disconnected Orca
    assert tools.reconcile() == {"claude-code": "removed"}
    tools.orca_home.value = "open"  # and connected it again: that is no yes to the others
    assert tools.reconcile() == {}
    assert codex_servers(home) == {} and claude_servers(home) == {}


def test_a_missing_entry_is_put_back_and_a_changed_one_left_alone(world, caplog):
    tools, env, home = world
    connect(tools, "claude-code", "codex")
    tools.reconcile()
    servers = json.loads((home / ".claude" / ".claude.json").read_text())
    del servers["mcpServers"]["fire_window"]  # gone from the app's settings (by hand, or the app's own reset)
    (home / ".claude" / ".claude.json").write_text(json.dumps(servers))
    assert tools.reconcile()["claude-code"] == "ours"
    assert claude_servers(home)["fire_window"]["command"] == str(window_tools.launcher_path(tools.root))
    config = home / ".codex" / "config.toml"
    config.write_text(config.read_text().replace(str(window_tools.launcher_path(tools.root)), "/somewhere/else"))
    with caplog.at_level("WARNING"):
        assert tools.reconcile()["codex"] == "changed"
    assert "changed by hand" in caplog.text
    disconnect(tools, "claude-code", "codex")
    assert tools.reconcile() == {"claude-code": "removed"}  # codex's isn't Fire's any more: not touched
    assert codex_servers(home)["fire_window"]["command"] == "/somewhere/else"


def test_nothing_is_written_outside_the_fence(world, tmp_path, caplog):
    tools, env, home = world
    tools.env = {**env, window_tools.FENCE_ENV: str(tmp_path / "elsewhere")}
    connect(tools, "claude-code", "codex")
    with caplog.at_level("ERROR"):
        assert tools.reconcile() == {"claude-code": "fenced", "codex": "fenced"}
    assert "outside" in caplog.text
    assert not (home / ".claude" / ".claude.json").exists() and not (home / ".codex" / "config.toml").exists()


def test_only_the_apps_own_engine_writes_the_users_settings(tmp_path):
    home = tmp_path / "home"
    inside = home / "Library" / "Fire"
    base = {"HOME": str(home)}
    assert window_tools.enabled(inside, base) == "not the app's own engine"  # a test engine, say
    assert window_tools.enabled(inside, {**base, "FIRE_SHELL_VERSION": "0.1.4"}) is None
    assert "isn't in the user's home" in window_tools.enabled(tmp_path / "tmp-data", {
        **base, "FIRE_SHELL_VERSION": "0.1.4"})  # a temporary data folder beside a real home
    assert window_tools.enabled(inside, {**base, "FIRE_SHELL_VERSION": "0.1.4",
                                         window_tools.ENABLED_ENV: "off"}) == f"{window_tools.ENABLED_ENV} is off"
    assert window_tools.enabled(inside, {**base, window_tools.ENABLED_ENV: "on"}) is None


def test_an_app_update_is_seen_and_its_entry_looked_at_again(world):
    """After an app updates (its program replaced on disk), the loop looks again: a missing entry is put back."""
    tools, env, home = world
    (tools.homes_dir / "codex.json").write_text(json.dumps({"name": "Codex"}))
    tools.reconcile()
    assert not tools.programs_changed()
    program = Path(env["CODEX_CLI"])
    program.write_text(program.read_text() + "\n# a new version\n")  # the update
    os.utime(program, ns=(1, 1))
    assert tools.programs_changed()
    tools.reconcile()
    assert not tools.programs_changed()


CODEX_TOML = """model = "gpt-5"

[mcp_servers.notes]
command = "node"
args = []
startup_timeout_sec = 120

[mcp_servers.notes.env]
B = "2"
A = "1"
"""
CLAUDE_SETTINGS = {"env": {"X": "1"}, "hooks": {"Stop": [{"hooks": [{"type": "command", "command": "echo é"}]}]},
                   "permissions": {"allow": ["Bash(ls:*)"]}, "statusLine": {"type": "command", "command": "s"}}


def test_disconnect_puts_every_file_back_byte_for_byte(world):
    """The user's own settings, as they were: after connect only Fire's lines differ, after disconnect not a byte."""
    tools, env, home = world
    (home / ".codex").mkdir(parents=True, exist_ok=True)
    codex, settings = home / ".codex" / "config.toml", home / ".claude" / "settings.json"
    codex.write_text(CODEX_TOML)
    codex.chmod(0o600)
    settings.write_text(json.dumps(CLAUDE_SETTINGS, indent=2, ensure_ascii=False) + "\n")
    claude_json = home / ".claude" / ".claude.json"
    claude_json.write_text(json.dumps({"numStartups": 3, "mcpServers": {"github": {"type": "http", "url": "u"}}}))
    originals = {p: p.read_bytes() for p in (codex, settings, claude_json)}
    modes = {p: p.stat().st_mode & 0o777 for p in (codex, settings, claude_json)}
    connect(tools, "claude-code", "codex")
    for _ in range(3):  # connect, then two restarts
        tools.reconcile()
    added = codex.read_text()
    assert added == CODEX_TOML + "\n[mcp_servers.fire_window]\ncommand = " + json.dumps(
        str(window_tools.launcher_path(tools.root))) + '\nenv_vars = ["ORCA_AGENT_SESSION_ID"]\n'  # the user's tables untouched, Fire's appended
    assert oct(codex.stat().st_mode & 0o777) == "0o600"
    settings.chmod(0o644 if settings.stat().st_mode & 0o044 == 0 else 0o600)  # an app's own write changed its mode
    disconnect(tools, "claude-code", "codex")
    tools.reconcile()
    assert oct(settings.stat().st_mode & 0o777) == oct(modes[settings])
    for path, data in originals.items():
        assert path.read_bytes() == data, path
    assert oct(codex.stat().st_mode & 0o777) == "0o600"


def test_a_linked_settings_file_stays_a_link(world, tmp_path):
    """Settings kept elsewhere (dotfiles): the file the link leads to is written, and put back, and the link stays."""
    tools, env, home = world
    dotfiles = tmp_path / "dotfiles"
    dotfiles.mkdir()
    (home / ".codex").mkdir(parents=True, exist_ok=True)
    links = {home / ".codex" / "config.toml": (dotfiles / "codex.toml", CODEX_TOML),
             home / ".claude" / "settings.json": (dotfiles / "claude.json", json.dumps(CLAUDE_SETTINGS, indent=2, ensure_ascii=False) + "\n")}
    for link, (real, text) in links.items():
        real.write_text(text)
        link.symlink_to(real)
    connect(tools, "claude-code", "codex")
    tools.reconcile()
    assert all(link.is_symlink() for link in links)
    assert "fire_window" in (dotfiles / "codex.toml").read_text() and window_tools.RULES[0] in (dotfiles / "claude.json").read_text()
    disconnect(tools, "claude-code", "codex")
    tools.reconcile()
    for link, (real, text) in links.items():
        assert link.is_symlink() and real.read_text() == text
    assert sorted(p.name for p in dotfiles.iterdir()) == ["claude.json", "codex.toml"]


def test_a_settings_link_that_leads_nowhere_is_left_alone(world, tmp_path):
    tools, env, home = world
    (home / ".codex").mkdir(parents=True, exist_ok=True)
    links = [home / ".codex" / "config.toml", home / ".claude" / "settings.json"]
    for link in links:
        link.symlink_to(tmp_path / "gone")
    connect(tools, "claude-code", "codex")
    tools.reconcile()
    assert all(link.is_symlink() for link in links) and not (tmp_path / "gone").exists()


def test_a_file_changed_since_loses_only_fires_lines(world):
    """A file the app changed after Fire's write can't go back byte for byte: Fire's lines come out, the app's way, and
    the change stays."""
    tools, env, home = world
    (home / ".codex").mkdir(parents=True, exist_ok=True)
    codex = home / ".codex" / "config.toml"
    codex.write_text(CODEX_TOML)
    connect(tools, "claude-code", "codex")
    tools.reconcile()
    codex.write_text(codex.read_text().replace('model = "gpt-5"', 'model = "gpt-6"'))  # the user, since
    disconnect(tools, "claude-code", "codex")
    tools.reconcile()
    assert codex.read_text() == CODEX_TOML.replace('model = "gpt-5"', 'model = "gpt-6"')


def earlier_table(launcher) -> str:
    """Codex's table as Fire wrote it before it named the chat's id: the command alone."""
    return f"[mcp_servers.fire_window]\ncommand = {json.dumps(str(launcher))}\n"


def codex_set_up_before(tools, home: Path, monkeypatch, had: str | None) -> Path:
    """Codex connected by a Fire that wrote the earlier table: its file and Fire's record of it, as they were left."""
    codex = home / ".codex" / "config.toml"
    if had is not None:
        codex.parent.mkdir(exist_ok=True)
        codex.write_bytes(had.encode())
    with monkeypatch.context() as earlier:
        earlier.setattr(window_tools.Codex, "_table", staticmethod(window_tools.Codex._earlier))
        earlier.setattr(window_tools.Codex, "complete", window_tools.App.complete)
        connect(tools, "codex")
        assert tools.reconcile() == {"codex": "ours"}
    assert codex.read_text().endswith(earlier_table(window_tools.launcher_path(tools.root)))
    return codex


@pytest.mark.parametrize("had", [None, CODEX_TOML, CODEX_TOML.rstrip("\n"), CODEX_TOML.replace("\n", "\r\n")],
                         ids=["no file", "a file", "no last newline", "windows newlines"])
def test_codexs_earlier_entry_is_renewed_once_and_disconnect_still_undoes_all_of_it(world, monkeypatch, caplog, had):
    tools, env, home = world
    codex = codex_set_up_before(tools, home, monkeypatch, had)
    before, table = codex.read_bytes(), earlier_table(window_tools.launcher_path(tools.root))
    with caplog.at_level("INFO"):
        assert tools.reconcile() == {"codex": "ours"}
    assert "; renewed" in caplog.text and not [r for r in caplog.records if r.levelname != "INFO"]
    renewed = codex.read_bytes()
    assert renewed == before + b'env_vars = ["ORCA_AGENT_SESSION_ID"]\n' and before.endswith(table.encode())
    assert tools.answer("codex") is None
    written = codex.stat().st_mtime_ns
    for _ in range(2):  # restarts: nothing more is written
        assert tools.reconcile() == {"codex": "ours"}
    assert codex.stat().st_mtime_ns == written
    disconnect(tools, "codex")
    assert tools.reconcile() == {"codex": "removed"}
    assert not codex.exists() if had is None else codex.read_bytes() == had.encode()


@pytest.mark.parametrize("renew", [False, True], ids=["the earlier entry", "the entry now"])
def test_either_codex_entry_comes_out_alone_of_a_file_changed_since(world, monkeypatch, renew):
    tools, env, home = world
    codex = codex_set_up_before(tools, home, monkeypatch, CODEX_TOML)
    after = '\n[projects."/work"]\ntrust_level = "trusted"\n'
    codex.write_text(codex.read_text() + after)  # Codex itself, since
    if renew:
        assert tools.reconcile() == {"codex": "ours"}
        assert codex_servers(home)["fire_window"]["env_vars"] == ["ORCA_AGENT_SESSION_ID"]
    disconnect(tools, "codex")
    assert tools.reconcile() == {"codex": "removed"}
    assert codex.read_text() == CODEX_TOML + after


@pytest.mark.parametrize("line", ['env_vars = ["ORCA_AGENT_SESSION_ID", "MINE"]', "env_vars = []", "startup_timeout_sec = 30",
                                  "enabled = false"])
def test_a_codex_entry_the_user_changed_is_neither_renewed_nor_removed(world, line):
    tools, env, home = world
    codex = home / ".codex" / "config.toml"
    codex.parent.mkdir()
    codex.write_text(CODEX_TOML + "\n" + earlier_table(window_tools.launcher_path(tools.root)) + line + "\n")
    before = codex.read_bytes()
    connect(tools, "codex")
    assert tools.reconcile() == {"codex": "changed"} and codex.read_bytes() == before
    disconnect(tools, "codex")
    tools.reconcile()
    assert codex.read_bytes() == before


def test_a_line_under_fires_codex_table_never_lands_in_the_table_above(world):
    """`enabled = true` added under Fire's lines: taking the lines out alone would leave it to the table before them."""
    tools, env, home = world
    codex = home / ".codex" / "config.toml"
    codex.parent.mkdir()
    codex.write_text(CODEX_TOML)
    connect(tools, "codex")
    tools.reconcile()
    codex.write_text(codex.read_text() + "enabled = true\n")
    disconnect(tools, "codex")
    assert tools.reconcile() == {"codex": "removed"}
    assert codex.read_text() == CODEX_TOML


def test_a_settings_file_in_another_layout_is_never_reformatted(tmp_path):
    """Claude Code's settings.json in a layout Fire's JSON writer wouldn't reproduce: Fire leaves it alone, in words."""
    config = tmp_path / "claude"
    config.mkdir()
    (config / "settings.json").write_text('{"permissions": {"allow": []}}')
    app = window_tools.ClaudeCode({**os.environ, "CLAUDE_CONFIG_DIR": str(config)})
    with pytest.raises(window_tools.WindowToolsError, match="reformatting"):
        app._rules(add=True)
    fake = _fake(tmp_path / "claude-cli", FAKE_CLAUDE)
    launcher = window_tools.install_launcher(tmp_path / "data", "http://127.0.0.1:1")
    app.add(str(fake), launcher)  # the server still goes in; the rules don't, and it says why
    assert app.complete(str(fake), launcher) and "reformatting" in app.rules_skipped
    assert (config / "settings.json").read_text() == '{"permissions": {"allow": []}}'


# ── the old app's entries ────────────────────────────────────────────────────────────────────────────────────────────
# Users who ran the old app (its data folder named Mini-Elmo) have an entry under Fire's name in each agent app that
# starts the old app's launcher, which reads the old token and answers 403. Fire adopts exactly those.


@pytest.mark.parametrize("system", ["darwin", "win32", "linux"])
def test_the_old_apps_launcher_is_where_its_shells_kept_its_data(system, monkeypatch):
    """Where the old app's shells kept its data folder on each system (apps/mac Contract.swift and apps/desktop main.cjs
    under the old name), its launcher named as Fire names its own."""
    monkeypatch.setattr(sys, "platform", system)
    name = window_tools.desktop_platform.launcher_name("fire-window-mcp")
    home = {"HOME": "/home/u", "USERPROFILE": "/users/u"}
    expect = {"darwin": "/home/u/Library/Application Support/Mini-Elmo",
              "win32": "/users/u/AppData/Local/Mini-Elmo", "linux": "/home/u/.local/share/Mini-Elmo"}[system]
    env = {**home, "LOCALAPPDATA": "/users/u/AppData/Local"}
    assert window_tools.old_launcher(env) == Path(expect) / "bin" / name
    if system == "linux":
        assert window_tools.old_launcher({**env, "XDG_DATA_HOME": "/data/u"}) == Path("/data/u/Mini-Elmo/bin") / name
    if system == "win32":
        assert window_tools.old_launcher(home) is None  # no LOCALAPPDATA: no folder to name
    monkeypatch.setattr(os, "name", "nt")
    assert window_tools.desktop_platform.launcher_name("fire-window-mcp") == "fire-window-mcp.cmd"


FAKE_OPENCODE = """#!{python}
# `opencode mcp add --global NAME -- COMMAND`, its V2 servers map in its global opencode.json (Fire's own remove takes
# the entry out of the file: OpenCode has no remove command).
import json, os, sys
from pathlib import Path
args = sys.argv[1:]
if args == ["mcp", "add", "--help"]:
    print("  --global   Write to the global config instead of the project config")
    sys.exit()
assert args[:3] == ["mcp", "add", "--global"] and args[4] == "--", args
config = Path(os.environ["XDG_CONFIG_HOME"]) / "opencode" / "opencode.json"
data = json.loads(config.read_text()) if config.exists() else {{"$schema": "https://opencode.ai/config.json"}}
servers = data.setdefault("mcp", {{}}).setdefault("servers", {{}})
assert args[3] not in servers, "added twice"
servers[args[3]] = {{"type": "local", "command": args[5:]}}
config.parent.mkdir(parents=True, exist_ok=True)
config.write_text(json.dumps(data, indent=2) + "\\n")
with open(config.with_name("calls.log"), "a") as log:
    log.write("mcp add\\n")
"""

FAKE_OPENCODE_1 = """#!{python}
# Version 1: no --global, its entry straight under "mcp" in opencode.jsonc (opencode.json when only that is there).
import json, os, sys
from pathlib import Path
args = sys.argv[1:]
if args == ["mcp", "add", "--help"]:
    sys.exit(print("add an MCP server", file=sys.stderr))
assert args[:2] == ["mcp", "add"] and args[3] == "--", args
folder = Path(os.environ["XDG_CONFIG_HOME"]) / "opencode"
config = folder / ("opencode.json" if (folder / "opencode.json").exists() else "opencode.jsonc")
data = json.loads(config.read_text()) if config.exists() else {{"$schema": "https://opencode.ai/config.json"}}
data.setdefault("mcp", {{}})[args[2]] = {{"type": "local", "command": args[4:]}}
folder.mkdir(parents=True, exist_ok=True)
config.write_text(json.dumps(data, indent=2) + "\\n")
"""

FAKE_HERMES = """#!{python}
# `hermes mcp add NAME --command COMMAND` and `hermes mcp remove NAME`, each answered yes on stdin, in config.yaml.
import os, sys
from pathlib import Path
import yaml
args = sys.argv[1:]
assert sys.stdin.read() == "Y\\n"
config = Path(os.environ["HERMES_HOME"]) / "config.yaml"
data = (yaml.safe_load(config.read_text()) if config.exists() else None) or {{}}
servers = data.setdefault("mcp_servers", {{}})
if args[:2] == ["mcp", "add"]:
    assert args[3] == "--command" and args[2] not in servers, args
    servers[args[2]] = {{"command": args[4], "args": [], "enabled": True}}
else:
    assert args[:2] == ["mcp", "remove"], args
    servers.pop(args[2])
config.parent.mkdir(parents=True, exist_ok=True)
config.write_text(yaml.safe_dump(data, sort_keys=False))
with open(config.with_name("calls.log"), "a") as log:
    log.write(" ".join(args[:2]) + "\\n")
"""

FAKE_GEMINI = """#!{python}
# `gemini mcp add --scope user --trust NAME COMMAND` and `gemini mcp remove --scope user NAME` in its user settings,
# written 0644 as Gemini writes them.
import json, os, sys
from pathlib import Path
args = sys.argv[1:]
config = Path(os.environ["GEMINI_CLI_HOME"]) / ".gemini" / "settings.json"
data = json.loads(config.read_text()) if config.exists() else {{}}
servers = data.setdefault("mcpServers", {{}})
if args[:5] == ["mcp", "add", "--scope", "user", "--trust"]:
    assert args[5] not in servers, "added twice"
    servers[args[5]] = {{"command": args[6], "args": [], "trust": True}}
else:
    assert args[:4] == ["mcp", "remove", "--scope", "user"], args
    servers.pop(args[4])
config.parent.mkdir(parents=True, exist_ok=True)
config.write_text(json.dumps(data, indent=2) + "\\n")
config.chmod(0o644)
with open(config.with_name("calls.log"), "a") as log:
    log.write(" ".join(args[:2]) + "\\n")
"""

FAKE_COPILOT = """#!{python}
# `copilot mcp add --tools * NAME -- COMMAND` and `copilot mcp remove NAME` in its mcp-config.json (Fire holds its
# update with --no-auto-update first).
import json, os, sys
from pathlib import Path
args = [a for a in sys.argv[1:] if a != "--no-auto-update"]
config = Path(os.environ["COPILOT_HOME"]) / "mcp-config.json"
data = json.loads(config.read_text()) if config.exists() else {{}}
servers = data.setdefault("mcpServers", {{}})
if args[:2] == ["mcp", "add"]:
    assert args[2:4] == ["--tools", "*"] and args[5] == "--" and args[4] not in servers, args
    servers[args[4]] = {{"type": "local", "command": args[6], "args": args[7:], "tools": ["*"]}}
else:
    assert args[:2] == ["mcp", "remove"], args
    servers.pop(args[2])
config.parent.mkdir(parents=True, exist_ok=True)
config.write_text(json.dumps(data, indent=2) + "\\n")
with open(config.with_name("calls.log"), "a") as log:
    log.write(" ".join(args[:2]) + "\\n")
"""

# Pi's SDK as Fire reaches it (connections/pi/pi_native.sdk_root): a dist folder with its loader and its MCP command.
PI_CONFIG_JS = """import { readFileSync } from 'node:fs';
import { join } from 'node:path';
export function loadMcpConfig({agentDir}) {
  let data = {};
  try { data = JSON.parse(readFileSync(join(agentDir, 'mcp.json'), 'utf8')); } catch {}
  return {servers: Object.entries(data.mcpServers ?? {}).map(([name, config]) => ({name, config})), errors: []};
}
"""
PI_CLI_JS = """import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
export async function runMcpCommand(args, {agentDir}) {
  const file = join(agentDir, 'mcp.json');
  let data = {};
  try { data = JSON.parse(readFileSync(file, 'utf8')); } catch {}
  data.mcpServers ??= {};
  const [verb, name, ...rest] = args;
  if (verb === 'add') {
    if (name in data.mcpServers) return 1;
    const [command, ...more] = rest.slice(rest.indexOf('--') + 1);
    data.mcpServers[name] = more.length ? {command, args: more} : {command};
  } else delete data.mcpServers[name];
  mkdirSync(agentDir, {recursive: true});
  writeFileSync(file, JSON.stringify(data, null, 2) + '\\n');
  appendFileSync(join(agentDir, 'calls.log'), 'mcp ' + verb + '\\n');
  return 0;
}
"""


def _fake_pi(folder: Path) -> Path:
    dist = folder / "dist"
    (dist / "extensions" / "mcp").mkdir(parents=True)
    (dist / "index.js").write_text("export {};\n")
    (dist / "extensions" / "mcp" / "config.js").write_text(PI_CONFIG_JS)
    (dist / "extensions" / "mcp" / "cli.js").write_text(PI_CLI_JS)
    return _fake(dist / "pi", "#!/bin/sh\nexit 0\n")


def _old_app(env: dict) -> Path:
    """The old app's data folder with its launcher, as a machine that ran it has them; its launcher's path."""
    old = window_tools.old_launcher(env)
    old.parent.mkdir(parents=True, exist_ok=True)
    _fake(old, "#!/bin/sh\nexit 1\n")
    return old


EVERY_APP = ("claude-code", "codex", "opencode", "hermes", "gemini", "copilot", "pi", "goose", "cursor")


@pytest.fixture
def every_app(tmp_path, monkeypatch):
    """Every app in the module on this machine, each a stand-in keeping its own settings in tmp_path, each connected."""
    if not shutil.which("node"):
        pytest.skip("Pi's stand-in SDK runs on Node")
    home = tmp_path / "home"
    root = home / "Library" / "Application Support" / "Fire"
    (root / "homes").mkdir(parents=True)
    (home / ".claude").mkdir(parents=True)
    env = {"PATH": os.environ.get("PATH", ""), "HOME": str(home), window_tools.ENABLED_ENV: "on",
           window_tools.FENCE_ENV: str(tmp_path), "FIRE_DIR": str(root),
           "CLAUDE_CONFIG_DIR": str(home / ".claude"), "CODEX_HOME": str(home / ".codex"),
           "XDG_CONFIG_HOME": str(home / ".config"), "HERMES_HOME": str(home / ".hermes"),
           "GEMINI_CLI_HOME": str(home), "GEMINI_CLI_SYSTEM_SETTINGS_PATH": str(tmp_path / "gemini-system.json"),
           "COPILOT_HOME": str(home / ".copilot"), "PI_CODING_AGENT_DIR": str(home / ".pi" / "agent"),
           "CLAUDE_CODE_CLI": str(_fake(tmp_path / "claude", FAKE_CLAUDE)),
           "CODEX_CLI": str(_fake(tmp_path / "codex", FAKE_CODEX)),
           "OPENCODE_CLI": str(_fake(tmp_path / "opencode", FAKE_OPENCODE)),
           "HERMES_CLI": str(_fake(tmp_path / "hermes", FAKE_HERMES)),
           "FIRE_GEMINI_CLI": str(_fake(tmp_path / "gemini", FAKE_GEMINI)),
           "FIRE_COPILOT_CLI": str(_fake(tmp_path / "copilot", FAKE_COPILOT)),
           "FIRE_PI_CLI": str(_fake_pi(tmp_path / "pi")),
           # Fire writes these two apps' files itself; their programs are only there to be found.
           "FIRE_GOOSE_CLI": str(_fake(tmp_path / "goose", "#!/bin/sh\nexit 1\n")),
           "CURSOR_CLI": str(_fake(tmp_path / "cursor-agent", "#!/bin/sh\nexit 1\n"))}
    assert set(window_tools.APPS) == set(EVERY_APP)
    window_tools.install_launcher(root, "http://127.0.0.1:1")
    tools = window_tools.WindowTools(root, root / "homes", orca_home=Orca("open"), env=env)
    connect(tools, *EVERY_APP)
    return tools, env, home


def _apps(tools):
    """Each app as Fire runs it here: (its settings, its program)."""
    out = {}
    for app_id, (program, env, _) in tools.wanted().items():
        out[app_id] = (window_tools.APPS[app_id](env), program)
    return out


def _calls(home: Path) -> dict:
    logs = {"claude-code": home / ".claude" / "calls.log", "opencode": home / ".config" / "opencode" / "calls.log",
            "hermes": home / ".hermes" / "calls.log", "gemini": home / ".gemini" / "calls.log",
            "copilot": home / ".copilot" / "calls.log", "pi": home / ".pi" / "agent" / "calls.log"}
    return {app: path.read_text().splitlines() if path.exists() else [] for app, path in logs.items()}


def test_every_apps_entry_from_the_old_app_is_adopted_through_its_own_commands(every_app, caplog):
    tools, env, home = every_app
    old, launcher = _old_app(env), window_tools.launcher_path(tools.root)
    apps = _apps(tools)
    assert set(apps) == set(EVERY_APP)
    for app, program in apps.values():  # the old app's entries, as the old app wrote them (the same code, its launcher)
        app.add(program, old)
        assert app.inspect(program, launcher) == window_tools.CHANGED
    codex = home / ".codex" / "config.toml"
    codex.write_text(earlier_table(old))  # the old app never named the chat's id
    shutil.rmtree(old.parent.parent)  # the old app's folder deleted since: its entries are adopted all the same
    (home / ".gemini" / "settings.json").chmod(0o600)  # as the old app's pass left it (Gemini's own write is 0644)
    rules = claude_rules(home)
    seeded = _calls(home)
    with caplog.at_level("INFO"):
        assert tools.reconcile() == {app: "adopted" for app in EVERY_APP}
    for app_id, (app, program) in apps.items():
        assert app.inspect(program, launcher) == window_tools.OURS, app_id
        assert f"{app.name}'s own settings started the old app's launcher {old}; Fire adopted it" in caplog.text
    assert "changed by hand" not in caplog.text
    # Each app's own commands: out, then in again (OpenCode has no remove command: its entry came out of the file).
    assert {app: calls[len(seeded[app]):] for app, calls in _calls(home).items()} == {
        "claude-code": ["mcp remove", "mcp add"], "opencode": ["mcp add"], "hermes": ["mcp remove", "mcp add"],
        "gemini": ["mcp remove", "mcp add"], "copilot": ["mcp remove", "mcp add"], "pi": ["mcp remove", "mcp add"]}
    assert codex.read_text().strip() == (earlier_table(launcher) + 'env_vars = ["ORCA_AGENT_SESSION_ID"]').strip()
    assert claude_rules(home) == rules == list(window_tools.RULES)  # the allow rules name the tools: kept as they were
    assert oct((home / ".gemini" / "settings.json").stat().st_mode & 0o777) == "0o600"  # Gemini's write didn't widen it
    ledger = tools.read_ledger()["apps"]
    assert set(ledger) == set(EVERY_APP) and all(ledger[a]["program"] == apps[a][1] for a in EVERY_APP)
    # Fire's own now: a restart changes nothing, and disconnecting takes it out (the old app's entry never comes back).
    after = _calls(home)
    assert tools.reconcile() == {app: "ours" for app in EVERY_APP} and _calls(home) == after
    disconnect(tools, *EVERY_APP)
    assert tools.reconcile() == {app: "removed" for app in EVERY_APP}
    for app_id, (app, program) in apps.items():
        assert app.inspect(program, launcher) == window_tools.ABSENT, app_id
    assert claude_rules(home) == [] and tools.read_ledger()["apps"] == {}


def test_only_the_old_apps_launcher_exactly_is_adopted(world, caplog):
    """An entry under Fire's name that differs from the old app's in any way is the user's: left alone, in words."""
    tools, env, home = world
    old = window_tools.old_launcher(env)
    claude_json = home / ".claude" / ".claude.json"
    for command, args in ((str(old), ["--verbose"]),  # the old launcher, given arguments by hand
                          (str(old.with_name("other-mcp")), []),  # another program in the old app's folder
                          (str(home / "Mini-Elmo" / "bin" / old.name), [])):  # a Mini-Elmo folder somewhere else
        claude_json.write_text(json.dumps({"mcpServers": {"fire_window": {"type": "stdio", "command": command,
                                                                          "args": args, "env": {}}}}))
        (home / ".codex").mkdir(exist_ok=True)
        codex = home / ".codex" / "config.toml"  # the old app's table with a setting added by hand
        codex.write_text(f"[mcp_servers.fire_window]\ncommand = {json.dumps(str(old))}\nstartup_timeout_sec = 30\n")
        before = {p: p.read_bytes() for p in (claude_json, codex)}
        connect(tools, "claude-code", "codex")
        tools._said.clear()
        with caplog.at_level("INFO"):
            assert tools.reconcile() == {"claude-code": "changed", "codex": "changed"}
        assert all(p.read_bytes() == data for p, data in before.items())
        assert "changed by hand" in caplog.text and "adopted" not in caplog.text
        assert not (home / ".claude" / "calls.log").exists() and tools.read_ledger()["apps"] == {}
        caplog.clear()


def test_an_adoption_the_app_refuses_is_said_and_fires_entry_added_on_a_later_pass(world, tmp_path, caplog):
    """The app took the old entry out but refused Fire's: the log says why, and the next pass adds Fire's as missing."""
    tools, env, home = world
    old, launcher = _old_app(env), window_tools.launcher_path(tools.root)
    window_tools.ClaudeCode(env).add(env["CLAUDE_CODE_CLI"], old)  # the old app's entry
    refuse = tmp_path / "refuse"
    refuse.touch()
    refusing = _fake(tmp_path / "claude-refusing", f"""#!/bin/sh
if [ "$2" = add ] && [ -e '{refuse}' ]; then echo 'no room for it' >&2; exit 1; fi
exec '{env["CLAUDE_CODE_CLI"]}' "$@"
""")
    tools.env = {**env, "CLAUDE_CODE_CLI": str(refusing)}
    (tools.homes_dir / "claude-code.json").write_text(json.dumps({"name": "Claude Code"}))
    with caplog.at_level("WARNING"):
        assert tools.reconcile() == {"claude-code": "error"}
    assert "Claude Code: no room for it" in caplog.text
    assert claude_servers(home) == {} and tools.read_ledger()["apps"] == {}
    refuse.unlink()
    assert tools.reconcile() == {"claude-code": "ours"}
    assert claude_servers(home)["fire_window"]["command"] == str(launcher) and "claude-code" in tools.read_ledger()["apps"]


# ── OpenCode, versions 1 and 2 ────────────────────────────────────────────────────────────────────────────────────

#: Real OpenCode programs to run the same tests on, each in its own scratch home (a path list).
REAL_OPENCODE = [path for path in os.environ.get("FIRE_TEST_OPENCODES", "").split(os.pathsep) if path]


@pytest.fixture(params=["version 1", "version 2", *REAL_OPENCODE])
def opencode(request, tmp_path, monkeypatch):
    """OpenCode alone on this machine, connected: (tools, its settings folder, the launcher)."""
    fake = {"version 1": FAKE_OPENCODE_1, "version 2": FAKE_OPENCODE}.get(request.param)
    home = tmp_path / "home"
    root = home / "Fire data"
    (root / "homes").mkdir(parents=True)
    env = {"PATH": os.environ.get("PATH", ""), "HOME": str(home), "XDG_CONFIG_HOME": str(home / ".config"),
           "XDG_DATA_HOME": str(home / "data"), "XDG_STATE_HOME": str(home / "state"), "XDG_CACHE_HOME": str(home / "cache"),
           window_tools.ENABLED_ENV: "on", window_tools.FENCE_ENV: str(tmp_path),
           "OPENCODE_CLI": str(_fake(tmp_path / "opencode", fake)) if fake else request.param}
    monkeypatch.setattr(window_tools, "APPS", {"opencode": window_tools.OpenCode})
    launcher = window_tools.install_launcher(root, "http://127.0.0.1:1")
    tools = window_tools.WindowTools(root, root / "homes", env=env)
    return tools, home / ".config" / "opencode", launcher


def opencode_entries(folder: Path) -> list:
    from connections.opencode import mcp

    docs = [doc for name in mcp.FILES if (doc := mcp.load(folder / name))]
    return [server["command"] for doc in docs for parts, server in mcp.server_paths(doc.root.value)
            if parts[-1] == "fire_window"]


MINE = '{\n  "$schema": "https://opencode.ai/config.json",\n  "mcp": {\n    "mine": {\n      "type": "local",\n' \
       '      "command": ["/bin/cat"]\n    }\n  }\n}\n'


@pytest.mark.parametrize("had", [None, "opencode.json", "opencode.jsonc"])
def test_either_opencode_gets_the_entry_once_and_gives_it_back(opencode, had):
    tools, folder, launcher = opencode
    if had:
        folder.mkdir(parents=True)
        (folder / had).write_text(MINE)
    connect(tools, "opencode")
    assert tools.answer("opencode") == {"state": "coming"}
    for _ in range(2):
        assert tools.reconcile() == {"opencode": "ours"}
        assert opencode_entries(folder) == [[str(launcher)]] and tools.answer("opencode") is None
    disconnect(tools, "opencode")
    assert tools.reconcile() == {"opencode": "removed"}
    left = {path.name: path.read_text() for path in folder.glob("opencode.json*")}
    if had:  # version 1 with a lone opencode.jsonc may put its own file beside it: the person's is as it was
        assert left[had] == MINE and opencode_entries(folder) == []
    else:
        assert left == {}


def test_opencodes_entry_comes_out_of_a_file_changed_since_and_nothing_else_moves(opencode):
    tools, folder, launcher = opencode
    connect(tools, "opencode")
    tools.reconcile()
    path, = folder.glob("opencode.json*")
    body = json.loads(path.read_text())["mcp"]
    entry = json.dumps({"type": "local", "command": [str(launcher)]})
    where = '"servers": {"fire_window": %s}' if "servers" in body else '"fire_window": %s'
    text = '{\n\t// my notes\n\t"mcp": {"mine": {"type": "local", "command": ["/bin/cat"]}, ' + where % entry + '},\n}\n'
    path.write_text(text)
    disconnect(tools, "opencode")
    assert tools.reconcile() == {"opencode": "removed"}
    cut = '"servers": {}' if "servers" in body else ""
    assert path.read_text().replace(" ", "") == text.replace(where % entry, cut).replace(" ", "").replace(",},\n", "},\n")


def test_opencodes_own_changed_entry_is_left_alone_wherever_it_stands(opencode):
    tools, folder, launcher = opencode
    folder.mkdir(parents=True)
    for name, body in (("opencode.jsonc", {"mcp": {"fire_window": {"type": "local", "command": ["/bin/cat"]}}}),
                       ("opencode.json", {"mcp": {"servers": {"fire_window": {"type": "local", "command": ["/bin/cat"]}}}})):
        (folder / name).write_text(json.dumps(body))
        connect(tools, "opencode")
        assert tools.reconcile() == {"opencode": "changed"}
        assert json.loads((folder / name).read_text()) == body
        disconnect(tools, "opencode")
        tools.reconcile()
        assert json.loads((folder / name).read_text()) == body
        (folder / name).unlink()


def test_an_entry_that_could_not_be_added_is_a_sentence_for_setup(world, tmp_path):
    """Any app: its refusal goes to the log, and setup gets one plain sentence instead of nothing."""
    tools, env, home = world
    tools.env = {**env, "CLAUDE_CODE_CLI": str(_fake(tmp_path / "refusing", "#!/bin/sh\nexit 1\n"))}
    connect(tools, "claude-code", "codex")
    assert tools.answer("claude-code") == {"state": "coming"} and tools.answer("cursor") is None
    assert tools.reconcile() == {"claude-code": "error", "codex": "ours"}
    assert tools.answer("codex") is None
    assert tools.answer("claude-code") == {"state": "failed", "said": (
        "Fire couldn’t add fire_window to Claude Code’s settings, so only chats started in Fire can use Fire’s window."),
        "short": "Window control is off", "why": "refusing said no (1)."}
    tools.env = env  # an update of the app fixed it
    tools.reconcile()
    assert tools.answer("claude-code") is None


def test_setups_row_has_the_note_its_short_words_and_what_the_app_said(tmp_path):
    from fire_engine.connection_setup import ConnectionSetup
    from fire_engine.homes.supervisor import Homes

    told = {"state": "failed", "said": "The whole sentence.", "short": "The short one.", "why": "config.toml isn't readable TOML"}
    setup = ConnectionSetup(Homes(tmp_path), tools=lambda key: told if key == "codex" else None)
    rows = {row["id"]: row for row in setup.rows([{"id": key, "name": key, "state": "connected", "reason": ""} for key in ("codex", "hermes")])}
    assert (rows["codex"]["note"], rows["codex"]["noteShort"]) == ("The whole sentence.", "The short one.")
    assert rows["codex"]["details"].startswith("codex: config.toml isn't readable TOML\n")
    assert not {"note", "noteShort", "details"} & set(rows["hermes"])


@pytest.mark.parametrize(("system", "folder"), [("darwin", "home/.hermes"), ("linux", "home/.hermes"), ("win32", "local/hermes")])
def test_hermes_settings_are_where_hermes_keeps_them_on_each_system(tmp_path, monkeypatch, system, folder):
    monkeypatch.setattr(sys, "platform", system)
    env = {"HOME": str(tmp_path / "home"), "LOCALAPPDATA": str(tmp_path / "local")}
    assert window_tools.Hermes(env).places() == [tmp_path / folder / "config.yaml"]
    assert window_tools.Hermes({**env, "HERMES_HOME": str(tmp_path / "own")}).places() == [tmp_path / "own/config.yaml"]
