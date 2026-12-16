"""The saint-elmo/1.0 extension's few state-changing actions, beside AHP's reducers.

AHP has no chat action that changes ``ChatState._meta``, so the queue's extra state (Orca's pause and its returned
holds) changes through ``x-saint-elmo/queue``. ``x-saint-elmo/item`` carries a transcript row and changes no state.
Every other ``x-`` action is ignored, as AHP requires of unknown actions.
"""

from __future__ import annotations

from saint_elmo_kit.ahp_reducers import reduce

STATELESS = frozenset({"x-saint-elmo/item"})


def reduce_any(channel: str, state: dict, action: dict) -> dict:
    kind = str(action.get("type") or "")
    if kind == "x-saint-elmo/queue":
        meta = dict(state.get("_meta") or {})
        meta["saint-elmo/queue"] = action["queue"]
        return {**state, "_meta": meta}
    if kind.startswith("x-"):
        return state
    return reduce(channel, state, action, log=lambda _msg: None)
