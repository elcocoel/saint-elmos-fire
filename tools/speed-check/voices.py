"""How fast every listener and voice Fire offers is by itself, with Fire closed: its own workers, started and asked by its
own code, from the installed release. It runs in Fire's own Python, in the environment ``environment`` kept while Fire ran.

    voices.py environment <file>         while Fire is open: what its engine runs with (never its secret)
    voices.py measure <out.json> <minutes> <long sentence.wav>
    voices.py small <which> <long sentence.wav>   one of the small models under every conversation, in a process of its own

Every turn is one call of Fire's own (``transcribe``, ``render``). ``processors`` is the processor time the worker used
divided by the seconds it took. ``threads`` is how many threads worked at the same moment, counted in a turn of its own, so
the counting never slows a timed one. "Busy" is one other program that keeps one processor for itself; "a busy program on
every processor" shows whether waiting threads let go: work that waits by spinning takes many times longer then.
Which instructions really ran, and in which library: paths.py."""
import contextlib
import json
import os
import subprocess
import sys
import tempfile
import threading
import time
import wave
from pathlib import Path

WIN = os.name == "nt"
HERE = Path(__file__).resolve().parent
ENGINE = Path.cwd()  # the installed release's engine folder
if os.environ.get("SPEED_READER"):
    sys.path.append(os.environ["SPEED_READER"])  # Capstone, for paths.py
SAY = {"short": "I found the file you asked for.",
       "long": "The build passed on all three systems, and I wrote a short note about the two slow tests, so you can read it before the meeting tomorrow."}
SPEECH = {"short": 1.4, "long": 11.7}  # seconds of each spoken sentence, first sound to last
EARS = {"unified": ("asr_worker_unified.py", "en", 30), "parakeet": ("asr_worker_parakeet_unified.py", None, 30),
        "whisper": ("asr_worker_whisper.py", "en", 60)}  # its worker, the language Fire names, Fire's own time limit
LIMIT = {"kitten": 120, "chatterbox": 90}  # Fire's own time limit for one phrase
PATIENCE = 900.0
LIBRARIES = ("parakeet", "onnxruntime", "ctranslate2", "torch_cpu", "mkl", "dnnl", "gomp", "iomp", "openblas", "sherpa")

out = {"chip": {}, "says": {}, "code": {}, "rows": [], "ends": [], "small": [], "notes": []}
OUT, END = None, None


def save():
    if OUT:
        temp = OUT.with_suffix(".new")
        temp.write_text(json.dumps(out, indent=1), encoding="utf-8")
        temp.replace(OUT)


def say(line):
    print(f"{time.strftime('%H:%M:%S', time.gmtime())} {line}".encode("ascii", "replace").decode(), flush=True)


def note(line):
    out["notes"].append(line)
    save()
    say(f"FAULT {line}")


# ── processes ───────────────────────────────────────────────────────────────


def tree(pid):
    """A worker's processes: on Windows a venv's python.exe only starts the real one."""
    import psutil
    try:
        first = psutil.Process(pid)
        return [first, *first.children(recursive=True)]
    except psutil.Error:
        return []


def used(procs):
    total = 0.0
    for proc in procs:
        with contextlib.suppress(Exception):
            t = proc.cpu_times()
            total += t.user + t.system
    return total


def threads_of(procs):
    found = {}
    for proc in procs:
        with contextlib.suppress(Exception):
            for t in proc.threads():
                found[proc.pid, t.id] = t.user_time + t.system_time
    return found


def count_threads(procs, call, every=0.15):
    """The most threads that worked at one moment during ``call`` (each for a quarter of the time between two looks), how
    many the worker had, how many worked at all between two looks, and how many it had at rest just before."""
    most, had, some, rest, over = 0, 0, 0, len(threads_of(procs)), threading.Event()

    def look():
        nonlocal most, had, some
        before, at = threads_of(procs), time.monotonic()
        while not over.wait(every):
            now, then = threads_of(procs), time.monotonic()
            most = max(most, sum(v - before.get(k, 0.0) >= 0.25 * (then - at) for k, v in now.items()))
            some = max(some, sum(v > before.get(k, 0.0) for k, v in now.items()))
            had, before, at = max(had, len(now)), now, then
    looker = threading.Thread(target=look, daemon=True)
    looker.start()
    try:
        call()
    finally:
        over.set()
        looker.join()
    return most, had, some, rest


@contextlib.contextmanager
def busy(programs):
    """Other programs that keep a processor each; they end by themselves too."""
    loop = "import time\nend = time.monotonic() + 1800\nwhile time.monotonic() < end: pass"
    others = [subprocess.Popen([sys.executable, "-c", loop]) for _ in range(programs)]
    try:
        if others:
            time.sleep(1)
        yield
    finally:
        for other in others:
            for proc in reversed(tree(other.pid)):
                with contextlib.suppress(Exception):
                    proc.kill()
            other.wait()


@contextlib.contextmanager
def held_to(processors):
    """What starts inside may use only these processors."""
    import psutil
    me = psutil.Process()
    if processors is None:
        yield
        return
    whole = me.cpu_affinity()
    me.cpu_affinity(processors)
    try:
        yield
    finally:
        me.cpu_affinity(whole)


def cores():
    """The processors of each core."""
    if WIN:
        import ctypes
        import struct
        ask, size = ctypes.windll.kernel32.GetLogicalProcessorInformation, ctypes.c_ulong(0)
        ask(None, ctypes.byref(size))
        rows = ctypes.create_string_buffer(size.value)
        ask(rows, ctypes.byref(size))
        masks = [mask for mask, kind in struct.iter_unpack("QI20x", rows.raw[:size.value]) if kind == 0]
        return [[i for i in range(64) if mask >> i & 1] for mask in masks]
    seen = {}
    for folder in sorted(Path("/sys/devices/system/cpu").glob("cpu[0-9]*")):
        with contextlib.suppress(OSError):
            seen.setdefault((folder / "topology/thread_siblings_list").read_text().strip(), []).append(int(folder.name[3:]))
    return [sorted(v) for v in seen.values()]


# ── Fire's own workers ──────────────────────────────────────────────────────


def layout():
    from fire_engine.boxes.layout import Layout
    return Layout.for_engine()


def make_ears(box, worker=None):
    from voice.nemotron_sibling import NemotronSiblingTranscriber
    return NemotronSiblingTranscriber(python_path=layout().python("asr-latest"), worker_path=worker or ENGINE / "tools" / EARS[box][0],
                                      startup_timeout_s=PATIENCE, response_timeout_s=PATIENCE)


def make_voice(box):
    from fire_engine import chatterbox, voice_engines
    if box == "chatterbox":
        tts, voice = chatterbox.ChatterboxTTS(), chatterbox.default_voice()
    else:
        engine = voice_engines.ENGINES[box]
        tts, voice = engine.make_tts(), engine.default_voice()
    tts.startup_timeout_s = tts.response_timeout_s = PATIENCE
    return tts, voice


def installed(box):
    from fire_engine.boxes.receipts import boxes_ready
    return boxes_ready([box])[0]


def encode(samples, rate):
    from fire_engine.chatterbox import fade_out
    from voice.speaker import encode_speech
    return encode_speech(fade_out(samples, rate), rate)


CLIPS = {}


class Ear:
    """A listener's worker, started: ``ask(sentence)`` gives what it heard."""
    kind = "listener"

    def __init__(self, box, threads=None, told=True):
        self.box, self.limit = box, EARS[box][2]
        if threads:
            os.environ.update(SPEED_BOX=box, SPEED_THREADS=str(threads), SPEED_SET="1" if told else "0")
        self.it = make_ears(box, HERE / "threads.py" if threads else None)
        began = time.monotonic()
        self.it._ensure_started()
        self.load = round(time.monotonic() - began, 1)
        self.procs = tree(self.it._process.pid)

    def ask(self, sentence):
        return SPEECH[sentence], self.it.transcribe(CLIPS[sentence], 16_000, language=EARS[self.box][1])

    def close(self):
        self.it.close()


class Mouth:
    """A voice's worker, started: ``ask(phrase)`` gives how many seconds of sound it made."""
    kind = "voice"

    def __init__(self, box):
        self.box, self.limit = box, LIMIT[box]
        self.it, self.voice = make_voice(box)
        began = time.monotonic()
        with self.it._lock:
            self.it._ensure_started()
        self.load = round(time.monotonic() - began, 1)
        self.procs = tree(self.it._process.pid)

    def ask(self, phrase):
        samples, rate = self.it.render(SAY[phrase], self.voice, "en")
        encode(samples, rate)  # what Fire sends to the page
        return samples.size / rate, f"{samples.size / rate:.1f} s of sound"

    def close(self):
        self.it.close()


@contextlib.contextmanager
def started(make, *args, **options):
    it = make(*args, **options)
    try:
        yield it
    finally:
        it.close()


def middle(values):
    values = sorted(values)
    return (values[len(values) // 2] + values[(len(values) - 1) // 2]) / 2 if values else None


def series(it, what, beside, turns, budget, count=False, **more):
    """A first turn, which stands apart, then ``turns`` that count (at least one), within ``budget`` seconds."""
    if time.monotonic() > END:
        return None
    row = {"box": it.box, "kind": it.kind, "what": what, "beside": beside, "load": it.load, **more,
           "first": None, "seconds": [], "made": [], "processors": [], "threads": None, "had": None, "some": None, "rest": None, "heard": None}
    out["rows"].append(row)
    began = time.monotonic()
    try:
        for i in range(turns + 1):
            if i > 1 and time.monotonic() - began > budget or time.monotonic() > END:
                break
            time.sleep(0.5)
            before, at = used(it.procs), time.monotonic()
            made, heard = it.ask(what)
            took = time.monotonic() - at
            if i == 0:
                row["first"] = round(took, 3)
            else:
                row["seconds"].append(round(took, 3))
                row["made"].append(round(made, 2))
                row["processors"].append(round((used(it.procs) - before) / took, 2))
                row["heard"] = heard
            save()
        if count and time.monotonic() < END:
            row["threads"], row["had"], row["some"], row["rest"] = count_threads(it.procs, lambda: it.ask(what))
    except Exception as error:  # a worker that broke is a line, and the next one goes on
        note(f"{it.box}, {what}, {beside}: {type(error).__name__}: {error}")
    if row["seconds"] and max(row["seconds"]) > it.limit:
        note(f"{it.box}, {what}, {beside}: {max(row['seconds'])} s is over the {it.limit} s Fire waits for one answer")
    save()
    per = [s / m for s, m in zip(row["seconds"], row["made"]) if m]
    say(f"{it.box} | {what} | {beside} | {json.dumps(more)} | first {row['first']} | middle {middle(row['seconds'])} | worst {max(row['seconds'], default=None)} | "
        f"per second {round(middle(per), 3) if per else None} | processors {middle(row['processors'])} | threads {row['threads']} of {row['had']} (some work: {row['some']}, at rest: {row['rest']}) | {row['seconds']} | {row['heard']}")
    return row


def after(it, what, times=5):
    """How long a voice keeps processors after its phrase is ready, and how much of them."""
    rows = []
    for _ in range(times):
        it.ask(what)
        at, begin = time.monotonic(), used(it.procs)
        last, stops = begin, 0.0
        while time.monotonic() - at < 1.0:
            time.sleep(0.01)
            now = used(it.procs)
            if now > last:
                last, stops = now, time.monotonic() - at
        rows.append({"until": round(stops, 3), "processor_seconds": round(last - begin, 3)})
    out["ends"].append({"box": it.box, "what": what, "after": rows})
    save()
    say(f"{it.box}, {what}: after the phrase it still worked until {rows}")


# ── what the chip and the libraries say ─────────────────────────────────────


def feature(number):
    import ctypes
    return bool(ctypes.windll.kernel32.IsProcessorFeaturePresent(number))


def chip():
    from fire_engine import desktop_platform
    from tools.desktop_speech import hearing_threads
    c = out["chip"]
    c.update(name=desktop_platform.machine_settings()["chip"], processors=os.cpu_count(), cores=cores(),
             memory=round(desktop_platform.memory_gb(), 1), level=desktop_platform.instructions(),
             library=desktop_platform.native_library("parakeet").name, hearing_threads=hearing_threads())
    if WIN:
        names = {38: "sse4.2", 39: "avx", 40: "avx2", 41: "avx512f", 43: "dotprod", 66: "i8mm", 67: "fp16", 46: "sve"}
        c["fire_sees"] = [name for number, name in names.items() if feature(number)]
        script = ("Add-Type -Name K -Namespace W -MemberDefinition '[DllImport(\"kernel32.dll\")] public static extern bool IsProcessorFeaturePresent(uint n);';"
                  f"({','.join(map(str, names))}) | Where-Object {{ [W.K]::IsProcessorFeaturePresent($_) }}; $env:PROCESSOR_ARCHITECTURE")
        said = subprocess.run(["powershell.exe", "-NoProfile", "-NonInteractive", "-Command", script], capture_output=True, text=True, timeout=120).stdout.split()
        c["has"] = [names.get(int(s), s) if s.isdigit() else s for s in said]
    else:
        flags = next((line.split(":", 1)[1].split() for line in Path("/proc/cpuinfo").read_text().splitlines() if line.startswith(("flags", "Features"))), [])
        known = "sse4_2 avx avx2 fma f16c bmi2 avx_vnni avx512f avx512bw avx512vl avx512_vnni avx512_bf16 amx_int8 asimd asimddp asimdhp i8mm bf16 sve sve2".split()
        c["has"] = c["fire_sees"] = [f for f in known if f in flags]
        c["lscpu"] = [line.strip() for line in subprocess.run(["lscpu"], capture_output=True, text=True).stdout.splitlines()
                      if line.split(":")[0].strip() in ("Model name", "Vendor ID", "CPU family", "Model", "Stepping", "BogoMIPS", "L2 cache", "L3 cache", "Hypervisor vendor", "Virtualization type")]
    save()
    say(f"chip {json.dumps(c)}")


TORCH = """
import json, torch
a = torch.randn(256, 256); (a @ a).sum(); torch.nn.Conv1d(64, 64, 3)(torch.randn(1, 64, 512))
print("SAID " + json.dumps({"torch": torch.__version__, "threads": torch.get_num_threads(), "capability": torch.backends.cpu.get_cpu_capability(),
    "cuda": torch.cuda.is_available(), "mkl": torch.backends.mkl.is_available(), "mkldnn": torch.backends.mkldnn.is_available()}))
"""
VERSIONS = """
import importlib.metadata as m, json
print("SAID " + json.dumps({d.metadata["Name"]: d.version for d in m.distributions() if (d.metadata["Name"] or "").lower() in
    ("onnxruntime", "sherpa-onnx", "sherpa-onnx-core", "ctranslate2", "faster-whisper", "torch", "kittenml", "chatterbox-tts")}))
"""


def ask_python(venv, code, **more):
    got = subprocess.run([str(layout().python(venv)), "-c", code], capture_output=True, text=True, encoding="utf-8", errors="replace",
                         timeout=600, env={**os.environ, **more})
    said = next((json.loads(line[5:]) for line in got.stdout.splitlines() if line.startswith("SAID ")), None)
    rest = [line.strip()[:300] for line in (got.stdout + "\n" + got.stderr).splitlines() if line.strip() and not line.startswith("SAID ")]
    return said, rest


def says():
    """Which instructions the libraries say they use. ONNX Runtime and sherpa-onnx have no such word."""
    told = out["says"]
    for venv in ("core", "asr-latest", "kitten", "chatterbox"):
        with contextlib.suppress(Exception):
            told[f"versions in {venv}"] = ask_python(venv, VERSIONS)[0]
    if installed("whisper"):
        try:
            with tempfile.TemporaryDirectory() as folder:
                clip = Path(folder) / "clip.wav"
                clip.write_bytes((ENGINE / "fire_engine/boxes/samples/check.wav").read_bytes())
                got = subprocess.run([str(layout().python("asr-latest")), str(ENGINE / "tools" / EARS["whisper"][0])], cwd=ENGINE,
                                     input=json.dumps({"id": "1", "audio_path": str(clip), "language": "en"}) + "\n", capture_output=True, text=True,
                                     encoding="utf-8", errors="replace", timeout=900, env={**os.environ, "CT2_VERBOSE": "1"})
            told["ctranslate2"] = [line.split("] ", 3)[-1][:300] for line in got.stderr.splitlines() if "ctranslate2" in line][:25]
        except Exception as error:
            note(f"CTranslate2 was not asked: {type(error).__name__}: {error}")
    if installed("chatterbox"):
        try:
            said, rest = ask_python("chatterbox", TORCH, ONEDNN_VERBOSE="1", MKL_VERBOSE="1")
            told["torch"], told["torch's own words"] = said, [line for line in rest if any(w in line.lower() for w in ("isa:", "runtime:", "mkl", "features"))][:12]
        except Exception as error:
            note(f"PyTorch was not asked: {type(error).__name__}: {error}")
    save()
    say(f"says {json.dumps(told)}")


def loaded(it):
    """The library files the worker holds."""
    names = set()
    for proc in it.procs:
        with contextlib.suppress(Exception):
            names |= {Path(m.path).name for m in proc.memory_maps() if any(w in Path(m.path).name.lower() for w in LIBRARIES)}
    out["says"][f"files in {it.box}"] = sorted(names)
    save()
    say(f"{it.box} holds {', '.join(sorted(names)) or 'none seen'}")


# ── the parts ───────────────────────────────────────────────────────────────


def loads():
    return (("nothing", 0), ("one busy program", 1), ("a busy program on every processor", os.cpu_count() or 1))


def alone_and_busy(it, turns, budget):
    watch(it)
    for beside, programs in loads():
        with busy(programs):
            for what in ("short", "long") if programs < 2 else ("short",):
                series(it, what, beside, turns[what] if programs < 2 else 4, budget, count=programs < 2)


def watch(it, seconds=8):
    """The code that runs while it works (paths.py)."""
    import paths
    over, broke = threading.Event(), []

    def work():
        while not over.is_set():
            try:
                it.ask("long")
            except Exception as error:
                return broke.append(error)
    working = threading.Thread(target=work, daemon=True)
    working.start()
    try:
        time.sleep(0.5)
        got = paths.look([proc.pid for proc in it.procs], seconds)
        out["code"][it.box] = got
        say(f"code {it.box} {json.dumps(got)}")
    except Exception as error:
        note(f"which code {it.box} runs: {type(error).__name__}: {error}")
    finally:
        over.set()
        working.join(PATIENCE)
        save()
    if broke:
        raise broke[0]


def listener(box):
    with started(Ear, box) as it:
        loaded(it)
        alone_and_busy(it, {"short": 10, "long": 6}, 420)


def limits(box):
    """The same listener, held to fewer processors than the machine has; then with as many threads as that leaves room for."""
    from tools.desktop_speech import hearing_threads
    ear, every = box in EARS, cores()
    sets = [("one core's two processors", every[0][:2])] if len(every[0]) > 1 else []
    sets += [("two cores, one processor each", [every[0][0], every[1][0]])] if len(every) > 1 else []
    sets += [("one processor", [every[0][0]])]
    for name, processors in sets:
        ours = box in ("unified", "parakeet")  # the ones whose number Fire sets
        for threads in dict.fromkeys((None, 1, 2 if hearing_threads() != 2 and len(processors) > 1 else 1)) if ours else (None,):
            with held_to(processors):
                it = Ear(box, threads) if ear else Mouth(box)
            with contextlib.closing(it):
                for what in ("short", "long") if box != "chatterbox" else ("short",):
                    series(it, what, "nothing", 4 if box != "chatterbox" else 2, 180, count=what == "long" or box == "chatterbox", held=name,
                           chosen=threads or (hearing_threads() if ours else None), ours=threads is None)


def means_four():
    """The Nemotron listener where Fire's own number is 4 (four cores and more): Fire then leaves the library to its own
    number. The same with the library told 4."""
    for told in (False, True):
        with started(Ear, "unified", 4, told) as it:
            for beside, programs in loads()[:2]:
                with busy(programs):
                    for what in ("short", "long"):
                        series(it, what, beside, 6, 180, count=True, chosen=4, ours=not told, told="told 4" if told else "not told")


def threads_sweep(box):
    """How the listener does with other numbers of threads."""
    for threads in range(1, (os.cpu_count() or 1) + 1):
        with started(Ear, box, threads) as it:
            for beside, programs in loads():
                with busy(programs):
                    series(it, "short", beside, 4, 120, chosen=threads, ours=False)


def power(procs, control, state):
    """Windows' request about slowing a process (SetProcessInformation, ProcessPowerThrottling, execution speed)."""
    import ctypes
    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel.OpenProcess.restype = ctypes.c_void_p
    kernel.SetProcessInformation.argtypes = [ctypes.c_void_p, ctypes.c_int, ctypes.c_void_p, ctypes.c_ulong]
    kernel.CloseHandle.argtypes = [ctypes.c_void_p]
    done = []
    for proc in procs:
        handle = kernel.OpenProcess(0x0200, False, proc.pid)
        done.append(bool(handle and kernel.SetProcessInformation(handle, 4, (ctypes.c_ulong * 3)(1, control, state), 12)))
        if handle:
            kernel.CloseHandle(handle)
    return all(done) and bool(done)


def slowing():
    """Whether this Windows machine can show a program being slowed at all: the listener as it is, asked to be slowed (the
    most Windows could do to it), and asked never to be (what ggml asks for by itself, where a build has it)."""
    with started(Ear, "unified") as it:
        for again in ("first", "again"):
            for name, control, state in (("as it is", 0, 0), ("slowed on purpose", 1, 1), ("never slowed", 1, 0)):
                taken = power(it.procs, control, state)
                for beside, programs in (("nothing", 0), ("one busy program", 1)):
                    with busy(programs):
                        series(it, "long", beside, 4, 120, power=name, taken=taken, round=again)


def voice(box, turns, budget):
    with started(Mouth, box) as it:
        loaded(it)
        alone_and_busy(it, turns, budget)
        try:
            after(it, "short", 5 if box == "kitten" else 2)
        except Exception as error:
            note(f"{box}, after its phrase: {type(error).__name__}: {error}")


def together(ear, mouth, turns):
    """A sentence heard while a voice speaks, and the voice's phrases made at that moment; each alone just before."""
    with started(Mouth, mouth) as speaker, started(Ear, ear) as it:
        for what in ("short", "long"):
            series(it, what, "nothing", turns, 120, speaking=f"{mouth}, silent")
        over, made = threading.Event(), []

        def speak():
            while not over.is_set():
                at = time.monotonic()
                try:
                    sound, _ = speaker.ask("long")
                except Exception as error:
                    return note(f"{mouth} while {ear} hears: {type(error).__name__}: {error}")
                made.append([round(time.monotonic() - at, 2), round(sound, 2)])
        speaking = threading.Thread(target=speak, daemon=True)
        speaking.start()
        try:
            time.sleep(1)
            for what in ("short", "long"):
                row = series(it, what, f"{mouth} speaking", turns, 240, speaking=mouth)
                if row is not None:
                    row["phrases"] = [m for m in made]
        finally:
            over.set()
            speaking.join(PATIENCE)
            save()
        say(f"{mouth}'s phrases while {ear} heard (seconds, sound): {made}")


SMALL = ("voice detection", "end of turn", "Voice ID, live check", "Voice ID, learning a voice", "Voice ID, the other gate")


def small_model(which, wav):
    """One of Fire's small models, loaded as Fire loads it, and one piece of its work."""
    import numpy as np
    from fire_engine.resources import listen_on_one_thread
    from voice import vad
    from voice.config import CHUNK_SIZE, PVAD_MODEL_DIR, SILERO_VAD_MODEL
    sound = clip(wav)
    second = [sound[i:i + CHUNK_SIZE] for i in range(16_000, 32_000 - CHUNK_SIZE + 1, CHUNK_SIZE)]
    if which == "voice detection":  # one second of listening
        listen_on_one_thread(SILERO_VAD_MODEL)
        it = vad.SileroVAD()
        return lambda: [it.process_chunk(chunk) for chunk in second]
    if which == "end of turn":
        it = vad.EndOfUtteranceDetector()
        if not it.available:
            raise SystemExit("its model isn't here")
        it.add_audio(sound)
        return it.detect
    if which == "Voice ID, the other gate":  # FireRed's, which the shipped listeners don't use
        listen_on_one_thread(f"{PVAD_MODEL_DIR}/pvad.onnx")
        it = vad.PersonalizedVAD(speaker_embedding=np.ones((1, 192), dtype=np.float32) / 192 ** 0.5)
        return lambda: [it.process_chunk(chunk) for chunk in second]
    from voice import voice_id
    if which == "Voice ID, live check":  # as the gate asks it: a second and a half, on a thread of its own
        from concurrent.futures import ThreadPoolExecutor
        pool, piece = ThreadPoolExecutor(max_workers=1), sound[16_000:40_000]
        return lambda: pool.submit(voice_id.compute_embedding, piece).result()
    return lambda: voice_id.compute_embedding(sound)  # the whole reading


def small(which, wav):
    import psutil
    work, me, rows = small_model(which, wav), [psutil.Process()], []
    for _ in range(3):
        work()
    for _ in range(20):
        time.sleep(0.3)
        cpu, at = time.process_time(), time.perf_counter()
        work()
        took, cpu = time.perf_counter() - at, time.process_time() - cpu
        begin = last = time.process_time()
        at, until = time.perf_counter(), 0.0
        while time.perf_counter() - at < 0.3:
            time.sleep(0.005)
            now = time.process_time()
            if now - last > 0.002:
                until = time.perf_counter() - at
            last = now
        rows.append({"seconds": round(took, 5), "processors": round(cpu / took, 2), "until": round(until, 3), "after": round(last - begin, 3)})

    def again(seconds):
        end = time.monotonic() + seconds
        while time.monotonic() < end:
            work()
    most, had, *_ = count_threads(me, lambda: again(1.5))
    print("SAID " + json.dumps({"rows": rows, "threads": most, "had": had}), flush=True)
    again(12)  # while paths.py looks


def small_models(wav):
    """Each alone, beside busy programs, and held to one processor; the first time also which code it runs."""
    import paths
    from fire_engine.voice_id_controller import encoder_error, fetch_encoder
    arrived = fetch_encoder().wait(1200)  # Voice ID's libraries, as recording a voice brings them
    if not arrived or encoder_error():
        note(f"Voice ID's libraries: {encoder_error() or 'not here in 20 minutes'}")
    first = cores()[0][0]
    for which in SMALL:
        for beside, programs, held in [(b, n, None) for b, n in loads()] + [("nothing, held to one processor", 0, [first]), ("nothing, held to two cores, one processor each", 0, [c[0] for c in cores()[:2]])]:
            with busy(programs):
                with held_to(held), tempfile.TemporaryFile("w+", encoding="utf-8", errors="replace") as words:
                    it = subprocess.Popen([sys.executable, str(Path(__file__).resolve()), "small", which, str(wav)], cwd=ENGINE, stdout=subprocess.PIPE, stderr=words, text=True)
                    hung = threading.Timer(300, lambda: [proc.kill() for proc in reversed(tree(it.pid))])
                    hung.start()
                    said = next((json.loads(line[5:]) for line in it.stdout if line.startswith("SAID ")), None)
                    if said and beside == "nothing":
                        try:
                            got = out["code"][which] = paths.look([p.pid for p in tree(it.pid)], 8)
                            say(f"code {which} {json.dumps(got)}")
                        except Exception as error:
                            note(f"which code {which} runs: {type(error).__name__}: {error}")
                    for proc in reversed(tree(it.pid)):
                        with contextlib.suppress(Exception):
                            proc.kill()
                    it.wait()
                    hung.cancel()
                    if said is None:
                        words.seek(0)
                        note(f"{which}, {beside}: {words.read()[-400:]}")
                        continue
            out["small"].append({"which": which, "beside": beside, **said})
            save()
            of = lambda key: [row[key] for row in said["rows"]]  # noqa: E731
            say(f"{which} | {beside} | middle {middle(of('seconds')) * 1000:.1f} ms | worst {max(of('seconds')) * 1000:.1f} ms | processors {middle(of('processors'))} | "
                f"works on until {middle(of('until'))} s, {middle(of('after'))} s of a processor | threads {said['threads']} of {said['had']}")


def clip(path):
    import numpy as np
    with wave.open(str(path), "rb") as w:
        assert w.getframerate() == 16_000 and w.getnchannels() == 1
        return np.frombuffer(w.readframes(w.getnframes()), dtype="<i2").astype(np.float32) / 32768.0


def part(name, work, *args):
    if time.monotonic() > END:
        return note(f"{name}: no time left")
    say(f"== {name}")
    try:
        work(*args)
    except Exception as error:
        note(f"{name}: {type(error).__name__}: {error}")


def measure(minutes, wav):
    global END
    END = time.monotonic() + minutes * 60
    CLIPS.update(short=clip(ENGINE / "fire_engine/boxes/samples/check.wav"), long=clip(wav))
    here = [box for box in (*EARS, *LIMIT) if installed(box)]
    out["installed"] = here
    say(f"here: {', '.join(here)}")
    part("the chip", chip)
    part("what the libraries say", says)
    ears = [box for box in EARS if box in here]
    for box in ears:
        part(f"{box}, alone and busy", listener, box)
    if "unified" in here:
        part("unified where Fire means 4 threads", means_four)
    if "kitten" in here:
        part("kitten, alone and busy", voice, "kitten", {"short": 10, "long": 8}, 420)
    part("the small models", small_models, wav)
    if "chatterbox" in here:
        part("chatterbox, alone and busy", voice, "chatterbox", {"short": 5, "long": 3}, 900)
    for box in here:
        part(f"{box}, held to fewer processors", limits, box)
    for box in ears:
        if box != "whisper":
            part(f"{box}, other numbers of threads", threads_sweep, box)
    if "kitten" in here:
        for box in ears:
            part(f"{box} hears while kitten speaks", together, box, "kitten", 8)
    if {"chatterbox", "unified"} <= set(here):
        part("unified hears while chatterbox speaks", together, "unified", "chatterbox", 6)
    if WIN and "unified" in here:
        part("Windows slowing a program", slowing)
    out["ended"] = "by itself"
    save()


def environment(file):
    import psutil
    for proc in psutil.process_iter():
        with contextlib.suppress(Exception):
            env = proc.environ()
            if env.get("FIRE_RUNTIME") and env.get("FIRE_MODELS") and "fire_engine" in proc.cmdline():
                kept = {k: v for k, v in env.items() if not any(w in k.upper() for w in ("SECRET", "TOKEN", "ACTIVATION", "PASSWORD"))}
                Path(file).write_text(json.dumps({"cwd": str(ENGINE), "env": kept}), encoding="utf-8")
                print("kept")
                return 0
    print("Fire's engine was not found")
    return 1


if __name__ == "__main__":
    sys.path.insert(0, str(ENGINE))
    mode, *args = sys.argv[1:]
    if mode == "environment":
        raise SystemExit(environment(*args))
    if mode == "small":
        raise SystemExit(small(*args))
    OUT = Path(args[0])
    measure(float(args[1]), Path(args[2]).resolve())
