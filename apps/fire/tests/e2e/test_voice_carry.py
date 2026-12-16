"""The voice-carry e2e: a chat change keeps the voice state the person is in.

* starts ``python -m fire_engine --door fire=<port>`` (FIRE_VOICE_CARRY_PORT, default 8853) with the two test
  chats allowed, a temp FIRE_STATE and Fire's build (FIRE_WEB_DIST, absolute);
* waits until the door answers and the speech models are warm;
* runs voice_carry_e2e.mjs: one browser with a silent fake mic. A muted mic stays muted across a click on another
  chat (no frame reaches the new chat's socket), the model's voice stays muted, an open mic stays open;
* runs noise_row_e2e.mjs: the fake mic says one word ("Yeah.", Kokoro via make_clips.py). The engine holds it back (one
  word): its row waits, Not sent, at the live edge with two round icon buttons, Send and Discard; a refused Send keeps
  them, and Discard takes the row away.
Nothing is sent into any chat: the last test checks the engine log.

    FIRE_WEB_DIST=<abs build> perl -e 'alarm shift; exec @ARGV' 600 \\
        .venv/bin/python -m pytest apps/fire/tests/e2e/test_voice_carry.py -q -s -p no:cacheprovider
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
PORT = int(os.environ.get("FIRE_VOICE_CARRY_PORT", "8853"))
BASE = f"http://127.0.0.1:{PORT}"
from e2e_chats import NO_TEST_ORCA, ORCA_RUNTIME, allowed_chats  # the run's fresh Codex and Claude chats, or the FIRE_E2E_* overrides


def _port_free(port: int) -> bool:
    with socket.socket() as probe:
        return probe.connect_ex(("127.0.0.1", port)) != 0


def _health() -> dict:
    with urllib.request.urlopen(f"{BASE}/api/health", timeout=5) as response:
        return json.loads(response.read())


def _silence(path: Path, seconds: int = 60) -> None:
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
        pytest.skip(f"port {PORT} is busy; pick a free one with FIRE_VOICE_CARRY_PORT=<port>")
    root = tmp_path_factory.mktemp("voice-carry-e2e")
    state, log, silent, noise = root / "state", root / "engine.log", root / "silence.wav", root / "noise.wav"
    state.mkdir()
    _silence(silent)
    # One word after silence, on Kokoro, as make_clips.py makes the main e2e's clips.
    subprocess.run([str(ROOT / ".venv/bin/python"), "-c",
                    "import sys, numpy as np; sys.path.insert(0, sys.argv[1]); from make_clips import synth, sil, write; "
                    "from pathlib import Path; write(Path(sys.argv[2]), np.concatenate([sil(5.0), synth('Yeah.'), sil(14.0)]))",
                    str(HERE), str(noise)],
                   check=True, capture_output=True, timeout=180, cwd=ROOT / "engine",
                   env={**os.environ, "HF_HUB_OFFLINE": "1", "TRANSFORMERS_OFFLINE": "1"})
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
        yield {"proc": proc, "silence": silent, "noise": noise, "log": log}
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


def test_a_chat_change_keeps_the_voice_state(engine):
    result = subprocess.run(["node", "--max-old-space-size=1024", str(HERE / "voice_carry_e2e.mjs"), BASE,
                             str(engine["silence"])], capture_output=True, text=True, timeout=300)
    print(result.stdout + result.stderr)
    assert result.returncode == 0, "voice-carry checks failed (see output above)"


def test_a_dropped_word_leaves_no_row(engine):
    result = subprocess.run(["node", "--max-old-space-size=1024", str(HERE / "noise_row_e2e.mjs"), BASE,
                             str(engine["noise"])], capture_output=True, text=True, timeout=300)
    print(result.stdout + result.stderr)
    assert result.returncode == 0, "noise-row checks failed (see output above)"


def test_nothing_was_sent_into_a_chat(engine):
    text = engine["log"].read_text(errors="replace")
    assert "lane: submit" not in text
