"""The chat navigator's reads (the message rail).

Two read-only calls, both for one chat:

* ``outline``: ``agentSession.conversationOutline {sessionId}``, every user message of the chat with its
  sequence, a preview (at most 200 characters, Orca's cap) and the opening of its reply. The rail draws a
  tick for each, including messages older than the window the page holds.
* ``older_page``: ``agentSession.history {direction: "before", cursor: {epoch, sequence}}``, the items just
  before a sequence, normalised exactly as the live mirror's (``normalize_item``). A jump to an unloaded
  message pages these in until the message is held (Orca's history jump does the same).
"""

from __future__ import annotations

from fire_engine.orca_chat import _frame_result, normalize_item

PAGE_MAX = 200  # Orca's AGENT_SESSION_HISTORY_MAX_LIMIT
OUTLINE_TIMEOUT_S = 20.0


async def _call(rpc, method: str, params: dict, timeout_s: float = 8.0) -> dict:
    return _frame_result(await rpc.call(method, params, timeout_s=timeout_s))


def _entry(raw: dict) -> dict | None:
    item_id = raw.get("itemId")
    sequence = raw.get("sequence")
    if not isinstance(item_id, str) or not isinstance(sequence, int):
        return None
    entry = {
        "itemId": item_id,
        "sequence": sequence,
        "preview": str(raw.get("preview") or "")[:200],
        "imageCount": raw.get("imageCount") if isinstance(raw.get("imageCount"), int) else 0,
    }
    if isinstance(raw.get("reply"), str) and raw["reply"]:
        entry["reply"] = raw["reply"][:200]
    if isinstance(raw.get("turnKey"), str):
        entry["turnKey"] = raw["turnKey"]
    return entry


async def outline(rpc, session_id: str) -> dict:
    """Every user message of the chat, oldest first (Orca's conversation outline)."""
    result = await _call(rpc, "agentSession.conversationOutline", {"sessionId": session_id}, timeout_s=OUTLINE_TIMEOUT_S)
    entries = [e for e in (_entry(raw) for raw in result.get("entries") or [] if isinstance(raw, dict)) if e]
    entries.sort(key=lambda e: e["sequence"])
    omitted = result.get("omittedEntries")
    return {"sessionId": session_id, "entries": entries, "omittedEntries": omitted if isinstance(omitted, int) else 0}


async def older_page(rpc, history, session_id: str, before: int, limit: int) -> dict:
    """The items just before ``before`` (a sequence), oldest first, and whether older ones remain."""
    limit = max(1, min(int(limit), PAGE_MAX))
    epoch = (await history(session_id, 1)).get("epoch")
    if not epoch:
        return {"sessionId": session_id, "items": [], "hasOlder": False, "oldestSequence": None}
    result = await _call(rpc, "agentSession.history", {
        "sessionId": session_id, "direction": "before", "cursor": {"epoch": epoch, "sequence": int(before)}, "limit": limit,
    })
    page = result.get("page") or {}
    items = [normalize_item(item) for item in page.get("items") or [] if isinstance(item, dict) and item.get("itemId")]
    items.sort(key=lambda i: i.get("sequence") or 0)
    oldest = ((page.get("window") or {}).get("oldest") or {}).get("sequence")
    return {
        "sessionId": session_id,
        "items": items,
        "hasOlder": bool(page.get("hasOlder")),
        "oldestSequence": oldest if isinstance(oldest, int) else (items[0].get("sequence") if items else None),
    }
