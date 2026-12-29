"""The trial: the same two sentences, the same model, the same threads, the same calls; only the library and the Python that
loads it differ. ``trial.py <folder> <x64 python> <arm64 python>``, run by the ARM64 Python. Writes results.json after every step."""
import json
import os
import pathlib
import statistics
import subprocess
import sys
import threading
import time

here = pathlib.Path(__file__).resolve().parent
folder, x64, arm = pathlib.Path(sys.argv[1]), sys.argv[2], sys.argv[3]
repo = here.parents[1]
MODEL = str(folder / "model.gguf")
WAVS = {"1.4 s": repo / "engine/fire_engine/boxes/samples/check.wav", "11.7 s": repo / "tools/speed-check/twelve-seconds.wav"}
THREADS = 3  # what Fire chooses on 4 processors (engine/tools/desktop_speech.py, hearing_threads)
END = time.monotonic() + 60 * float(os.environ.get("TRIAL_MINUTES", "75"))


def built(name):
    return next((f for f in (folder / name).glob("*parakeet.dll")), folder / name / "parakeet.dll")


LIBRARIES = {  # name: Python, file, how many rounds
    "x64 AVX2, shipped, translated": (x64, repo / "tools/speed-check/repair/win-x64/libparakeet-avx2.dll", 2),
    "ARM64, ggml's preset (armv8.7: dotprod, i8mm)": (arm, built("preset"), 2),
    "ARM64, dotprod only (armv8.2)": (arm, built("dotprod"), 2),
    "ARM64, armv8.7, built on another system with llvm-mingw": (arm, here / "cross/libparakeet.dll", 1),
    "x64 baseline, shipped, translated": (x64, repo / "tools/speed-check/repair/win-x64/libparakeet.dll", 1)}
results = {"threads": THREADS, "chip": {}, "files": {}, "turns": [], "seen": {}, "faults": []}


def keep():
    (folder / "results.json").write_text(json.dumps(results, indent=1), encoding="utf-8")


def fault(where, error):
    results["faults"].append(f"{where}: {error}"[:600])
    print("FAULT", results["faults"][-1], flush=True)
    keep()


def hear(python, library, wav, times, most, busy=0, watch=None):
    """One program that loads and hears; with ``busy`` others that each keep one processor. ``watch(pid)`` looks at it after its second turn."""
    env = {**os.environ, "PATH": rf"C:\Windows\System32;{os.environ['PATH']}"}
    others = [subprocess.Popen([arm, "-c", f"import time\nend = time.monotonic() + {most + 240}\nwhile time.monotonic() < end: pass"]) for _ in range(busy)]
    lines, process = [], None
    try:
        time.sleep(1)
        process = subprocess.Popen([python, "-I", str(here / "hear.py"), str(library), MODEL, str(wav), str(THREADS), str(times), str(most)],
                                   stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, encoding="utf-8", env=env)
        errors = []
        threading.Thread(target=lambda: errors.append(process.stderr.read()), daemon=True).start()
        limit = threading.Timer(most + 180, process.kill)
        limit.start()
        for line in process.stdout:
            if line.startswith("{"):
                lines.append(json.loads(line))
                if watch and lines[-1].get("turn") == 1:
                    watch(process.pid)
        code = process.wait()
        limit.cancel()
        if code or not any("turn" in line for line in lines):
            time.sleep(0.5)
            raise RuntimeError(f"ended with {code}: {''.join(errors)[-400:]}")
    finally:
        for other in others:
            other.kill()
        if process and process.poll() is None:
            process.kill()
    return lines


sys.path.insert(0, str(here))
import seen  # noqa: E402

for name, python in (("x64 python", x64), ("arm64 python", arm)):
    try:
        got = subprocess.run([python, "-I", str(here / "chip.py")], capture_output=True, text=True, timeout=120)
        results["chip"][name] = json.loads(got.stdout) if got.returncode == 0 else got.stderr[-400:]
    except Exception as error:  # noqa: BLE001 - a fault is a line in the numbers
        fault(name, error)
for name, (_, file, _) in LIBRARIES.items():
    try:
        results["files"][name] = seen.held(file)
    except Exception as error:  # noqa: BLE001
        fault(name, error)
print(json.dumps({k: results[k] for k in ("chip", "files")}, indent=1), flush=True)
keep()

for name, (python, file, _) in LIBRARIES.items():  # which instructions run, before anything is timed
    if python == arm and file.is_file():
        try:
            def watch(pid, name=name, file=file):
                results["seen"][name] = seen.look(pid, 6, file.name)
            hear(python, file, WAVS["11.7 s"], 12, 40, watch=watch)
            what = results["seen"].get(name, {})
            if what.get("places"):
                named = subprocess.run([r"C:\Program Files\LLVM\bin\llvm-symbolizer.exe", f"--obj={file}", "--relative-address", "--no-inlines", "--output-style=GNU",
                                        *[at for at, _ in what["places"]]], capture_output=True, text=True, timeout=120).stdout.split("\n")[::2]
                what["places"] = [[*place, *names] for place, names in zip(what["places"], [[n] for n in named], strict=False)] or what["places"]
            print(name, json.dumps(what), flush=True)
        except Exception as error:  # noqa: BLE001
            fault(f"looking at {name}", error)
        keep()

for turn in (1, 2):
    for name, (python, file, rounds) in LIBRARIES.items():
        if turn > rounds or not file.is_file():
            continue
        for length, wav in WAVS.items():
            for busy in (0, 1):
                if time.monotonic() > END:
                    fault(f"{name}, {length}, round {turn}", "left out, the time was up")
                    continue
                try:
                    lines = hear(python, file, wav, 6, 150, busy)
                    row = {"library": name, "sound": length, "busy": busy, "round": turn, "loaded": lines[0]["loaded"],
                           "seconds": [line["seconds"] for line in lines[1:]], "processors": [line["processors"] for line in lines[1:]],
                           "words": sorted({str(line["words"]) for line in lines[1:]})}
                    results["turns"].append(row)
                    print(json.dumps(row), flush=True)
                except Exception as error:  # noqa: BLE001
                    fault(f"{name}, {length}, busy {busy}, round {turn}", error)
                keep()

print("\n| Library | Sound | Beside it | First turn | Middle | Worst | Turns that count |\n|---|---|---|---|---|---|---|")
for name in LIBRARIES:
    for length in WAVS:
        for busy in (0, 1):
            rows = [r for r in results["turns"] if (r["library"], r["sound"], r["busy"]) == (name, length, busy)]
            count = [s for r in rows for s in r["seconds"][1:]]
            if count:
                print(f"| {name} | {length} | {'one busy program' if busy else 'nothing'} | {' / '.join(str(r['seconds'][0]) for r in rows)} | "
                      f"{statistics.median(count):.2f} | {max(count):.2f} | {len(count)} |")
for line in results["faults"]:
    print("-", line)
