"""Orca's sidebar facts and the bounded writes used by Fire's workspace controls."""
from __future__ import annotations

import asyncio
import hashlib
import json
from collections.abc import Awaitable, Callable
from pathlib import PurePath

from fastapi import Request
from fastapi.responses import JSONResponse

from fire_engine.orca_rpc import OrcaUnavailable

_WORKSPACE_FIELDS = {
    "name": "displayName", "comment": "comment", "status": "workspaceStatus",
    "pinned": "isPinned", "unread": "isUnread",
}
_BOOL_PREFS = ("showActiveOnly", "showWorkspaceLineage", "showSleepingWorkspaces", "hideDefaultBranchWorkspace",
               "hideAutomationGeneratedWorkspaces", "hideCliCreatedWorkspaces", "hideDetachedHeadWorkspaces",
               "alwaysShowDefaultBranchWorkspace")
_CHOICE_PREFS = {"groupBy": ("repo", "workspace-status", "none"),
                 "sortBy": ("recent", "smart", "manual", "name")}
_LIST_PREFS = ("filterRepoIds", "collapsedGroups")
_DEFAULT_STATUSES = [
    {"id": "todo", "label": "Todo"}, {"id": "in-progress", "label": "In progress"},
    {"id": "in-review", "label": "In review"}, {"id": "completed", "label": "Done"},
]


def _prefs(ui: dict) -> dict:
    fields = {key: ui[key] for key in (*_BOOL_PREFS, *_CHOICE_PREFS, *_LIST_PREFS) if key in ui}
    if not isinstance(ui.get("showWorkspaceLineage"), bool):
        fields["showWorkspaceLineage"] = True
    if ui.get("sortBy") == "repo":
        fields["sortBy"] = "recent"
    if ui.get("groupBy") == "pr-status":
        fields["groupBy"] = "repo"
    return fields


def _preferences(body: dict) -> dict:
    if not body or not body.keys() <= set((*_BOOL_PREFS, *_CHOICE_PREFS, *_LIST_PREFS)):
        raise ValueError("Choose a sidebar preference.")
    for key, value in body.items():
        if key in _BOOL_PREFS and type(value) is bool:
            continue
        if key in _CHOICE_PREFS and value in _CHOICE_PREFS[key]:
            continue
        if key in _LIST_PREFS and isinstance(value, list) and len(value) <= 500 and all(
            isinstance(item, str) and 0 < len(item) <= 500 for item in value
        ):
            continue
        raise ValueError("That sidebar preference is unavailable.")
    return body


# What Fire's Orca panel writes to Orca's own sidebar settings, as Orca's Workspace options menu writes them
# (packages/orca-sidebar/src/workspace-options.ts says which setter each one stands for). ui.set takes the served view
# fields (client-ui-params.ts UiUpdateFields); settings.update takes the card fields a paired client may change
# (client-settings-params.ts SettingsUpdate). Orca's pairing-local fields are each client's own: ui.set drops them, so
# they are refused here and Fire keeps them itself.
_UI_SETTING_BOOLS = ("hideSleepingWorkspaces", "alwaysShowDefaultBranchWorkspace", "hideDefaultBranchWorkspace",
                     "hideAutomationGeneratedWorkspaces", "hideCliCreatedWorkspaces", "hideDetachedHeadWorkspaces",
                     "_worktreeCardModeDefaulted")
_UI_SETTING_CHOICES = {"groupBy": ("none", "workspace-status", "pr-status", "repo"),
                       "sortBy": ("name", "smart", "recent", "repo", "manual"),
                       "projectOrderBy": ("manual", "recent"),
                       "agentActivityDisplayMode": ("compact", "full")}
_CARD_PROPERTIES = ("status", "unread", "issue", "linear-issue", "jira-issue", "pr", "ci", "automation", "cli",
                    "comment", "ports", "inline-agents", "host", "branch")
_SETTINGS_BOOLS = ("experimentalNewWorktreeCardStyle", "experimentalWorktreeCardV2", "worktreeCardDetailsRow",
                   "compactWorktreeCards")
# pairing-local-ui-fields.ts: Orca keeps these per client and drops them from every paired client's ui.set.
_PAIRING_LOCAL = frozenset((
    "automationHostFilter", "hideWorkspacesFromOtherDevices", "manualRepoOrder", "workspaceHostOrder", "sidebarOpen",
    "uiZoomLevel", "activityBarPosition", "activityBarOrder", "activityBarBotOrder", "activityBarHidden",
    "showAgentModels", "agentsVisibleHostIds", "agentsFilterRepoIds", "agentsHideWorkspacesFromOtherDevices",
    "agentsHideAutomationGeneratedWorkspaces", "agentsHideCliCreatedWorkspaces", "hideBotCreatedWorkspaces",
    "botSidebarView", "botsVisibleHostIds", "botChatFolds", "botItemActivityMarks", "activityMarkSeeds",
    "agentsShowChildAgents", "agentsCompactMode", "agentsShowSearch", "agentsReadFilter", "agentsGroupBy",
    "activityInboxStatusFilter", "activityClearedAtByPaneKey", "manuallyUnreadTurnsByPaneKey",
    "teammateActivityMarks", "wslMovedSectionCollapsed", "hiddenWslMovedProjectKeys", "usageMachine"))


def _ids(value: object) -> bool:
    return isinstance(value, list) and len(value) <= 500 and all(
        isinstance(item, str) and 0 < len(item) <= 500 for item in value)


def _sidebar_settings(body: dict) -> tuple[dict, dict]:
    """The ``ui`` and ``settings`` patches of one Workspace options change, checked field by field."""
    ui, settings = body.get("ui") or {}, body.get("settings") or {}
    if not isinstance(ui, dict) or not isinstance(settings, dict) or not (ui or settings) \
            or not body.keys() <= {"ui", "settings"}:
        raise ValueError("Choose a sidebar setting.")
    for key, value in ui.items():
        if key in _PAIRING_LOCAL:
            raise ValueError("Orca keeps that setting on each device: Fire keeps its own.")
        if key in _UI_SETTING_BOOLS and type(value) is bool:
            continue
        if key in _UI_SETTING_CHOICES and value in _UI_SETTING_CHOICES[key]:
            continue
        if key == "filterRepoIds" and _ids(value):
            continue
        # ui-slice-preference-actions.ts:58-62: a new grouping writes the folds, and opens every group; and :189-198,
        # a fold: toggleCollapsedGroup and setCollapsedGroups send the whole set alone.
        if key == "collapsedGroups" and (value == [] if "groupBy" in ui else _ids(value)):
            continue
        if key == "worktreeCardProperties" and isinstance(value, list) and len(set(value)) == len(value) \
                and all(item in _CARD_PROPERTIES for item in value):
            continue
        raise ValueError("That sidebar setting is unavailable.")
    for key, value in settings.items():
        if key in _SETTINGS_BOOLS and type(value) is bool:
            continue
        raise ValueError("That sidebar setting is unavailable.")
    return ui, settings


def _folder_id(row: dict) -> str | None:
    identity = row.get("folderWorkspaceId")
    if isinstance(identity, str):
        return identity
    key = row.get("id", "")
    return key.removeprefix("folder:") if key.startswith("folder:") else None


def _selector(row: dict) -> str:
    if folder := _folder_id(row):
        return f"folder:{folder}"
    if key := (row.get("identity") or {}).get("key"):
        return f"identity:{key}"
    return "id:" + row["id"]


def _folder_row(row: dict) -> dict:
    return {**row, "id": f"folder:{row['id']}", "folderWorkspaceId": row["id"],
            "path": row.get("folderPath"), "displayName": row.get("name"), "workspaceKind": "folder",
            "hostId": row.get("executionHostId"), "projectId": "group:" + str(row.get("projectGroupId") or "")}


def _hidden_group_row(row: dict) -> dict:
    """A folder workspace in a project group Orca's projectGroup.list leaves out (1.4.301: a bot's or a bot group's
    home, in the hidden Bots group). Orca lists it under its bot, never as a project, so it is not drawn as one: it
    is a workspace Orca's sidebar does not show, like any other, and its chats carry that mark."""
    return {**_folder_row(row), "projectId": "other", "hiddenInOrca": True}


def local_workspace(row: dict) -> bool:
    return not (row.get("connectionId") or (row.get("executionHostId") or row.get("hostId") or "local") != "local")


async def create_folder(rpc, arguments: dict, target: dict | None) -> dict:
    from fire_engine import orca_world

    name, group_id, path = (arguments.get(key, "") for key in ("name", "project", "path"))
    if (target is not None or set(arguments) - {"name", "project", "path"}
            or not all(isinstance(value, str) for value in (name, group_id, path))
            or not 0 < len(name.strip()) <= 200 or len(group_id) > 200 or len(path) > 4096
            or (not group_id and not path) or (path and not PurePath(path).is_absolute())):
        raise orca_world.CallFailed("Enter a workspace name and choose a project or an absolute folder path.",
                                    code="invalid_arguments", status=400)
    if path:
        status, _ = await orca_world.call(rpc, "folderWorkspace.getPathStatus", {"scope": "path", "path": path})
        if (status.get("status") or {}).get("exists") is not True:
            raise orca_world.CallFailed("Choose an existing folder on the local host.",
                                        code="invalid_arguments", status=400)
    inventory, _ = await orca_world.call(rpc, "projectGroup.list", {})
    known = [group for group in inventory.get("groups", []) if local_workspace(group)]
    if group_id:
        group = next((group for group in known if group.get("id") == group_id), None)
        if group is None or not (group.get("parentPath") or path):
            raise orca_world.CallFailed("Choose a local project with a folder.", code="invalid_arguments", status=400)
    else:
        group = next((group for group in known if group.get("parentPath") == path), None)
        if group is None:
            created, _ = await orca_world.call(rpc, "projectGroup.create", {
                "name": PurePath(path).name or path, "parentPath": path,
            }, timeout=25, writes=True)
            group = created.get("group") or {}
    if not group.get("id"):
        raise orca_world.CallFailed("Orca did not publish the folder project.", code="refused", status=409)
    result, _ = await orca_world.call(rpc, "folderWorkspace.create", {
        "projectGroupId": group["id"], "name": name.strip(), **({"folderPath": path} if path else {}),
    }, timeout=25, writes=True)
    folder = result.get("folderWorkspace")
    if not isinstance(folder, dict) or not folder.get("id"):
        raise orca_world.CallFailed("Orca did not publish the folder workspace.", code="refused", status=409)
    return {"workspace": "folder:" + folder["id"]}


def workspace_facts(row: dict, repo: dict, snapshot: dict | None) -> dict:
    branch = row.get("branch") or ""
    git = row.get("git") or {}
    branch = branch or git.get("branch") or ""
    base = (repo.get("worktreeBaseRef") or "").removeprefix("refs/heads/").removeprefix("refs/remotes/origin/")
    branch = branch.removeprefix("refs/heads/")
    provenance = row.get("creatorProvenance") or {}
    tabs = (snapshot or {}).get("tabs") or []
    active = (snapshot or {}).get("activeTabId")
    awake = any(
        (tab.get("type") == "agent-session" and not tab.get("sleptAt") and (
            tab.get("status") != "sleeping" and (tab.get("chatStatus") or {}).get("state") != "sleeping"
        )) or (tab.get("type") == "terminal" and tab.get("terminal")) or tab.get("type") == "browser"
        for tab in tabs
    )
    return {
        "repo": row.get("repoId"), "machine": row.get("hostId") or repo.get("executionHostId") or "local",
        "kind": "folder" if _folder_id(row) or repo.get("kind") == "folder" else "worktree",
        "path": row.get("path"), "branch": branch or None, "comment": row.get("comment") or "",
        "defaultBranch": bool(row.get("isMainWorktree") or (base and branch == base)),
        "detached": bool(git.get("head") or row.get("head")) and not branch,
        "sleeping": not awake, "manualOrder": row.get("manualOrder", row.get("sortOrder")),
        "archived": row.get("isArchived") is True,
        **({"removalFailed": True} if row.get("removalError") and not row.get("removing") else {}),
        "cli": bool(row.get("cliProvenance")) or provenance.get("kind") == "cli",
        "automation": bool(row.get("automationProvenance")) or provenance.get("kind") == "automation",
        "otherClient": provenance.get("kind") in ("paired-device", "external-client", "runtime-client"),
        "activeChat": next((tab["sessionId"] for tab in tabs if tab.get("type") == "agent-session"
                            and tab.get("id") == active and isinstance(tab.get("sessionId"), str)), None),
    }


class WorkspaceSidebar:
    def __init__(self, result: Callable[[str, dict], Awaitable[dict]]) -> None:
        self.result = result

    async def view(self) -> tuple[dict, list[dict], list[dict]]:
        ui_result, project_result, group_result, folders_result = await asyncio.gather(
            self.result("ui.get", {}), self.result("project.list", {}),
            self.result("projectGroup.list", {}), self.result("folderWorkspace.list", {}),
        )
        ui = ui_result.get("ui") or {}
        statuses = [
            {"id": s["id"], "label": s["label"]}
            for s in ui.get("workspaceStatuses") or _DEFAULT_STATUSES
            if isinstance(s.get("id"), str) and isinstance(s.get("label"), str)
        ]
        groups = group_result.get("groups") or []
        shown = {group.get("id") for group in groups}
        return ({"activeWorkspace": ui.get("lastActiveWorktreeId"), "preferences": _prefs(ui), "statuses": statuses},
                (project_result.get("projects") or []) + [
                    {**group, "id": f"group:{group['id']}", "displayName": group.get("name")}
                    for group in groups
                ],
                [_hidden_group_row(row) if row.get("projectGroupId") and row["projectGroupId"] not in shown
                 else _folder_row(row) for row in folders_result.get("folderWorkspaces") or []])

    async def _worktree(self, workspace: str) -> dict:
        if workspace.startswith("folder:"):
            result = await self.result("folderWorkspace.list", {})
            return next((_folder_row(row) for row in result.get("folderWorkspaces") or []
                         if f"folder:{row['id']}" == workspace), {})
        result = await self.result("worktree.list", {})
        return next((row for row in result.get("worktrees") or [] if row.get("id") == workspace), {})

    async def set_workspace(self, workspace: str, field: str, value: object) -> dict:
        key = _WORKSPACE_FIELDS.get(field)
        if key is None:
            raise ValueError("Choose a workspace field.")
        if field in ("pinned", "unread"):
            if type(value) is not bool:
                raise ValueError("Choose an on or off value.")
        elif not isinstance(value, str) or len(value) > (4000 if field == "comment" else 200):
            raise ValueError("Enter a valid workspace value.")
        elif field == "status" and not value.strip():
            raise ValueError("Choose a workspace status.")
        row = await self._worktree(workspace)
        if not row:
            # Keep the selector validation narrow, including for hosts with older folder listings.
            raise LookupError("This workspace is no longer available.")
        if folder := _folder_id(row):
            if field == "name":
                if not str(value).strip():
                    raise ValueError("Enter a workspace name.")
                key = "name"
            await self.result("folderWorkspace.update", {"folderWorkspaceId": folder, "updates": {key: value}})
        else:
            params = {"worktree": _selector(row), key: value}
            if field == "unread" and value is False:
                params["acknowledgeAttention"] = True
            await self.result("worktree.set", params)
        return {"ok": True}

    async def activate(self, workspace: str, allowed: set[str] | None) -> dict:
        row = await self._worktree(workspace)
        if not row:
            raise LookupError("This workspace is no longer available.")
        selector = _selector(row)
        snapshot = await self.result("session.tabs.list", {"worktree": selector})
        chats = [tab for tab in snapshot.get("tabs") or [] if tab.get("type") == "agent-session"
                 and tab.get("sessionId") and (allowed is None or tab["sessionId"] in allowed)]
        if allowed is not None and not chats:
            raise LookupError("This workspace has no chat available in this door.")
        if not _folder_id(row):
            await self.result("worktree.activate", {"worktree": selector, "notifyClients": False})
        elif allowed is None and local_workspace(row):
            # Folder workspaces have no worktree.activate selector. Use Orca's persisted
            # workspace selection, as the desktop folder activation does.
            await self.result("ui.set", {"lastActiveWorktreeId": workspace, "lastActiveRepoId": None})
        active = next((tab for tab in chats if tab.get("id") == snapshot.get("activeTabId")), None)
        tab = active or (chats[0] if chats else None)
        if tab is not None:
            await self.result("session.tabs.activate",
                              {"worktree": selector, "tabId": tab["id"], "notifyClients": False})
        return {"chat": tab["sessionId"] if tab else None}

    async def reorder(self, ordered: list) -> dict:
        if len(ordered) < 2 or len(ordered) > 500 or not all(isinstance(key, str) for key in ordered):
            raise ValueError("Choose the workspaces to reorder.")
        rows = (await self.result("worktree.list", {})).get("worktrees") or []
        known = {row["id"]: row for row in rows}
        if len(set(ordered)) != len(ordered) or any(key not in known for key in ordered):
            raise ValueError("The workspace order has changed. Try again.")
        await self.result("worktree.persistSortOrder",
                          {"orderedIds": ordered, "hostIds": [known[key].get("hostId") or "local" for key in ordered]})
        return {"ok": True}

    async def rename_project(self, repo: str, name: str) -> dict:
        if not isinstance(name, str) or not name.strip() or len(name) > 200:
            raise ValueError("Enter a project name.")
        await self.result("repo.update", {"repo": f"id:{repo}", "updates": {"displayName": name.strip()}})
        return {"ok": True}

    async def agent_activity(self, body: dict) -> dict:
        """The Agents body's read and clear, as Orca's paired clients send them (agent-activity-methods.ts:
        agentActivity.setRead {paneKeys, read, upToTimestamp?} and agentActivity.clear {paneKeys}); the window
        applies them with its own rules and the next worktree.ps carries the result."""
        keys = body.get("paneKeys")
        if not isinstance(keys, list) or not 0 < len(keys) <= 1000 or not all(
            isinstance(key, str) and 0 < len(key) <= 500 for key in keys
        ):
            raise ValueError("Choose the agents.")
        if body.get("method") == "clear":
            await self.result("agentActivity.clear", {"paneKeys": keys})
            return {"ok": True}
        if body.get("method") != "setRead" or type(body.get("read")) is not bool:
            raise ValueError("Choose read or clear.")
        params: dict = {"paneKeys": keys, "read": body["read"]}
        upto = body.get("upToTimestamp")
        if body["read"] and isinstance(upto, (int, float)) and not isinstance(upto, bool) and upto > 0:
            params["upToTimestamp"] = upto
        await self.result("agentActivity.setRead", params)
        return {"ok": True}

    async def set_sidebar_settings(self, body: dict) -> dict:
        """One change from Orca's Workspace options menu in Fire: settings.update first, then ui.set, as Orca's
        card-layout setter sends both (ui-slice-preference-actions.ts:203-218). Orca's answers are the new values."""
        ui, settings = _sidebar_settings(body)
        answer: dict = {"ok": True}
        if settings:
            answer["settings"] = {key: value for key, value in
                                  ((await self.result("settings.update", settings)).get("settings") or {}).items()
                                  if key in settings}
        if ui:
            answer["ui"] = {key: value for key, value in ((await self.result("ui.set", ui)).get("ui") or {}).items()
                            if key in ui}
        return answer

    async def set_preferences(self, body: dict) -> dict:
        await self.result("ui.set", _preferences(body))
        return {"ok": True}


def mount(app) -> None:
    from fire_engine import orca_live
    from fire_engine.orca_chat import OrcaCallError
    from fire_engine import workspace_preferences

    workspace_preferences.mount(app)

    if orca_live.offer_path() is None:
        return

    @app.get("/api/orca/organizer")
    async def organizer(version: str = ""):
        """What Fire's organizer reads to draw Orca's sidebar as Orca orders it (OrcaChat.organizer_reads): reads only.
        Each answer carries its ``version``; asked again with it, an unchanged answer is only ``{version, same}``."""
        if orca_live.hub() is None:
            return JSONResponse({"error": "The workspace connection is unavailable."}, status_code=503)
        lane = app.state.lane
        if lane.allowed is not None:
            return JSONResponse({"error": "This door shows its own chats, not Orca's sidebar."}, status_code=403)
        try:
            reads = await lane._chat.organizer_reads()
        except (OrcaUnavailable, OrcaCallError) as exc:
            return JSONResponse({"error": str(exc) or "Orca could not answer."}, status_code=503)
        body = json.dumps(reads, sort_keys=True, separators=(",", ":"), default=str)
        current = hashlib.sha256(body.encode()).hexdigest()[:20]
        if version == current:
            return {"version": current, "same": True}
        return {**reads, "version": current}

    @app.post("/api/orca/sidebar/{action}")
    async def sidebar(action: str, request: Request):
        if orca_live.hub() is None:
            return JSONResponse({"error": "The workspace connection is unavailable."}, status_code=503)
        if "authorization" in request.headers:
            return JSONResponse({"error": "Workspace writes require the Fire window."}, status_code=403)
        lane = app.state.lane
        client = WorkspaceSidebar(lane._chat._result)

        def invalidate():
            lane._chat._tree_cache = None

        try:
            body = await request.json()
            if not isinstance(body, dict):
                raise ValueError("Choose a workspace action.")
            if lane.allowed is not None and action != "activate":
                return JSONResponse({"error": "This door cannot edit workspace metadata."}, status_code=403)
            workspace = body.get("workspace")
            if action in ("activate", "workspace", "read"):
                if not isinstance(workspace, str) or not workspace:
                    raise ValueError("Choose a workspace.")
            if action == "activate":
                return await client.activate(workspace, lane.allowed)
            if action == "workspace":
                if not isinstance(body.get("field"), str):
                    raise ValueError("Choose a workspace field.")
                return await client.set_workspace(workspace, body["field"], body.get("value"))
            if action == "read" and type(body.get("read")) is bool:
                return await client.set_workspace(workspace, "unread", not body["read"])
            if action == "reorder" and isinstance(body.get("ordered"), list):
                return await client.reorder(body["ordered"])
            if action == "project" and isinstance(body.get("repo"), str):
                return await client.rename_project(body["repo"], body.get("name"))
            if action == "preferences":
                return await client.set_preferences(body)
            if action == "agent-activity":
                return await client.agent_activity(body)
            if action == "settings":
                return await client.set_sidebar_settings(body)
            raise ValueError("Choose a workspace action.")
        except LookupError as exc:
            return JSONResponse({"error": str(exc)}, status_code=404)
        except ValueError as exc:
            return JSONResponse({"error": str(exc)}, status_code=400)
        except (OrcaUnavailable, OrcaCallError):
            return JSONResponse({"error": "Orca could not apply the workspace change."}, status_code=503)
        finally:
            if action in ("activate", "workspace", "read", "reorder", "project", "agent-activity"):
                invalidate()
            if action == "settings":
                invalidate()
                lane._chat.invalidate_sidebar()
