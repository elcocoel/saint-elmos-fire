"""Other settings for Fire's speech, chosen anew for every turn, on a test machine only (README.md). It lies beside Fire in the
package folders of its Python; none of Fire's files changes. What holds now stands in one small file (``now`` in
fire_times.json) that walk.mjs and parts.py write before each turn:

    eot      [threads, wait]  the end-of-turn model; 0 threads: the library's own number, as Fire ships it
    math     number           the threads of the engine's own sums (numpy's OpenBLAS; PyTorch once Voice ID is there), which end of
                              turn prepares its sound with; 0: the library's own number, as Fire ships it: every processor
    kitten   [threads, wait]  the Light voice
    parakeet wait             the Parakeet listener
    ears     number           the Nemotron listener's threads; null: Fire's own number, which it is always told here
    asks     all              as Fire asks; the other two are no proposal, they show what the owner's choices cost:
             once             after a yes, the same pause is not computed again
             aside            each ask is worked out on a thread of its own, one after another; the main line goes on
    live     true             false: no live words at all, so nothing can wait behind them

wait: spin (the library's own way), off, stop (no spinning once a piece of work has ended), 1ms (ONNX Runtime 1.32 only)."""
import concurrent.futures
import copy
import json
import os
import sys
import tempfile
import time

import fire_times
from fire_times import AFTER, clock, config, note

AS_IT_IS = {"eot": [0, "spin"], "math": 0, "kitten": [0, "spin"], "parakeet": "spin", "ears": None, "asks": "all", "live": True}
ENTRIES = {"spin": {}, "off": {"session.intra_op.allow_spinning": "0"}, "stop": {"session.force_spinning_stop": "1"},
           "1ms": {"session.intra_op.spin_duration_us": "1000", "session.intra_op.spin_backoff_max": "8"}}
kept = [None, AS_IT_IS]


def now():
    try:
        file = config()["now"] if kept[0] is None else kept[2]
        if len(kept) == 2:
            kept.append(file)
        stamp = os.stat(file).st_mtime_ns
        if stamp != kept[0]:
            with open(file, encoding="utf-8") as text:
                kept[1] = {**AS_IT_IS, **json.load(text)}
            kept[0] = stamp
    except (OSError, ValueError, KeyError):
        pass
    return kept[1]


def of_onnxruntime(module):
    real = module.InferenceSession

    class Switched:
        """One model with a session for each setting; ``run`` takes the one that holds now."""
        def __init__(self, which, path, options, rest):
            self._which, self._made = which, {(0, "spin"): real(path, sess_options=options, **rest)}
            told = config()
            newer = which == "eot" and int(module.__version__.split(".")[1]) >= 32
            for threads, wait in told.get("eot, newer" if newer else which, []):
                if (threads, wait) in self._made:
                    continue
                other = module.SessionOptions()
                if options is not None and which == "eot":  # as engine/voice/vad.py sets them
                    other.execution_mode, other.inter_op_num_threads = options.execution_mode, 1
                    other.graph_optimization_level = options.graph_optimization_level
                other.intra_op_num_threads = threads
                for key, value in ENTRIES[wait].items():
                    other.add_session_config_entry(key, value)
                self._made[threads, wait] = real(path, sess_options=other, **rest)
            note(f"{which} made", clock(), 0, settings=[list(k) for k in self._made], version=module.__version__)

        def run(self, *args, **kwargs):
            return self._made[tuple(now()[self._which])].run(*args, **kwargs)

        def __getattr__(self, name):
            return getattr(self._made[0, "spin"], name)

    def session(path, sess_options=None, **rest):
        name = str(path)
        which = "eot" if "smart_turn" in name else "kitten" if "kitten_tts" in name else None
        return Switched(which, path, sess_options, rest) if which else real(path, sess_options=sess_options, **rest)
    module.InferenceSession = session


sums = {"now": 0}


def the_sums(threads):
    """The engine's own sums on this many threads, from now on."""
    if threads == sums["now"]:
        return
    if "blas" not in sums:
        import ctypes
        import glob
        import numpy
        found = glob.glob(os.path.join(os.path.dirname(os.path.dirname(numpy.__file__)), "numpy.libs", "*openblas*"))
        library = ctypes.CDLL(found[0]) if found else None
        sums["blas"] = getattr(library, "scipy_openblas_set_num_threads64_", None) if library else None
        sums["own"] = library.scipy_openblas_get_num_threads64_() if sums["blas"] else None
        note("the sums", clock(), 0, own=sums["own"])
    if sums["blas"]:
        sums["blas"](threads or sums["own"])
    torch = sys.modules.get("torch")
    if torch:
        sums.setdefault("torch", torch.get_num_threads())
        torch.set_num_threads(threads or sums["torch"])
    sums["now"] = threads


def of_vad(module):
    kind = module.EndOfUtteranceDetector
    real, no = kind.detect, {"ended": False, "confidence": 0.0}
    pool = concurrent.futures.ThreadPoolExecutor(max_workers=1)

    def detect(self):
        the_sums(now()["math"])
        way, at, mine = now()["asks"], clock(), self.__dict__
        if way == "all" or not (self.available and self.has_enough_audio()):
            return real(self)
        if at - mine.get("_asked_at", -9) > 0.3:  # another pause
            mine["_answer"] = mine["_working"] = None
        try:
            if way == "once":
                if not (mine["_answer"] and mine["_answer"]["ended"]):
                    mine["_answer"] = real(self)
                return mine["_answer"]
            if mine["_working"] is not None and mine["_working"].done():
                mine["_answer"], mine["_working"] = mine["_working"].result(), None
            if mine["_working"] is None:
                mine["_working"] = pool.submit(real, copy.copy(self))  # the sound is replaced as it grows, never changed
            return mine["_answer"] or no
        finally:
            mine["_asked_at"] = clock()
    kind.detect = detect


def of_pipeline(module):
    kind = module.MiniVoicePipeline
    tick = kind._live_tick
    kind._live_tick = lambda self: tick(self) if now()["live"] else None


def of_worker(module):
    kind = module.Unified
    made, hear = kind.__init__, kind.transcribe

    def init(self, *args, **kwargs):
        made(self, *args, **kwargs)
        self.lib.parakeet_capi_set_concurrency.argtypes = [module.ctypes.c_void_p, module.ctypes.c_int, module.ctypes.c_int]
        self._told = None
        tell(self)

    def tell(self):
        threads = now()["ears"] or module.hearing_threads()
        if threads != self._told:
            self.lib.parakeet_capi_set_concurrency(self.context, 2, threads)
            self._told = threads

    def transcribe(self, *args, **kwargs):
        tell(self)
        return hear(self, *args, **kwargs)
    kind.__init__, kind.transcribe = init, transcribe


def of_sherpa(module):
    real = module.OfflineRecognizer.from_transducer

    class Recognizers:
        def __init__(self, wanted):
            self.wanted, self.made = wanted, {}

        def create_stream(self):
            wait = now()["parakeet"]
            if wait not in self.made:
                file = os.path.join(tempfile.gettempdir(), f"parakeet-{wait}.txt")
                with open(file, "w", encoding="utf-8") as text:
                    text.write("".join(f"SessionConfig.{k}={v}\n" for k, v in ENTRIES[wait].items()))
                self.made[wait] = real(**{**self.wanted, "provider": f"cpu:{file}" if ENTRIES[wait] else "cpu"})
            self.now = self.made[wait]
            return self.now.create_stream()

        def __getattr__(self, name):
            return getattr(self.now, name)
    module.OfflineRecognizer.from_transducer = lambda **wanted: Recognizers(wanted)


def both(mine, theirs):
    def work(module):
        mine(module)
        if theirs:
            theirs(module)
    return work


# The clocks of fire_times.py go around what is laid here.
for name, work in (("voice.vad", of_vad), ("fire_engine.voice_pipeline", of_pipeline), ("desktop_speech", of_worker),
                   ("onnxruntime", of_onnxruntime), ("sherpa_onnx", of_sherpa)):
    AFTER[name] = both(work, AFTER.get(name))
