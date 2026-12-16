"""Terminals as tabs in Fire's panes, on a scratch Orca's real terminals (terminal_tabs_e2e.mjs says what it checks).

It brings up its own new scratch Orca world (tools/scratch-orca.sh, the Codex test double), runs the checks in Chromium
inside the world's fence and in WebKit (Fire's Mac window is a WKWebView) outside it, as test_streams_pool.py does,
with a HOME and temp folder of the browsers' own, then takes the world down and removes it. The screenshots stay in
.gate/terminal-tabs/shots.

    FIRE_WEB_DIST=<dir>              the built page to run (default apps/fire/dist)
    FIRE_TERMINAL_BROWSERS=<list>    chromium,webkit (default both)
"""
import json
import os
import shutil
import subprocess
from pathlib import Path

import pytest

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[3]
SCRATCH = ROOT / "tools/scratch-orca.sh"


def test_terminal_tabs():
    if not Path("/Applications/Orca.app").exists():
        pytest.skip("needs an Orca to copy for the scratch world (tools/scratch-orca.sh runs only the copy)")
    dist = Path(os.environ.get("FIRE_WEB_DIST") or ROOT / "apps/fire/dist").resolve()
    if not (dist / "index.html").is_file():
        pytest.skip(f"{dist} is not built")
    gate = ROOT / ".gate/terminal-tabs"
    world, shots = gate / "world", gate / "shots"
    env = {**os.environ, "SCRATCH_ORCA_DIR": str(world), "SCRATCH_ORCA_CODEX": "fixture", "FIRE_WEB_DIST": str(dist)}
    env.pop("SCRATCH_ORCA_CODEX_AUTH", None)
    subprocess.run([str(SCRATCH), "down"], env=env, capture_output=True, timeout=120)  # one a killed run left
    shutil.rmtree(world, ignore_errors=True)
    shutil.rmtree(shots, ignore_errors=True)
    browsers = [b for b in (os.environ.get("FIRE_TERMINAL_BROWSERS") or "chromium,webkit").split(",") if b]
    failed = []
    try:
        up = subprocess.run([str(SCRATCH), "up"], env=env, capture_output=True, text=True, timeout=300)
        assert up.returncode == 0, f"the scratch Orca did not come up:\n{(up.stdout + up.stderr)[-2000:]}"
        base = f"http://127.0.0.1:{json.loads((world / 'state.json').read_text())['engine_port']}"
        script = str(HERE / "terminal_tabs_e2e.mjs")
        if "chromium" in browsers:
            result = subprocess.run([str(SCRATCH), "run", "node", "--max-old-space-size=1024", script, base, str(shots / "chromium")],
                                    env=env, capture_output=True, text=True, timeout=900)
            print(result.stdout + result.stderr)
            if result.returncode:
                failed.append("chromium")
        if "webkit" in browsers:
            home = world / "browsers"
            (home / "tmp").mkdir(parents=True, exist_ok=True)
            browser_env = {"PATH": os.environ["PATH"], "HOME": str(home), "TMPDIR": str(home / "tmp"), "TERMINAL_BROWSER": "webkit",
                           "PLAYWRIGHT_BROWSERS_PATH": os.environ.get("PLAYWRIGHT_BROWSERS_PATH")
                           or str(Path.home() / "Library/Caches/ms-playwright")}
            result = subprocess.run(["node", "--max-old-space-size=1024", script, base, str(shots / "webkit")],
                                    env=browser_env, capture_output=True, text=True, timeout=900)
            print(result.stdout + result.stderr)
            if result.returncode:
                failed.append("webkit")
    finally:
        subprocess.run([str(SCRATCH), "down"], env=env, capture_output=True, timeout=120)
        shutil.rmtree(world, ignore_errors=True)
    assert not failed, f"terminal tab checks failed in {', '.join(failed)} (see output above)"
