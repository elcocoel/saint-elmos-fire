"""Workspace-scoped file and editor data, using Orca's own calls and file watch."""

from __future__ import annotations

import asyncio
import json
from urllib.parse import urlencode

from fastapi import Request
from fastapi.responses import JSONResponse, StreamingResponse

from fire_engine import agent_arguments, orca_live
from fire_engine.file_discovery import safe_relative
from fire_engine.orca_chat import OrcaCallError, _error_text
from fire_engine.orca_rpc import OrcaUnavailable

KINDS = {"fileRoot": "FileRoot", "file": "File", "editorTab": "EditorTab", "reviewNote": "ReviewNote"}
COMMAND_PREFIX = "/api/orca/files/"
BODY_LIMIT = 16 * 1024 * 1024  # Orca allows 10 MiB of artifact content and binary requests encode bytes in Base64.
_FENCED = {
    "files.formatText", "files.write", "files.writeIfUnchanged", "files.writeBase64", "files.writeBase64Chunk",
    "files.createFile", "files.createDir", "files.createDirNoClobber", "files.commitUpload",
    "files.replaceWithUpload", "files.rename", "files.copy", "files.delete", "files.saveBegin",
}
_HOST_SCOPED = {"files.browseServerDir"}
_UNSCOPED = {"files.saveChunk", "files.saveCommit", "files.saveAbort", "files.unwatch"}
_REVIEW_FIELDS = {"diffComments", "diffCommentsBase", "mobileDiffReview"}


def _selector(workspace: str) -> str:
    return workspace if workspace.startswith("id:") else f"id:{workspace}"


async def _permitted(lane, workspace: str) -> bool:
    if lane.allowed is None:
        return True
    for chat in lane.allowed:
        try:
            if await lane._chat.chat_worktree(chat) == workspace.removeprefix("id:"):
                return True
        except (OrcaUnavailable, OrcaCallError):
            continue
    return False


def _error(message: str, code: str, status: int) -> JSONResponse:
    return JSONResponse({"message": message, "code": code}, status_code=status)


async def _call(rpc, method: str, params: dict, *, write: bool = False) -> tuple[int, object]:
    try:
        frame = await rpc.call(method, params, timeout_s=30 if write else 8)
    except OrcaUnavailable as exc:
        message = str(exc)
        if write and not message.startswith("Orca runtime file"):
            return 504, {"code": "outcome_unknown", "message": message}
        return 503, {"code": "not_supported", "message": message}
    if frame.get("ok") is True:
        result = frame.get("result")
        if isinstance(result, dict) and result.get("ok") is False and "diskConflict" in result:
            return 409, {**result, "code": "stale", "message": f"Disk conflict: {result['diskConflict']}."}
        return 200, result
    error = frame.get("error")
    home_code = error.get("code") if isinstance(error, dict) else None
    message = _error_text(frame)
    code, status = {
        "invalid_argument": ("invalid_arguments", 422),
        "forbidden": ("refused", 403),
        "unknown_method": ("not_supported", 503),
        "sharing_unavailable_on_host": ("not_supported", 503),
    }.get(home_code, ("refused", 409))
    if message == "renderer_unavailable":
        code, status = "not_supported", 503
    payload = {"code": code, "message": message}
    if isinstance(home_code, str):
        payload["homeCode"] = home_code
    if isinstance(error, dict) and "data" in error:
        payload["data"] = error["data"]
    return status, payload


def _entity(kind: str, workspace: str, native_id: str, method: str, at: int, fields: dict) -> dict:
    entity_id = json.dumps([workspace, native_id], separators=(",", ":"))
    ref = {"home": "orca", "kind": kind, "id": entity_id}
    entity = {**fields, "home": "orca", "id": entity_id, "workspace": workspace,
              "source": {"via": "orca-call", "name": method, "at": at}}
    return {"ref": ref, "entity": entity}


async def snapshot(app, workspace: str, kinds: set[str], at: int) -> tuple[list[dict], list[dict]]:
    lane = app.state.lane
    rpc = getattr(lane._chat, "rpc", None)
    if rpc is None or not await _permitted(lane, workspace):
        return [], [{"source": "files", "home": "orca", "status": 404, "reason": "Workspace unavailable."}]
    entities, unavailable = [], []

    def append(kind: str, native_id: str, method: str, fields: dict) -> None:
        entities.append(_entity(kind, workspace.removeprefix("id:"), native_id, method, at, fields))

    async def read(method: str, **params) -> dict:
        status, result = await _call(rpc, method, {"worktree": _selector(workspace), **params})
        if status != 200 or not isinstance(result, dict):
            unavailable.append({"source": method, "home": "orca", "status": status if status != 200 else 502,
                                "reason": str(result.get("message", "Orca returned no data.")
                                              if isinstance(result, dict) else "Orca returned no data.")[:400]})
            return {}
        return result

    if kinds & {"fileRoot", "file"}:
        method = "files.list"
        listed = await read(method)
        if listed and "fileRoot" in kinds:
            append("fileRoot", "", method, {k: listed[k] for k in ("rootPath", "totalCount", "truncated") if k in listed})
        if "file" in kinds:
            for row in listed.get("files") or []:
                if isinstance(row, dict) and isinstance(row.get("relativePath"), str):
                    append("file", row["relativePath"], method, row)
    if "editorTab" in kinds:
        method = "session.tabs.list"
        tabs = await read(method, matchFolderWorkspaces=True)
        for row in tabs.get("tabs") or []:
            if isinstance(row, dict) and row.get("type") in ("file", "markdown", "diff") and isinstance(row.get("id"), str):
                fields = {**row, "tabId": row["id"]}
                if "snapshotVersion" in tabs:
                    fields["snapshotVersion"] = tabs["snapshotVersion"]
                append("editorTab", row["id"], method, fields)
    if "reviewNote" in kinds:
        method = "worktree.show"
        shown = await read(method, matchFolderWorkspaces=True)
        for row in (shown.get("worktree") or {}).get("diffComments") or []:
            if isinstance(row, dict) and isinstance(row.get("id"), str):
                source = row.get("source")
                fields = {**row, "noteId": row["id"]}
                fields.pop("source", None)
                if isinstance(source, str):
                    fields["noteSource"] = source
                append("reviewNote", row["id"], method, fields)
    return entities, unavailable


def mount(app, commands, is_agent, agent_refused) -> None:
    @app.post(COMMAND_PREFIX + "{action}")
    async def file_command(action: str, request: Request):
        entry = commands().get(action)
        if entry is None or entry["engine"] != f"POST {COMMAND_PREFIX}{action}":
            return _error("Unknown Orca file command.", "action_unavailable", 404)
        agent = is_agent(request)
        if agent and (agent_refused(entry) or entry.get("userOnly") is True):
            return _error("This command needs the user in Fire.", "refused", 403)
        body = await request.body()
        if len(body) > BODY_LIMIT:
            return _error("File command payload is too large.", "invalid_arguments", 413)
        try:
            params = json.loads(body)
        except ValueError:
            params = None
        if not isinstance(params, dict):
            return _error("File command arguments must be a JSON object.", "invalid_arguments", 400)
        if agent and (reason := agent_arguments.refusal(entry, params)):
            return _error(reason, "refused", 403)
        method = entry["orca"]["method"]
        lane = app.state.lane
        rpc = getattr(lane._chat, "rpc", None)
        if rpc is None:
            return _error("Orca file commands are unavailable.", "not_supported", 503)
        workspace = params.get("worktree")
        needs_workspace = method not in _HOST_SCOPED | _UNSCOPED and not method.startswith("artifacts.")
        if needs_workspace:
            if not isinstance(workspace, str) or not workspace:
                return _error("Select an Orca workspace.", "invalid_arguments", 400)
            if not await _permitted(lane, workspace):
                return _error("Workspace is outside the allowed chats.", "refused", 403)
            params["worktree"] = _selector(workspace)
        elif method in _HOST_SCOPED and lane.allowed is not None:
            return _error("Server directories are outside the allowed chats.", "refused", 403)

        if agent and method == "files.resolveTerminalPath":
            path = params.get("pathText")
            if not safe_relative(path) or path.startswith("~") or any(
                params.get(key) for key in ("cwd", "terminal", "crossWorkspace", "nativeChatContext")
            ):
                return _error("Resolving a host file outside the workspace needs the user in Fire.", "refused", 403)

        if method == "files.watch":
            if orca_live.hub() is None:
                return _error("Orca's file watch is unavailable.", "not_supported", 503)
            return {"url": COMMAND_PREFIX + "watch?" + urlencode({"workspace": workspace.removeprefix("id:")})}

        if method == "files.unwatch" and not str(params.get("subscriptionId", "")).startswith("files-watch-"):
            return _error("A file watch subscription ID is required.", "invalid_arguments", 400)
        if method == "worktree.show":
            params = {"worktree": params["worktree"], "matchFolderWorkspaces": True}
        elif method == "worktree.set":
            fields = _REVIEW_FIELDS & params.keys()
            if not fields:
                return _error("Include the review notes or review state to save.", "invalid_arguments", 400)
            if params["worktree"].startswith("id:folder:"):
                if fields != {"diffComments"}:
                    return _error("Orca folder notes support replacing the note list.", "not_supported", 503)
                method = "folderWorkspace.update"
                params = {"folderWorkspaceId": params["worktree"].removeprefix("id:folder:"),
                          "requireUniqueId": True, "updates": {"diffComments": params["diffComments"]}}
            else:
                params = {"worktree": params["worktree"], **{key: params[key] for key in fields}}
        if method in _FENCED and "expectedExecutionHostId" not in params:
            status, shown = await _call(rpc, "worktree.show", {
                "worktree": params["worktree"], "matchFolderWorkspaces": True,
            })
            if status != 200:
                return JSONResponse(shown, status_code=status)
            row = shown.get("worktree", {}) if isinstance(shown, dict) else {}
            host = row.get("identity", {}).get("executionHostId") or row.get("hostId")
            if not isinstance(host, str) or not host:
                return _error("Orca did not resolve the workspace host.", "not_supported", 503)
            params["expectedExecutionHostId"] = host

        status, result = await _call(rpc, method, params, write=entry["effect"] != "read")
        if method == "folderWorkspace.update" and status == 200 and not (result or {}).get("folderWorkspace"):
            return _error("Orca did not save the folder review notes.", "refused", 409)
        return JSONResponse(result, status_code=status)

    @app.get(COMMAND_PREFIX + "watch")
    async def watch(workspace: str):
        live = orca_live.hub()
        if live is None:
            return _error("Orca's file watch is unavailable.", "not_supported", 503)
        if not await _permitted(app.state.lane, workspace):
            return _error("Workspace is outside the allowed chats.", "refused", 403)
        workspace = workspace.removeprefix("id:")

        async def stream():
            queue = live.watch_file_events(workspace)
            try:
                while True:
                    try:
                        frame = await asyncio.wait_for(queue.get(), timeout=orca_live.SSE_KEEPALIVE_S)
                    except TimeoutError:
                        yield b": keepalive\n\n"
                        continue
                    yield orca_live._sse(frame)
            finally:
                live.unwatch_file(workspace, queue)

        return StreamingResponse(stream(), media_type="text/event-stream",
                                 headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})
