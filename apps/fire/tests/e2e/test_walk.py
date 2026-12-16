"""The walk (tools/ui-gate/walk.mjs): the user's real use of Fire on a live Orca, a whole-window screenshot per step
compared pixel for pixel with its approved baseline, and one composer with its rung, voice chip and + at every step.

Each run is reproducible by construction: the page is built fresh from this checkout, and the walk brings up its own
new scratch Orca world (tools/scratch-orca.sh, the Codex test double, Fire's live connection on) and takes it down and
removes it at the end, so no earlier chat, closed chat or provider state reaches the window. walk_world.py runs inside it.

    FIRE_WALK_OUT=<dir>      where the report goes (default .gate/walk/run)
    FIRE_WALK_APPROVE=1      rewrite the baselines from this run (a deliberate change; tools/ui-gate/README.md)
    FIRE_WALK_ORGANIZER=orca walk with Settings › Sidebar on Orca's organization (default: Fire's earlier one, the
                             panel the baselines show)
    FIRE_WEB_DIST=<dir>      walk this built page instead of building one (e.g. an older commit's)
"""
import os
import shutil
import subprocess
import tempfile
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[4]
SCRATCH = ROOT / "tools/scratch-orca.sh"


def _build_page() -> Path:
    dist = Path(tempfile.mkdtemp(prefix="walk-dist-"))
    done = subprocess.run(["node", str(ROOT / "node_modules/vite/bin/vite.js"), "build", "--outDir", str(dist), "--emptyOutDir"],
                          cwd=ROOT / "apps/fire", capture_output=True, text=True, timeout=600,
                          env={**os.environ, "NODE_OPTIONS": "--max-old-space-size=2048"})
    assert done.returncode == 0, f"the page did not build:\n{(done.stderr or done.stdout)[-2000:]}"
    return dist


def test_walk():
    """Every step of the walk identical to its baseline, one composer with its rung, voice chip and + throughout."""
    if not Path("/Applications/Orca.app").exists():
        pytest.skip("needs an Orca to copy for the scratch world (tools/scratch-orca.sh runs only the copy)")
    out = Path(os.environ.get("FIRE_WALK_OUT") or ROOT / ".gate/walk/run")
    given = os.environ.get("FIRE_WEB_DIST")
    dist = Path(given).resolve() if given else _build_page()
    world = ROOT / ".gate/walk/world"  # git-ignored; new each run
    env = {**os.environ, "SCRATCH_ORCA_DIR": str(world), "SCRATCH_ORCA_CODEX": "fixture"}
    env.pop("SCRATCH_ORCA_CODEX_AUTH", None)
    subprocess.run([str(SCRATCH), "down"], env=env, capture_output=True, timeout=120)  # one a killed run left
    shutil.rmtree(world, ignore_errors=True)
    try:
        up = subprocess.run([str(SCRATCH), "up"], env=env, capture_output=True, text=True, timeout=300)
        assert up.returncode == 0, f"the walk's scratch Orca did not come up:\n{(up.stdout + up.stderr)[-2000:]}"
        organizer = os.environ.get("FIRE_WALK_ORGANIZER") or "fire"
        command = [str(SCRATCH), "run", "env", f"FIRE_WEB_DIST={dist}", f"FIRE_WALK_ORGANIZER={organizer}",
                   str(ROOT / ".venv/bin/python"),
                   str(Path(__file__).with_name("walk_world.py")), str(out.resolve())]
        if os.environ.get("FIRE_WALK_APPROVE") == "1":
            command.append("--approve")
        result = subprocess.run(command, env=env, capture_output=True, text=True, timeout=900)
        print(result.stdout + result.stderr)
        assert result.returncode == 0, f"the walk failed; see {out / 'index.html'}"
    finally:
        subprocess.run([str(SCRATCH), "down"], env=env, capture_output=True, timeout=120)
        shutil.rmtree(world, ignore_errors=True)
        if not given:
            shutil.rmtree(dist, ignore_errors=True)
