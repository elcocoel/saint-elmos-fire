#!/usr/bin/env python3
"""Fire host worker: a JSON-lines protocol for any ``mlx_audio.stt`` model, run by
``.venv-asr-latest`` (repo root) (mlx-audio 0.6.5).

Protocol, as Fire's worker: one ``{"event": "ready", "model": ...}`` line once the
model is loaded, then for each request line ``{"id", "audio_path", "language"}`` one
``{"id", "text"}`` or ``{"id", "error"}`` line. Library notices go to stderr.

Each model has its own entry file (``asr_worker_*.py``) naming the model and its
generate options, because the sibling client starts ``[python, worker]`` with no
arguments (voice/nemotron_sibling.py).
"""

from __future__ import annotations

import contextlib
import json
import os
import random
import struct
import sys
import tempfile
import wave
from typing import Any, Callable, TextIO

from worker_platform import during


#: MLX's buffer cache, capped (GB). Uncapped it keeps freed buffers for reuse and the footprint grows far past what the
#: model needs (the recogniser matrix: Chatterbox to 8 GB, VoxCPM2 to 11 GB); capped at 0.5 GB nothing got slower.
CACHE_GB_DEFAULT = 0.5


def cap_cache() -> None:
    """Cap this process's MLX buffer cache (``FIRE_MLX_CACHE_GB`` overrides), so a 16 GB Mac fits."""
    import mlx.core as mx

    mx.set_cache_limit(int(float(os.environ.get("FIRE_MLX_CACHE_GB") or CACHE_GB_DEFAULT) * 1024**3))


def _emit(payload: dict, out: TextIO) -> None:
    print(json.dumps(payload, ensure_ascii=False, separators=(",", ":")), file=out, flush=True)


def _quiet_noise_wav(seconds: float, sample_rate: int = 16_000) -> str:
    """A temporary 16 kHz mono WAV of very quiet noise (stdlib only)."""
    rng = random.Random(seconds)
    frames = b"".join(struct.pack("<h", int(rng.gauss(0, 100))) for _ in range(int(seconds * sample_rate)))
    handle, path = tempfile.mkstemp(suffix=".wav")
    os.close(handle)
    with wave.open(path, "wb") as out:
        out.setnchannels(1)
        out.setsampwidth(2)
        out.setframerate(sample_rate)
        out.writeframes(frames)
    return path


def serve(
    model_ref: str,
    *,
    load_kwargs: dict[str, Any] | None = None,
    generate_kwargs: dict[str, Any] | None = None,
    warmup_seconds: tuple[float, ...] = (),
    text_of: Callable[[Any], str] | None = None,
    loader: Callable[..., Any] | None = None,
    stdin: TextIO | None = None,
    stdout: TextIO | None = None,
) -> int:
    stdin = stdin or sys.stdin
    stdout = stdout or sys.stdout
    if loader is None:
        cap_cache()
        from mlx_audio.stt import load as loader
    with contextlib.redirect_stdout(sys.stderr):
        model = loader(model_ref, **(load_kwargs or {}))
        # Before "ready": a few lengths of quiet noise, so MLX has compiled its kernels for
        # utterance-sized inputs before the first real one (a large model pays seconds otherwise).
        for seconds in warmup_seconds:
            path = _quiet_noise_wav(seconds)
            try:
                model.generate(path, **(generate_kwargs or {}))
            finally:
                os.unlink(path)
    _emit({"event": "ready", "model": model_ref}, stdout)

    for line in stdin:
        request_id = ""
        try:
            request = json.loads(line)
            request_id = str(request.get("id") or "")
            kwargs = dict(generate_kwargs or {})
            if request.get("language"):
                kwargs["language"] = request["language"]
            with contextlib.redirect_stdout(sys.stderr), during("listen"):
                result = model.generate(str(request["audio_path"]), **kwargs)
            # ``text_of``: what the entry keeps of the result (Whisper's no-speech guard); else the model's text.
            text = text_of(result) if text_of is not None else str(result.text or "")
            _emit({"id": request_id, "text": text.strip()}, stdout)
        except Exception as exc:
            _emit({"id": request_id, "error": str(exc) or type(exc).__name__}, stdout)
    return 0
