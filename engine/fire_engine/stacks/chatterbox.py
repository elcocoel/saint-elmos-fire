"""The Chatterbox voice box: ``parakeet_unified_pvad`` ("Parakeet (newest) + pVAD",
the recogniser under test) with only the voice swapped, Kokoro for Chatterbox Multilingual V3.

Everything but the voice is that pipeline's: the default's Fire recipe (capture, Silero VAD, Smart
Turn, ordered segments, faithful pVAD voice ID, no text cleanup, phrase streaming) hearing through
Parakeet Unified's warm sibling, the very same worker (one per engine, ``Resources.sibling``), so
switching between the two boxes loads nothing twice. Speaking goes through ``fire_engine.chatterbox``:
the chat's Chatterbox voice (``ChatterboxVoices``), rendered whole per phrase in its own process
(mlx-audio's Chatterbox does not stream), encoded by Fire's one Opus encoder, and sent as Kokoro's
phrases are. A phrase replayed in a Kokoro voice (first spoken before the switch) is spoken in Kokoro.
The render goes through the engine's ``speech_renders``: a phrase Replay is rendering, or
rendered just now, is not rendered twice.

The voice picker: the chat's voice picks the engine and its language picks the ears (``fire_engine.chat_speech.pipeline_for``).
A chat in another language than English names it to Chatterbox, so a voice from another language speaks it with its accent.

v1's ears: Chatterbox on Nemotron Unified (``chatterbox_unified_pvad``) and on Whisper
(``chatterbox_whisper_pvad``), both listed: the first run's set on a Mac it fits (16 GB and up).
"""

from __future__ import annotations

import asyncio
import logging
import time
from functools import partial

from fire_engine import chatterbox
from fire_engine.speech_numbers import note_spoken
from fire_engine.stacks.base import NOT_SPOKEN
from fire_engine.stacks.newest_asr import (
    PARAKEET_UNIFIED,
    UNIFIED,
    WHISPER,
    NewestAsrSession,
    NewestAsrStack,
)

logger = logging.getLogger(__name__)

PIPELINE_ID = "chatterbox_parakeet_pvad"
LABEL = "Parakeet (newest) + Chatterbox"
DESCRIPTION = "Parakeet Unified EN 0.6B with continuous enrolled-speaker pVAD · Chatterbox Multilingual V3 voice"
#: v1's ears with Chatterbox speaking: Nemotron Unified's, and Whisper's.
UNIFIED_ID = "chatterbox_unified_pvad"
WHISPER_ID = "chatterbox_whisper_pvad"


class ChatterboxSpeaking:
    """Speaking in Chatterbox, on any session whose ears are Fire's recipe's."""

    _tts: chatterbox.ChatterboxTTS

    async def speak(self, text, *, generation, send_media, cancelled, voice_id=None, language=None) -> bool:
        voice = chatterbox.resolve(voice_id)
        if not chatterbox.is_chatterbox(voice):
            extra = {"language": language} if language else {}
            return await super().speak(text, generation=generation, send_media=send_media, cancelled=cancelled,
                                       voice_id=voice, **extra)
        from voice.speaker import SPEECH_MIME

        from fire_engine.speech_text import prepare

        text = prepare(text, language)
        if not text:
            return False
        from fire_engine.speech_renders import renders_for

        lang = language if language in chatterbox.LANGUAGES else chatterbox.voice_language(voice)

        async def render():
            return await asyncio.get_running_loop().run_in_executor(
                None, partial(self._tts.render_bytes, text, voice, lang))

        try:
            tts_start = time.monotonic()
            encoded = await renders_for(self._resources).render(voice, text, render)
            tts_latency = time.monotonic() - tts_start
            if encoded is None:
                detail = "Chatterbox returned no audio; response was text-only"
                await self._send_json({"event": "pipeline_fault", "stage": "tts", "detail": NOT_SPOKEN, "recoverable": True})
                logger.warning("voice pipeline_fault stage=tts detail=%s", detail)
                return False
            note_spoken(tts_latency, "chatterbox", len(text))
            await self._send_json({"event": "metrics", "metrics": {"tts": {"latency": tts_latency}}})
            if cancelled():
                logger.info("voice speech withheld generation=%d reason=cancelled", generation)
                return False
            sent = await send_media(encoded, SPEECH_MIME, generation)
            logger.info("TTS sent (%d bytes, %.2fs render, %s, %d chars) generation=%d",
                        len(encoded), tts_latency, voice, len(text), generation)
            return sent
        except Exception:
            logger.exception("TTS failed")
            try:
                await self._send_json({"event": "pipeline_fault", "stage": "tts", "detail": NOT_SPOKEN, "recoverable": True})
            except Exception:
                pass
            return False


class ChatterboxSession(ChatterboxSpeaking, NewestAsrSession):
    """A newest-ASR recogniser hearing, Chatterbox speaking."""

    def __init__(self, *, send_json, resources, transcriber, label: str, tts: chatterbox.ChatterboxTTS,
                 told: bool = False, guard=None) -> None:
        super().__init__(send_json=send_json, resources=resources, transcriber=transcriber, label=label, told=told,
                         guard=guard)
        self._tts = tts


def _warm_chatterbox(resources) -> chatterbox.ChatterboxTTS:
    tts = chatterbox.tts_for(resources)
    warm_status = getattr(resources, "warm_status", None)
    from fire_engine.voice_engines import look_for_damage

    def note(status: str) -> None:
        if warm_status is not None:
            warm_status[chatterbox.SIBLING_KEY] = status
        look_for_damage("chatterbox", status)

    tts.warm_in_background(on_status=note)
    return tts


class ChatterboxStack(NewestAsrStack):
    """A newest-ASR recogniser hearing, Chatterbox speaking. As listed (right after Parakeet (newest)): Parakeet
    (newest); also on the other ears (``listed=False`` where Voice settings does not list it)."""

    #: Which per-chat voice store and catalog the page's voice picker uses for this pipeline.
    voice_engine = "chatterbox"

    def __init__(self, asr=PARAKEET_UNIFIED, *, id: str = PIPELINE_ID, label: str = LABEL,
                 description: str = DESCRIPTION, listed: bool = True) -> None:
        super().__init__(asr)
        self.id = id
        self.label = label
        self.description = description
        #: False: served, but not one of the boxes Voice settings lists (the picker derives it).
        self.listed = listed

    def availability(self) -> tuple[bool, str | None]:
        ok, reason = super().availability()
        if not ok:
            return ok, reason
        return chatterbox.availability()

    async def open_session(self, *, send_json, resources) -> ChatterboxSession:
        # The same worker as the recogniser's own Kokoro box (keyed by that pipeline's id).
        transcriber = resources.sibling(self.asr.id, self.make_transcriber)
        resources.warm_sibling(self.asr.id)
        tts = _warm_chatterbox(resources)
        return ChatterboxSession(send_json=send_json, resources=resources, transcriber=transcriber,
                                 label=self.label, tts=tts, told=self.asr.told_language,
                                 guard=self.guard_for(resources))


def chatterbox_on_unified() -> ChatterboxStack:
    return ChatterboxStack(
        UNIFIED, id=UNIFIED_ID, label="Nemotron Unified + Chatterbox",
        description="Nemotron Unified ASR 0.6B (8-bit), told the chat's language, with continuous enrolled-speaker pVAD · "
                    "Chatterbox Multilingual V3 voice",
    )


def chatterbox_on_whisper() -> ChatterboxStack:
    return ChatterboxStack(
        WHISPER, id=WHISPER_ID, label="Whisper + Chatterbox",
        description="Whisper large-v3-turbo, told the chat's language, with continuous enrolled-speaker pVAD · "
                    "Chatterbox Multilingual V3 voice",
    )
