"""Saved Orca sessions that can open a structured chat in Fire."""
from __future__ import annotations

import asyncio
import os
import uuid
from pathlib import PurePath

from fastapi import Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field

from fire_engine import handoff, orca_world, orca_world_admin
from fire_engine.connected_updates import PROGRAM_APPS, delegated_environment
from fire_engine.chat_lifecycle import LifecycleRefused
from fire_engine.orca_chat import OrcaCallError, client_operation_id, payload_fingerprint
from fire_engine.orca_rpc import OrcaUnavailable
from fire_engine.workspace_sidebar import _folder_row, _selector, local_workspace


ROUTES = "/api/history/"


class SavedTarget(BaseModel):
    model_config = ConfigDict(extra="forbid")
    record: str = Field(min_length=1, max_length=8192)


class TerminalTarget(SavedTarget):
    workspace: str | None = Field(default=None, min_length=1, max_length=8192)


class ChatTarget(BaseModel):
    """A chat (Orca's agent session) and its workspace."""
    model_config = ConfigDict(extra="forbid")
    chat: str = Field(min_length=1, max_length=512)
    workspace: str = Field(min_length=1, max_length=8192)


class HandoffTarget(SavedTarget):
    agent: str = Field(min_length=1)
    prompt: str = Field(min_length=1, max_length=handoff.MAX_PROMPT_CHARS)
    model: str | None = None
    effort: str | None = None


async def _source(rpc, record: str, *, include_folders: bool = False,
                  workspace_id: str | None = None) -> tuple[dict, dict]:
    reads = [orca_world.call(rpc, "aiVault.listSessions", {}), orca_world.call(rpc, "worktree.list", {})]
    if include_folders:
        reads.append(orca_world.call(rpc, "folderWorkspace.list", {}))
    (vault, _), (inventory, _), *folders = await asyncio.gather(*reads)
    row = next((session for session in vault.get("sessions", []) if session.get("id") == record), None)
    if not row or row.get("executionHostId") != "local":
        raise LookupError("The saved session is unavailable on this host.")
    candidates = [workspace for workspace in inventory.get("worktrees", [])
                  if workspace.get("id") and workspace.get("path") and local_workspace(workspace)
                  and not any(workspace.get(key) for key in ("isBare", "isArchived", "removing"))]
    if folders:
        candidates.extend(_folder_row(folder) for folder in folders[0][0].get("folderWorkspaces", [])
                          if folder.get("id") and folder.get("folderPath") and local_workspace(folder)
                          and not folder.get("isArchived"))
    owner = (row.get("structuredSession") or {}).get("workspaceId")
    if owner:
        workspace = next((candidate for candidate in candidates if candidate["id"] == owner), None)
        if workspace:
            return row, workspace
        raise LookupError("The session's workspace is unavailable.")
    if workspace_id is not None:
        candidates = [candidate for candidate in candidates if candidate["id"] == workspace_id]
    for path in [row.get("cwd"), *(row.get("cwdAliases") or [])]:
        if not path:
            continue
        cwd = PurePath(path)
        matches = [candidate for candidate in candidates if cwd.is_relative_to(candidate["path"])]
        if matches:
            return row, max(matches, key=lambda candidate: len(PurePath(candidate["path"]).parts))
    raise LookupError("The session's workspace is unavailable.")


async def _resume(rpc, row: dict, workspace: dict) -> dict:
    if (row.get("agent") != "codex" or row.get("structuredSession") or row.get("codexHome")
            or not row.get("sessionId") or not row.get("messageCount")):
        raise LifecycleRefused("This session cannot be resumed in a new chat.")
    fields = {"worktree": "id:" + workspace["id"], "agent": row["agent"],
              "resumeFrom": {"providerSessionId": row["sessionId"]}}
    support, _ = await orca_world.call(rpc, "agentSession.createSupport", fields)
    if support.get("supported") is not True:
        raise LifecycleRefused("Orca cannot open this conversation as a chat in its workspace.")
    chat = "codex_" + str(uuid.uuid4()).replace("-", "_")
    envelope = {"sessionId": chat, "clientOperationId": client_operation_id(), "expectedRuntimeFence": None,
                "payloadFingerprint": payload_fingerprint("agentSession.create", chat, fields)}
    result, _ = await orca_world.call(rpc, "agentSession.create", {"envelope": envelope, **fields},
                                      timeout=90, writes=True)
    if not (result.get("value") or {}).get("tabId"):
        raise LifecycleRefused("Orca did not publish a chat tab for the saved session.")
    return {"sessionId": chat, "worktreeId": workspace["id"]}


#: What Orca answers when it won't resume a session by its id: an Orca without the call, an agent it can't resume, or a
#: host it leaves to its older way. Each comes before Orca starts anything.
NOT_BY_ID = frozenset({"method_not_found", "invalid_argument", "agent_session_legacy_required",
                       "agent_session_identity_required"})
#: Agents whose session needs more than its id: a data folder of its own, or a transcript to read. Orca's history has
#: that in the session's own line.
BY_ITS_LINE = frozenset({"antigravity", "dsh", "kiro"})


def _provider_session(row: dict) -> dict:
    """The session as Orca names an agent's own one."""
    return {"key": "conversation_id" if row["agent"] == "cursor" else "session_id", "id": row["sessionId"]}


async def _resume_by_id(rpc, row: dict, workspace: dict) -> str | None:
    """The session's terminal as Orca itself resumes one (``terminal.ensureAgentSession``, as its plugins' agent.resume):
    Orca plans the line from the user's own launch settings, and a session that already runs in a terminal is that
    terminal. None when Orca doesn't resume this one so, with nothing started. It opens in the workspace's folder."""
    agent = row["agent"]
    if agent in BY_ITS_LINE:
        return None
    try:
        result, _ = await orca_world.call(rpc, "terminal.ensureAgentSession", {
            "kind": "explicit", "worktree": _selector(workspace), "agent": agent,
            "providerSession": {**_provider_session(row), "transcriptPath": row["filePath"]},
            **({"ompResumeFilePath": row["filePath"]} if agent == "omp" else {}),
            "presentation": "background",
        }, timeout=35, writes=True)
    except orca_world.CallFailed as exc:
        if exc.home_code in NOT_BY_ID or str(exc) in NOT_BY_ID:
            return None
        raise
    return (result.get("terminal") or {}).get("handle")


async def _resume_by_line(rpc, row: dict, workspace: dict) -> str | None:
    """The session's terminal from the resume line Orca's history gives with it, in the session's own folder. The line is
    the agent's plain one, without the user's launch settings."""
    line = row.get("resumeCommand")
    if not line:
        raise LifecycleRefused("Orca has no way to resume this session in a terminal.")
    if row["agent"] == "codex":
        line += " -c check_for_update_on_startup=false"
    try:
        update_env = delegated_environment(PROGRAM_APPS.get(row["agent"]), os.environ)
    except (OSError, ValueError):
        raise LifecycleRefused("Fire could not prepare the app update controls.") from None
    result, _ = await orca_world.call(rpc, "session.tabs.createTerminal", {
        "worktree": _selector(workspace), "command": line,
        **({"cwd": row["cwd"]} if row.get("cwd") else {}),
        **({"env": update_env} if update_env else {}),
        # A session of the user's own Codex folder: not the one Orca gives its terminals.
        **({"envToDelete": ["CODEX_HOME", "ORCA_CODEX_HOME"]} if row["agent"] == "codex" else {}),
        "launchAgent": row["agent"],
        **({"resumeProviderSession": _provider_session(row)} if row["agent"] != "antigravity" else {}),
        "startupCommandDelivery": "fast",
        "activate": False, "select": True, "navigation": "caller",
    }, timeout=35, writes=True)
    return (result.get("tab") or {}).get("terminal")


async def _resume_terminal(rpc, row: dict, workspace: dict) -> dict:
    if (row.get("structuredSession") or row.get("codexHome") or row.get("accountHome")
            or not row.get("sessionId") or not row.get("filePath") or not row.get("messageCount")):
        raise LifecycleRefused("This saved session cannot be resumed in a terminal.")
    prepared, _ = await orca_world.call(rpc, "aiVault.prepareSessionResume", {
        "agent": row["agent"], "sessionId": row["sessionId"], "filePath": row["filePath"], "codexHome": None,
    }, timeout=25, writes=True)
    if not isinstance(prepared.get("useRealCodexHome"), bool) or prepared.get("substituteCodexHome"):
        raise LifecycleRefused("Orca could not prepare this saved session on the local host.")
    handle = None
    if not row.get("cwd") or PurePath(row["cwd"]) == PurePath(workspace["path"]):
        handle = await _resume_by_id(rpc, row, workspace)
    if handle is None:
        handle = await _resume_by_line(rpc, row, workspace)
    if not isinstance(handle, str) or not handle:
        raise LifecycleRefused("Orca did not publish a terminal for the saved session.")
    return {"terminal": handle, "workspace": workspace["id"]}


async def continue_in_terminal(rpc, chat: str, workspace_id: str) -> dict:
    """Orca's "Continue in terminal" on a chat (runNativeChatCliFork), as Orca's paired clients ask for it: one
    session.tabs.createTerminal with the chat as ``sourceChatFork``. Orca's host prepares the chat's conversation, plans
    the CLI's command (a fork of it, or a resume of the copy it made) and opens the terminal in the chat's workspace
    (createMobileChatForkTerminal). The chat stays as it was."""
    result, _ = await orca_world.call(rpc, "session.tabs.createTerminal", {
        "worktree": "id:" + workspace_id, "sourceChatFork": {"sessionId": chat},
        "clientMutationId": "fire-fork-" + str(uuid.uuid4()),
        "activate": False, "select": True, "navigation": "caller",
    }, timeout=90, writes=True)
    handle = (result.get("tab") or {}).get("terminal")
    if not isinstance(handle, str) or not handle:
        raise LifecycleRefused("Orca did not open a terminal for this chat.")
    return {"terminal": handle, "workspace": workspace_id}


async def _prepare_handoff(rpc, row: dict, workspace: dict) -> dict:
    agent = row.get("agent")
    transcript = row.get("filePath") if agent not in ("opencode", "opencode2") else None
    turns = [turn for turn in row.get("previewMessages", []) if turn.get("text", "").strip()]
    if not (transcript or turns):
        raise LifecycleRefused("This session has no saved context to hand off.")
    agents = await handoff.launchable_agents(rpc, workspace["id"])
    return {"agents": agents, "defaultAgent": await handoff.default_agent(rpc, agents), "request": {
        "source": {
            "capturedText": "\n\n".join(f"{turn['role']}: {turn['text'].strip()}" for turn in turns),
            "sourceAgent": agent, "sourceTitle": row.get("title"), "sourceWorkingDirectory": row.get("cwd"),
            "transcriptPath": transcript, "lastPrompt": row.get("lastUserPrompt"),
            "lastAssistantMessage": next((turn["text"] for turn in reversed(turns) if turn["role"] == "assistant"), None),
        },
        "worktreeId": workspace["id"], "workspacePath": workspace["path"],
        "initialCwd": row.get("cwd") or workspace["path"], "launchSource": "sidebar",
    }}


def mount(app, is_agent) -> None:
    from fire_engine import session_search

    if (voices := getattr(app.state, "chat_voices", None)) is not None:
        session_search.mount(app, voices.state_root)

    async def run(request: Request, record: str, operation, *, writes=False, include_folders=False,
                  workspace_id=None, source=True):
        if writes and is_agent(request):
            return JSONResponse({"error": "Only a user can change saved sessions."}, status_code=403)
        rpc = orca_world_admin.rpc_for(app)
        try:
            if not source:
                return await operation(rpc, None, None)
            row, workspace = await _source(rpc, record, include_folders=include_folders, workspace_id=workspace_id)
            return await operation(rpc, row, workspace)
        except LookupError as exc:
            return JSONResponse({"error": str(exc)}, status_code=404)
        except (LifecycleRefused, handoff.HandoffRefused) as exc:
            return JSONResponse({"error": str(exc)}, status_code=409)
        except orca_world.CallFailed as exc:
            return JSONResponse({"error": str(exc), "code": exc.code}, status_code=exc.status)
        except (OrcaUnavailable, OrcaCallError) as exc:
            return JSONResponse({"error": str(exc)}, status_code=503)

    @app.post(ROUTES + "resume-chat")
    async def resume(request: Request, target: SavedTarget):
        return await run(request, target.record, _resume, writes=True)

    @app.post(ROUTES + "resume-terminal")
    async def resume_terminal(request: Request, target: TerminalTarget):
        return await run(request, target.record, _resume_terminal, writes=True, include_folders=True,
                         workspace_id=target.workspace)

    @app.post(ROUTES + "continue-in-terminal")
    async def continue_chat_in_terminal(request: Request, target: ChatTarget):
        async def operation(rpc, _row, _workspace):
            return await continue_in_terminal(rpc, target.chat, target.workspace)

        if is_agent(request):
            return JSONResponse({"error": "Only a user can continue a chat in a terminal."}, status_code=403)
        return await run(request, "", operation, writes=True, source=False)

    @app.get(ROUTES + "handoff")
    async def prepare_handoff(request: Request, record: str):
        return await run(request, record, _prepare_handoff)

    @app.post(ROUTES + "handoff")
    async def start_handoff(request: Request, target: HandoffTarget):
        async def launch(rpc, row, workspace):
            return await handoff.launch_in_workspace(rpc, workspace["id"], target.agent, target.prompt,
                                                     app.state.lane.lifecycle, model=target.model, effort=target.effort,
                                                     cwd=row.get("cwd"))

        return await run(request, target.record, launch, writes=True)
