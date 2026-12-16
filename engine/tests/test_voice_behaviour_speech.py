"""Speaking, the settings file, and the page's echo meter (VOICE-BEHAVIOUR.md, sections 19 to 21).

No speaker is opened: the voice model is a stand-in that returns numbers, and the page's worklet runs in Node.
"""

from __future__ import annotations

import io
import json
import shutil
import subprocess
import sys
from pathlib import Path
from types import SimpleNamespace

import numpy as np
import pytest

from voice_behaviour_support import ENGINE, PACKAGE, voice

# ── 19. speaking ────────────────────────────────────────────────────────────────────────────────────────────────────


@pytest.mark.parametrize("text, spoken", [
    ("plain words", "plain words"),
    ("**bold** and *italic* and `code`", "bold and italic and code"),
    ("## Title\nText", "Title\nText"),
    ("### 1. Plan", "Plan"),
    ("#hash and # mid", "#hash and # mid"),
    ("- one\n- two", "one\ntwo"),
    ("* one\n* two", "one\ntwo"),
    ("1. first\n10. tenth", "first\ntenth"),
    ("1.5 times, -5 degrees", "1.5 times, -5 degrees"),
    ("Before\n```py\nx = 1\n```\nAfter", "Before After"),
    ("```open fence", "```open fence"),
    ("| a | b |\n|---|---|\n| c | d |", "a , b , c , d"),
    ("a → b ← c", "a b c"),
    ("one — two", "one , two"),
    ("one -- two --- three", "one , two , three"),
    ("- **Done**: `npm test` — green", "Done: npm test , green"),
    ("see https://example.com/x?y=1 now", "see now"),
    ("go (https://example.com).", "go ("),
    ("a, , b", "a, b"),
    ("wait,", "wait"),
    ("a,\nb", "a\nb"),
    ("a\nb", "a\nb"),
    ("a\n\nb", "a b"),
    ("a  b\n\n\n\nc", "a b c"),
    ("5 * 3 * 2 = 30", "5 3 2 = 30"),
    ("a ** b", "a ** b"),
    ("__under__ ~~struck~~ snake_case", "__under__ ~~struck~~ snake_case"),
    ('Hi <card tag="a-b">{"x":1}</card> there', "Hi there"),
    ("é 日本語 “quoted”…", "é 日本語 “quoted”…"),
    ("  ", ""),
    ("", ""),
])
def test_what_is_taken_out_before_text_is_spoken(text, spoken):
    assert voice("speaker").sanitize_for_tts(text) == spoken


class Mouth:
    """Stands in for the voice model: two pieces of audio a call, and a note of how it was asked."""

    asked: list[dict] = []
    made = 0
    silent = False

    def __init__(self) -> None:
        type(self).made += 1

    def generate(self, text, *, voice, speed, lang_code):
        self.asked.append({"text": text, "voice": voice, "speed": speed, "lang_code": lang_code})
        if not self.silent:
            yield SimpleNamespace(audio=np.array([[0.25, -0.25]], dtype=np.float64))
            yield SimpleNamespace(audio=np.array([0.5], dtype=np.float64))


@pytest.fixture
def speaker(monkeypatch):
    """A fresh copy of the module, so no model another test loaded is in it, with the stand-in as its voice."""
    import tools.desktop_speech

    package, old = sys.modules.get(PACKAGE) or __import__(PACKAGE), voice("speaker")
    monkeypatch.setattr("fire_engine.desktop_platform.mlx_runtimes", lambda: False)
    monkeypatch.setattr(tools.desktop_speech, "Kokoro", type("Mouth", (Mouth,), {"asked": [], "made": 0}))
    monkeypatch.setattr(package, "speaker", old)
    monkeypatch.delitem(sys.modules, f"{PACKAGE}.speaker")
    fresh = voice("speaker")
    fresh.mouth = tools.desktop_speech.Kokoro
    return fresh


def test_text_becomes_one_run_of_samples_at_the_model_s_rate(speaker):
    samples = speaker.render_speech("Hello.")
    assert samples.dtype == np.float32 and samples.tolist() == [0.25, -0.25, 0.5]
    assert speaker.speech_sample_rate() == 24_000
    assert speaker.mouth.asked == [{"text": "Hello.", "voice": "af_heart", "speed": 1.0, "lang_code": "a"}]


def test_the_voice_model_is_loaded_once(speaker):
    speaker.render_speech("One.")
    speaker.render_speech("Two.")
    assert speaker.mouth.made == 1


@pytest.mark.parametrize("options, asked", [
    ({"voice_id": "bf_emma"}, ("bf_emma", 1.0, "b")),
    ({"voice": "im_nicola"}, ("im_nicola", 1.0, "i")),
    ({"voice": "bf_emma", "voice_id": "ff_siwis"}, ("ff_siwis", 1.0, "f")),   # voice_id wins
    ({"voice_id": "bf_emma", "lang_code": "a"}, ("bf_emma", 1.0, "a")),       # a language given is kept
    ({"voice": "somebody"}, ("somebody", 1.0, "a")),
    ({"speed": 1.5}, ("af_heart", 1.5, "a")),
    ({"lang": "it"}, ("if_sara", 1.0, "i")),                                   # the settings file's voice for it
    ({"lang": "it", "voice_id": "bf_emma"}, ("if_sara", 1.0, "i")),
    ({"lang": "xx", "voice_id": "bf_emma"}, ("bf_emma", 1.0, "b")),
])
def test_which_voice_speaks(speaker, options, asked):
    speaker.render_speech("Hello.", **options)
    (call,) = speaker.mouth.asked
    assert (call["voice"], call["speed"], call["lang_code"]) == asked


@pytest.mark.parametrize("voice_id", ["nobody", "", "jf_alpha", "zf_xiaoni"])
def test_an_unknown_voice_or_one_that_cannot_speak_here_is_replaced(speaker, voice_id, caplog):
    speaker.render_speech("Hello.", voice_id=voice_id)
    assert speaker.mouth.asked[0]["voice"] == "af_alloy"  # the first in the pool
    assert [r.getMessage() for r in caplog.records if r.levelname == "WARNING"] == [
        f"Unknown voice_id {voice_id}, falling back to af_alloy"]


def test_no_audio_is_none_and_a_warning(speaker, caplog):
    speaker.mouth.silent = True
    assert speaker.render_speech("Hello.") is None
    assert [r.getMessage() for r in caplog.records if r.levelname == "WARNING"] == ["TTS produced no audio for: Hello."]


@pytest.mark.parametrize("rate, encoded_at", [(8000, 8000), (16_000, 16_000), (22_050, 24_000), (24_000, 24_000),
                                              (44_100, 48_000), (48_000, 48_000), (96_000, 48_000)])
def test_speech_is_encoded_once_as_ogg_opus(rate, encoded_at):
    import soundfile

    speaker = voice("speaker")
    tone = 0.5 * np.sin(2 * np.pi * 440 * np.arange(rate, dtype=np.float32) / rate)
    data = speaker.encode_speech(tone.astype(np.float32), rate)
    assert data[:4] == b"OggS" and speaker.SPEECH_MIME == "audio/ogg; codecs=opus"
    with soundfile.SoundFile(io.BytesIO(data)) as heard:
        assert (heard.format, heard.subtype, heard.channels) == ("OGG", "OPUS", 1)
        samples = heard.read()
        # What a decoder gives back depends on it (48 kHz, or the rate it was made at); the length in seconds doesn't.
        assert len(samples) / heard.samplerate == pytest.approx(1.0, abs=0.001)
        assert heard.samplerate in (encoded_at, 48_000)


# ── 20. the settings file ───────────────────────────────────────────────────────────────────────────────────────────

ASK = f"""
import json, sys
sys.path.insert(0, sys.argv[1])
sys.path.append({str(ENGINE)!r})  # the package loads fire_engine (library_switches.py)
from {PACKAGE} import config
base, one = config.resolve_intake(), config.resolve_intake("one_to_one")
print(json.dumps({{"segment": base["segment"], "one": one["segment"], "eou": base["eou"],
                  "unknown": config.resolve_intake("nothing") == base, "speed": config.TTS_SPEED,
                  "same": config.get_config() is config.get_config(), "pvad": config.PVAD_ACTIVATION_THRESHOLD,
                  "MIN": config.MIN_SEGMENT_DURATION, "EOU": config.EOU_MIN_SAMPLES}}))
"""


def settings(folder: Path, text: str | None, **env) -> dict:
    """What the settings code answers with this ``config.yaml`` beside its package, in a process of its own."""
    import os

    (folder / PACKAGE).mkdir()
    source = ENGINE / PACKAGE
    for name in ("__init__.py", "config.py"):
        if (source / name).is_file():
            shutil.copy(source / name, folder / PACKAGE / name)
    if text is not None:
        (folder / "config.yaml").write_text(text)
    done = subprocess.run([sys.executable, "-B", "-c", ASK, str(folder)], capture_output=True, text=True, timeout=60,
                          cwd=folder, env={**{k: v for k, v in os.environ.items() if k != "PVAD_ACTIVATION_THRESHOLD"}, **env})
    assert done.returncode == 0, done.stderr
    return json.loads(done.stdout)


BUILT_IN = {"chunk_size": 512, "pre_roll_chunks": 4, "min_segment_s": 0.3}


@pytest.mark.parametrize("text", [None, "", "intake:\n", "tts: {}\n"])
def test_with_no_settings_the_built_in_ones_hold(tmp_path, text):
    said = settings(tmp_path, text)
    assert said["segment"] == said["one"] == BUILT_IN
    assert said["eou"] == {"model": "models/smart_turn_v3.onnx", "confidence": 0.9, "min_s": 4, "optimal_s": 8,
                           "fallback_quiet_s": None, "semantic_max_wait_chunks": 30}
    assert (said["speed"], said["pvad"], said["MIN"], said["EOU"], said["same"]) == (1.2, 0.9, 0.3, 64_000, True)


def test_the_file_goes_over_the_built_in_settings_and_a_profile_over_the_file(tmp_path):
    said = settings(tmp_path, """
intake:
  base:
    segment: {pre_roll_chunks: 7, min_segment_s: 0.5}
    eou: {min_s: 2}
  profiles:
    one_to_one:
      segment: {pre_roll_chunks: 9}
tts: {speed: 0.8}
""")
    assert said["segment"] == {"chunk_size": 512, "pre_roll_chunks": 7, "min_segment_s": 0.5}
    assert said["one"] == {"chunk_size": 512, "pre_roll_chunks": 9, "min_segment_s": 0.5}
    assert said["unknown"] is True
    assert (said["speed"], said["MIN"], said["EOU"]) == (0.8, 0.5, 32_000)


@pytest.mark.parametrize("given, bar", [("0.75", 0.75), ("high", 0.9)])
def test_the_speaker_s_bar_may_come_from_the_environment(tmp_path, given, bar):
    assert settings(tmp_path, None, PVAD_ACTIVATION_THRESHOLD=given)["pvad"] == bar


# ── 21. the page's echo meter ───────────────────────────────────────────────────────────────────────────────────────

WORKLET = ENGINE.parent / "packages" / "composer-voice" / "lift" / "public" / "correlator.js"

RUN = """
import { readFileSync } from "node:fs";
let name, Made;
globalThis.AudioWorkletProcessor = class { constructor() { this.port = { postMessage: (m) => posted.push(m) }; } };
globalThis.registerProcessor = (n, c) => { name = n; Made = c; };
const posted = [];
(0, eval)(readFileSync(process.argv[1], "utf8"));
const node = new Made();
const f = (xs) => Float32Array.from(xs);
const block = (mic, ref) => {
  const out = f(mic ? mic.map(() => 9) : [9, 9]);
  const inputs = [mic ? [f(mic)] : [], ref ? [f(ref)] : []];
  const before = posted.length;
  const kept = node.process(inputs, [[out]]);
  return { kept, out: [...out], said: posted.slice(before) };
};
const loud = [0.5, -0.5, 0.5, -0.5];
console.log(JSON.stringify({ name, same: block(loud, loud), half: block(loud, loud.map((x) => x / 2)),
  opposite: block(loud, loud.map((x) => -x)), unrelated: block(loud, [0.5, 0.5, 0.5, 0.5]),
  partly: block(loud, [0.5, -0.5, 0, 0]), alone: block(loud, null), short: block(loud, [0.5, -0.5]),
  quiet: block([0, 0], [0, 0]), noMic: block(null, loud), one: node.process([[f(loud)]], [[]]) }));
"""


@pytest.mark.skipif(shutil.which("node") is None, reason="needs Node")
def test_the_echo_meter():
    done = subprocess.run(["node", "--input-type=module", "-e", RUN, str(WORKLET)], capture_output=True, text=True, timeout=60)
    assert done.returncode == 0, done.stderr
    said = json.loads(done.stdout)
    assert said["name"] == "correlator"
    reading = {k: (round(v["said"][0]["corr"], 6), v["said"][0]["micRms"], v["said"][0]["refRms"])
               for k, v in said.items() if isinstance(v, dict) and v["said"]}
    assert reading == {
        "same": (1.0, 0.5, 0.5),
        "half": (1.0, 0.5, 0.25),           # the same sound, quieter, is still the same sound
        "opposite": (0, 0.5, 0.5),          # never below nought
        "unrelated": (0, 0.5, 0.5),
        "partly": (0.707107, 0.5, pytest.approx(0.125 ** 0.5)),
        "alone": (0, 0.5, 0),               # no reference
        "short": (0, 0.5, 0),               # a reference of another length is none
        "quiet": (0, 0, 0),
    }
    assert all(len(v["said"]) == 1 for k, v in said.items() if k in reading)
    assert said["same"]["out"] == [0.5, -0.5, 0.5, -0.5], "the microphone goes through unchanged"
    assert said["noMic"] == {"kept": True, "out": [9, 9], "said": []}
    assert said["one"] is True and said["same"]["kept"] is True
