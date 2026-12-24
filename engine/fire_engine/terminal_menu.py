"""The terminal menu's agent-session rows, as Orca 1.4.309's terminal pane runs them (row 58 of the terminal inventory).

Orca's renderer reads these from its store; Fire reads the same facts from Orca's host over RPC:

* ``GET  /api/terminals/agent-facts``  (read) the pane's agent as Orca's hooks report it (``session.tabs.listAll``'s
  ``agentStatus``): its agent, provider session, last prompt and reply, and whether the host names an Orca session
  id for it (Copy Orca Session ID's gate, ``canPaneOfferAgentId``), plus the workspace it works in.
* ``POST /api/terminals/orca-session-id`` (read) Orca's ``terminal.agentId``: the id the pane's host resolves at click.
* ``GET  /api/terminals/handoff`` (read) Hand off to agent: the source as Orca's
  ``prepareAgentSessionContinuationFromPane`` builds it, and the agents that can take over in that workspace.
* ``POST /api/terminals/handoff`` (a write) the new chat in the same workspace, as Fire's chat hand-off does.
* ``POST /api/terminals/fork`` (a write) Fork Agent Session…'s Create fork: Orca's ``startAgentSessionFork``, a
  top-level git worktree from the source's branch, then the agent's new chat in it.

The prompt is always built in the page by Orca's own code (packages/orca-terminal), from the terminal's own text.
"""

from __future__ import annotations

import logging

from fastapi import Request
from fastapi.responses import JSONResponse

from fire_engine import handoff, orca_world_admin
from fire_engine.chat_lifecycle import LifecycleRefused
from fire_engine.orca_chat import OrcaCallError, _frame_result, client_operation_id
from fire_engine.orca_rpc import OrcaUnavailable

logger = logging.getLogger(__name__)

FORK_LAUNCH_SOURCE = "terminal_context_menu"  # Orca's launch source for the menu's fork (telemetry only)
FLOATING_TERMINAL_WORKTREE_ID = "global-floating-terminal"  # shared/workspace/identity/floating-workspace-id.ts


class NotFound(LookupError):
    pass


async def _call(rpc, method: str, params: dict, timeout_s: float = 15.0) -> dict:
    return _frame_result(await rpc.call(method, params, timeout_s=timeout_s))


async def _tab(rpc, terminal: str) -> tuple[str, dict]:
    """The terminal's tab in Orca's tab list, with the workspace that holds it."""
    tabs = await _call(rpc, "session.tabs.listAll", {})
    for snapshot in tabs.get("snapshots") or []:
        for tab in snapshot.get("tabs") or []:
            status = tab.get("agentStatus") or {}
            if tab.get("type") == "terminal" and terminal in (tab.get("terminal"), status.get("terminalHandle")):
                return str(snapshot.get("worktree") or status.get("worktreeId") or ""), tab
    raise NotFound(f"Orca does not list the terminal {terminal}.")


def _agent(tab: dict) -> str | None:
    """Orca's order (resolveSourceAgent, resolveTuiAgent): the pane's detected agent, else the tab's launched one."""
    detected = (tab.get("agentStatus") or {}).get("agentType")
    for value in (detected, tab.get("launchAgent")):
        if isinstance(value, str) and value:
            return value
    return None


def _text(value) -> str | None:
    return value if isinstance(value, str) and value.strip() else None


async def _worktree(rpc, worktree_id: str) -> dict | None:
    rows = (await _call(rpc, "worktree.list", {})).get("worktrees") or []
    return next((row for row in rows if row.get("id") == worktree_id), None)


async def agent_facts(rpc, terminal: str) -> dict:
    worktree_id, tab = await _tab(rpc, terminal)
    status = tab.get("agentStatus") or {}
    session = status.get("providerSession") or {}
    worktree = await _worktree(rpc, worktree_id) or {}
    return {
        "terminal": terminal,
        "worktreeId": worktree_id,
        "worktreeName": _text(worktree.get("displayName")),
        "branch": str(worktree.get("branch") or "").removeprefix("refs/heads/") or None,
        "paneKey": _text(status.get("paneKey")),
        "title": _text(tab.get("customTitle")) or _text(tab.get("title")),
        "agent": _agent(tab),
        "providerSessionId": _text(session.get("id")),
        "transcriptPath": _text(session.get("transcriptPath")),
        "cwd": _text(session.get("cwd")),
        "lastPrompt": _text(status.get("prompt")),
        "lastAssistantMessage": _text(status.get("lastAssistantMessage")),
        # canPaneOfferAgentId: a live row offers it when its host stamped the field (an id, or null while unresolved).
        "orcaSessionIdOffered": "orcaSessionId" in status and status.get("restoredUnconfirmed") is not True,
    }


async def orca_session_id(rpc, terminal: str, pane_key: str | None) -> dict:
    worktree_id, tab = await _tab(rpc, terminal)
    key = pane_key or _text((tab.get("agentStatus") or {}).get("paneKey"))
    if not key:
        return {"orcaSessionId": None}
    result = await _call(rpc, "terminal.agentId", {"paneKey": key, "worktreeId": worktree_id})
    value = result.get("orcaSessionId")
    return {"orcaSessionId": value if isinstance(value, str) and value else None}


async def read_handoff(rpc, terminal: str) -> dict:
    facts = await agent_facts(rpc, terminal)
    worktree = await _worktree(rpc, facts["worktreeId"]) or {}  # its path; worktree.list is the one place it is
    agents = await handoff.launchable_agents(rpc, facts["worktreeId"])
    return {
        **facts,
        "workingDirectory": facts["cwd"] or worktree.get("path"),
        "workspacePath": worktree.get("path"),
        "agents": agents,
        "defaultAgent": await handoff.default_agent(rpc, agents),
    }


async def launch_handoff(rpc, terminal: str, agent: str, prompt: str, lifecycle, *, model, effort) -> dict:
    worktree_id, _tab_row = await _tab(rpc, terminal)
    return await handoff.launch_in_workspace(rpc, worktree_id, agent, prompt, lifecycle, model=model, effort=effort)


async def create_fork(rpc, terminal: str, *, name: str, display_name: str, agent: str | None, lifecycle) -> dict:
    """startAgentSessionFork: a top-level worktree from the source's branch (getUsableForkBase refuses the floating
    workspace, a branchless, archived or bare one and a folder project), then the agent's chat in it. The page puts the
    fork prompt in the new chat's composer as a draft, as Orca's launch delivers it ('draft'). The project's setup script
    stays out: Orca asks the user about the forked branch's script first (confirmWorkspaceSetupDecision), Fire's dialog
    doesn't, and a create that says nothing runs it ('inherit')."""
    worktree_id, _tab_row = await _tab(rpc, terminal)
    worktree = await _worktree(rpc, worktree_id)
    if worktree is None:
        raise NotFound("Could not find the source workspace for this fork.")
    branch = str(worktree.get("branch") or "").removeprefix("refs/heads/").strip()
    repos = (await _call(rpc, "repo.list", {})).get("repos") or []
    repo = next((row for row in repos if row.get("id") == worktree.get("repoId")), None)
    if (worktree_id == FLOATING_TERMINAL_WORKTREE_ID or not branch or worktree.get("isArchived") or worktree.get("isBare")
            or repo is None or repo.get("kind") == "folder"):
        raise LifecycleRefused("This workspace cannot be forked into a git worktree.")
    created = await _call(rpc, "worktree.create", {
        "repo": worktree["repoId"], "name": name, "baseBranch": branch, "displayName": display_name,
        "displayNameKind": "user", "noParent": True, "activate": False, "setupDecision": "skip",
    }, timeout_s=120.0)
    fork = created.get("worktree") or {}
    fork_id = fork.get("id")
    if not isinstance(fork_id, str) or not fork_id:
        raise LifecycleRefused("Failed to create fork workspace.")
    logger.info("fork: %s from %s (%s)", fork_id, worktree_id, terminal)
    answer = {"ok": True, "worktreeId": fork_id, "worktreePath": fork.get("path"), "sessionId": None, "agent": agent}
    if agent:
        try:
            started = await lifecycle.start(rpc, fork_id, agent, model=None, effort=None, prompt=None)
            answer["sessionId"] = started.get("sessionId")
        except (LifecycleRefused, OrcaCallError) as exc:
            answer["warning"] = str(exc)  # Orca copies the context instead; the page does the same
    return answer


def mount(app, is_agent) -> None:
    def lifecycle():
        return app.state.lane.lifecycle

    async def run(request: Request, operation, *, writes=False):
        if writes and is_agent(request):
            return JSONResponse({"error": "Only the user runs a terminal's menu."}, status_code=403)
        rpc = orca_world_admin.rpc_for(app)
        if rpc is None:
            return JSONResponse({"error": "Orca is not reachable from this door."}, status_code=503)
        try:
            return await operation(rpc)
        except NotFound as exc:
            return JSONResponse({"error": str(exc)}, status_code=404)
        except (LifecycleRefused, handoff.HandoffRefused) as exc:
            return JSONResponse({"error": str(exc)}, status_code=409)
        except (OrcaUnavailable, OrcaCallError) as exc:
            return JSONResponse({"error": str(exc)}, status_code=503)

    async def body(request: Request) -> dict:
        try:
            parsed = await request.json()
        except ValueError:
            return {}
        return parsed if isinstance(parsed, dict) else {}

    @app.get("/api/terminals/agent-facts")
    async def terminal_agent_facts(request: Request, terminal: str):
        return await run(request, lambda rpc: agent_facts(rpc, terminal))

    @app.post("/api/terminals/orca-session-id")
    async def terminal_orca_session_id(request: Request):
        args = await body(request)
        terminal, pane_key = str(args.get("terminal") or ""), args.get("paneKey")
        return await run(request, lambda rpc: orca_session_id(rpc, terminal, pane_key if isinstance(pane_key, str) else None))

    @app.get("/api/terminals/handoff")
    async def terminal_handoff(request: Request, terminal: str):
        return await run(request, lambda rpc: read_handoff(rpc, terminal))

    @app.post("/api/terminals/handoff")
    async def terminal_handoff_launch(request: Request):
        args = await body(request)
        terminal, agent, prompt = str(args.get("terminal") or ""), str(args.get("agent") or "").strip(), args.get("prompt")
        model, effort = args.get("model"), args.get("effort")
        if not terminal or not agent or not isinstance(prompt, str) or any(
                value is not None and not isinstance(value, str) for value in (model, effort)):
            return JSONResponse({"error": "terminal, agent and prompt are required."}, status_code=400)
        return await run(request, lambda rpc: launch_handoff(rpc, terminal, agent, prompt, lifecycle(),
                                                             model=model, effort=effort), writes=True)

    @app.post("/api/terminals/fork")
    async def terminal_fork(request: Request):
        args = await body(request)
        terminal, name, display = (str(args.get(key) or "").strip() for key in ("terminal", "name", "displayName"))
        agent = args.get("agent")
        if not terminal or not name or not display or (agent is not None and not isinstance(agent, str)):
            return JSONResponse({"error": "terminal, name and displayName are required."}, status_code=400)
        return await run(request, lambda rpc: create_fork(rpc, terminal, name=name, display_name=display,
                                                          agent=agent or None, lifecycle=lifecycle()), writes=True)
