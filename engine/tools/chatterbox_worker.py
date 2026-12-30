#!/usr/bin/env python3
"""Fire host worker (Chatterbox voice box): Chatterbox Multilingual V3 (Resemble AI,
MLX port ``mlx-community/chatterbox-multilingual-v3``) speaking in a cloned reference voice, run by
``.venv-asr-latest`` (repo root) (mlx-audio 0.6.5), so the server venv (Kokoro, mlx-audio 0.4.1)
and the default pipeline stay as they are. Started by ``fire_engine/chatterbox.py`` only when the
Chatterbox pipeline (or a Chatterbox voice's sample or replay) is used.

Protocol, the JSON-lines shape of the ASR workers (``mlx_asr_worker.py``): one
``{"event": "ready", "model", "load_s"}`` line once the model is loaded and warmed, then for each
request line ``{"id", "text", "ref", "lang", "out"}`` one ``{"id", "samples", "sample_rate",
"render_s"}`` line (the float32 PCM is written to ``out`` with ``numpy.save``) or one
``{"id", "error"}`` line. ``ref`` is the reference recording (WAV) whose voice is cloned; its
conditioning is computed once per file and kept until the file changes (a voice re-made under the same
name is conditioned on again). Library notices go to stderr.

Settings: Chatterbox's reference defaults (exaggeration 0.5, cfg_weight 0.5, temperature 0.8);
mlx-audio's port defaults for the rest. ``max_new_tokens`` is bounded by the text's length
(speech tokens run at 25 per second), so a phrase that goes astray stops in seconds, not 40.
"""

from __future__ import annotations

import contextlib
import json
import math
import os
import sys
import time
from typing import Any, Callable, TextIO

from worker_platform import during

MODEL = os.environ.get("FIRE_CHATTERBOX_MODEL", "mlx-community/chatterbox-multilingual-v3")
#: MLX's own allocation cap for this process (GB); past it MLX waits, then raises (the request fails).
MEMORY_LIMIT_GB = float(os.environ.get("FIRE_CHATTERBOX_MEMORY_GB", "10"))
#: MLX's buffer cache, capped (GB). Uncapped, Chatterbox's footprint grows to 8 GB; capped at 0.5 GB it peaks at 5.5 GB
#: and renders as fast, so a 16 GB Mac fits.
CACHE_GB_DEFAULT = 0.5


def cap_cache() -> None:
    """Cap this process's MLX buffer cache (``FIRE_MLX_CACHE_GB`` overrides)."""
    import mlx.core as mx

    mx.set_cache_limit(int(float(os.environ.get("FIRE_MLX_CACHE_GB") or CACHE_GB_DEFAULT) * 1024**3))

EXAGGERATION = 0.5
CFG_WEIGHT = 0.5
TEMPERATURE = 0.8
WARM_TEXT = "Ready when you are."


def max_tokens_for(text: str) -> int:
    """About 4 speech tokens (0.16 s) per character, plus 6 s of slack, never past 40 s."""
    return min(1000, 150 + 4 * len(text))


def limit_for(text: str, max_seconds: float | None) -> int:
    """The most speech tokens to make for this text: never more than what is kept of it (``max_seconds``)."""
    limit = max_tokens_for(text)
    return limit if max_seconds is None else min(limit, max(1, math.ceil(max_seconds * 25)))


def _emit(payload: dict, out: TextIO) -> None:
    print(json.dumps(payload, ensure_ascii=False, separators=(",", ":")), file=out, flush=True)


class Voice:
    """The model plus the conditioning of each reference recording it has been asked for, as the file is now."""

    def __init__(self, model: Any) -> None:
        self.model = model
        self._conds: dict[str, tuple[Any, Any]] = {}  # ref -> (the file's stamp, its conditioning)

    @staticmethod
    def _stamp(ref: str):
        try:
            stat = os.stat(ref)
        except OSError:
            return None
        return stat.st_mtime_ns, stat.st_size

    def conds(self, ref: str):
        stamp = self._stamp(ref)
        found = self._conds.get(ref)
        if found is None or found[0] != stamp:
            # A new take under the same name replaces the old one's conditioning (not kept beside it).
            found = (stamp, self.model.prepare_conditionals(ref, None, exaggeration=EXAGGERATION))
            self._conds[ref] = found
        return found[1]

    def render(self, text: str, ref: str, lang: str = "en", max_seconds: float | None = None):
        import numpy as np

        result = None
        for result in self.model.generate(
            text,
            conds=self.conds(ref),
            exaggeration=EXAGGERATION,
            cfg_weight=CFG_WEIGHT,
            temperature=TEMPERATURE,
            max_new_tokens=limit_for(text, max_seconds),
            lang_code=lang or "en",
            verbose=False,
        ):
            pass
        if result is None:
            raise RuntimeError("Chatterbox produced no audio")
        # np.asarray evaluates an MLX array (and copies it to the CPU).
        return np.asarray(result.audio, dtype=np.float32).reshape(-1), int(result.sample_rate)


def serve(
    *,
    voice: Callable[[], Any] | None = None,
    loader: Callable[[str], Any] | None = None,
    warm_ref: str | None = None,
    stdin: TextIO | None = None,
    stdout: TextIO | None = None,
) -> int:
    stdin = stdin or sys.stdin
    stdout = stdout or sys.stdout
    started = time.monotonic()
    with contextlib.redirect_stdout(sys.stderr):
        from worker_platform import mlx_runtimes
        if voice is not None:  # another engine's (chatterbox_worker_graphics.py)
            voice = voice()
        elif not mlx_runtimes() and loader is None:
            from desktop_speech import Chatterbox
            voice = Chatterbox()
        elif loader is None:
            import mlx.core as mx
            from mlx_audio.tts.utils import load_model as loader

            mx.set_memory_limit(int(MEMORY_LIMIT_GB * 1024**3))
            cap_cache()
            voice = Voice(loader(MODEL))
        else:
            voice = Voice(loader(MODEL))
        # Before "ready": one short render, so MLX has compiled its kernels before the first phrase.
        warm_ref = warm_ref or os.environ.get("FIRE_CHATTERBOX_WARM_REF", "")
        if warm_ref:
            voice.render(WARM_TEXT, warm_ref)
    _emit({"event": "ready", "model": MODEL, "load_s": round(time.monotonic() - started, 2)}, stdout)

    import numpy as np

    for line in stdin:
        request_id = ""
        try:
            request = json.loads(line)
            request_id = str(request.get("id") or "")
            began = time.monotonic()
            with contextlib.redirect_stdout(sys.stderr), during("answer"):
                samples, sample_rate = voice.render(str(request["text"]), str(request["ref"]), str(request.get("lang") or "en"),
                                                    max_seconds=request.get("max_seconds"))
            np.save(str(request["out"]), samples)
            _emit({"id": request_id, "samples": int(samples.shape[0]), "sample_rate": sample_rate,
                   "render_s": round(time.monotonic() - began, 3)}, stdout)
        except Exception as exc:
            _emit({"id": request_id, "error": str(exc) or type(exc).__name__}, stdout)
    return 0


if __name__ == "__main__":
    raise SystemExit(serve())
