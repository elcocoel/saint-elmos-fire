"""Match Claude Code to the terminal theme: the engine's checks around Orca's file steps (the steps themselves are
compared with Orca's own code in packages/orca-terminal/tests/claude-theme-sync.test.ts). Scratch folders only."""

from pathlib import Path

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
