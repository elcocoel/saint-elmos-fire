"""Fire's listener program with an ARM64 library in an ARM64 Python: the same questions and answers on its pipes
(engine/tools/mlx_asr_worker.py), the same calls (engine/tools/desktop_speech.py).
``native_listener.py <library> <model> <threads> <folder for the times>``"""
import ctypes
import json
import os
import sys
import time

library, model, threads, out = sys.argv[1:]
sys.stdin.reconfigure(encoding="utf-8")
sys.stdout.reconfigure(encoding="utf-8")
lib, pointer, text = ctypes.CDLL(library), ctypes.c_void_p, ctypes.c_char_p
lib.parakeet_capi_load.argtypes, lib.parakeet_capi_load.restype = [text], pointer
hear = lib.parakeet_capi_transcribe_path_lang
hear.argtypes, hear.restype = [pointer, text, ctypes.c_int, text], pointer
lib.parakeet_capi_free_string.argtypes, lib.parakeet_capi_free_string.restype = [pointer], None
lib.parakeet_capi_set_concurrency.argtypes = [pointer, ctypes.c_int, ctypes.c_int]
context = lib.parakeet_capi_load(os.fsencode(model))
if not context:
    sys.exit("the model did not load")
lib.parakeet_capi_set_concurrency(context, 2, int(threads))
times = open(os.path.join(out, f"times-{os.getpid()}.jsonl"), "a", encoding="utf-8", buffering=1)
print(json.dumps({"what": "clock", "at": time.perf_counter(), "wall": time.time(), "pid": os.getpid()}), file=times)
print(json.dumps({"event": "ready", "model": "native"}), flush=True)
for line in sys.stdin:
    asked = json.loads(line)
    began, worked = time.perf_counter(), time.process_time()
    said = hear(context, os.fsencode(asked["audio_path"]), 0, (asked.get("language") or "auto").encode())
    took, cpu = time.perf_counter() - began, time.process_time() - worked
    sound = round((os.path.getsize(asked["audio_path"]) - 44) / 32000, 2)
    if said:
        words = ctypes.string_at(said).decode().strip()
        lib.parakeet_capi_free_string(said)
        answer = {"id": asked["id"], "text": words}
    else:
        answer = {"id": asked["id"], "error": "not heard"}
    print(json.dumps(answer, ensure_ascii=False), flush=True)
    print(json.dumps({"what": "the listener hears", "at": round(began, 4), "s": round(took, 4), "cpu": round(cpu, 3), "sound": sound}), file=times)
