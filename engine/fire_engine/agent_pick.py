"""Picking another agent for a chat's next message, as Orca 1.4.309 does it (agent switching).

Ported from Orca 1.4.309 (MIT, Copyright (c) 2026 Lovecast Inc.; THIRD-PARTY-NOTICES.md).

Orca keeps the pick in the composer's draft and every send carries it; Fire's engine sends, so it keeps the pick per
chat. The rules are Orca's, ported line for line; the page runs Orca's own copies (packages/orca-chat/src/agent-switch.ts
and lift/), and the shared table packages/orca-chat/tests/fixtures/agent-switch-parity.json holds both to the same
answers (engine/tests/test_agent_pick.py, packages/orca-chat/tests/agent-switch-parity.test.ts):

- ``pick_for``: use-native-chat-harness-switch.ts :125-133 (a pick of the running agent clears the pick).
- ``live_pick`` / ``pick_is_stale``: the same file :159-162 and :101-111 (only a pick stamped against the agent the chat
  runs applies; once the chat moves, it is dropped).
- ``sendable``: the same file :213-221 (what a send carries of the pick).
- ``send_delivery`` / ``send_wire``: src/shared/agent-session/requests/structured-agent-session-send-delivery.ts (a
  message for another agent never joins the running agent's turn: it queues).

Fire's one difference: a chat with no live pick sends no ``targetSelection`` (Orca sends ``{agent: <its own>}``), so a
chat that never switched sends exactly what it sent before. Orca says it takes ``targetSelection`` by listing
``SWITCH_CAPABILITY`` in status.get's capabilities; without it nothing is offered and nothing changes.
"""
from __future__ import annotations

from typing import Any, Literal, Mapping

SWITCH_CAPABILITY = "agent-session.switch-provider.v2"
PICKED_COMMANDS_CAPABILITY = "agent-session.picked-agent-commands.v1"

Pick = dict[str, Any]


def pick_for(agent: str, active_agent: str, options: Mapping[str, str] | None = None,
             model_label: str | None = None) -> Pick | None:
    """What a pick of ``agent`` saves: nothing for the running agent, else the pick stamped against it."""
    if agent == active_agent:
        return None
    pick: Pick = {"agent": agent}
    if options:
        pick["options"] = dict(options)
    if model_label:
        pick["modelLabel"] = model_label
    pick["pickedFromAgent"] = active_agent
    return pick


def live_pick(picked: Pick | None, active_agent: str) -> Pick | None:
    """The pick that still applies: only one stamped against the current agent."""
    if picked and picked.get("agent") != active_agent and picked.get("pickedFromAgent") == active_agent:
        return picked
    return None


def pick_is_stale(picked: Pick | None, active_agent: str) -> bool:
    """A stored pick to drop: it names the running agent, or was made while the chat ran another one."""
    return bool(picked) and (picked.get("agent") == active_agent or picked.get("pickedFromAgent") != active_agent)


def sendable(picked: Pick) -> dict:
    """What a send carries of the pick: the agent, its options, its permission mode (never the label or the stamp)."""
    out: dict = {"agent": picked["agent"]}
    if picked.get("options"):
        out["options"] = picked["options"]
    if picked.get("permissionMode"):
        out["permissionMode"] = picked["permissionMode"]
    return out


def switches_agent(target_agent: str | None, current_agent: str | None) -> bool:
    return target_agent is not None and current_agent is not None and target_agent != current_agent


def send_delivery(requested: str | None, target_agent: str | None, current_agent: str | None) -> Literal["queue", "steer"]:
    """The one rule: a message for another agent never joins the running agent's turn."""
    return "queue" if requested == "queue-if-active" or switches_agent(target_agent, current_agent) else "steer"


def send_wire(requested: str | None, queue_supported: bool, target_selection: dict | None, current_agent: str) -> dict:
    """What a client puts on the wire: its intent and the pick, never a decision about the pick."""
    queues = send_delivery(requested, (target_selection or {}).get("agent"), current_agent) == "queue"
    out: dict = {}
    if queues and queue_supported:
        out["delivery"] = "queue-if-active"
    if target_selection:
        out["targetSelection"] = target_selection
    return out
