"""The long Push-to-Talk hold e2e: a held message is never lost, and no reply speaks over it.

A press while a reply plays, a long hold, a new reply that wants to start mid-hold, the release: everything held must
reach the chat. This plays that sequence on the real
build and the real engine:

* starts ``python -m fire_engine --door fire=<port>`` (FIRE_PTT_PORT, default 8853) on a temp FIRE_STATE, the
  run's fresh Codex chat allowed (e2e_chats.py), and Fire's build (FIRE_WEB_DIST, absolute);
* makes the fake mic's clip: 8 s of silence, then ~2 minutes of speech (Kokoro, as make_clips.py) with every gap
  between words squeezed out, so the detector never hears a pause;
* runs ptt_long_hold_e2e.mjs: a reply is playing, the user presses, holds 45 s, another agent's message makes a new
  reply want to start mid-hold, the user releases; everything held is transcribed and sent, and the reply waits for the
  release;
* checks the engine log: the held reply waited, and one voice submit carried the words.

    FIRE_WEB_DIST=<abs build> perl -e 'alarm shift; exec @ARGV' 900 \\
        .venv/bin/python -m pytest apps/fire/tests/e2e/test_ptt_long_hold.py -q -s -p no:cacheprovider
"""

from __future__ import annotations

import json
import os
import re
import signal
import socket
import subprocess
import sys
import time
import urllib.request
from pathlib import Path

import pytest

HERE = Path(__file__).resolve().parent
APP = HERE.parents[1]  # apps/fire
ROOT = APP.parents[1]  # the repo root
sys.path.append(str(ROOT / "tools"))
from engine_env import engine_env  # noqa: E402  (its engine never starts the installed Orca)
PORT = int(os.environ.get("FIRE_PTT_PORT", "8853"))
BASE = f"http://127.0.0.1:{PORT}"
from e2e_chats import NO_TEST_ORCA, ORCA_RUNTIME, allowed_chats  # FIRE_E2E_CHAT, else a fresh Codex chat launched for this run

#: What the fake mic says, again and again with no pause: the held part is ~45 s of it.
TALK = (
    "I was explaining that my mouse versus enter click theory was incorrect because I could not reproduce it "
    "and that the worker might be right about the composer and the way the text comes back after a send "
    "and then I wanted to tell you about the voices and the downloads list and the order the boxes come in "
    "and how the setup page reads to someone who has never seen it before and what we should change first "
    "and what can wait until later because the first run is the only front that matters right now "
    "and I do not want to lose a single word of this message while you are talking over me"
)
LEAD_S = 8.0

CLIP = r"""
import sys, numpy as np
sys.path.insert(0, sys.argv[1])
from make_clips import synth, sil, write, RATE
from pathlib import Path
speech = synth(sys.argv[3])
# Squeeze every gap: 10 ms frames under a tenth of the voiced level go, but for one in a row.
frames = speech[: len(speech) // 160 * 160].reshape(-1, 160)
rms = np.sqrt((frames ** 2).mean(axis=1))
quiet = rms < 0.1 * np.percentile(rms, 75)
keep = [f for i, f in enumerate(frames) if not (quiet[i] and i > 0 and quiet[i - 1])]
gapless = np.tile(np.concatenate(keep), 4)  # four times round: ~2 minutes
write(Path(sys.argv[2]), np.concatenate([sil(float(sys.argv[4])), gapless]))
print(len(gapless) / RATE)
"""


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
        pytest.skip(f"port {PORT} is busy; pick a free one with FIRE_PTT_PORT=<port>")
    root = tmp_path_factory.mktemp("ptt-long-hold-e2e")
    state, log, talk = root / "state", root / "engine.log", root / "talk.wav"
    state.mkdir()
    made = subprocess.run([str(ROOT / ".venv/bin/python"), "-c", CLIP, str(HERE), str(talk), TALK, str(LEAD_S)],
                          check=True, capture_output=True, text=True, timeout=300, cwd=ROOT / "engine",
                          env={**os.environ, "HF_HUB_OFFLINE": "1", "TRANSFORMERS_OFFLINE": "1"})
    speech_s = float(made.stdout.strip().splitlines()[-1])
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
        yield {"proc": proc, "talk": talk, "log": log, "speech_s": speech_s}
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


def test_a_long_hold_over_a_reply_is_all_sent_and_the_reply_waits(engine):
    result = subprocess.run(["node", "--max-old-space-size=1024", str(HERE / "ptt_long_hold_e2e.mjs"), BASE,
                             str(engine["talk"]), str(LEAD_S), str(engine["speech_s"]), TALK],
                            capture_output=True, text=True, timeout=600)
    print(result.stdout + result.stderr)
    assert result.returncode == 0, "long-hold checks failed (see output above)"


def test_the_engine_held_the_reply_and_sent_the_words_once(engine):
    text = engine["log"].read_text(errors="replace")
    print("\n".join(line for line in text.splitlines()
                    if re.search(r"STT #|lane: submit|voice speech (held|released)|tts cancel|dispatch mode", line)))
    assert "voice speech held generation=" in text and "voice speech released generation=" in text
    assert len(re.findall(r"lane: submit origin=voice .* ok=True", text)) == 1
