"""How long Fire's listener takes by itself, with nothing else running and with other programs that keep the processor busy:
``hear.py <library> <model> <wav> <threads> <busy programs> <times>``, one line of JSON. The calls are Fire's own."""
import ctypes
import json
import subprocess
import sys
import time

library, model, wav, threads, busy, times = *sys.argv[1:4], *map(int, sys.argv[4:7])
LIMIT = 90  # s a busy program lasts, also when nobody is left to stop it
start = time.monotonic()
others = [subprocess.Popen([sys.executable, "-c", f"import time\nend = time.monotonic() + {LIMIT}\nwhile time.monotonic() < end: pass"]) for _ in range(busy)]
try:
    time.sleep(1)
    lib, pointer, text = ctypes.CDLL(library), ctypes.c_void_p, ctypes.c_char_p
    lib.parakeet_capi_load.argtypes, lib.parakeet_capi_load.restype = [text], pointer
    hear = lib.parakeet_capi_transcribe_path_lang
    hear.argtypes, hear.restype = [pointer, text, ctypes.c_int, text], pointer
    context = lib.parakeet_capi_load(model.encode())
    if threads < 4:  # four is the library's own number
        lib.parakeet_capi_set_concurrency.argtypes = [pointer, ctypes.c_int, ctypes.c_int]
        lib.parakeet_capi_set_concurrency(context, 2, threads)
    took, words = [], None
    for _ in range(times):
        if time.monotonic() - start > LIMIT / 2:
            break
        began = time.monotonic()
        said = hear(context, wav.encode(), 0, b"en")
        took.append(round(time.monotonic() - began, 2))
        words = ctypes.string_at(said).decode() if said else None
        print(json.dumps({"seconds": took, "words": words}), flush=True)
finally:
    for other in others:
        other.kill()
