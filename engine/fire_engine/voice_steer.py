"""The spoken Steer (second item).

Fire answers a pending approval by voice from an exact-phrase allowlist (``voice/approval_language.py``). The queue
gets the same: while the chat in view has a queued card (Orca's queue), an utterance that is exactly "steer",
"steer it" or "steer that", after Fire's transcript cleanup, steers the **first** card, the same as that card's Steer
button (``queue_routes.py``: ``agentSession.queuedMessageSend``). Anything else takes the ordinary path. A pending
approval comes first (Fire's consent rule: while one waits, speech answers it). Dictation never steers: its words
are the composer's.

The notice is Fire's steer notice, as the typed steer gets (``deliver_into_the_running_turn``): "Sent to the running
turn: <the card's words>", or why not.
"""

from __future__ import annotations

import logging
import re

from fire_engine.lane import ChatLane, ChatNotAllowed
from fire_engine.orca_chat import OrcaCallError
from fire_engine.orca_rpc import OrcaUnavailable

logger = logging.getLogger(__name__)

STEER_PHRASES = frozenset({"steer", "steer it", "steer that"})
NOT_QUEUED = "That message is no longer queued."


def is_steer(text: str) -> bool:
    """Exactly one of the steer phrases, normalised as Fire normalises a spoken approval."""
    return re.sub(r"[^a-z0-9']+", " ", (text or "").lower()).strip() in STEER_PHRASES


def _card_text(card: dict) -> str:
    blocks = (card.get("body") or {}).get("blocks") or []
    return "".join(b.get("text") or "" for b in blocks if isinstance(b, dict) and b.get("type") == "text").strip()


async def spoken_steer(lane: ChatLane, session_id: str, text: str) -> dict | None:
    """Steer the first queued card for a spoken steer phrase; Fire's notice, or None for the ordinary path."""
    if not is_steer(text):
        return None
    # The socket's own chat, selected or not (an utterance finishes in the pane it began in): its approval comes
    # first, and its first card is the one steered.
    try:
        if await lane.pending_approvals_in(session_id):
            return None
        cards = (await lane.chat_queue(session_id))["queuedMessages"]
    except (OrcaUnavailable, OrcaCallError, ChatNotAllowed) as exc:
        logger.warning("[voice] spoken steer: Orca unreadable (%s)", exc)
        return None
    if not cards:
        return None
    card = cards[0]
    try:
        steered = await lane.queued_message(session_id, "send", card.get("messageId") or "")
    except (OrcaUnavailable, OrcaCallError) as exc:
        logger.warning("[voice] spoken steer: Orca refused (%s)", exc)
        return {"type": "notice", "level": "warn", "code": "steer", "delivered": False,
                "text": f"Not delivered — {exc}"}
    if not steered:
        return {"type": "notice", "level": "info", "code": "steer", "delivered": False, "text": NOT_QUEUED}
    logger.info("[voice] spoken steer: card %s sent into the running turn", (card.get("messageId") or "")[-24:])
    return {"type": "notice", "level": "info", "code": "steer", "delivered": True,
            "text": f"Sent to the running turn: {_card_text(card)}"}
