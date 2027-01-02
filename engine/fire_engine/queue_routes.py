"""Orca's queued cards on every door (queue like Orca, Steer on the card).

A message sent while the agent works waits in Orca's own queue (``agentSession.send`` with ``queue-if-active``).
The lane forwards the queue (``QueueChanged`` → SSE ``chat_queue``); these routes are the card's two actions,
straight through to Orca (stablyai/orca @ ccd4592, structured-agent-session-queued-methods.ts):

* ``POST /api/chats/{chat}/queue/{messageId}/send``: Orca's Steer while a turn runs, its Send when idle
  (``agentSession.queuedMessageSend``);
* ``DELETE /api/chats/{chat}/queue/{messageId}``: ``agentSession.queuedMessageDelete``;
* ``POST /api/chats/{chat}/queue/resume``: the paused queue's Resume (``agentSession.queuedMessagesResume``);
* ``POST /api/chats/{chat}/queue/{messageId}/move`` ``{beforeMessageId}`` or ``{afterMessageId}``: Orca's drag
  reorder (``agentSession.queuedMessageMove``);
* ``POST /api/chats/{chat}/queue/{messageId}/edit`` ``{action, editId}``: Orca's edit lease while a card is edited in
  place (``agentSession.queuedMessageEditHold``; to acquire, the engine adds the fingerprint of the body it holds);
* ``PUT /api/chats/{chat}/queue/{messageId}`` ``{text, expectedBodyFingerprint}``: Orca's Save of the edit
  (``agentSession.queuedMessageUpdate``, compare-and-set on the body the edit began from).

The Move and Update routes answer ``{ok: true, ...}`` with Orca's own result fields (``status`` and so on).

A chat's state in a pane that isn't selected (queued messages and anything else about
the state of that chat show in every pane). Orca draws every split pane's whole chat, and a press on an unfocused
pane's control acts on that pane's own chat (stablyai/orca @ ccd4592: RetainedPaneHost focuses the pane on pointer-down
and the press goes on to the control). So:

* the card routes act on **any chat this door may show**, the selected one or one in another pane (403 outside
  FIRE_ALLOWED_CHATS, 404 for a card that isn't queued now); before A11 only the selected chat's (409);
* ``POST /api/chats/{chat}/approvals/{itemId}`` ``{optionId, words?}``: Orca's approval card's answer for that chat
  (``agentSession.respondToApproval`` with the item's current revision), the watched pane's twin of ``/api/consent``
  (which answers the selected chat's, and Fire's spoken yes and no). 409 once it no longer waits, 400 for a choice it
  doesn't offer. ``words``: what the user wants instead, with the choice that refuses (``ChatLane._answer``); when the
  answer went and they didn't, ``{ok: true, unsent: <why>}``. Every card's words come here, the selected chat's too.

Fire's origin guard applies.
"""

from __future__ import annotations

from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse

from fire_engine.lane import ChatLane, ChatNotAllowed, WordsNotSent
from fire_engine.orca_chat import OrcaCallError, payload_fingerprint
from fire_engine.orca_rpc import OrcaUnavailable

NOT_WAITING = "That request is no longer waiting."
NOT_QUEUED = "No longer queued"
BAD_REQUEST = "That queue request is not one Orca takes."
#: What Orca's host takes of the words beside an answer (APPROVAL_DECLINE_WORDS_MAX_LENGTH).
WORDS_MAX = 16 * 1024
EDIT_ACTIONS = ("acquire", "renew", "release")


# What Orca leaves out of a message body before it fingerprints it (agentSessionMessagePayload): who sent it and how it
# was routed. 1.4.291 added itemOwner; an older Orca never writes that field, so leaving it out changes nothing there.
UNFINGERPRINTED = frozenset({
    "from", "typedBy", "origin", "asker", "connectorConversation", "leaveEligible", "connectorDelivery",
    "connectorClaim", "carriedCards", "carriedAskers", "memorySource", "triggeredBy", "automationRun", "itemOwner",
})


def body_fingerprint(session_id: str, body: dict) -> str:
    """Orca's agentSessionSendBodyFingerprint: a message body's send fingerprint without its sender and routing; any
    other kind of body whole, as Orca hashes it."""
    payload = ({key: value for key, value in body.items() if key not in UNFINGERPRINTED}
               if body.get("kind") == "message" else body)
    return payload_fingerprint("agentSession.send", session_id, {"body": payload})


def _move_anchor(body: dict) -> dict | None:
    """Orca's QueuedMessageMoveParams anchor: exactly one of beforeMessageId (a card or null) and afterMessageId."""
    if set(body) == {"beforeMessageId"} and (body["beforeMessageId"] is None or isinstance(body["beforeMessageId"], str)):
        return {"beforeMessageId": body["beforeMessageId"]}
    if set(body) == {"afterMessageId"} and isinstance(body["afterMessageId"], str) and body["afterMessageId"]:
        return {"afterMessageId": body["afterMessageId"]}
    return None


def mount(app: FastAPI, lane: ChatLane) -> None:
    def refused(exc: Exception) -> JSONResponse:
        if isinstance(exc, ChatNotAllowed):
            return JSONResponse({"ok": False, "error": str(exc)}, status_code=403)
        return JSONResponse({"ok": False, "error": str(exc)}, status_code=502)

    async def act(chat: str, message_id: str, action: str):
        try:
            done = await lane.queued_message(chat, action, message_id)
        except (ChatNotAllowed, OrcaUnavailable, OrcaCallError) as exc:
            return refused(exc)
        if not done:
            return JSONResponse({"ok": False, "error": NOT_QUEUED}, status_code=404)
        return {"ok": True}

    async def write(chat: str, message_id: str, action: str, fields: dict):
        try:
            result = await lane.queued_message_write(chat, action, message_id, fields)
        except (ChatNotAllowed, OrcaUnavailable, OrcaCallError) as exc:
            return refused(exc)
        if result is None:
            return JSONResponse({"ok": False, "error": NOT_QUEUED}, status_code=404)
        value = result.get("value") if isinstance(result.get("value"), dict) else result
        return {**{key: val for key, val in value.items() if key != "ok"}, "ok": True}

    async def body_of(request: Request) -> dict | None:
        try:
            body = await request.json()
        except Exception:  # noqa: BLE001 - not JSON
            return None
        return body if isinstance(body, dict) else None

    @app.post("/api/chats/{chat}/queue/{message_id}/move")
    async def queued_move(chat: str, message_id: str, request: Request):
        anchor = _move_anchor(await body_of(request) or {})
        if anchor is None:
            return JSONResponse({"ok": False, "error": BAD_REQUEST}, status_code=400)
        return await write(chat, message_id, "move", anchor)

    @app.post("/api/chats/{chat}/queue/{message_id}/edit")
    async def queued_edit_hold(chat: str, message_id: str, request: Request):
        body = await body_of(request) or {}
        action, edit_id = body.get("action"), body.get("editId")
        if action not in EDIT_ACTIONS or not isinstance(edit_id, str) or not edit_id.strip() or edit_id != edit_id.strip():
            return JSONResponse({"ok": False, "error": BAD_REQUEST}, status_code=400)
        fields = {"editId": edit_id, "action": action}
        if action == "acquire":
            try:
                queue = await lane.chat_queue(chat)
            except (ChatNotAllowed, OrcaUnavailable, OrcaCallError) as exc:
                return refused(exc)
            card = next((m for m in queue["queuedMessages"] if m.get("messageId") == message_id), None)
            if card is not None:
                fields["expectedBodyFingerprint"] = body_fingerprint(chat, card.get("body") or {})
        return await write(chat, message_id, "edit-hold", fields)

    @app.put("/api/chats/{chat}/queue/{message_id}")
    async def queued_update(chat: str, message_id: str, request: Request):
        body = await body_of(request) or {}
        text, expected = body.get("text"), body.get("expectedBodyFingerprint")
        if not isinstance(text, str) or not isinstance(expected, str) or len(expected) != 64:
            return JSONResponse({"ok": False, "error": BAD_REQUEST}, status_code=400)
        try:
            queue = await lane.chat_queue(chat)
        except (ChatNotAllowed, OrcaUnavailable, OrcaCallError) as exc:
            return refused(exc)
        card = next((m for m in queue["queuedMessages"] if m.get("messageId") == message_id), None) or {}
        pictures = [block.get("path") for block in (card.get("body") or {}).get("blocks") or [] if block.get("type") == "image-ref"]
        return await write(chat, message_id, "update", {"expectedBodyFingerprint": expected, "text": lane.told(text, pictures)})

    @app.post("/api/chats/{chat}/queue/resume")
    async def queue_resume(chat: str):
        try:
            await lane.queue_resume(chat)
        except (ChatNotAllowed, OrcaUnavailable, OrcaCallError) as exc:
            return refused(exc)
        return {"ok": True}

    @app.post("/api/chats/{chat}/queue/{message_id}/send")
    async def queued_send(chat: str, message_id: str):
        return await act(chat, message_id, "send")

    @app.delete("/api/chats/{chat}/queue/{message_id}")
    async def queued_delete(chat: str, message_id: str):
        return await act(chat, message_id, "delete")

    @app.post("/api/chats/{chat}/approvals/{item_id}")
    async def approval_answer(chat: str, item_id: str, request: Request):
        body = await body_of(request) or {}
        option_id, words = body.get("optionId"), body.get("words", "")
        if not isinstance(option_id, str) or not option_id.strip() or not isinstance(words, str) or len(words) > WORDS_MAX:
            return JSONResponse({"ok": False, "error": BAD_REQUEST}, status_code=400)
        try:
            answered = await lane.answer_approval_in(chat, item_id, option_id, words.strip())
        except WordsNotSent as exc:
            return {"ok": True, "unsent": str(exc)}
        except ValueError as exc:
            return JSONResponse({"ok": False, "error": str(exc)}, status_code=400)
        except (ChatNotAllowed, OrcaUnavailable, OrcaCallError) as exc:
            return refused(exc)
        if not answered:
            return JSONResponse({"ok": False, "error": NOT_WAITING}, status_code=409)
        return {"ok": True}
