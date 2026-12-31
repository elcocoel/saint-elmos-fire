"""Match Claude Code to the terminal theme: the engine's checks around Orca's file steps (the steps themselves are
compared with Orca's own code in packages/orca-terminal/tests/claude-theme-sync.test.ts). Scratch folders only."""

import json
from pathlib import Path

import pytest

from fire_engine.claude_theme_sync import (
    ClaudeThemeSync, loads_custom_themes, parse_claude_version, released_theme, valid_target,
)

THEME = {"name": "Orca", "base": "dark", "overrides": {"text": "#d4d4d4", "claude": "#d97757"}}


def keeper(tmp_path: Path, version: str | None = "2.1.200") -> ClaudeThemeSync:
    (tmp_path / "home" / ".claude").mkdir(parents=True)
    return ClaudeThemeSync(tmp_path / "state", env={"HOME": str(tmp_path / "home"), "PATH": ""},
                           probe=lambda: version, timers=False)


def test_a_target_is_a_base_and_hex_colours_under_claude_codes_names():
    assert valid_target({"enabled": True, "theme": THEME})["theme"]["name"] == "Fire"
    assert valid_target({"enabled": False, "terminalBase": "light"}) == {"enabled": False, "terminalBase": "light"}
    assert valid_target({"enabled": False, "terminalBase": "../x"}) == {"enabled": False, "terminalBase": "dark"}
    for bad in (None, [], {"enabled": True}, {"enabled": True, "theme": {**THEME, "base": "../../etc"}},
                {"enabled": True, "theme": {**THEME, "overrides": {"text": "red"}}},
                {"enabled": True, "theme": {**THEME, "overrides": {"../x": "#ffffff"}}}):
        assert valid_target(bad) is None, bad


def test_only_claude_codes_own_version_line_counts():
    assert parse_claude_version("2.1.200 (Claude Code)") == "2.1.200"
    assert parse_claude_version("10.2.0") is None
    assert loads_custom_themes("2.1.119") and not loads_custom_themes("2.1.118") and not loads_custom_themes(None)


def test_a_pass_runs_once_per_target_unless_forced(tmp_path):
    sync = keeper(tmp_path)
    target = valid_target({"enabled": True, "theme": THEME})
    assert sync.sync(target) is not None
    assert sync.sync(target) is None
    assert sync.sync(target, force=True) is not None
    assert (tmp_path / "home/.claude/themes/fire.json").exists()
    assert not (tmp_path / "home/.orca").exists()


def test_the_reload_retry_changes_the_files_size_and_keeps_its_theme(tmp_path):
    sync = keeper(tmp_path)
    sync.sync(valid_target({"enabled": True, "theme": THEME}))
    path = tmp_path / "home/.claude/themes/fire.json"
    first = path.read_text()
    sync.republish(str(path), 0)
    assert path.read_text() == first.rstrip() + "\n\n"
    sync.republish(str(path), 1)
    assert path.read_text() == first


def test_a_linked_file_stays_a_link_and_the_file_it_leads_to_is_written(tmp_path):
    sync = keeper(tmp_path)
    claude, dotfiles = tmp_path / "home/.claude", tmp_path / "dotfiles"
    (claude / "themes").mkdir()
    dotfiles.mkdir()
    links = {claude / "settings.json": dotfiles / "claude settings.json", claude / "themes/fire.json": dotfiles / "fire.json"}
    for link, real in links.items():
        real.write_text('{\n  "model": "opus"\n}\n')
        real.chmod(0o600)
        link.symlink_to(real)
    before = (dotfiles / "claude settings.json").read_text()

    def linked():
        return [link.is_symlink() and link.resolve() == real.resolve() for link, real in links.items()] == [True, True]

    sync.sync(valid_target({"enabled": True, "theme": THEME}))
    assert linked()
    assert json.loads((dotfiles / "claude settings.json").read_text()) == {"model": "opus", "theme": "custom:fire"}
    assert json.loads((dotfiles / "fire.json").read_text())["overrides"] == THEME["overrides"]
    assert (dotfiles / "claude settings.json").stat().st_mode & 0o777 == 0o600
    assert (dotfiles / "claude settings.json.bak").read_text() == before
    sync.republish(str(claude / "themes/fire.json"), 0)
    assert linked() and (dotfiles / "fire.json").read_text().endswith("\n\n")
    sync.sync(valid_target({"enabled": False, "terminalBase": "dark"}))
    assert linked() and (dotfiles / "claude settings.json").read_text() == before
    assert sorted(p.name for p in claude.rglob("*")) == ["fire.json", "settings.json", "themes"]  # no .bak or temp by the link


@pytest.mark.parametrize("broken", ["settings.json", "themes/fire.json"])
def test_a_link_that_leads_nowhere_changes_nothing_and_is_logged(tmp_path, caplog, broken):
    sync = keeper(tmp_path)
    claude = tmp_path / "home/.claude"
    (claude / "themes").mkdir()
    (claude / broken).symlink_to(tmp_path / "gone.json")
    sync.sync(valid_target({"enabled": True, "theme": THEME}))
    assert (claude / broken).is_symlink() and not (tmp_path / "gone.json").exists()
    assert [p for p in claude.rglob("*") if not p.is_dir()] == [claude / broken]
    assert not sync.read_record()
    assert "claude theme: could not sync" in caplog.text


def test_a_link_broken_later_is_not_restored_until_it_leads_somewhere(tmp_path, caplog):
    sync = keeper(tmp_path)
    settings, real = tmp_path / "home/.claude/settings.json", tmp_path / "real.json"
    real.write_text("{}\n")
    settings.symlink_to(real)
    sync.sync(valid_target({"enabled": True, "theme": THEME}))
    held = real.read_text()
    real.unlink()
    off = valid_target({"enabled": False, "terminalBase": "dark"})
    sync.sync(off)
    assert sync.restore_pending and settings.is_symlink() and not real.exists()
    assert "could not restore" in caplog.text
    real.write_text(held)
    sync.sync(off, force=True)
    assert not sync.restore_pending and settings.is_symlink() and json.loads(real.read_text()) == {}


def test_a_released_theme_shows_the_restored_look():
    assert released_theme(None, "light")["base"] == "dark"
    assert released_theme("auto", "light")["base"] == "light"
    assert released_theme("dark-daltonized", "light") == {"name": "Fire", "base": "dark-daltonized", "overrides": {}}


def test_the_route_takes_a_target_and_refuses_anything_else(tmp_path):
    from fastapi import FastAPI
    from fastapi.testclient import TestClient

    from fire_engine import claude_theme_sync

    app = FastAPI()
    keeper = claude_theme_sync.mount(app, tmp_path / "state")
    (tmp_path / "home/.claude").mkdir(parents=True)
    keeper.env = {"HOME": str(tmp_path / "home"), "PATH": ""}
    keeper._probe = lambda: "2.1.200"
    keeper._timers_on = False
    client = TestClient(app)
    assert client.post("/api/claude-theme", json={"target": {"enabled": True}}).status_code == 400
    answer = client.post("/api/claude-theme", json={"target": {"enabled": True, "theme": THEME}})
    assert answer.status_code == 200 and answer.json()["synced"] is True
    assert (tmp_path / "home/.claude/themes/fire.json").exists()
