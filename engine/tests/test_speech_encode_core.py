"""Speech reaches the wire and the durable pool through ``encode_speech`` in the CORE runtime — the window's venv, which
holds only engine/requirements.lock's packages. Fish speaks at 44100 Hz, Opus
cannot take that, and a ``_resample`` that imports scipy finds none there (it comes with Kokoro's stack): every phrase
would fail silently ('voice speech withheld ... reason=unsent').
The dev venv has scipy, so only an environment limited to the lock can catch it: these tests run the encode path in a
subprocess whose import system refuses every third-party module the lock does not hold."""

from __future__ import annotations

import json
import os
import re
import subprocess
import sys
from pathlib import Path

import numpy as np
import pytest

ENGINE = Path(__file__).resolve().parents[1]
REPO = ENGINE.parent

#: Each voice box's output rate (what its worker answers as "sample_rate"), and the one a Mac's device can run at.
VOICE_RATES = {
    "kokoro": 24_000,
    "kitten": 24_000,
    "chatterbox": 24_000,
    "voxcpm2": 48_000,
    "fish": 44_100,  # mlx-audio's Fish model: the one box whose rate Opus does not take
    "a 44.1 kHz output device": 44_100,
    "a 22.05 kHz model": 22_050,
    "a 32 kHz model": 32_000,
    "an 11.025 kHz model": 11_025,
}

#: The lock's project names whose import name differs; plus modules the lock's packages bring as top-level files.
IMPORT_NAMES = {"pyyaml": "yaml", "python-dotenv": "dotenv", "pydantic-core": "pydantic_core",
                "typing-extensions": "typing_extensions", "typing-inspection": "typing_inspection",
                "annotated-types": "annotated_types", "annotated-doc": "annotated_doc"}
EXTRA = {"_soundfile", "_soundfile_data", "_cffi_backend", "_yaml"}

CORE_ONLY = r'''
import importlib.abc, json, sys
engine, allowed, rates = sys.argv[1], set(json.loads(sys.argv[2])), json.loads(sys.argv[3])
allowed |= set(sys.stdlib_module_names) | {"voice", "fire_engine", "saint_elmo_kit", "boxes_fakes"}

class OnlyTheLock(importlib.abc.MetaPathFinder):
    def find_spec(self, name, path=None, target=None):
        if name.split(".")[0] not in allowed:
            raise ModuleNotFoundError(f"No module named {name!r}", name=name)

sys.meta_path.insert(0, OnlyTheLock())
sys.path.insert(0, engine)
import io
import numpy as np
import soundfile as sf
from voice import speaker

out = {}
for label, rate in rates.items():
    t = np.arange(rate) / rate  # one second of 440 Hz at the model's own rate
    data = speaker.encode_speech((0.5 * np.sin(2 * np.pi * 440 * t)).astype(np.float32), rate)
    decoded, decoded_rate = sf.read(io.BytesIO(data), dtype="float32")
    spectrum = np.abs(np.fft.rfft(decoded[: decoded_rate]))
    out[label] = {"rate": decoded_rate, "seconds": len(decoded) / decoded_rate,
                  "peak_hz": int(np.argmax(spectrum)), "level": float(np.sqrt(np.mean(decoded**2)))}
print(json.dumps(out))
'''


def lock_modules() -> list[str]:
    names = re.findall(r"^([A-Za-z0-9_.-]+)==", (ENGINE / "requirements.lock").read_text(), flags=re.M)
    return sorted({IMPORT_NAMES.get(n.lower(), n.lower().replace("-", "_")) for n in names} | EXTRA)


def run_core_only(rates: dict[str, int]) -> dict:
    result = subprocess.run(
        [sys.executable, "-I", "-c", CORE_ONLY, str(ENGINE), json.dumps(lock_modules()), json.dumps(rates)],
        capture_output=True, text=True, timeout=120)
    assert result.returncode == 0, result.stderr[-2000:]
    return json.loads(result.stdout.splitlines()[-1])


def test_the_lock_holds_no_scipy_and_the_test_environment_refuses_it():
    # If scipy ever joins the splash this guard goes; until then it proves the subprocess below really is lock-only.
    assert "scipy" not in lock_modules()
    result = subprocess.run([sys.executable, "-I", "-c", CORE_ONLY.split("import io")[0] + "\nimport scipy",
                             str(ENGINE), json.dumps(lock_modules()), "{}"], capture_output=True, text=True)
    assert "No module named 'scipy'" in result.stderr


@pytest.mark.parametrize("label", sorted(VOICE_RATES))
def test_every_voice_boxs_rate_encodes_in_the_core_runtime(label):
    decoded = run_core_only({label: VOICE_RATES[label]})[label]
    assert decoded["rate"] in (8000, 12000, 16000, 24000, 48000)
    assert decoded["seconds"] == pytest.approx(1.0, abs=0.05)
    assert decoded["peak_hz"] == pytest.approx(440, abs=3)  # the tone stays where it was
    assert 0.3 < decoded["level"] < 0.4  # 0.5 / sqrt(2) = 0.354: no clipping, no collapse


def test_the_resampler_is_scipys_to_float32_rounding():
    scipy_signal = pytest.importorskip("scipy.signal")  # the dev venv has it; the installed core runtime does not
    from math import gcd

    from voice.resample import resample_poly

    rng = np.random.default_rng(7)
    for source, target, length in [(44_100, 48_000, 44_100 * 3), (44_100, 24_000, 30_001), (22_050, 24_000, 12_345),
                                   (32_000, 48_000, 777), (11_025, 12_000, 5), (16_000, 48_000, 1), (44_100, 48_000, 0)]:
        x = (rng.standard_normal(length) * 0.1).astype(np.float32)
        divisor = gcd(source, target)
        mine = resample_poly(x, target // divisor, source // divisor)
        expected = (scipy_signal.resample_poly(x, target // divisor, source // divisor).astype(np.float32)
                    if length else np.zeros(0, np.float32))
        assert mine.dtype == np.float32 and mine.shape == expected.shape, (source, target, length)
        if length:
            assert np.abs(mine - expected).max() < 5e-7, (source, target, length)


def test_integer_pcm_is_normalised_before_the_filter():
    from voice import speaker

    pcm = (np.sin(np.arange(4410) / 10) * 16000).astype(np.int16)
    out = speaker._resample(pcm, 44_100, 48_000)
    assert out.dtype == np.float32 and np.abs(out).max() < 1.0


@pytest.mark.skipif(not os.environ.get("FIRE_REAL_FISH"), reason="opt-in: loads Fish Drama 3 (22 GB, 32 GB of memory)")
def test_a_real_fish_render_encodes_in_the_core_runtime(tmp_path):
    snapshots = sorted((Path.home() / ".cache/huggingface/hub/models--mlx-community--fish-audio-drama-3-4bit/snapshots").glob("*"))
    python = REPO / ".venv-asr-latest" / "bin" / "python"
    if not snapshots or not python.exists():
        pytest.skip("Fish is not on this machine")
    render = (
        "import sys, numpy as np\nfrom mlx_audio.tts.utils import load_model\n"
        "m = load_model(sys.argv[1]); rate = int(getattr(m, 'sample_rate', 44100))\n"
        "a = np.concatenate([np.asarray(r.audio, dtype=np.float32).reshape(-1) for r in m.generate(text='Hello there.')])\n"
        "np.save(sys.argv[2], a); print(rate)\n")
    done = subprocess.run([str(python), "-I", "-c", render, str(snapshots[-1]), str(tmp_path / "fish.npy")],
                          capture_output=True, text=True, timeout=1800)
    assert done.returncode == 0, done.stderr[-2000:]
    rate = int(done.stdout.split()[-1])
    audio = np.load(tmp_path / "fish.npy")
    np.save(tmp_path / "fish-audio.npy", audio)
    script = CORE_ONLY.replace("t = np.arange(rate) / rate  # one second of 440 Hz at the model's own rate",
                               f"audio = np.load({str(tmp_path / 'fish.npy')!r}); t = None") \
        .replace("(0.5 * np.sin(2 * np.pi * 440 * t)).astype(np.float32)", "audio")
    result = subprocess.run([sys.executable, "-I", "-c", script, str(ENGINE), json.dumps(lock_modules()),
                             json.dumps({"fish": rate})], capture_output=True, text=True, timeout=120)
    assert result.returncode == 0, result.stderr[-2000:]
    decoded = json.loads(result.stdout.splitlines()[-1])["fish"]
    assert decoded["rate"] == 48_000 and decoded["seconds"] == pytest.approx(len(audio) / rate, abs=0.1)
