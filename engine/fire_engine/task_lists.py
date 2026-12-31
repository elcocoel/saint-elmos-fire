"""Which items of a chat hold its to-do list, for every app: Orca's own, as its journal writes them (a list tool's call, or
Codex's plan as a provider frame), and ``tasks``, the form of the other apps (saint_elmo_kit/task_list.py). What the list
says, and when it goes, is Orca's own code on the page (packages/orca-chat/src/task-list.ts)."""
from __future__ import annotations

#: Orca's list tools (native-chat-task-list.ts TASK_LIST_FORMATS) and plan frames (native-chat-task-list-frames.ts).
TOOLS = ("todowrite", "update_plan", "update_steps")
FRAMES = {("codex", "notification:turn/plan/updated"), ("antigravity", "plan"), ("antigravity", "plan_update"),
          ("antigravity", "plan_removed")}


def is_list_tool(body: dict) -> bool:
    return body.get("kind") == "tool-call" and str(body.get("name") or "").strip().lower() in TOOLS


def holds_list(item: dict) -> bool:
    body = item.get("body") or {}
    frame = body.get("providerFrame") or {}
    return (body.get("kind") == "tasks" or is_list_tool(body) and body.get("state") != "failed"
            or (frame.get("provider"), frame.get("kind")) in FRAMES)


def with_list(shown: list[dict], items: list[dict]) -> list[dict]:
    """The newest items of a chat, and its to-do list when that is older than they are: a long turn's list stays in view.
    It comes without a place or a turn of its own: it moves nothing the page has, never counts as the oldest item read, and
    ends no reply that is being read aloud."""
    newest = next((item for item in reversed(items) if holds_list(item)), None)
    if newest is None or any(item["itemId"] == newest["itemId"] for item in shown):
        return shown
    kept = {key: said for key, said in newest.items() if key != "turnScope"}
    return [{**kept, "itemId": f"{newest['itemId']}:list", "sequence": None, "body": {**newest["body"], "kind": "tasks"}}, *shown]


__all__ = ["holds_list", "is_list_tool", "with_list"]
