"""Fire's own listener with another number of threads than it chooses (voices.py): SPEED_BOX, SPEED_THREADS. From four up Fire
doesn't tell the Nemotron library its number ("four is the library's own"); with SPEED_SET=1 it is told here, by Fire's own call."""
import ctypes
import os
import sys
from pathlib import Path

sys.path.insert(0, str(Path.cwd() / "tools"))  # the installed release's own
import desktop_speech  # noqa: E402

THREADS = int(os.environ["SPEED_THREADS"])
desktop_speech.hearing_threads = lambda: THREADS
if THREADS >= 4 and os.environ.get("SPEED_SET") == "1":
    as_it_is = desktop_speech.Unified.__init__

    def told(self, model):
        as_it_is(self, model)
        set_number = self.lib.parakeet_capi_set_concurrency
        set_number.argtypes, set_number.restype = [ctypes.c_void_p, ctypes.c_int, ctypes.c_int], ctypes.c_int
        print(f"told {THREADS} threads: {set_number(self.context, 2, THREADS)}", file=sys.stderr, flush=True)
    desktop_speech.Unified.__init__ = told
raise SystemExit(desktop_speech.asr(os.environ["SPEED_BOX"]))
