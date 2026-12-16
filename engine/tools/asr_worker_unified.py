#!/usr/bin/env python3
"""Fire host worker entry: NVIDIA Nemotron Unified ASR 0.6B, mlx-community's 8-bit port, v1's
default ears. Loaded by mlx-audio 0.6.5 through its nemotron_asr module (the one
Parakeet (newest) uses) from the local Hugging Face cache, as its voice box's self-check loads it. Offline
(whole-segment) decoding; the stack names the chat's language on every turn, English included (the card advises it).
Before it says ready it hears quiet noise at two lengths, as the matrix's runs did, so the first real turn doesn't pay
MLX's kernel compiles."""

from mlx_asr_worker import serve

MODEL = "mlx-community/nemotron-labs-unified-asr-0.6b-8bit"

if __name__ == "__main__":
    from worker_platform import mlx_runtimes
    if not mlx_runtimes():
        from desktop_speech import asr
        raise SystemExit(asr("unified"))
    raise SystemExit(serve(MODEL, warmup_seconds=(1, 4)))
