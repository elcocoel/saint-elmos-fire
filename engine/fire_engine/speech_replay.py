"""Replay: Fire's two speech routes, served from the chat's Orca history and the speech log.

Fire's routes (without its tenants) on every door, on Fire's own paths so Fire's
page transport (``lib/voice/speech-transport.ts``) is lifted verbatim (its ``endpoint`` query
is ignored):

* ``GET /api/sessions/{chat}/speech?after_sequence=N``: the list, Fire's shape
  ``{sessionId, afterSequence, speech: [{speechId, turnId, sequence, mime, bytes}]}``, plus each
  phrase's ``messageId`` (the assistant message it is from, for per-message Replay; null when the
  turn's messages are unknown). It carries no bytes (``bytes`` is 0: they do not exist until a
  phrase is rendered).
* ``GET /api/sessions/{chat}/speech-text?turn=T``: turn T's listed phrases with their words, in order
  (``{sessionId, turnId, phrases: [{speechId, sequence, messageId, text}]}``), for the playback line under a reply.
  The words are the chat's own, read from Orca as the list is; nothing is stored.
* ``GET /api/sessions/{chat}/speech/{speechId}``: one phrase's audio, rendered again from the
  chat's own text in the chat's current voice, under the speech lock, as the voice
  preview route renders (``app.py``). ``audio/ogg; codecs=opus``, ``Cache-Control: no-store``
  (the page keeps what it decoded for its life). Fenced by chat, as Fire's is.
* ``POST /api/sessions/{chat}/speech-failure``: the page says a phrase could not be played (its key, the
  reason, the error, which attempt, and whether it tries again). Written to this log as one warning line, so a
  replay that stops early leaves evidence (one stopped at a list's first item and nothing said why).

Every phrase replays in the chat's current voice and pipeline (not the voice it was
first spoken in): ``current_voice``, the chat's voice on the engine of the door's latest voice session
(Kokoro's until one opens on the Chatterbox box), or the chat's effective voice when that one isn't installed.
The speech log still records each phrase's voice; it no longer decides replay.

A phrase being spoken live, or spoken a moment ago, is not rendered again: the audio route and the stacks render
through the engine's one ``speech_renders``, so a Replay fetch waits for that render
or reuses it.

Neither fails soft (Fire's rule): Orca not answering is a 503, never an empty list. A chat
outside ``FIRE_ALLOWED_CHATS`` gets a 403.

``ChatHistory`` keeps each chat's whole history in memory and refreshes it with one tail read
per call; the older pages are read once (measured on the opencode test chat: 2,173 items in
11 reads, 0.05 s).
"""

from __future__ import annotations

import asyncio
import logging
import time
from dataclasses import dataclass, field
from urllib.parse import unquote

from fastapi import Request
from fastapi.responses import JSONResponse, Response

from fire_engine.lane import ChatNotAllowed
from fire_engine.orca_chat import OrcaCallError, OrcaUnavailable, _frame_result
from fire_engine.speech_log import (
    SPEECH_MIME,
    artifacts_after,
    history_turns,
    listed_phrase,
    listed_phrases,
    parse_speech_id,
    speech_id,
    speech_sequence,
)

logger = logging.getLogger(__name__)

PAGE_LIMIT = 200      # Orca's AGENT_SESSION_HISTORY_MAX_LIMIT
MAX_PAGES = 1_000     # a safety stop (200,000 items), never reached by a real chat


def _sequence(item: dict) -> int | None:
    value = item.get("sequence")
    return value if isinstance(value, int) and not isinstance(value, bool) else None


def _oldest(page: dict) -> int | None:
    oldest = ((page.get("window") or {}).get("oldest") or {}).get("sequence")
    if isinstance(oldest, int):
        return oldest
    sequences = [s for s in (_sequence(i) for i in page.get("items") or []) if s is not None]
    return min(sequences) if sequences else None


@dataclass
class _Cached:
    epoch: str
    items: dict = field(default_factory=dict)  # itemId -> raw item
    newest: int = -1


class ChatHistory:
    """Every item of a chat's Orca history, read once and refreshed from the tail."""

    def __init__(self, chat) -> None:
        self._chat = chat
        self._cache: dict[str, _Cached] = {}
        self._locks: dict[str, asyncio.Lock] = {}

    async def _before(self, session_id: str, epoch: str, sequence: int) -> dict:
        frame = await self._chat.rpc.call("agentSession.history", {
            "sessionId": session_id, "direction": "before",
            "cursor": {"epoch": epoch, "sequence": int(sequence)}, "limit": PAGE_LIMIT,
        }, timeout_s=8.0)
        return _frame_result(frame).get("page") or {}

    async def items(self, session_id: str) -> list[dict]:
        lock = self._locks.setdefault(session_id, asyncio.Lock())
        async with lock:
            # Another app's chat (``<home>~<id>``) is held whole in the engine's mirror: read it all at once.
            whole = "~" in session_id and hasattr(self._chat, "home_outline")
            tail = await self._chat.history(session_id, 0 if whole else PAGE_LIMIT)
            epoch = str(tail.get("epoch") or "")
            fresh = {i["itemId"]: i for i in tail.get("items") or [] if isinstance(i, dict) and i.get("itemId")}
            oldest = _oldest(tail)
            cached = self._cache.get(session_id)
            joined = (
                cached is not None and cached.epoch == epoch
                and (not tail.get("hasOlder") or (oldest is not None and cached.newest >= oldest))
            )
            if cached is not None and cached.epoch != epoch:
                logger.info("speech replay: chat %s has a new history epoch; reading it again", session_id[-24:])
            if not joined:
                cached = _Cached(epoch)
                page, pages = tail, 1
                while page.get("hasOlder") and oldest is not None and pages < MAX_PAGES:
                    page = await self._before(session_id, epoch, oldest)
                    pages += 1
                    for item in page.get("items") or []:
                        if isinstance(item, dict) and item.get("itemId"):
                            cached.items.setdefault(item["itemId"], item)
                    older = _oldest(page)
                    if older is None or older >= oldest:
                        break
                    oldest = older
                logger.info("speech replay: read chat %s whole (%d items, %d reads)",
                            session_id[-24:], len(cached.items) + len(fresh), pages)
            cached.items.update(fresh)
            for removed in tail.get("removedItemIds") or []:
                cached.items.pop(removed, None)
            sequences = [s for s in (_sequence(i) for i in cached.items.values()) if s is not None]
            cached.newest = max(sequences) if sequences else -1
            self._cache[session_id] = cached
            return list(cached.items.values())


def _speech_id_from(request: Request, decoded: str) -> str:
    """The speech id exactly as the page encoded it, decoded once.

    Orca's turn ids hold literal ``%3A``-style text, so an id must not be decoded twice
    (Starlette's test client does; uvicorn does not). The raw path is the one truth.
    """
    raw = request.scope.get("raw_path")
    if isinstance(raw, (bytes, bytearray)):
        path = bytes(raw).decode("latin-1").split("?", 1)[0]
        marker = "/speech/"
        at = path.find(marker)
        if at >= 0:
            return unquote(path[at + len(marker):])
    return decoded


def mount(app, *, lane, speech_log, chat_voices, resources, history: ChatHistory, current_voice=None,
          current_language=None, voice_pipeline=None) -> None:
    """``voice_pipeline()``: the door's open voice pipeline, or None; it says whether the user is speaking.
    ``current_language(session_id)``: the chat's language (the voice picker); a phrase is replayed in it, so a voice
    from another language speaks it with its accent, as it was spoken. None: each voice's own."""
    current_voice = current_voice or chat_voices.effective

    def refused(session_id: str):
        try:
            lane._require_allowed(session_id)
        except ChatNotAllowed as exc:
            return JSONResponse({"error": str(exc)}, status_code=403)
        return None

    def unavailable(exc: Exception):
        logger.warning("speech replay: Orca did not answer (%s)", exc)
        return JSONResponse({"error": "speech temporarily unavailable"}, status_code=503)

    @app.get("/api/sessions/{session_id}/speech")
    async def session_speech(session_id: str, after_sequence: int = 0):
        """The speech this chat has spoken or can speak, after a cursor (Fire's recovery read)."""
        denied = refused(session_id)
        if denied is not None:
            return denied
        if after_sequence < 0:
            return JSONResponse({"error": "invalid speech cursor"}, status_code=400)
        try:
            items = await history.items(session_id)
        except (OrcaUnavailable, OrcaCallError) as exc:
            return unavailable(exc)
        artifacts = artifacts_after(history_turns(items), speech_log.cuts(session_id), after_sequence)
        return {
            "sessionId": session_id,
            "afterSequence": after_sequence,
            "speech": [
                {"speechId": a.speech_id, "turnId": a.turn_id, "sequence": a.sequence, "mime": a.mime,
                 "bytes": a.byte_length, "messageId": a.message_id}
                for a in artifacts
            ],
        }

    @app.get("/api/sessions/{session_id}/speech-text")
    async def session_speech_text(session_id: str, turn: str):
        """One turn's listed phrases with their words: the playback line under a reply
        draws a segment per phrase, sized by its words, and lights the phrase in the reply's text."""
        denied = refused(session_id)
        if denied is not None:
            return denied
        try:
            items = await history.items(session_id)
        except (OrcaUnavailable, OrcaCallError) as exc:
            return unavailable(exc)
        found = next((t for t in history_turns(items) if t.turn_id == turn), None)
        if found is None:
            return JSONResponse({"error": "no such turn"}, status_code=404)
        return {
            "sessionId": session_id,
            "turnId": turn,
            "phrases": [
                {"speechId": speech_id(turn, p.index), "sequence": speech_sequence(found.sequence, p.index),
                 "messageId": p.message, "text": p.text}
                for p in listed_phrases(found, speech_log.turn_cuts(session_id, turn))
            ],
        }

    def _short(value, limit: int) -> str:
        text = value if isinstance(value, str) else ("" if value is None else str(value))
        text = " ".join(text.split())
        return text if len(text) <= limit else text[: limit - 1] + "…"

    @app.post("/api/sessions/{session_id}/speech-failure")
    async def session_speech_failure(session_id: str, request: Request):
        """The page could not play a phrase: one warning line in the engine log, nothing stored."""
        denied = refused(session_id)
        if denied is not None:
            return denied
        try:
            body = await request.json()
        except ValueError:
            body = None
        if not isinstance(body, dict):
            return JSONResponse({"error": "a failure report is a JSON object"}, status_code=400)
        attempt = body.get("attempt")
        logger.warning(
            "voice speech failed on the page: speech=%s reason=%s detail=%s attempt=%s retrying=%s key=%s session=%s",
            _short(body.get("speechId"), 200)[-60:] or "-", _short(body.get("reason"), 80) or "-",
            _short(body.get("detail"), 300) or "-", attempt if isinstance(attempt, int) else "-",
            "true" if body.get("retrying") is True else "false", _short(body.get("key"), 200)[-60:] or "-", session_id,
        )
        return Response(status_code=204)

    @app.post("/api/sessions/{session_id}/speech-playback")
    async def session_speech_playback(session_id: str, request: Request):
        """A reply was paused or resumed on the page: one line in the engine log, nothing stored."""
        denied = refused(session_id)
        if denied is not None:
            return denied
        try:
            body = await request.json()
        except ValueError:
            body = None
        if not isinstance(body, dict) or body.get("event") not in ("paused", "resumed"):
            return JSONResponse({"error": "a playback note says paused or resumed"}, status_code=400)
        logger.info("voice reply %s: speech=%s session=%s", body["event"],
                    _short(body.get("speechId"), 200)[-60:] or "-", session_id)
        return Response(status_code=204)

    @app.get("/api/sessions/{session_id}/speech-floor")
    async def session_speech_floor(session_id: str, request: Request):
        """Answers when the user is not speaking: Play and Resume ask before they sound, so they wait exactly as a live
        phrase does (``voice_floor.wait_for_the_floor``, its rule and its limits). With nobody speaking, at once."""
        denied = refused(session_id)
        if denied is not None:
            return denied
        pipeline = voice_pipeline() if voice_pipeline is not None else None
        if pipeline is None:
            return Response(status_code=204)
        from fire_engine import voice_floor
        from fire_engine.playback_generation import TTS_GENERATION_NONE

        # No generation: the engine's Stop ends live speech; the page's Stop ends this by hanging up.
        wait = asyncio.ensure_future(voice_floor.wait_for_the_floor(pipeline, TTS_GENERATION_NONE))
        try:
            while not wait.done():
                await asyncio.wait({wait}, timeout=0.1)
                if not wait.done() and await request.is_disconnected():
                    return Response(status_code=499)
            wait.result()
        finally:
            if not wait.done():
                wait.cancel()
        return Response(status_code=204)

    @app.get("/api/sessions/{session_id}/speech/{speech_id:path}")
    async def session_speech_payload(session_id: str, speech_id: str, request: Request):
        """One phrase's audio, rendered again from the chat's text in the chat's current voice."""
        denied = refused(session_id)
        if denied is not None:
            return denied
        speech_id = _speech_id_from(request, speech_id)
        parsed = parse_speech_id(speech_id)
        if parsed is None:
            return JSONResponse({"error": "no such speech"}, status_code=404)
        turn_id, index = parsed
        try:
            items = await history.items(session_id)
        except (OrcaUnavailable, OrcaCallError) as exc:
            return unavailable(exc)
        turn = next((t for t in history_turns(items) if t.turn_id == turn_id), None)
        phrase = listed_phrase(turn, speech_log.turn_cuts(session_id, turn_id), index) if turn is not None else None
        if phrase is None:
            return JSONResponse({"error": "no such speech"}, status_code=404)

        from fire_engine import voice_engines
        from fire_engine.speech_text import prepare

        installed = voice_engines.installed  # its engine here and the voice on this Mac (any engine)

        # Replay speaks in the chat's voice now, on the box of the door's voice session: the
        # voice a phrase was first spoken in (the log's ``v``) no longer decides it, so removing a voice box
        # costs no reply its Replay.
        voice = current_voice(session_id)
        if voice == "":  # none in the chat's language (fire_engine/chat_speech.py)
            return JSONResponse({"error": "Fire has no voice for this chat's language yet."}, status_code=404)
        if not installed(voice):
            voice = chat_voices.effective(session_id)
        from fire_engine.speech_renders import renders_for

        started = time.monotonic()
        language = current_language(session_id) if current_language is not None else None
        language = language if language and language != "en" else None
        text = prepare(phrase.text, language)
        extra = {"language": language} if language else {}
        render = asyncio.ensure_future(
            renders_for(resources).render(voice, text, lambda: voice_engines.render_bytes(resources, text, voice, **extra)))
        try:
            # The page hung up (it jumped to another phrase): nobody waits for this render, so it is dropped.
            while not render.done():
                await asyncio.wait({render}, timeout=0.1)
                if not render.done() and await request.is_disconnected():
                    logger.info("voice speech dropped: the page hung up speech=%s", speech_id[-40:])
                    render.cancel()
                    return Response(status_code=499)
            audio = render.result()
        finally:
            if not render.done():
                render.cancel()
        if audio is None:
            logger.warning("voice speech not served: the render gave no audio speech=%s session=%s voice=%s render=%.2fs",
                           speech_id[-40:], session_id, voice, time.monotonic() - started)
            return JSONResponse({"error": "speech temporarily unavailable"}, status_code=503)
        logger.info("voice speech served speech=%s session=%s bytes=%d voice=%s render=%.2fs",
                    speech_id[-40:], session_id, len(audio), voice, time.monotonic() - started)
        return Response(content=audio, media_type=SPEECH_MIME, headers={"Cache-Control": "no-store"})
