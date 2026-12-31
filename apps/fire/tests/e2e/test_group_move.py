"""A workspace group moved by its name strip, on the real page in a scratch Orca world of its own (group_move_e2e.mjs).

pytest brings a new world up (tools/scratch-orca.sh, under .gate/group-move-e2e/world), adds two workspaces to its
repo with the world's own Orca CLI (voice-lab, docs-refresh, beside main), each of the three with a chat from the world's
Codex double, and a bot (Scout, made through the engine as Orca's New bot makes it, with its Home chat), and drives the world's Fire engine with a
headless Chromium from out here: three groups opened by sidebar presses; the strip at rest, hovered, selected, mid-drag
and after the move; a group stacked below another; the arrangement after a reload; light and dark. Then
sidebar_press_e2e.mjs: a press on a workspace in the sidebar focuses the group showing it or opens it beside, never
replacing one, and every group's workspace is marked in the sidebar, also after a reload. Then split_any_workspace_e2e.mjs:
panes.split with a chat of another workspace opens it in a group beside the asking pane's group, the rest as it was, and
in a narrow window a workspace opened beside never fills it alone. Then group_dividers_e2e.mjs: the divider between a bot's group and another follows the hand while
one of them is at its minimum. Whole-window screenshots go to
GROUP_MOVE_SHOTS (default: the world's shots folder). The world is taken down at the end unless GROUP_MOVE_KEEP is set.
"""
from __future__ import annotations

import json
import os
import shutil
import subprocess
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[3]
SCRATCH = ROOT / "tools/scratch-orca.sh"


def engine_post(port: int, path: str, body: dict) -> dict:
    import urllib.request
    base = f"http://127.0.0.1:{port}"
    request = urllib.request.Request(base + path, data=json.dumps(body).encode(), method="POST",
                                     headers={"content-type": "application/json", "origin": base})
    with urllib.request.urlopen(request, timeout=60) as response:
        answer = json.loads(response.read() or b"null")
    assert answer.get("ok"), f"{path}: {answer}"
    return answer


def test_group_move():
    import pytest
    if not Path("/Applications/Orca.app").exists():  # ui-gate-ok: the copy the scratch world runs
        pytest.skip("needs an Orca to copy for the scratch world (tools/scratch-orca.sh runs only the copy)")
    dist = Path(os.environ.get("FIRE_WEB_DIST") or ROOT / "apps/fire/dist").resolve()
    if not (dist / "index.html").is_file():
        pytest.skip(f"{dist} is not built")
    base = ROOT / ".gate/group-move-e2e"  # git-ignored; the world is new each run
    world = base / "world"
    shots = Path(os.environ.get("GROUP_MOVE_SHOTS") or base / "shots")
    env = {**os.environ, "SCRATCH_ORCA_DIR": str(world), "SCRATCH_ORCA_CODEX": "fixture"}
    env.pop("SCRATCH_ORCA_CODEX_AUTH", None)
    subprocess.run([str(SCRATCH), "down"], env=env, capture_output=True, timeout=120)
    shutil.rmtree(world, ignore_errors=True)
    try:
        up = subprocess.run([str(SCRATCH), "up"], env=env, capture_output=True, text=True, timeout=300)
        assert up.returncode == 0, f"the scratch Orca did not come up:\n{(up.stdout + up.stderr)[-2000:]}"
        cli = world / "app/Orca.app/Contents/Resources/bin/orca"  # the copy's own CLI
        # Each workspace with a chat from the world's Codex double (an empty group closes on load).
        chat = ["--agent", "codex", "--prompt", "Say hi", "--surface", "chat", "--json"]
        steps = [("main", ["agent", "launch", "--worktree", f"path:{world / 'repo'}", *chat])]
        steps += [(name, ["worktree", "create", "--name", name, "--repo", f"path:{world / 'repo'}", "--setup", "skip", *chat])
                  for name in ("voice-lab", "docs-refresh")]
        for name, args in steps:
            made = subprocess.run([str(SCRATCH), "run", str(cli), *args], env=env, capture_output=True, text=True, timeout=180)
            assert made.returncode == 0, f"could not give {name} its chat:\n{(made.stdout + made.stderr)[-2000:]}"
        port = json.loads((world / "state.json").read_text())["engine_port"]
        # A bot beside the workspaces, with its Home chat (sidebar_press_e2e.mjs: no press replaces its group).
        made_bot = engine_post(port, "/api/bots", {"method": "bots.create", "params": {"name": "Scout"}})
        bot_id = made_bot["result"]["bot"]["id"]
        engine_post(port, f"/api/bots/{bot_id}/settings", {"method": "bots.chat.open", "params": {}})
        browsers = os.environ.get("PLAYWRIGHT_BROWSERS_PATH") or str(Path.home() / "Library/Caches/ms-playwright")
        for script in ("group_move_e2e.mjs", "sidebar_press_e2e.mjs", "split_any_workspace_e2e.mjs", "group_dividers_e2e.mjs"):
            run = subprocess.run(["node", "--max-old-space-size=512", str(HERE / script), f"http://127.0.0.1:{port}/", str(shots)],
                                 cwd=ROOT, env={**os.environ, "PLAYWRIGHT_BROWSERS_PATH": browsers},
                                 capture_output=True, text=True, timeout=600)
            print(run.stdout + run.stderr)
            assert run.returncode == 0, f"{script} failed (see output above)"
    finally:
        if not os.environ.get("GROUP_MOVE_KEEP"):
            subprocess.run([str(SCRATCH), "down"], env=env, capture_output=True, timeout=120)
            shutil.rmtree(world, ignore_errors=True)
