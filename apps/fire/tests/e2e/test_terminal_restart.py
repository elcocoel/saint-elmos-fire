"""A terminal tab survives Orca restarting (inventory row 51), on a scratch Orca (terminal_restart_e2e.mjs says what it
checks).

It brings up its own scratch Orca world, runs the page in Chromium inside the world's fence and in WebKit outside it (as
test_terminal_tabs.py does) and, when the page says so, restarts only the world's orcad (tools/scratch-orca.sh
restart-orcad): the terminal daemon keeps running, as it does when Orca itself restarts. Then it takes the world down.

    FIRE_WEB_DIST=<dir>              the built page to run (default apps/fire/dist)
    FIRE_TERMINAL_BROWSERS=<list>    chromium,webkit (default both)
"""
import json
import os
import shutil
import subprocess
import time
from pathlib import Path

import pytest

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[3]
SCRATCH = ROOT / "tools/scratch-orca.sh"


def _run_with_restart(cmd, env, sync: Path, world_env) -> int:
    """Runs one browser's page; restarts orcad when the page writes `restart`."""
    sync.mkdir(parents=True, exist_ok=True)
    for name in ("restart", "restarted"):
        (sync / name).unlink(missing_ok=True)
    process = subprocess.Popen(cmd, env=env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
    deadline = time.monotonic() + 600
    restarted = False
    while process.poll() is None and time.monotonic() < deadline:
        if not restarted and (sync / "restart").exists():
            result = subprocess.run([str(SCRATCH), "restart-orcad"], env=world_env, capture_output=True, text=True, timeout=180)
            print((result.stdout + result.stderr).strip())
            restarted = True
            (sync / "restarted").write_text("1" if result.returncode == 0 else "failed")
        time.sleep(0.5)
    if process.poll() is None:
        process.kill()
    print(process.stdout.read())
    return process.wait()


def test_terminal_restart():
    if not Path("/Applications/Orca.app").exists():
        pytest.skip("needs an Orca to copy for the scratch world (tools/scratch-orca.sh runs only the copy)")
    dist = Path(os.environ.get("FIRE_WEB_DIST") or ROOT / "apps/fire/dist").resolve()
    if not (dist / "index.html").is_file():
        pytest.skip(f"{dist} is not built")
    world = ROOT / ".gate/terminal-restart/world"
    env = {**os.environ, "SCRATCH_ORCA_DIR": str(world), "SCRATCH_ORCA_CODEX": "fixture", "FIRE_WEB_DIST": str(dist)}
    env.pop("SCRATCH_ORCA_CODEX_AUTH", None)
    subprocess.run([str(SCRATCH), "down"], env=env, capture_output=True, timeout=120)
    shutil.rmtree(world, ignore_errors=True)
    browsers = [b for b in (os.environ.get("FIRE_TERMINAL_BROWSERS") or "chromium,webkit").split(",") if b]
    failed = []
    try:
        up = subprocess.run([str(SCRATCH), "up"], env=env, capture_output=True, text=True, timeout=300)
        assert up.returncode == 0, f"the scratch Orca did not come up:\n{(up.stdout + up.stderr)[-2000:]}"
        base = f"http://127.0.0.1:{json.loads((world / 'state.json').read_text())['engine_port']}"
        script = str(HERE / "terminal_restart_e2e.mjs")
        if "chromium" in browsers:
            sync = world / "home/tmp/restart-sync"
            code = _run_with_restart([str(SCRATCH), "run", "node", "--max-old-space-size=1024", script, base, str(sync)],
                                     env, sync, env)
            if code:
                failed.append("chromium")
        if "webkit" in browsers:
            home = world / "browsers"
            (home / "tmp").mkdir(parents=True, exist_ok=True)
            browser_env = {"PATH": os.environ["PATH"], "HOME": str(home), "TMPDIR": str(home / "tmp"), "TERMINAL_BROWSER": "webkit",
                           "PLAYWRIGHT_BROWSERS_PATH": os.environ.get("PLAYWRIGHT_BROWSERS_PATH")
                           or str(Path.home() / "Library/Caches/ms-playwright")}
            code = _run_with_restart(["node", "--max-old-space-size=1024", script, base, str(home / "restart-sync")],
                                     browser_env, home / "restart-sync", env)
            if code:
                failed.append("webkit")
    finally:
        subprocess.run([str(SCRATCH), "down"], env=env, capture_output=True, timeout=120)
        shutil.rmtree(world, ignore_errors=True)
    assert not failed, f"terminal restart checks failed in {', '.join(failed)} (see output above)"
