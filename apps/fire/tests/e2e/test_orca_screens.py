"""Orca's five screens in Fire on the real page: Tasks, Artifacts, Skills, Automations and the Agent dashboard.

The engine runs on made-up Orca data that keeps what is written to it (orca_screens_engine.py, over one of the parity
worlds of tools/orca-parity), so no Orca is started or asked. ``orca_screens_e2e.mjs`` opens every screen from Orca's place,
does each thing it offers, checks what reached the made-up Orca, leaves it each way (Escape, its button, its ×, a chat),
reloads, and does it again in a narrow window and as a phone. ``ORCA_SCREENS_SHOTS=<folder>`` keeps pictures.
"""

from __future__ import annotations

import os
import socket
import subprocess
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

import pytest

HERE = Path(__file__).resolve().parent
APP = HERE.parents[1]
ROOT = APP.parents[1]
sys.path.append(str(ROOT / "tools"))
from engine_env import engine_env  # noqa: E402

PARITY = ROOT / "tools/orca-parity"


def _free_port() -> int:
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        return probe.getsockname()[1]


PORT = int(os.environ.get("FIRE_ORCA_SCREENS_PORT") or _free_port())
BASE = f"http://localhost:{PORT}"


def _up() -> bool:
    try:
        with urllib.request.urlopen(f"{BASE}/api/homes", timeout=2) as response:
            return response.status == 200
    except OSError:
        return False


def test_the_five_screens(tmp_path):
    dist = Path(os.environ.get("FIRE_WEB_DIST") or APP / "dist")
    if not PARITY.is_dir():
        pytest.skip("tools/orca-parity is not in this checkout")
    if not (dist / "index.html").is_file():
        pytest.skip(f"{dist} is not built")
    subprocess.run(["npx", "tsx", "--tsconfig", str(ROOT / "packages/orca-sidebar/tsconfig.json"), str(PARITY / "make_worlds.ts"),
                    str(tmp_path / "worlds")], cwd=ROOT, check=True, capture_output=True, timeout=120)
    (tmp_path / "home").mkdir()
    env = engine_env({**os.environ, "HOME": str(tmp_path / "home")})
    with open(tmp_path / "engine.log", "w") as log:
        engine = subprocess.Popen([sys.executable, str(HERE / "orca_screens_engine.py"), str(tmp_path / "worlds/default.json"),
                                   str(dist), str(PORT)], cwd=ROOT, stdout=log, stderr=subprocess.STDOUT, env=env)
        try:
            end = time.monotonic() + 60
            while not _up():
                assert engine.poll() is None and time.monotonic() < end, (tmp_path / "engine.log").read_text()[-3000:]
                time.sleep(.3)
            shots = os.environ.get("ORCA_SCREENS_SHOTS")
            run = subprocess.run(["node", str(HERE / "orca_screens_e2e.mjs"), BASE, *([shots] if shots else [])], cwd=ROOT,
                                 capture_output=True, text=True, timeout=600)
            print(run.stdout)
            assert run.returncode == 0, run.stdout[-6000:] + run.stderr[-3000:]
        finally:
            engine.terminate()
            engine.wait(timeout=15)
