"""The contract's old name, mini-elmo, understood at one connection at a time.

What it is for: until Fire v0.2.70 the contract was called mini-elmo. An update leaves the bridges of Fire's own
connections running and the new engine takes them over (fire_engine/homes/handoff.py), so for a while a new engine
talks to a bridge that speaks the old names; after a rollback, an older engine talks to a new bridge the same way.
Either end translates what passes over that connection, so no chat breaks, and the bridge is swapped once its chats are
idle. Everything else in the code knows only the new name. An agent's own bridge made for the old name isn't
translated: Fire says it needs to be made again (MAKE_AGAIN).

When to delete it: once nobody updates from Fire v0.2.70 or older any more, or rolls back to it. Delete this file and
test_old_name.py, then every line that names ``old_name``.
"""

from __future__ import annotations

import re

PROFILE = "mini-elmo/profile"
MAKE_AGAIN = ("This bridge was made for an older Fire, so it doesn't run any more. Ask the agent that made it to make it "
              "again from Fire's current guide.")

_OLD, _NEW = re.compile(r"(x-)?mini-elmo(/[A-Za-z0-9.]+)?"), re.compile(r"(x-)?saint-elmo(/[A-Za-z0-9.]+)?")
#: The fields whose value is a name on the wire. A value anywhere else is someone's words, and stays as it is.
_NAMED = frozenset({"method", "type", "kind", "profile", "accepts", "via"})


def _translate(value, old: re.Pattern, new: str):
    def name(text):
        found = old.fullmatch(text) if isinstance(text, str) else None
        return f"{found[1] or ''}{new}{found[2] or ''}" if found and (found[1] or found[2]) else text

    def walk(item, named=False):
        if isinstance(item, dict):
            return {name(key): walk(child, key in _NAMED) for key, child in item.items()}
        if isinstance(item, list):
            return [walk(child, named) for child in item]
        return name(item) if named else item

    return walk(value)


def to_new(message):
    return _translate(message, _OLD, "saint-elmo")


def to_old(message):
    return _translate(message, _NEW, "mini-elmo")


def offer(profile: dict) -> dict:
    """The old profile to offer beside the new one at ``initialize``: an old bridge answers it, a new one ignores it."""
    return {PROFILE: to_old(profile)}


def asks(message: dict) -> bool:
    """A client's ``initialize`` that knows only the old name: an older engine."""
    params = message.get("params") if message.get("method") == "initialize" else None
    meta = params.get("_meta") if isinstance(params, dict) else None
    return isinstance(meta, dict) and PROFILE in meta and "saint-elmo/profile" not in meta


def answers(message: dict) -> bool:
    """A bridge's answer to ``initialize`` in the old name: an older bridge."""
    result = message.get("result")
    meta = result.get("_meta") if isinstance(result, dict) else None
    return isinstance(meta, dict) and PROFILE in meta


def self_written(entry: dict) -> bool:
    """A registry entry an agent wrote for its own bridge, for the old name."""
    return not entry.get("library") and str(entry.get("profile") or "").startswith("mini-elmo/")
