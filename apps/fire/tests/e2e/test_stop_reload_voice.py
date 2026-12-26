"""The voice after a Stop and a reload.

the user stopped the voice mid-answer and reloaded; from then on no reply was heard and the speaker (mute) button stopped
turning red, while the engine rendered and sent every reply. This runs that sequence on the real engine and page:

* starts ``python -m fire_engine --door fire=<port>`` (FIRE_STOP_RELOAD_PORT, default 8871) with the run's fresh
  Codex chat allowed (e2e_chats.py), a temp FIRE_STATE and Fire's build (FIRE_WEB_DIST, absolute);
* runs stop_reload_voice_e2e.mjs: voice on, a long reply, Stop audio mid-answer, a reload, Play on the stopped reply,
  voice on again, Stop audio, then a new turn whose reply must play, at full output, and the mute button must react;
* checks the engine log: the new reply was rendered and sent, and the reload fetched no phrase nobody asked for.

Headless bundled Chromium with a silent fake mic and --disable-audio-output: nothing is spoken into the chat, nothing reaches the speakers.
Two typed turns go into the run's own throwaway chat.

    FIRE_WEB_DIST=<abs build> perl -e 'alarm shift; exec @ARGV' 600 \\
        .venv/bin/python -m pytest apps/fire/tests/e2e/test_stop_reload_voice.py -q -s -p no:cacheprovider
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
PORT = int(os.environ.get("FIRE_STOP_RELOAD_PORT", "8871"))
BASE = f"http://127.0.0.1:{PORT}"
from e2e_chats import NO_TEST_ORCA, ORCA_RUNTIME, allowed_chats  # the run's fresh Codex chat, or FIRE_E2E_CHAT


def _port_free(port: int) -> bool:
    with socket.socket() as probe:
        return probe.connect_ex(("127.0.0.1", port)) != 0


def _health() -> dict:
    with urllib.request.urlopen(f"{BASE}/api/health", timeout=5) as response:
        return json.loads(response.read())


def _silence(path: Path, seconds: int = 300) -> None:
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
    if not _port_free(PORT):
        pytest.skip(f"port {PORT} is busy; pick a free one with FIRE_STOP_RELOAD_PORT=<port>")
    root = tmp_path_factory.mktemp("stop-reload-voice-e2e")
    state, log, silent = root / "state", root / "engine.log", root / "silence.wav"
    state.mkdir()
    _silence(silent)
    env = {
        **os.environ,
        "HF_HUB_OFFLINE": "1",
        "TRANSFORMERS_OFFLINE": "1",
        "FIRE_STATE": str(state),
        "FIRE_NO_OPEN": "1",
        "FIRE_ALLOWED_CHATS": allowed_chats(),  # launched once, after the skips above
        "FIRE_WEB_DIST": str(web_dist),
    }
    env.pop("FIRE_PORT", None)
    env.pop("FIRE_SESSION_SECRET", None)  # a plain local engine: the page and the checks reach it without the cookie
    with open(log, "wb") as sink:
        proc = subprocess.Popen([str(ROOT / ".venv/bin/python"), "-m", "fire_engine", "--door", f"fire={PORT}"],
                                cwd=ROOT / "engine", stdout=sink, stderr=subprocess.STDOUT, env=engine_env(env),
                                start_new_session=True)
    try:
        deadline = time.monotonic() + 120
        while True:
            try:
                health = _health()
                if "kokoro" in health["warm"]:
                    break
            except Exception:
                pass
            if proc.poll() is not None or time.monotonic() > deadline:
                raise RuntimeError(f"the engine did not come up; see {log}")
            time.sleep(0.5)
        if not health["orca"]["reachable"]:
            pytest.skip("Orca is not reachable")
        yield {"silence": silent, "log": log}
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


def test_after_a_stop_and_a_reload_the_next_reply_plays_and_mute_reacts(engine):
    lines_before = len(engine["log"].read_text(errors="replace").splitlines())
    result = subprocess.run(["node", str(HERE / "stop_reload_voice_e2e.mjs"), BASE, str(engine["silence"])],
                            capture_output=True, text=True, timeout=540, env=os.environ)
    print(result.stdout + result.stderr)
    log = engine["log"].read_text(errors="replace").splitlines()[lines_before:]
    sent = [line for line in log if "TTS sent" in line]
    print(f"engine: {len(sent)} phrase(s) rendered and sent over the run")
    assert result.returncode == 0, "the stop-reload page checks failed (see output above)"
