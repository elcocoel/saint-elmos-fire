"""Every repeated layout outside the transcript keeps its rhythm (spacing_rhythm_e2e.mjs): it starts its own fixture
engine and first-run engine on ports of its own, from this checkout's .venv (FIRE_PYTHON to change), and stops them."""
import os
import subprocess
import sys
from pathlib import Path


def test_spacing_rhythm():
    env = {**os.environ, "FIRE_PYTHON": os.environ.get("FIRE_PYTHON", sys.executable)}
    subprocess.run(["node", "--max-old-space-size=1024", str(Path(__file__).with_name("spacing_rhythm_e2e.mjs"))],
                   check=True, timeout=1500, env=env)
