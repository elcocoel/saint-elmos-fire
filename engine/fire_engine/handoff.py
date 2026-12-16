"""Hand off to another agent.

Orca's "Hand Off to Another Agent" (renderer: use-native-chat-hand-off.tsx and
AgentSessionContinuationDialog.tsx @ ccd4592) is orchestrated by its renderer; these are the
two server steps, over the same unix socket as everything else:

* ``read_handoff`` (read): where the chat works, ``agentSession.continuationContext`` (Orca's
  ~36k-character recent context, plus the full transcript Orca saves to a private snapshot file,
  its own behaviour), and the agents that can take over: Orca's chat-capable agents
  (``agentSession.agents``) that are installed for this checkout (``preflight.detectAgents``),
  the same intersection Orca's dialog offers. The prompt is built in the page by Orca's own
  builder (packages/chat-lifecycle/src/orca/lib/agent-session-continuation.ts).
* ``launch_handoff`` (a write that creates a real Orca chat): ``agent.launch`` in the SAME
  checkout as the source chat, as a chat (``surface: "chat"``: Orca refuses rather than open a
  terminal), the prompt submitted, Orca's own window left where it is
  (``presentation: "background"``). The source chat is never touched. The checkout comes from
  Orca's own tab list, never from the caller.
"""

from __future__ import annotations

import logging

from fire_engine.orca_chat import OrcaCallError, _frame_result, client_operation_id, tab_agent
from fire_engine.orca_rpc import OrcaUnavailable

logger = logging.getLogger(__name__)

CONTEXT_TIMEOUT_S = 30.0  # Orca's renderer waits 30 s for the context (withTimeout 30_000)
LAUNCH_TIMEOUT_S = 90.0   # starting a new agent can take a while
MAX_PROMPT_CHARS = 200_000
LAUNCH_SOURCE = "fire_engine_handoff"  # Orca keeps launch-source labels open (telemetry only)


class HandoffRefused(ValueError):
    """A hand-off Fire won't send (bad agent or prompt) or Orca refused."""


class HandoffChatMissing(LookupError):
    """Orca does not list the chat (closed, or not an agent chat)."""


def _locate(tabs: dict, session_id: str) -> tuple[str, dict]:
    """The chat's worktree key (``repoId::path``, Orca's workspace id) and its tab."""
    for snapshot in tabs.get("snapshots") or []:
        for tab in snapshot.get("tabs") or []:
            if tab.get("type") == "agent-session" and tab.get("sessionId") == session_id:
                return str(snapshot.get("worktree") or ""), tab
    raise HandoffChatMissing(f"Orca does not list the chat {session_id}.")


def _working_directory(worktree_key: str) -> str | None:
    """``repoId::path`` or ``repoId::path::workspace:<uuid>`` -> path."""
    parts = worktree_key.split("::")
    return parts[1] if len(parts) > 1 and parts[1] else None


async def _call(rpc, method: str, params: dict, timeout_s: float = 8.0):
    return _frame_result(await rpc.call(method, params, timeout_s=timeout_s))


async def detected_chat_agents(rpc, worktree_key: str) -> list[str]:
    """Orca's chat-capable agents that are installed for this checkout, in Orca's order."""
    capable = await _call(rpc, "agentSession.agents", {})
    chat_agents = [str(row.get("agent")) for row in (capable.get("agents") or []) if row.get("agent")]
    try:
        detected = await _call(rpc, "preflight.detectAgents", {"worktreeId": worktree_key}, timeout_s=20.0)
    except (OrcaUnavailable, OrcaCallError):
        return chat_agents  # detection failed: offer what Orca can chat with; the launch says the rest
    installed = set(detected if isinstance(detected, list) else detected.get("agents") or [])
    return [agent for agent in chat_agents if agent in installed]


async def launchable_agents(rpc, worktree_key: str) -> list[str]:
    from fire_engine.orca_live import hub

    detected = await detected_chat_agents(rpc, worktree_key)
    if hub() is None:
        return detected
    try:
        settings = (await _call(rpc, "settings.getAgentLaunch", {})).get("settings") or {}
    except (OrcaUnavailable, OrcaCallError):
        return detected
    disabled = settings.get("disabledTuiAgents") or []
    return [agent for agent in detected if agent not in disabled]


async def default_agent(rpc, agents: list[str]) -> str | None:
    """Orca's default agent for a new chat among ``agents`` (read): the user's ``defaultTuiAgent``
    (``settings.getAgentLaunch``) when it is one of them and not disabled, as Orca's pickTuiAgent prefers it
    (shared/agent-launch/catalog/tui-agent-selection.ts @ ccd4592). Otherwise None: the page then takes the first of
    ``agents`` in Orca's auto-pick order, the rest of pickTuiAgent. A failed read is None too, never an error."""
    try:
        settings = (await _call(rpc, "settings.getAgentLaunch", {})).get("settings") or {}
    except (OrcaUnavailable, OrcaCallError):
        return None
    preferred = settings.get("defaultTuiAgent")
    disabled = settings.get("disabledTuiAgents") or []
    return preferred if isinstance(preferred, str) and preferred in agents and preferred not in disabled else None


async def default_surfaces(rpc, agents: list[str]) -> dict[str, str]:
    """Where each agent opens from a "+" (read): Orca 1.4.309's nativeChatPreferenceFor, the agent's own choice in
    ``nativeChatProviders``, else "Open agents as" (``agentDefaultSurface``, Terminal when unset). A failed read is {}:
    the page then starts chats, as before."""
    try:
        settings = (await _call(rpc, "settings.get", {})).get("settings") or {}
    except (OrcaUnavailable, OrcaCallError):
        return {}
    own = settings.get("nativeChatProviders") if isinstance(settings.get("nativeChatProviders"), dict) else {}
    chat = settings.get("agentDefaultSurface") == "chat"
    return {agent: "chat" if (own[agent] if isinstance(own.get(agent), bool) else chat) else "terminal" for agent in agents}


async def read_handoff(rpc, history, session_id: str) -> dict:
    """Everything the dialog needs to build Orca's continuation prompt (read-only)."""
    tabs = await _call(rpc, "session.tabs.listAll", {})
    worktree_key, tab = _locate(tabs, session_id)
    page = await history(session_id, 1)
    status, captured, transcript_path, error = "unavailable", None, None, None
    try:
        context = await _call(
            rpc,
            "agentSession.continuationContext",
            {"sessionId": session_id, "workspaceId": worktree_key,
             "expectedCursor": {"epoch": page.get("epoch"), "sequence": 0}},
            timeout_s=CONTEXT_TIMEOUT_S,
        )
        status = str(context.get("status") or "unavailable")
        if status == "current":
            captured = context.get("capturedText") if isinstance(context.get("capturedText"), str) else None
            transcript_path = context.get("transcriptPath") if isinstance(context.get("transcriptPath"), str) else None
    except (OrcaUnavailable, OrcaCallError) as exc:
        error = str(exc)  # the page falls back to the chat's loaded messages, as Orca's renderer does
    agents = await launchable_agents(rpc, worktree_key)
    return {
        "sessionId": session_id,
        "agent": tab_agent(tab),
        "title": str(tab.get("title") or "").strip() or None,
        "worktreeId": worktree_key,
        "workingDirectory": _working_directory(worktree_key),
        "status": status,
        "capturedText": captured,
        "transcriptPath": transcript_path,
        "error": error,
        "agents": agents,
        "defaultAgent": await default_agent(rpc, agents),
    }


async def launch_handoff(rpc, session_id: str, agent: str, prompt: str, lifecycle, *,
                         model: str | None, effort: str | None) -> dict:
    """agent.launch: a new chat for ``agent`` in the source chat's checkout, the prompt submitted."""
    tabs = await _call(rpc, "session.tabs.listAll", {})
    worktree_key, _tab = _locate(tabs, session_id)
    return await launch_in_workspace(rpc, worktree_key, agent, prompt, lifecycle, model=model, effort=effort)


async def launch_in_workspace(rpc, worktree_key: str, agent: str, prompt: str, lifecycle, *,
                              model: str | None, effort: str | None, cwd: str | None = None) -> dict:
    if not isinstance(prompt, str) or not prompt.strip():
        raise HandoffRefused("The hand-off prompt is empty.")
    if len(prompt) > MAX_PROMPT_CHARS:
        raise HandoffRefused(f"The hand-off prompt is longer than {MAX_PROMPT_CHARS} characters.")
    if agent not in await launchable_agents(rpc, worktree_key):
        raise HandoffRefused(f"{agent!r} cannot take over a chat in this checkout.")
    options = await lifecycle.launch_options(rpc, worktree_key, agent, model=model, effort=effort)
    frame = await rpc.call(
        "agent.launch",
        {
            "agent": agent,
            "operationId": client_operation_id(),
            "target": {"kind": "existing", "worktree": worktree_key},
            "prompt": {"text": prompt, "delivery": "submit"},
            "surface": "chat",
            "presentation": "background",
            "launchSource": LAUNCH_SOURCE,
            **({"cwd": cwd} if cwd else {}),
            **({"sessionOptions": options} if options else {}),
        },
        timeout_s=LAUNCH_TIMEOUT_S,
    )
    result = _frame_result(frame)
    outcome = result.get("outcome") or {}
    if outcome.get("kind") != "structured" or not outcome.get("sessionId"):
        raise HandoffRefused(f"Orca did not open a chat: {(result.get('receipt') or {}).get('detail') or outcome}")
    new_id = str(outcome["sessionId"])
    logger.info("hand-off: launched %s (%s) in %s", new_id, agent, worktree_key)
    return {
        "ok": True,
        "sessionId": new_id,
        "agent": agent,
        "worktreeId": result.get("worktreeId") or worktree_key,
        "prompt": result.get("prompt"),
        "warning": result.get("warning"),
    }
