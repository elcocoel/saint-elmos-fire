"""Which items of a chat hold its to-do list, for every app: Orca's own, as its journal writes them (a list tool's call, or
Codex's plan as a provider frame), and ``tasks``, the form of the other apps (saint_elmo_kit/task_list.py). What the list
says, and when it goes, is Orca's own code on the page (packages/orca-chat/src/task-list.ts).

Claude Code tells its list one step at a time. Orca passes those calls on as they are, so its chats' list is read from them
here, with the reading of Claude Code's own connection (connections/claude-code/todo_list.py)."""
from __future__ import annotations

import asyncio
import importlib.util
import json
import logging
from pathlib import Path

from fire_engine import orca_live
from fire_engine.orca_rpc import OrcaRpc, OrcaUnavailable
from saint_elmo_kit.task_list import TASKS

logger = logging.getLogger(__name__)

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


#: How the apps say that a step is over.
OVER = ("completed", "done", "skipped", "failed")


def _in_order(before: list, over: list) -> list:
    """The finished steps in the order they were finished, one state of the list later; ``over``: in the app's order."""
    return [step for step in before if step in over] + [step for step in over if step not in before]


def _over(item: dict) -> tuple[str | None, list[tuple[str, int]]]:
    """One state of a list: which plan of its app's it is, and its finished steps (their words, and which of the same words)."""
    body = item["body"]
    said = (body["providerFrame"].get("payload") or {}).get("head") if body.get("providerFrame") else body.get("input")
    if isinstance(said, str):
        try:
            said = json.loads(said)
        except ValueError:
            return None, []
    said = said if isinstance(said, dict) else {}
    plan = said["plan"] if isinstance(said.get("plan"), dict) else said
    steps = next((plan[name] for name in ("todos", "plan", "steps", "entries") if isinstance(plan.get(name), list)), [])
    seen, over = {}, []
    for step in steps:
        words = next((step[name].strip() for name in ("content", "step", "title") if isinstance(step.get(name), str)),
                     "") if isinstance(step, dict) else ""
        seen[words] = seen.get(words, 0) + 1
        if words and step.get("status") in OVER:
            over.append((words, seen[words]))
    return plan.get("planId"), over


def _with_order(newest: dict, items: list[dict]) -> dict:
    """The list with ``finished``, its finished steps in the order they were finished, where its earlier states in the chat
    tell another order than the app's own."""
    plan, over = _over(newest)
    if len(over) < 2:
        return newest
    order: list = []
    for item in items:
        if holds_list(item):
            its_plan, then = _over(item)
            if its_plan == plan:
                order = _in_order(order, then)
        if item is newest:
            break
    return newest if order == over else {**newest, "body": {**newest["body"], "finished": [words for words, _ in order]}}


def with_list(shown: list[dict], items: list[dict], told: dict | None = None) -> list[dict]:
    """The newest items of a chat, and its to-do list when that is older than they are: a long turn's list stays in view.
    It comes without a place or a turn of its own: it moves nothing the page has, never counts as the oldest item read, and
    ends no reply that is being read aloud. ``told``: the list read from the chat's steps (``_follow``), at its last step."""
    if told and any(told["itemId"] == f"{item['itemId']}:tasks" for item in shown):
        return [*shown, told]
    newest = told or next((item for item in reversed(items) if holds_list(item)), None)
    if newest is None:
        return shown
    if newest is not told:
        newest = _with_order(newest, items)
    if any(item["itemId"] == newest["itemId"] for item in shown):
        return [newest if item["itemId"] == newest["itemId"] else item for item in shown]
    kept = {key: said for key, said in newest.items() if key != "turnScope"}
    return [{**kept, "itemId": f"{newest['itemId']}:list", "sequence": None, "body": {**newest["body"], "kind": "tasks"}}, *shown]


# ── a list told one step at a time, in Orca's chats ──

def claude_code(name: str):
    """A reading of Claude Code's own connection, for the same calls as Orca passes them on."""
    source = Path(__file__).resolve().parents[1] / "connections/claude-code" / f"{name}.py"  # an installed Fire has the .pyc alone
    spec = importlib.util.spec_from_file_location(f"claude_code_{name}", source if source.is_file() else source.with_suffix(".pyc"))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


_todo = claude_code("todo_list")
STEP_TOOLS = ("TaskCreate", "TaskUpdate")
PAGE = 200  # the most Orca gives in one read


def _steps(items) -> dict[str, dict]:
    """The finished calls that changed the chat's own list; a helper's are its own."""
    return {item["itemId"]: item for item in items
            if (body := item.get("body") or {}).get("kind") == "tool-call" and body.get("name") in STEP_TOOLS
            and body.get("state") == "completed" and not item.get("agentId")}


def _answer(item: dict) -> dict | None:
    body = item["body"]
    output = body.get("output")
    said = output.get("head") if isinstance(output, dict) else output
    given = body.get("input")
    return _todo.answer_said(body["name"], given if isinstance(given, dict) else {}, said if isinstance(said, str) else "")


def _begins(item: dict) -> bool:
    return ((_answer(item) or {}).get("task") or {}).get("id") == "1"


def told_list(steps: dict[str, dict]) -> dict | None:
    """The chat's whole list after its last step, as an item in the form of the other apps' lists."""
    todo, told, order = {}, None, []
    for item in sorted(steps.values(), key=lambda item: item.get("sequence") or 0):
        answer, body = _answer(item), item["body"]
        if ((answer or {}).get("task") or {}).get("id") in todo:
            todo.clear()  # its numbers begin again: a new list
        if part := _todo.list_after(todo, body["name"], body.get("input") or {}, answer):
            over = [key for key, step in todo.items() if step["status"] in OVER]
            order = _in_order(order, over)
            told = {**{key: item[key] for key in ("sequence", "revision", "turnScope", "observedAt") if key in item},
                    "itemId": f"{item['itemId']}:tasks",
                    "body": {"kind": "tasks", "name": "update_steps", "input": part["_meta"][TASKS],
                             **({} if order == over else {"finished": [todo[key]["content"].strip() for key in order]})}}
    return told


async def _older(live: orca_live.OrcaLive, chat: dict, older: dict[str, dict]) -> None:
    """The steps before the part of a long chat that Orca sends first: back to the list's first step."""
    session, rpc = chat["sessionId"], OrcaRpc()
    cursor = (chat.get("window") or {}).get("oldest")
    try:
        while cursor and live.state.chats.get(session) is chat:
            frame = await rpc.call("agentSession.history", {"sessionId": session, "direction": "before", "cursor": cursor,
                                                            "limit": PAGE})
            page = (frame.get("result") or {}).get("page") or {}
            found = _steps(page.get("items") or [])
            older.update(found)
            cursor = (page.get("window") or {}).get("oldest") if page.get("hasOlder") else None
            if any(map(_begins, found.values())):
                break
    except OrcaUnavailable as exc:
        logger.info("task list: the older part of a chat can't be read: %s", exc)
    if live.state.chats.get(session) is not chat:
        return
    chat["told"] = told_list({**older, **_steps(chat["items"].values())})
    if chat["told"]:
        live._publish([{"type": "chat", "replace": False, "sessionId": session, "items": [], "removedItemIds": []}])


#: By chat: the steps before the part Orca sent, and the read that finds them (``_older``).
_read: dict[str, tuple[dict[str, dict], asyncio.Task | None]] = {}


def _follow(live: orca_live.OrcaLive, frame: dict) -> None:
    """Keeps ``told`` on a live chat of Orca's: its to-do list, where its app tells it one step at a time."""
    if frame.get("type") != "chat":
        return
    session = frame.get("sessionId") or (frame.get("chat") or {}).get("sessionId")
    chat = live.state.chats.get(session)
    if chat is None:
        return
    if frame.get("replace"):
        for gone in [key for key in _read if key not in live.state.chats]:
            del _read[gone]
        older, reading = {}, None
        steps = _steps(chat["items"].values())
        if (chat.get("hasOlder") and (live.state.status.get(session) or {}).get("agent", "claude") == "claude"
                and not any(map(_begins, steps.values()))):
            reading = asyncio.get_running_loop().create_task(_older(live, chat, older), name="fire-task-list-older")
        _read[session] = (older, reading)
    elif not frame.get("removedItemIds") and not _steps(frame.get("items") or []):
        return
    older, reading = _read.get(session) or ({}, None)
    for removed in frame.get("removedItemIds") or []:
        older.pop(removed, None)
    if reading is None or reading.done():  # until then only half of the list is known
        chat["told"] = told_list({**older, **_steps(chat["items"].values())})


orca_live.add_hook(_follow)  # before the lane's and the panes', which draw from it


__all__ = ["claude_code", "holds_list", "is_list_tool", "with_list"]
