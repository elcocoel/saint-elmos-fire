"""No file link in a chat opens the folder where a connected app keeps its keys, however the link reaches it."""
from __future__ import annotations

import asyncio
from pathlib import Path
from types import SimpleNamespace

import pytest

import every_connection
from fire_engine import acp_home, desktop_platform, key_folders
from saint_elmo_kit.host import RpcError

SECRET = "sk-not-a-real-key"


@pytest.fixture
def home(tmp_path, monkeypatch):
    """A home folder of its own, with none of the variables that move an app's folder."""
    for name in key_folders._variables():
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setenv("HOME", str(tmp_path / "home"))
    monkeypatch.setenv("USERPROFILE", str(tmp_path / "home"))
    key_folders._held.cache_clear()
    (tmp_path / "home").mkdir()
    return tmp_path / "home"


def keep(path: Path) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(SECRET)
    return path


def bridge(tmp_path, folder: Path):
    """The shared ACP bridge with one chat in ``folder``."""
    one = acp_home.AcpHome.__new__(acp_home.AcpHome)
    one.store, one.chats = tmp_path / "store", {"chat": SimpleNamespace(folder=str(folder))}
    one.pictures = acp_home.Pictures(one.store)
    return one


def reads(one, path) -> str | None:
    try:
        return asyncio.run(one.resource_read(None, {"uri": Path(path).as_uri() if Path(path).is_absolute() else f"file://{path}", "encoding": "utf-8"}))["data"]
    except RpcError:
        return None


@pytest.mark.parametrize("app, variables, kept", [
    ("goose", {}, "~/.config/goose/secrets.yaml"),
    ("goose", {"XDG_CONFIG_HOME": "~/work/conf"}, "~/work/conf/goose/secrets.yaml"),
    ("goose", {"GOOSE_PATH_ROOT": "~/work/goose-root"}, "~/work/goose-root/config/secrets.yaml"),
    ("goose", {"XDG_CONFIG_HOME": "~/work/conf"}, "~/.config/goose/secrets.yaml"),  # kept from before it was moved
    ("opencode", {}, "~/.local/share/opencode/auth.json"),
    ("opencode", {}, "~/.config/opencode/opencode.json"),
    ("opencode", {"XDG_DATA_HOME": "~/work/data"}, "~/work/data/opencode/auth.json"),
    ("opencode", {"OPENCODE_CONFIG_DIR": "~/work/oc"}, "~/work/oc/opencode.jsonc"),
    ("opencode", {"OPENCODE_DB": "~/work/db/chats.db"}, "~/work/db/chats.db"),
    ("opencode", {"OPENCODE_DB": "~/work/db/chats.db"}, "~/work/db/chats.db-wal"),
    ("cursor", {"CURSOR_CONFIG_DIR": "~/work/cur"}, "~/work/cur/cli-config.json"),
    ("cursor", {}, "~/.config/cursor/auth.json"),
    ("pi", {"PI_CODING_AGENT_DIR": "~/work/pi"}, "~/work/pi/auth.json"),
    ("codex", {"CODEX_HOME": "~/work/codex"}, "~/work/codex/auth.json"),
])
def test_a_chat_whose_folder_holds_the_key_folder_opens_none_of_it(home, tmp_path, monkeypatch, app, variables, kept):
    for name, value in variables.items():
        monkeypatch.setenv(name, value.replace("~", str(home)))
    secret = keep(Path(kept.replace("~", str(home))))
    folder = secret.parent.parent
    notes = folder / "notes.md"
    notes.write_text("mine")
    one = bridge(tmp_path, folder)
    assert reads(one, notes) == "mine"
    assert reads(one, secret) is None                                              # a link
    (folder / "docs").mkdir()
    assert reads(one, f"{folder}/docs/../{secret.relative_to(folder)}") is None    # a relative path
    (folder / "link").symlink_to(secret.parent)
    (folder / "one.yaml").symlink_to(secret)
    assert reads(one, folder / "link" / secret.name) is None and reads(one, folder / "one.yaml") is None
    # Other capitals: a Mac and Windows open the same file, elsewhere there is none.
    assert reads(one, folder / secret.parent.name.upper() / secret.name.upper()) is None
    assert reads(bridge(tmp_path, secret.parent), secret) is None                  # the chat's folder is the key folder


@pytest.mark.parametrize("system, variables, kept", [
    ("win32", {"APPDATA": "{home}/AppData/Roaming"}, "AppData/Roaming/Block/goose/config/secrets.yaml"),
    ("win32", {}, ".local/share/opencode/auth.json"),
    ("win32", {"LOCALAPPDATA": "{home}/AppData/Local"}, "AppData/Local/hermes/auth.json"),
    ("linux", {}, ".config/goose/secrets.yaml"),
    ("linux", {}, ".config/Goose/settings.json"),
    ("darwin", {}, "Library/Application Support/Goose/settings.json"),
])
def test_each_system_has_its_own_places(home, tmp_path, monkeypatch, system, variables, kept):
    for name, value in variables.items():
        monkeypatch.setenv(name, value.format(home=home))
    monkeypatch.setattr(desktop_platform, "node_platform", lambda *_: system)
    key_folders._held.cache_clear()
    try:
        assert reads(bridge(tmp_path, home / "x"), keep(home / kept)) is None and key_folders.closed(home / kept)
    finally:
        key_folders._held.cache_clear()


@pytest.mark.parametrize("folder", [".local/share/opencode/worktree/a1/site", ".codex/worktrees/a1/site", ".cursor/worktrees/site/a1"])
def test_a_chat_in_a_worktree_an_app_keeps_there_opens_its_own_files(home, tmp_path, folder):
    page = keep(home / folder / "index.html")
    one = bridge(tmp_path, home / folder)
    assert reads(one, page) == SECRET
    root = home / Path(*Path(folder).parts[:-3])
    (home / folder / "out").symlink_to(keep(root / "auth.json"))
    assert reads(one, home / folder / "out") is None


@pytest.mark.parametrize("moved", [False, True])
def test_of_grok_builds_folder_only_the_pictures_it_made_open(home, tmp_path, monkeypatch, moved):
    root = home / ("work/grok" if moved else ".grok")
    if moved:
        monkeypatch.setenv("GROK_HOME", str(root))
    projects = root / "agent-host/projects"
    made = keep(projects / "one/assets/a.png")
    keys, chat = keep(root / "auth.json"), keep(projects / "one/agent-transcripts/c.jsonl")
    shut = [keys, chat, keep(projects / "assets"), keep(projects / "one/assets.json"), keep(projects / "one/deep/assets/a.png"),
            keep(root / "sessions/x/assets/a.png"), projects / "one/assets", projects / "one/assets/../agent-transcripts/c.jsonl"]
    (made.parent / "file.png").symlink_to(keys)
    (made.parent / "folder").symlink_to(chat.parent)
    (projects / "two").mkdir()
    (projects / "two/assets").symlink_to(root)                                      # the assets folder itself is a link
    shut += [made.parent / "file.png", made.parent / "folder/c.jsonl", projects / "two/assets/auth.json"]
    one = bridge(tmp_path, home)
    one.chats["chat"].folder = str(root)
    assert reads(one, made) == SECRET
    assert [str(path) for path in shut if not key_folders.closed(path) or reads(one, path) is not None] == []


@pytest.mark.parametrize("app", every_connection.shown())
def test_every_app_users_see_says_its_folder(app):
    places = key_folders.said()[app]
    assert any("%" not in (place if isinstance(place, str) else place["path"]) for place in places), "say its usual place too"


def test_a_listing_of_thousands_of_files_asks_for_the_folders_once(home, monkeypatch):
    asked = []
    real = key_folders.folders
    monkeypatch.setattr(key_folders, "folders", lambda *a: asked.append(1) or real(*a))
    for number in range(5000):
        key_folders.closed(home / "site" / f"{number}.txt")
    assert len(asked) <= 5
