#!/usr/bin/env python3
"""Fire host worker entry: NVIDIA Parakeet Unified EN 0.6B (April 2026), converted
from NVIDIA's .nemo with mlx-audio 0.6.5's own converter
(mlx_audio.stt.models.nemotron_asr.convert) into engine/models/, loaded by
mlx-audio 0.6.5 through its nemotron_asr module (the same FastConformer-RNNT port that runs
NVIDIA's unified Nemotron checkpoints). Offline (whole-segment) decoding, as the current
worker does. ``model_name_parts`` keeps mlx-audio from picking its TDT ``parakeet`` module
from the folder name; the converted config's own model_type is ``nemotron_asr``.
See tools/setup_asr_latest.sh for the conversion (and its one config fix)."""

import os
from pathlib import Path

from mlx_asr_worker import serve

MODELS = Path(os.environ.get("FIRE_MODELS") or Path(__file__).resolve().parents[1] / "models")
MODEL = str(MODELS.expanduser().resolve() / "parakeet-unified-en-0.6b-mlx")

if __name__ == "__main__":
    from worker_platform import mlx_runtimes
    if not mlx_runtimes():
        from desktop_speech import asr
        raise SystemExit(asr("parakeet"))
    raise SystemExit(serve(MODEL, load_kwargs={"model_name_parts": ["nemotron_asr"], "strict": True}))
