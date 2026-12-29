"""Opening the Claude app from Fire: the shared link opener on every desktop."""
import asyncio
import importlib.util
from pathlib import Path
import sys

import pytest

BRIDGE = Path(__file__).resolve().parents[1] / "connections/claude-code/bridge.py"


@pytest.fixture(scope="module")
def bridge():
    sys.path.insert(0, str(BRIDGE.parent))  # as the recipe starts it: the bridge's own folder first
    try:
        spec = importlib.util.spec_from_file_location("claude_code_bridge_under_test", BRIDGE)
        module = importlib.util.module_from_spec(spec)
        sys.modules[spec.name] = module  # its dataclasses look themselves up there
        spec.loader.exec_module(module)
        yield module
    finally:
        sys.modules.pop("claude_code_bridge_under_test", None)
        sys.path.remove(str(BRIDGE.parent))


class Child:
    def __init__(self, code):
        self.code = code

    async def wait(self):
        return self.code


@pytest.mark.parametrize(("system", "argv", "detached"), [
    ("darwin", ("/usr/bin/open", "-b", "com.anthropic.claudefordesktop"), False),
    ("win32", ("claude://",), False),
    ("linux", ("xdg-open", "claude://"), True),
])
def test_the_app_opens_the_systems_way(bridge, monkeypatch, system, argv, detached):
    spawned = []

    async def spawn(*args, **kwargs):
        spawned.append((args, kwargs))
        return Child(0)

    monkeypatch.setattr(sys, "platform", system)
    monkeypatch.setattr(asyncio, "create_subprocess_exec", spawn)
    monkeypatch.setattr(bridge.desktop_platform, "launch_outside", lambda url: spawned.append(((url,), {})))
    answer = asyncio.run(bridge.ClaudeCodeHome.x_reveal(object(), None, {}))
    assert answer == {"ok": True, "action": "show", "selected": None, "hint": "Claude is open"}
    (args, kwargs), = spawned
    assert args == argv
    assert kwargs.get("start_new_session", False) is detached  # Linux: its own session, so Fire's quit spares it


def test_a_refused_open_says_so(bridge, monkeypatch):
    async def spawn(*args, **kwargs):
        return Child(1)

    monkeypatch.setattr(sys, "platform", "darwin")
    monkeypatch.setattr(asyncio, "create_subprocess_exec", spawn)
    with pytest.raises(Exception, match="The Claude app didn’t open"):
        asyncio.run(bridge.ClaudeCodeHome.x_reveal(object(), None, {}))


@pytest.mark.parametrize(("system", "folder"), [
    ("darwin", "/Library/Application Support/ClaudeCode"),  # as before
    ("linux", "/etc/claude-code"),                          # as before
    ("win32", "C:/Program Files/ClaudeCode"),               # was /etc/claude-code in Orca's MCP reader
])
def test_claudes_managed_policy_folder_is_one_answer(bridge, monkeypatch, system, folder):
    from fire_engine.mcp_inventory import claude_managed_folder
    monkeypatch.setattr(sys, "platform", system)
    assert claude_managed_folder() == Path(folder)


def test_the_bridge_and_orcas_mcp_reader_read_the_same_folder(bridge):
    from fire_engine.mcp_inventory import claude_managed_folder
    assert bridge.MANAGED_SETTINGS == claude_managed_folder() / "managed-settings.json"
    reader = (BRIDGE.parents[1] / "orca/mcp.py").read_text()
    assert "managed = claude_managed_folder()" in reader
