"""Orca's conversational and worktree facts for Fire's open pane cards."""
from __future__ import annotations

import asyncio

from fire_engine import orca_live, orca_world
from fire_engine.lane import PRODUCER_LINKAGE
from fire_engine.live_chat_controls import _human_prompt
from fire_engine.orca_chat import item_text
from fire_engine.orca_checks import LINKS
from fire_engine.orca_integrations import record, rows

REVIEW_STATES = {"draft", "open", "merged", "closed"}
CHILD_STATES = {
    "working": "working", "monitoring": "working", "blocked": "blocked", "waiting": "waiting",
    "done": "done", "completed": "done", "failed": "failed", "stopped": "idle",
}


def excerpt(value, limit=600):
    if isinstance(value, str):
        return " ".join(value.split())[:limit] or None
    return None


def _subagents(status, page, open_ids):
    children = {}
    # Journal entries have labels; status adds monitoring/attention and user-facing names.
    roster = ((record(entry, "entry"), "label") for entry in rows(page, "subagentRoster"))
    work = ((entry, "name") for entry in rows(status, "children") if entry.get("kind") == "agent")
    for entry, label in (*roster, *work):
        ident = entry.get("id")
        if not ident or ident in open_ids or entry.get("providerId") in open_ids:
            continue
        name = excerpt(entry.get(label) or entry.get("description") or entry.get("agentType"), 160)
        state = "failed" if entry.get("outcome") == "failed" else CHILD_STATES.get(entry.get("state"), "idle")
        children[ident] = {"id": ident, "name": name or children.get(ident, {}).get("name") or "Subagent",
                           "status": state}
    return list(children.values())


def _conversation(status, page):
    messages = {}
    items = page.get("items") or []
    if isinstance(items, dict):
        items = [items[key] for key in page.get("order", []) if key in items]
    for item in reversed(items):
        body = record(item, "body")
        role = body.get("role")
        if (role in ("user", "assistant") and role not in messages and body.get("kind") == "message"
                and not body.get("from") and not any(item.get(field) is not None for field in PRODUCER_LINKAGE)):
            value = item_text(item)
            if value:
                messages[role] = value
        if len(messages) == 2:
            break
    return {
        key: value for key, value in {
            "lastUserMessage": excerpt(_human_prompt(status.get("latestPrompt")) or _human_prompt(messages.get("user"))),
            "lastAgentMessage": excerpt(status.get("lastAssistantMessage") or messages.get("assistant")),
            "activity": excerpt(record(page, "activity").get("text")),
        }.items() if value
    }


async def enrich(app, cards):
    """Read only the hosted chats and worktrees in an explicitly requested window census."""
    if not cards:
        return
    rpc = orca_world.rpc_for(app)
    hub = orca_live.hub()
    state = hub.state if hub else None
    statuses = state.status if state and state.streams.get("status") == "open" else {}
    chat_ids = {card["chat"] for card in cards}
    open_ids = chat_ids | {provider_id for chat in chat_ids
                           if (provider_id := record(statuses.get(chat), "providerSession").get("id"))}
    slots = asyncio.Semaphore(6)

    async def read(method, **args):
        if rpc is None:
            return {}
        async with slots:
            try:
                value, _ = await orca_world.call(rpc, method, args, timeout=2)
            except orca_world.CallFailed:
                return {}
        return record(value)

    async def for_chat(chat):
        status = statuses.get(chat, {})
        if state and state.streams.get("chat:" + chat) == "open":
            page = state.chats.get(chat, {})
        elif not status or not status.get("children"):
            page = record(await read("agentSession.history", sessionId=chat, direction="tail", limit=18), "page")
        else:
            page = {}
        return {**_conversation(status, page), "subagents": _subagents(status, page, open_ids)}

    async def for_workspace(workspace):
        tree = record(await read("worktree.show", worktree="id:" + workspace), "worktree")
        branch, repo = tree.get("branch"), tree.get("repoId")
        links = {param: tree[name] for name, param in LINKS.items() if tree.get(name)}
        linked = {"hasReview": True} if links else {}
        if not branch or branch == "HEAD" or not repo or tree.get("kind") == "folder":
            return linked
        result = await read("hostedReview.forBranch", repo="id:" + repo, branch=branch.removeprefix("refs/heads/"),
                            reportReadOutcome=True, **links)
        review = record(result, "review")
        number, status = review.get("number"), review.get("state")
        if type(number) is int and number > 0 and status in REVIEW_STATES:
            return {"hasReview": True, "review": {"number": number, "state": status}}
        return linked

    workspaces = {card["workspace"] for card in cards}
    chats, reviews = await asyncio.gather(
        asyncio.gather(*(for_chat(chat) for chat in chat_ids)),
        asyncio.gather(*(for_workspace(workspace) for workspace in workspaces)),
    )
    by_chat = dict(zip(chat_ids, chats))
    by_workspace = dict(zip(workspaces, reviews))
    for card in cards:
        card.update(by_chat[card["chat"]])
        card.update(by_workspace[card["workspace"]])
