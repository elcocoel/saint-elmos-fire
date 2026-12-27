"""Fire for iPhone's own message box over the page's chat: the real page, the app played beside it (app_box_e2e.mjs),
against the no-Orca engine with stand-in ears.

It speaks, so it needs the voice's own file (Silero's VAD, never committed). Without it this suite fails and says so: a
skip read as a pass, and nobody saw that the words of an iPad's two panes were not being tested."""
import os
import subprocess
from pathlib import Path

import pytest

from test_composer_block import BASE, MODELS, engine  # noqa: F401  (the engine fixture)


@pytest.fixture(scope="module")
def voice_model():
    if not (MODELS / "silero_vad.onnx").is_file():
        pytest.fail(f"NOT TESTED: silero_vad.onnx is not in {MODELS}. No voice line can open without it. "
                    "Copy it there from a checkout that has it, or point FIRE_MODELS at that folder.", pytrace=False)


def test_no_word_is_lost_doubled_or_in_another_chat(voice_model, engine):  # noqa: F811
    driver = Path(__file__).with_name("app_box_e2e.mjs")
    subprocess.run(["node", "--max-old-space-size=768", "--import", "tsx", str(driver), BASE, *filter(None, [os.environ.get("APP_BOX_SHOTS")])], check=True, timeout=400)
