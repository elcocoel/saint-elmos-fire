"""Fire closed, in Fire's own Python and with its own code: ``alone.py <payload's engine> <Fire's data> <long.wav> <folder> [<ARM64 Python> <ARM64 library>]``.
The end-of-turn model by itself, then the listener by itself on a clip as long as the one Fire cuts (2.02 s) and on the long sentence. Eight seconds of sound are asked about twenty times, as Fire does for every 32 ms of quiet after speech."""
import array
import json
import os
import subprocess
import sys
import time
import wave
from pathlib import Path

engine, data, long, folder = map(Path, sys.argv[1:5])
os.environ["FIRE_MODELS"] = str(data / "rt/engine/models")
os.environ.update(HF_HUB_OFFLINE="1", TRANSFORMERS_OFFLINE="1")
sys.path.insert(0, str(engine))
os.chdir(engine)
import fire_engine  # noqa: E402,F401
import numpy as np  # noqa: E402
from voice.vad import EndOfUtteranceDetector  # noqa: E402

it = EndOfUtteranceDetector()
rows = []
for _ in range(21):
    it.audio_buffer = np.random.default_rng(1).normal(0, 0.01, 8 * 16000).astype(np.float32)
    began, worked = time.perf_counter(), time.process_time()
    it.detect()
    rows.append((time.perf_counter() - began, time.process_time() - worked))
took = sorted(r[0] for r in rows[1:])
answer = {"end of turn": {"first": round(rows[0][0], 3), "middle": round(took[10], 4), "worst": round(took[-1], 4),
                         "processors": round(sum(r[1] for r in rows[1:]) / sum(took), 2)}}
print(json.dumps(answer), flush=True)
from fire_engine.desktop_platform import native_library, physical_cores  # noqa: E402
processors = os.cpu_count() or 1
threads = max(1, min(4, physical_cores() or processors // 2, processors - 1))  # hearing_threads, engine/tools/desktop_speech.py
with wave.open(str(engine / "fire_engine/boxes/samples/check.wav")) as wav:
    form, rate, sound = wav.getparams(), wav.getframerate(), array.array("h", wav.readframes(wav.getnframes()))
loud = max(map(abs, sound)) * 0.03
start = max(0, next(i for i, v in enumerate(sound) if abs(v) > loud) - int(0.2 * rate))
short = folder / "as-fire-cuts-it.wav"
with wave.open(str(short), "wb") as wav:
    wav.setparams(form)
    wav.writeframes(sound[start:start + int(2.02 * rate)].tobytes())
model = next(f for f in (data / "rt").rglob("*.gguf") if "unified" in f.name.lower() and f.stat().st_size > 1e8)
ways = {"as it ships": (sys.executable, native_library("parakeet"))}
if len(sys.argv) > 6 and Path(sys.argv[6]).is_file():
    ways["ARM64 listener"] = (sys.argv[5], sys.argv[6])
for name, (python, library) in ways.items():
    for sentence, wav in (("short", short), ("long", long)):
        done = subprocess.run([python, "-I", str(Path(__file__).resolve().parents[1] / "hear.py"), str(library), str(model), str(wav), str(threads), "6", "150"],
                              capture_output=True, text=True, encoding="utf-8", timeout=300)
        turns = [json.loads(line)["seconds"] for line in done.stdout.splitlines() if "turn" in line]
        answer[f"{name}, {sentence}"] = {"threads": threads, "library": Path(library).name, "seconds": turns} if turns else done.stderr[-300:]
print(json.dumps(answer))
