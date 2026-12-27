"""Speech stack seam.

Both stacks share capture, VAD, end-of-utterance, segmentation and the voice-ID
gate (the lifted SpeechDetector, built from the stack's Fire recipe); a stack
differs only in how it hears (STT) and how it speaks (TTS), as in Fire
(voice/speech_pipelines.py). Text processors (Fire's polish) belong to the
recipe and run in the pipeline, not in the stack.
"""

from __future__ import annotations

from typing import Awaitable, Callable, Protocol

import numpy as np

#: What the person reads when part of a conversation fails (``pipeline_fault``'s ``detail``); the log has the reason.
SOUND_LOST = "Some sound was lost"
NOT_HEARD = "Didn’t catch that"
NOT_SPOKEN = "Couldn’t speak this reply"

SendJson = Callable[[dict], Awaitable[bool]]
SendMedia = Callable[[bytes, str, int], Awaitable[bool]]


class StackSession(Protocol):
    #: True: speak each phrase as the turn's text releases it (local Kokoro);
    #: False: speak the turn's whole answer once, at turn end (Realtime).
    phrase_streaming: bool

    async def transcribe(self, audio: np.ndarray, sample_rate: int, language: str | None = None) -> str:
        """One VAD segment -> text. Raises on failure (the pipeline emits pipeline_fault stt).

        ``language``: the chat's language, named only when it is not English (the voice picker)."""

    async def speak(
        self,
        text: str,
        *,
        generation: int,
        send_media: SendMedia,
        cancelled: Callable[[], bool],
        voice_id: str | None = None,
        language: str | None = None,
    ) -> bool:
        """Render and transmit one phrase under ``generation``. True when media went out.

        ``voice_id``: this chat's chosen voice (Kokoro stacks); None speaks the default voice. ``language``: the
        chat's language, named only when it is not English; a voice from another language speaks it with its accent."""

    async def cancel_speech(self) -> None:
        """Fire: speech_adapter.cancel() on stop target=playback."""

    async def close(self) -> None: ...


class SpeechStack(Protocol):
    id: str  # Fire's pipeline id (== fire_recipe)
    label: str
    description: str
    fire_recipe: str

    def availability(self) -> tuple[bool, str | None]:
        """(False, reason) -> listed unavailable; never silently replaced by another stack."""

    async def open_session(self, *, send_json: SendJson, resources) -> StackSession: ...
