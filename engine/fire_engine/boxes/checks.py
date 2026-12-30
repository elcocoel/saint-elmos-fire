"""The self-check that proves a box before its receipt is written. It runs in its own process on the core venv
(``__main__.py check <id>``, started by ``runner.run_check``), offline, on exactly the layout being installed:

* **ears** (Unified, Whisper, Parakeet): the engine's own worker for that box, on that box's venv, transcribes the bundled clip
  (``samples/check.wav``: "Hello. I am ready to listen.", Kokoro, 16 kHz); the recipe's words must come back;
* **a voice** (Kokoro, Chatterbox, VoxCPM2, Kitten, Fish): it speaks one phrase; the audio must be longer than 0.3 s
  and not silent (the cloning engines clone the bundled clip);
* **the core**: its small models load (Silero VAD, Smart Turn, pVAD), turn detection's feature extractor reads the clip,
  and ECAPA embeds it where Voice ID's libraries are here (they come only when someone records their voice:
  ``libraries.py``).

The answer is one JSON line: ``{"ok": true|false, ...}``.
"""

from __future__ import annotations

import re
import time
import wave
from pathlib import Path

import numpy as np

from fire_engine.boxes import own_chip
from fire_engine.boxes import recipes as rc
from fire_engine.boxes.layout import Layout

MIN_SECONDS = 0.3
MIN_RMS = 1e-3


def heard(text: str, expect: list[str]) -> bool:
    words = set(re.findall(r"[a-z']+", text.lower()))
    return all(word in words for word in expect)


def judge_audio(samples, rate: int) -> dict:
    audio = np.asarray(samples, dtype=np.float32).reshape(-1)
    seconds = audio.size / rate if rate else 0.0
    rms = float(np.sqrt(np.mean(audio**2))) if audio.size else 0.0
    ok = seconds > MIN_SECONDS and rms > MIN_RMS
    out = {"ok": ok, "seconds": round(seconds, 2), "rms": round(rms, 4)}
    if not ok:
        out["error"] = f"it spoke {seconds:.2f} s at a level of {rms:.4f}"
    return out


def clip(name: str) -> np.ndarray:
    with wave.open(str(rc.SAMPLES / name), "rb") as w:
        frames = w.readframes(w.getnframes())
        assert w.getframerate() == 16_000 and w.getnchannels() == 1 and w.getsampwidth() == 2
    return np.frombuffer(frames, dtype="<i2").astype(np.float32) / 32768.0


def check_load(layout: Layout, recipe: rc.Recipe) -> dict:
    import onnxruntime as ort

    from fire_engine import speech_engines
    from fire_engine.speech_rules import given

    for part, name in (("voice-detection", "silero_vad.onnx"), ("end-of-turn", "smart_turn_v3.onnx"), ("voice-id-live", "pvad/pvad.onnx")):
        ort.InferenceSession(str(layout.models / name), speech_engines.onnxruntime(given(part)), providers=["CPUExecutionProvider"])
    from transformers import WhisperFeatureExtractor  # turn detection's (voice.vad.EndOfUtteranceDetector)

    features = WhisperFeatureExtractor(chunk_length=8)(clip("check.wav"), sampling_rate=16_000, return_tensors="np")
    if not np.isfinite(features.input_features).all():
        return {"ok": False, "error": "turn detection's feature extractor gave no features"}
    from voice.voice_id import compute_embedding, encoder_available

    if not encoder_available():
        return {"ok": True, "embedding": None}
    embedding = np.asarray(compute_embedding(clip("check.wav"), 16_000))
    ok = embedding.size > 0 and bool(np.isfinite(embedding).all())
    return {"ok": ok, "embedding": int(embedding.size), **({} if ok else {"error": "ECAPA gave no embedding"})}


def check_transcribe(layout: Layout, recipe: rc.Recipe) -> dict:
    import json
    import os

    from voice.nemotron_sibling import NemotronSiblingTranscriber

    if recipe.check.get("worker"):
        worker = layout.engine / "tools" / recipe.check["worker"]  # the box's own entry file, as its stack starts it
    else:
        # A box with no stack yet: the generic worker on the repo the recipe names (asr_check_worker.py).
        worker = Path(__file__).resolve().parent / "asr_check_worker.py"
        os.environ["FIRE_CHECK_MODEL"] = recipe.check["model"]
        os.environ["FIRE_CHECK_LOAD"] = json.dumps(recipe.check.get("load") or {})
    python = own_chip.python(recipe.id, layout, trying=True) or layout.python(recipe.venv)
    transcriber = NemotronSiblingTranscriber(python_path=python, worker_path=worker,
                                             startup_timeout_s=300, response_timeout_s=120)
    try:
        text = transcriber.transcribe(clip(recipe.check.get("clip", "check.wav")), 16_000,
                                      language=recipe.check.get("language"))
    finally:
        transcriber.close()
    ok = heard(text, recipe.check["expect"])
    return {"ok": ok, "transcript": text, **({} if ok else {"error": f"it heard {text!r}"})}


def check_speak(layout: Layout, recipe: rc.Recipe) -> dict:
    phrase = recipe.check.get("phrase", "Ready.")
    if recipe.check.get("engine") in ("voxcpm2", "kitten", "fish"):
        return judge_audio(*speak_new_engine(layout, recipe, phrase))
    if recipe.check.get("engine") == "chatterbox":
        from fire_engine import chatterbox

        tts = chatterbox.ChatterboxTTS(python_path=layout.python(recipe.venv))
        try:
            samples, rate = tts.render(phrase, chatterbox.default_voice())
        finally:
            tts.close()
    else:
        from voice.speaker import DEFAULT_VOICE_ID, render_speech

        samples, rate = render_speech(phrase, DEFAULT_VOICE_ID), 24_000
        if samples is None:
            return {"ok": False, "error": "Kokoro gave no audio"}
    return judge_audio(samples, rate)


def speak_new_engine(layout: Layout, recipe: rc.Recipe, phrase: str):
    """VoxCPM2, Kitten or Fish speaks ``phrase`` through its own worker (``tools/tts_worker.py``) on its box's venv,
    offline, on exactly this layout. The cloning engines clone the bundled clip (its words are known), so the check needs
    no voice of the user's; Kitten speaks its first English voice (Fire's own, a blend of its presets)."""
    from fire_engine import voice_engines

    engine = voice_engines.ENGINES[recipe.check["engine"]]
    clip_path = rc.SAMPLES / recipe.check.get("clip", "check.wav")

    class Checking(type(engine)):  # the engine, with the check's one voice
        def voices(self):
            if self.id == "kitten":
                return super().voices()[:1]
            return [{"id": f"{self.prefix}check", "name": "check", "lang": "en", "gender": "", "ref": str(clip_path),
                     "ref_text": "Hello. I am ready to listen."}]

    probe = Checking()
    voice = probe.first_voice()
    if not voice:
        raise RuntimeError(f"{engine.label} has no voice to check with")
    tts = voice_engines.WorkerTTS(probe, python_path=layout.python(recipe.venv),
                                  model=voice_engines.snapshot(recipe.id, layout))
    try:
        return tts.render(phrase, voice, "en")
    finally:
        tts.close()


KINDS = {"load": check_load, "transcribe": check_transcribe, "speak": check_speak}


def run(box_id: str, layout: Layout | None = None) -> dict:
    layout = layout or Layout.for_engine()
    recipe = rc.load(box_id)
    started = time.monotonic()
    try:
        result = KINDS[recipe.check["kind"]](layout, recipe)
    except Exception as err:  # noqa: BLE001 - the answer names it
        result = {"ok": False, "error": f"{err.__class__.__name__}: {err}"}
    result["kind"] = recipe.check["kind"]
    result["seconds_taken"] = round(time.monotonic() - started, 1)
    return result


def main(box_id: str) -> int:
    import json

    print(json.dumps(run(box_id)), flush=True)
    return 0
