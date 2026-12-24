"""Headless Orca commands and snapshots on Fire's gated RPC connection."""
from __future__ import annotations

import asyncio
import math
import time

from fire_engine.orca_rpc import OrcaUnavailable


def rpc_for(app):
    lane = getattr(app.state, "lane", None)
    return getattr(getattr(lane, "_chat", None), "rpc", None)


class CallFailed(Exception):
    def __init__(self, message: str, *, code: str, status: int, home_code: str | None = None, view: object = None):
        super().__init__(message)
        self.code = code
        self.status = status
        self.home_code = home_code
        self.view = view


async def call(rpc, method: str, params: dict, *, timeout: float = 8, writes: bool = False,
               **envelope) -> tuple[object, str | None]:
    if rpc is None:
        raise CallFailed("Orca's runtime is unavailable.", code="not_supported", status=503)
    try:
        frame = await rpc.call(method, params, timeout_s=timeout, **envelope)
    except OrcaUnavailable as exc:
        timed_out = writes and ("within" in str(exc) or "closed the socket" in str(exc))
        raise CallFailed(str(exc), code="outcome_unknown" if timed_out else "not_supported",
                         status=504 if timed_out else 503) from exc
    return parse_frame(frame)


def parse_frame(frame) -> tuple[object, str | None]:
    if not isinstance(frame, dict):
        raise CallFailed("Orca returned a malformed RPC frame.", code="not_supported", status=502)
    result = frame.get("result")
    if frame.get("ok") is not True or (isinstance(result, dict) and result.get("ok") is False):
        failure = frame.get("error")
        view = None
        home_code = None
        if failure is None and isinstance(result, dict):
            view = result
            failure = result.get("error") or result.get("message")
            home_code = result.get("errorCode") or result.get("code")
        if isinstance(failure, dict):
            home_code = home_code or failure.get("code") or failure.get("type")
            if view is None:
                view = failure.get("data")
            failure = failure.get("message") or home_code
        if not isinstance(home_code, str):
            home_code = None
        reason = str(failure or home_code or "Orca refused the call.")
        code, status = {
            "invalid_argument": ("invalid_arguments", 400),
            "invalid_params": ("invalid_arguments", 400),
            "bad_request": ("invalid_arguments", 400),
            "method_not_found": ("not_supported", 503),
            "not_supported": ("not_supported", 503),
            "renderer_unavailable": ("not_supported", 503),
            "sharing_unavailable_on_host": ("not_supported", 503),
            "connectors_disabled": ("not_supported", 503),
            "managed_server_unavailable": ("not_supported", 503),
            "external_conversation_not_found": ("action_unavailable", 404),
            "forbidden": ("refused", 403),
        }.get(home_code, ("refused", 409))
        if reason == "managed_server_unavailable" or "not available on this runtime" in reason:
            code, status = "not_supported", 503
        elif reason == "Automation not found.":
            code, status = "action_unavailable", 404
        raise CallFailed(reason, code=code, status=status, home_code=home_code, view=view)
    return result, (frame.get("_meta") or {}).get("runtimeId")


def target_arguments(entry: dict, arguments: dict, target: dict | None) -> dict:
    params = dict(arguments)
    if target is not None:
        target_id = target.get("id")
        if (target.get("home") != "orca" or target.get("kind") != entry["target"]
                or not isinstance(target_id, str) or not target_id):
            raise CallFailed(f"target must name an Orca {entry['target']}.", code="invalid_arguments", status=400)
        name = entry.get("targetArgument")
        if name and name not in params:
            prefix = entry.get("targetPrefix")
            if prefix:
                if not target_id.startswith(prefix) or len(target_id) == len(prefix):
                    raise CallFailed(f"target.id must have a {prefix} prefix.", code="invalid_arguments", status=400)
                target_id = target_id[len(prefix):]
            selector_prefix = entry.get("selectorPrefix", "id:" if name == "worktree" else "")
            params[name] = selector_prefix + target_id
    return params


def named_worktree(repo, name) -> dict:
    if (not isinstance(repo, str) or not repo.removeprefix("id:").strip()
            or not isinstance(name, str) or not name.strip() or len(name) > 180):
        raise CallFailed("Choose a repository and enter a workspace name.", code="invalid_arguments", status=400)
    return {"repo": f"id:{repo.removeprefix('id:')}", "name": name.strip(), "setupDecision": "skip",
            "noParent": True, "refreshLocalBaseRefOnWorktreeCreate": False}


#: What a new worktree's call says about the project's setup script; with none of it Orca's host runs the script a branch
#: brings, as for a client older than its question (created-worktree-setup-trust.ts).
SETUP_ANSWERS = ("runHooks", "approvedSetupHash", "approvedSetupHashes")
#: No script has this hash. The host then leaves the branch's script out and answers with it (``setupTrustMismatch``), for
#: the user to approve (``worktree.runApprovedSetup``); the user's own script, kept in Orca's settings, still runs.
NOT_APPROVED = "not-approved"


def without_unseen_setup(params: dict) -> dict:
    """A ``worktree.create`` that runs no script of the branch's the user hasn't approved."""
    if params.get("setupDecision") in ("run", "skip") or any(params.get(name) for name in SETUP_ANSWERS):
        return params
    return {**params, "approvedSetupHash": NOT_APPROVED}


async def invoke(rpc, entry: dict, arguments: dict, target: dict | None, *, agent: bool, call_method=None,
                 nest_workspaces: bool | None = None) -> object:
    method = entry["orca"]["method"]
    params = target_arguments(entry, arguments, target)
    if entry["name"] == "workspaces.remove" and target and target["id"].startswith("folder:"):
        folder_id = target["id"].removeprefix("folder:")
        if not folder_id or arguments:
            raise CallFailed("Choose a folder workspace to delete.", code="invalid_arguments", status=400)
        method = "folderWorkspace.delete"
        params = {"folderWorkspaceId": folder_id, "requireUniqueId": True}
    if entry["family"] == "files" and method == "terminal.create":
        from fire_engine import orca_git_selection

        if not target or "worktree" in arguments or agent:
            raise CallFailed("Choose an Orca workspace for this change.", code="refused", status=403)
        return await orca_git_selection.invoke(rpc, entry["name"], params["worktree"], arguments)
    if entry["family"] == "github":
        from fire_engine.orca_integrations import GITHUB_ISSUE_COMMANDS, invoke_github_issue

        if entry["name"] in GITHUB_ISSUE_COMMANDS:
            return await invoke_github_issue(rpc, entry, target, params)
    if entry["name"] in ("automations.add", "automations.edit", "automations.agentChoices", "skills.remove", "artifacts.delete",
                         "github.issueCreate"):
        from fire_engine import orca_pages

        if entry["name"] == "github.issueCreate":
            return await orca_pages.create_issue(rpc, arguments)
        if entry["name"] == "automations.agentChoices":
            return await orca_pages.agent_choices(rpc, arguments.get("agent"))
        if entry["name"] == "skills.remove":
            return await orca_pages.remove_skill(rpc, target, arguments.get("workspace"))
        if entry["name"] == "artifacts.delete":
            return await orca_pages.delete_artifact(rpc, entry, target)
        return await orca_pages.save_automation(rpc, entry, arguments, target)
    if entry["name"] == "workspaces.createFolder":
        from fire_engine.workspace_sidebar import create_folder

        return await create_folder(rpc, arguments, target)
    if entry["family"] in ("linear", "jira") and entry["name"].split(".")[-1] in ("taskDetail", "taskAssign", "taskComment"):
        from fire_engine.orca_integrations import invoke_provider_issue

        return await invoke_provider_issue(rpc, entry, target, params)
    if entry["name"] == "workspaces.createNamed":
        repo, name, issue = params.get("repo"), params.get("name"), params.get("linkedIssue")
        if (set(params) - {"repo", "name", "linkedIssue"} or target is not None
                or ("linkedIssue" in params and (type(issue) is not int or issue < 1))):
            raise CallFailed("Choose a repository and enter a workspace name.", code="invalid_arguments", status=400)
        params = {**params, **named_worktree(repo, name)}
    elif entry["name"] == "workspaces.createForTask":
        from fire_engine.orca_integrations import task_worktree_link

        if set(params) != {"repo", "name"}:
            raise CallFailed("Choose a repository and enter a workspace name.", code="invalid_arguments", status=400)
        params = {**named_worktree(params["repo"], params["name"]), **await task_worktree_link(rpc, target)}
    elif entry["name"] == "automations.setAvailability":
        if set(arguments) != {"enabled"} or not isinstance(arguments["enabled"], bool) or target is None:
            raise CallFailed("Choose an automation and whether it is enabled.", code="invalid_arguments", status=400)
        params = {"id": target["id"], "updates": arguments, "expectedOwner": {"selector": {"kind": "self"}}}
    elif entry["name"] in ("automations.runNow", "automations.delete"):
        params = {**params, "expectedOwner": {"selector": {"kind": "self"}}}  # as Orca's own page asks
    if method == "worktree.create":
        params = without_unseen_setup(params)
        if nest_workspaces is not None:
            params = {**params, "nestWorkspaces": nest_workspaces}
    if call_method is not None:
        value, _ = await call_method(rpc, method, params)
        return value
    timeout = entry.get("timeoutSeconds", 8)
    if method == "terminal.wait":
        ms = params.get("timeoutMs")
        if type(ms) in (int, float) and (isinstance(ms, int) or math.isfinite(ms)):
            timeout = max(timeout, min(3598000, max(0, ms)) / 1000 + 2)
    value, _ = await call(rpc, method, params, timeout=timeout, writes=entry["effect"] != "read")
    if method == "git.diff" and isinstance(value, dict):
        from fire_engine.orca_git_selection import diff_version

        version = diff_version(value)
        if version:
            return {**value, "selectionVersion": version}

    if method == "github.prComments":
        from fire_engine.orca_integrations import classify_pull_request_comments

        return await classify_pull_request_comments(rpc, value)
    return value


TERMINAL_FIELDS = {
    "handle": "handle", "incarnation": "incarnationId", "ptyId": "ptyId",
    "workspace": "worktreeId", "worktreePath": "worktreePath", "branch": "branch",
    "machine": "executionHostId", "tabId": "tabId", "leafId": "leafId",
    "title": "title", "paneTitle": "paneTitle", "orphaned": "orphaned", "connected": "connected",
    "writable": "writable", "lastOutputAt": "lastOutputAt", "liveness": "liveness",
    "exitCause": "exitCause", "agentIdentity": "agentIdentity", "attention": "attention",
}
GIT_STATUS_FIELDS = (
    "entries", "head", "branch", "conflictOperation", "upstreamStatus", "lineStats", "branchLineTotal",
)


def source(method: str, at: int, runtime_id: str | None) -> dict:
    source = {"via": "orca-call", "name": method, "at": at}
    if isinstance(runtime_id, str):
        source["runtimeId"] = runtime_id
    return source


async def terminals(rpc, at: int) -> tuple[list[dict], bool]:
    result, runtime_id = await call(rpc, "terminal.list", {
        "limit": 10000, "includeVisualLayouts": False, "includePreview": False, "includeAttention": True,
    })
    origin = source("terminal.list", at, runtime_id)
    entities = []
    for row in result["terminals"]:
        if not isinstance(row, dict) or not row.get("handle"):
            continue
        entity = {"home": "orca", "id": row["handle"], "source": origin, "raw": row}
        entity.update({field: row[key] for field, key in TERMINAL_FIELDS.items() if key in row})
        liveness = entity.get("liveness")
        verdict = liveness.get("verdict") if isinstance(liveness, dict) else liveness
        if verdict == "exited" or row.get("exitCause") is not None:
            entity["state"] = "exited"
        elif row.get("connected") and verdict != "unverifiable":
            entity["state"] = "running"
        else:
            entity["state"] = "unknown"
        entities.append(entity)
    return entities, result.get("truncated") is True


async def git_statuses(rpc, at: int, workspace: str | None = None) -> tuple[list[dict], list[dict]]:
    if workspace:
        ids = [workspace.removeprefix("id:")]
    else:
        result, _ = await call(rpc, "worktree.list", {})
        ids = list(dict.fromkeys(row["id"] for row in result["worktrees"] if row.get("id") and not row.get("isBare")))
    slots = asyncio.Semaphore(4)

    async def one(workspace_id):
        async with slots:
            selector = workspace_id if workspace_id.startswith("folder:") else f"id:{workspace_id}"
            result, runtime_id = await call(rpc, "git.status", {"worktree": selector})
        return {"home": "orca", "id": workspace_id, "workspace": workspace_id,
                "source": source("git.status", at, runtime_id), "raw": result,
                **{key: result[key] for key in GIT_STATUS_FIELDS if key in result}}

    entities = []
    unavailable = []
    for workspace_id, result in zip(ids, await asyncio.gather(*(one(ws) for ws in ids), return_exceptions=True)):
        if isinstance(result, CallFailed):
            unavailable.append({"home": "orca", "source": "git.status", "status": result.status,
                                "reason": f"{workspace_id}: {result}"[:400]})
        elif isinstance(result, BaseException):
            raise result
        else:
            entities.append(result)
    return entities, unavailable


async def git_history(rpc, at: int, workspace: str) -> dict:
    workspace_id = workspace.removeprefix("id:")
    result, runtime_id = await call(rpc, "git.history", {"worktree": f"id:{workspace_id}", "limit": 50})
    return {"home": "orca", "id": workspace_id, "workspace": workspace_id,
            "source": source("git.history", at, runtime_id), "raw": result,
            **{key: result[key] for key in ("items", "hasMore", "currentRef", "remoteRef", "baseRef",
                                          "mergeBase", "hasIncomingChanges", "hasOutgoingChanges") if key in result}}
