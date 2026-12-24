import json
from pathlib import Path

import pytest

from fire_engine.world_routes import load_commands
from test_world_routes import AGENT, served  # noqa: F401


def _saving_commands():
    """Every settings page's own save, from the pages themselves: a page added later is covered too."""
    homes = Path(__file__).resolve().parents[2] / "packages/saint-elmo-contract/world/homes"
    pages = {path: json.loads(path.read_text()) for path in sorted(homes.glob("*/*.json"))}
    return sorted({(path.parent.name, page["commit"]["command"]) for path, page in pages.items() if "commit" in page})


def test_an_agent_can_change_no_app_setting(served):
    client, *_ = served
    saving = _saving_commands()
    assert {home for home, _ in saving} >= {"claude-code", "codex", "copilot", "gemini", "hermes", "opencode", "pi"}
    for home, action in saving:
        command = load_commands()[action]
        answer = client.post("/api/commands", headers=AGENT, json={
            "operation": "invoke", "action": action,
            "target": {"home": home, "kind": command["target"], "id": home + "~user"},
            "arguments": {"revision": "old", "changes": {"quietStartup": True}},
        }).json()
        assert answer.get("code") == "action_unavailable", action
        assert command.get("userOnly") or command.get("agency") is False, action


def test_edit_preserves_other_bytes_and_blocks_stale_or_managed_edits(tmp_path):
    from fire_engine.settings_files import SettingsFiles, SettingsScope
    from saint_elmo_kit.host import RpcError

    user, system = (tmp_path / name for name in ("settings.json", "system.json"))
    original = '{\n  // Keep this comment\n  "ui": {"tips": true, "footer": true},\n  "ignored": "a//b"\n}\n'
    user.write_text(original)
    system.write_text('{"ui":{"footer":false}}')
    fields = [{"id": "ui.tips", "kind": "toggle", "default": False}, {"id": "ui.footer", "kind": "toggle"}]
    form = SettingsFiles("gemini", fields, (
        SettingsScope("user", "User Settings", user),
        SettingsScope("system", "System Settings", system, "managed"),
    ), jsonc=True, overlays={"user": (SettingsScope("system", "System Settings", system, "managed"),)})
    row = form.rows()[0]
    assert row["fields"]["values"]["ui.footer"] == {
        "state": "managed", "value": False, "stored": True, "source": "System Settings",
    }
    target = {"target": row["id"], "operation": "update"}
    form.update({**target, "arguments": {"revision": row["fields"]["revision"], "changes": {"ui.tips": False}}})
    assert user.read_text() == original.replace('"tips": true', '"tips": false')
    with pytest.raises(RpcError, match="changed"):
        form.update({**target, "arguments": {"revision": row["fields"]["revision"], "changes": {"ui.tips": True}}})
    fresh = form.rows()[0]["fields"]["revision"]
    with pytest.raises(RpcError, match="editable"):
        form.update({**target, "arguments": {"revision": fresh, "changes": {"ui.footer": True}}})
    with pytest.raises(RpcError, match="editable"):
        form.update({**target, "arguments": {"revision": fresh, "changes": {"security.auth.apiKey": "secret"}}})
    form.update({**target, "arguments": {"revision": fresh, "changes": {"ui.tips": None}}})
    assert form.rows()[0]["fields"]["values"]["ui.tips"] == {"state": "unset", "value": False}
    assert '"footer": true' in user.read_text()
    assert system.read_text() == '{"ui":{"footer":false}}'


def test_missing_nested_setting_can_be_added_without_rewriting_siblings(tmp_path):
    from fire_engine.settings_files import SettingsFiles, SettingsScope

    path = tmp_path / "settings.json"
    path.write_text('{"untouched" : [1, 2]}')
    form = SettingsFiles("pi", [{"id": "editor.width", "kind": "number", "minimum": 2, "integer": True}],
                         (SettingsScope("user", "User Settings", path),))
    row = form.rows()[0]
    form.update({"operation": "update", "target": row["id"],
                 "arguments": {"revision": row["fields"]["revision"], "changes": {"editor.width": 4}}})
    assert '"untouched" : [1, 2]' in path.read_text()
    assert form.rows()[0]["fields"]["values"]["editor.width"]["value"] == 4

    updated = form.rows()[0]["fields"]["revision"]
    form.update({"operation": "update", "target": row["id"],
                 "arguments": {"revision": updated, "changes": {"editor.width": None}}})
    assert path.read_text() == '{"untouched" : [1, 2], "editor": {}}'


def test_reset_removes_only_the_appended_override(tmp_path):
    from fire_engine.settings_files import SettingsFiles, SettingsScope

    path = tmp_path / "settings.json"
    original = '{"ui": {"tips": true}, "marker": "keep"}'
    path.write_text(original)
    form = SettingsFiles("gemini", [{"id": "ui.retries", "kind": "number"}],
                         (SettingsScope("user", "User Settings", path),), jsonc=True)
    for value in (3, None):
        row = form.rows()[0]
        form.update({"operation": "update", "target": row["id"],
                     "arguments": {"revision": row["fields"]["revision"], "changes": {"ui.retries": value}}})
    assert path.read_text() == original
