"""One ask of the end of turn model by itself, Fire closed, in Fire's own Python and with its own code:
``alone.py <payload's engine> <Fire's data> <processors to keep to, as JSON>``. Eight seconds of sound are asked about 41 times;
the first stands apart. ``threads`` is what the model started besides the one that asks."""
import json
import os
import subprocess
import sys
import time
from pathlib import Path

engine, data, where = Path(sys.argv[1]), Path(sys.argv[2]), json.loads(sys.argv[3])
sys.path.insert(0, str(Path(__file__).resolve().parent))
from fire_times import hold  # noqa: E402
held = hold(where) if where else None
models = data / "rt/engine/models"
os.environ["FIRE_MODELS"] = str(models)
os.environ.update(HF_HUB_OFFLINE="1", TRANSFORMERS_OFFLINE="1")
sys.path.insert(0, str(engine))
os.chdir(engine)
import fire_engine  # noqa: E402,F401
import numpy as np  # noqa: E402


def threads():
    if sys.platform == "linux":
        return len(os.listdir("/proc/self/task"))
    if sys.platform == "darwin":
        return len(subprocess.run(["ps", "-M", "-p", str(os.getpid())], capture_output=True, text=True).stdout.splitlines()) - 1
    script = f"(Get-Process -Id {os.getpid()}).Threads.Count"
    return int(subprocess.run(["powershell.exe", "-NoProfile", "-Command", script], capture_output=True, text=True).stdout)


from voice.vad import EndOfUtteranceDetector  # noqa: E402
import transformers  # noqa: E402,F401
before = threads()
it = EndOfUtteranceDetector()
rows, inner = [], []
session = it._session
real = session.run


def run(*given):
    began, worked = time.perf_counter(), time.process_time()
    try:
        return real(*given)
    finally:
        inner.append((time.perf_counter() - began, time.process_time() - worked))


class Timed:
    run = staticmethod(run)


it._session = Timed()
for turn in range(41):
    it.audio_buffer = np.random.default_rng(1).normal(0, 0.01, 8 * 16000).astype(np.float32)
    began, worked = time.perf_counter(), time.process_time()
    it.detect()
    rows.append((time.perf_counter() - began, time.process_time() - worked))
    if turn == 0:
        after = threads()
    time.sleep(0.01)
took = sorted(r[0] for r in rows[1:])
print(json.dumps({"held": held, "first": round(rows[0][0], 4), "middle": round(took[20], 4), "worst": round(took[-1], 4), "its model": round(sorted(i[0] for i in inner[1:])[20], 4),
                  "its processors": round(sum(i[1] for i in inner[1:]) / sum(i[0] for i in inner[1:]), 2),
                  "around it, processors": round(sum(r[1] - i[1] for r, i in zip(rows[1:], inner[1:])) / sum(r[0] - i[0] for r, i in zip(rows[1:], inner[1:])), 2),
                  "threads": after - before, "threads before": before, "processors": round(sum(r[1] for r in rows[1:]) / sum(took), 2)}))
