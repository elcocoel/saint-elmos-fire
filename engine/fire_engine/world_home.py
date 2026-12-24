"""World rows and a scoped stream for a connected home that offers the world view."""
from __future__ import annotations

import asyncio
from datetime import datetime
import json
import time
from pathlib import Path

from fastapi import Request
from fastapi.responses import JSONResponse, StreamingResponse

from fire_engine import preview_mode, preview_settings
from fire_engine.homes import said
from fire_engine.homes.chat import chat_settings_view, page_of
from fire_engine.homes.client import HomeClient, HomeRpcError
from fire_engine.homes.supervisor import HomeLink, chat_id, split_chat_id, tree_state
from fire_engine.orca_chat import OrcaCallError, normalize_item

CHAT_KINDS = {"chat", "chatOptions", "providerConversation", "turn", "item", "request", "queuedMessage",
              "childWork", "terminal", "profile", "plugin"}
INVENTORY_KINDS = {"project", "workspace", "account", "usagePool", "appSettings", "plugin"}
MIRROR = "x-saint-elmo/world"
CODEX_COMMANDS = {
    "chats.start", "chats.send", "chats.stop", "chats.setOption", "chats.options", "chats.rename", "chats.close",
    "chats.reopen", "chats.history", "chats.approve", "queue.move", "queue.edit", "queue.send", "queue.remove",
    "queue.resume", "history.preview", "attachments.start", "attachments.append", "attachments.commit",
    "attachments.abort", "attachments.readImage", "files.read", "files.stat",
    "projects.codex.add", "plugins.codex.detail", "plugins.codex.install", "plugins.codex.uninstall",
    "settings.codex.update",
}
COMMANDS_BY_HOME = {
    "codex": CODEX_COMMANDS,
    "gemini": {
        "chats.start", "chats.send", "chats.stop", "chats.setOption", "chats.options", "chats.history",
        "chats.approve", "queue.remove", "queue.resume", "attachments.start", "attachments.append",
        "attachments.commit", "attachments.abort", "attachments.readImage", "settings.gemini.update",
        "plugins.gemini.setEnabled", "auth.gemini.open", "files.gemini.readMemory",
    },
    "copilot": {
        "chats.start", "chats.send", "chats.stop", "chats.approve", "chats.history", "chats.options",
        "chats.setOption", "chats.copilotTimeline", "chats.copilotTaskOutput", "queue.remove", "queue.resume",
        "history.preview", "git.copilotDiff", "settings.copilot.setTheme",
        "attachments.start", "attachments.append", "attachments.commit", "attachments.abort",
        "attachments.readImage",
    },
}
CATALOGS = Path(__file__).resolve().parents[2] / "packages" / "saint-elmo-contract" / "world" / "homes"
HOME_INVENTORIES = {
    "codex": INVENTORY_KINDS | {"settingsScope", "vaultRecord", "mcpServer"},
    "copilot": INVENTORY_KINDS | {"gitStatus", "profile", "agentSkill", "mcpServer", "languageServer",
                                  "settingsScope", "permissionScope", "authScope", "instructionScope", "memoryScope",
                                  "executionEnvironment"},
    "claude-code": {"backgroundAgentGroup", "gitStatus", "profile", "agentSkill", "memorySource", "settingsScope", "hookScope", "mcpServer", "plugin", "automation"},
    "gemini": {"project", "workspace", "workspaceDirectory", "appSettings", "settingsForm", "settingsScope", "permissionScope",
               "plugin", "profile", "vaultRecord", "nativeCommand", "sessionCheckpoint", "memorySource", "authScope", "hookScope", "mcpServer", "modelChoice", "agentSkill"},
    "hermes": {"project", "workspace", "vaultRecord", "profile", "projectTreeNode", "sessionNavigationNode", "capability", "capabilityListing", "messagingPlatform", "artifact", "settingsForm", "settingsScope",
               "automation", "automationBlueprint", "kanbanBoard", "kanbanCard"},
    "nod": {"workspace", "account", "appSettings", "automation", "automationRun", "automationBlueprint", "instructionRule", "workUsage", "serviceIntegration", "messagingPlatform", "usageReport", "settingsScope", "childWork"},
    "opencode": {"project", "workspace", "appSettings", "plugin", "vaultRecord", "profile", "skillCatalog",
                 "settingsScope", "permissionScope", "agentSkill", "nativeCommand", "mcpServer", "serviceIntegration", "file", "usageReport", "modelScope"},
    "pi": {"project", "workspace", "appSettings", "settingsForm", "settingsScope", "vaultRecord",
           "plugin", "agentSkill", "mcpServer", "authScope", "nativeCommand"},
}
CHAT_INVENTORIES = {"claude-code": {"sessionPlan", "sessionCheckpoint", "sessionUsage"}, "gemini": {"sessionUsage", "nativeCommand", "recordedTool", "sessionPlan", "sessionCheckpoint", "modelChoice"},
                    "copilot": {"sessionTasks", "sessionUsage", "sessionContext"}, "opencode": {"sessionTasks"},
                    "pi": {"sessionTreeNode", "sessionUsage", "sessionContext", "sessionTasks"}}
OWNER_CHAT_INVENTORIES = {"opencode": {"terminal"}}
DIRECT_TURN_HOMES = {"claude-code", "nod"}
CHAT_TYPES = {"active": "running", "complete": "completed", "cancelled": "interrupted", "error": "completed"}


def _at() -> int:
    return time.time_ns() // 1_000_000


def _row(home: str, kind: str, ident: str, source: dict, /, **value) -> dict:
    return {"ref": {"home": home, "kind": kind, "id": ident},
            "entity": {**value, "home": home, "id": ident, "source": source}}


def _scope(home: str, chat: str) -> dict:
    return {"home": home, "family": "chats", "of": {"home": home, "kind": "chat", "id": chat}}


def _home(app, home: str):
    homes = getattr(app.state, "world_homes", None)
    attached = homes.connected(home) if homes is not None else None
    if attached is not None and (attached.link.client.profile or {}).get("world") == 1:
        return attached
    return None


def address(chat: str):
    try:
        return split_chat_id(chat)
    except (ValueError, UnicodeError):
        return None


def _allowed(lane, chat: str) -> bool:
    allowed = getattr(lane, "allowed", None)
    return allowed is None or chat in allowed


def _session(home, session: str) -> dict | None:
    summary = home.link.sessions.get(session)
    if summary is None or (summary.get("_meta") or {}).get("saint-elmo/check"):
        return None
    return summary


def session_entities(home: str, chat: str, meta: dict, source: dict, options: dict) -> list[dict]:
    rows = []
    catalog = meta.get("saint-elmo/catalog") or {}
    for key in ("reportedModel", "reportedPermissionMode"):
        if isinstance(catalog.get(key), str):
            options[key] = catalog[key]
    if "commands" in catalog:
        options["commands"] = [{k: command[k] for k in ("name", "argumentHint", "builtin") if k in command}
                               for command in catalog["commands"]]
    raw = {k: catalog[k] for k in ("skills", "terminal_slash_commands", "mcp_servers") if k in catalog}
    if raw:
        options["raw"] = raw
    for agent in catalog.get("agents") or []:
        name = agent["name"]
        rows.append(_row(home, "profile", f"{chat}:{name}", source, name=name,
                         defaults={k: agent[k] for k in ("model",) if k in agent}, raw=agent))
    for plugin in catalog.get("plugins") or []:
        name = plugin["name"]
        rows.append(_row(home, "plugin", f"{chat}:{name}", source, pluginKey=name, **plugin))
    for task_id, task in (meta.get("saint-elmo/childWork") or {}).items():
        fields = {k: v for k, v in task.items() if k != "parent"}
        if task.get("parent"):
            fields["parent"] = f"{chat}:{task['parent']}"
        rows.append(_row(home, "childWork", f"{chat}:{task_id}", source, workId=task_id,
                         ownerChat=chat, **fields))
    return rows


def chat_entities(home: str, chat: str, summary: dict, state: dict, at: int, session_state=None) -> list[dict]:
    """Project the same AHP transcript and option state Fire already renders."""
    source = {"via": "ahp", "name": "subscribe", "at": at}
    meta = summary.get("_meta") or {}
    provider = meta.get("saint-elmo/agentRef") or {}
    provider_key = provider.get("id")
    native_id = provider.get("nativeId") or provider_key
    tree = meta.get("saint-elmo/tree") or {}
    folder = tree.get("workspace")
    status, outcome = tree_state(summary)
    if meta.get("saint-elmo/status") == "failed":
        status = "failed"
    interactivity = "readOnly" if (state.get("interactivity") or meta.get("saint-elmo/interactivity")) == "read-only" else "full"
    entity = {"title": summary.get("title") or "Chat", "status": status, "interactivity": interactivity,
              "writer": home if interactivity == "full" else None, "turnOutcome": outcome}
    if isinstance(folder, str):
        entity["workspace"] = f"{home}~{folder}"
        if home in ("claude-code", "pi"):
            entity["launchDirectory"] = folder
    if home == "codex":
        project = (summary.get("project") or {}).get("uri")
        if isinstance(project, str) and project.startswith("codex-project:/"):
            entity["project"] = f"{home}~{project}"
        if parent := tree.get("parentChat"):
            entity["parentChat"] = chat_id(home, parent)
        if isinstance(stamp := summary.get("modifiedAt"), str):
            try:
                entity["updatedAt"] = int(datetime.fromisoformat(stamp).timestamp() * 1000)
            except (ValueError, OverflowError, OSError):
                pass
    if home == "pi":
        index = meta.get("saint-elmo/sessionIndex") or {}
        entity["sessionNameState"] = "named" if index.get("name") else "unnamed"
        if type(index.get("messageCount")) is int:
            entity["messageCount"] = index["messageCount"]
        if isinstance(index.get("parentChat"), str):
            entity["parentChat"] = index["parentChat"]
        if isinstance(stamp := summary.get("modifiedAt"), str):
            try:
                entity["updatedAt"] = int(datetime.fromisoformat(stamp).timestamp() * 1000)
            except (ValueError, OverflowError, OSError):
                pass
    if home == "claude-code":
        if type(tree.get("lastActiveAt")) in (int, float):
            entity["updatedAt"] = tree["lastActiveAt"]
        resume = meta.get("saint-elmo/resume") or {}
        for key in ("sessionBranch", "transcriptSize"):
            if isinstance(resume.get(key), str):
                entity[key] = resume[key]
    if home == "copilot":
        index = meta.get("saint-elmo/sessionIndex") or {}
        location = index.get("cwd")
        entity["sessionSource"] = "local"
        entity["sessionStatus"] = {"working": "Working", "blocked": "Needs approval", "waiting": "Needs input",
                                   "failed": "Failed", "stopping": "Stopping"}.get(status, "—")
        if isinstance(location, str) and Path(location).is_absolute():
            entity["launchDirectory"] = location
        elif isinstance(folder, str):
            entity["launchDirectory"] = folder
        for field, stamps in (
            ("createdAt", (index.get("created_at"),)),
            ("updatedAt", (index.get("updated_at"), summary.get("modifiedAt"))),
        ):
            times = []
            for stamp in stamps:
                if isinstance(stamp, str):
                    try:
                        times.append(int(datetime.fromisoformat(stamp).timestamp() * 1000))
                    except (ValueError, OverflowError, OSError):
                        pass
            if times:
                entity[field] = max(times)
    if provider.get("agent") and native_id and provider_key:
        conversation = {"agent": provider["agent"], "nativeId": native_id, "transport": provider.get("transport", "app-server")}
        if native_id != provider_key:
            conversation["key"] = provider_key
        if isinstance(provider.get("accountScope"), str):
            conversation["accountScope"] = provider["accountScope"]
        entity.update(agent=provider["agent"], conversations=[conversation])
    else:
        conversation = None
    if (summary.get("status") or 0) & 64:
        entity["closed"] = True
    if tree.get("parentThreadId"):
        entity["raw"] = {"parentThreadId": tree["parentThreadId"]}
    rows = [_row(home, "chat", chat, source, **entity)]
    if conversation:
        ident = f"{conversation.get('accountScope', 'default')}:{native_id}" if home == "hermes" else provider_key
        rows.append(_row(home, "providerConversation", ident, source, chat=chat, **conversation))

    for child, fields in (meta.get("saint-elmo/childWork") or {}).items():
        details = {k: fields[k] for k in ("kind", "state", "title", "model", "membership", "startedAt", "settledAt", "outcome", "raw")
                   if k in fields}
        if isinstance(fields.get("chat"), str):
            details["chat"] = chat_id(home, fields["chat"])
        provider_id = child.partition(":")[2] if home == "hermes" else child
        rows.append(_row(home, "childWork", child, source, parent=chat, providerId=provider_id, **details))

    if not state:
        return rows
    values = (state.get("config") or {}).get("values") or {}
    permission, settings = chat_settings_view(state, writable=interactivity == "full")
    options = {key: values[key] for key in ("model", "effort") if isinstance(values.get(key), str)}
    if isinstance(values.get("permissions"), str):
        options["permissionMode"] = values["permissions"]
    if isinstance(values.get("mode"), str):
        options["interactionMode"] = values["mode"]
        if home == "gemini":
            options["permissionMode"] = values["mode"]
    if isinstance(values.get("speed"), str):
        options["serviceTier"] = "priority" if values["speed"] == "fast" else "default"
    if permission:
        settings = [permission, *settings]
    if session_state:
        rows.extend(session_entities(home, chat, session_state.get("_meta") or {}, source, options))
    rows.append(_row(home, "chatOptions", chat, source, chat=chat, settings=settings, **options))

    # Keep every open request visible even when its transcript item has left the display window.
    page = page_of(state, limit=0)
    actionable = set(page["actionablePromptIds"])
    visible = {item["itemId"] for item in page["items"][-100:]}
    for item in page["items"]:
        item_id, body = item["itemId"], item["body"]
        view = normalize_item(item)
        view.pop("orca", None)
        if isinstance(item.get("nativeItemId"), str):
            view["raw"] = {"nativeItemId": item["nativeItemId"]}
        if view.get("role") == "assistant":
            view.pop("revision", None)
        ident = f"{chat}:{item_id}" if home in ("claude-code", "hermes", "pi") else item_id
        if item_id in visible:
            rows.append(_row(home, "item", ident, source, chat=chat, **view))
        if body["kind"] == "turn" and item_id in visible:
            state_name = CHAT_TYPES.get(body["state"], body["state"])
            rows.append(_row(home, "turn", ident, source, chat=chat, turnId=item_id,
                             state=state_name, outcome=body["outcome"], startedAt=body["startedAt"],
                             endedAt=body.get("completedAt")))
        elif item_id in actionable and body["kind"] == "approval":
            options = [{k: v for k, v in choice.items() if isinstance(v, str)} for choice in body.get("options") or []]
            rows.append(_row(home, "request", ident, source, chat=chat, kind="approval", item=item_id,
                             title=body.get("title") or "Approval", detail=body.get("detail") or "",
                             revision=item["revision"], options=options))
    for part in (state.get("activeTurn") or {}).get("responseParts") or []:
        if part.get("kind") == "inputRequest" and not part.get("response"):
            request = part["request"]
            ident = f"{chat}:{request['id']}" if home == "claude-code" else request["id"]
            rows.append(_row(home, "request", ident, source, chat=chat, kind="question", item=request["id"],
                             title=request.get("message") or "Question", raw={"questions": request.get("questions") or []}))
    for queued in page["queuedMessages"]:
        details = {k: queued[k] for k in ("messageId", "position", "state")}
        if home == "claude-code":
            details["body"] = {"kind": "message", "role": "user", **queued["body"]}
        rows.append(_row(home, "queuedMessage", f"{chat}:{queued['messageId']}", source, chat=chat,
                         raw=queued["body"], **details))
    for work in state.get("backgroundWork") or []:
        if work.get("kind") == "shell":
            rows.append(_row(home, "terminal", f"{chat}:{work['id']}", source, title=work["label"],
                             worktreePath=folder or "", state="running", raw=work))
    return rows


async def _subscribe(client, session: str) -> str:
    state = client.states.get(session)
    if state is None:
        state = await client.subscribe(session)
    channel = state.get("defaultChat")
    if not channel:
        raise ValueError("The home's session has no chat.")
    if channel not in client.states:
        await client.subscribe(channel, view={"turns": 30})
    return channel


async def read_chat(link: HomeLink, session: str) -> tuple[dict, dict]:
    client = link.client
    channel = (client.states.get(session) or {}).get("defaultChat")
    if channel in client.states:
        return client.states[channel], client.states[session]
    # A snapshot should not add permanent subscriptions to the engine's shared link.
    probe = HomeClient(client.url, client._token)
    try:
        await probe.connect(subscriptions=())
        channel = await _subscribe(probe, session)
        return probe.states[channel], probe.states[session]
    finally:
        await probe.close()


async def snapshot(app, homes, kinds, chat, at, agent, failed, *, workspace=None, query=None, gallery=None,
                   probe_mcp=False, passive_mcp=False) -> list[dict]:
    manager = getattr(app.state, "world_homes", None)
    if manager is None:
        return []
    lane = app.state.lane
    owner = not agent and getattr(lane, "allowed", None) is None
    rows = []
    for home_id in sorted(homes or manager.homes):
        home = _home(app, home_id)
        if home is None:
            if chat is not None:
                failed(MIRROR, home_id, 404, "This home does not offer a world view for that chat.")
            continue
        private_inventory = OWNER_CHAT_INVENTORIES.get(home_id, set())
        if kinds is None or kinds & (CHAT_KINDS - private_inventory):
            split = address(chat) if chat is not None else None
            if split and split[0] == home_id:
                session = split[1]
                if not _allowed(lane, chat):
                    failed(MIRROR, home_id, 403, "This chat is outside the door's scope.")
                elif (summary := _session(home, session)) is None:
                    failed(MIRROR, home_id, 404, "The home does not list this chat.")
                else:
                    try:
                        state, session_state = await read_chat(home.link, session)
                        rows.extend(chat_entities(home_id, chat, summary, state, at, session_state))
                    except (ConnectionError, TimeoutError, HomeRpcError, ValueError) as exc:
                        failed(MIRROR, home_id, 503, str(exc))
            elif chat is None:
                for session in home.link.sessions:
                    sid = chat_id(home_id, session)
                    if _allowed(lane, sid) and (summary := _session(home, session)) is not None:
                        rows.extend(chat_entities(home_id, sid, summary, {}, at))
        supported = HOME_INVENTORIES.get(home_id, INVENTORY_KINDS)
        inventory = {"project", "workspace"} if kinds is None else kinds & supported
        if preview_mode.on() and home_id in preview_settings.NAMES:
            inventory -= preview_settings.KINDS  # the preview reads these itself (fire_engine/preview_settings.py)
        # Opening OpenCode's MCP status catalogue may activate its location and start servers.
        if home_id == "opencode" and passive_mcp:
            inventory -= {"mcpServer"}
        scoped_inventory = kinds & CHAT_INVENTORIES.get(home_id, set()) if kinds is not None and chat else set()
        if chat and kinds and (private_kinds := kinds & private_inventory):
            if not owner:
                failed(MIRROR, home_id, 403, "This home inventory requires the owner's session.")
            else:
                scoped_inventory |= private_kinds
        if chat is not None:
            inventory = scoped_inventory if _allowed(lane, chat) else set()
            if scoped_inventory and not inventory:
                failed(MIRROR, home_id, 403, "This chat is outside the door's scope.")
        elif agent or getattr(lane, "allowed", None) is not None:
            if inventory - {"project", "workspace"}:
                failed(MIRROR, home_id, 403, "This home inventory requires the owner's session.")
            inventory = set()
        if probe_mcp and home_id == "codex" and "mcpServer" in inventory and preview_mode.on():
            # Listing Codex's MCP tools makes Codex start its servers: the read-only preview doesn't ask.
            failed("mcpServerStatus/list", home_id, 403, preview_mode.MESSAGE)
            probe_mcp = False
        if inventory:
            try:
                result = await home.link.client.request(MIRROR, {"kinds": sorted(inventory),
                                                                 **({"chat": chat} if chat else {}),
                                                                 **({"includeAccount": True} if home_id == "copilot"
                                                                    and "sessionUsage" in inventory and not agent
                                                                    and getattr(lane, "allowed", None) is None else {}),
                                                                 **({"query": query} if query and (
                                                                     home_id in ("hermes", "codex") and "vaultRecord" in inventory
                                                                     or home_id == "hermes" and "capabilityListing" in inventory) else {}),
                                                                 **({"gallery": gallery} if gallery and "capabilityListing" in inventory else {}),
                                                                 **({"workspace": workspace} if workspace else {}),
                                                                 **({"probeMcp": True} if probe_mcp and home_id == "codex"
                                                                    and "mcpServer" in inventory else {})},
                                                                **({"timeout_s": 30} if "capabilityListing" in inventory else {}))
                source = {"via": "x-saint-elmo", "name": MIRROR, "at": at}
                for record in result.get("rows", []):
                    kind, ident = record.get("kind"), record.get("id")
                    if kind in inventory and isinstance(ident, str) and ident:
                        rows.append(_row(home_id, kind, ident, source, **record.get("fields", {})))
                for failure in result.get("unavailable", []):
                    failed(failure["source"], home_id, failure.get("status", 503), failure["reason"])
            except (ConnectionError, TimeoutError, HomeRpcError) as exc:
                failed(MIRROR, home_id, 503, str(exc))
    if preview_mode.on() and kinds and kinds & preview_settings.KINDS and owner and chat is None:
        for home_id in preview_settings.NAMES:
            if homes and home_id not in homes:
                continue
            found, problem = await preview_settings.rows(home_id, set(kinds & preview_settings.KINDS))
            if problem:
                failed("Settings", home_id, 503, problem)
            source = {"via": "preview", "name": "settings reader", "at": at}
            rows.extend(_row(home_id, record["kind"], record["id"], source, **record["fields"]) for record in found)
    return [row for row in rows if (kinds is None or row["ref"]["kind"] in kinds)
            and (owner or row["ref"]["kind"] not in OWNER_CHAT_INVENTORIES.get(row["ref"]["home"], ()))]


def _puts(rows) -> list[dict]:
    return [{"kind": row["ref"]["kind"], "value": row["entity"]} for row in rows]


def changes(home: str, chat: str, previous: list[dict], current: list[dict], seq: int) -> list[dict]:
    def index(rows):
        return {(row["kind"], row["value"]["id"]): row for row in rows}

    old, new = index(previous), index(current)
    events = []
    for (kind, ident), row in new.items():
        before = old.get((kind, ident))
        if row == before:
            continue
        value = row["value"]
        former = before["value"] if before else {}
        text, prefix = value.get("text"), former.get("text")
        stable = {k: v for k, v in value.items() if k not in ("text", "revision")}
        if (kind == "item" and value.get("role", "assistant") == "assistant" and isinstance(prefix, str)
                and isinstance(text, str) and text.startswith(prefix) and len(text) > len(prefix)
                and stable == {k: v for k, v in former.items() if k not in ("text", "revision")}):
            events.append({"type": "append", "scope": _scope(home, chat), "item": ident,
                           "from": len(prefix.encode("utf-16-le")) // 2, "text": text[len(prefix):]})
        else:
            events.append({"type": "put", "put": row})
    for kind, ident in old.keys() - new.keys():
        events.append({"type": "remove", "ref": {"home": home, "kind": kind, "id": ident}})
    return [{**event, "seq": seq + i} for i, event in enumerate(events, 1)]


async def chat_events(home_id: str, chat: str, home, session: str):
    client = HomeClient(home.link.client.url, home.link.client._token)
    changed = asyncio.Event()
    summary = _session(home, session)
    channel = None

    def on_message(message):
        nonlocal summary
        params = message.get("params") or {}
        method = message.get("method")
        if params.get("session") == session and method == "root/sessionSummaryChanged":
            update = params.get("changes") or {}
            summary = {**(summary or {}), **update, "_meta": {
                **((summary or {}).get("_meta") or {}), **(update.get("_meta") or {})}}
            changed.set()
        elif params.get("session") == session and method == "root/sessionRemoved":
            summary = None
            changed.set()
        elif channel is not None and params.get("channel") in (channel, session) and not params.get("rejectionReason"):
            changed.set()

    seq = 1
    at = _at()
    try:
        await client.connect()
        client.listeners.append(on_message)
        channel = await _subscribe(client, session)
        previous = _puts(chat_entities(home_id, chat, summary, client.states[channel], at, client.states.get(session)))
        yield {"type": "snapshot", "seq": seq, "scope": _scope(home_id, chat), "entities": previous}
        while client._reader is not None and not client._reader.done():
            try:
                await asyncio.wait_for(changed.wait(), 15)
            except TimeoutError:
                yield None
                continue
            changed.clear()
            if summary is None:
                break
            current = _puts(chat_entities(home_id, chat, summary, client.states[channel], at, client.states.get(session)))
            for event in changes(home_id, chat, previous, current, seq):
                seq = event["seq"]
                yield event
            previous = current
    except (ConnectionError, TimeoutError, HomeRpcError, ValueError):
        pass
    finally:
        await client.close()
    yield {"type": "end", "seq": seq + 1, "scope": _scope(home_id, chat), "reason": "The home stream closed."}


def mount(app) -> None:
    @app.get("/api/world/events")
    async def events(request: Request, home: str, chat: str):
        split = address(chat)
        attached = _home(request.app, home)
        if not split or split[0] != home or attached is None or _session(attached, split[1]) is None:
            return JSONResponse({"ok": False, "error": "This home does not offer a stream for that chat."}, 404)
        if not _allowed(request.app.state.lane, chat):
            return JSONResponse({"ok": False, "error": "This chat is outside the door's scope."}, 403)

        async def stream():
            async for event in chat_events(home, chat, attached, split[1]):
                yield f"data: {json.dumps(event)}\n\n" if event is not None else ": keepalive\n\n"

        return StreamingResponse(stream(), media_type="text/event-stream",
                                 headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})


def _catalog_commands(home: str) -> frozenset[str]:
    path = CATALOGS / f"{home}.json"
    if not path.is_file():
        return frozenset()
    data = json.loads(path.read_text(encoding="utf-8"))
    return frozenset(name for family in data["families"].values() for name in family.get("commands", []))


def add_project_command(home: str) -> str | None:
    """The command an app declares for adding a folder to the projects it keeps itself (``addProject`` in
    ``world/homes/<app>.json``); None for an app that keeps none: its chats start in the folder."""
    path = CATALOGS / f"{home}.json"
    name = json.loads(path.read_text(encoding="utf-8")).get("addProject") if path.is_file() else None
    return name if isinstance(name, str) else None


for _home_id in ("claude-code", "hermes", "nod", "opencode", "pi"):
    COMMANDS_BY_HOME[_home_id] = _catalog_commands(_home_id)


async def home_command(app, entry, target, arguments):
    owner = entry["home"]
    if entry.get("userOnly") is True and getattr(app.state.lane, "allowed", None) is not None:
        return 403, {"error": "This command requires the owner's session."}
    if entry["target"] == "none":
        if target is not None:
            return 400, {"error": "This command does not accept a row target."}
    elif not target or target.get("home") != owner or target.get("kind") != entry["target"]:
        return 400, {"error": "Choose a matching target from this home."}
    if target and entry["target"] == "chat" and not _allowed(app.state.lane, target["id"]):
        return 403, {"error": "This chat is outside the door's scope."}
    attached = _home(app, owner)
    if attached is None:
        return 503, {"error": "This home is not connected to Fire."}
    method, operation = entry["homeMethod"].split(" ", 1)
    try:
        answer = await attached.link.client.request(method, {
            "operation": operation, "target": target["id"] if target else None, "arguments": arguments,
        }, timeout_s=entry["timeoutSeconds"])
    except HomeRpcError as exc:
        details = exc.data if isinstance(exc.data, dict) else {}
        return details.get("status", 400 if exc.code == -32602 else 502), {"error": exc.message}
    except TimeoutError:
        return 504, {"error": f"{said.name_of(owner, attached.entry)} didn’t answer in time. It may still finish."}
    except ConnectionError:
        return 503, {"error": f"{said.name_of(owner, attached.entry)} closed its connection to Fire. Try again."}
    return 200, answer


async def home_turn(app, home_id: str, action: str, ident: str, arguments: dict) -> tuple[int, dict]:
    lane = app.state.lane
    if not _allowed(lane, ident):
        return 403, {"error": "This chat is outside the door's scope."}
    home = _home(app, home_id)
    if home is None:
        return 503, {"error": "This home is not connected to Fire."}
    split = address(ident)
    if not split or _session(home, split[1]) is None:
        return 404, {"error": "The home does not list this chat."}
    try:
        if action == "chats.stop":
            if arguments:
                return 400, {"error": "Stop takes a chat target."}
            result = await lane._chat.cancel(ident)
            if not (result.get("value") or {}).get("cancelled"):
                return 404, {"error": "This chat has no active turn."}
            return 200, {"cancelled": True}
        text, queue = arguments.get("text"), arguments.get("queue", True)
        if set(arguments) - {"text", "queue"} or not isinstance(text, str) or not text.strip() or not isinstance(queue, bool):
            return 400, {"error": "Send takes nonempty text and an optional queue boolean."}
        receipt = await lane._chat.send(ident, text.strip(), queue=queue)
    except (OrcaCallError, HomeRpcError, TimeoutError, ConnectionError) as exc:
        return 504, {"error": str(exc)}
    if not receipt.ok:
        status = 504 if "did not confirm" in (receipt.error or "") else 409
        return status, {"error": receipt.error or "The home refused this message."}
    return 200, {"userItemId": receipt.user_item_id, **({"queued": receipt.queued} if receipt.queued else {})}


def command_target(lane, entry: dict, arguments: dict, target: dict | None) -> tuple[dict, str | None, bool]:
    """Resolve a world home target on the shared routes before checking write authority."""
    route = entry["engine"]
    action = entry["name"]
    path_key = route.partition("{")[2].partition("}")[0]
    body_key = {"chats.start": "worktree", "chats.stop": "conversationId"}.get(action)
    target_key = path_key or body_key
    names = {key for key in (target_key, "session_id", "chat", "sessionId") if key}
    ids = [arguments[key] for key in names if isinstance(arguments.get(key), str)]
    explicit = target.get("id") if target else None
    target_home = target.get("home") if target else None
    direct_turn = target_home in DIRECT_TURN_HOMES and action in ("chats.send", "chats.stop")
    selected = getattr(getattr(lane, "selected", None), "session_id", None) if action == "chats.send" and not direct_turn else None
    homes = {ident.strip().partition("~")[0] for ident in (*ids, selected, explicit)
             if isinstance(ident, str) and "~" in ident}
    if target is not None and isinstance(target.get("home"), str):
        homes.add(target["home"])
    agent = arguments.get("agent")
    if action == "chats.start" and agent in ("copilot", "gemini", "hermes", "opencode", "pi"):
        homes.add(agent)
    world_homes = homes.intersection(COMMANDS_BY_HOME)
    if not world_homes or entry["authority"] != "home":
        return arguments, None, False
    write = entry["effect"] in ("write", "destructive")
    if len(world_homes) != 1:
        return arguments, "The command target and arguments name different homes.", write
    home = next(iter(world_homes))
    if target is not None:
        if (target_home != home or target.get("kind") != entry["target"]
                or not isinstance(explicit, str) or not explicit.startswith(f"{home}~")):
            return arguments, "The command target must match its home address.", write
        if home in ("claude-code", "hermes") and entry["target"] == "queuedMessage":
            chat, sep, message_id = explicit.partition(":")
            if (not sep or not message_id or any(ident != chat for ident in ids)
                    or arguments.get("message_id", message_id) != message_id):
                return arguments, "A queued message needs a matching chat and message ID.", write
            return {**arguments, "chat": chat, "message_id": message_id}, None, write
        if any(ident != explicit for ident in ids):
            return arguments, "The command target must match its home address.", write
    if direct_turn:
        return arguments, None, write
    if action == "chats.send":
        if explicit is not None and selected != explicit:
            return arguments, "Select that chat before sending.", write
        arguments = {**arguments, "sessionId": explicit or selected}
    if target_key and explicit is not None:
        arguments = {**arguments, target_key: explicit}
    return arguments, None, write
