"""The composer and voice block, using the no-Orca fixture home (no agent tokens).

The live case runs the same row checks on a chat of a scratch Orca with Fire's live connection on (inside
``tools/scratch-orca.sh run``; skipped elsewhere): the live composer is drawn by other code once the chat's journal
arrives, and the fixture home never reaches it.
"""
import json
import os
import sys
import signal
import socket
import subprocess
import tempfile
import time
import urllib.request
from pathlib import Path

import pytest

from test_no_orca import BASE, ROOT, run_engine
from engine_env import engine_env  # noqa: E402  (test_no_orca put tools/ on the path)

# This one starts a voice conversation (the voice socket loads Silero's VAD from engine/models, never committed):
# a clean checkout without the models skips it instead of failing on a conversation that cannot start.
MODELS = Path(os.environ.get("FIRE_MODELS") or ROOT / "engine/models")
needs_voice_models = pytest.mark.skipif(not (MODELS / "silero_vad.onnx").is_file(),
                                        reason=f"the voice models are not in {MODELS}")


@pytest.fixture(scope="module")
def engine(tmp_path_factory):
    """The no-Orca engine with stand-in ears (fake_ears_engine.py): the input-mode script writes its own transcripts,
    so its conversation opens whether or not this machine has a recogniser installed."""
    yield from run_engine(tmp_path_factory, [str(Path(__file__).with_name("fake_ears_engine.py"))])


def test_composer_block(engine):
    """Nothing overlaps, it collapses in order, the folded meter clears Send, STOP never covers text (no voice needed)."""
    script = Path(__file__).with_name('composer_block_e2e.mjs')
    result = subprocess.run(['node', '--max-old-space-size=512', str(script), BASE],
                            capture_output=True, text=True, timeout=240)
    print(result.stdout + result.stderr)
    assert result.returncode == 0, 'composer block checks failed (see output above)'


@pytest.mark.parametrize("browser", ["chromium", "webkit"])
def test_desktop_panels(engine, browser):
    script = Path(__file__).with_name('desktop_panels_e2e.mjs')
    subprocess.run(['node', '--max-old-space-size=512', str(script), BASE, browser], check=True, timeout=120)


@needs_voice_models
def test_input_mode_while_working(engine):
    script = Path(__file__).with_name('input_mode_e2e.mjs')
    subprocess.run(['node', '--max-old-space-size=512', str(script), BASE],
                   check=True, timeout=120)


@needs_voice_models
@pytest.mark.parametrize("browser", ["chromium", "webkit"])
def test_dictated_words_are_live_in_the_message_box(engine, browser):
    """The end of the phrase being spoken is lighter, and stands exactly where the field's own words do."""
    script = Path(__file__).with_name('dictation_live_e2e.mjs')
    subprocess.run(['node', '--max-old-space-size=512', str(script), BASE, browser], check=True, timeout=120)


@pytest.fixture(scope="module")
def live_engine():
    """An engine of the scratch Orca world with the live connection on and the run's three chats allowed."""
    offer = os.environ.get("FIRE_ORCA_LIVE", "")
    if not os.environ.get("ORCA_USER_DATA_PATH") or not Path(offer).is_file():
        pytest.skip("needs a scratch Orca world with the live connection (tools/scratch-orca.sh run ...)")
    from e2e_chats import MAIN, launch, main_chat, second_chat
    # The main and second chats, and a third the page opens for the first time after the switches.
    chats = [main_chat(), second_chat(), launch(**MAIN)]
    allowed = ",".join(chats)
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        port = probe.getsockname()[1]
    web_dist = Path(os.environ.get("FIRE_WEB_DIST") or ROOT / "apps/fire/dist")
    state = Path(tempfile.mkdtemp(prefix="composer-live-"))
    env = {**os.environ, "FIRE_ALLOWED_CHATS": allowed, "FIRE_STATE": str(state), "FIRE_NO_OPEN": "1",
           "FIRE_WEB_DIST": str(web_dist if web_dist.is_absolute() else ROOT / web_dist), "FIRE_LIBRARY": "off"}
    env.pop("FIRE_PORT", None)
    base = f"http://127.0.0.1:{port}/"
    with open(state / "engine.log", "wb") as sink:
        proc = subprocess.Popen([str(ROOT / ".venv/bin/python"), "-m", "fire_engine", "--door", f"fire={port}", "--no-warm"],
                                cwd=ROOT / "engine", stdout=sink, stderr=subprocess.STDOUT, env=engine_env(env), start_new_session=True)
    try:
        deadline = time.monotonic() + 90
        while True:
            try:
                with urllib.request.urlopen(base + "api/tree", timeout=5) as response:
                    tree = json.loads(response.read())
                if tree.get("live") is True and all(c in json.dumps(tree) for c in chats):
                    break
            except Exception:
                pass
            if proc.poll() is not None or time.monotonic() > deadline:
                raise RuntimeError(f"the live engine did not list {chats}; see {state / 'engine.log'}")
            time.sleep(0.5)
        yield base, chats
    finally:
        os.killpg(proc.pid, signal.SIGTERM)
        try:
            proc.wait(timeout=20)
        except subprocess.TimeoutExpired:
            os.killpg(proc.pid, signal.SIGKILL)
            proc.wait()


def test_composer_block_live_orca(live_engine):
    """The same row on a live Orca chat, then after switching chats (and to a new one): one composer, laddered."""
    base, chats = live_engine
    script = Path(__file__).with_name('composer_block_e2e.mjs')
    result = subprocess.run(['node', '--max-old-space-size=512', str(script), base, *chats],
                            capture_output=True, text=True, timeout=240)
    print(result.stdout + result.stderr)
    assert result.returncode == 0, 'composer block checks on the live Orca chat failed (see output above)'
