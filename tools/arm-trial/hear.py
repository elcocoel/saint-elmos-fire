"""One listener by itself, as tools/speed-check/hear.py does it, with room for slow ones:
``hear.py <library> <model> <wav> <threads> <times> <seconds at most>``. Each turn is a line of JSON. The calls are Fire's own.
The library decides which Python runs this: an x64 one for an x64 file, an ARM64 one for an ARM64 file."""
import ctypes
import json
import sys
import time

library, model, wav, threads, times, most = *sys.argv[1:4], *map(int, sys.argv[4:7])
start = time.monotonic()
lib, pointer, text = ctypes.CDLL(library), ctypes.c_void_p, ctypes.c_char_p
lib.parakeet_capi_load.argtypes, lib.parakeet_capi_load.restype = [text], pointer
hear = lib.parakeet_capi_transcribe_path_lang
hear.argtypes, hear.restype = [pointer, text, ctypes.c_int, text], pointer
context = lib.parakeet_capi_load(model.encode())
if not context:
    sys.exit("the model did not load")
lib.parakeet_capi_set_concurrency.argtypes = [pointer, ctypes.c_int, ctypes.c_int]
lib.parakeet_capi_set_concurrency(context, 2, threads)
print(json.dumps({"loaded": round(time.monotonic() - start, 2)}), flush=True)
for turn in range(times):
    if time.monotonic() - start > most:
        break
    began, processor = time.perf_counter(), time.process_time()
    said = hear(context, wav.encode(), 0, b"en")
    took, worked = time.perf_counter() - began, time.process_time() - processor
    print(json.dumps({"turn": turn, "seconds": round(took, 3), "processors": round(worked / took, 2),
                      "words": ctypes.string_at(said).decode() if said else None}), flush=True)
