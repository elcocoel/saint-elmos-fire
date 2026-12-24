"""Voice ID pressed on and off in a conversation: the reply, the microphone and the connection go on as they were.

A press used to close the voice connection and open it again (the page ended the session, waited for the setting, and
started another): the reply being spoken stopped for good, the microphone was let go and taken again, and on an iPhone or
iPad that moves the whole device's sound. This presses it during a reply, while listening and before a reply, in Chromium
(the Mac's window) and in WebKit as the iPad app's page, against the no-Orca engine. Everything is digital silence.
"""
import subprocess
from pathlib import Path

import pytest

from test_composer_block import BASE, needs_voice_models
from test_no_orca import run_engine


@pytest.fixture(scope="module")
def engine(tmp_path_factory):
    yield from run_engine(tmp_path_factory, [str(Path(__file__).with_name("voice_id_engine.py"))])


@needs_voice_models
@pytest.mark.parametrize("browser", ["chromium", "webkit"])
def test_a_press_leaves_the_sound_alone(engine, browser):
    script = Path(__file__).with_name("voice_id_press_e2e.mjs")
    subprocess.run(["node", "--max-old-space-size=512", str(script), BASE, browser], check=True, timeout=240)
