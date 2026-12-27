"""A scratch world or a test engine (FIRE_NO_OPEN=1) opens nothing on the machine's screen: no app (Orca, an agent's
desktop app, the Claude app, an Open In app, a restart into an update), no link, file, terminal, installer or folder
picker. Every opening path checks it before starting anything, so a scratch world can never bring the machine's real
apps forward."""
import asyncio
import importlib.util
import sys
from pathlib import Path

import pytest

from fire_engine import (chat_lifecycle, connection_setup, desktop_platform, file_links, open_in_apps, orca_open,
                         projects, update_routes)

CONNECTIONS = Path(__file__).resolve().parents[1] / "connections"


@pytest.fixture
def no_open(monkeypatch):
    monkeypatch.setenv("FIRE_NO_OPEN", "1")
    started: list = []

    async def spawn(*args, **kwargs):
        started.append(args)
        raise AssertionError(f"would start {args}")

    def popen(*args, **kwargs):
        started.append(args)
        raise AssertionError(f"would start {args}")

    monkeypatch.setattr(asyncio, "create_subprocess_exec", spawn)
    monkeypatch.setattr("subprocess.Popen", popen)
    monkeypatch.setattr(desktop_platform, "launch_outside", lambda *a, **k: popen(*a))
    monkeypatch.setattr(connection_setup, "_fetch_orca", lambda: (_ for _ in ()).throw(AssertionError("would download")))
    return started


def test_every_opening_path_refuses(no_open):
    async def run():
        assert await file_links.run_open("-R", "/tmp") != 0
        assert await desktop_platform.open_with_system("-a", "Orca") != 0
        assert await chat_lifecycle._open_orca_app() is None
        launched: list = []
        selected: list = []

        async def launch():
            launched.append(True)

        async def select():
            selected.append(True)

        assert await orca_open.open_orca(launch, select=select) is False
        assert launched == [] and selected == [True], "the spot is picked over RPC; the app is not opened"
        for opening in (connection_setup.open_url("https://example.com"), connection_setup.open_app("claude"),
                        connection_setup.open_vendor_terminal(["/bin/echo"], {}), connection_setup.install_orca(),
                        desktop_platform.folder_dialog(None, "Pick"), desktop_platform.pick_folder(None, "Pick", 1),
                        desktop_platform.open_link("https://example.com"),
                        open_in_apps.launch_command(["/usr/bin/true", "/tmp"])):
            with pytest.raises(OSError, match="does not open"):
                await opening
        with pytest.raises(projects.OrcaCallError):
            await projects.choose_folder(None)
    asyncio.run(run())
    with pytest.raises(OSError, match="does not open"):
        update_routes.relaunch((123456, Path("/nonexistent")))
    assert no_open == []


def test_the_claude_app_is_not_opened(no_open, monkeypatch):
    """The Claude Code bridge's "show in the Claude app" answers that opening is unavailable, and starts nothing."""
    folder = CONNECTIONS / "claude-code"
    monkeypatch.syspath_prepend(str(folder))
    spec = importlib.util.spec_from_file_location("claude_code_bridge_no_open", folder / "bridge.py")
    bridge = importlib.util.module_from_spec(spec)
    monkeypatch.setitem(sys.modules, spec.name, bridge)
    spec.loader.exec_module(bridge)
    home = object.__new__(bridge.ClaudeCodeHome)
    with pytest.raises(Exception, match="unavailable in this Fire session"):
        asyncio.run(home.x_reveal(None, {"action": "show"}))
    assert no_open == []


def test_opening_is_allowed_otherwise(monkeypatch):
    monkeypatch.delenv("FIRE_NO_OPEN", raising=False)
    assert desktop_platform.opening_allowed()
    desktop_platform.refuse_opening("an app")  # no raise
