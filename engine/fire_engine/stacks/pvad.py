"""The session every box shares: Fire's recipe, Kokoro speaking.

Each box's ears (stacks/newest_asr.py) supply ``transcribe``. speak: Fire's way without the
durable commit (sanitize -> render+encode under ``mlx_lock`` in an executor ->
``metrics.tts.latency`` -> withhold if cancelled -> send media). The render goes through the engine's
``speech_renders``: a phrase Replay is rendering, or rendered just now, is not rendered twice.
"""

from __future__ import annotations


import asyncio
import importlib.util
import logging
import os
import time

import numpy as np

from fire_engine.desktop_platform import mlx_runtimes
from fire_engine.resources import run_locked
from fire_engine.speech_numbers import note_spoken
from fire_engine.stacks.base import NOT_SPOKEN

logger = logging.getLogger(__name__)

#: Fire's own recipe row (voice/speech_pipelines.py, lifted): the capture, Silero VAD, Smart Turn, voice-ID and phrase
#: settings every box shares. Each box swaps only its transcription model (stacks/newest_asr.py).
FIRE_RECIPE = "nemotron_pvad_candidate"
#: MLX's buffer cache in the engine process, where Kokoro speaks (GB; ``FIRE_MLX_CACHE_GB`` overrides, as in the voice
#: workers, tools/chatterbox_worker.py and tools/mlx_asr_worker.py). Uncapped, the engine with Kokoro peaked at 3.9 GB;
#: capped at 0.5 GB, 3.4 GB, as fast (the recogniser matrix).
MLX_CACHE_GB_DEFAULT = 0.5
_cache_capped = False


def cap_mlx_cache() -> None:
    """Cap this process's MLX buffer cache, once (before the first phrase Kokoro renders)."""
    global _cache_capped
    if not mlx_runtimes() or _cache_capped:
        return
    import mlx.core as mx

    mx.set_cache_limit(int(float(os.environ.get("FIRE_MLX_CACHE_GB") or MLX_CACHE_GB_DEFAULT) * 1024**3))
    _cache_capped = True


class PvadSession:
    phrase_streaming = True
    #: Live words come from ``transcribe_live`` (the segment so far, heard again); no ears stream yet.
    streams = False

    def __init__(self, *, send_json, resources) -> None:
        self._send_json = send_json
        self._resources = resources

    async def transcribe(self, audio: np.ndarray, sample_rate: int, language: str | None = None) -> str:
        raise NotImplementedError("a box's ears supply transcribe (stacks/newest_asr.py)")

    async def transcribe_live(self, audio: np.ndarray, sample_rate: int, language: str | None = None) -> str | None:
        """The segment so far while the user speaks (display only), or None: these ears give no live words."""
        return None

    async def speak(self, text, *, generation, send_media, cancelled, voice_id=None, language=None) -> bool:
        from voice.speaker import (
            DEFAULT_VOICE_ID,
            SPEECH_MIME,
            resolve_voice_id,
        )

        from fire_engine.speech_text import prepare, render_kokoro_bytes

        text = prepare(text, language)
        if not text:
            return False
        # Fire: resolve_voice_id(_effective_render_voice_id(None, {}, None)) with no
        # override or instance voice = resolve_voice_id(DEFAULT_VOICE_ID) = af_heart.
        # Voice per chat: the chat's own voice replaces the default; unknown ids fall back, as in Fire. A voice the
        # roster doesn't ship (fire_engine.kokoro_roster: the five it leaves out) falls back too.
        from fire_engine.kokoro_roster import resolve as shipped_or_default

        voice_id = resolve_voice_id(shipped_or_default(voice_id) or DEFAULT_VOICE_ID)
        from fire_engine.speech_renders import renders_for

        # The voice picker: a chat in another language than the voice's speaks it with the voice's accent (Kokoro's
        # phonemizer for the chat's language); a voice recorded in the chat's language speaks as before.
        extra = {}
        if language:
            from fire_engine.chat_speech import kokoro_lang_code

            code = kokoro_lang_code(language, voice_id)
            if code:
                extra["lang_code"] = code

        async def render():
            def capped_render():
                try:
                    cap_mlx_cache()
                except Exception:  # an uncapped cache costs memory, never the phrase
                    logger.exception("capping MLX's buffer cache failed")
                return render_kokoro_bytes(text, voice_id=voice_id, **extra)

            return await run_locked(self._resources.mlx_lock, capped_render)

        try:
            tts_start = time.monotonic()
            encoded = await renders_for(self._resources).render(voice_id, text, render)
            tts_latency = time.monotonic() - tts_start
            if encoded is None:
                detail = "TTS render returned no audio; response was text-only"
                await self._send_json({"event": "pipeline_fault", "stage": "tts", "detail": NOT_SPOKEN, "recoverable": True})
                logger.warning("voice pipeline_fault stage=tts detail=%s", detail)
                return False
            note_spoken(tts_latency, "kokoro", len(text))
            await self._send_json({"event": "metrics", "metrics": {"tts": {"latency": tts_latency}}})
            if cancelled():
                logger.info("voice speech withheld generation=%d reason=cancelled", generation)
                return False
            sent = await send_media(encoded, SPEECH_MIME, generation)
            logger.info("TTS sent (%d bytes, %.2fs render) generation=%d", len(encoded), tts_latency, generation)
            return sent
        except Exception:
            logger.exception("TTS failed")
            try:
                await self._send_json({"event": "pipeline_fault", "stage": "tts", "detail": NOT_SPOKEN, "recoverable": True})
            except Exception:
                pass
            return False

    async def cancel_speech(self) -> None:
        return None  # Kokoro renders per phrase; the generation watermark is the stop

    async def close(self) -> None:
        return None
