"""What an app itself says about a chat while it works, beside its agent's words: it shortened a long chat, it warns, it
changed the model. A bridge adds ``notice_part`` to the turn, with the app's own words; the engine shows it as the notice a
chat has for this (fire_engine/homes/chat.py), and it stays there. An app that says nothing of the kind adds nothing."""
from __future__ import annotations
from .registry import now_iso

#: _meta of a systemNotification part: what kind of notice it is (schema/saint-elmo.schema.json, NoticeMeta).
NOTICE = "saint-elmo/notice"
#: Where the chat was shortened; a warning; another thing worth knowing; words laid out in columns.
KINDS = ("compaction", "warning", "notice", "columns")
WORDS_MAX = 8000


def notice_part(words: str, kind: str = "notice", **goal) -> dict | None:
    """The turn's part for one notice; None when the app said nothing. ``goal``: the chat's goal as the app has it from here
    on ({"objective", "status"}), or None for one that is over or taken away; the page's goal card reads it."""
    words = words.strip("\n")[:WORDS_MAX] if isinstance(words, str) else ""
    if not words.strip() and not goal:
        return None
    return {"kind": "systemNotification", "content": words,
            "_meta": {NOTICE: {"kind": kind if kind in KINDS else "notice", **goal}}}


def goal_in(state: dict) -> dict | None:
    """The chat's goal, as the newest notice that names one has it."""
    for turn in filter(None, (state.get("activeTurn"), *reversed(state.get("turns") or []))):
        for part in reversed(turn.get("responseParts") or []):
            said = (part.get("_meta") or {}).get(NOTICE)
            if isinstance(said, dict) and "goal" in said:
                return said["goal"]
    return None


def say_goal(host, channel: str, goal: dict | None, words: str, turn: str) -> bool:
    """The chat's goal changed in the app: a notice with the app's ``words`` in the turn that runs, else in one of its own
    (``turn``: its id). The app says its goal again and again as it works: the same one isn't said twice."""
    state = host.states[channel]
    goal = goal and {"objective": str(goal["objective"]), "status": str(goal["status"])}
    if goal_in(state) == goal:
        return False
    part = notice_part(words, goal=goal)
    if active := state.get("activeTurn"):
        host.emit(channel, {"type": "chat/responsePart", "turnId": active["id"], "part": part})
        return True
    host.emit(channel, {"type": "chat/turnStarted", "turnId": turn, "startedAt": now_iso(),
                        "message": {"text": "", "origin": {"kind": "systemNotification"}}})
    host.emit(channel, {"type": "chat/responsePart", "turnId": turn, "part": part})
    host.emit(channel, {"type": "chat/turnComplete", "turnId": turn, "duration": 0})
    return True
