"""No text of Fire is squeezed into a place too small for it, today or with the longest text it may carry
(tools/check-squeeze.mjs, which says what it opens and what counts): it starts its own scratch engines on free ports, from
this checkout's .venv, and stops them. FIRE_WEB_DIST is a built page to use; without it the check builds one."""
import os
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[4]


def test_no_text_is_squeezed():
    env = {**os.environ, "CHECK_PYTHON": os.environ.get("CHECK_PYTHON", sys.executable)}
    done = subprocess.run(["node", "--max-old-space-size=1024", "tools/check-squeeze.mjs"], cwd=ROOT, env=env, timeout=1800,
                          capture_output=True, text=True)
    print(done.stdout)
    assert done.returncode == 0, done.stdout[-6000:] + done.stderr[-3000:]
