# Ported from the Agent Host Protocol 1.1.0 (https://github.com/microsoft/agent-host-protocol, tag spec/v1.1.0,
# commit a501ea48): types/channels-root/reducer.ts, types/channels-session/reducer.ts,
# types/channels-chat/reducer.ts and types/common/timestamps.ts.
#
# MIT License. Copyright (c) Microsoft Corporation. All rights reserved.
#
# Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated
# documentation files (the "Software"), to deal in the Software without restriction, including without limitation
# the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to
# permit persons to whom the Software is furnished to do so, subject to the following conditions: The above copyright
# notice and this permission notice shall be included in all copies or substantial portions of the Software.
# THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO
# THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
# AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT,
# TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
# SOFTWARE.
"""AHP's pure reducers for the three channels the Saint Elmo contract uses: root, session and chat.

A line-for-line port, so the engine, the host kit and the check reduce actions exactly as AHP's own library does;
proven on AHP's own fixtures (``packages/saint-elmo-contract/ahp-1.1.0/test-cases/reducers``). States are plain JSON
dicts; a reducer never mutates its input. TypeScript's ``undefined`` is ``UNDEF`` while reducing and is dropped by
``clean`` (JSON has no undefined), so ``clean(reduce(...))`` is what AHP's library would serialise.
"""

from __future__ import annotations

import logging
from datetime import datetime, timedelta, timezone
from typing import Any, Callable

logger = logging.getLogger(__name__)


class _Undefined:
    __slots__ = ()

    def __repr__(self) -> str:
        return "UNDEF"

    def __bool__(self) -> bool:
        return False


UNDEF: Any = _Undefined()

# SessionStatus bits
IDLE, ERROR, IN_PROGRESS, INPUT_NEEDED, IS_READ, IS_ARCHIVED = 1, 1 << 1, 1 << 3, (1 << 3) | (1 << 4), 1 << 5, 1 << 6
STATUS_ACTIVITY_MASK = (1 << 5) - 1


# ── JavaScript semantics, spelled out ────────────────────────────────────────


def g(obj: Any, key: str) -> Any:
    """``obj?.key``: UNDEF when obj is missing or the key is absent."""
    if not isinstance(obj, dict):
        return UNDEF
    return obj.get(key, UNDEF)


def nullish(value: Any) -> bool:
    return value is UNDEF or value is None


def nn(value: Any, fallback: Any) -> Any:
    """``value ?? fallback``."""
    return fallback if nullish(value) else value


def truthy(value: Any) -> bool:
    """JavaScript truthiness: [] and {} are true; UNDEF, None, False, 0 and '' are false."""
    if value is UNDEF or value is None or value is False:
        return False
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        return value != 0
    if isinstance(value, str):
        return value != ""
    return True


def clean(value: Any) -> Any:
    """Drop UNDEF members, recursively: what JSON.stringify would keep."""
    if isinstance(value, dict):
        return {k: clean(v) for k, v in value.items() if v is not UNDEF}
    if isinstance(value, list):
        return [None if v is UNDEF else clean(v) for v in value]
    return value


def without(obj: dict, *keys: str) -> dict:
    """``const {key: _omit, ...rest} = obj``."""
    return {k: v for k, v in obj.items() if k not in keys}


def with_status_flag(status: int, flag: int, on: bool) -> int:
    return status | flag if on else status & ~flag


def add_ms(timestamp: str, duration: float) -> str:
    """``new Date(Date.parse(timestamp) + duration).toISOString()``."""
    text = timestamp[:-1] + "+00:00" if timestamp.endswith("Z") else timestamp
    moment = datetime.fromisoformat(text)
    if moment.tzinfo is None:
        moment = moment.replace(tzinfo=timezone.utc)
    moment = moment.astimezone(timezone.utc) + timedelta(milliseconds=int(duration))
    return moment.strftime("%Y-%m-%dT%H:%M:%S.") + f"{moment.microsecond // 1000:03d}Z"


def _soft_assert_never(action: dict, log: Callable[[str], None] | None) -> None:
    (log or logger.warning)(f"Unhandled action type: {action.get('type')!r}")


# ── root ─────────────────────────────────────────────────────────────────────


def root_reducer(state: dict, action: dict, log: Callable[[str], None] | None = None) -> dict:
    kind = action.get("type")
    if kind == "root/agentsChanged":
        return {**state, "agents": action["agents"]}
    if kind == "root/activeSessionsChanged":
        return {**state, "activeSessions": action["activeSessions"]}
    if kind == "root/terminalsChanged":
        return {**state, "terminals": action["terminals"]}
    if kind == "root/configChanged":
        config = g(state, "config")
        if not truthy(config):
            return state
        values = dict(action["config"]) if truthy(g(action, "replace")) else {**config.get("values", {}), **action["config"]}
        return {**state, "config": {**config, "values": values}}
    _soft_assert_never(action, log)
    return state


# ── session ──────────────────────────────────────────────────────────────────


def _awaits_user(request: dict) -> bool:
    return request.get("kind") != "toolClientExecution"


def _with_input_needed_status(status: int, input_needed: list) -> int:
    if any(_awaits_user(r) for r in input_needed):
        return (status & ~STATUS_ACTIVITY_MASK) | INPUT_NEEDED
    return status & ~(INPUT_NEEDED & ~IN_PROGRESS)


def _update_mcp_server(state: dict, cid: str, update: Callable[[dict], dict]) -> dict:
    items = g(state, "customizations")
    if not truthy(items):
        return state
    top = next((i for i, c in enumerate(items) if c.get("id") == cid), -1)
    if top >= 0:
        entry = items[top]
        if entry.get("type") != "mcpServer":
            return state
        updated = list(items)
        updated[top] = update(entry)
        return {**state, "customizations": updated}
    changed = False

    def visit(container: dict) -> dict:
        nonlocal changed
        if container.get("type") == "mcpServer":
            return container
        children = g(container, "children")
        if not truthy(children):
            return container
        idx = next((i for i, c in enumerate(children) if c.get("id") == cid), -1)
        if idx < 0:
            return container
        child = children[idx]
        if child.get("type") != "mcpServer":
            return container
        changed = True
        new_children = list(children)
        new_children[idx] = update(child)
        return {**container, "children": new_children}

    updated = [visit(c) for c in items]
    return {**state, "customizations": updated} if changed else state


def _apply_enablement(customization: dict, enablement: list) -> dict:
    if customization.get("type") in ("plugin", "mcpServer"):
        if len(enablement) > 0:
            return {**customization, "enablement": list(enablement)}
        return without(customization, "enablement")
    first = enablement[0] if enablement else UNDEF
    return {**customization, "enabled": nn(g(first, "enabled"), True)}


def _toggle_mcp_skill(server: dict, cid: str, enablement: list) -> dict | None:
    skills = g(server, "children")
    idx = next((i for i, c in enumerate(skills) if c.get("id") == cid), -1) if truthy(skills) else -1
    if not truthy(skills) or idx < 0:
        return None
    new_skills = list(skills)
    first = enablement[0] if enablement else UNDEF
    new_skills[idx] = {**skills[idx], "enabled": nn(g(first, "enabled"), True)}
    return {**server, "children": new_skills}


def _toggle_container_child(container: dict, cid: str, enablement: list) -> dict | None:
    children = g(container, "children")
    if not truthy(children):
        return None
    idx = next((i for i, c in enumerate(children) if c.get("id") == cid), -1)
    new_children = list(children)
    if idx >= 0:
        new_children[idx] = _apply_enablement(children[idx], enablement)
        return {**container, "children": new_children}
    for i, child in enumerate(children):
        toggled = _toggle_mcp_skill(child, cid, enablement) if child.get("type") == "mcpServer" else None
        if toggled:
            new_children[i] = toggled
            return {**container, "children": new_children}
    return None


def _index(items: list, key: str, value: Any) -> int:
    return next((i for i, c in enumerate(items) if c.get(key) == value), -1)


def session_reducer(state: dict, action: dict, log: Callable[[str], None] | None = None) -> dict:
    kind = action.get("type")
    if kind == "session/ready":
        return {**state, "lifecycle": "ready"}
    if kind == "session/creationFailed":
        return {**state, "lifecycle": "failed", "creationError": action["error"]}
    if kind == "session/chatAdded":
        items = state["chats"]
        idx = _index(items, "resource", action["summary"]["resource"])
        if idx < 0:
            return {**state, "chats": [*items, action["summary"]]}
        updated = list(items)
        updated[idx] = action["summary"]
        return {**state, "chats": updated}
    if kind == "session/chatRemoved":
        items = state["chats"]
        idx = _index(items, "resource", action["chat"])
        if idx < 0:
            return state
        updated = list(items)
        del updated[idx]
        nxt = {**state, "chats": updated}
        if g(state, "defaultChat") == action["chat"]:
            nxt.pop("defaultChat", None)
        return nxt
    if kind == "session/chatUpdated":
        items = state["chats"]
        idx = _index(items, "resource", action["chat"])
        if idx < 0:
            return state
        changes = without(action["changes"], "resource", "provider")
        updated = list(items)
        updated[idx] = {**items[idx], **changes}
        return {**state, "chats": updated}
    if kind == "session/chatsReordered":
        items = state["chats"]
        order = action["chats"]
        if len(order) != len(items) or len(set(order)) != len(items):
            return state
        summaries = {s["resource"]: s for s in items}
        reordered = []
        for resource in order:
            summary = summaries.get(resource)
            if summary is None:
                return state
            reordered.append(summary)
        if all(s is items[i] for i, s in enumerate(reordered)):
            return state
        return {**state, "chats": reordered}
    if kind == "session/defaultChatChanged":
        return {**state, "defaultChat": g(action, "defaultChat")}
    if kind == "session/titleChanged":
        return {**state, "title": action["title"]}
    if kind == "session/isReadChanged":
        return {**state, "status": with_status_flag(state["status"], IS_READ, truthy(action["isRead"]))}
    if kind == "session/isArchivedChanged":
        return {**state, "status": with_status_flag(state["status"], IS_ARCHIVED, truthy(action["isArchived"]))}
    if kind == "session/activityChanged":
        return {**state, "activity": g(action, "activity")}
    if kind == "session/changesetsChanged":
        rest = without(state, "changesets")
        return {**rest, "changesets": action["changesets"]} if truthy(g(action, "changesets")) else rest
    if kind == "session/configChanged":
        config = g(state, "config")
        if not truthy(config):
            return state
        values = dict(action["config"]) if truthy(g(action, "replace")) else {**config.get("values", {}), **action["config"]}
        return {**state, "config": {**config, "values": values}}
    if kind == "session/metaChanged":
        return {**state, "_meta": g(action, "_meta")}
    if kind == "session/serverToolsChanged":
        return {**state, "serverTools": action["tools"]}
    if kind == "session/activeClientSet":
        items = state["activeClients"]
        idx = _index(items, "clientId", action["activeClient"]["clientId"])
        if idx < 0:
            return {**state, "activeClients": [*items, action["activeClient"]]}
        updated = list(items)
        updated[idx] = action["activeClient"]
        return {**state, "activeClients": updated}
    if kind == "session/activeClientRemoved":
        items = state["activeClients"]
        idx = _index(items, "clientId", action["clientId"])
        if idx < 0:
            return state
        updated = list(items)
        del updated[idx]
        return {**state, "activeClients": updated}
    if kind == "session/workingDirectorySet":
        items = nn(g(state, "workingDirectories"), [])
        if action["directory"] in items:
            return state
        return {**state, "workingDirectories": [*items, action["directory"]]}
    if kind == "session/workingDirectoryRemoved":
        items = g(state, "workingDirectories")
        if not truthy(items) or action["directory"] not in items:
            return state
        updated = list(items)
        updated.remove(action["directory"])
        return {**state, "workingDirectories": updated}
    if kind == "session/workingDirectoryReplaced":
        items = g(state, "workingDirectories")
        if not truthy(items) or action["directory"] not in items:
            return state
        idx = items.index(action["directory"])
        replacement = action["replacement"]
        rep_idx = items.index(replacement) if replacement in items else -1
        if 0 <= rep_idx < idx:
            return {**state, "workingDirectories": [d for i, d in enumerate(items) if i != idx]}
        mapped = [replacement if i == idx else d for i, d in enumerate(items)]
        return {**state, "workingDirectories": [d for i, d in enumerate(mapped) if i == idx or d != replacement]}
    if kind == "session/inputNeededSet":
        items = nn(g(state, "inputNeeded"), [])
        idx = _index(items, "id", action["request"]["id"])
        needed = [*items, action["request"]] if idx < 0 else list(items)
        if idx >= 0:
            needed[idx] = action["request"]
        return {**state, "inputNeeded": needed, "status": _with_input_needed_status(state["status"], needed)}
    if kind == "session/inputNeededRemoved":
        items = g(state, "inputNeeded")
        if not truthy(items):
            return state
        idx = _index(items, "id", action["id"])
        if idx < 0:
            return state
        remaining = list(items)
        del remaining[idx]
        nxt = {**state, "status": _with_input_needed_status(state["status"], remaining)}
        if remaining:
            nxt["inputNeeded"] = remaining
        else:
            nxt.pop("inputNeeded", None)
        return nxt
    if kind == "session/customizationsChanged":
        return {**state, "customizations": action["customizations"]}
    if kind == "session/customizationToggled":
        items = g(state, "customizations")
        if not truthy(items):
            return state
        top = _index(items, "id", action["id"])
        if top >= 0:
            updated = list(items)
            updated[top] = _apply_enablement(items[top], action["enablement"])
            return {**state, "customizations": updated}
        for i, container in enumerate(items):
            toggled = (_toggle_mcp_skill(container, action["id"], action["enablement"]) if container.get("type") == "mcpServer"
                       else _toggle_container_child(container, action["id"], action["enablement"]))
            if toggled:
                updated = list(items)
                updated[i] = toggled
                return {**state, "customizations": updated}
        return state
    if kind == "session/customizationUpdated":
        items = nn(g(state, "customizations"), [])
        idx = _index(items, "id", action["customization"]["id"])
        if idx < 0:
            return {**state, "customizations": [*items, action["customization"]]}
        updated = list(items)
        updated[idx] = action["customization"]
        return {**state, "customizations": updated}
    if kind == "session/customizationRemoved":
        items = g(state, "customizations")
        if not truthy(items):
            return state
        top = _index(items, "id", action["id"])
        if top >= 0:
            updated = list(items)
            del updated[top]
            return {**state, "customizations": updated}
        changed = False

        def visit(container: dict) -> dict:
            nonlocal changed
            if container.get("type") == "mcpServer":
                return container
            children = g(container, "children")
            if not truthy(children):
                return container
            idx = _index(children, "id", action["id"])
            if idx < 0:
                return container
            changed = True
            new_children = list(children)
            del new_children[idx]
            return {**container, "children": new_children}

        updated = [visit(c) for c in items]
        return {**state, "customizations": updated} if changed else state
    if kind == "session/mcpServerStateChanged":
        return _update_mcp_server(state, action["id"], lambda e: {**e, "state": action["state"], "channel": g(action, "channel")})
    if kind == "session/mcpServerStartRequested":
        return _update_mcp_server(state, action["id"], lambda e: {**e, "state": {"kind": "starting"}, "channel": UNDEF})
    if kind == "session/mcpServerBackgroundRequested":
        def background(e: dict) -> dict:
            st = e.get("state") or {}
            if st.get("kind") == "starting" and truthy(g(st, "blocking")):
                return {**e, "state": {**st, "blocking": False}}
            return e
        return _update_mcp_server(state, action["id"], background)
    if kind == "session/mcpServerStopRequested":
        return _update_mcp_server(state, action["id"], lambda e: {**e, "state": {"kind": "stopped"}, "channel": UNDEF})
    _soft_assert_never(action, log)
    return state


# ── chat ─────────────────────────────────────────────────────────────────────


def _tc_base(tc: dict) -> dict:
    return {"toolCallId": g(tc, "toolCallId"), "toolName": g(tc, "toolName"), "displayName": g(tc, "displayName"),
            "intention": g(tc, "intention"), "contributor": g(tc, "contributor"), "_meta": g(tc, "_meta")}


def _tc_base_with_meta(tc: dict, meta: Any) -> dict:
    return {**_tc_base(tc), "_meta": nn(meta, g(tc, "_meta"))}


def _refine_contributor(current: Any, nxt: Any, log: Callable[[str], None] | None) -> Any:
    if not truthy(nxt):
        return current
    if g(current, "kind") == "client":
        if nxt.get("kind") == "client" and nxt.get("clientId") == current.get("clientId"):
            return nxt
        if log:
            log(f"Ignoring contributor change for client tool call from '{current.get('clientId')}'")
        return current
    if nxt.get("kind") == "client":
        if log:
            log(f"Ignoring late client contributor '{nxt.get('clientId')}' because client execution ownership must be "
                "established at tool call start")
        return current
    return nxt


def _resolve_selected_option(options: Any, oid: Any) -> Any:
    if not truthy(oid) or not truthy(options):
        return UNDEF
    return next((o for o in options if o.get("id") == oid), UNDEF)


def _has_blocking_tool_call(state: dict) -> bool:
    active = g(state, "activeTurn")
    if not truthy(active):
        return False
    return any(p.get("kind") == "toolCall" and p["toolCall"].get("status") in
               ("pending-confirmation", "pending-result-confirmation", "auth-required") for p in active["responseParts"])


def _has_open_input_request(state: dict) -> bool:
    active = g(state, "activeTurn")
    if not truthy(active):
        return False
    return any(p.get("kind") == "inputRequest" and g(p, "response") is UNDEF for p in active["responseParts"])


def _find_open_input_part(parts: list, request_id: str) -> tuple[int, dict] | None:
    for i, p in enumerate(parts):
        if p.get("kind") == "inputRequest" and g(p, "response") is UNDEF and p["request"].get("id") == request_id:
            return i, p
    return None


def _has_resumable_error(turn: dict) -> bool:
    parts = turn["responseParts"]
    part = parts[-1] if parts else UNDEF
    return g(part, "kind") == "error" and g(part, "resumable") is True


def _summary_status(state: dict, terminal: int | None = None) -> int:
    if terminal:
        activity = terminal
    elif _has_open_input_request(state) or _has_blocking_tool_call(state):
        activity = INPUT_NEEDED
    elif truthy(g(state, "activeTurn")):
        activity = IN_PROGRESS
    else:
        activity = IDLE
    return (state["status"] & ~STATUS_ACTIVITY_MASK) | activity


def _refresh_summary_status(state: dict) -> dict:
    status = _summary_status(state)
    return state if status == state["status"] else {**state, "status": status}


def _end_turn(state: dict, turn_id: str, turn_state: str, duration: float, terminal: int | None = None,
              error_part: Any = UNDEF) -> dict:
    active = g(state, "activeTurn")
    if not truthy(active) or active["id"] != turn_id:
        return state
    parts = []
    for part in active["responseParts"]:
        if part.get("kind") != "toolCall":
            parts.append(part)
            continue
        tc = part["toolCall"]
        if tc.get("status") in ("completed", "cancelled"):
            parts.append(part)
            continue
        streaming = tc.get("status") == "streaming"
        parts.append({"kind": "toolCall", "toolCall": {
            "status": "cancelled", **_tc_base(tc),
            "invocationMessage": nn(g(tc, "invocationMessage"), "") if streaming else g(tc, "invocationMessage"),
            "toolInput": UNDEF if streaming else g(tc, "toolInput"),
            "reason": "skipped",
        }})
    if truthy(error_part):
        parts.append(error_part)
    turn = {"id": active["id"], "startedAt": g(active, "startedAt"), "duration": max(0, duration),
            "message": active["message"], "responseParts": parts, "usage": g(active, "usage"), "state": turn_state}
    nxt = {**state, "turns": [*state["turns"], turn], "activeTurn": UNDEF,
           "modifiedAt": add_ms(active["startedAt"], nn(turn["duration"], 0))}
    return {**nxt, "status": _summary_status(nxt, terminal)}


def _upsert_input_request_part(state: dict, request: dict) -> dict:
    active = g(state, "activeTurn")
    if not truthy(active):
        return state
    existing = _find_open_input_part(active["responseParts"], request["id"])
    parts = list(active["responseParts"])
    part = {"kind": "inputRequest", "request": request}
    if existing:
        part["request"] = {**request, "answers": nn(g(request, "answers"), g(existing[1]["request"], "answers"))}
        parts[existing[0]] = part
    else:
        parts.append(part)
    nxt = {**state, "activeTurn": {**active, "responseParts": parts}}
    return {**nxt, "status": with_status_flag(_summary_status(nxt), IS_READ, False)}


def _update_tool_call(state: dict, turn_id: str, tool_call_id: str, updater: Callable[[dict], dict]) -> dict:
    active = g(state, "activeTurn")
    if not truthy(active) or active["id"] != turn_id:
        return state
    found = False
    parts = []
    for part in active["responseParts"]:
        if part.get("kind") == "toolCall" and part["toolCall"].get("toolCallId") == tool_call_id:
            updated = updater(part["toolCall"])
            if updated is part["toolCall"]:
                parts.append(part)
                continue
            found = True
            parts.append({**part, "toolCall": updated})
            continue
        parts.append(part)
    if not found:
        return state
    return {**state, "activeTurn": {**active, "responseParts": parts}}


def _update_response_part(state: dict, turn_id: str, part_id: str, updater: Callable[[dict], dict]) -> dict:
    active = g(state, "activeTurn")
    if not truthy(active) or active["id"] != turn_id:
        return state
    found = False
    parts = []
    for part in active["responseParts"]:
        if not found:
            pid = part["toolCall"].get("toolCallId", UNDEF) if part.get("kind") == "toolCall" else part.get("id", UNDEF)
            if pid == part_id:
                found = True
                parts.append(updater(part))
                continue
        parts.append(part)
    if not found:
        return state
    return {**state, "activeTurn": {**active, "responseParts": parts}}


def _tool_call_ready(action: dict, log: Callable[[str], None] | None) -> Callable[[dict], dict]:
    def update(tc: dict) -> dict:
        status = tc.get("status")
        if status not in ("streaming", "running", "pending-confirmation"):
            return tc
        base = {**_tc_base_with_meta(tc, g(action, "_meta")),
                "contributor": _refine_contributor(g(tc, "contributor"), g(action, "contributor"), log),
                "intention": nn(g(action, "intention"), g(tc, "intention"))}
        tool_input = nn(g(action, "toolInput"), UNDEF if status == "streaming" else g(tc, "toolInput"))
        if truthy(g(action, "confirmed")):
            return {"status": "running", **base, "invocationMessage": g(action, "invocationMessage"),
                    "toolInput": tool_input, "confirmed": action["confirmed"]}
        pending = tc if status == "pending-confirmation" else UNDEF
        options = nn(g(action, "options"), g(pending, "options"))
        out = {"status": "pending-confirmation", **base, "invocationMessage": g(action, "invocationMessage"),
               "toolInput": tool_input,
               "confirmationTitle": nn(g(action, "confirmationTitle"), g(pending, "confirmationTitle")),
               "riskAssessment": nn(g(action, "riskAssessment"), g(pending, "riskAssessment")),
               "edits": nn(g(action, "edits"), g(pending, "edits")),
               "editable": nn(g(action, "editable"), g(pending, "editable"))}
        if truthy(options):
            out["options"] = options
        return out
    return update


def _tool_call_confirmed(action: dict) -> Callable[[dict], dict]:
    def update(tc: dict) -> dict:
        if tc.get("status") != "pending-confirmation":
            return tc
        base = _tc_base_with_meta(tc, g(action, "_meta"))
        selected = _resolve_selected_option(g(tc, "options"), g(action, "selectedOptionId"))
        if truthy(g(action, "approved")):
            edited = g(action, "editedToolInput")
            tool_input = edited if edited is not UNDEF and isinstance(g(tc, "toolInput"), str) else g(tc, "toolInput")
            out = {"status": "running", **base, "invocationMessage": g(tc, "invocationMessage"), "toolInput": tool_input,
                   "confirmed": g(action, "confirmed")}
        else:
            out = {"status": "cancelled", **base, "invocationMessage": g(tc, "invocationMessage"),
                   "toolInput": g(tc, "toolInput"), "reason": g(action, "reason"),
                   "reasonMessage": g(action, "reasonMessage"), "userSuggestion": g(action, "userSuggestion")}
        if truthy(selected):
            out["selectedOption"] = selected
        return out
    return update


def _tool_call_complete(action: dict) -> Callable[[dict], dict]:
    def update(tc: dict) -> dict:
        status = tc.get("status")
        result = action["result"]
        if status not in ("running", "pending-confirmation", "auth-required"):
            return tc
        if status == "auth-required" and truthy(g(result, "success")):
            return tc
        base = _tc_base_with_meta(tc, g(action, "_meta"))
        keeps = status in ("running", "auth-required")
        confirmed = g(tc, "confirmed") if keeps else "not-needed"
        selected = g(tc, "selectedOption") if keeps else UNDEF
        pre_auth = g(tc, "content") if status == "auth-required" else UNDEF
        target = ("pending-result-confirmation" if truthy(g(action, "requiresResultConfirmation")) and status != "auth-required"
                  else "completed")
        out = {"status": target, **base, "invocationMessage": g(tc, "invocationMessage"), "toolInput": g(tc, "toolInput"),
               "confirmed": confirmed}
        if truthy(selected):
            out["selectedOption"] = selected
        if truthy(pre_auth):
            out["content"] = pre_auth
        out.update(result)
        return out
    return update


def _tool_call_result_confirmed(action: dict) -> Callable[[dict], dict]:
    def update(tc: dict) -> dict:
        if tc.get("status") != "pending-result-confirmation":
            return tc
        base = _tc_base_with_meta(tc, g(action, "_meta"))
        selected = g(tc, "selectedOption")
        if truthy(g(action, "approved")):
            out = {"status": "completed", **base, "invocationMessage": g(tc, "invocationMessage"),
                   "toolInput": g(tc, "toolInput"), "confirmed": g(tc, "confirmed")}
            if truthy(selected):
                out["selectedOption"] = selected
            for key in ("success", "pastTenseMessage", "content", "structuredContent", "resultMetadata", "error"):
                out[key] = g(tc, key)
            return out
        out = {"status": "cancelled", **base, "invocationMessage": g(tc, "invocationMessage"),
               "toolInput": g(tc, "toolInput"), "reason": "result-denied"}
        if truthy(selected):
            out["selectedOption"] = selected
        return out
    return update


def _tool_call_auth(action: dict, required: bool) -> Callable[[dict], dict]:
    def update(tc: dict) -> dict:
        status = tc.get("status")
        if required:
            if status != "running" or g(g(tc, "contributor"), "kind") != "mcp":
                return tc
        elif status != "auth-required":
            return tc
        base = _tc_base_with_meta(tc, g(action, "_meta"))
        out = {"status": "auth-required" if required else "running", **base}
        if required:
            out["contributor"] = tc["contributor"]
        out.update({"invocationMessage": g(tc, "invocationMessage"), "toolInput": g(tc, "toolInput"),
                    "confirmed": g(tc, "confirmed")})
        if truthy(g(tc, "selectedOption")):
            out["selectedOption"] = tc["selectedOption"]
        if truthy(g(tc, "content")):
            out["content"] = tc["content"]
        if required:
            out["auth"] = action["auth"]
        return out
    return update


def chat_reducer(state: dict, action: dict, log: Callable[[str], None] | None = None) -> dict:
    kind = action.get("type")
    if kind == "chat/turnStarted":
        nxt = {**state, "activeTurn": {"id": action["turnId"], "startedAt": action["startedAt"],
                                        "message": action["message"], "responseParts": [], "usage": UNDEF}}
        nxt = {**nxt, "status": with_status_flag(_summary_status(nxt), IS_READ, False), "modifiedAt": action["startedAt"]}
        queued_id = g(action, "queuedMessageId")
        if queued_id is not UNDEF:
            if g(g(nxt, "steeringMessage"), "id") == queued_id:
                nxt = {**nxt, "steeringMessage": UNDEF}
            if truthy(g(nxt, "queuedMessages")):
                kept = [m for m in nxt["queuedMessages"] if m.get("id") != queued_id]
                nxt = {**nxt, "queuedMessages": kept if kept else UNDEF}
        return nxt
    if kind == "chat/delta":
        def delta(part: dict) -> dict:
            return {**part, "content": part["content"] + action["content"]} if part.get("kind") == "markdown" else part
        return _update_response_part(state, action["turnId"], action["partId"], delta)
    if kind == "chat/responsePart":
        active = g(state, "activeTurn")
        if not truthy(active) or active["id"] != action["turnId"]:
            return state
        if action["part"].get("kind") == "error":
            return state
        return {**state, "activeTurn": {**active, "responseParts": [*active["responseParts"], action["part"]]}}
    if kind == "chat/turnComplete":
        return _end_turn(state, action["turnId"], "complete", action["duration"])
    if kind == "chat/turnCancelled":
        return _end_turn(state, action["turnId"], "cancelled", action["duration"])
    if kind == "chat/error":
        return _end_turn(state, action["turnId"], "error", action["duration"], ERROR, action["part"])
    if kind == "chat/turnResume":
        if truthy(g(state, "activeTurn")):
            return state
        turns = state["turns"]
        turn = turns[-1] if turns else UNDEF
        if not truthy(turn) or turn["id"] != action["turnId"] or turn.get("state") != "error" or not _has_resumable_error(turn):
            return state
        nxt = {**state, "turns": turns[:-1], "activeTurn": {
            "id": turn["id"], "startedAt": nn(g(turn, "startedAt"), state["modifiedAt"]), "message": turn["message"],
            "responseParts": turn["responseParts"], "usage": g(turn, "usage")}}
        return {**nxt, "status": with_status_flag(_summary_status(nxt), IS_READ, False)}
    if kind == "chat/activityChanged":
        return {**state, "activity": g(action, "activity")}
    if kind == "chat/backgroundWorkSet":
        items = list(nn(g(state, "backgroundWork"), []))
        idx = _index(items, "id", action["work"]["id"])
        if idx < 0:
            items.append(action["work"])
        else:
            items[idx] = action["work"]
        return {**state, "backgroundWork": items}
    if kind == "chat/backgroundWorkRemoved":
        items = nn(g(state, "backgroundWork"), [])
        idx = _index(items, "id", action["id"])
        if idx < 0:
            return state
        items = list(items)
        del items[idx]
        return {**state, "backgroundWork": items}
    if kind == "chat/movableChanged":
        return {**state, "movable": action["movable"]}
    if kind == "chat/changesetsChanged":
        rest = without(state, "changesets")
        return {**rest, "changesets": action["changesets"]} if truthy(g(action, "changesets")) else rest
    if kind == "chat/canvasesChanged":
        rest = without(state, "canvases")
        return {**rest, "canvases": action["canvases"]} if truthy(g(action, "canvases")) else rest
    if kind == "chat/workingDirectorySet":
        items = nn(g(state, "workingDirectories"), [])
        if action["directory"] in items:
            return state
        return {**state, "workingDirectories": [*items, action["directory"]]}
    if kind == "chat/workingDirectoryRemoved":
        items = g(state, "workingDirectories")
        if not truthy(items) or action["directory"] not in items:
            return state
        updated = list(items)
        updated.remove(action["directory"])
        return {**state, "workingDirectories": updated}
    if kind == "chat/toolCallStart":
        active = g(state, "activeTurn")
        if not truthy(active) or active["id"] != action["turnId"]:
            return state
        part = {"kind": "toolCall", "toolCall": {
            "toolCallId": action["toolCallId"], "toolName": action["toolName"], "displayName": action["displayName"],
            "intention": g(action, "intention"), "contributor": g(action, "contributor"), "_meta": g(action, "_meta"),
            "status": "streaming"}}
        return {**state, "activeTurn": {**active, "responseParts": [*active["responseParts"], part]}}
    if kind == "chat/toolCallDelta":
        def tool_delta(tc: dict) -> dict:
            if tc.get("status") != "streaming":
                return tc
            out = dict(tc)
            if g(action, "_meta") is not UNDEF:
                out["_meta"] = action["_meta"]
            if g(action, "content") is not UNDEF:
                out["partialInput"] = nn(g(tc, "partialInput"), "") + action["content"]
            out["invocationMessage"] = nn(g(action, "invocationMessage"), g(tc, "invocationMessage"))
            return out
        return _update_tool_call(state, action["turnId"], action["toolCallId"], tool_delta)
    if kind == "chat/toolCallReady":
        return _refresh_summary_status(_update_tool_call(state, action["turnId"], action["toolCallId"],
                                                         _tool_call_ready(action, log)))
    if kind == "chat/toolCallConfirmed":
        return _refresh_summary_status(_update_tool_call(state, action["turnId"], action["toolCallId"],
                                                         _tool_call_confirmed(action)))
    if kind == "chat/toolCallComplete":
        return _refresh_summary_status(_update_tool_call(state, action["turnId"], action["toolCallId"],
                                                         _tool_call_complete(action)))
    if kind == "chat/toolCallResultConfirmed":
        return _refresh_summary_status(_update_tool_call(state, action["turnId"], action["toolCallId"],
                                                         _tool_call_result_confirmed(action)))
    if kind == "chat/toolCallContentChanged":
        def content_changed(tc: dict) -> dict:
            if tc.get("status") != "running":
                return tc
            out = dict(tc)
            if g(action, "_meta") is not UNDEF:
                out["_meta"] = action["_meta"]
            out["content"] = action["content"]
            return out
        return _update_tool_call(state, action["turnId"], action["toolCallId"], content_changed)
    if kind == "chat/toolCallAuthRequired":
        return _refresh_summary_status(_update_tool_call(state, action["turnId"], action["toolCallId"],
                                                         _tool_call_auth(action, True)))
    if kind == "chat/toolCallAuthResolved":
        return _refresh_summary_status(_update_tool_call(state, action["turnId"], action["toolCallId"],
                                                         _tool_call_auth(action, False)))
    if kind == "chat/usage":
        active = g(state, "activeTurn")
        if not truthy(active) or active["id"] != action["turnId"]:
            return state
        return {**state, "activeTurn": {**active, "usage": action["usage"]}}
    if kind == "chat/reasoning":
        def reasoning(part: dict) -> dict:
            if part.get("kind") != "reasoning":
                return part
            out = {**part, "content": part["content"] + action["content"]}
            if g(action, "startedAt") is not UNDEF:
                out["startedAt"] = action["startedAt"]
            if g(action, "duration") is not UNDEF:
                out["duration"] = action["duration"]
            return out
        return _update_response_part(state, action["turnId"], action["partId"], reasoning)
    if kind == "chat/truncated":
        turn_id = g(action, "turnId")
        if turn_id is UNDEF:
            turns: list = []
        else:
            idx = _index(state["turns"], "id", turn_id)
            if idx < 0:
                return state
            turns = state["turns"][: idx + 1]
        nxt = {**state, "turns": turns, "activeTurn": UNDEF}
        if turn_id is UNDEF:
            nxt.pop("turnsNextCursor", None)
        return {**nxt, "status": _summary_status(nxt)}
    if kind == "chat/turnsLoaded":
        existing = {t["id"] for t in state["turns"]}
        older = [t for t in action["turns"] if t["id"] not in existing]
        return {**state, "turns": [*older, *state["turns"]], "turnsNextCursor": g(action, "turnsNextCursor")}
    if kind == "chat/inputRequested":
        return _upsert_input_request_part(state, action["request"])
    if kind == "chat/inputAnswerChanged":
        active = g(state, "activeTurn")
        existing = _find_open_input_part(active["responseParts"], action["requestId"]) if truthy(active) else None
        if not truthy(active) or not existing:
            return state
        index, part = existing
        request = part["request"]
        answers = dict(nn(g(request, "answers"), {}))
        if g(action, "answer") is UNDEF:
            answers.pop(action["questionId"], None)
        else:
            answers[action["questionId"]] = action["answer"]
        parts = list(active["responseParts"])
        parts[index] = {**part, "request": {**request, "answers": answers if answers else UNDEF}}
        return {**state, "activeTurn": {**active, "responseParts": parts}}
    if kind == "chat/inputCompleted":
        active = g(state, "activeTurn")
        existing = _find_open_input_part(active["responseParts"], action["requestId"]) if truthy(active) else None
        if not truthy(active) or not existing:
            return state
        index, part = existing
        final = {**nn(g(part["request"], "answers"), {}), **nn(g(action, "answers"), {})}
        parts = list(active["responseParts"])
        parts[index] = {**part, "request": {**part["request"], "answers": final if final else UNDEF},
                        "response": action["response"]}
        nxt = {**state, "activeTurn": {**active, "responseParts": parts}}
        return {**nxt, "status": _summary_status(nxt)}
    if kind == "chat/pendingMessageSet":
        entry = {"id": action["id"], "kind": action["kind"], "message": action["message"]}
        items = list(nn(g(state, "queuedMessages"), []))
        idx = _index(items, "id", action["id"])
        if idx < 0:
            items.append(entry)
        else:
            items[idx] = entry
        nxt = {**state, "queuedMessages": items}
        if action["kind"] == "steering":
            nxt["steeringMessage"] = entry
        elif g(g(state, "steeringMessage"), "id") == action["id"]:
            nxt["steeringMessage"] = UNDEF
        return nxt
    if kind == "chat/pendingMessageRemoved":
        nxt = state
        if action["kind"] == "steering" and g(g(state, "steeringMessage"), "id") == action["id"]:
            nxt = {**nxt, "steeringMessage": UNDEF}
        items = nn(g(state, "queuedMessages"), [])
        idx = next((i for i, m in enumerate(items)
                    if m.get("id") == action["id"] and nn(g(m, "kind"), "queued") == action["kind"]), -1)
        if idx < 0:
            return nxt
        items = list(items)
        del items[idx]
        return {**nxt, "queuedMessages": items if items else UNDEF}
    if kind == "chat/queuedMessagesReordered":
        items = g(state, "queuedMessages")
        if not truthy(items):
            return state
        by_id = {m["id"]: m for m in items}
        seen: set = set()
        reordered = []
        for mid in action["order"]:
            if mid in by_id and mid not in seen:
                seen.add(mid)
                reordered.append(by_id[mid])
        reordered.extend(m for m in items if m["id"] not in seen)
        return {**state, "queuedMessages": reordered}
    if kind == "chat/draftChanged":
        return {**state, "draft": g(action, "draft")}
    if kind == "chat/isReadChanged":
        return {**state, "status": with_status_flag(state["status"], IS_READ, truthy(action["isRead"]))}
    if kind == "chat/isArchivedChanged":
        return {**state, "status": with_status_flag(state["status"], IS_ARCHIVED, truthy(action["isArchived"]))}
    if kind == "chat/configChanged":
        config = g(state, "config")
        replace = truthy(g(action, "replace")) or not truthy(config)
        values = dict(action["config"]) if replace else {**config.get("values", {}), **action["config"]}
        return {**state, "config": {**(config if truthy(config) else {}), "values": values}}
    if kind == "chat/moved":
        config = g(state, "config")
        rest = without(state, "provider", "config")
        nxt = rest if g(action, "provider") is UNDEF else {**rest, "provider": action["provider"]}
        if truthy(config):
            values = without(config, "schema")
            nxt["config"] = values if g(action, "schema") is UNDEF else {**values, "schema": action["schema"]}
        elif g(action, "schema") is not UNDEF:
            nxt["config"] = {"schema": action["schema"], "values": {}}
        return nxt
    _soft_assert_never(action, log)
    return state


REDUCERS = {"root": root_reducer, "session": session_reducer, "chat": chat_reducer}


def reducer_for(channel: str):
    """The reducer for a channel URI (ahp-root://, ahp-session:/…, ahp-chat:/…), or None."""
    if channel.startswith("ahp-root:"):
        return root_reducer
    if channel.startswith("ahp-session:"):
        return session_reducer
    if channel.startswith("ahp-chat:"):
        return chat_reducer
    return None


def reduce(channel_or_kind: str, state: dict, action: dict, log: Callable[[str], None] | None = None) -> dict:
    """Apply one action and return the clean JSON state."""
    fn = REDUCERS.get(channel_or_kind) or reducer_for(channel_or_kind)
    if fn is None:
        raise ValueError(f"no reducer for {channel_or_kind!r}")
    return clean(fn(state, action, log))
