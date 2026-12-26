"""The voice's download in the downloads pill, on the real window and the engine's real queue (voice_download_replay.py): what the
pill says at each step, its list, "Voice ready" only once the picked voice's check has passed, seen once, and Retry. No model, no
download and no sound. VOICE_DOWNLOAD_PORT (default 8963)."""

from __future__ import annotations

import os
import subprocess
from pathlib import Path

import pytest

from voice_download_replay import World

HERE = Path(__file__).resolve().parent
PORT = int(os.environ.get("VOICE_DOWNLOAD_PORT", "8963"))


@pytest.fixture
def world():
    world = World(PORT)
    try:
        yield world.up()
    finally:
        world.close()


def test_the_pill_says_ready_only_when_it_is(world):
    run = subprocess.run(["node", str(HERE / "voice_download_e2e.mjs"), str(PORT)], capture_output=True, text=True, timeout=240)
    print(run.stdout, run.stderr)
    assert run.returncode == 0, run.stdout + run.stderr
