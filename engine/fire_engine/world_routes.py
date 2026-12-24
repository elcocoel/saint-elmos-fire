"""The world model's shape on the engine (packages/saint-elmo-contract).

Two routes beside the existing ones; no existing route, name or behaviour changes:

* ``GET /api/world``: the entities the engine holds today, each ``{ref: {home, kind, id}, entity}``, the entity in
  ``world.schema.json``'s shape (packages/saint-elmo-contract/world/schema) with its ``source``. Built from the engine's
  own answers, read in process: ``/api/homes`` (homes), ``/api/tree`` (Orca's workspaces, repos, chats, unheard
  replies), ``/api/homes/{home}/tree`` (every other home's, through the contract), ``/api/usage`` (usage pools) and
  ``/api/surface`` (Fire's doors). Scope: ``?home=orca`` and ``?kind=chat`` (each comma-separated, both optional);
  only the reads a scope needs run. A read that fails is listed under ``unavailable`` with its reason, never as an
  empty "all fine".
* ``GET /api/commands`` and ``POST /api/commands``: Agency's call and answer (``{operation, action, arguments}`` in,
  ``{ok, code, message, result, door}`` out; world/schema/commands.schema.json). ``discover`` lists every command the
  families (world/families/*.json) mark done or partial whose engine route this door serves; ``invoke`` runs that route's
  existing handler, in process, with the caller's own headers, so every handler keeps its own checks. A home write
  stays ``agency: false``: from an agent (the agent token, an ``Authorization`` header) it is refused here.

Orca data commands and snapshots use the same gated RPC connection as the engine's other Orca calls.
"""
from __future__ import annotations

import asyncio
import base64
import json
import logging
import os
import re
import time
from functools import lru_cache, partial
from pathlib import Path
from typing import Any
from urllib.parse import quote, urlencode

from fastapi import Query, Request
from fastapi.responses import JSONResponse

from fire_engine import agent_arguments, preview_mode, preview_settings, shortcut_preferences
from fire_engine.app_catalogue import APPS, says
from fire_engine.homes.client import agent_request
from fire_engine import (
    mcp_configs, mcp_connectors, mcp_inventory, mcp_registration, orca_activity, orca_checks, orca_history, orca_integrations,
    orca_live, orca_owned_settings, orca_screen_settings, orca_settings_apply, orca_world,
    orca_world_admin, pane_cards, rail_preferences, terminal_menu, world_chat, world_files, world_home,
)

logger = logging.getLogger(__name__)

ROOT = Path(__file__).resolve().parents[2]  # the fire repo root
FAMILIES = ROOT / "packages" / "saint-elmo-contract" / "world" / "families"

#: The kinds this engine fills today, and the world.schema.json definition each one is checked against.
KINDS = {
    "projectTreeNode": "ProjectTreeNode",
    "sessionNavigationNode": "SessionNavigationNode",
    "capability": "Capability",
    "capabilityListing": "CapabilityListing",
    "messagingPlatform": "MessagingPlatform",
    "artifact": "Artifact",
    "home": "Home", "repo": "Repo", "project": "Project", "workspace": "Workspace", "chat": "Chat",
    "workspaceDirectory": "WorkspaceDirectory",
    **world_files.KINDS,
    "shortcutSource": "ShortcutSource", "shortcutPreferences": "ShortcutPreferences",
    "agentKind": "AgentKind", "account": "Account", "usagePool": "UsagePool", "workUsage": "WorkUsage",
    "sessionUsage": "SessionUsage",
    "sessionContext": "SessionContext",
    "sessionTasks": "SessionTasks",
    "nativeNotificationProfile": "NativeNotificationProfile", "notificationEvent": "NotificationEvent",
    "notice": "Notice", "door": "Door", "hostTab": "HostTab", "pane": "Pane", "paneAgent": "PaneAgent",
    "orcaCapability": "OrcaCapability", "automationBlueprint": "AutomationBlueprint",
    "terminal": "Terminal", "gitStatus": "GitStatus", "gitHistory": "GitHistory", "reviewChecks": "ReviewChecks",
    "providerConversation": "ProviderConversation", "settingsScope": "SettingsScope", "settingsForm": "SettingsForm", "instructionRule": "InstructionRule",
    "permissionScope": "PermissionScope",
    "kanbanBoard": "KanbanBoard", "kanbanCard": "KanbanCard",
    **orca_integrations.KINDS,
    **orca_screen_settings.KINDS,
    **orca_world_admin.KINDS,
    "agentSkill": "AgentSkill",
    "backgroundAgentGroup": "BackgroundAgentGroup",
    "modelChoice": "ModelChoice",
    "mcpServer": "McpServer",
    **mcp_connectors.KINDS,
    "languageServer": "LanguageServer",
    "executionEnvironment": "ExecutionEnvironment",
    "instructionScope": "InstructionScope",
    "memoryScope": "MemoryScope",
    "hookScope": "HookScope",
    "authScope": "AuthScope",
    "memorySource": "MemorySource",
    "sessionCheckpoint": "SessionCheckpoint",
    "sessionPlan": "SessionPlan",
    "recordedTool": "RecordedTool",
    "nativeCommand": "NativeCommand",
    **world_chat.KINDS, "sessionTreeNode": "SessionTreeNode",
    "usageReport": "UsageReport", "modelScope": "ModelScope", "serviceIntegration": "ServiceIntegration",
}
#: Which engine read fills which kinds.
TREE_KINDS = {"repo", "project", "workspace", "chat", "agentKind", "notice", "hostTab"}
#: Agency's answer codes (commands.schema.json#/$defs/Answer).
STATUS_WORDS = {"working", "blocked", "waiting", "done", "failed", "idle"}
AGENT_ID = re.compile(r"^[a-z0-9][a-z0-9-]*$")
#: A home's row state (fire_engine/orca_home.py, fire_engine/homes/supervisor.py) as the world's one connection word.
CONNECTION = {"connected": "connected", "starting": "starting", "waiting": "waiting", "unreachable": "unreachable",
              "reconnecting": "reconnecting", "not connected": "notOpen", "available": "off", "off": "off", "absent": "absent"}
USAGE_WINDOWS = ("session", "weekly", "fableWeekly", "monthly")
DOOR_KINDS = {"fire", "hud"}
PANE_KINDS = {"pane", "paneAgent"}
FORWARDED = ("host", "origin", "cookie", "authorization", "x-fire-action", "user-agent")
MAX_BODY = 64 * 1024
AGENT_REFUSAL = "Home writes aren't offered to agents yet: the user's own buttons in Fire do them."
USER_ONLY = "This command needs the user in Fire."
CONFIRM_REFUSAL = "Your user confirms this one in Fire: ask your user to do it in Fire."
AGENT_MARK = b"Agent fire-relay"  # what an agent's inner call carries (call_route): marks it, proves nothing


# ── the engine's own routes, read in process ────────────────────────────────


async def call_route(app, request: Request | None, method: str, path: str, *, query: dict | None = None,
                     body: Any = None, file_bytes: bool = False, agent: bool = False) -> tuple[int, Any]:
    """One request to this door's own app (inside its guard, which the outer call already passed), with the caller's
    headers. Answers (status, JSON or text). ``agent``: the call is an agent's (the agents' door, fire_engine/world_relay.py),
    whatever its headers; an agent's call stays an agent's through every call it makes in turn."""
    headers: list[tuple[bytes, bytes]] = []
    if request is not None:
        for name in FORWARDED:
            value = request.headers.get(name)
            if value is not None:
                headers.append((name.encode("latin-1"), value.encode("latin-1")))
    is_agent = bool(agent or (request is not None and _from_agent(request)))
    if is_agent and not any(name == b"authorization" for name, _ in headers):
        # The engine's routes know an agent by this header (and agent_request): an agent's call through the agents'
        # door carries it on an engine without a token too. Never a credential: the guard is already behind us.
        headers.append((b"authorization", AGENT_MARK))
    payload = b""
    if body is not None:
        payload = json.dumps(body).encode("utf-8")
        headers.append((b"content-type", b"application/json"))
        headers.append((b"content-length", str(len(payload)).encode()))
    raw_path = path.split("?", 1)[0]
    scope = {
        "type": "http", "asgi": {"version": "3.0"}, "http_version": "1.1", "method": method.upper(),
        "scheme": "http", "path": _unquote(raw_path), "raw_path": raw_path.encode("latin-1"),
        "query_string": urlencode(query or {}, doseq=True).encode("latin-1"), "headers": headers,
        "server": (request.url.hostname or "127.0.0.1", request.url.port or 80) if request is not None else ("127.0.0.1", 80),
        "client": ("127.0.0.1", 0), "root_path": "", "app": app,
        "state": {"fire_agent": is_agent},
    }
    sent = {"done": False}

    async def receive():
        if sent["done"]:
            return {"type": "http.disconnect"}
        sent["done"] = True
        return {"type": "http.request", "body": payload, "more_body": False}

    status = {"code": 500}
    chunks: list[bytes] = []

    async def send(message):
        if message["type"] == "http.response.start":
            status["code"] = message["status"]
        elif message["type"] == "http.response.body":
            chunks.append(message.get("body", b""))

    mark = agent_request.set(True) if is_agent else None
    try:
        await app(scope, receive, send)
    finally:
        if mark is not None:
            agent_request.reset(mark)
    data = b"".join(chunks)
    if file_bytes and 200 <= status["code"] < 300:
        return status["code"], {"contentBase64": base64.b64encode(data).decode("ascii")}
    text = data.decode("utf-8", "replace")
    try:
        return status["code"], json.loads(text) if text else None
    except ValueError:
        return status["code"], text


def _unquote(path: str) -> str:
    from urllib.parse import unquote

    return unquote(path)


# ── the world: projections of the engine's answers ──────────────────────────


def _source(name: str, at: int, version: Any = None) -> dict:
    out = {"via": "engine", "name": name, "at": at}
    if isinstance(version, (int, str)) and not isinstance(version, bool):
        out["version"] = version
    return out


def _entry(kind: str, entity: dict) -> dict:
    return {"ref": {"home": entity["home"], "kind": kind, "id": entity["id"]}, "entity": entity}


def home_entities(rows: list[dict], at: int) -> list[dict]:
    out = []
    for row in rows:
        home_id = str(row.get("id") or "")
        if not AGENT_ID.match(home_id):
            continue
        entity = {"home": home_id, "id": home_id, "source": _source("GET /api/homes", at), "raw": row}
        if isinstance(row.get("name"), str):
            entity["name"] = row["name"]
        if isinstance(row.get("agent"), str) and AGENT_ID.match(row["agent"]):
            entity["agent"] = row["agent"]
        connection = CONNECTION.get(str(row.get("state") or ""))
        if connection:
            entity["connection"] = connection
        if isinstance(row.get("reason"), str) and row["reason"]:
            entity["reason"] = row["reason"]
        if isinstance(row.get("builtIn"), bool):
            entity["builtIn"] = row["builtIn"]
        if isinstance(row.get("version"), str):
            entity["version"] = row["version"]
        if row.get("sections"):
            entity["sections"] = row["sections"]
        out.append(_entry("home", entity))
    return out


def tree_entities(home: str, tree: dict, at: int, route: str) -> list[dict]:
    """A home's panel tree (projects › workspaces › chats, nested by parent) as repos or projects, workspaces, chats,
    the agents those chats run, and a notice per unheard reply."""
    out: list[dict] = []
    agents: dict[str, dict] = {}
    version = tree.get("capturedAt")
    src = _source(route, at, version)

    def chat(row: dict, workspace: str, *, closed: bool = False, hidden: bool = False) -> None:
        session_id = str(row.get("sessionId") or row.get("id") or "")
        if not session_id:
            return
        entity: dict = {"home": home, "id": session_id, "source": src, "workspace": workspace, "raw": row}
        if isinstance(row.get("title"), str):
            entity["title"] = row["title"]
        agent = row.get("agent")
        if isinstance(agent, str) and AGENT_ID.match(agent):
            entity["agent"] = agent
            agents.setdefault(agent, {"home": home, "id": agent, "label": agent, "available": "unknown",
                                      "surfaces": ["chat"], "source": src})
        if row.get("state") in STATUS_WORDS:
            entity["status"] = row["state"]
        if isinstance(row.get("background"), bool):
            entity["background"] = row["background"]
        if isinstance(row.get("outcome"), str):
            entity["turnOutcome"] = row["outcome"]
        if isinstance(row.get("lastActiveAt"), int) and not isinstance(row.get("lastActiveAt"), bool):
            entity["lastActiveAt"] = row["lastActiveAt"]
        if closed:
            entity["closed"] = True
        out.append(_entry("chat", entity))
        tab = row.get("tab")
        if home == "orca" and isinstance(tab, dict):
            out.append(_entry("hostTab", {
                "home": home, "id": tab["id"], "workspace": workspace, "type": "agent-session",
                "title": row.get("title") or "Chat", "chat": session_id, "pinned": tab["pinned"],
                "color": tab["color"], "source": src,
            }))
        mark = row.get("attention")
        if isinstance(mark, dict):
            notice = {"home": home, "chat": session_id, "source": {
                "via": "orca-stream", "name": "agentSession.subscribeTurnCompletions", "at": at,
            }, **mark}
            out.append(_entry("notice", notice))
        if row.get("unheard") is True and not closed and not hidden:
            notice = {"home": home, "id": f"{session_id}:unheard", "kind": "turnCompleted", "chat": session_id,
                      "source": src}
            if isinstance(row.get("title"), str):
                notice["title"] = row["title"]
            out.append(_entry("notice", notice))

    def workspace(node: dict, project: str, parent: str | None) -> None:
        ws_id = str(node.get("id") or "")
        if not ws_id:
            return
        flags = {k: node[k] for k in ("pinned", "unread", "unregistered", "archived") if isinstance(node.get(k), bool)}
        if isinstance(node.get("status"), str) or node.get("status") is None:
            flags["status"] = node.get("status")
        if node.get("lastActivityAt") is None or (isinstance(node.get("lastActivityAt"), int)
                                                   and not isinstance(node.get("lastActivityAt"), bool)):
            flags["lastActivityAt"] = node.get("lastActivityAt")
        if node.get("hiddenInOrca") is True or node.get("hiddenInHome") is True:
            flags["hiddenInHome"] = True
        entity = {"home": home, "id": ws_id, "name": str(node.get("name") or ws_id), "project": project,
                  "parent": parent, "flags": flags, "source": src,
                  "raw": {k: v for k, v in node.items() if k not in ("chats", "closed", "hidden", "children")}}
        for key in ("path", "branch", "kind", "repo", "machine", "comment"):
            if isinstance(node.get(key), str):
                entity[key] = node[key]
        if isinstance(node.get("sleeping"), bool):
            entity["sleeping"] = node["sleeping"]
        if node.get("removalFailed") is True:
            entity["removalFailed"] = True
        out.append(_entry("workspace", entity))
        for row in node.get("chats") or []:
            if isinstance(row, dict):
                chat(row, ws_id)
        for row in node.get("hidden") or []:
            if isinstance(row, dict):
                chat(row, ws_id, hidden=True)
        for row in node.get("closed") or []:
            if isinstance(row, dict):
                chat(row, ws_id, closed=True)
        for child in node.get("children") or []:
            if isinstance(child, dict):
                workspace(child, project, ws_id)

    for project in tree.get("projects") or []:
        if not isinstance(project, dict):
            continue
        project_id = str(project.get("id") or "")
        if not project_id:
            continue
        repo = project_id.startswith("repo:")
        entity = {"home": home, "id": project_id[len("repo:"):] if repo else project_id, "source": src,
                  "raw": {k: v for k, v in project.items() if k != "workspaces"}}
        if entity["id"] and project_id not in ("other", "bots"):  # groups Fire makes, not the home's projects
            if isinstance(project.get("name"), str):
                entity["name"] = project["name"]
            out.append(_entry("repo" if repo else "project", entity))
        for node in project.get("workspaces") or []:
            if isinstance(node, dict):
                workspace(node, project_id, None)
    out.extend(_entry("agentKind", a) for a in agents.values())
    return out


def usage_entities(body: dict, at: int) -> list[dict]:
    if not isinstance(body, dict) or not body.get("ok") or body.get("off"):
        return []
    home = "fire" if body.get("orcaOff") else "orca"  # orcaOff: the strip is the other apps' alone, merged by Fire
    read_at = body.get("readAt") if isinstance(body.get("readAt"), int) else at
    out = []
    for provider, limits in (body.get("rateLimits") or {}).items():
        if not isinstance(limits, dict):
            continue
        windows = []
        for name in USAGE_WINDOWS:
            window = limits.get(name)
            if isinstance(window, dict):
                windows.append({"name": name, **{k: window[k] for k in ("usedPercent", "windowMinutes", "resetsAt")
                                                 if k in window}})
        out.append(_entry("usagePool", {"home": home, "id": provider, "provider": provider, "windows": windows,
                                        "readAt": read_at, "source": _source("GET /api/usage", at, read_at),
                                        "raw": limits}))
    return out


def door_entities(body: dict, at: int) -> list[dict]:
    if not isinstance(body, dict):
        return []
    open_doors = set(body.get("doors") or [])
    out = []
    for name in body.get("known") or []:
        if not isinstance(name, str) or not name:
            continue
        entity = {"home": "fire", "id": name, "source": _source("GET /api/surface", at),
                  "raw": {"open": name in open_doors, "current": body.get("current") == name}}
        kind = name.split("@", 1)[0]
        if kind in DOOR_KINDS:
            entity["kind"] = kind
        out.append(_entry("door", entity))
    return out


def _scope(raw: str | None) -> set[str] | None:
    if raw is None or not raw.strip():
        return None
    return {p.strip() for p in raw.split(",") if p.strip()}


async def world_snapshot(app, request: Request | None, *, homes: set[str] | None = None,
                         kinds: set[str] | None = None, workspace: str | None = None,
                         integration_scope: orca_integrations.Scope | None = None,
                         screen_app: str | None = None, refresh: bool = False, window: str | None = None,
                         chat: str | None = None, orca_scope: dict | None = None, gallery: dict | None = None) -> dict:
    at = int(time.time() * 1000)
    entities: list[dict] = []
    unavailable: list[dict] = []
    wants = (lambda k: kinds is None or k in kinds)
    wants_home = (lambda h: homes is None or h in homes)

    def failed(route: str, home: str | None, status: int, body: Any) -> None:
        reason = body.get("error") or body.get("message") if isinstance(body, dict) else body
        unavailable.append({"source": route, **({"home": home} if home else {}), "status": status,
                            "reason": str(reason or f"HTTP {status}")[:400]})

    mcp = bool(chat is None and kinds and kinds & (mcp_connectors.KINDS.keys() | {"mcpServer"}) and mcp_connectors.enabled())
    owner = (request is None or not _from_agent(request)) and getattr(getattr(app.state, "lane", None), "allowed", None) is None
    if chat is None and not workspace and kinds and kinds & shortcut_preferences.KINDS:
        for kind, row in shortcut_preferences.rows(homes, kinds):
            if kind == "shortcutSource" and owner and kinds == {"shortcutSource"} and homes and len(homes) == 1:
                rpc = orca_world.rpc_for(app) if row["home"] == "orca" else None
                row.update(await asyncio.to_thread(shortcut_preferences.observe, row, None, getattr(rpc, "runtime_json", None)))
            entities.append(_entry(kind, {**row, "source": _source("GET /api/world", at)}))
        if wants_home("fire") and kinds and "shortcutPreferences" in kinds:
            preferences = getattr(app.state, "shortcut_preferences", None)
            if not owner:
                failed("Shortcut settings", "fire", 403, USER_ONLY)
            elif preferences is None:
                failed("Shortcut settings", "fire", 503, "Fire’s shortcut settings are unavailable.")
            else:
                try:
                    saved = await asyncio.to_thread(preferences.read)
                    entities.append(_entry("shortcutPreferences", {
                        **saved, "home": "fire", "id": "keyboard", "source": _source("GET /api/world", at),
                    }))
                except (OSError, ValueError):
                    failed("Shortcut settings", "fire", 503, "Fire couldn’t read its shortcut settings.")
    if mcp and not owner:
        failed("MCP inventory", None, 403, "MCP settings require the owner’s session.")
        mcp = False

    relay = getattr(app.state, "surface", None)
    if chat is None and kinds and kinds & PANE_KINDS:
        page = relay.page_for("fire", window) if relay else None
        if page:
            census = {"operation": "paneCensus"}
            if window and request is not None and not _from_agent(request):
                census["arguments"] = {"everywhere": True}  # the page's own board lists the app's agents in no pane too
            answer = await relay.command("fire", census, arrived="fire", tab=page.tab, timeout_s=2)
            result = answer.get("result") if answer.get("ok") else None
            if isinstance(result, dict) and isinstance(result.get("entities"), list):
                cards = []
                allowed = getattr(getattr(app.state, "lane", None), "allowed", None)
                for row in result["entities"]:
                    ref = row.get("ref") if isinstance(row, dict) else None
                    entity = row.get("entity") if isinstance(row, dict) else None
                    if not isinstance(ref, dict) or not isinstance(entity, dict):
                        continue
                    kind, home = ref.get("kind"), ref.get("home")
                    if (isinstance(kind, str) and kind in PANE_KINDS and isinstance(home, str)
                            and wants(kind) and wants_home(home) and entity.get("window") == page.tab
                            and (not workspace or entity.get("workspace") == workspace)):
                        if kind == "paneAgent" and allowed is not None and entity.get("chat") not in allowed:
                            continue
                        entity = {**entity, "source": _source("GET /api/world", at)}
                        entities.append(_entry(kind, entity))
                        if kind == "paneAgent" and home == "orca" and all(
                                isinstance(entity.get(key), str) for key in ("chat", "workspace")):
                            cards.append(entity)
                await pane_cards.enrich(app, cards)
            else:
                failed("Fire pane census", None, 503, answer)
        else:
            failed("Fire pane census", None, 503, "No Fire window is open for this pane census.")
    rows: list[dict] = []
    if chat is None and (mcp or wants("home") or (kinds is None or kinds & TREE_KINDS)):
        status, body = await call_route(app, request, "GET", "/api/homes")
        if status == 200 and isinstance(body, dict):
            rows = [r for r in body.get("homes") or [] if isinstance(r, dict)]
        else:
            failed("GET /api/homes", None, status, body)
        if wants("home"):
            entities += [e for e in home_entities(rows, at) if wants_home(e["ref"]["home"])]
    mcp_homes = [row for row in rows if row.get("state") == "connected" and wants_home(row["id"])] if mcp else []
    if chat is None and (kinds is None or kinds & TREE_KINDS):
        tree_homes = [str(r.get("id")) for r in rows if r.get("id")] or ["orca"]
        for home in tree_homes:
            if not wants_home(home) or not AGENT_ID.match(home):
                continue
            route = "GET /api/tree" if home == "orca" else f"GET /api/homes/{home}/tree"
            row = next((r for r in rows if r.get("id") == home), {})
            if home != "orca" and row.get("state") not in (None, "connected"):
                continue  # a home that isn't connected has no tree to read; its row says why
            status, body = await call_route(app, request, "GET", route.split(" ", 1)[1])
            if status == 200 and isinstance(body, dict):
                entities += [e for e in tree_entities(home, body, at, route) if wants(e["ref"]["kind"])]
            elif not (home == "orca" and row.get("state") not in (None, "connected")):
                failed(route, home, status, body)
    if wants_home("orca") and (wants("account") or wants("chat")):
        live = orca_live.hub()
        if live:
            if wants("account") and live.state.usage is not None:
                source = {"via": "orca-stream", "name": "accounts.subscribe", "at": live.state.usage["readAt"]}
                entities += [_entry("account", {"home": "orca", **row, "source": source}) for row in live.state.accounts]
            if wants("chat"):
                for entry in entities:
                    ref = entry["ref"]
                    if ref["kind"] == "chat" and ref["home"] == "orca":
                        usage = live.state.status.get(ref["id"], {}).get("usageLimitContinue")
                        if isinstance(usage, dict):
                            entry["entity"]["usageLimitContinue"] = usage
                        context = live.state.chats.get(ref["id"], {}).get("context")
                        if context is not None and live.state.streams.get("chat:" + ref["id"]) == "open":
                            entry["entity"].setdefault("options", {})["context"] = context
    rpc = orca_world.rpc_for(app)
    if wants_home("orca") and (rpc is not None or kinds is not None):
        if wants("terminal"):
            try:
                terminal_rows, truncated = await orca_world.terminals(rpc, at)
                entities += [_entry("terminal", row) for row in terminal_rows]
                if truncated:
                    failed("terminal.list", "orca", 206, "Orca returned a partial terminal census.")
            except orca_world.CallFailed as exc:
                failed("terminal.list", "orca", exc.status, str(exc))
        if wants("gitStatus"):
            try:
                rows, failures = await orca_world.git_statuses(rpc, at, workspace)
                entities += [_entry("gitStatus", row) for row in rows]
                unavailable += failures
            except orca_world.CallFailed as exc:
                failed("worktree.list", "orca", exc.status, str(exc))
        if workspace and wants("gitHistory"):
            try:
                entities.append(_entry("gitHistory", await orca_world.git_history(rpc, at, workspace)))
            except orca_world.CallFailed as exc:
                failed("git.history", "orca", exc.status, str(exc))
    if workspace and wants_home("orca") and kinds and "reviewChecks" in kinds:
        checks = await orca_checks.snapshot(rpc, workspace, at, refresh, failed)
        entities += [_entry("reviewChecks", row) for row in checks]
    if wants_home("orca") and any(wants(k) for k in (*world_chat.KINDS, "hostTab", "chat", "agentKind")):
        restricted = world_chat.OWNER_KINDS if request is not None and _from_agent(request) else set()
        if kinds:
            for kind in sorted(kinds & restricted):
                failed(kind, "orca", 403, "This Orca data requires the owner's session.")
        added = await world_chat.entities(app, entities, at, lambda kind: wants(kind) and kind not in restricted, failed)
        by_ref = {(r["ref"]["home"], r["ref"]["kind"], r["ref"]["id"]): r for r in entities}
        for row in added:
            ref = row["ref"]
            key = (ref["home"], ref["kind"], ref["id"])
            by_ref[key] = row
        entities = list(by_ref.values())
    if wants("usagePool"):
        status, body = await call_route(app, request, "GET", "/api/usage")
        if status == 200 and isinstance(body, dict):
            entities += [e for e in usage_entities(body, at) if wants_home(e["ref"]["home"])]
        elif wants_home("orca"):
            failed("GET /api/usage", "orca", status, body)
    if wants("door") and wants_home("fire"):
        status, body = await call_route(app, request, "GET", "/api/surface")
        if status == 200 and isinstance(body, dict):
            entities += door_entities(body, at)
        else:
            failed("GET /api/surface", "fire", status, body)
    if workspace and wants_home("orca"):
        file_kinds = set(world_files.KINDS) if kinds is None else kinds & world_files.KINDS.keys()
        if file_kinds:
            file_entities, file_unavailable = await world_files.snapshot(app, workspace, file_kinds, at)
            entities += file_entities
            unavailable += file_unavailable
    if wants_home("orca") and kinds and "orcaCapability" in kinds:
        for capability in native_capabilities():
            entities.append(_entry("orcaCapability", {
                **capability, "home": "orca", "source": _source("GET /api/world", at),
            }))
    if wants_home("orca"):
        entities += await orca_integrations.snapshot(rpc, kinds,
                                                     integration_scope or orca_integrations.Scope(), at, failed,
                                                     owner=request is None or not _from_agent(request))
        if request is None or not _from_agent(request):
            extra, absent = await orca_screen_settings.snapshot(app, kinds, at, screen_settings_projections(),
                                                                 screen_app=screen_app, workspace=workspace, refresh=refresh)
            entities += extra
            unavailable += absent
        elif kinds and kinds & orca_screen_settings.KINDS.keys():
            for kind in sorted(kinds & orca_screen_settings.KINDS.keys()):
                failed(kind, "orca", 403, "This Orca data requires the owner's session.")
    folder_attachments = workspace if workspace and workspace.startswith("folder:") and kinds == {"workspace"} else None
    if wants_home("orca") and (kinds is None or kinds & orca_world_admin.KINDS.keys()):
        rpc = orca_world_admin.rpc_for(app)
        if rpc is not None:
            admin, errors = await orca_world_admin.snapshot(
                rpc, FAMILIES, lambda kind: wants(kind) or bool(folder_attachments and kind == "workspaceLineage"),
                at, scope=orca_scope or {})
            if folder_attachments:
                orca_world_admin.mark_folder_attachments(admin, folder_attachments)
            entities = orca_world_admin.merge(entities, [row for row in admin if wants(row["ref"]["kind"])])
            unavailable.extend(errors)
    if wants_home("orca") and kinds and "settingsScope" in kinds and chat is None:
        rpc = orca_owned_settings.connection(app)
        if request is not None and _from_agent(request):
            failed("Orca settings", "orca", 403, "Orca settings require the owner's session.")
        elif rpc is None:
            failed("Orca settings", "orca", 503, "Orca's settings connection is unavailable.")
        else:
            try:
                entities.append(await orca_owned_settings.scope(rpc, (orca_scope or {}).get("repo"), at))
            except orca_world.CallFailed as exc:
                failed("Orca settings", "orca", exc.status, str(exc))
    if kinds and "nativeNotificationProfile" in kinds and chat is None:
        from fire_engine import notification_projection

        entities += [_entry("nativeNotificationProfile", row) for row in
                     await notification_projection.profiles(FAMILIES.parent / "notification-profiles", homes, at)]
    if kinds and "notificationEvent" in kinds:
        feed = getattr(app.state, "notification_feed", None)
        if feed is not None:
            for _, event in feed.recent:
                if wants_home(event["home"]) and (chat is None or chat == event.get("chat")):
                    entities.append(_entry("notificationEvent", {**event, "source": _source(event["source"], event["at"])}))
    native_homes = await world_home.snapshot(app, homes, kinds, chat, at, request is not None and _from_agent(request),
                                            failed, workspace=workspace, query=(orca_scope or {}).get("query"),
                                            gallery=gallery, probe_mcp=mcp and refresh,
                                            passive_mcp=mcp and bool(kinds & mcp_connectors.KINDS.keys()))
    if mcp:
        observed: dict[str, list[dict]] = {}
        for row in native_homes:
            if row["ref"]["kind"] == "mcpServer":
                observed.setdefault(row["ref"]["home"], []).append(row["entity"])
        native_homes = [row for row in native_homes if row["ref"]["kind"] != "mcpServer"]
        if wants_home("fire"):
            mcp_homes.append({"id": "fire", "name": "Fire"})
        workspaces = []
        if any(row["id"] == "orca" for row in mcp_homes):
            workspaces, missing = await mcp_connectors.orca_folders(orca_world.rpc_for(app))
            if missing:
                failed("MCP inventory", "orca", 503, "Some of Orca’s local workspaces are unavailable.")
        data = await mcp_connectors.project_rows(app, mcp_homes, workspaces, observed, at, _entry)
        entities += [row for row in data if wants(row["ref"]["kind"])]
        if wants("mcpPreferences") and wants_home("fire"):
            preferences = getattr(app.state, "mcp_preferences", None)
            try:
                if preferences is None:
                    raise ValueError("MCP settings unavailable")
                saved = await asyncio.to_thread(preferences.read)
                entities.append(_entry("mcpPreferences", {"id": "preferences", "home": "fire", **saved,
                                                          "source": _source("MCP preferences", at)}))
            except (OSError, ValueError):
                failed("MCP preferences", "fire", 503, "Fire couldn’t read its MCP settings.")
    if native_homes:
        by_ref = {(r["ref"]["home"], r["ref"]["kind"], r["ref"]["id"]): r for r in entities}
        for row in native_homes:
            ref = row["ref"]
            key = (ref["home"], ref["kind"], ref["id"])
            base = by_ref.get(key, {}).get("entity", {})
            by_ref[key] = {"ref": ref, "entity": {**base, **row["entity"]}}
        entities = list(by_ref.values())
    return {"ok": True, "at": at, "scope": {"home": sorted(homes) if homes else None,
                                            "kind": sorted(kinds) if kinds else None,
                                            **({"workspace": workspace} if workspace else {}),
                                            **({"screenApp": screen_app} if screen_app else {}),
                                            **({"window": window} if window else {}),
                                            **({"chat": chat} if chat else {}),
                                            **{k: v for k, v in (orca_scope or {}).items() if v}},
            "entities": entities, "unavailable": unavailable}


PAGE_MAX = 2000
OFFSET_MAX = 100_000
FIELD_NAME = re.compile(r"^[A-Za-z_][A-Za-z0-9_]{0,63}$")


def page_of(body: dict, *, limit: int | None, offset: int, omit: list[str]) -> dict:
    """One page of a snapshot's entities (all of them without ``limit``), each without the ``omit`` fields."""
    entities = body["entities"]
    if limit is not None or offset:
        body["page"] = {"offset": offset, "limit": limit, "total": len(entities)}
        entities = entities[offset:offset + limit if limit is not None else None]
    if omit:
        entities = [{**row, "entity": {k: v for k, v in row["entity"].items() if k not in omit}} for row in entities]
    body["entities"] = entities
    return body


# ── commands: the families' list, each to its existing route ────────────────


@lru_cache(maxsize=1)
def native_capabilities() -> list[dict]:
    rows = []
    for path in sorted(FAMILIES.glob("*.json")):
        family = json.loads(path.read_text())
        frames = {event["orca"]: event["schema"] for event in family["events"]
                  if event.get("status") == "host-only"}
        for method, reason in family["out"].items():
            rows.append({"id": method, "family": family["family"], "reason": reason,
                         **({"frameSchema": frames[method]} if method in frames else {})})
    return rows


@lru_cache(maxsize=1)
def screen_settings_projections() -> list[tuple[str, dict]]:
    definition_kinds = {name: kind for kind, name in orca_screen_settings.KINDS.items()}
    out = []
    for name in ("screens", "settings", "hostServices", "notifications", "agents", "homes", "out", "chats"):
        path = FAMILIES / (name + ".json")
        if not path.is_file():
            continue
        for entity in json.loads(path.read_text()).get("entities", []):
            kind = definition_kinds.get(entity["name"])
            if kind:
                out.extend((kind, spec) for spec in entity.get("from", []) if "result" in spec["records"])
    return out


def load_commands(folder: Path = FAMILIES) -> dict[str, dict]:
    """Every command the families mark done or partial that names an engine route, by name."""
    out: dict[str, dict] = {}
    for f in sorted(folder.glob("*.json")) if folder.is_dir() else []:
        try:
            family = json.loads(f.read_text())
        except (OSError, ValueError):
            logger.warning("world: %s is not readable JSON; its commands are left out", f.name)
            continue
        for c in family.get("commands") or []:
            if not isinstance(c, dict) or c.get("status") not in ("done", "partial"):
                continue
            route = c.get("engine")
            if not isinstance(route, str) or " " not in route or not isinstance(c.get("name"), str):
                continue
            out.setdefault(c["name"], {**c, "family": family.get("family", f.stem)})
    return out


def served_routes(app) -> list[tuple[frozenset, re.Pattern]]:
    """This app's (method, path) routes, the page's catch-all left out."""
    out = []
    for route in app.routes:
        methods, path = getattr(route, "methods", None), getattr(route, "path", None)
        if methods and path and "{path:path}" not in path:
            out.append((frozenset(methods), re.compile("^" + re.sub(r"\{[^}]+\}", "[^/]+", path) + "$")))
    return out


def has_route(routes, engine: str) -> bool:
    method, template = engine.split(" ", 1)
    sample = re.sub(r"\{[^}]+\}", "x", template.split("?", 1)[0])
    return any(method.upper() in methods and rx.match(sample) for methods, rx in routes)


def _from_agent(request: Request) -> bool:
    """The agent token's call (window tools, the agents of another app on this engine): an Authorization header. The user's own page sends the
    session cookie and never one (fire_engine/homes/routes.py window-tools reads it the same way). Also an agent's call the
    agents' door relays here in process (call_route's ``agent``), which carries no token where the engine has none."""
    return "authorization" in request.headers or bool(request.scope.get("state", {}).get("fire_agent"))


def _agent_refused(entry: dict) -> bool:
    """What an agent may not run: what needs the owner's own session (userOnly), any write not offered to agents (each
    write is marked agency true or false, with its rule in world/agency-rules.json), and, until Fire can ask the user, a
    write the user confirms."""
    if entry.get("userOnly") is True:
        return True
    return entry.get("effect") in ("write", "destructive") and (
        entry.get("agency") is not True or entry.get("confirm") == "human")


@lru_cache(maxsize=1)
def agency_rules() -> dict[str, dict]:
    try:
        return json.loads((FAMILIES.parent / "agency-rules.json").read_text()).get("rules") or {}
    except (OSError, ValueError):
        return {}


def agent_refusal(entry: dict) -> str:
    """What an agent is told when it may not run ``entry``: its rule's words, and to ask the user."""
    rule = agency_rules().get(str(entry.get("agencyRule")))
    if entry.get("userOnly") is True:
        return USER_ONLY
    if entry.get("agency") is True and entry.get("confirm") == "human":
        return CONFIRM_REFUSAL
    if rule and rule.get("class") == "user":
        return f"Your user's own: {rule['words']} Ask your user to do it in Fire."
    return AGENT_REFUSAL


def discover_entry(entry: dict, *, agent: bool) -> dict:
    out = {k: entry[k] for k in ("name", "family", "authority", "target", "effect", "status", "params", "result", "subscribe") if k in entry}
    out["confirm"] = entry.get("confirm", "none")
    out["agency"] = entry.get("agency") is True
    out["engine"] = entry["engine"]
    if entry.get("orcaCall") or entry.get("subscribe"):
        out["orca"] = entry["orca"]
        if entry.get("targetArgument"):
            out["targetArgument"] = entry["targetArgument"]
        if entry.get("targetPrefix"):
            out["targetPrefix"] = entry["targetPrefix"]
    if entry.get("homeMethod") and entry.get("targetArgument"):
        out["targetArgument"] = entry["targetArgument"]
    path = entry["engine"].split(" ", 1)[1]
    if path.startswith(orca_history.ROUTES) or path in (orca_checks.FIX_ROUTE, orca_checks.FIX_ROUTE + "/prepare"):
        out["targetArgument"] = entry["targetArgument"]
    out.update({k: entry[k] for k in ("params", "result", "userArguments") if k in entry})
    if entry["engine"].startswith("POST " + world_files.COMMAND_PREFIX):
        for key in ("targetArgument", "params", "result", "note"):
            if key in entry:
                out[key] = entry[key]
    if preview_mode.on() and not preview_mode.command_allowed(entry):
        # Listed as a writable connection lists it, so every control is drawn as it will look; invoking it is refused.
        out["support"] = {"state": "supported", "note": preview_mode.MESSAGE}
    elif agent and _agent_refused(entry):
        out["support"] = {"state": "denied", "reason": agent_refusal(entry)}
    else:
        out["support"] = {"state": "supported"}
    return out


PARAM = re.compile(r"\{([A-Za-z_][A-Za-z0-9_]*)\}")


def build_call(entry: dict, arguments: dict, target: dict | None) -> tuple[str, str, dict] | str:
    """The route's method, its path with the arguments put in, and what's left of them; or why it can't be built."""
    method, template = entry["engine"].split(" ", 1)
    left = dict(arguments)
    target_arg = entry.get("targetArgument")
    if isinstance(target_arg, str) and target_arg not in left and isinstance(target, dict):
        left[target_arg] = target.get("id")
    names = PARAM.findall(template)
    path = template
    for i, name in enumerate(names):
        value = left.pop(name, None)
        if value is None and i == 0 and isinstance(target, dict) and isinstance(target.get("id"), str):
            value = target["id"]
        if not isinstance(value, (str, int)) or isinstance(value, bool) or str(value) == "":
            return f"{entry['name']} needs {name} (an argument, or target.id)."
        path = path.replace("{" + name + "}", quote(str(value), safe=""), 1)
    return method.upper(), path, left


def _answer_code(status: int, body: Any) -> str | None:
    if isinstance(body, dict) and isinstance(body.get("code"), str):
        return body["code"]
    if status in (400, 422):
        return "invalid_arguments"
    if status == 403:
        return "refused"
    if status == 404:
        return "action_unavailable"
    if status == 409:
        return "refused"
    if status in (502, 503):
        return "not_supported"
    if status == 504:
        return "outcome_unknown"
    return "refused"


def _message(status: int, answer: Any) -> str:
    """The handler's own words; FastAPI's own 422 says which argument is missing or wrong."""
    if isinstance(answer, dict):
        detail = answer.get("detail")
        if isinstance(detail, list) and detail:
            return "; ".join(f"{'.'.join(str(p) for p in d.get('loc', [])[1:]) or 'body'}: {d.get('msg')}"
                             for d in detail if isinstance(d, dict))[:400]
        message = answer.get("error") or answer.get("message") or detail
    else:
        message = answer
    return str(message or f"HTTP {status}")[:400]


def _bad(message: str, code: str = "invalid_arguments", status: int = 400) -> JSONResponse:
    return JSONResponse({"ok": False, "code": code, "message": message}, status_code=status)


async def _set_rail_visibility(request: Request, target: dict | None, arguments: dict, door: str | None) -> JSONResponse:
    home, section, visible = (arguments.get(key) for key in ("home", "section", "visible"))
    if (target is not None or set(arguments) != {"home", "section", "visible"}
            or not isinstance(home, str) or not isinstance(section, str) or type(visible) is not bool):
        return _bad("Choose an app, a rail section, and whether to show it.")
    status, body = await call_route(request.app, request, "GET", "/api/homes")
    if status != 200 or not isinstance(body, dict):
        return _bad("Fire couldn’t read the connected apps.", "not_supported", 503)
    if not any(row["id"] == home and row["state"] == "connected"
               and any(item["id"] == section for item in row.get("sections", [])) for row in body.get("homes", [])):
        return _bad("Choose a rail section from a connected app.")
    preferences = getattr(request.app.state, "rail_preferences", None)
    if preferences is None:
        return _bad("Fire’s rail settings are unavailable.", "not_supported", 503)
    try:
        await asyncio.to_thread(preferences.set_visibility, home, section, visible)
    except (OSError, ValueError):
        return _bad("Fire couldn’t save this rail setting.", "not_supported", 503)
    return JSONResponse({"ok": True, "result": {"view": arguments, "status": 200}, **({"door": door} if door else {})})


async def _register_mcp(request, target, arguments, door):
    from fire_engine.homes.client import HomeRpcError

    if getattr(request.app.state.lane, "allowed", None) is not None:
        return _bad(USER_ONLY, "refused", 403)
    destination, source = arguments.get("app"), arguments.get("source")
    project_id = arguments.get("project")
    scoped = destination == "orca"
    remove, confirmation = arguments.get("remove", False), arguments.get("confirmation")
    scope = arguments.get("registrationScope")
    if (target is not None or not isinstance(destination, str) or destination not in mcp_registration.APPS
            or set(arguments) - {"app", "source", "remove", "confirmation", "registrationScope", "project"}
            or ("registrationScope" in arguments and not says(destination, "mcpByProfile"))
            or (scoped and (not isinstance(project_id, str) or not project_id or len(project_id) > 4096))
            or (not scoped and "project" in arguments)
            or not isinstance(source, dict) or set(source) - {"home", "id", "identity"}
            or not all(isinstance(source.get(key), str) and source[key] for key in ("home", "id"))
            or ("identity" in source and not isinstance(source["identity"], str))
            or type(remove) is not bool or (destination == source["home"]) != remove
            or (confirmation is not None and (not isinstance(confirmation, str) or len(confirmation) > 96))):
        return _bad("Choose a server and a writable app.")
    app = request.app
    store = getattr(app.state, "mcp_registrations", None)
    if store is None:
        return _bad("Fire’s MCP registrations are unavailable.", "not_supported", 503)
    status, body = await call_route(app, request, "GET", "/api/homes")
    if status != 200 or not isinstance(body, dict):
        return _bad("Fire couldn’t read the connected apps.", "not_supported", 503)
    homes = [row for row in body.get("homes", []) if row.get("state") == "connected"]
    label = mcp_registration.NATIVE_APPS.get(destination)
    connection = world_home._home(app, destination) if label and not scoped else None
    if label and (not scoped and connection is None or scoped and not any(home["id"] == "orca" for home in homes)):
        return _bad(f"Connect {label} before changing its MCP configuration.", "not_supported", 503)
    if says(destination, "mcpByProfile"):
        environment = mcp_inventory.obj(mcp_inventory.obj(connection.entry.get("recipe")).get("env"))
        profile = await asyncio.to_thread(mcp_registration.hermes_mcp.selected_profile, {**os.environ, **environment})
        if profile is None or scope != profile.scope:
            return _bad(f"The selected {label} profile changed. Reopen Connectors and MCPs to review it.", "refused", 409)

    async def native(params):
        if scoped:
            return await orca_mcp.change(rpc, project, initial, params)
        if says(destination, "mcpInProjects") and any(home["id"] == "orca" for home in homes):
            folders, incomplete = await mcp_connectors.orca_folders(orca_world.rpc_for(app))
            if incomplete:
                raise ValueError("Fire couldn’t check the connected projects for a conflicting MCP server.")
            params["workspaces"] = [str(folder) for folder in folders]
        return await connection.link.client.request(mcp_registration.NATIVE_METHOD, params, timeout_s=25)

    try:
        orca_mcp = mcp_registration.orca_mcp
        project_args = None
        projects = None
        if scoped:
            rpc = orca_world.rpc_for(app)
            projects = await orca_mcp.projects(rpc)
            project = projects.get(project_id)
            if project is None:
                raise ValueError("Choose a registered local Orca project.")
        declaration = await mcp_connectors.registration_source(
            app, homes, source, remove, destination, projects, project_id)
        if scoped:
            initial = await asyncio.to_thread(orca_mcp.snapshot, project, declaration[0], remove)
            revision = mcp_registration.digest(initial.text)
            project_args = (project.copy_id(), revision, initial.confirmation(project))
        result = await store.change(arguments, declaration, native if scoped or connection else None, project=project_args)
    except orca_world.CallFailed as exc:
        return _bad("Orca couldn’t verify the change to the project’s MCP configuration.", exc.code, exc.status)
    except ValueError as exc:
        return _bad(str(exc))
    except HomeRpcError as exc:
        if isinstance(exc.data, dict) and exc.data.get("reason") == "project":
            return _bad(exc.message, "refused", 409)
        return _bad(f"{label} already has this name or the registration changed." if isinstance(exc.data, dict) and exc.data.get("status") == 409
                    else f"{label} couldn’t verify the change to its MCP configuration.", "refused", 409)
    except (OSError, ConnectionError, TimeoutError):
        return _bad("Fire couldn’t verify the MCP configuration. Reopen Settings to check it.",
                    "outcome_unknown", 504)
    return JSONResponse({"ok": True, "result": {"view": result, "status": 200},
                         **({"door": door} if door else {})})


def mount(app) -> None:
    """GET /api/world, GET /api/commands and POST /api/commands on this door's app."""
    cache: dict = {}
    orca_integrations.mount_streams(app)
    world_home.mount(app)
    from fire_engine import terminal_routes
    terminal_routes.mount(app)
    settings_write = asyncio.Lock()
    voices = getattr(app.state, "chat_voices", None)
    if voices is not None:
        app.state.shortcut_preferences = shortcut_preferences.ShortcutPreferences(voices.state_root)
        shortcut_preferences.mount_file_actions(app)
        from fire_engine import support_feedback
        support_feedback.mount(app)

    def commands() -> dict[str, dict]:
        """The families' available commands whose route this door serves."""
        if "list" not in cache:
            routes = served_routes(app)
            cache["list"] = {n: e for n, e in load_commands().items() if has_route(routes, e["engine"])
                             and (n not in (mcp_connectors.COMMAND, mcp_registration.COMMAND) or mcp_connectors.enabled())
                             and (not e.get("requiresRoute") or has_route(routes, e["requiresRoute"]))
                             and (not orca_world_admin.is_direct(e)
                                  or (orca_world_admin.rpc_for(app) is not None and orca_world_admin.method_for(e)))}
        return cache["list"]

    world_files.mount(app, commands, _from_agent, _agent_refused)
    orca_screen_settings.mount(app, commands, _agent_refused)
    orca_history.mount(app, _from_agent)
    terminal_menu.mount(app, _from_agent)
    orca_activity.mount(app)
    orca_checks.mount(app, _from_agent)
    if mcp_connectors.enabled():
        mcp_configs.mount(app)

    def door_name() -> str | None:
        door = getattr(app.state, "door", None)
        return getattr(door, "name", None) or None

    @app.get("/api/world")
    async def world(request: Request, home: str | None = None, kind: str | None = None, workspace: str | None = None,
                    repo: str | None = None, branch: str | None = None, jiraSite: str | None = None,
                    linearWorkspace: str | None = None,
                    screenApp: str | None = None, run: str | None = None, party: str | None = None,
                    dispatch: str | None = None, receipt: str | None = None, query: str | None = None,
                    chat: str | None = None, window: str | None = None, refresh: bool = False, galleryTab: str | None = None,
                    galleryShelf: str | None = None, galleryPage: int = 0, galleryCategory: str | None = None,
                    gallerySource: str | None = None, limit: int | None = None, offset: int = 0,
                    omit: str | None = None, scopePath: list[str] | None = Query(None)):
        """The world's entities as this engine holds them now, for one home or kind, or all.

        A long list can come in pages: ``limit`` and ``offset`` slice the entities (in the engine's order) and add
        ``page: {offset, limit, total}``; ``omit`` drops top-level entity fields a view doesn't read (``raw``);
        ``scopePath`` (repeatable) narrows Orca's saved sessions to those paths, as Orca's own panel asks
        (``aiVault.listSessions`` with ``scopePaths`` and ``scopeOnly``)."""
        kinds = _scope(kind)
        homes = _scope(home)
        if chat is not None:
            address = world_home.address(chat)
            if not address or (homes is not None and homes != {address[0]}):
                return _bad("chat must be a chat ID in the requested home.")
            homes = {address[0]}
        available = [k for k in KINDS if k != "account" or orca_live.hub() is not None
                     or (homes is not None and any(world_home._home(request.app, h) for h in homes))]
        if kinds is not None and kinds - set(available):
            return _bad(f"kind must be among {', '.join(available)}.")
        if window is not None and (not window.strip() or len(window) > 128):
            return _bad("window must name one Fire window.")
        if screenApp is not None and (not screenApp.strip() or len(screenApp) > 512):
            return _bad("screenApp must name one Orca desktop application.")
        gallery = None
        if kinds and "capabilityListing" in kinds:
            if any(len(text) > 512 for text in (galleryTab, galleryShelf, galleryCategory, gallerySource, query) if text) or not 0 <= galleryPage <= 5000:
                return _bad("The gallery scope is too large.")
            gallery = {"tab": galleryTab, "shelf": galleryShelf, "page": galleryPage,
                       "category": galleryCategory, "source": gallerySource}
        if limit is not None and not 1 <= limit <= PAGE_MAX or not 0 <= offset <= OFFSET_MAX:
            return _bad(f"limit must be 1 to {PAGE_MAX} and offset 0 to {OFFSET_MAX}.")
        dropped = [name.strip() for name in (omit or "").split(",") if name.strip()]
        if len(dropped) > 16 or any(not FIELD_NAME.match(name) or name in ("id", "home") for name in dropped):
            return _bad("omit must list entity fields other than id and home.")
        paths = scopePath or []
        if len(paths) > 32 or any(not path.strip() or len(path) > 4096 for path in paths):
            return _bad("scopePath must be up to 32 paths.")
        scope = orca_integrations.Scope(repo, branch, jiraSite, linearWorkspace)
        body = await world_snapshot(request.app, request, homes=homes, kinds=kinds, workspace=workspace,
                                    integration_scope=scope, screen_app=screenApp, refresh=refresh, chat=chat, window=window, gallery=gallery, orca_scope={
            "repo": repo, "run": run, "party": party, "dispatch": dispatch, "receipt": receipt, "query": query,
            "scopePaths": paths,
        })
        return page_of(body, limit=limit, offset=offset, omit=dropped)

    def listing(request: Request, home: str | None = None, *, names: bool = False) -> dict:
        agent = _from_agent(request)

        def offered(owner: str, name: str) -> bool:
            # The read-only preview reads some apps' settings itself (fire_engine/preview_settings.py): their settings
            # commands are listed (and refused when invoked) as a connected app's are.
            return bool(world_home._home(request.app, owner)) or (
                preview_mode.on() and name.startswith("settings.") and preview_settings.serves(owner))

        entries = [entry for entry in commands().values()
                   if not entry.get("home") or (home in (None, entry["home"]) and offered(entry["home"], entry["name"]))]
        if isinstance(home, str) and home in APPS:
            entries = [{**e, "agency": False} for e in entries
                       if e["name"] in APPS[home].commands and offered(home, e["name"])]
        door = {"door": door_name()} if door_name() else {}
        if names:  # the page's own list of what the engine runs (packages/surface/src/world-commands.ts): names only
            return {"ok": True, "result": {"names": sorted(e["name"] for e in entries if e["engine"] != "POST /api/surface")}, **door}
        return {"ok": True, "result": {"commands": [discover_entry(e, agent=agent) for e in entries]}, **door}

    @app.get("/api/commands")
    async def commands_discover(request: Request, home: str | None = None):
        """discover: every command the families mark available, with its route and whether this caller may run it."""
        return listing(request, home)

    @app.post("/api/commands")
    async def commands_call(request: Request):
        raw = await request.body()
        if len(raw) > world_files.BODY_LIMIT:
            return _bad("The command payload is too large.")
        try:
            body = json.loads(raw or b"{}")
        except ValueError:
            body = None
        if not isinstance(body, dict):
            return _bad("The body must be a JSON object (at most 64 KB).")
        operation = body.get("operation")
        if operation == "discover":
            if len(raw) > MAX_BODY:
                return _bad("The discover command payload is too large.")
            home = body.get("home")
            if home is not None and not isinstance(home, str):
                return _bad("home must be a home ID.")
            return listing(request, home, names=body.get("names") is True)
        if operation != "invoke":
            return _bad("operation must be discover or invoke.")
        action = body.get("action")
        if not isinstance(action, str) or not action.strip():
            return _bad("invoke needs an action name (from discover).")
        arguments = body.get("arguments") if body.get("arguments") is not None else {}
        if not isinstance(arguments, dict):
            return _bad("arguments must be an object.")
        target = body.get("target")
        if target is not None and not isinstance(target, dict):
            return _bad("target must be {home, kind, id}.")
        entry = commands().get(action.strip())
        door = door_name()
        if entry is None:
            return JSONResponse({"ok": False, "code": "action_unavailable",
                                 "message": f"{action} isn't a command here (discover lists them).",
                                 **({"door": door} if door else {})})
        if preview_mode.on() and not preview_mode.command_allowed(entry):
            preview_mode.refusals.append(f"command {entry['name']}")
            return JSONResponse({"ok": False, "code": "read_only_preview", "message": preview_mode.MESSAGE,
                                 "error": preview_mode.MESSAGE, **({"door": door} if door else {})}, status_code=403)
        file_command = entry["engine"].startswith("POST " + world_files.COMMAND_PREFIX)
        native_chunk = (entry.get("orca", {}).get("method") in (orca_screen_settings.MAX_NATIVE_CHUNKS | world_chat.LARGE_REQUESTS)
                        or entry["engine"] in ("POST " + orca_history.ROUTES + "handoff", "POST " + orca_checks.FIX_ROUTE)
                        or entry["name"] in {orca_owned_settings.UPDATE_PROJECT, orca_settings_apply.COMMAND})
        limit = (world_files.BODY_LIMIT if file_command else
                 orca_screen_settings.MAX_CALL_BODY if native_chunk else MAX_BODY)
        if len(raw) > limit:
            return _bad(f"The command payload exceeds {limit // 1024} KB.")
        if file_command and target is not None and (
            target.get("home") != "orca" or target.get("kind") != entry["target"]
        ):
            return _bad(f"Target must name an Orca {entry['target']}.")
        arguments, issue, home_write = world_home.command_target(request.app.state.lane, entry, arguments, target)
        if _from_agent(request) and (_agent_refused(entry) or home_write):
            reason = agent_refusal(entry) if _agent_refused(entry) else AGENT_REFUSAL
            return JSONResponse({"ok": False, "code": "action_unavailable", "message": reason,
                                 **({"door": door} if door else {})})
        if _from_agent(request):
            if reason := agent_arguments.refusal(entry, arguments):
                return JSONResponse({"ok": False, "code": "refused", "message": reason, **({"door": door} if door else {})})
            arguments = agent_arguments.with_defaults(entry, arguments)
        if entry["engine"].split(" ", 1)[1].startswith(orca_history.ROUTES) and (
            not target or target.get("home") != "orca" or target.get("kind") != entry["target"]
            or not isinstance(target.get("id"), str) or not target["id"] or entry["targetArgument"] in arguments
        ):
            return _bad("Target must name an Orca saved session.")
        if entry["engine"] in ("POST " + orca_checks.FIX_ROUTE, "POST " + orca_checks.FIX_ROUTE + "/prepare") and (
            not target or target.get("home") != "orca" or target.get("kind") != "workspace"
            or not isinstance(target.get("id"), str) or not target["id"] or "workspace" in arguments
        ):
            return _bad("Target must name an Orca worktree.")
        if entry["name"] == "workspaces.startFolderAgent" and (
            not target or target.get("home") != "orca" or target.get("kind") != "workspace"
            or not isinstance(target.get("id"), str) or not target["id"].startswith("folder:")
            or len(target["id"]) == len("folder:") or "worktree" in arguments
        ):
            return _bad("Target must name a folder workspace in Orca.")
        if issue:
            return _bad(issue)
        if entry["name"] == shortcut_preferences.COMMAND:
            if target is not None or getattr(request.app.state.lane, "allowed", None) is not None:
                return _bad(USER_ONLY, "refused", 403)
            preferences = getattr(request.app.state, "shortcut_preferences", None)
            if preferences is None:
                return _bad("Fire’s shortcut settings are unavailable.", "not_supported", 503)
            try:
                saved = await asyncio.to_thread(preferences.update, arguments)
            except ValueError as exc:
                return _bad(str(exc))
            except OSError:
                return _bad("Fire couldn’t save its shortcut settings.", "not_supported", 503)
            return JSONResponse({"ok": True, "result": {"view": saved, "status": 200},
                                 **({"door": door} if door else {})})
        if entry["name"] == rail_preferences.COMMAND:
            return await _set_rail_visibility(request, target, arguments, door)
        if entry["name"] == mcp_registration.COMMAND:
            return await _register_mcp(request, target, arguments, door)
        if entry["name"] == mcp_connectors.COMMAND:
            if getattr(request.app.state.lane, "allowed", None) is not None:
                return _bad(USER_ONLY, "refused", 403)
            if target is not None:
                return _bad("Select tools in Fire’s MCP settings.")
            preferences = getattr(request.app.state, "mcp_preferences", None)
            if preferences is None:
                return _bad("Fire’s MCP settings are unavailable.", "not_supported", 503)
            try:
                saved = await asyncio.to_thread(preferences.update, arguments)
            except ValueError as exc:
                return _bad(str(exc))
            except OSError:
                return _bad("Fire couldn’t save its MCP settings.", "not_supported", 503)
            return JSONResponse({"ok": True, "result": {"view": saved, "status": 200},
                                 **({"door": door} if door else {})})
        if entry["name"] == orca_settings_apply.COMMAND:
            try:
                async with settings_write:
                    value = await orca_settings_apply.apply(request.app, target, arguments)
            except orca_world.CallFailed as exc:
                return _bad(str(exc), exc.code, exc.status)
            return JSONResponse({"ok": True, "result": {"view": value, "status": 200},
                                 **({"door": door} if door else {})})
        home_id = target.get("home") if target else None
        if isinstance(home_id, str) and home_id in APPS and entry["name"] not in APPS[home_id].commands:
            return _bad("This command has no route for that home.", code="action_unavailable", status=404)
        if entry["name"] in orca_owned_settings.COMMANDS:
            try:
                rpc = orca_owned_settings.connection(request.app)
                async with settings_write:
                    value = await orca_owned_settings.update(rpc, entry["name"], target, arguments)
            except orca_world.CallFailed as exc:
                return _bad(str(exc), exc.code, exc.status)
            return JSONResponse({"ok": True, "result": {"view": value, "status": 200}})
        if entry["name"] == "panes.focusAgent":
            window_id = arguments.get("window")
            if (not target or target.get("kind") != "paneAgent" or target.get("home") != "orca"
                    or not isinstance(target.get("id"), str) or not 0 < len(target["id"]) <= 2048
                    or set(arguments) != {"window"} or not isinstance(window_id, str) or not 0 < len(window_id) <= 128):
                return _bad("Target must name an Orca agent in a Fire window.")
            answer = await request.app.state.surface.command(
                "fire", {"operation": "focusPaneAgent", "arguments": {"id": target["id"], "home": target["home"]}},
                arrived="fire", tab=window_id)
            if not answer["ok"]:
                return JSONResponse(answer)
            return JSONResponse({"ok": True, "result": {"view": answer["result"], "status": 200}, "door": "fire"})
        if entry.get("homeMethod"):
            status, answer = await world_home.home_command(request.app, entry, target, arguments)
            out = {"ok": status == 200, "result": {"view": answer, "status": status}}
            if status != 200:
                out.update(code=_answer_code(status, answer), message=_message(status, answer))
            if door:
                out["door"] = door
            return JSONResponse(out)
        if says(home_id, "directTurns") and entry["name"] in ("chats.send", "chats.stop"):
            status, answer = await world_home.home_turn(request.app, home_id, entry["name"], target["id"], arguments)
            out = {"ok": status == 200, "result": {"view": answer, "status": status}}
            if status != 200:
                out.update(code=_answer_code(status, answer), message=_message(status, answer))
            if door:
                out["door"] = door
            return JSONResponse(out)
        if entry.get("orcaCall"):
            rpc = orca_world.rpc_for(request.app)
            call_method = None
            if orca_world_admin.is_direct(entry):
                rpc = orca_world_admin.rpc_for(request.app)
                operation_id = body.get("operationId")
                if operation_id is not None and (not isinstance(operation_id, str) or not operation_id.strip()):
                    return _bad("operationId must be a non-empty string.")
                call_method = partial(orca_world_admin.call, operation_id=operation_id)
            try:
                world_chat.validate_command(request.app, entry, arguments, target, agent=_from_agent(request))
                nest_workspaces = None
                if entry["orca"]["method"] in ("worktree.create", "artifacts.share", "artifacts.publish"):
                    from fire_engine.workspace_preferences import WorkspacePreferences

                    try:
                        view_settings = WorkspacePreferences(request.app.state.chat_voices.state_root).read()
                    except (OSError, ValueError) as exc:
                        raise orca_world.CallFailed("Could not read workspace settings.", code="not_supported", status=503) from exc
                    if entry["orca"]["method"] == "worktree.create":
                        nest_workspaces = view_settings["nestWorkspaces"]
                    elif not view_settings["allowArtifactPublishing"]:
                        raise orca_world.CallFailed("Artifact publishing is off in Fire Settings.", code="refused", status=403)
                value = await orca_world.invoke(
                    rpc, entry, arguments, target, agent=_from_agent(request), call_method=call_method,
                    nest_workspaces=nest_workspaces)
                value = orca_screen_settings.redact_result(entry["orca"]["method"], value)
                if entry["name"] in ("view.chatSettings", "view.updateChatSettings"):
                    value = world_chat.chat_settings_result(value)
            except orca_world.CallFailed as exc:
                result = {"status": exc.status}
                if exc.home_code:
                    result["homeCode"] = exc.home_code
                if exc.view is not None:
                    result["view"] = exc.view
                out = {"ok": False, "code": exc.code, "message": str(exc)[:400], "result": result}
            else:
                out = {"ok": True, "result": {"view": value, "status": 200}}
            if door:
                out["door"] = door
            return JSONResponse(out)
        if entry["engine"] == "POST /api/surface":  # Agency's own route: its answer is already this shape
            forward = {"operation": "invoke", "action": entry["name"], "arguments": arguments}
            if isinstance(body.get("door"), str):
                forward["door"] = body["door"]
            status, answer = await call_route(request.app, request, "POST", "/api/surface", body=forward)
            if isinstance(answer, dict) and "ok" in answer:
                return JSONResponse(answer)
            return JSONResponse({"ok": False, "code": _answer_code(status, answer), "message": str(answer)[:400]})
        if entry.get("subscribe"):
            try:
                arguments = orca_world.target_arguments(entry, arguments, target)
            except orca_world.CallFailed as exc:
                return _bad(str(exc), code=exc.code, status=exc.status)
            target = None
        built = build_call(entry, arguments, target)
        if isinstance(built, str):
            return JSONResponse({"ok": False, "code": "invalid_arguments", "message": built,
                                 **({"door": door} if door else {})})
        method, path, left = built
        if method in ("GET", "HEAD"):
            query = {k: (json.dumps(v) if isinstance(v, (dict, list)) else str(v).lower() if isinstance(v, bool) else v)
                     for k, v in left.items() if v is not None}
            status, answer = await call_route(request.app, request, method, path, query=query,
                                              file_bytes=action in ("files.read", "attachments.readImage"))
        else:
            status, answer = await call_route(request.app, request, method, path, body=left if left or method != "DELETE" else None)
        ok = 200 <= status < 300 and not (isinstance(answer, dict) and answer.get("ok") is False)
        out: dict = {"ok": ok, "result": {"view": answer, "status": status}}
        if not ok:
            out["code"] = _answer_code(status, answer)
            out["message"] = _message(status, answer)
            if file_command and isinstance(answer, dict) and isinstance(answer.get("homeCode"), str):
                out["result"]["homeCode"] = answer["homeCode"]
        if door:
            out["door"] = door
        return JSONResponse(out)
