import pytest

from fire_engine.shortcut_preferences import ShortcutPreferences, rows


def test_edits_are_per_platform_and_survive_new_instances(tmp_path):
    prefs = ShortcutPreferences(tmp_path)
    prefs.update({"platform": "darwin", "action": "chat.find", "bindings": ["Alt+Meta+KeyK"]})
    prefs.update({"platform": "linux", "action": "chat.find", "bindings": []})
    prefs.update({"terminalPolicy": "terminal-first"})
    saved = ShortcutPreferences(tmp_path).read()
    assert saved == {"revision": 3, "terminalPolicy": "terminal-first",
                     "platformBindings": {"darwin": {"chat.find": ["Alt+Meta+KeyK"]}, "linux": {"chat.find": []}}}
    prefs.update({"platform": "darwin", "action": "chat.find", "bindings": None})
    assert prefs.read()["platformBindings"] == {"linux": {"chat.find": []}}


@pytest.mark.parametrize("action,chords", [
    ("made.up", ["Ctrl+KeyG"]), ("layout.recover", []), ("chat.find", ["input raw"]),
    ("tab.selectByIndex", ["Alt+KeyA"]), ("chat.find", ["Meta+Meta+KeyA"]),
])
def test_refuses_unknown_fixed_or_invalid_chords(tmp_path, action, chords):
    with pytest.raises(ValueError):
        ShortcutPreferences(tmp_path).update({"platform": "darwin", "action": action, "bindings": chords})
    assert list(tmp_path.iterdir()) == []


def test_world_inventory_has_fire_defaults_and_native_source_markers():
    objects = rows({"fire", "orca", "gemini"}, {"keybinding", "shortcutSource"})
    assert any(kind == "keybinding" and row["home"] == "fire" and row["id"] == "tab.newTerminal"
               and row["defaultBindings"]["darwin"] == ["Mod+T"] for kind, row in objects)
    assert any(kind == "shortcutSource" and row["home"] == "orca" and row["id"] == "shortcut-settings"
               for kind, row in objects)
    assert any(kind == "shortcutSource" and row["home"] == "gemini" and row["ownership"] == "fire"
               for kind, row in objects)


def test_projects_only_declared_native_fields(tmp_path):
    from fire_engine.shortcut_preferences import observe

    folder = tmp_path / ".gemini"
    folder.mkdir()
    (folder / "settings.json").write_text('{"general": {"vimMode": true}, "authentication": {"value": "private"}}')
    (folder / "keybindings.json").write_text('{"app.exit": ["ctrl+x"], "app.help": []}')
    data = {row["id"]: observe(row, tmp_path) for _, row in rows({"gemini"}, {"shortcutSource"})}
    assert data["editing-mode"] == {"settings": {"general.vimMode": True}}
    assert data["keybindings"] == {"bindings": {"default": {"app.exit": ["ctrl+x"], "app.help": []}}}


def test_legacy_import_is_atomic_and_requires_the_preview_revision(tmp_path):
    prefs = ShortcutPreferences(tmp_path)
    start = prefs.update({"terminalPolicy": "terminal-first"})
    request = {"platform": "darwin", "expectedRevision": start["revision"], "confirmed": True,
               "imported": {"tab.newAgent.codex": ["Alt+Meta+KeyU"], "editor.save": ["Meta+KeyS"]}}
    with pytest.raises(ValueError):
        prefs.update({**request, "confirmed": False})
    with pytest.raises(ValueError):
        prefs.update({**request, "imported": {**request["imported"], "never.a.shortcut": []}})
    assert prefs.read() == start
    saved = prefs.update(request)
    assert saved["platformBindings"] == {"darwin": request["imported"]}
    with pytest.raises(ValueError, match="Review the import again"):
        prefs.update(request)
    assert prefs.read() == saved


def test_file_edit_validates_all_bindings_and_does_not_overwrite_a_changed_file(tmp_path):
    import json

    prefs = ShortcutPreferences(tmp_path)
    old = prefs.file_description()
    file = json.loads(old["contents"])
    file["platformBindings"]["darwin"] = {"tab.newAgent.codex": ["Alt+KeyU"]}
    updated = prefs.replace_file(old["signature"], json.dumps(file))
    assert updated["revision"] == 1
    assert json.loads(prefs.path.read_text()) == updated
    assert prefs.path.stat().st_mode & 0o777 == 0o600
    with pytest.raises(ValueError, match="Reload from Disk"):
        prefs.replace_file(old["signature"], old["contents"])
    file["platformBindings"]["darwin"] = {"tab.newAgent.codex": ["KeyU"]}
    with pytest.raises(ValueError, match="valid key combination"):
        prefs.replace_file(prefs.file_description()["signature"], json.dumps(file))
    assert prefs.read() == updated


def test_file_actions_use_the_fixed_owner_path_and_refuse_agents(tmp_path, monkeypatch):
    from types import SimpleNamespace
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from fire_engine import shortcut_preferences

    calls = []
    app = FastAPI()
    app.state.lane = SimpleNamespace(allowed=None)
    app.state.shortcut_preferences = ShortcutPreferences(tmp_path)

    async def launch(args):
        calls.append(args)

    import sys

    monkeypatch.setattr(sys, "platform", "darwin")  # the platform layer's answer: macOS open
    monkeypatch.setattr(shortcut_preferences.shutil, "which", lambda _name: None)
    shortcut_preferences.mount_file_actions(app, run=launch)
    client = TestClient(app)
    route = shortcut_preferences.FILE_ROUTE
    assert client.get(route, headers={"authorization": "Bearer agent"}).status_code == 403
    assert client.post(route, json={"action": "reveal", "confirmed": False}).status_code == 422
    assert client.post(route, json={"action": "reveal", "confirmed": True, "path": "/private/elsewhere"}).status_code == 422
    assert not calls
    assert client.post(route, json={"action": "reveal", "confirmed": True}).json() == {"ok": True}
    assert calls == [["open", "-R", str(tmp_path / "keyboard_shortcuts.json")]]
    state = client.get(route).json()
    assert state["signature"] and state["name"] == "keyboard_shortcuts.json"


def test_file_description_signs_the_exact_bytes_and_repairs_invalid_json(tmp_path):
    import json
    from hashlib import sha256

    prefs = ShortcutPreferences(tmp_path)
    previous = prefs.update({"terminalPolicy": "terminal-first"})
    original = prefs.file_description()
    formatting_only = json.dumps(previous, separators=(",", ":")).encode() + b"\r\n"
    prefs.path.write_bytes(formatting_only)

    edited = prefs.file_description()
    assert edited["contents"].encode() == formatting_only
    assert edited["signature"] == sha256(formatting_only).hexdigest()
    assert edited["signature"] != original["signature"]
    with pytest.raises(ValueError, match="Reload from Disk"):
        prefs.replace_file(original["signature"], original["contents"])
    assert prefs.path.read_bytes() == formatting_only

    broken = b'{"revision": 1,\r\n'
    prefs.path.write_bytes(broken)
    repair = prefs.file_description()
    assert repair["contents"].encode() == broken
    assert repair["signature"] == sha256(broken).hexdigest()
    assert repair["error"]
    with pytest.raises(ValueError):
        prefs.replace_file(repair["signature"], '{"notACatalogField": true}')
    assert prefs.path.read_bytes() == broken
    repaired = prefs.replace_file(repair["signature"], original["contents"])
    assert repaired["revision"] > previous["revision"]
    assert prefs.read() == repaired


def test_file_editor_refuses_a_link_to_another_file(tmp_path):
    outside = tmp_path / "outside.json"
    outside.write_text("not Fire settings")
    prefs = ShortcutPreferences(tmp_path)
    prefs.path.symlink_to(outside)
    with pytest.raises(ValueError, match="regular file"):
        prefs.file_description()
    assert outside.read_text() == "not Fire settings"


def test_file_actions_open_and_reveal_with_the_platform_layer(monkeypatch, tmp_path):
    """Linux without xdg-open offers neither; with it, reveal goes where the file route's reveal goes (open_command)."""
    import sys

    from fire_engine import desktop_platform, shortcut_preferences

    monkeypatch.setattr(sys, "platform", "linux")
    monkeypatch.setattr(desktop_platform.os, "name", "posix")
    monkeypatch.setattr(shortcut_preferences.shutil, "which", lambda _name: None)
    monkeypatch.setattr(desktop_platform.shutil, "which", lambda _name: None)
    assert shortcut_preferences.file_actions() == {}
    monkeypatch.setattr(desktop_platform.shutil, "which", lambda name: "/usr/bin/xdg-open" if name == "xdg-open" else None)
    assert set(shortcut_preferences.file_actions()) == {"default", "reveal"}
    path = tmp_path / "keyboard_shortcuts.json"
    assert shortcut_preferences.file_launch(path, "default") == ["xdg-open", str(path)]
    assert shortcut_preferences.file_launch(path, "reveal") == ["xdg-open", str(tmp_path)]


def test_goose_and_cursor_shortcuts_are_read_from_their_own_folders(tmp_path, monkeypatch):
    from fire_engine import desktop_platform
    from fire_engine.shortcut_preferences import observe

    for name in ("XDG_CONFIG_HOME", "GOOSE_PATH_ROOT", "CURSOR_CONFIG_DIR", "GROK_HOME", "APPDATA"):
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setattr(desktop_platform, "app_data", lambda name: tmp_path / "apps" / name)
    files = {"apps/Goose/settings.json": '{"keyboardShortcuts": {"newChat": "CommandOrControl+T", "find": null}, "externalGoosed": {"secret": "s"}}',
             "goose/config/config.yaml": "GOOSE_CLI_NEWLINE_KEY: n\nEDIT_MODE: vi\nOPENAI_API_KEY: s\n",
             ".grok/keybindings.toml": '[agent_screen]\nopen_settings = "F6"\nmodel_picker = ["F7", "Alt+K"]\n',
             ".grok/config.toml": '[keys]\nvim = "nav"\n[endpoints]\napi_key = "s"\n',
             "cursor/cli-config.json": '{"editor": {"vimMode": true}, "authInfo": {"email": "s"}}'}
    for name, text in files.items():
        (tmp_path / name).parent.mkdir(parents=True, exist_ok=True)
        (tmp_path / name).write_text(text)
    monkeypatch.setenv("GOOSE_PATH_ROOT", str(tmp_path / "goose"))
    monkeypatch.setenv("CURSOR_CONFIG_DIR", str(tmp_path / "cursor"))
    data = {row["id"]: observe(row, tmp_path) for _, row in rows({"goose", "cursor"}, {"shortcutSource"})}
    assert data == {"desktop-shortcuts": {"bindings": {"default": {"newChat": "CommandOrControl+T", "find": None}}},
                    "input-shortcuts": {"settings": {"GOOSE_CLI_NEWLINE_KEY": "n", "EDIT_MODE": "vi"}},
                    "grok-keybindings": {"bindings": {"agent_screen": {"open_settings": "F6", "model_picker": ["F7", "Alt+K"]}}},
                    "grok-editing-mode": {"settings": {"keys.vim": "nav"}},
                    "editing-mode": {"settings": {"editor.vimMode": True}}}
    # GROK_HOME moves both of the files Grok Build keeps there
    monkeypatch.setenv("GROK_HOME", str(tmp_path / "elsewhere"))
    assert all(observe(row, tmp_path) == {} for _, row in rows({"cursor"}, {"shortcutSource"}) if row["id"].startswith("grok-"))
