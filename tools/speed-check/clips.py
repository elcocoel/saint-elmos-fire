"""The clips Fire's listener was given, heard again by one library with Fire closed: ``clips.py <library> <model> <folder>``,
one line of JSON. ``lead``: seconds in the clip before its first sound; ``long``: its length."""
import array
import ctypes
import json
import sys
import wave
from pathlib import Path

library, model, folder = sys.argv[1:]
lib, pointer, text = ctypes.CDLL(library), ctypes.c_void_p, ctypes.c_char_p
lib.parakeet_capi_load.argtypes, lib.parakeet_capi_load.restype = [text], pointer
hear = lib.parakeet_capi_transcribe_path_lang
hear.argtypes, hear.restype = [pointer, text, ctypes.c_int, text], pointer
context = lib.parakeet_capi_load(model.encode())
lib.parakeet_capi_set_concurrency.argtypes = [pointer, ctypes.c_int, ctypes.c_int]
lib.parakeet_capi_set_concurrency(context, 2, 2)
out = {}
for clip in sorted(Path(folder).glob("*.wav")):
    if clip.stat().st_size > 150_000:  # the long sentence
        continue
    said = hear(context, str(clip).encode(), 0, b"en")
    with wave.open(str(clip)) as wav:
        rate, sound = wav.getframerate(), array.array("h", wav.readframes(wav.getnframes()))
    peak = max(map(abs, sound), default=0)
    first = next((i for i, v in enumerate(sound) if abs(v) > peak * 0.03), 0)
    out[clip.stem] = {"words": ctypes.string_at(said).decode() if said else None, "lead": round(first / rate, 2), "long": round(len(sound) / rate, 2)}
print(json.dumps(out))
