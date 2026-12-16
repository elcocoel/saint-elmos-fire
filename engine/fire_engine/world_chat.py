"""Orca-owned chat controls and placement for the world API."""
from __future__ import annotations

import asyncio

from fire_engine import orca_live, orca_world
from fire_engine.orca_chat import normalize_item

KINDS = {
    "chatOptions": "ChatOptions", "turn": "Turn", "item": "Item", "queuedMessage": "QueuedMessage",
    "request": "Request", "requestSnapshot": "RequestSnapshot", "childWork": "ChildWork",
    "nativeTranscript": "NativeTranscript", "hostTabGroup": "HostTabGroup", "hostTabLayout": "HostTabLayout",
    "hostLayout": "HostLayout", "profile": "Profile", "chatSettings": "ChatSettings", "agentLaunchSettings": "AgentLaunchSettings",
}
OWNER_KINDS = {"profile", "agentLaunchSettings"}
LARGE_REQUESTS = {"agentSessionAttachment.uploadAppend"}
CHAT_SETTINGS = (
    "nativeChatAutoContinueAfterUsageLimit", "nativeChatPermissionMode", "nativeChatQueueFollowUps",
    "nativeChatCiResultLines", "claudeSubagentNavigationEnabled", "codexShareHistoryAcrossAccounts",
    "agentStatusHooksEnabled",
)
LAUNCH_SETTINGS = (
    "defaultTuiAgent", "newWorkspaceSetupOnly", "disabledTuiAgents", "agentCmdOverrides", "agentDefaultArgs",
    "environmentNames", "permissionMode", "agentChoices", "agentPermission",
)
STATUS_FIELDS = (
    "backgroundTasks", "hostExecutionOwned", "hostExecutionPhase", "hostProgram", "launchDirectory", "namingError",
    "providerSession", "restartResume", "rewindBlockedReason", "runtimePermission", "sleptAt", "stopping",
    "updatedAt", "usageLimitContinue",
)
OPTION_FIELDS = ("model", "effort", "permissionMode", "interactionMode", "fastMode", "serviceTier", "reportedModel")
TAB_FIELDS = (
    "type", "title", "terminal", "color", "chatStatus", "agent", "agentStatus", "aiVaultTitle", "browserPageId",
    "browserProfileId", "browserWorkspaceId", "canGoBack", "canGoForward", "certificateFailure", "customTitle",
    "diffSource", "documentVersion", "executionHostKey", "faviconUrl", "filePath", "generatedTitle",
    "hostRuntimeEnvironmentId", "incarnationId", "isDirty", "isUntitled", "language", "launchAgent", "launchDraft",
    "launchDraftCreatedAt", "leafId", "loadError", "loading", "mode", "oldPath", "parentLayout", "parentTabId",
    "placement", "ptyId", "quickCommandLabel", "relativePath", "replacesSessionId", "resolvesSessionTitle",
    "sourceFileId", "sourceFilePath", "sourceRelativePath", "startupCwd", "status", "terminalTheme",
    "turnCompletedAt", "url", "viewMode",
)
TAB_LAYOUT_FIELDS = (
    "activeGroupId", "activeTabId", "activeTabType", "agentSenderAssociations", "agentSessionsUnverifiable",
    "clientHostedPagesUnreconciled", "initialSurfaceLaunch", "navigationIntent", "retiredTerminalSurfaces",
    "tabGroupLayout", "tabGroups",
)


def pick(row: dict, names) -> dict:
    return {name: row[name] for name in names if name in row}


def validate_command(app, entry: dict, params: dict, target: dict | None, *, agent: bool) -> None:
    """Apply Fire's chat scope and keep raw filesystem paths outside native transcript commands."""
    method = entry["orca"]["method"]
    prefix = method.split(".", 1)[0]
    allowed = getattr(app.state.lane, "allowed", None)
    if allowed is not None:
        envelope = params.get("envelope")
        session_id = params.get("sessionId") or (envelope.get("sessionId") if isinstance(envelope, dict) else None)
        if session_id is None and target and entry.get("targetArgument") == "sessionId":
            session_id = target.get("id")
        if prefix in ("agentSession", "agentSessionAttachment") and session_id is not None:
            if not isinstance(session_id, str) or session_id not in allowed:
                raise orca_world.CallFailed("This chat is outside the door's scope.", code="refused", status=403)
        if (prefix == "nativeChat" or (agent and method.startswith(("session.tabs.", "layout.")))
                or (agent and method == "agentSession.restartResumable")):
            raise orca_world.CallFailed("This host read requires full chat scope.", code="refused", status=403)
    if method == "nativeChat.readSession" and params.get("transcriptPath") and (agent or entry["name"] == "chats.nativeRead"):
        raise orca_world.CallFailed("Use the provider session's agent and ID to read its transcript.",
                                    code="invalid_arguments", status=400)
    if entry["name"] == "view.updateChatSettings" and set(params) - set(CHAT_SETTINGS):
        raise orca_world.CallFailed("Use chat settings fields with this command.", code="invalid_arguments", status=400)


def chat_settings_result(result):
    if isinstance(result, dict):
        settings = result.get("settings")
        if isinstance(settings, dict):
            # Launch environment values from settings.get can contain secrets.
            # Use the names-only launch settings command to inspect environment overrides.
            return {**result, "settings": pick(settings, CHAT_SETTINGS)}
    return result


def _row(kind: str, ident: str, source: dict, /, **fields) -> dict:
    return {"ref": {"home": "orca", "kind": kind, "id": ident},
            "entity": {**fields, "home": "orca", "id": ident, "source": source}}


def _source(name: str, at: int, *, state=None, version=None) -> dict:
    source = {"name": name, "at": at, "via": "orca-stream" if state else "orca-call"}
    if state and state.runtime_id:
        source["runtimeId"] = state.runtime_id
    if type(version) in (int, str):
        source["version"] = version
    return source


def _chat_entities(state, entities: list[dict], at: int, wants, allowed) -> list[dict]:
    rows = []
    chats = {e["ref"]["id"]: e["entity"] for e in entities
             if e["ref"]["kind"] == "chat" and e["ref"]["home"] == "orca"}
    if state.streams.get("status") == "open":
        source = _source("agentSession.subscribeStatus", at, state=state)
        for sid, status in state.status.items():
            if allowed is not None and sid not in allowed:
                continue
            chat = chats.get(sid)
            if chat is None and wants("chat"):
                row = _row("chat", sid, source)
                chat = chats[sid] = row["entity"]
                rows.append(row)
            options = pick(status, OPTION_FIELDS)
            fast_mode = options.pop("fastMode", None)
            if fast_mode in ("on", "off"):
                options["fastMode"] = fast_mode == "on"
            if chat is not None:
                chat.update(pick(status, STATUS_FIELDS))
                chat["statusSource"] = source
                chat["naming"] = sid in state.naming
                chat.update({name: status[key] for name, key in {
                    "workspace": "workspaceId", "agent": "agent", "title": "conversationName",
                    "lastMessage": "lastAssistantMessage", "latestPrompt": "latestPrompt", "turnOutcome": "turnOutcome",
                    "lastActiveAt": "statusStartedAt",
                }.items() if key in status})
                chat["activity"] = status.get("status") or "unknown"
                if status.get("toolName"):
                    chat["tool"] = {"name": status["toolName"]}
                    if isinstance(status.get("toolInput"), str):
                        chat["tool"]["input"] = status["toolInput"]
                if options:
                    chat.setdefault("options", {}).update(options)
            if wants("chatOptions") and options:
                rows.append(_row("chatOptions", sid, source, chat=sid, **options))

    for sid, journal in state.chats.items():
        if (allowed is not None and sid not in allowed) or state.streams.get("chat:" + sid) != "open":
            continue
        source = _source("agentSession.subscribe", at, state=state)
        chat = chats.get(sid)
        queue = pick(journal, ("queuedMessages", "queuePause", "nextQueuedMessageId"))
        if chat is not None:
            chat["journalSource"] = source
            chat["journal"] = pick(journal, ("cursor", "working", "window", "hasOlder", "hasNewer", "epoch", "direction",
                                             "commands", "commandsChanged", "actionablePromptIds", "fence", "hostNow",
                                             "activity", "subagentRoster", "submissions", "backgroundTasks", "latestTurn"))
            if queue:
                chat["queue"] = queue
            if journal.get("context") is not None:
                chat.setdefault("options", {})["context"] = journal["context"]
        if wants("item"):
            for item in journal["items"].values():
                normalized = normalize_item(item)
                producer = pick(item, ("agentId", "parentAgentId"))
                if "producerKind" in item:
                    producer["kind"] = item["producerKind"]
                rows.append(_row("item", f"{sid}:{item['itemId']}", source, chat=sid, **normalized,
                                 producer=producer, **pick(item, ("attempt", "providerParentRef", "recovered",
                                                                  "recoveredAt", "sequenceIndex", "shortened", "turnScope"))))
        latest = journal.get("latestTurn")
        if wants("turn") and isinstance(latest, dict) and latest.get("itemId"):
            turn = latest.get("turn") or {}
            fields = {name: turn[key] for name, key in {
                "state": "state", "outcome": "outcome", "userItem": "userItemId",
                "startedAt": "startedAt", "endedAt": "completedAt", "context": "contextUsage",
            }.items() if key in turn}
            rows.append(_row("turn", f"{sid}:{latest['itemId']}", source, chat=sid, turnId=latest["itemId"],
                             **fields, raw=latest))
        for queued in queue.get("queuedMessages") or []:
            if wants("queuedMessage") and queued.get("messageId"):
                rows.append(_row("queuedMessage", f"{sid}:{queued['messageId']}", source, chat=sid, **queued))
        marker = journal.get("currentRequests")
        if isinstance(marker, dict):
            request_snapshot = {"chat": sid, **pick(marker, ("version", "epoch", "publisher", "revision", "owner", "contract"))}
            if wants("requestSnapshot"):
                rows.append(_row("requestSnapshot", sid, source, **request_snapshot))
            if chat is not None:
                chat["requestSnapshot"] = request_snapshot
        for item in journal.get("requestItems") or []:
            body = item.get("body") or {}
            if wants("request") and body.get("kind") in ("approval", "question") and item.get("itemId"):
                fields = {"chat": sid, "item": item["itemId"], "revision": item.get("revision"),
                          "raw": item, **pick(body, ("kind", "title", "detail"))}
                rows.append(_row("request", f"{sid}:{item['itemId']}", source, **fields))
        work = journal.get("backgroundTasks") or {}
        if wants("childWork"):
            for collection, membership in (("tasks", "live"), ("settledTasks", "settled"), ("children", None)):
                for item in work.get(collection) or []:
                    if item.get("id"):
                        rows.append(_child_work(sid, item, source, membership))
    return rows


def _child_work(sid: str, item: dict, source: dict, membership=None) -> dict:
    ident = item["id"]
    details = {k: v for k, v in item.items() if k not in ("id", "chat", "name", "parentChildWorkId")}
    if "name" in item:
        details["title"] = item["name"]
    if "parentChildWorkId" in item:
        details["parent"] = item["parentChildWorkId"]
    if "firstObservedAt" in item:
        details["startedAt"] = item["firstObservedAt"]
    if membership:
        details.setdefault("membership", membership)
    return _row("childWork", f"{sid}:{ident}", source, chat=sid, workId=ident, **details)


def _tab_entities(snapshots: list, at: int, state, wants, allowed) -> list[dict]:
    rows = []
    for workspace in snapshots:
        ws = workspace.get("worktree")
        if not ws:
            continue
        source = _source("session.tabs.subscribeAll" if state else "session.tabs.listAll", at, state=state,
                         version=workspace.get("snapshotVersion"))
        revision = pick(workspace, ("publicationEpoch", "snapshotVersion"))
        groups = {tab: group["id"] for group in workspace.get("tabGroups") or [] if group.get("id")
                  for tab in group.get("tabOrder") or []}
        recent = {}
        for group in workspace.get("tabGroups") or []:
            # Orca stores most recent last so closing the active tab can fall back.
            for index, tab_id in enumerate(reversed(group.get("recentTabIds") or [])):
                recent[tab_id] = index
        if wants("hostTabLayout") and allowed is None:
            rows.append(_row("hostTabLayout", ws, source, workspace=ws, **revision, **pick(workspace, TAB_LAYOUT_FIELDS)))
        if wants("hostTabGroup") and allowed is None:
            for group in workspace.get("tabGroups") or []:
                if group.get("id"):
                    rows.append(_row("hostTabGroup", f"{ws}:{group['id']}", source, workspace=ws, groupId=group["id"],
                                     **revision, **{k: v for k, v in group.items() if k != "id"}))
        if not wants("hostTab"):
            continue
        for tab in workspace.get("tabs") or []:
            ident = tab.get("id")
            if not ident or (allowed is not None and tab.get("sessionId") not in allowed):
                continue
            extra = {name: tab[key] for name, key in
                     (("active", "isActive"), ("pinned", "isPinned"), ("chat", "sessionId")) if key in tab}
            if ident in groups:
                extra["group"] = groups[ident]
            rank = recent.get(tab.get("parentTabId") or ident)
            if rank is not None:
                extra["recentRank"] = rank
            rows.append(_row("hostTab", ident, source, workspace=ws, **revision, **pick(tab, TAB_FIELDS), **extra))
    return rows


def _profile_entities(settings: dict, at: int, wants) -> list[dict]:
    source = _source("settings.getAgentLaunch", at)
    if wants("agentLaunchSettings"):
        yield _row("agentLaunchSettings", "launch", source, **pick(settings, LAUNCH_SETTINGS))
    if not wants("profile"):
        return
    choices = settings.get("agentChoices") or {}
    permissions = settings.get("agentPermission") or {}
    sections = {
        "arguments": settings.get("agentDefaultArgs") or {},
        "command": settings.get("agentCmdOverrides") or {},
        "environmentNames": settings.get("environmentNames") or {},
        "choices": choices.get("defaults") or {},
        "userArguments": choices.get("userArgs") or {},
        "permission": permissions.get("overrides") or {},
    }
    enabled_default = settings.get("defaultTuiAgent")
    disabled = set(settings.get("disabledTuiAgents") or [])
    agents = set.union(disabled, *(set(section) for section in sections.values()))
    if isinstance(enabled_default, str) and enabled_default != "blank":
        agents.add(enabled_default)
    for agent in sorted(agents):
        defaults = {name: values[agent] for name, values in sections.items() if agent in values}
        yield _row("profile", agent, source, agent=agent, defaults=defaults,
                   enabled=agent not in disabled, selected=agent == enabled_default)


async def entities(app, existing: list[dict], at: int, wants, failed) -> list[dict]:
    rpc = orca_world.rpc_for(app)
    lane = getattr(app.state, "lane", None)
    allowed = getattr(lane, "allowed", None)
    hub = orca_live.hub()
    state = hub.state if hub else None
    rows = []
    if state:
        rows += _chat_entities(state, existing, at, wants, allowed)
        if wants("hostLayout") and allowed is None:
            source = _source("layout.subscribe", at, state=state, version=state.layout_seq)
            rows += [_row("hostLayout", key, source, workspace=key, layout=layout)
                     for key, layout in state.host_layouts.items()]
        if wants("nativeTranscript") and allowed is None:
            source = _source("nativeChat.subscribe", at, state=state)
            rows += [_row("nativeTranscript", key, source, **record) for key, record in state.native_chats.items()]
        if wants("agentKind") and state.streams.get("availability") == "open":
            source = _source("agentSession.subscribeAvailability", at, state=state)
            available = {"available": "ready", "refused": "unknown", "unavailable": "notInstalled",
                         "missing": "notInstalled", "unknown": "unknown"}
            for row in state.availability:
                mode = available[row["state"]]
                rows.append(_row("agentKind", row["agent"], source, label=row["agent"], available=mode,
                                 **pick(row, ("chatProgram", "reason"))))
    tab_kinds = any(wants(k) for k in ("hostTab", "hostTabLayout", "hostTabGroup"))
    if tab_kinds and state and state.tabs_ready:
        rows += _tab_entities(state.tab_snapshots(), at, state, wants, allowed)
    if rpc is None:
        return rows

    async def read(method):
        try:
            value, _ = await orca_world.call(rpc, method, {})
        except orca_world.CallFailed as exc:
            failed(method, "orca", exc.status, str(exc))
            return {}
        result = chat_settings_result(value) if method == "settings.get" else value
        return result if isinstance(result, dict) else {}

    methods = []
    if tab_kinds and not (state and state.tabs_ready):
        methods.append("session.tabs.listAll")
    if wants("profile") or wants("agentLaunchSettings"):
        methods.append("settings.getAgentLaunch")
    if wants("chatSettings"):
        methods.append("settings.get")
    if wants("agentKind") and allowed is None:
        methods.append("agentSession.agents")
    results = dict(zip(methods, await asyncio.gather(*(read(method) for method in methods))))
    if "session.tabs.listAll" in results:
        snapshots = results["session.tabs.listAll"].get("snapshots") or []
        rows += _tab_entities(snapshots, at, None, wants, allowed)
    if "settings.getAgentLaunch" in results:
        settings = results["settings.getAgentLaunch"].get("settings")
        if isinstance(settings, dict):
            rows.extend(_profile_entities(settings, at, wants))
    if "settings.get" in results:
        settings = results["settings.get"].get("settings")
        if isinstance(settings, dict):
            rows.append(_row("chatSettings", "chat", _source("settings.get", at), **settings))
    if "agentSession.agents" in results:
        agents = {e["ref"]["id"]: e for e in existing + rows
                  if e["ref"]["kind"] == "agentKind" and e["ref"]["home"] == "orca"}
        for item in results["agentSession.agents"].get("agents") or []:
            if "agent" not in item:
                continue
            ident = item["agent"]
            row = agents.get(ident)
            if row is None:
                row = _row("agentKind", ident, _source("agentSession.agents", at), label=ident, available="unknown")
                rows.append(row)
            row["entity"].update(pick(item, ("capabilities", "managedRuntime")))
    return rows
