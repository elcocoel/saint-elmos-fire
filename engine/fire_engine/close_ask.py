"""The user's spoken answer to "Stop the running agent and close?".

"Stop and close" asks first while a chat works (``chat_lifecycle``: the server refuses a working chat without ``stop``,
and the page asks in one line). The question is the user's alone: an agent's controls walk can't click its button
(``data-surface-human-only``). Here the user can also answer it by voice, as Fire's spoken consent answers an approval
(``voice_pipeline.consume_pending_control_interaction``: an exact-phrase allowlist, a short notice back).

The page tells the engine which chat it asks about (``POST /api/close-ask``) and clears it when the question goes
(``POST /api/close-ask/clear``). While it is open, and for at most ``ASK_TTL_S``, the door's spoken words answer it
first: a yes stops and closes that chat, a no keeps it running, anything else is asked again. Only the mic path calls
``consume_spoken_close``; no route answers the question, so an agent's call can never spend the user's confirmation.
The page reads the outcome (``GET /api/close-ask``) to put its question away.

Words: Fire's approval and denial vocabulary (``voice/approval_language.py``) plus the question's own ("stop it",
"stop and close", "keep it"). "Stop" alone could mean either answer, so it answers nothing.
"""

from __future__ import annotations

import logging
import re
import time
from collections.abc import Callable

from fastapi import Request
from fastapi.responses import JSONResponse

from voice.approval_language import APPROVAL_UTTERANCES, DENIAL_UTTERANCES
from fire_engine.boxes.said import why

logger = logging.getLogger(__name__)

ASK_TTL_S = 60.0
CLOSE_WORDS = APPROVAL_UTTERANCES | frozenset({
    "stop it", "stop and close", "stop and close it", "close it", "yes stop it", "yes close it", "yes stop and close",
    "yes stop and close it", "stop the agent", "stop it and close it",
})
KEEP_WORDS = (DENIAL_UTTERANCES - {"stop"}) | frozenset({
    "keep it", "keep it running", "leave it", "leave it running", "don't stop it", "do not stop it", "no keep it",
    "no keep it running", "never mind",
})


def close_choice(text: str) -> str | None:
    """``close``, ``keep``, or None for words that don't answer the question (Fire's exact-phrase rule)."""
    raw = (text or "").strip()
    if "?" in raw:
        return None
    candidate = re.sub(r"[^a-z0-9']+", " ", raw.lower()).strip()
    if candidate in CLOSE_WORDS:
        return "close"
    if candidate in KEEP_WORDS:
        return "keep"
    return None


class CloseAsk:
    """The one open stop-and-close question of a door's page, and the last answer to it."""

    def __init__(self, *, now: Callable[[], float] = time.time, changed: Callable[[], None] = lambda: None) -> None:
        self._now = now
        self.changed = changed
        self._pending: dict | None = None
        self.answered: dict | None = None

    def ask(self, session_id: str, *, title: str | None = None) -> dict:
        self._pending = {"sessionId": session_id, "title": (title or "").strip() or "the chat", "askedAt": self._now()}
        self.answered = None
        self.changed()
        return self.view()

    def pending(self) -> dict | None:
        if self._pending is not None and self._now() - self._pending["askedAt"] > ASK_TTL_S:
            self._pending = None
        return self._pending

    def clear(self, session_id: str | None = None) -> None:
        previous = (self._pending, self.answered)
        if self._pending is not None and (session_id is None or self._pending["sessionId"] == session_id):
            self._pending = None
        if self.answered is not None and (session_id is None or self.answered["sessionId"] == session_id):
            self.answered = None
        if previous != (self._pending, self.answered):
            self.changed()

    def answer(self, outcome: str) -> None:
        pending = self._pending
        self._pending = None
        if pending is not None:
            self.answered = {"sessionId": pending["sessionId"], "outcome": outcome}
            self.changed()

    def view(self) -> dict:
        pending = self.pending()
        return {"ok": True,
                "pending": {"sessionId": pending["sessionId"], "title": pending["title"]} if pending else None,
                "answered": self.answered}


def _notice(text: str, level: str = "info", *, delivered: bool, reason: str | None = None) -> dict:
    """``delivered``: the words answered the question (False: asked again, or the close failed); ``reason``: the
    state word the spoken row takes when they answered nothing (the notice's words otherwise)."""
    notice = {"type": "notice", "level": level, "code": "close", "delivered": delivered, "text": text}
    if reason:
        notice["reason"] = reason
    return notice


async def consume_spoken_close(lane, text: str) -> dict | None:
    """Answer the door's open stop-and-close question from one spoken utterance; None when none is open."""
    ask: CloseAsk | None = getattr(lane, "close_ask", None)
    pending = ask.pending() if ask is not None else None
    if pending is None:
        return None
    title = pending["title"]
    choice = close_choice(text)
    if choice is None:
        return _notice(f"Stop and close {title}? Say yes or no", delivered=False, reason="Question open")
    if choice == "keep":
        ask.answer("kept")
        logger.info("close ask: kept %s running (spoken)", pending["sessionId"])
        return _notice(f"{title} stays open", delivered=True)
    try:
        await lane.close_chat(pending["sessionId"], stop=True)
    except Exception as exc:  # Orca unreachable, or the chat went meanwhile: say so; the question stays open
        logger.warning("close ask: the spoken close of %s failed: %s", pending["sessionId"], exc)
        return _notice(why(exc, "Couldn’t close the chat"), level="error", delivered=False)
    ask.answer("closed")
    logger.info("close ask: stopped and closed %s (spoken)", pending["sessionId"])
    return _notice(f"{title} is closed", delivered=True)


def mount(app, lane, *, door="fire") -> None:
    """POST /api/close-ask {sessionId, title}, GET /api/close-ask, POST /api/close-ask/clear {sessionId}."""
    from fire_engine.app import _json_body
    from fire_engine.lane import ChatNotAllowed

    if getattr(lane, "close_ask", None) is None:
        lane.close_ask = CloseAsk()
    changes = getattr(app.state, "view_changes", None)
    if changes is not None:
        lane.close_ask.changed = lambda: changes.publish("close", door)

    @app.post("/api/close-ask")
    async def close_ask_open(request: Request):
        """The page asks the user about this chat now; a spoken answer may come for a short while."""
        body = await _json_body(request)
        session_id = body.get("sessionId")
        title = body.get("title") if isinstance(body.get("title"), str) else None
        if not isinstance(session_id, str) or not session_id.strip():
            return JSONResponse({"ok": False, "error": "sessionId is required"}, status_code=400)
        try:
            lane._require_allowed(session_id)
        except ChatNotAllowed as exc:
            return JSONResponse({"ok": False, "error": str(exc)}, status_code=403)
        return lane.close_ask.ask(session_id, title=(title or "")[:200])

    @app.get("/api/close-ask")
    async def close_ask_state():
        return lane.close_ask.view()

    @app.post("/api/close-ask/clear")
    async def close_ask_clear(request: Request):
        body = await _json_body(request)
        session_id = body.get("sessionId") if isinstance(body.get("sessionId"), str) else None
        lane.close_ask.clear(session_id)
        return lane.close_ask.view()


__all__ = ["ASK_TTL_S", "CloseAsk", "close_choice", "consume_spoken_close", "mount"]
