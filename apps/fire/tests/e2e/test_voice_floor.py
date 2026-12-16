"""The voice-floor e2e: Fire never speaks over the person.

A reply that arrives while the user is speaking (an agent's message, a finished task) must not be spoken over them.
Those replies are spoken, but never while the user is speaking (``engine/fire_engine/voice_floor.py``).

* starts ``python -m fire_engine --door fire=<port>`` (FIRE_VOICE_FLOOR_PORT, default 8852) with the run's fresh
  Codex chat allowed (e2e_chats.py), a temp FIRE_STATE and Fire's build (FIRE_WEB_DIST, absolute);
* makes the fake mic's clip: 3 s of silence, one long run-on sentence (Kokoro, as make_clips.py), then silence;
* runs voice_floor_e2e.mjs: the person talks, another agent messages the test chat (straight through Orca), its
  reply arrives as text mid-utterance, no speech reaches the page until the utterance ends, and then it plays;
* checks the engine log: the reply was held, then released.

The person's words are queued into the test chat (Orca's queue) and answered after; the script leaves it idle.

    FIRE_WEB_DIST=<abs build> perl -e 'alarm shift; exec @ARGV' 600 \\
        .venv/bin/python -m pytest apps/fire/tests/e2e/test_voice_floor.py -q -s -p no:cacheprovider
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
from pathlib import Path

import pytest

HERE = Path(__file__).resolve().parent
APP = HERE.parents[1]  # apps/fire
ROOT = APP.parents[1]  # the repo root
sys.path.append(str(ROOT / "tools"))
from engine_env import engine_env  # noqa: E402  (its engine never starts the installed Orca)
PORT = int(os.environ.get("FIRE_VOICE_FLOOR_PORT", "8852"))
BASE = f"http://127.0.0.1:{PORT}"
from e2e_chats import NO_TEST_ORCA, ORCA_RUNTIME, allowed_chats  # FIRE_E2E_CHAT, else a fresh Codex chat launched for this run

#: One sentence, no full stop until the end, so the detector hears one utterance of ~25 s.
TALK = (
    "I am standing at the stove and I am stirring the onions slowly and then I add the garlic and a little salt "
    "and I keep on stirring while the pan gets hot and I am thinking about the soup and the bread and whether the "
    "oven is warm enough yet and I keep on talking because I want to hear what you do while I am still speaking "
    "and when I am done you can tell me what happened while I was cooking."
)


def _port_free(port: int) -> bool:
    with socket.socket() as probe:
        return probe.connect_ex(("127.0.0.1", port)) != 0


def _health() -> dict:
    with urllib.request.urlopen(f"{BASE}/api/health", timeout=5) as response:
        return json.loads(response.read())


@pytest.fixture(scope="module")
def engine(tmp_path_factory):
    if not ORCA_RUNTIME.exists():
        pytest.skip(NO_TEST_ORCA)
    web_dist = Path(os.environ.get("FIRE_WEB_DIST") or APP / "dist")
    web_dist = web_dist if web_dist.is_absolute() else ROOT / web_dist
    if not (web_dist / "index.html").is_file():
        pytest.skip(f"{web_dist} is not built")
    if not _port_free(PORT):
        pytest.skip(f"port {PORT} is busy; pick a free one with FIRE_VOICE_FLOOR_PORT=<port>")
    root = tmp_path_factory.mktemp("voice-floor-e2e")
    state, log, talk = root / "state", root / "engine.log", root / "talk.wav"
    state.mkdir()
    subprocess.run([str(ROOT / ".venv/bin/python"), "-c",
                    "import sys, numpy as np; sys.path.insert(0, sys.argv[1]); from make_clips import synth, sil, write; "
                    "from pathlib import Path; write(Path(sys.argv[2]), np.concatenate([sil(3.0), synth(sys.argv[3]), sil(100.0)]))",
                    str(HERE), str(talk), TALK],
                   check=True, capture_output=True, timeout=180, cwd=ROOT / "engine",
                   env={**os.environ, "HF_HUB_OFFLINE": "1", "TRANSFORMERS_OFFLINE": "1"})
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
        yield {"proc": proc, "talk": talk, "log": log}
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


def test_a_reply_waits_for_the_person_to_finish(engine):
    result = subprocess.run(["node", "--max-old-space-size=1024", str(HERE / "voice_floor_e2e.mjs"), BASE,
                             str(engine["talk"])], capture_output=True, text=True, timeout=420)
    print(result.stdout + result.stderr)
    assert result.returncode == 0, "voice-floor checks failed (see output above)"


def test_the_engine_held_the_reply_then_let_it_go(engine):
    text = engine["log"].read_text(errors="replace")
    assert "voice speech held generation=" in text
    assert "voice speech released generation=" in text
