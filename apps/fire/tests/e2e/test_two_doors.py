"""The two-door e2e: the real engine with Fire's page on two test ports.

* starts ``python -m fire_engine --door fire=<A> --door fire=<B>`` (FIRE_TWO_DOOR_PORTS, default
  8850,8851) with the run's two fresh test chats allowed (e2e_chats.py), a temp FIRE_STATE and Fire's build
  (FIRE_WEB_DIST, absolute);
* waits until both doors answer and the speech models are warm;
* runs two_doors_e2e.mjs: two browsers with a silent fake mic. The mic follows the focused window,
  then the focused pane, and closing a tab releases the lease. Nothing is said into any chat.
"""

from __future__ import annotations

import json
import os
import sys
import signal
import socket
import subprocess
import time
import urllib.request
import wave
from pathlib import Path

import pytest

HERE = Path(__file__).resolve().parent
APP = HERE.parents[1]  # apps/fire
ROOT = APP.parents[1]  # the repo root
sys.path.append(str(ROOT / "tools"))
from engine_env import engine_env  # noqa: E402  (its engine never starts the installed Orca)
PORTS = [int(p) for p in os.environ.get("FIRE_TWO_DOOR_PORTS", "8850,8851").split(",")]
BASES = [f"http://127.0.0.1:{p}" for p in PORTS]
from e2e_chats import NO_TEST_ORCA, ORCA_RUNTIME, allowed_chats, queue_follow_ups  # the run's fresh Codex and Claude chats, or the FIRE_E2E_* overrides


def _port_free(port: int) -> bool:
    with socket.socket() as probe:
        return probe.connect_ex(("127.0.0.1", port)) != 0


def _health(base: str) -> dict:
    with urllib.request.urlopen(f"{base}/api/health", timeout=5) as response:
        return json.loads(response.read())


def _silence(path: Path, seconds: int = 30) -> None:
    with wave.open(str(path), "wb") as out:
        out.setnchannels(1)
        out.setsampwidth(2)
        out.setframerate(16000)
        out.writeframes(b"\x00\x00" * 16000 * seconds)


@pytest.fixture(scope="module")
def engine(tmp_path_factory):
    if not ORCA_RUNTIME.exists():
        pytest.skip(NO_TEST_ORCA)
    web_dist = Path(os.environ.get("FIRE_WEB_DIST") or APP / "dist")
    web_dist = web_dist if web_dist.is_absolute() else ROOT / web_dist
    if not (web_dist / "index.html").is_file():
        pytest.skip(f"{web_dist} is not built")
    for port in PORTS:
        if not _port_free(port):
            pytest.fail(f"port {port} is busy; stop whatever holds it (lsof -nP -iTCP:{port} -sTCP:LISTEN)")
    queue_follow_ups()  # the A11 checks expect a queued card
    root = tmp_path_factory.mktemp("two-doors-e2e")
    state, log, silent = root / "state", root / "engine.log", root / "silence.wav"
    state.mkdir()
    _silence(silent)
    env = {
        **os.environ,
        "HF_HUB_OFFLINE": "1",
        "TRANSFORMERS_OFFLINE": "1",
        "FIRE_STATE": str(state),
        "FIRE_NO_OPEN": "1",
        "FIRE_ALLOWED_CHATS": allowed_chats(second=True),  # launched once, after the skips above
        "FIRE_WEB_DIST": str(web_dist),
    }
    env.pop("FIRE_PORT", None)
    doors = [arg for port in PORTS for arg in ("--door", f"fire={port}")]
    with open(log, "wb") as sink:
        proc = subprocess.Popen([str(ROOT / ".venv/bin/python"), "-m", "fire_engine", *doors], cwd=ROOT / "engine",
                                stdout=sink, stderr=subprocess.STDOUT, env=engine_env(env), start_new_session=True)
    try:
        deadline = time.monotonic() + 120
        while True:
            try:
                healths = [_health(base) for base in BASES]
                if all("kokoro" in h["warm"] for h in healths):
                    break
            except Exception:
                pass
            if proc.poll() is not None or time.monotonic() > deadline:
                raise RuntimeError(f"the engine did not come up; see {log}")
            time.sleep(0.5)
        if not healths[0]["orca"]["reachable"]:
            pytest.skip("Orca is not reachable")
        yield {"proc": proc, "silence": silent, "log": log}
    finally:
        try:
            os.killpg(proc.pid, signal.SIGTERM)
        except ProcessLookupError:
            pass
        try:
            proc.wait(timeout=20)
        except subprocess.TimeoutExpired:
            os.killpg(proc.pid, signal.SIGKILL)
            proc.wait()


def test_the_mic_follows_the_focused_door(engine):
    result = subprocess.run(["node", str(HERE / "two_doors_e2e.mjs"), *BASES, str(engine["silence"])],
                            capture_output=True, text=True, timeout=600)
    print(result.stdout + result.stderr)
    assert result.returncode == 0, "two-door checks failed (see output above)"


def test_the_engine_log_names_both_doors(engine):
    text = engine["log"].read_text(errors="replace")
    assert all(f"Fire listening on http://127.0.0.1:{port}/" in text for port in PORTS)
