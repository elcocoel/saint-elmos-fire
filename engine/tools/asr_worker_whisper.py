#!/usr/bin/env python3
"""Fire host worker entry: Whisper large-v3-turbo, mlx-community's 8-bit conversion (864 MB; it scores as the fp16
does), v1's ears for Swedish, Danish, Norwegian, Malay and every language Nemotron
Unified doesn't hear. Loaded by mlx-audio 0.6.5 from the local Hugging Face cache, as its voice box's self-check loads
it. Whisper suits whole segments, which is what the pVAD stack hands it; the stack names the chat's language on every
turn (Whisper takes ``no`` and ``ms`` as Fire sends them). Before it says ready it hears quiet noise at two lengths, as
the matrix's runs did, so the first real turn doesn't pay MLX's kernel compiles.

``heard`` drops a segment whose own no-speech score is over Whisper's default line (0.6). On turbo that score is about
0 on everything, so the guard that matters is the stack's: Nemotron Unified hears the same audio, and Whisper's words
are dropped when it hears no speech (fire_engine/stacks/newest_asr.py). The score still counts for a checkpoint where it
works (full large-v3: speech 0.31 at most, noise 0.76 and up, on the matrix's clips)."""

from mlx_asr_worker import serve

MODEL = "mlx-community/whisper-large-v3-turbo-asr-8bit"
#: A segment whose own no-speech score is over this was no speech (Whisper's own default line).
NO_SPEECH_MAX = 0.6


def heard(result) -> str:
    """What Whisper heard, without the segments its own no-speech score calls no speech."""
    segments = getattr(result, "segments", None)
    if segments is None:
        return str(getattr(result, "text", "") or "").strip()
    return "".join(str(s.get("text") or "") for s in segments
                   if float(s.get("no_speech_prob") or 0.0) <= NO_SPEECH_MAX).strip()


if __name__ == "__main__":
    from worker_platform import mlx_runtimes
    if not mlx_runtimes():
        from desktop_speech import asr
        raise SystemExit(asr("whisper"))
    raise SystemExit(serve(MODEL, text_of=heard, warmup_seconds=(1, 4)))
