"""The saint-elmo/1.0 extension's few state-changing actions, beside AHP's reducers.

AHP has no chat action that changes ``ChatState._meta``, so the queue's extra state (Orca's pause and its returned
holds) changes through ``x-saint-elmo/queue``. Nor has it one for a page a server asked for that the user is through with,
often after its turn: ``x-saint-elmo/pageFinished`` marks the request, wherever it stands.
``x-saint-elmo/item`` carries a transcript row and changes no state.
Every other ``x-`` action is ignored, as AHP requires of unknown actions.
"""

from __future__ import annotations

from saint_elmo_kit.ahp_reducers import reduce

PAGE_FINISHED = "saint-elmo/completedAt"
STATELESS = frozenset({"x-saint-elmo/item"})


def _finished(turn: dict, action: dict) -> dict:
    parts = turn.get("responseParts") or []
    if not any(part.get("kind") == "inputRequest" and part["request"].get("id") == action["requestId"] for part in parts):
        return turn
    return {**turn, "responseParts": [part if part.get("kind") != "inputRequest" or part["request"].get("id") != action["requestId"] else {
        **part, "request": {**part["request"], "_meta": {**(part["request"].get("_meta") or {}), PAGE_FINISHED: action["completedAt"]}}}
        for part in parts]}


def reduce_any(channel: str, state: dict, action: dict) -> dict:
    kind = str(action.get("type") or "")
    if kind == "x-saint-elmo/queue":
        meta = dict(state.get("_meta") or {})
        meta["saint-elmo/queue"] = action["queue"]
        return {**state, "_meta": meta}
    if kind == "x-saint-elmo/pageFinished":
        active = state.get("activeTurn")
        return {**state, "turns": [_finished(turn, action) for turn in state.get("turns") or []],
                **({"activeTurn": _finished(active, action)} if active else {})}
    if kind.startswith("x-"):
        return state
    return reduce(channel, state, action, log=lambda _msg: None)
