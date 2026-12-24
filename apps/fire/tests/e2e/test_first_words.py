"""What the user says from the first press on reaches the engine, whole (first_words_e2e.mjs): the real page and engine with
stand-in ears, on an engine just started and on one that has served a voice before.

    FIRST_WORDS=10 .venv/bin/python -m pytest apps/fire/tests/e2e/test_first_words.py -q -s -p no:cacheprovider
"""
import os
import random
import struct
import subprocess
import wave
from pathlib import Path

import pytest

from test_composer_block import BASE, needs_voice_models
from test_no_orca import run_engine

HERE = Path(__file__).resolve().parent
TIMES = int(os.environ.get("FIRST_WORDS", "2"))


@pytest.fixture(scope="module")
def noise(tmp_path_factory) -> Path:
    path = tmp_path_factory.mktemp("noise") / "noise.wav"
    rng = random.Random(7)
    with wave.open(str(path), "wb") as out:
        out.setnchannels(1)
        out.setsampwidth(2)
        out.setframerate(48_000)
        out.writeframes(b"".join(struct.pack("<h", rng.randint(-1500, 1500)) for _ in range(48_000 * 20)))
    return path


def first_presses(noise: Path, times: int, mode: str) -> None:
    subprocess.run(["node", "--max-old-space-size=768", str(HERE / "first_words_e2e.mjs"), BASE, str(noise), str(times), mode],
                   check=True, timeout=60 + 20 * times)


@needs_voice_models
@pytest.mark.parametrize("nth", range(TIMES))
def test_on_an_engine_just_started(tmp_path_factory, noise, nth):
    for _ in run_engine(tmp_path_factory, [str(HERE / "fake_ears_engine.py")]):
        first_presses(noise, 1, "conversation")


@needs_voice_models
def test_on_an_engine_that_has_served_a_voice(tmp_path_factory, noise):
    for _ in run_engine(tmp_path_factory, [str(HERE / "fake_ears_engine.py")]):
        first_presses(noise, TIMES, "conversation")
        first_presses(noise, TIMES, "dictation")


@needs_voice_models
def test_a_hold_right_after_a_dictation_on_a_slow_line(tmp_path_factory):
    for _ in run_engine(tmp_path_factory, [str(HERE / "fake_ears_engine.py")]):
        subprocess.run(["node", "--max-old-space-size=768", "--import", "tsx", str(HERE / "hold_after_dictation_e2e.mjs"), BASE],
                       check=True, timeout=120)
