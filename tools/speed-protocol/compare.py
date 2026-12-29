"""Every part of the voice loop with the settings it ships with, and with those the rules give it (after/: Fire's own new files, laid
over a copy of its engine folder), Fire closed. Both run at once and take turns, one turn each, so whatever the machine does meets
both. Alone, and beside one other program that keeps a processor for itself.

    compare.py measure <out.json> <minutes> <long sentence.wav> <parts, or all>
    compare.py small <tree> <long sentence.wav>        the small models inside the engine, as that tree's engine loads them

A way is the shipped folder ("as it is"), the new one ("rules"), or the new one with another number in a part's entry (WAYS): the
one that turns out better becomes the rule or stands in the entry as what it keeps. No file of the installed Fire changes."""
import json
import os
import shutil
import subprocess
import sys
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
clock = time.perf_counter
SETTLE = 0.6
#: What is tried beside the rules, by part: threads as a number, or "all" (a core each), "free" (one core less).
WAYS = {"kitten": {"all, sleep": ("all", "sleep"), "free, stop": ("free", "stop"), "free, sleep": ("free", "sleep"), "2, sleep": (2, "sleep")},
        "whisper": {"all": ("all", "stop"), "free": ("free", "stop")},
        "chatterbox": {"free, sleep": ("free", "sleep")},
        "parakeet": {"free": ("free", "stop")}, "unified": {"free": ("free", "stop")},
        "voice-id-check": {"1": (1, "stop"), "2": (2, "stop"), "all": ("all", "stop")},
        "voice-id-learning": {"1": (1, "stop"), "2": (2, "stop"), "all": ("all", "stop")},
        "end-of-turn": {"2": (2, "stop")}, "sums": {"2": (2, "stop")}}
WAYS.update({part: {way: tuple(it) for way, it in ways.items()} for part, ways in json.loads(os.environ.get("SPEED_WAYS", "{}")).items()})
SMALL = ("voice-detection", "sums", "end-of-turn", "voice-id-live", "voice-id-check", "voice-id-learning")


def small(tree, long_sentence):
    sys.path[:0] = [str(HERE.parent / "speed-check"), tree]
    os.chdir(tree)
    import numpy as np
    import voices
    from fire_engine import resources, voice_id_controller as controller
    from voice import voice_id
    from voice.config import PVAD_MODEL_DIR
    from voice.vad import EndOfUtteranceDetector, PersonalizedVAD, SileroVAD
    sound = voices.clip(Path(long_sentence))
    asked = json.loads(sys.stdin.readline())["part"]
    if asked.startswith("voice-id") and voice_id.encoder_available():
        import torch  # noqa: F401  as in an engine whose Voice ID is on
    resources._turn_detection()
    load = getattr(resources, "load_listening", None)
    live = f"{PVAD_MODEL_DIR}/pvad.onnx"
    if load:
        load("voice-id-live", live)
    else:
        resources.listen_on_one_thread(live)
    detector, turn = SileroVAD(), EndOfUtteranceDetector()
    turn.add_audio(sound)
    second = [sound[i:i + 512].astype(np.float32) for i in range(16_000, 32_000 - 511, 512)]
    own = getattr(controller, "_signature", None)

    def signature(part, piece):
        got = own(part, piece) if own else voice_id.compute_embedding(piece)
        return [round(float(x), 3) for x in np.asarray(got).reshape(-1)[:3]]

    def hear(model):
        return [round(float(np.asarray(model(chunk)).reshape(-1)[0]), 4) for chunk in second][-1]

    def chunk_call(it):
        for name in ("process_chunk", "process", "detect", "__call__"):
            if hasattr(it, name):
                return getattr(it, name)
        raise AttributeError(f"{type(it).__name__}: {[n for n in dir(it) if not n.startswith('_')]}")

    works = {
        "voice-detection": lambda: hear(chunk_call(detector)),
        "sums": lambda: round(float(turn._extractor(turn.audio_buffer[-turn._optimal_samples:], sampling_rate=16000, return_tensors="np", padding="max_length",
                                                    max_length=turn._optimal_samples, truncation=True, do_normalize=True).input_features.mean()), 4),
        "end-of-turn": lambda: round(turn.detect()["confidence"], 4),
        "voice-id-check": lambda: signature("voice-id-check", sound[16_000:40_000]),
        "voice-id-learning": lambda: signature("voice-id-learning", sound),
    }
    if asked == "voice-id-live":
        gate = PersonalizedVAD(speaker_embedding=np.ones((1, 192), dtype=np.float32) / 192 ** 0.5)
        works["voice-id-live"] = lambda: hear(chunk_call(gate))
    work = works[asked]
    work()
    print(json.dumps({"ready": True}), flush=True)
    for _ in sys.stdin:
        cpu, at = time.process_time(), clock()
        said = work()
        took = clock() - at
        cpu, at = (time.process_time() - cpu) / took, time.process_time()
        time.sleep(SETTLE if asked != "voice-detection" else 0.1)
        print(json.dumps({"seconds": took, "processors": cpu, "after": time.process_time() - at, "said": said}), flush=True)


if sys.argv[1] == "small":
    small(*sys.argv[2:])
    raise SystemExit

sys.path[:0] = [str(HERE.parent / "speed-check"), str(Path.cwd())]
import voices  # noqa: E402

OUT, MINUTES, LONG, WANTED = Path(sys.argv[2]), float(sys.argv[3]), Path(sys.argv[4]), sys.argv[5]
END = time.monotonic() + MINUTES * 60
TURNS = int(os.environ.get("SPEED_TURNS", "20"))
SHIPPED, ROOM = Path.cwd(), OUT.parent / "ways"
middle, say = voices.middle, voices.say
out = {"rows": [], "notes": []}


def tree_of(part, way):
    """The engine folder of this way."""
    if way == "as it is":
        return SHIPPED
    folder = ROOM / f"{part} {way}".replace(",", "").replace(" ", "-")
    if folder.exists():
        return folder
    shutil.copytree(SHIPPED, folder, ignore=shutil.ignore_patterns("tests", "__pycache__", "models"))
    shutil.copytree(HERE / "after", folder, dirs_exist_ok=True)
    if way != "rules":
        threads, waits = WAYS[part][way]
        cores = len(voices.cores()) or os.cpu_count()  # the Mac: every one is a core
        threads = {"all": cores, "free": max(1, cores - 1)}.get(threads, threads)
        file = folder / "fire_engine" / "speech_parts.json"
        data = json.loads(file.read_text(encoding="utf-8"))
        data["parts"][part]["keeps"] = {"threads": threads, "waits": waits, "why": "tried"}
        file.write_text(json.dumps(data), encoding="utf-8")
    return folder


def given(part, way):
    if way == "as it is":
        return None
    asked = subprocess.run([sys.executable, "-c", f"from fire_engine.speech_rules import given; g = given({part!r}); print(g.runs_on, g.threads, g.waits, g.build, g.rules)"],
                           cwd=tree_of(part, way), capture_output=True, text=True)
    return asked.stdout.strip() or asked.stderr[-300:]


class Worker:
    """A listener or a voice: Fire's own worker, from this way's folder."""
    def __init__(self, part, way):
        tools = tree_of(part, way) / "tools"
        if part in voices.EARS:
            self.it, self.voice = voices.make_ears(part, tools / voices.EARS[part][0]), None
        else:
            self.it, self.voice = voices.make_voice(part)
            self.it.worker_path = tools / Path(self.it.worker_path).name
        with self.it._lock:
            self.it._ensure_started()
        self.part, self.procs = part, voices.tree(self.it._process.pid)

    def turn(self):
        cpu, at = voices.used(self.procs), clock()
        if self.voice is None:
            said, more = self.it.transcribe(voices.CLIPS["long"], 16_000, language=voices.EARS[self.part][1]), {}
        else:
            samples, rate = self.it.render(voices.SAY["short" if self.part == "chatterbox" else "long"], self.voice, "en")
            said, more = round(samples.size / rate, 2), {"sound": samples.size / rate}
        took = clock() - at
        worked = voices.used(self.procs)
        time.sleep(SETTLE)
        got = {"seconds": took, "processors": (worked - cpu) / took, "after": voices.used(self.procs) - worked, "said": said, **more}
        if more and more["sound"]:
            got["per second of sound"] = took / more["sound"]
        return got

    def close(self):
        self.it.close()


class Small:
    def __init__(self, part, way):
        self.it = subprocess.Popen([sys.executable, str(Path(__file__).resolve()), "small", str(tree_of(part, way)), str(LONG)],
                                   stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True, encoding="utf-8")
        self._ask({"part": part})

    def _ask(self, what):
        self.it.stdin.write(json.dumps(what) + "\n")
        self.it.stdin.flush()
        return json.loads(self.it.stdout.readline() or '{"error": "ended"}')

    def turn(self):
        got = self._ask({})
        if "error" in got:
            raise RuntimeError(got["error"])
        return got

    def close(self):
        self.it.stdin.close()
        self.it.wait(20)


def compare(part, ways, budget):
    until, made = min(END, time.monotonic() + budget * 60), {}
    try:
        for way in ways:
            made[way] = (Small if part in SMALL else Worker)(part, way)
            say(f"{part}, {way}: {given(part, way)}")
        # A large model takes long: fewer turns, never none.
        for beside, programs, share in (("alone", 0, 0.45), ("busy", 1, 1.0)):
            stop = time.monotonic() + (until - time.monotonic()) * share
            rows = {way: [] for way in ways}
            with voices.busy(programs):
                for i in range(TURNS + 1):
                    if time.monotonic() > stop and i > 2:
                        break
                    for way in ways if i % 2 else ways[::-1]:
                        got = made[way].turn()
                        if i:
                            rows[way].append(got)
            for way, got in rows.items():
                if got:
                    numbers = {k: [round(g[k], 5) for g in got if k in g] for k in ("seconds", "processors", "after", "sound", "per second of sound")}
                    said = sorted({json.dumps(g["said"]) for g in got})
                    row = {"part": part, "way": way, "beside": beside, "turns": len(got), "given": given(part, way),
                           **{k: [round(middle(v), 4), round(max(v), 4)] for k, v in numbers.items() if v}, "answers": said[:3], "different answers": len(said)}
                    out["rows"].append({**row, "every": numbers})
                    say(f"COMPARE {json.dumps(row)}")
            OUT.write_text(json.dumps(out), encoding="utf-8")
    finally:
        for one in made.values():
            try:
                one.close()
            except Exception as error:  # noqa: BLE001
                say(f"{part}: didn't close: {error}")


def main():
    shutil.rmtree(ROOM, ignore_errors=True)
    if (SHIPPED / "fire_engine" / "speech_rules.py").exists():
        raise SystemExit("The shipped folder has the new files in it: nothing measured here would be as it ships")
    voices.CLIPS.update(long=voices.clip(LONG))
    voices.out = {"chip": {}, "says": {}, "code": {}, "rows": [], "ends": [], "small": [], "notes": out["notes"]}
    voices.END = END
    from voice import voice_id
    if not voice_id.encoder_available():
        from fire_engine.voice_id_controller import encoder_error, fetch_encoder
        if not fetch_encoder().wait(1200) or encoder_error():
            voices.note(f"Voice ID's libraries: {encoder_error() or 'not here in 20 minutes'}")
    budgets = {**{part: 6 for part in SMALL}, "unified": 12, "parakeet": 10, "whisper": 45, "kitten": 25, "chatterbox": 100}
    for part, budget in budgets.items():
        if WANTED != "all" and part not in WANTED.split(","):
            continue
        if part not in SMALL and not voices.installed(part):
            voices.note(f"{part}: not here")
            continue
        try:
            others = list(WAYS.get(part, {}))
            if part != "chatterbox":
                compare(part, ["as it is", "rules", *others], budget)
                continue
            # 16 GB hold two of it at once. Where a core shows as two processors the rules leave some free anyway.
            others = [way for way in others if len(voices.cores()) == os.cpu_count()]
            for way in ["rules", *others]:
                compare(part, ["as it is", way], budget / (1 + len(others)))
        except Exception as error:  # noqa: BLE001  a part that breaks is a line, and the next one goes on
            voices.note(f"{part}: {type(error).__name__}: {str(error)[-400:]}")
    OUT.write_text(json.dumps(out), encoding="utf-8")


main()
