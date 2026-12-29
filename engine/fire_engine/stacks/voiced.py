"""Any ears with any voice: a box made of one set of ears and one of the new
voice engines (VoxCPM2, KittenTTS 2 mini, Fish Audio Drama 3; ``fire_engine.voice_engines``).

``VoicedStack`` takes an ears stack as it is (its Fire recipe, its warm worker, its availability) and an engine; its
session is the ears' own session with only the speaking swapped, as the Chatterbox box swaps Kokoro. One stack per pair,
``<engine>_<ears>_pvad`` (``voice_engines.pair_id``), generated in ``stacks/__init__.py`` for every ears there, so Voice
settings picks ears and voice apart (``chat_speech.BOXES``) with nothing else to write per pair.

Speaking is the Chatterbox box's path (``stacks/chatterbox.py``), for any engine: the voice id names its engine, which
renders the phrase whole through the engine's ``speech_renders`` (a phrase Replay is rendering, or rendered just now, is
not rendered twice), encoded by Fire's one Opus encoder and sent as Kokoro's phrases are. A phrase in a Kokoro voice
(first spoken before the switch) is spoken by the ears' session, in Kokoro.
"""

from __future__ import annotations

import logging
import time

from fire_engine import voice_engines
from fire_engine.speech_numbers import note_spoken
from fire_engine.stacks.base import NOT_SPOKEN

logger = logging.getLogger(__name__)


class VoicedSession:
    """An ears session (``NewestAsrSession``) with one of the new engines speaking."""

    phrase_streaming = True

    def __init__(self, inner, *, engine: str, send_json, resources) -> None:
        self._inner = inner
        self._engine = engine
        self._send_json = send_json
        self._resources = resources

    def __getattr__(self, name):
        return getattr(self._inner, name)

    def phrase_stream(self):
        """The turn speaker cuts a reply into this engine's pieces (VoxCPM2: Fire's phrases joined)."""
        return voice_engines.ENGINES[self._engine].phrase_stream()

    async def transcribe(self, audio, sample_rate: int, language: str | None = None) -> str:
        if language:
            return await self._inner.transcribe(audio, sample_rate, language)
        return await self._inner.transcribe(audio, sample_rate)

    async def speak(self, text, *, generation, send_media, cancelled, voice_id=None, language=None) -> bool:
        engine = voice_engines.ENGINES[self._engine]
        voice = engine.resolve(voice_id)
        if not voice or voice_engines.engine_of(voice) != engine.id:
            extra = {"language": language} if language else {}
            return await self._inner.speak(text, generation=generation, send_media=send_media, cancelled=cancelled,
                                           voice_id=voice or None, **extra)
        from voice.speaker import SPEECH_MIME

        from fire_engine.speech_text import prepare

        text = prepare(text, language)
        if not text:
            return False
        from fire_engine.speech_renders import renders_for

        async def render():
            return await engine.render_bytes(self._resources, text, voice, language=language)

        try:
            tts_start = time.monotonic()
            encoded = await renders_for(self._resources).render(voice, text, render)
            tts_latency = time.monotonic() - tts_start
            if encoded is None:
                detail = f"{engine.label} returned no audio; response was text-only"
                await self._send_json({"event": "pipeline_fault", "stage": "tts", "detail": NOT_SPOKEN, "recoverable": True})
                logger.warning("voice pipeline_fault stage=tts detail=%s", detail)
                return False
            note_spoken(tts_latency, engine.id, len(text))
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

    async def cancel_speech(self) -> None:
        return await self._inner.cancel_speech()  # phrases render whole; the generation watermark is the stop

    async def close(self) -> None:
        return await self._inner.close()


class VoicedStack:
    """One set of ears (a served ears stack, as it is) and one new voice engine."""

    def __init__(self, ears, engine: str, *, ears_name: str) -> None:
        voice = voice_engines.ENGINES[engine]
        self.ears = ears
        #: Which per-chat voice store and catalog the voice picker uses for this box.
        self.voice_engine = engine
        self.id = voice_engines.pair_id(engine, ears_name)
        self.label = f"{ears.label.split(' + ')[0]} + {voice.label}"
        self.description = f"{ears.description} · {voice.description}"
        self.fire_recipe = ears.fire_recipe
        #: Listed: Fire's preference drops a box /api/speech-pipelines doesn't list.
        self.listed = True

    def availability(self, *, voice: bool = True) -> tuple[bool, str | None]:
        """``voice=False``: only whether the ears are installed (Voice settings asks it apart from the voice)."""
        ok, reason = self.ears.availability(voice=False)
        if not ok or not voice:
            return ok, reason
        return voice_engines.ENGINES[self.voice_engine].availability()

    def catalog_row(self, fire_row: dict) -> dict:
        row = self.ears.catalog_row(fire_row) if hasattr(self.ears, "catalog_row") else dict(fire_row)
        return {**row, "id": self.id, "label": self.label, "description": self.description}

    async def open_session(self, *, send_json, resources) -> VoicedSession:
        inner = await self.ears.open_session(send_json=send_json, resources=resources)
        engine = voice_engines.ENGINES[self.voice_engine]
        if engine.heavy:
            voice_engines.make_room(resources, engine.id)
        engine.warm(resources)
        return VoicedSession(inner, engine=self.voice_engine, send_json=send_json, resources=resources)


def pairs(stacks: dict, ears_boxes: dict[str, str]) -> dict:
    """Every set of ears in ``ears_boxes`` (ears -> its Kokoro box, ``chat_speech.EARS_BOX``) with each new engine."""
    out = {}
    for engine in voice_engines.NEW:
        for ears_name, box in ears_boxes.items():
            ears = stacks.get(box)
            if ears is not None:
                stack = VoicedStack(ears, engine, ears_name=ears_name)
                out[stack.id] = stack
    return out
