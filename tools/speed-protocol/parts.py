"""The parts of Fire's voice loop by themselves, Fire closed: its own workers asked by its own code, in its own Python
(speed-check/voices.py). The settings take turns with each other, one turn each, so whatever the machine does meets all.

    parts.py measure <out.json> <minutes> <long sentence.wav> <now.json>
    parts.py ask <smart_turn.onnx> <features.npy>      the end-of-turn model in the voice's Python (ONNX Runtime 1.32)
    parts.py detector <long sentence.wav>              the whole of end of turn in a Python of its own, as Fire's engine has it

`after` is the processor time a part still uses in the 0.6 s after its answer."""
import json
import os
import subprocess
import sys
import threading
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
clock = time.perf_counter
PIECE, ASKS, SETTLE = 0.032, 16, 0.6


def ask_at_the_rhythm(ask, times):
    """``times`` pieces of quiet, 32 ms apart, as they come in: one that takes longer holds up the next, as in Fire's main line."""
    began, each, said = clock(), [], []
    for k in range(times):
        wait = began + k * PIECE - clock()
        if wait > 0:
            time.sleep(wait)
        at = clock()
        said.append(ask())
        each.append(clock() - at)
    return clock() - began, each, said


def ask_worker(kind, *given):
    if kind == "ask":
        import numpy as np
        import onnxruntime as ort
        session, sound = ort.InferenceSession(given[0], providers=["CPUExecutionProvider"]), np.load(given[1])
        ask, about = (lambda: round(float(session.run(None, {"input_features": sound})[0][0].item()), 4)), ort.__version__
    else:
        sys.path[:0] = [str(HERE.parent / "speed-check"), str(Path.cwd())]
        import voices
        from voice.vad import EndOfUtteranceDetector
        it = EndOfUtteranceDetector()
        it.add_audio(voices.clip(Path(given[0])))
        ask, about = (lambda: round(it.detect()["confidence"], 4)), "PyTorch" if "torch" in sys.modules else "numpy"
    print(json.dumps({"about": about}), flush=True)
    for line in sys.stdin:
        times = json.loads(line)["times"]
        cpu = time.process_time()
        over, each, said = ask_at_the_rhythm(ask, times)
        cpu, at = time.process_time() - cpu, time.process_time()
        print(json.dumps({"over": over, "each": each, "said": said, "cpu": cpu}), flush=True)
        time.sleep(SETTLE)
        print(json.dumps({"after": time.process_time() - at}), flush=True)


if sys.argv[1] in ("ask", "detector"):
    ask_worker(*sys.argv[1:])
    raise SystemExit

sys.path[:0] = [str(HERE.parent / "speed-check"), str(Path.cwd())]
import voices  # noqa: E402

middle, say = voices.middle, voices.say
out = {"rows": [], "notes": []}
OUT, MINUTES, LONG, NOW = Path(sys.argv[2]), float(sys.argv[3]), Path(sys.argv[4]), Path(sys.argv[5])
END = time.monotonic() + MINUTES * 60
TURNS = int(os.environ.get("SPEED_TURNS", "20"))


def hold(**settings):
    temp = NOW.with_suffix(".new")
    temp.write_text(json.dumps(settings), encoding="utf-8")
    os.replace(temp, NOW)


def rounds(name, ways, turn, budget):
    """Every way once, again and again, forwards and then backwards. ``turn(way)`` gives the numbers of one turn; the first round is thrown away."""
    until, rows = min(END, time.monotonic() + budget * 60), {way: [] for way in ways}
    for i in range(TURNS + 1):
        if time.monotonic() > until:
            break
        for way in list(ways) if i % 2 else list(ways)[::-1]:
            got = turn(ways[way])
            if i:
                rows[way].append(got)
    for way, got in rows.items():
        if not got:
            continue
        numbers = {k: [g[k] for g in got] for k in got[0] if isinstance(got[0][k], (int, float))}
        answers = sorted({json.dumps(g["said"]) for g in got if "said" in g})
        row = {"part": name, "way": way, "turns": len(got), **{k: [round(middle(v), 4), round(max(v), 4)] for k, v in numbers.items()}, "answers": answers[:3], "different answers": len(answers)}
        out["rows"].append({**row, "every": numbers})
        say(f"PART {json.dumps(row)}")
    OUT.write_text(json.dumps(out), encoding="utf-8")


def heard(ear, sentence, meanwhile=None, delay=0.0):
    """The final words of a sentence, and what goes on meanwhile. Seconds from the cut."""
    before, box = voices.used(ear.procs), {}

    def work():
        if delay:
            time.sleep(delay)
        box["did"] = meanwhile()
    other = threading.Thread(target=work) if meanwhile else None
    began = clock()
    if other:
        other.start()
    _, text = ear.ask(sentence)
    took = clock() - began
    got = {"seconds": took, "processors": (voices.used(ear.procs) - before) / took, "said": text}
    if other:
        other.join()
        got.update(box["did"] or {})
    time.sleep(SETTLE)
    return got


class Asker:
    """End of turn in a program of its own."""
    def __init__(self, python, *given):
        self.it = subprocess.Popen([str(python), str(Path(__file__).resolve()), *map(str, given)], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True, encoding="utf-8")
        self.about = json.loads(self.it.stdout.readline())["about"]

    def _ask(self, times):
        self.it.stdin.write(json.dumps({"times": times}) + "\n")
        self.it.stdin.flush()
        r = json.loads(self.it.stdout.readline())
        return {"asks over": r["over"], "one ask": middle(r["each"]), "worst ask": max(r["each"]), "its processors": r["cpu"] / r["over"]}, r["said"]

    def alone(self, way):
        hold(**way)
        got, said = self._ask(1)
        return {**got, "after": json.loads(self.it.stdout.readline())["after"], "said": sorted(set(said))}

    def meanwhile(self, times):
        got = self._ask(times)
        self.it.stdout.readline()
        return got

    def close(self):
        self.it.stdin.close()
        self.it.wait()


def main():
    import numpy as np
    from tools.desktop_speech import hearing_threads
    voices.CLIPS.update(short=voices.clip(voices.ENGINE / "fire_engine/boxes/samples/check.wav"), long=voices.clip(LONG))
    voices.out = {"chip": {}, "says": {}, "code": {}, "rows": [], "ends": [], "small": [], "notes": out["notes"]}
    voices.END = END
    cores, own = len(voices.cores()), hearing_threads()
    told = json.loads(Path(__import__("fire_times").__file__).with_name("fire_times.json").read_text(encoding="utf-8"))
    say(f"cores {voices.cores()}, the listener's threads {own}, settings {json.dumps({k: told[k] for k in ('eot', 'kitten')})}")
    name = lambda way: "as it is" if way == [0, "spin"] else f"{way[0]} {way[1]}"  # noqa: E731
    kittens = told["kitten"]

    # End of turn: Fire's own detector in this process, as in the engine.
    hold()
    def turns_of(models):
        """As it ships, one of the two numbers alone, then the sums on one thread with each way of the model's."""
        return {"as it is": {}, "model 1": {"eot": [1, "spin"]}, "sums 1": {"math": 1}, **{f"sums 1, model {name(w)}": {"math": 1, "eot": w} for w in models if w[0]}}
    from voice.vad import EndOfUtteranceDetector
    it = EndOfUtteranceDetector()
    it.add_audio(voices.CLIPS["long"])
    import onnxruntime
    version = onnxruntime.__version__
    eots = told["eot, newer" if version.split(".")[1] == "32" else "eot"]

    def asks(times):
        cpu = time.process_time()
        over, each, said = ask_at_the_rhythm(lambda: round(it.detect()["confidence"], 4), times)
        return {"asks over": over, "one ask": middle(each), "worst ask": max(each), "its processors": (time.process_time() - cpu) / over}, said

    def alone(way):
        hold(**way)
        got, said = asks(1)
        at = time.process_time()
        time.sleep(SETTLE)
        return {**got, "after": time.process_time() - at, "said": sorted(set(said))}
    rounds(f"end of turn, one ask, alone, {version}", turns_of(eots), alone, 14)

    # The same model in ONNX Runtime 1.32 where Fire's own Python has another one: the model only, its sound made ready before.
    other = None
    if version.split(".")[1] != "32":
        sound = it._extractor(it.audio_buffer[-it._optimal_samples:], sampling_rate=16000, return_tensors="np", padding="max_length", max_length=it._optimal_samples, truncation=True, do_normalize=True)
        features = OUT.with_name("features.npy")
        np.save(features, np.expand_dims(sound.input_features.squeeze(0).astype(np.float32), 0))
        hold()
        other = Asker(voices.layout().python("kitten"), "ask", Path(os.environ["FIRE_MODELS"]) / "smart_turn_v3.onnx", features)
        rounds(f"end of turn, one ask, alone, {other.about}, the model only", {name(w): {"eot": w} for w in told["eot, newer"]}, other.alone, 12)

    def final(ear, asking):
        def turn(way):
            hold(**(way or {}))
            return heard(ear, "long", (lambda: asking(ASKS)[0]) if way is not None else None)
        return turn

    with voices.started(voices.Ear, "unified") as ear:
        ways = {"no asks": None, **turns_of(eots)}
        rounds(f"the final words of the long sentence, {ASKS} asks meanwhile, {version}", ways, final(ear, asks), 60)
        if other:
            few = [w for w in told["eot, newer"] if w in ([0, "spin"], [1, "spin"]) or w[1] == "1ms"]
            rounds(f"the final words of the long sentence, {ASKS} asks meanwhile, {other.about}, the model only", {name(w): {"eot": w} for w in few}, final(ear, other.meanwhile), 30)
            other.close()

        with voices.started(voices.Mouth, "kitten") as mouth:
            def phrase(way):
                hold(kitten=way)
                cpu, at = voices.used(mouth.procs), clock()
                sound, _ = mouth.ask("long")
                took = clock() - at
                worked = voices.used(mouth.procs)
                time.sleep(SETTLE)
                return {"seconds": took, "sound": sound, "processors": (worked - cpu) / took, "after": voices.used(mouth.procs) - worked, "said": round(sound, 2)}
            rounds("kitten, a long phrase, alone", {name(w): w for w in kittens}, phrase, 20)

            def right_after(way):
                hold(kitten=way)
                mouth.ask("short")
                return heard(ear, "short")
            rounds("the final words of a short sentence, right after a phrase of kitten", {name(w): w for w in kittens}, right_after, 15)

            def meanwhile(way):
                hold(kitten=way)

                def speak():
                    at = clock()
                    mouth.ask("long")
                    return {"kitten's phrase": clock() - at}
                return heard(ear, "long", speak)
            rounds("the final words of the long sentence while kitten makes a phrase", {name(w): w for w in kittens}, meanwhile, 25)

    if voices.installed("parakeet"):
        waits = told["parakeet"]
        with voices.started(voices.Ear, "parakeet") as ear:
            def itself(wait):
                hold(parakeet=wait)
                before, at = voices.used(ear.procs), clock()
                _, text = ear.ask("long")
                took = clock() - at
                worked = voices.used(ear.procs)
                time.sleep(SETTLE)
                return {"seconds": took, "processors": (worked - before) / took, "after": voices.used(ear.procs) - worked, "said": text}
            rounds("parakeet, the long sentence, alone", {w: w for w in waits}, itself, 15)
            rounds(f"parakeet, the long sentence, {ASKS} asks meanwhile, {version}",
                   {"no asks": None, **{f"parakeet {w}, {label}": {"parakeet": w, **e} for w in waits for label, e in (("as it is", {}), ("both 1", {"math": 1, "eot": [1, "spin"]}))}}, final(ear, asks), 20)

    # Voice ID, last: PyTorch joins this process only now.
    hold()
    from fire_engine.voice_id_controller import encoder_error, fetch_encoder
    if not fetch_encoder().wait(1200) or encoder_error():
        return voices.note(f"Voice ID's libraries: {encoder_error() or 'not here in 20 minutes'}")
    from voice import voice_id
    voice_id.compute_embedding(voices.CLIPS["long"])
    import torch
    itself_chose, first = torch.get_num_threads(), {}
    say(f"PyTorch {torch.__version__} chose {itself_chose} threads by itself")
    from concurrent.futures import ThreadPoolExecutor
    pool = ThreadPoolExecutor(max_workers=1)

    def check(sound):
        def work():
            return voice_id.compute_embedding(sound).reshape(-1)
        got = pool.submit(work).result()
        key = len(sound)
        first.setdefault(key, got)
        return round(float(got @ first[key]), 4)
    piece = voices.CLIPS["long"][16_000:40_000]
    ways = {f"as it is ({itself_chose})": itself_chose, **{str(n): n for n in dict.fromkeys((1, 2, cores)) if n != itself_chose}}
    if itself_chose == 1:
        ways["2"] = 2

    def look(sound):
        def turn(threads):
            pool.submit(torch.set_num_threads, threads).result()
            torch.set_num_threads(threads)
            check(sound)
            cpu, at = time.process_time(), clock()
            like = check(sound)
            took = clock() - at
            cpu, at = (time.process_time() - cpu) / took, time.process_time()
            time.sleep(0.2)
            return {"seconds": took, "processors": cpu, "after": time.process_time() - at, "said": like}
        return turn
    rounds("Voice ID, the live check, alone", ways, look(piece), 6)
    rounds("Voice ID, learning a voice from 12 s, alone", ways, look(voices.CLIPS["long"]), 8)
    few = ("as it is", "model 1", "sums 1", "sums 1, model 1 spin", "sums 1, model 2 stop")
    with voices.started(voices.Ear, "unified") as ear:
        def beside(threads):
            if threads is None:
                return heard(ear, "long")
            pool.submit(torch.set_num_threads, threads).result()
            torch.set_num_threads(threads)
            over = threading.Event()

            def checks():
                took = []
                while not over.is_set():
                    at = clock()
                    check(piece)
                    took.append(clock() - at)
                    over.wait(max(0.0, 0.5 - took[-1]))
                return took
            result, runner = [], threading.Thread(target=lambda: result.extend(checks()))
            runner.start()
            got = heard(ear, "long")
            over.set()
            runner.join()
            return {**got, "one check": middle(result)}
        # With Voice ID here, end of turn prepares its sound with PyTorch.
        asker = Asker(sys.executable, "detector", LONG)
        rounds(f"end of turn, one ask, alone, prepared with {asker.about}", {k: v for k, v in turns_of(eots).items() if k in few}, asker.alone, 5)
        rounds(f"the final words of the long sentence, {ASKS} asks meanwhile, prepared with {asker.about}", {"no asks": None, **{k: v for k, v in turns_of(eots).items() if k in few}}, final(ear, asker.meanwhile), 15)
        asker.close()
        hold()
        rounds("the listener on the long sentence, Voice ID's check each 0.5 s meanwhile", {"no checks": None, **ways}, beside, 25)

    if voices.installed("chatterbox"):
        # On Linux on ARM a phrase took four times as long beside one busy program: is it PyTorch's own OpenBLAS?
        voices.SPEECH.setdefault("short", 1.4)
        ways = {"as it is": {}, "OpenBLAS 1": {"OPENBLAS_NUM_THREADS": "1"}, "OpenBLAS 1, threads give way": {"OPENBLAS_NUM_THREADS": "1", "OMP_WAIT_POLICY": "PASSIVE"}}
        for way, env in ways.items():
            for key in ("OPENBLAS_NUM_THREADS", "OMP_WAIT_POLICY"):
                os.environ.pop(key, None)
            os.environ.update(env)
            with voices.started(voices.Mouth, "chatterbox") as mouth:
                mouth.ask("short")
                for programs in (0, 1):
                    with voices.busy(programs):
                        took = []
                        for _ in range(4):
                            before, at = voices.used(mouth.procs), clock()
                            sound, _ = mouth.ask("short")
                            took.append((round(clock() - at, 1), round((voices.used(mouth.procs) - before) / (clock() - at), 2), round(sound, 2)))
                            if time.monotonic() > END:
                                break
                    say(f"CHATTERBOX {way}, busy programs {programs}: seconds, processors, seconds of sound: {took}")
                    out["notes"].append(f"no fault, chatterbox {way}, busy {programs}: {took}")


try:
    main()
except Exception as error:  # what was measured until then stays
    import traceback
    traceback.print_exc()
    out["notes"].append(f"{type(error).__name__}: {error}")
finally:
    OUT.write_text(json.dumps(out), encoding="utf-8")
for line in out["notes"]:
    say(f"FAULT {line}")
os._exit(0)
