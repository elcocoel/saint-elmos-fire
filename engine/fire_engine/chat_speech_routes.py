"""The voice picker's routes (fire_engine/chat_speech.py; the page's chip, packages/composer-voice/src/ChatVoicePicker.tsx).

    GET  /api/chats/{id}/speech?pipeline=<base>   the chat's language and voice, its own picks, the default's,
                                                  the languages on offer and every voice
    POST /api/chats/{id}/speech?pipeline=<base>   {"scope": "chat" | "all", "language"?: code, "voice"?: id | null}

``pipeline`` is the box chosen in Voice settings (under "Advanced"): the base the chat's language and voice derive the
real box from. A pick applies from the next phrase; when it changes the ears or the engine of a voice socket that is
open on an affected chat (in any door), that socket's box is swapped in place (``relink``), with its capture and mutes.
"""

from __future__ import annotations

import logging

from fastapi import Request
from fastapi.responses import JSONResponse

from fire_engine.chat_speech import ChatSpeech, SpeechVoices, UnknownLanguage
from fire_engine.chat_voices import UnknownVoice
from fire_engine.lane import ChatNotAllowed

logger = logging.getLogger(__name__)


async def relink(voice, speech: ChatSpeech, resources) -> str | None:
    """Swap the door's live voice socket onto the box its chat now needs. Returns what happened, for the log."""
    from fire_engine.stacks import resolve_stack, voice_engine_of

    async with voice.lock:
        pipeline = voice.pipeline
        if pipeline is None or pipeline.enrolment_only:
            return None
        wanted = speech.effective(pipeline.conversation_id, voice.base).pipeline
        if wanted == pipeline.stack_id:
            return None
        stack = resolve_stack(wanted)
        if stack is None:
            return f"{wanted!r} is not served"
        available, reason = stack.availability()
        if not available:
            logger.info("voice picker: %s is unavailable (%s); the socket stays on %s", wanted, reason, pipeline.stack_id)
            return reason
        if stack.fire_recipe != getattr(getattr(pipeline, "_speech_pipeline", None), "id", None):
            return f"{wanted!r} needs a new socket"
        session = await stack.open_session(send_json=pipeline._send_json, resources=resources)
        await pipeline.swap_stack(stack, session)
        voice.engine = voice_engine_of(stack.id)
        if isinstance(pipeline.chat_voices, SpeechVoices):
            pipeline.chat_voices.engine = voice.engine
        logger.info("voice picker: chat %s now speaks on %s", pipeline.conversation_id, stack.id)
        return stack.id


def mount(app, *, lane, speech: ChatSpeech, voice, resources) -> None:
    # Voice settings' voice boxes (fire_engine/voice_boxes.py): GET /api/voice-boxes.
    from fire_engine import voice_boxes

    voice_boxes.mount(app)

    async def _relink() -> None:
        await relink(voice, speech, resources)

    speech.subscribe(_relink)

    def _refused(error: str, status: int = 400) -> JSONResponse:
        return JSONResponse({"ok": False, "error": error}, status_code=status)

    @app.get("/api/chats/{session_id}/speech")
    async def chat_speech(session_id: str, pipeline: str | None = None):
        try:
            lane._require_allowed(session_id)
        except ChatNotAllowed as exc:
            return JSONResponse({"error": str(exc)}, status_code=403)
        return speech.view(session_id, pipeline)

    @app.post("/api/chats/{session_id}/speech")
    async def set_chat_speech(session_id: str, request: Request, pipeline: str | None = None):
        try:
            body = await request.json()
        except ValueError:
            body = None
        if not isinstance(body, dict) or body.get("scope") not in ("chat", "all"):
            return _refused('Send {"scope": "chat" | "all", "language"?: "<code>", "voice"?: "<voice id>" | null}.')
        change = {key: body[key] for key in ("language", "voice") if key in body}
        if "language" in change and not isinstance(change["language"], str):
            return _refused("language is a language code")
        if "voice" in change and not (change["voice"] is None or isinstance(change["voice"], str)):
            return _refused("voice is a voice id or null")
        if not change:
            return _refused("Name a language or a voice.")
        try:
            lane._require_allowed(session_id)
        except ChatNotAllowed as exc:
            return _refused(str(exc), 403)
        try:
            speech.choose(session_id, body["scope"], base=pipeline, **change)
        except (UnknownLanguage, UnknownVoice, ValueError) as exc:
            return _refused(str(exc))
        await speech.notify()
        return {"ok": True, **speech.view(session_id, pipeline)}
