"""Orca's live chat tab, Crew and closed-chat actions."""

from __future__ import annotations

import logging
import os
import re
import uuid

from fastapi.responses import JSONResponse

from fire_engine.chat_lifecycle import LifecycleRefused, _locate_open
from fire_engine.handoff import HandoffChatMissing
from fire_engine.orca_chat import OrcaCallError, client_operation_id, item_text, normalize_item, payload_fingerprint
from fire_engine.orca_rpc import OrcaUnavailable

logger = logging.getLogger(__name__)
COLOR = re.compile(r"#[0-9a-fA-F]{6}")
DIRECTIONS = ("left", "right", "up", "down")


def tab_facts(tab: dict) -> dict:
    color = tab.get("color")
    return {
        "id": tab["id"],
        "pinned": tab.get("isPinned") is True,
        "color": color if isinstance(color, str) and COLOR.fullmatch(color) else None,
    }


def latest_fork_point(items: list[dict]) -> str | None:
    turn_states = {item["itemId"]: item["body"].get("state") for item in items
                   if item.get("itemId") and (item.get("body") or {}).get("kind") == "turn"}
    for item in reversed(items):
        body = item.get("body") or {}
        if body.get("presentation") == "context-cleared":
            break
        turn_id = (item.get("turnScope") or {}).get("turnItemId")
        if (body.get("kind") == "message" and body.get("role") == "assistant"
                and turn_states.get(turn_id) in ("completed", "settled") and item.get("itemId")):
            return item["itemId"]
    return None


def _human_prompt(text: str | None) -> str | None:
    if not isinstance(text, str) or not text.strip():
        return None
    if text.startswith("──── From: ") and "orca orchestration reply --id " in text:
        return None
    if "You are working inside Orca, a multi-agent IDE." in text and "=== TASK ===" in text:
        return None
    return text


def _accepted(result: dict) -> dict:
    if result.get("ok") is False:
        raise LifecycleRefused("Orca refused the change.")
    return result


class ChatControls:
    def __init__(self, lane) -> None:
        self.lane = lane

    async def call(self, method: str, arguments: dict, *, timeout_s: float = 8) -> dict:
        return await self.lane._chat._result(method, arguments, timeout_s=timeout_s)

    async def tab(self, session_id: str) -> tuple[str, dict, dict]:
        session_id = session_id.removeprefix("agent-session:")
        self.lane._require_allowed(session_id)
        tabs = await self.call("session.tabs.listAll", {})
        worktree, tab = _locate_open(tabs, session_id)
        snapshot = next(s for s in tabs["snapshots"] if s.get("worktree") == worktree)
        return worktree, tab, snapshot

    async def set_tab_props(self, session_id: str, patch: dict) -> dict:
        worktree, tab, _ = await self.tab(session_id)
        if not patch or set(patch) - {"pinned", "color"}:
            raise LifecycleRefused("Choose a tab pin or color.")
        fields = {}
        if "pinned" in patch:
            if type(patch["pinned"]) is not bool:
                raise LifecycleRefused("Choose whether to pin the tab.")
            fields["isPinned"] = patch["pinned"]
        if "color" in patch:
            color = patch["color"]
            if color is not None and (not isinstance(color, str) or not COLOR.fullmatch(color)):
                raise LifecycleRefused("Choose a tab color.")
            fields["color"] = color
        return _accepted(await self.call("session.tabs.setTabProps", {"worktree": worktree, "tabId": tab["id"], **fields}))

    async def activate(self, session_id: str) -> dict:
        worktree, tab, _ = await self.tab(session_id)
        await self.call("session.tabs.activate", {"worktree": worktree, "tabId": tab["id"], "navigation": "caller"})
        return {"ok": True, "sessionId": tab["sessionId"]}

    async def split(self, session_id: str, direction: str) -> dict:
        if direction not in DIRECTIONS:
            raise LifecycleRefused("Choose a split direction.")
        worktree, tab, snapshot = await self.tab(session_id)
        group = next((g["id"] for g in snapshot.get("tabGroups") or [] if tab["id"] in g.get("tabOrder", [])), None)
        if not group:
            raise LifecycleRefused("Orca's tab group is unavailable.")
        return _accepted(await self.call("session.tabs.move", {
            "worktree": worktree, "tabId": tab["id"], "targetGroupId": group,
            "kind": "split", "splitDirection": direction,
        }))

    async def fork(self, session_id: str) -> dict:
        worktree, tab, _ = await self.tab(session_id)
        page = await self.lane._chat.history(session_id, 200)
        point = latest_fork_point(page.get("items") or [])
        if not point:
            raise LifecycleRefused("No completed response is available to fork.")
        agent = tab["agent"]
        new_id = f"{agent}_{str(uuid.uuid4()).replace('-', '_')}"
        fields = {"worktree": f"id:{worktree}", "agent": agent,
                  "forkFrom": {"sessionId": session_id, "throughItemId": point}}
        params = {
            "envelope": {"sessionId": new_id, "clientOperationId": client_operation_id(),
                         "expectedRuntimeFence": None,
                         "payloadFingerprint": payload_fingerprint("agentSession.create", new_id, fields)},
            **fields,
        }
        frame = await self.lane._chat.rpc.call("agentSession.create", params, timeout_s=90)
        result = frame.get("result") or {}
        if not frame.get("ok") or result.get("ok") is not True:
            refusal = (result.get("refusal") or {}).get("details") or {}
            if refusal.get("reason") == "providerRejected":
                raise LifecycleRefused("The agent couldn't fork this saved response.")
            raise LifecycleRefused("Orca didn't confirm the fork.")
        if self.lane.allowed is not None:
            self.lane.allowed.add(new_id)
        return {"ok": True, "sessionId": new_id}

    async def regenerate(self, session_id: str) -> dict:
        self.lane._require_allowed(session_id)
        result = await self.call("agentSession.regenerateName", {"sessionId": session_id})
        if result.get("accepted") is not True:
            raise LifecycleRefused("Orca couldn't start naming this chat.")
        return result

    async def worker_auto_close(self, session_id: str, *, change: bool = False) -> dict:
        self.lane._require_allowed(session_id)
        fields = {"sessionId": session_id}
        if change:
            return await self.call("orchestration.workerKeepOpen", {**fields, "keep": False})
        return await self.call("orchestration.workerAutoClose", fields)

    async def address(self, session_id: str) -> dict:
        self.lane._require_allowed(session_id)
        return await self.call("orchestration.sessionAddress", {"sessionId": session_id})

    async def open_party(self, address: str) -> dict:
        if not address or len(address) > 512:
            raise LifecycleRefused("Choose a Crew member.")
        fields = {"address": address}
        # Locate first. partyOpen can resume a terminal, which is a separate surface.
        located = await self.call("orchestration.partyLocation", fields)
        party = located.get("location") or {}
        session_id = party.get("sessionId")
        if party.get("kind") != "chat" or not session_id:
            raise LifecycleRefused("This Crew member doesn't have a chat Fire can open.")
        self.lane._require_allowed(session_id)
        try:
            return await self.activate(session_id)
        except HandoffChatMissing:
            return await self.lane.reopen_chat(session_id)

    async def handoff_status(self, session_id: str) -> dict:
        self.lane._require_allowed(session_id)
        return await self.call("agentSession.handoffStatus", {"sessionId": session_id})

    async def vault_record(self, session_id: str) -> dict:
        self.lane._require_allowed(session_id)
        matching = next((row for row in await self.lane.lifecycle._vault_sessions(self.lane._chat.rpc)
                         if row["structuredSession"].get("sessionId") == session_id), {})
        if not matching:
            self.lane.lifecycle.forget_vault()
            matching = next((row for row in await self.lane.lifecycle._vault_sessions(self.lane._chat.rpc)
                             if row["structuredSession"].get("sessionId") == session_id), {})
        return matching

    async def reveal(self, session_id: str, kind: str) -> dict:
        record = await self.vault_record(session_id)
        if record.get("executionHostId") not in (None, "local"):
            raise LifecycleRefused("That saved path is on another host.")
        path = {"log": record.get("filePath"), "workspace": record.get("cwd"),
                "artifacts": record.get("antigravityArtifactPath")}.get(kind)
        if not isinstance(path, str) or not os.path.isabs(path) or not os.path.exists(path):
            raise LifecycleRefused("That saved path is unavailable.")
        from fire_engine.desktop_platform import opening_allowed
        if not opening_allowed():
            raise LifecycleRefused("This Fire instance does not open local apps.")
        from fire_engine.file_links import run_open

        if await run_open("-R", path) != 0:
            raise LifecycleRefused("The file manager couldn't reveal it.")
        return {"ok": True}

    async def preview(self, session_id: str) -> dict:
        matching = await self.vault_record(session_id)
        memo = self.lane.lifecycle.recent_closed.get(session_id, {})
        page = await self.lane._chat.history(session_id, 30)
        worktree = (matching.get("structuredSession") or {}).get("workspaceId") or memo.get("workspaceId")
        title = matching.get("title") or (memo.get("view") or {}).get("title")
        provider_id, agent = matching.get("sessionId"), matching.get("agent")
        items = page.get("items") or []
        if provider_id and agent in ("codex", "claude"):
            try:
                resolved = await self.call("aiVault.resolveSessionTitles", {
                    "requests": [{"agent": agent, "sessionId": provider_id}],
                })
                named = next((row for row in resolved.get("titles") or [] if row.get("sessionId") == provider_id), {})
                if named.get("kind") == "named":
                    title = named.get("title") or title
            except (OrcaCallError, OrcaUnavailable):
                pass  # the vault listing still has its title
        if not items and provider_id and agent and matching.get("filePath"):
            try:
                saved = await self.call("nativeChat.readSession", {
                    "agent": agent, "sessionId": provider_id, "transcriptPath": matching["filePath"], "limit": 30,
                })
                items = [
                    {"itemId": row.get("id"), "body": {"kind": "message", "role": row["role"], "blocks": row.get("blocks", [])}}
                    for row in saved.get("messages") or []
                    if row.get("role") in ("user", "assistant")
                ]
            except (OrcaCallError, OrcaUnavailable):
                pass  # structured history remains the primary source
        prompts = []
        visible_items = []
        for row in items:
            body = row.get("body") or {}
            if body.get("role") == "user" and not body.get("from"):
                text = item_text(row)
                if prompt := _human_prompt(text):
                    prompts.append(prompt)
                elif text:
                    continue
            visible_items.append(row)
        return {
            "title": title,
            "agent": agent or (memo.get("view") or {}).get("agent"),
            "model": matching.get("model"),
            "branch": matching.get("branch"),
            "createdAt": matching.get("createdAt"),
            "updatedAt": matching.get("updatedAt") or matching.get("modifiedAt"),
            "totalTokens": matching.get("totalTokens"),
            "firstPrompt": _human_prompt(matching.get("firstUserPrompt")) or (prompts[0] if prompts and not page.get("hasOlder") else None),
            "recentPrompt": _human_prompt(matching.get("lastUserPrompt")) or (prompts[-1] if prompts else None),
            "providerSessionId": matching.get("sessionId"),
            "workspaceId": worktree,
            "cwd": matching.get("cwd"),
            "logPath": matching.get("filePath"),
            "artifactPath": matching.get("antigravityArtifactPath"),
            "localFiles": matching.get("executionHostId") in (None, "local"),
            "resumeCommand": matching.get("resumeCommand"),
            "items": [normalize_item(item) for item in visible_items],
            "subagents": [
                {"id": row["id"], "name": row.get("name") or row.get("agentType") or "Subagent"}
                for entry in page.get("subagentRoster") or []
                if isinstance(entry, dict)
                for row in [entry.get("entry") or entry]
                if isinstance(row, dict) and isinstance(row.get("id"), str)
            ],
        }


def mount(app) -> None:
    def controls() -> ChatControls:
        return ChatControls(app.state.lane)

    async def reply(operation, *args, **kwargs):
        try:
            return await operation(*args, **kwargs)
        except PermissionError:
            return JSONResponse({"error": "That chat is outside this Fire instance's scope."}, status_code=403)
        except HandoffChatMissing:
            return JSONResponse({"error": "Orca does not have that chat open."}, status_code=404)
        except LifecycleRefused as exc:
            return JSONResponse({"error": str(exc)}, status_code=409)
        except (OrcaCallError, OrcaUnavailable) as exc:
            logger.info("Live chat control %s: %s", operation.__name__, exc)
            return JSONResponse({"error": "Orca couldn't complete that action."}, status_code=503)

    @app.post("/api/orca/chat-tabs/{session_id}/props")
    async def set_props(session_id: str, patch: dict):
        return await reply(controls().set_tab_props, session_id, patch)

    @app.post("/api/orca/chat-tabs/{session_id}/activate")
    async def activate(session_id: str):
        return await reply(controls().activate, session_id)

    @app.post("/api/orca/chat-tabs/{session_id}/split")
    async def split(session_id: str, body: dict):
        return await reply(controls().split, session_id, body.get("direction"))

    @app.post("/api/chats/{session_id}/fork")
    async def fork(session_id: str):
        return await reply(controls().fork, session_id)

    @app.post("/api/chats/{session_id}/regenerate-name")
    async def regenerate(session_id: str):
        return await reply(controls().regenerate, session_id)

    @app.get("/api/orca/crew/{session_id}/auto-close")
    async def worker_auto_close(session_id: str):
        return await reply(controls().worker_auto_close, session_id)

    @app.post("/api/orca/crew/{session_id}/auto-close")
    async def allow_worker_auto_close(session_id: str):
        return await reply(controls().worker_auto_close, session_id, change=True)

    @app.get("/api/orca/crew/{session_id}/address")
    async def address(session_id: str):
        return await reply(controls().address, session_id)

    @app.post("/api/orca/crew/open")
    async def open_party(body: dict):
        address = body.get("address")
        return await reply(controls().open_party, address if isinstance(address, str) else "")

    @app.get("/api/chats/{session_id}/handoff-status")
    async def handoff_status(session_id: str):
        return await reply(controls().handoff_status, session_id)

    @app.get("/api/chats/{session_id}/closed-preview")
    async def preview(session_id: str):
        return await reply(controls().preview, session_id)

    @app.post("/api/chats/{session_id}/reveal-saved-location")
    async def reveal_saved_location(session_id: str, body: dict):
        kind = body.get("kind")
        return await reply(controls().reveal, session_id, kind if isinstance(kind, str) else "")
