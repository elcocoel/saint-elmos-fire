"""Many panes and open files never starve the page's fetches, with Orca's live feed on.

A browser holds at most six HTTP/1.1 connections to one host, and an EventSource holds one while it is open. With the
lease, the page's events, Orca's live feed and a watch for each pane beside the selected one, a window held all six:
its sends and a pane's close (POST .../hide, which the pane waits on) queued forever. The page now opens its streams on
one WebSocket (fire_engine/streams.py, packages/ui/src/event-streams.ts). ``streams_pool_e2e.mjs`` opens a window that
needs more streams than the pool holds, in Chromium and in WebKit (Fire's window is a WKWebView): a typed send, an
ordinary read and a pane's close must all answer, and again at once after a relaunch with the same panes.

Like the walk, it brings up its own new scratch Orca world (tools/scratch-orca.sh, the Codex test double, Fire's live
connection on), where streams_pool_world.py runs the engine and the chats, and takes it down and removes it at the end.
The browsers run outside the world's fence (WebKit can't start inside it): Playwright's bundled ones, headless, with a
HOME and temp folder of their own in the world's folder.

    FIRE_WEB_DIST=<dir>             the built page to run (default apps/fire/dist)
    FIRE_STREAMS_BROWSERS=<list>    chromium,webkit (default both)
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


def test_streams_never_starve_the_page():
    if not Path("/Applications/Orca.app").exists():
        pytest.skip("needs an Orca to copy for the scratch world (tools/scratch-orca.sh runs only the copy)")
    dist = Path(os.environ.get("FIRE_WEB_DIST") or ROOT / "apps/fire/dist").resolve()
    if not (dist / "index.html").is_file():
        pytest.skip(f"{dist} is not built")
    world = ROOT / ".gate/streams-pool/world"  # git-ignored; new each run
    env = {**os.environ, "SCRATCH_ORCA_DIR": str(world), "SCRATCH_ORCA_CODEX": "fixture"}
    env.pop("SCRATCH_ORCA_CODEX_AUTH", None)
    subprocess.run([str(SCRATCH), "down"], env=env, capture_output=True, timeout=120)  # one a killed run left
    shutil.rmtree(world, ignore_errors=True)
    host = None
    try:
        up = subprocess.run([str(SCRATCH), "up"], env=env, capture_output=True, text=True, timeout=300)
        assert up.returncode == 0, f"the scratch Orca did not come up:\n{(up.stdout + up.stderr)[-2000:]}"
        handoff = world / "streams-handoff.json"
        host = subprocess.Popen([str(SCRATCH), "run", "env", f"FIRE_WEB_DIST={dist}", str(ROOT / ".venv/bin/python"),
                                 str(HERE / "streams_pool_world.py"), str(handoff)],
                                env=env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
        deadline = time.monotonic() + 300
        while not handoff.exists():
            assert host.poll() is None and time.monotonic() < deadline, f"the world's engine and chats did not come up:\n{host.stdout.read()[-3000:]}"
            time.sleep(0.5)
        world_run = json.loads(handoff.read_text())
        browsers_home, files = world / "browsers", world / "files"
        (browsers_home / "tmp").mkdir(parents=True)
        files.mkdir()
        browser_env = {"PATH": os.environ["PATH"], "HOME": str(browsers_home), "TMPDIR": str(browsers_home / "tmp"),
                       "FIRE_NO_OPEN": "1", "FIRE_STREAMS_FILES": str(files),
                       "PLAYWRIGHT_BROWSERS_PATH": os.environ.get("PLAYWRIGHT_BROWSERS_PATH")
                       or str(Path.home() / "Library/Caches/ms-playwright")}
        command = ["node", "--max-old-space-size=1024", str(HERE / "streams_pool_e2e.mjs"), world_run["base"],
                   ",".join(world_run["chats"]), os.environ.get("FIRE_STREAMS_BROWSERS") or "chromium,webkit"]
        result = subprocess.run(command, env=browser_env, capture_output=True, text=True, timeout=900)
        print(result.stdout + result.stderr)
        handoff.with_name(handoff.name + ".stop").touch()
        print(host.communicate(timeout=180)[0])
        assert result.returncode == 0, "stream pool checks failed (see output above)"
        assert host.returncode == 0, "the world's engine or chats failed (see output above)"
    finally:
        if host is not None and host.poll() is None:
            host.terminate()
            host.wait(timeout=60)
        subprocess.run([str(SCRATCH), "down"], env=env, capture_output=True, timeout=120)
        shutil.rmtree(world, ignore_errors=True)
