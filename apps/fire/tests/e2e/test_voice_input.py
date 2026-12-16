"""The voice-input e2e: an utterance belongs to the pane it began in until it ends.

* starts ``python -m fire_engine --door fire=<port>`` (FIRE_VOICE_INPUT_PORT, default 8854) with the run's two chats
  allowed, a temp FIRE_STATE and Fire's build (FIRE_WEB_DIST, absolute);
* waits until the door answers and the speech models are warm;
* runs voice_input_e2e.mjs: two panes, the voice on the first chat; the fake mic says one sentence with a pause in its
  middle, and the person clicks the second pane at that pause. The whole sentence goes to the first chat once, drawn
  in place there, and only then does the voice move; nothing reaches the second chat;
* checks the engine log: exactly one spoken send, into the first chat, and no capture discarded;
* runs voice_input_one_word_e2e.mjs: a one-word reply held back waits, Not sent, with Send alone. In the first
  chat it goes in front of the next spoken message ("Yeah, let's do the lists."), its row leaving in the same moment, last
  in its chat while it waits; then Send sends one alone and the next spoken message carries nothing (all in the first
  chat: no suite sends the second a turn). The engine log says one held word went in front of one message;
* runs voice_input_unsent_e2e.mjs: the mic is muted mid-sentence. The engine ends the utterance and its words
  wait, Not sent, at the live edge with two round icon buttons, Send and Discard. A typed message takes them in front, as
  one message, once; in a second run Discard takes them away and the next typed message goes alone.
Screenshots of each state go to FIRE_SHOTS_DIR when it is set.

    FIRE_WEB_DIST=<abs build> perl -e 'alarm shift; exec @ARGV' 600 \\
        .venv/bin/python -m pytest apps/fire/tests/e2e/test_voice_input.py -q -s -p no:cacheprovider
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
PORT = int(os.environ.get("FIRE_VOICE_INPUT_PORT", "8854"))
BASE = f"http://127.0.0.1:{PORT}"
from e2e_chats import NO_TEST_ORCA, ORCA_RUNTIME, allowed_chats  # noqa: E402  the run's fresh chats, or the FIRE_E2E_* overrides

FIRST = "Please write three short facts about the moon and"
SECOND = "then three about Mars."
#: The one-word clips: one word, a pause long enough to be its own utterance (and, in the first, for a typed message and
#: its turn), then a sentence.
JOIN = ("Yeah.", 16.0, "Let's do the lists.")
SEND = ("Yeah.", 14.0, "Tell me a short joke.")
#: The unsent clip: the mic is muted at its pause, so only the first half is ever heard.
UNSENT = ("What are the best", "ways to cache this.")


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
        pytest.skip(f"port {PORT} is busy; pick a free one with FIRE_VOICE_INPUT_PORT=<port>")
    root = tmp_path_factory.mktemp("voice-input-e2e")
    state, log, sentence = root / "state", root / "engine.log", root / "sentence.wav"
    join_clip, send_clip, unsent_clip = root / "join.wav", root / "send.wav", root / "unsent.wav"
    state.mkdir()
    # One sentence with a pause after "and" (the engine waits for the rest), on Kokoro, as make_clips.py makes clips.
    for clip, (first, second) in ((sentence, (FIRST, SECOND)), (unsent_clip, UNSENT)):
        subprocess.run([str(ROOT / ".venv/bin/python"), "-c",
                        "import sys, numpy as np; sys.path.insert(0, sys.argv[1]); from make_clips import synth, sil, write; "
                        "from pathlib import Path; write(Path(sys.argv[2]), np.concatenate([sil(5.0), synth(sys.argv[3]), "
                        "sil(1.2), synth(sys.argv[4]), sil(40.0)]))",
                        str(HERE), str(clip), first, second],
                       check=True, capture_output=True, timeout=180, cwd=ROOT / "engine",
                       env={**os.environ, "HF_HUB_OFFLINE": "1", "TRANSFORMERS_OFFLINE": "1"})
    for clip, (word, pause, words) in ((join_clip, JOIN), (send_clip, SEND)):
        subprocess.run([str(ROOT / ".venv/bin/python"), "-c",
                        "import sys, numpy as np; sys.path.insert(0, sys.argv[1]); from make_clips import synth, sil, write; "
                        "from pathlib import Path; write(Path(sys.argv[2]), np.concatenate([sil(5.0), synth(sys.argv[3]), "
                        "sil(float(sys.argv[4])), synth(sys.argv[5]), sil(40.0)]))",
                        str(HERE), str(clip), word, str(pause), words],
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
        yield {"proc": proc, "sentence": sentence, "log": log, "join": join_clip, "send": send_clip,
               "unsent": unsent_clip}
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


def test_a_click_on_another_pane_mid_sentence_sends_the_whole_sentence_where_it_began(engine):
    result = subprocess.run(["node", "--max-old-space-size=1024", str(HERE / "voice_input_e2e.mjs"), BASE,
                             str(engine["sentence"]), os.environ.get("FIRE_SHOTS_DIR", "")],
                            capture_output=True, text=True, timeout=300)
    print(result.stdout + result.stderr)
    assert result.returncode == 0, "voice-input checks failed (see output above)"


def test_one_spoken_send_into_the_first_chat_and_nothing_discarded(engine):
    text = engine["log"].read_text(errors="replace")
    main = os.environ.get("FIRE_E2E_CHAT", "")
    sends = re.findall(r"lane: submit origin=voice chat=(\S+)", text)
    assert sends == [main], sends
    assert "capture discarded" not in text


def test_a_held_one_word_reply_goes_alone_on_send_or_in_front_of_the_next_spoken_message(engine):
    result = subprocess.run(["node", "--max-old-space-size=1024", str(HERE / "voice_input_one_word_e2e.mjs"), BASE,
                             str(engine["join"]), str(engine["send"]), os.environ.get("FIRE_SHOTS_DIR", "")],
                            capture_output=True, text=True, timeout=420)
    print(result.stdout + result.stderr)
    assert result.returncode == 0, "one-word checks failed (see output above)"


def test_one_held_word_went_in_front_of_one_message(engine):
    text = engine["log"].read_text(errors="replace")
    assert re.findall(r"\[voice\] (\d+) held word\(s\) go in front of this message", text) == ["1"]
    assert len(re.findall(r"\[voice\] one word held back, not sent", text)) >= 2


def test_muted_mid_sentence_the_words_wait_at_the_live_edge_and_join_the_typed_message_or_go_on_discard(engine):
    result = subprocess.run(["node", "--max-old-space-size=1024", str(HERE / "voice_input_unsent_e2e.mjs"), BASE,
                             str(engine["unsent"]), os.environ.get("FIRE_SHOTS_DIR", "")],
                            capture_output=True, text=True, timeout=420)
    print(result.stdout + result.stderr)
    assert result.returncode == 0, "unsent-edge checks failed (see output above)"


def test_the_mutes_sent_nothing_by_voice(engine):
    text = engine["log"].read_text(errors="replace")
    assert len(re.findall(r"mic muted mid-utterance", text)) == 2, re.findall(r".*mic muted.*", text)
