"""Goose's and Cursor's own MCP servers: read from their settings files, and one more or less leaves every other byte."""
from __future__ import annotations

import os
from pathlib import Path

import pytest

from fire_engine import desktop_platform, mcp_files, mcp_inventory, mcp_registration
from saint_elmo_kit.host import RpcError

GOOSE = """\
# my own notes
GOOSE_PROVIDER: ollama   # the big one
extensions:   # keep this order

  # the tools I use
  developer:
    enabled: true
    type: platform
    name: developer
  github:
    type: stdio
    name: GitHub
    cmd: npx
    args:
    - -y
    - "@modelcontextprotocol/server-github"
    envs: {TOKEN: abc}
    env_keys: [GITHUB_TOKEN]
    enabled: true
    # said by a friend

# the end
GOOSE_MODEL: 'inkling'
"""
SHAPES = {
    "goose": {
        "none": None, "empty": "", "comments": "# nothing yet\n", "full": GOOSE, "windows": GOOSE.replace("\n", "\r\n"),
        "no extensions": "GOOSE_MODEL: a\n", "no line end": "# top\nGOOSE_MODEL: a", "deep": "extensions:\n      a:\n        type: builtin\n        name: a",
        "none listed": "extensions: {}\nGOOSE_MODEL: a\n"},
    "cursor": {
        "none": None, "empty": "{}", "no servers": '{\n  "other": 1\n}\n', "servers": '{"mcpServers": {"a": {"url": "https://a.b/mcp"}}}',
        "comments": '{\n\t// mine\n\t"mcpServers": {\n\t\t"a": {"command": "x"}, // last\n\t},\n}\n',
        "windows": '{\r\n  "mcpServers": {\r\n    "a": {"command": "x"}\r\n  }\r\n}\r\n'}}
CASES = [(app, shape) for app, shapes in SHAPES.items() for shape in shapes]
SERVERS = {"stdio": {"command": "npx", "args": ["-y", "@scope/some: thing", "it's \"so\""]}, "http": {"url": "https://mcp.example.com/mcp"}}


@pytest.fixture
def home(tmp_path, monkeypatch):
    for name in ("GOOSE_PATH_ROOT", "XDG_CONFIG_HOME", "GOOSE_ADDITIONAL_CONFIG_FILES", "APPDATA", "PROGRAMDATA"):
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setenv("HOME", str(tmp_path / "home"))
    monkeypatch.setenv("USERPROFILE", str(tmp_path / "home"))
    return tmp_path / "home"


def settings(app, text) -> Path:
    path = mcp_files.ADAPTERS[app].file(os.environ)
    if text is not None:
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(text.encode())
        os.chmod(path, 0o600)
    return path


def change(app, name, config, remove=False, **more):
    return mcp_files.change(app, {"name": name, "config": config, "remove": remove}, **more)


def listed(app, workspaces=()):
    issues = []
    rows = list(mcp_inventory.declarations(app, list(workspaces), issues))
    assert issues == []
    return {row["name"]: (row, raw) for row, raw in rows}


@pytest.mark.parametrize("kind", SERVERS)
@pytest.mark.parametrize("app, shape", CASES)
def test_one_server_in_and_out_leaves_the_file_as_it_was(home, tmp_path, app, shape, kind):
    before = SHAPES[app][shape]
    path, undo, config = settings(app, before), tmp_path / "undo.json", SERVERS[kind]
    assert change(app, "My-Tool", config, undo=undo) == {"registered": True}
    after = path.read_bytes().decode()
    if shape != "none listed":  # its {} becomes the entry
        rest = iter(after)
        assert all(letter in rest for letter in before or ""), after
    row, raw = listed(app)["My-Tool"]
    assert row["enabled"] and row["transport"] == ("HTTP" if kind == "http" else "Stdio") and raw == config
    if before is not None and desktop_platform.node_platform() != "win32":
        assert path.stat().st_mode & 0o777 == 0o600
    assert change(app, "My-Tool", raw, remove=True, undo=undo) == {"registered": False}
    assert (path.read_bytes().decode() if path.exists() else None) == before


@pytest.mark.parametrize("app, shape", [("goose", "full"), ("goose", "windows"), ("goose", "deep"), ("goose", "no extensions"),
                                        ("cursor", "servers"), ("cursor", "windows")])
def test_a_file_the_user_changed_since_loses_only_the_entry(home, tmp_path, app, shape):
    path = settings(app, SHAPES[app][shape])
    change(app, "one", SERVERS["stdio"], undo=tmp_path / "undo.json")
    change(app, "two", SERVERS["http"], undo=tmp_path / "undo.json")
    change(app, "one", SERVERS["stdio"], remove=True, undo=tmp_path / "undo.json")
    change(app, "two", SERVERS["http"], remove=True, undo=tmp_path / "undo.json")
    assert path.read_bytes().decode() == SHAPES[app][shape]


def test_goose_writing_its_file_anew_still_leaves_fires_entry_to_be_taken_out(home):
    path = settings("goose", GOOSE)
    change("goose", "My-Tool", SERVERS["stdio"])
    import yaml

    config = yaml.safe_load(path.read_text())
    config["extensions"]["my-tool"].update(envs={}, env_keys=[], timeout=None, cwd=None, bundled=None, description="")
    path.write_text(yaml.safe_dump(config, sort_keys=False))
    change("goose", "My-Tool", listed("goose")["My-Tool"][1], remove=True)
    assert yaml.safe_load(path.read_text()) == yaml.safe_load(GOOSE)


@pytest.mark.parametrize("app, name", [("goose", "GITHUB"), ("goose", "Developer"), ("cursor", "a")])
def test_a_name_that_is_there_is_never_written_over(home, app, name):
    path = settings(app, SHAPES[app]["full" if app == "goose" else "servers"])
    before = path.read_bytes()
    with pytest.raises(RpcError):
        change(app, name, SERVERS["stdio"])
    assert path.read_bytes() == before


def test_a_name_goose_gave_a_tool_of_its_own_is_refused(home):
    with pytest.raises(RpcError):
        change("goose", "Summon", SERVERS["stdio"], taken_names=["summon"])
    assert not mcp_files.ADAPTERS["goose"].file(os.environ).exists()


@pytest.mark.parametrize("app, text", [("goose", "extensions: [a]\n"), ("goose", "extensions: {a: {type: builtin}}\n"), ("goose", "{a: 1}\n"),
                                       ("goose", "a: [\n"), ("goose", "extensions:\nb: 1\n"), ("goose", "a: 1\n---\nb: 1\n"),
                                       ("cursor", "[]"), ("cursor", '{"mcpServers": 3}'), ("cursor", "{")])
def test_a_file_in_another_shape_is_left_alone(home, app, text):
    path = settings(app, text)
    with pytest.raises(RpcError):
        change(app, "one", SERVERS["stdio"])
    assert path.read_text() == text


def test_a_changed_entry_is_not_fires_to_take_out(home):
    path = settings("cursor", '{"mcpServers": {"one": {"command": "other"}}}')
    with pytest.raises(RpcError):
        change("cursor", "one", SERVERS["stdio"], remove=True)
    assert "other" in path.read_text()


def test_a_linked_settings_file_stays_a_link(home, tmp_path):
    path = settings("cursor", None)
    path.parent.mkdir(parents=True)
    (tmp_path / "dotfiles.json").write_text("{}")
    path.symlink_to(tmp_path / "dotfiles.json")
    change("cursor", "one", SERVERS["stdio"], undo=tmp_path / "undo.json")
    assert path.is_symlink() and "one" in (tmp_path / "dotfiles.json").read_text()
    change("cursor", "one", SERVERS["stdio"], remove=True, undo=tmp_path / "undo.json")
    assert path.is_symlink() and (tmp_path / "dotfiles.json").read_text() == "{}"


def test_goose_lists_the_servers_and_none_of_its_own_tools(home, tmp_path, monkeypatch):
    settings("goose", GOOSE)
    more = tmp_path / "more.yaml"
    more.write_text("extensions:\n  github: {type: stdio, name: GitHub, cmd: old}\n"
                    "  web: {type: streamable_http, name: web, uri: 'https://a.b/mcp', enabled: false}\n")
    monkeypatch.setenv("GOOSE_ADDITIONAL_CONFIG_FILES", str(more))
    rows = listed("goose")
    assert set(rows) == {"GitHub", "web"}
    assert rows["GitHub"][0]["scope"] == "user" and not rows["web"][0]["enabled"]
    # Its key is in Goose's own store: a copy elsewhere would start without it.
    assert mcp_registration.portable_config(rows["GitHub"][1]) is None


def test_cursor_lists_the_users_servers_and_a_projects(home, tmp_path):
    settings("cursor", SHAPES["cursor"]["comments"])
    project = tmp_path / "site" / ".cursor"
    project.mkdir(parents=True)
    (project / "mcp.json").write_text('{"mcpServers": {"b": {"url": "https://a.b/mcp"}}}')
    assert {name: row["scope"] for name, (row, _) in listed("cursor", [tmp_path / "site"]).items()} == {"a": "user", "b": "workspace"}


def test_an_unreadable_file_is_said_and_not_none(home):
    for app, text in (("goose", "a: ["), ("goose", "extensions: 3\n"), ("cursor", "{")):
        settings(app, text)
        issues = []
        assert list(mcp_inventory.declarations(app, [], issues)) == [] and issues


@pytest.mark.parametrize("app", mcp_files.ADAPTERS)
def test_a_server_with_keys_or_settings_the_app_has_no_word_for_is_not_copied(app):
    adapter = mcp_files.ADAPTERS[app]
    for config in ({"command": "x", "env": {"TOKEN": "a"}}, {"url": "https://a.b/mcp", "http_headers": {"A": "b"}},
                   {"command": "x", "cwd": "/tmp"}, {"url": "https://u:p" + "@a.b/mcp"}, {"command": "x", "disabled_tools": ["a"]}):
        assert adapter.native_config("one", config) is None, config
    assert not adapter.source_supported({"command": "x", "env": {"TOKEN": "a"}})


@pytest.mark.parametrize("system, variables, path", [
    ("darwin", {}, ".config/goose/config.yaml"), ("linux", {"XDG_CONFIG_HOME": "{home}/x"}, "x/goose/config.yaml"),
    ("win32", {"APPDATA": "{home}/AppData/Roaming"}, "AppData/Roaming/Block/goose/config/config.yaml"),
    ("win32", {"GOOSE_PATH_ROOT": "{home}/g"}, "g/config/config.yaml")])
def test_goose_keeps_its_settings_where_each_system_has_them(home, monkeypatch, system, variables, path):
    monkeypatch.setattr(desktop_platform, "node_platform", lambda *_: system)
    monkeypatch.setattr(mcp_files.ADAPTERS["goose"], "for_system", lambda **by: {"darwin": by["mac"], "win32": by["windows"], "linux": by["linux"]}[system])
    env = {"HOME": str(home), **{name: value.format(home=home) for name, value in variables.items()}}
    assert mcp_files.ADAPTERS["goose"].file(env) == home / path


@pytest.mark.parametrize("app, shape", CASES)
def test_fires_window_is_there_while_the_app_is_connected_and_gone_after(home, tmp_path, monkeypatch, app, shape):
    """Connecting the app is the user's yes; disconnecting puts the file back byte for byte."""
    from fire_engine import window_tools

    before, path = SHAPES[app][shape], settings(app, SHAPES[app][shape])
    root = home / "Fire"
    (root / "homes").mkdir(parents=True)
    program = tmp_path / "program"
    program.write_text("#!/bin/sh\nexit 1\n")
    program.chmod(0o755)
    env = {**os.environ, window_tools.ENABLED_ENV: "on", window_tools.FENCE_ENV: str(tmp_path),
           {"goose": "FIRE_GOOSE_CLI", "cursor": "CURSOR_CLI"}[app]: str(program)}
    monkeypatch.setattr(window_tools, "APPS", {app: window_tools.APPS[app]})
    tools = window_tools.WindowTools(root, root / "homes", env=env)
    assert tools.reconcile() == {} and (path.read_bytes().decode() if path.exists() else None) == before
    (root / "homes" / f"{app}.json").write_text("{}")
    assert tools.reconcile() == {app: "ours"} == tools.reconcile() and tools.answer(app) is None
    server = mcp_files.ADAPTERS[app].servers(path.read_bytes().decode())[window_tools.NAME]
    assert server == {"command": str(window_tools.launcher_path(root))}
    (root / "homes" / f"{app}.json").unlink()
    assert tools.reconcile() == {app: "removed"}
    assert (path.read_bytes().decode() if path.exists() else None) == before


@pytest.mark.parametrize("app", mcp_files.ADAPTERS)
def test_an_entry_under_fires_name_that_is_the_users_stays(home, tmp_path, app):
    from fire_engine import window_tools

    settings(app, None)
    change(app, window_tools.NAME, {"command": "mine"})
    one, before = window_tools.APPS[app](dict(os.environ)), mcp_files.ADAPTERS[app].file(os.environ).read_bytes()
    assert one.inspect("", tmp_path / "launcher") == window_tools.CHANGED
    one.add("", tmp_path / "launcher")
    one.remove("", tmp_path / "launcher")
    assert one.places()[0].read_bytes() == before
