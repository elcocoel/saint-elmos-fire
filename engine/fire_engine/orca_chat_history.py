"""Orca 1.4.309's chat history size and cleanup, for Fire's Settings › Agents row and its large-history notice
(packages/orca-chat/src/chat-history.ts): the bridge between those and Orca's own RPC.

Fire deletes nothing itself and reads no file of Orca's. Every value is Orca's and every change is Orca's own method:

- **Reads** over Orca's runtime socket: ``workspaceCleanup.orcaChatHistoryDiskUsage`` (the history's size),
  ``workspaceCleanup.oldOrcaChats`` (Orca's preview of its chats from deleted workspaces: a count, a size and a
  preview id it keeps ten minutes), and ``settings.get`` for the three keys named in ``KEYS`` only (never any other
  setting, so never ``agentDefaultEnv`` or a token).
- **Writes**, each the user's own press (the routes refuse an agent's call): ``settings.update`` with
  ``deleteOrcaChatsWithWorkspace`` alone, and ``workspaceCleanup.deleteOldOrcaChats`` with the preview id Orca gave and
  Orca's reply window (DeleteOldOrcaChatsDialog.tsx :42-55: ``replyBy`` ten minutes on, and an unanswered request is
  ``reply-unknown``). Orca takes both on its runtime socket (scratch probe), so they go there, as reads do.
"""
from __future__ import annotations

import re
import time

from fire_engine.orca_rpc import OrcaUnavailable

#: The settings the row and the notice read (perf-notice-settings.ts, DeleteAgentHistoryWithWorkspaceSetting.tsx).
KEYS = ("deleteOrcaChatsWithWorkspace", "orcaChatHistoryNoticeEligible", "perfNoticesOff")
#: shared/workspace-cleanup/old-orca-chats.ts DELETE_OLD_ORCA_CHATS_REPLY_MS.
REPLY_MS = 10 * 60_000
#: Orca's preview ids are UUIDs (randomUUID in old-orca-chats.ts); anything else is refused before Orca sees it.
PREVIEW_ID = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$", re.IGNORECASE)
STATUSES = {"done", "not-checked", "expired", "failed", "setting-unknown", "still-deleting", "reply-unknown"}


async def read(call, size: bool = True) -> dict:
    """The row's and the notice's reads: the history's size (None when the host can't say, or with ``size`` False)
    and the three settings, with whether this host has the switch at all and takes writes to it. The notice reads the
    settings alone first: Orca's loop measures nothing for a notice that can't show (use-perf-notices.ts nextNotice)."""
    usage = None
    if size:
        try:
            usage = await call("workspaceCleanup.orcaChatHistoryDiskUsage", {}, 10.0)
        except Exception:  # noqa: BLE001 - an older host lacks the method; a failed stat shows no badge (Orca the same)
            usage = None
    try:
        settings = await call("settings.get", {}, 8.0)
    except Exception:  # noqa: BLE001 - no settings: the row says nothing it can't know
        settings = {}
    settings = settings.get("settings") if isinstance(settings.get("settings"), dict) else settings
    writes = settings.get("hostSettingWrites")
    return {
        "usage": {"bytes": usage["bytes"]} if isinstance(usage, dict) and isinstance(usage.get("bytes"), (int, float)) else None,
        "settings": {key: settings[key] for key in KEYS if key in settings},
        "supported": "deleteOrcaChatsWithWorkspace" in settings,
        "writable": isinstance(writes, list) and "deleteOrcaChatsWithWorkspace" in writes,
    }


async def preview(call) -> dict | None:
    """Orca's preview of its chats from deleted workspaces, or None (none, the switch already on, or a read-only host)."""
    found = await call("workspaceCleanup.oldOrcaChats", {}, 70.0)
    if not isinstance(found, dict) or not isinstance(found.get("previewId"), str):
        return None
    return {key: found.get(key) for key in ("previewId", "chats", "bytes", "expiresAt")}


async def set_switch(call, on: bool) -> bool:
    """Delete Orca chats when a workspace is deleted, on or off: settings.update with that key alone."""
    answer = await call("settings.update", {"deleteOrcaChatsWithWorkspace": bool(on)}, 8.0)
    settings = answer.get("settings") if isinstance(answer, dict) and isinstance(answer.get("settings"), dict) else {}
    return settings.get("deleteOrcaChatsWithWorkspace", bool(on)) is True


async def delete_old(call, preview_id: str, now_ms: float | None = None) -> dict:
    """Orca deletes the chats its preview named, and turns the switch on (old-orca-chats.ts delete). Orca's answer as it
    gives it; no answer inside Orca's reply window is ``reply-unknown``, as Orca's own window says."""
    now = time.time() * 1000 if now_ms is None else now_ms
    try:
        answer = await call("workspaceCleanup.deleteOldOrcaChats", {"previewId": preview_id, "replyBy": int(now + REPLY_MS)},
                            REPLY_MS / 1000)
    except (TimeoutError, OrcaUnavailable):  # no answer: whether Orca deleted anything is not known
        return {"status": "reply-unknown"}
    if not isinstance(answer, dict) or answer.get("status") not in STATUSES:
        return {"status": "reply-unknown"}
    keep = {"done": ("deleted", "bytes", "left"), "not-checked": ("left",)}.get(answer["status"], ())
    return {"status": answer["status"], **{key: answer.get(key) for key in keep}}
