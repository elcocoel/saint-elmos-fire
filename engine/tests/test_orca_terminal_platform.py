"""Orca's resume planner gets this system's name from the engine (desktop_platform.node_platform), not from Node."""
import json
from pathlib import Path
import shutil
import subprocess
import sys

import pytest

from fire_engine import desktop_platform

PLANNER = Path(__file__).resolve().parents[1] / "fire_engine/orca_terminal_startup.cjs"
FAKES = {
    "agent-launch/catalog/tui-agent-config.js":
        "exports.TUI_AGENT_CONFIG = {codex: {}}; exports.getTuiAgentLaunchCommand = (c, p) => 'codex-for-' + p;",
    "ai-vault/resume/ai-vault-resume-command.js": "exports.shellQuoteForPlatform = (s) => s;",
    "ai-vault/resume/ai-vault-resume-startup.js":
        "exports.buildAiVaultLocalResumeStartup = (a) => ({command: 'resume', host: a.host, override: a.commandOverride});",
    "agent-launch/startup/tui-agent-startup-shell.js":
        "exports.quoteStartupArg = (a, shell) => shell + ':' + a; exports.resolveStartupShell = (p) => 'sh-' + p;",
}


@pytest.mark.skipif(shutil.which("node") is None, reason="needs Node")
@pytest.mark.parametrize("platform", ["darwin", "win32", "linux"])
def test_the_planner_plans_for_the_platform_the_engine_names(tmp_path, platform):
    for name, text in FAKES.items():
        (tmp_path / name).parent.mkdir(parents=True, exist_ok=True)
        (tmp_path / name).write_text(text)
    request = {"session": {"agent": "codex"}, "settings": {}, "platform": platform}
    run = subprocess.run(["node", str(PLANNER), str(tmp_path)], input=json.dumps(request), capture_output=True,
                         text=True, timeout=20, check=True)
    plan = json.loads(run.stdout)
    assert plan["host"] == {"platform": platform, "codexHome": None}
    assert plan["override"] == (f"codex-for-{platform} sh-{platform}:-c sh-{platform}:check_for_update_on_startup=false")


def test_node_platform_is_nodes_name_for_this_system(monkeypatch):
    assert desktop_platform.node_platform() == sys.platform
    monkeypatch.setattr(sys, "platform", "win32")
    assert desktop_platform.node_platform() == "win32"
