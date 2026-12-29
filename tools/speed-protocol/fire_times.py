"""Clock readings inside Fire's own programs, on a test machine only (README.md). walk.mjs lays this file and a line that
imports it (fire_times.pth) into the package folders of Fire's Python environments: none of Fire's files changes. Each
reading is a line of JSON in ``out``: what, when it began on the machine's own clock, how many seconds, and what belongs to it.
With ``native`` in fire_times.json the listener's worker is started as that command instead: the ARM64 listener."""
import atexit
import functools
import importlib.machinery
import json
import os
import sys
import threading
import time

HERE = os.path.dirname(os.path.abspath(__file__))
clock = time.perf_counter
rows, begun = [], False


def config():
    with open(os.path.join(HERE, "fire_times.json"), encoding="utf-8") as file:
        return json.load(file)


def write(out):
    count = len(rows)  # others add rows meanwhile: only these go
    if count:
        with open(out, "a", encoding="utf-8") as file:
            file.write("".join(json.dumps(row) + "\n" for row in rows[:count]))
        del rows[:count]


def writer(out):
    while True:
        time.sleep(1)
        write(out)


def note(what, began, seconds, **more):
    global begun
    if not begun:
        begun = True
        out = os.path.join(config()["out"], f"times-{os.getpid()}.jsonl")
        rows.append({"what": "clock", "at": clock(), "wall": time.time(), "pid": os.getpid()})
        atexit.register(write, out)
        threading.Thread(target=writer, args=(out,), daemon=True).start()
    rows.append({"what": what, "at": round(began, 4), "s": round(seconds, 4), **more})


def timed(what, call, least=0.0, more=lambda *a: {}):
    @functools.wraps(call)
    def run(*args, **kwargs):
        began, worked = clock(), time.process_time()
        try:
            return call(*args, **kwargs)
        finally:
            took = clock() - began
            if took >= least:
                note(what, began, took, cpu=round(time.process_time() - worked, 3), **more(*args))
    return run


def timed_async(what, call, least=0.0, more=lambda *a: {}):
    @functools.wraps(call)
    async def run(*args, **kwargs):
        began = clock()
        try:
            return await call(*args, **kwargs)
        finally:
            if clock() - began >= least:
                note(what, began, clock() - began, **more(*args))
    return run


def of_vad(module):
    kind = module.EndOfUtteranceDetector
    kind.detect = timed("end of turn asked", kind.detect)
    made = kind.__init__

    def init(self, *args, **kwargs):
        made(self, *args, **kwargs)
        if self._session is not None and not getattr(self._session, "_timed", False):
            self._session.run, self._session._timed = timed("end of turn, its model", self._session.run), True
    kind.__init__ = init
    module.SileroVAD.process_chunk = timed("voice detection", module.SileroVAD.process_chunk, 0.02)


def of_pipeline(module):
    kind = module.MiniVoicePipeline
    kind._handle_audio = timed_async("a piece of sound handled", kind._handle_audio, 0.02)
    kind._live_pass = timed_async("live pass, asked", kind._live_pass, 0, lambda self, live, audio, *a: {"sound": round(len(audio) / 16000, 2)})
    kind._transcribe_audio = timed_async("hearing", kind._transcribe_audio, 0, lambda self, audio: {"sound": round(len(audio) / 16000, 2)})
    kind._queue_transcription = timed_async("the cut", kind._queue_transcription)


def of_resources(module):
    made = module.Resources.__init__

    def init(self, *args, **kwargs):
        made(self, *args, **kwargs)
        self.mlx_lock.acquire = timed_async("waited for the listener", self.mlx_lock.acquire)
    module.Resources.__init__ = init


def of_ears(module):
    module.Ears.transcribe = timed("asked the listener's program", module.Ears.transcribe, 0, lambda self, audio, *a: {"sound": round(len(audio) / 16000, 2)})


def of_sibling(module):
    native = config().get("native")
    if not native:
        return
    real = module.subprocess

    class Swapped:
        def __getattr__(self, name):
            return getattr(real, name)

        def Popen(self, command, *args, **kwargs):
            ours = any("asr_worker_unified" in str(part) for part in command)
            note("the listener starts", clock(), 0, native=ours)
            return real.Popen(native if ours else command, *args, **kwargs)
    module.subprocess = Swapped()


def of_worker(module):
    kind = module.Unified
    kind.transcribe = timed("the listener hears", kind.transcribe, 0, lambda self, audio, *a: {"sound": round((os.path.getsize(audio) - 44) / 32000, 2)})


AFTER = {"voice.vad": of_vad, "fire_engine.voice_pipeline": of_pipeline, "fire_engine.resources": of_resources,
         "fire_engine.stacks.newest_asr": of_ears, "voice.nemotron_sibling": of_sibling, "desktop_speech": of_worker}


class Finder:
    """After Fire's own module has run, its functions get their clock."""
    @staticmethod
    def find_spec(name, path=None, target=None):
        if name not in AFTER:
            return None
        spec = importlib.machinery.PathFinder.find_spec(name, path, target)
        if spec is None or spec.loader is None:
            return None
        run = spec.loader.exec_module

        def exec_module(module):
            run(module)
            try:
                AFTER[name](module)
                note("clock laid", clock(), 0, on=name)
            except Exception as error:  # Fire goes on without it
                note("FAULT", clock(), 0, on=name, error=repr(error))
        spec.loader.exec_module = exec_module
        return spec


sys.meta_path.insert(0, Finder)
