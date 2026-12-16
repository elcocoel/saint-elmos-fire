"""The perf check (tools/ui-gate/perf.mjs): how fast Fire answers the everyday moves (chat switch, panel, rail sections,
the Agents list, typing, split, new chat, a chat with a long transcript, dragging the side panel's and the right panel's
edges, Settings), what runs at idle, and the window while six chats stream long replies (typing, the panel, dragging its
edge, opening a workspace, every workspace open), each against a
budget, on a scratch Orca world shaped like a heavy user's: 2000 sessions of history (tools/ui-gate/perf_seed.py), 30
Orca worktrees with 2 chats each, 12 open chats and one with a long transcript, at 1728x1117. Four passes: Chromium
with the CPU slowed 4x so a regression shows before it is felt, Chromium counting the components drawn, WebKit (the
Mac app's engine), and every gesture in WebKit with its frame budget and what it should not do (observers, storage,
requests). In suites_for when the window's code or styles change.

    .venv/bin/python -m pytest apps/fire/tests/e2e/test_perf.py -q -s -p no:cacheprovider

    FIRE_PERF_OUT=<dir>     where perf.json goes (default .gate/perf/run)
    FIRE_PERF_CPU=<n>       CPU slowdown (default 4; 1 = this machine's speed)
    FIRE_PERF_RENDERS=1     also count the React components each move renders (timings then not judged)
    FIRE_WEB_DIST=<dir>     measure this built page instead of building one
"""
import json
import os
import shutil
import signal
import subprocess
import time
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[4]
SCRATCH = ROOT / "tools/scratch-orca.sh"
PERF_WORLD = Path(__file__).with_name("perf_world.py")


def test_perf():
    if not Path("/Applications/Orca.app").exists():
        pytest.skip("needs an Orca to copy for the scratch world (tools/scratch-orca.sh runs only the copy)")
    from test_walk import _build_page
    out = Path(os.environ.get("FIRE_PERF_OUT") or ROOT / ".gate/perf/run").resolve()
    given = os.environ.get("FIRE_WEB_DIST")
    dist = Path(given).resolve() if given else _build_page()
    world = ROOT / ".gate/perf/world"
    env = {**os.environ, "SCRATCH_ORCA_DIR": str(world), "SCRATCH_ORCA_CODEX": "fixture"}
    env.pop("SCRATCH_ORCA_CODEX_AUTH", None)
    subprocess.run([str(SCRATCH), "down"], env=env, capture_output=True, timeout=120)
    shutil.rmtree(world, ignore_errors=True)
    try:
        up = subprocess.run([str(SCRATCH), "up"], env=env, capture_output=True, text=True, timeout=300)
        assert up.returncode == 0, f"the perf world did not come up:\n{(up.stdout + up.stderr)[-2000:]}"
        seed = subprocess.run(["python3", "-I", str(ROOT / "tools/ui-gate/perf_seed.py"), "--count", "2000",
                               "--home", str(world / "home")], capture_output=True, text=True, timeout=120)
        assert seed.returncode == 0, seed.stderr
        # The world (its engine, chats and streams) runs inside the scratch fence; the browsers run outside it, as every
        # headless test does (WebKit can't start inside the fence). The world says where it is in world.json.
        ready = out / "world.json"
        ready.unlink(missing_ok=True)
        out.mkdir(parents=True, exist_ok=True)
        world_cmd = [str(SCRATCH), "run", "env", f"FIRE_WEB_DIST={dist}", str(ROOT / ".venv/bin/python"), str(PERF_WORLD),
                     "--chats", "12", "--history", "1000", "--worktrees", "30", "--per", "2", "--long", "1",
                     "--serve", "--ready", str(ready)]
        world_log = open(out / "world.log", "w")
        served = subprocess.Popen(world_cmd, env=env, stdout=world_log, stderr=subprocess.STDOUT)
        deadline = time.monotonic() + 1200
        while not ready.exists():
            assert served.poll() is None and time.monotonic() < deadline, f"the perf world did not come up; see {out / 'world.log'}"
            time.sleep(2)
        w = json.loads(ready.read_text())
        perf = ["node", "--max-old-space-size=1024", str(ROOT / "tools/ui-gate/perf.mjs"), "--out", str(out),
                "--cpu", os.environ.get("FIRE_PERF_CPU", "4"), "--idle", "30"]
        if os.environ.get("FIRE_PERF_RENDERS") == "1":
            perf.append("--renders")
        perf_env = {**env, "PERF_BASE": w["base"], "PERF_CHATS": ",".join(w["chats"]), "PERF_LONG": ",".join(w["long"]),
                    "PERF_STREAM": json.dumps([str(SCRATCH), "run", str(ROOT / ".venv/bin/python"), str(PERF_WORLD),
                                               "--words", "2400", "--stream-to"])}
        try:
            result = subprocess.run(perf, env=perf_env, capture_output=True, text=True, timeout=3300)
        finally:
            served.send_signal(signal.SIGTERM)
            try:
                served.wait(timeout=120)
            except subprocess.TimeoutExpired:
                served.kill()
            world_log.close()
        print(result.stdout + result.stderr)
        assert result.returncode == 0, f"over budget; see {out / 'perf.json'}"
    finally:
        subprocess.run([str(SCRATCH), "down"], env=env, capture_output=True, timeout=120)
        shutil.rmtree(world, ignore_errors=True)
        if not given:
            shutil.rmtree(dist, ignore_errors=True)
