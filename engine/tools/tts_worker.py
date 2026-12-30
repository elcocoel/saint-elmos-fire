#!/usr/bin/env python3
"""Fire host worker for the voice engines beside Kokoro and Chatterbox:
VoxCPM2 and Fish Audio Drama 3 on ``.venv-asr-latest`` (mlx-audio 0.6.5), KittenTTS 2 mini on ``.venv-kitten``
(kittenml, ONNX on the CPU). Started by ``fire_engine/voice_engines.py`` only when one of them is asked to speak.

The family is ``FIRE_TTS_FAMILY`` (``voxcpm2`` | ``fish`` | ``kitten``), the model ``FIRE_TTS_MODEL`` (the
pinned snapshot folder the voice box installed, so loading never reaches the network).

Protocol, the Chatterbox worker's (``chatterbox_worker.py``): one ``{"event": "ready", "model", "load_s"}`` line once the
model is loaded and warmed, then for each request line ``{"id", "text", "out", ...}`` one ``{"id", "samples",
"sample_rate", "render_s"}`` line (the float32 PCM is written to ``out`` with ``numpy.save``) or one ``{"id", "error"}``
line. What else a request carries is its family's:

* ``voxcpm2``: ``ref`` (the reference recording whose voice is cloned), and nothing else; seed 42 before
  each phrase. ``cfg``, ``steps`` and ``style`` (the
  engine's settings, ``VoxcpmEngine``) are VoxCPM2's guidance, diffusion steps and style instruction; the style goes in
  as the model's own instruction (``(style)text``), so it steers the voice and is never spoken;
* ``fish``: ``ref`` and ``ref_text`` (its words), or ``seed`` alone (a voice of Fish's own, no reference);
* ``kitten``: ``voice`` (a voice's key), ``voice_lang`` (the language it was made in) and ``lang`` (the chat's); Fire's
  own Kitten voices (``fire_engine/boxes/kitten_voices.json``) also carry ``blend`` (``bases``, ``weights``,
  ``pull``), ``speed`` and ``gain_db``: the voice is mixed from the model's presets here, spoken at its speed, and
  levelled by its gain. Kitten's warm request may name ``warm_languages``: each is spoken once before "ready", so no
  language's first phrase waits for its G2P to load. Without torch in its venv (the box's lock leaves it out), Kitten's
  English fallback G2P runs in numpy (``kitten_np_g2p.py``).

MLX's buffer cache is capped (``FIRE_MLX_CACHE_GB``, 0.5 GB): uncapped, VoxCPM2's footprint grows to 11 GB. ``FIRE_TTS_MEMORY_GB`` caps MLX's allocations.
Library notices go to stderr.
"""

from __future__ import annotations

import contextlib
import json
import math
import os
import sys
import time
from typing import Any, Callable, TextIO

from worker_platform import during  # before kittenml: loads fire_engine, which switches ONNX Runtime's telemetry off

FAMILY = os.environ.get("FIRE_TTS_FAMILY", "")
MODEL = os.environ.get("FIRE_TTS_MODEL", "")
CACHE_GB_DEFAULT = 0.5
#: MLX's allocation cap per family (GB), past which a render fails instead of growing: the matrix's peaks plus room.
MEMORY_GB = {"voxcpm2": 8.0, "fish": 32.0}
SEED = 42
WARM_TEXT = "Ready when you are."


def _emit(payload: dict, out: TextIO) -> None:
    print(json.dumps(payload, ensure_ascii=False, separators=(",", ":")), file=out, flush=True)


def cap_mlx(family: str) -> None:
    import mlx.core as mx

    memory = float(os.environ.get("FIRE_TTS_MEMORY_GB") or MEMORY_GB.get(family, 8.0))
    mx.set_memory_limit(int(memory * 1024**3))
    mx.set_cache_limit(int(float(os.environ.get("FIRE_MLX_CACHE_GB") or CACHE_GB_DEFAULT) * 1024**3))


class MlxVoice:
    """VoxCPM2 or Fish through mlx-audio: one phrase, rendered whole."""

    def __init__(self, family: str, model: Any) -> None:
        self.family = family
        self.model = model
        self.sample_rate = int(getattr(model, "sample_rate", 0) or (48_000 if family == "voxcpm2" else 44_100))

    def render(self, request: dict):
        import mlx.core as mx
        import numpy as np

        text = str(request["text"])
        kwargs: dict = {}
        if request.get("ref"):
            kwargs["ref_audio"] = str(request["ref"])
            if self.family == "fish":
                kwargs["ref_text"] = str(request.get("ref_text") or "")
        seconds = request.get("max_seconds")
        if seconds is not None:
            if self.family == "fish":
                frame_size = self.model.codec.frame_length
                default_tokens = 1024
            else:
                frame_size = self.model.patch_size * self.model.audio_vae.decode_chunk_size
                default_tokens = 2000
            kwargs["max_tokens"] = min(default_tokens, max(1, math.ceil(seconds * self.sample_rate / frame_size)))
        if self.family == "voxcpm2":
            if request.get("cfg") is not None:
                kwargs["cfg_value"] = float(request["cfg"])
            if request.get("steps") is not None:
                kwargs["inference_timesteps"] = int(request["steps"])
            if request.get("style"):
                kwargs["instruct"] = str(request["style"])
        mx.random.seed(int(request.get("seed", SEED)))
        chunks = []
        for result in self.model.generate(text=text, **kwargs):
            chunks.append(np.asarray(result.audio, dtype=np.float32).reshape(-1))
            if seconds is not None and sum(map(len, chunks)) >= seconds * self.sample_rate:
                break
        if not chunks:
            raise RuntimeError(f"{self.family} produced no audio")
        return np.concatenate(chunks), self.sample_rate


class KittenVoice:
    """KittenTTS 2 mini on the CPU: a preset voice, or one of Fire's own voices blended from the presets. Each voice is
    made in one language (``voice_lang``); a chat in another language Kitten speaks (``lang``) is read with that
    language's phonemes in the voice's own style, so the voice speaks it with its accent, as the voice picker promises.

    A blend: the presets' style packs (float32, one row per input length) mixed row by row by ``weights``, then pulled
    toward the mean pack of every voice in the language by ``pull`` (less theatrical), installed beside the presets
    under its own key, once. ``speed`` is Kitten's own speed input; ``gain_db`` levels the voice (to -23 LUFS on the
    authoring lines), never past -0.1 dBFS."""

    GAP_S = 0.15
    PEAK = 0.99

    def __init__(self, model: Any) -> None:
        self.model = model
        self.sample_rate = int(getattr(model, "sample_rate", 24_000))
        self._blends: set[str] = set()

    def blend_key(self, own: str, blend: dict) -> str:
        import numpy as np

        key = "fire:" + json.dumps([own, list(blend["bases"]), list(blend["weights"]), blend.get("pull") or 0])
        if key not in self._blends:
            weights = np.asarray(blend["weights"], dtype=np.float64)
            weights = weights / weights.sum()
            mix = sum(w * self.model._pack(own, b).astype(np.float64) for b, w in zip(blend["bases"], weights))
            pull = float(blend.get("pull") or 0.0)
            if pull:
                every = [v["key"] for v in self.model.config["voices"][own]]
                mean = np.mean([self.model._pack(own, k).astype(np.float64) for k in every], axis=0)
                mix = (1.0 - pull) * mix + pull * mean
            self.model._packs[self.model.config["languages"][own]["voices"]][key] = mix.astype(np.float32)
            self._blends.add(key)
        return key

    def _speak(self, text: str, lang: str, own: str, key: str, speed: float):
        import numpy as np

        pieces, gap = [], np.zeros(int(self.GAP_S * self.sample_rate), dtype=np.float32)
        for i, phonemes in enumerate(self.model.frontend(text, lang)[0]):
            pieces += [self.model._chunk(own, key, phonemes, speed, keep_start=(i == 0)), gap]
        return np.concatenate(pieces[:-1]).astype(np.float32) if pieces else np.zeros(0, dtype=np.float32)

    def level(self, samples, gain_db: float):
        import numpy as np

        out = np.asarray(samples, dtype=np.float32) * np.float32(10 ** (gain_db / 20))
        peak = float(np.max(np.abs(out))) if out.size else 0.0
        if peak > self.PEAK:
            out *= np.float32(self.PEAK / peak)
        return out

    def warm_languages(self, languages, request: dict) -> None:
        """Each language spoken once in the warm voice: its G2P (espeak's voice, misaki's lexicon) and the voice's
        style are loaded before the worker says it is ready."""
        for lang in languages:
            if lang in getattr(self.model, "languages", ()):
                self.render({**request, "text": "Ok.", "lang": lang})

    def render(self, request: dict):
        import numpy as np

        text = str(request["text"])
        voice = request.get("voice") or None
        own = request.get("voice_lang") or request.get("lang") or None
        lang = request.get("lang") or own
        blend = request.get("blend")
        if blend and own:
            spoken = lang if lang in getattr(self.model, "languages", ()) else own
            audio = self._speak(text, spoken, own, self.blend_key(own, blend), float(request.get("speed") or 1.0))
            return self.level(audio, float(request.get("gain_db") or 0.0)), self.sample_rate
        if voice and own and lang != own and lang in getattr(self.model, "languages", ()):
            try:
                _, key = self.model.resolve_voice(voice, own)
                pieces, gap = [], np.zeros(int(self.GAP_S * self.sample_rate), dtype=np.float32)
                for i, phonemes in enumerate(self.model.frontend(text, lang)[0]):
                    pieces += [self.model._chunk(own, key, phonemes, 1.0, keep_start=(i == 0)), gap]
                if pieces:
                    return np.concatenate(pieces[:-1]).astype(np.float32), self.sample_rate
            except (AttributeError, TypeError):
                pass  # another kittenml: the voice speaks its own language's reading
        audio = self.model.generate(text, voice=voice, language=own)
        return np.asarray(audio, dtype=np.float32).reshape(-1), self.sample_rate


def load(family: str, model: str):
    """The family's voice, loaded from ``model`` (a folder, or a repo id the cache holds)."""
    if family in ("voxcpm2", "fish"):
        from worker_platform import mlx_runtimes
        if not mlx_runtimes():
            from desktop_speech import Fish, Vox
            return Vox(model) if family == "voxcpm2" else Fish(model)
        cap_mlx(family)
        from mlx_audio.tts.utils import load_model

        return MlxVoice(family, load_model(model))
    if family == "kitten":
        import importlib.util

        from espeak_data import fit_windows, own_temp

        own_temp()
        fit_windows()  # before kittenml: a non-ASCII profile folder made espeak exit this worker (Windows)
        if importlib.util.find_spec("torch") is None:
            # The box's lock leaves torch out (595 MB, there only for the English fallback G2P's tiny BART).
            import kitten_np_g2p

            kitten_np_g2p.install()
        from fire_engine import speech_engines
        from fire_engine.speech_rules import given
        from kittenml import KittenTTS

        speech_engines.numpy(given("sums"))
        speech_engines.onnxruntime_inside(given("kitten"))
        return KittenVoice(KittenTTS(model))
    raise ValueError(f"unknown voice family {family!r}")


def serve(*, family: str | None = None, model: str | None = None, loader: Callable[[str, str], Any] | None = None,
          warm: dict | None = None, stdin: TextIO | None = None, stdout: TextIO | None = None) -> int:
    family = family or FAMILY
    model = model or MODEL
    stdin = stdin or sys.stdin
    stdout = stdout or sys.stdout
    started = time.monotonic()
    with contextlib.redirect_stdout(sys.stderr):
        voice = (loader or load)(family, model)
        # Before "ready": one short render, so the kernels (or Kitten's language) are warm before the first phrase.
        if warm is None:
            raw = os.environ.get("FIRE_TTS_WARM", "")
            warm = json.loads(raw) if raw else None
        if warm:
            languages = warm.get("warm_languages") or ()
            request = {k: v for k, v in warm.items() if k != "warm_languages"}
            voice.render({"text": WARM_TEXT, **request})
            if languages and hasattr(voice, "warm_languages"):
                voice.warm_languages(languages, request)
    _emit({"event": "ready", "model": model, "family": family, "load_s": round(time.monotonic() - started, 2)}, stdout)

    import numpy as np

    for line in stdin:
        request_id = ""
        try:
            request = json.loads(line)
            request_id = str(request.get("id") or "")
            began = time.monotonic()
            with contextlib.redirect_stdout(sys.stderr), during("answer"):
                samples, sample_rate = voice.render(request)
            np.save(str(request["out"]), samples)
            _emit({"id": request_id, "samples": int(samples.shape[0]), "sample_rate": sample_rate,
                   "render_s": round(time.monotonic() - began, 3)}, stdout)
        except Exception as exc:
            _emit({"id": request_id, "error": str(exc) or type(exc).__name__}, stdout)
    return 0


if __name__ == "__main__":
    raise SystemExit(serve())
