"""A bot's page, as Orca 1.4.301 draws its right sidebar: Home (the header, items, automations), Connectors and Chats.

Read-only: every fact comes from Orca (``bots.list``, ``bots.chatTree``, ``bots.activity``, ``bots.items.list``,
``bots.tidyUp.get``, ``bots.tools.list``); Fire writes nothing here. Setting a bot up stays in Orca (the user's
decision).

Ported from Orca 1.4.301 (MIT, Copyright (c) 2026 Lovecast Inc.; THIRD-PARTY-NOTICES.md):

- the Chats tab's order (``orderChatsTab``, ``chatIsGoing`` in ``shared/bots/bot-chat-tree*.ts``) and a row's line
  (``BotChatTreeGroup``: "closed Dec 10 · …", "Say hi to <name>", "No messages yet");
- the items' groups (``BOT_ITEM_GROUP_IDS``, ``botItemGroupOf`` in ``shared/bots/bot-item-groups.ts``) and the Home
  tab's needs-you count;
- the Automations card's rows (``botUpcomingRows``, ``botAutomationCardRows``, ``rankAutomationCardRows``): Tidy memory
  for every bot agent, Look around for Claude Code and Codex, then the bot's automations and waits;
- the header's quiet line (``botQuietLine``: "Idle", "Running <name>", "Idle · next 8:00 PM · Look around").

Which chats are closed is ``bots.chatTree``'s ``closed``. A side chat whose tab closed (Orca closes a finished one
itself, ``closeFinishedBotChat``) is still open: it leaves the sidebar but stays in Chats, and opens as a tab again.
"""
from __future__ import annotations

import time
from datetime import datetime, timedelta

#: Orca's bot agents that Look around runs for (LOOK_AROUND_AGENTS).
LOOK_AROUND_AGENTS = frozenset({"claude", "codex"})
#: Tidy memory's window starts at 3:00 (TIDY_UP_HOURS.from).
TIDY_FROM_HOUR = 3
#: The Automations card shows five automations before "All N automations" (AUTOMATION_CARD_CAP).
AUTOMATION_CARD_CAP = 5
#: Items' groups, in the Home tab's order (BOT_ITEM_GROUP_IDS).
ITEM_GROUPS = ("needs_you", "working", "waiting", "planned", "snoozed", "stale", "closed")
ITEM_GROUP_TITLES = {"needs_you": "Needs you", "working": "In progress", "waiting": "Waiting", "planned": "Planned",
                     "snoozed": "Snoozed", "stale": "Stale", "closed": "Closed"}
#: Groups that start folded (BOT_ITEM_GROUPS_FOLDED_BY_DEFAULT).
ITEM_GROUPS_FOLDED = frozenset({"planned", "snoozed", "stale", "closed"})
#: The connectors' logos Orca shows on an empty Connectors tab, in its order (ACCOUNT_CONNECTORS).
EMPTY_CONNECTOR_LOGOS = ("slack", "google", "linear", "github")


def _ms(value) -> int | None:
    return int(value) if isinstance(value, (int, float)) and not isinstance(value, bool) and value > 0 else None


def clock(at_ms: int) -> str:
    """A time as Orca's CLOCK writes it: "8 PM", "8:30 PM"."""
    at = datetime.fromtimestamp(at_ms / 1000)
    hour = str(at.hour % 12 or 12)
    return (f"{hour}:{at.minute:02d}" if at.minute else hour) + (" AM" if at.hour < 12 else " PM")


def full_clock(at_ms: int) -> str:
    """A time as the header's line writes it (Orca's CLOCK, hour and two-digit minute): "8:00 PM"."""
    at = datetime.fromtimestamp(at_ms / 1000)
    return f"{at.hour % 12 or 12}:{at.minute:02d}" + (" AM" if at.hour < 12 else " PM")


def when(at_ms: int, now_ms: int) -> str:
    """When a next run is (botQuietLine): "8:00 PM" today, "tomorrow 3:00 AM", else as a wait's deadline: "Thu 8 AM"
    within the week, "Dec 18, 8 AM" further."""
    at, now = datetime.fromtimestamp(at_ms / 1000), datetime.fromtimestamp(now_ms / 1000)
    if at.date() == now.date():
        return full_clock(at_ms)
    if at.date() == now.date() + timedelta(days=1):
        return f"tomorrow {full_clock(at_ms)}"
    if abs(at_ms - now_ms) < 6 * 86_400_000:
        return f"{at.strftime('%a')} {clock(at_ms)}"
    return f"{at.strftime('%b')} {at.day}, {clock(at_ms)}"


def row_time(at_ms: int, now_ms: int) -> str:
    """A card row's next run: "8 PM" today, else "Thu, 8 AM"."""
    at, now = datetime.fromtimestamp(at_ms / 1000), datetime.fromtimestamp(now_ms / 1000)
    return clock(at_ms) if at.date() == now.date() else f"{at.strftime('%a')}, {clock(at_ms)}"


def _going(chat: dict) -> bool:
    """chatIsGoing: replying, waiting on the owner, or a worker running."""
    return chat.get("live") not in (None, "idle") or (chat.get("runningTotal") or 0) > 0


def chat_line(chat: dict, bot_name: str) -> str:
    """A Chats row's second line: where it was closed, then what it said last; a Home with nothing yet says hi."""
    parts: list[str] = []
    closed_at = _ms(chat.get("closedAt"))
    if closed_at:
        at = datetime.fromtimestamp(closed_at / 1000)
        parts.append(f"closed {at.strftime('%b')} {at.day}")
    preview = chat.get("preview") if isinstance(chat.get("preview"), str) and chat.get("preview") else None
    if preview is None:
        if chat.get("origin") == "home":
            preview = f"Say hi to {bot_name}"
        elif chat.get("live") in (None, "idle"):
            preview = "No messages yet"
    if preview:
        parts.append(preview)
    return " · ".join(parts)


TREE_WORKER_STATES = ("running", "needs-you", "asking-bot", "unreachable", "done", "failed")
WORKER_NOTES = ("handed-over", "from-closed-chat", "automation-terminal")


def worker_view(worker: dict) -> dict:
    """A worker under its chat (BotChatTreeWorker), with what its row shows (BotChatTreeWorkerRow): its state, when it
    started and settled, its agent, result, note and branch, and whether it idles or waits on a background task. Its
    Dispatch when it has one to open and stop (botChatTreeWorkerOpen: none for a start that failed before its agent
    ran). A settled time Orca only stands in (settledUndated) dates nothing, so it is left out. A state Orca adds later
    reads as one it can't say."""
    state = worker.get("state")
    row = {"key": str(worker.get("key") or ""), "title": str(worker.get("title") or "")[:200],
           "state": state if state in TREE_WORKER_STATES else ("running" if state is None else "unreachable"),
           "startedAt": _ms(worker.get("startedAt")) or 0}
    if _ms(worker.get("settledAt")) and worker.get("settledUndated") is not True:
        row["settledAt"] = _ms(worker["settledAt"])
    for field, cap in (("agent", 80), ("summary", 500), ("branch", 200)):
        if isinstance(worker.get(field), str) and worker[field].strip():
            row[field] = worker[field][:cap]
    if worker.get("note") in WORKER_NOTES:
        row["note"] = worker["note"]
    for flag in ("waitsOnBackground", "idle"):
        if worker.get(flag) is True:
            row[flag] = True
    if isinstance(worker.get("dispatchId"), str) and worker["dispatchId"] and worker.get("neverStarted") is not True:
        row["dispatchId"] = worker["dispatchId"]
    # Where it runs: its workspace, and its pane there (a terminal worker's); a terminal-only automation run's run.
    for field in ("worktreeId", "paneKey"):
        if isinstance(worker.get(field), str) and worker[field]:
            row[field] = worker[field][:600]
    run = _run(worker.get("run"))
    if run:
        row["run"] = run
    return row


def _run(value) -> dict | None:
    """A terminal-only automation run (BotChatTreeWorker.run, BotChatTreeChat.run): its automation and run, and on a
    chat its workspace and pane."""
    if not isinstance(value, dict) or not isinstance(value.get("automationId"), str) or not isinstance(value.get("runId"), str):
        return None
    run = {"automationId": value["automationId"][:200], "runId": value["runId"][:200]}
    for field in ("worktreeId", "paneKey"):
        if isinstance(value.get(field), str) and value[field]:
            run[field] = value[field][:600]
    return run


async def with_places(part, chats: list[dict]) -> list[dict]:
    """What Orca's worker row reads from its own store, from Orca's lists: each worker's workspace by name and its
    branch when its record names none (findWorktreeById(...).branch, worktree.list), and the terminal of a worker or a
    terminal-only run that runs in a pane (revealWorkerPane: the pane by its key, terminal.list), so its row opens that
    terminal. ``part(method, params)`` answers {} when Orca can't."""
    workers = [w for chat in chats for w in chat.get("workers") or []]
    if any(w.get("worktreeId") for w in workers):
        worktrees = {row["id"]: row for row in (await part("worktree.list", {})).get("worktrees") or []
                     if isinstance(row, dict) and isinstance(row.get("id"), str)}
        for worker in workers:
            found = worktrees.get(worker.get("worktreeId") or "")
            if not found:
                continue
            branch = str(found.get("branch") or "").removeprefix("refs/heads/")
            if branch and not worker.get("branch"):
                worker["branch"] = branch[:200]
            name = found.get("displayName") or str(found.get("path") or "").rstrip("/").rsplit("/", 1)[-1]
            if isinstance(name, str) and name:
                worker["workspace"] = name[:200]
    panes = [(w, w.get("worktreeId"), w.get("paneKey")) for w in workers]
    panes += [(c, (c.get("run") or {}).get("worktreeId"), (c.get("run") or {}).get("paneKey")) for c in chats if c.get("run")]
    panes = [(row, ws, key) for row, ws, key in panes if ws and key]
    if panes:
        listed = (await part("terminal.list", {"limit": 10000, "includePreview": False})).get("terminals") or []
        handles = {(t.get("worktreeId"), f"{t.get('tabId')}:{t.get('leafId')}"): t["handle"] for t in listed
                   if isinstance(t, dict) and isinstance(t.get("handle"), str) and t.get("exitCause") is None}
        for row, ws, key in panes:
            if (ws, key) in handles:
                row["terminal"] = handles[(ws, key)]
    return chats


def worker_dispatches(page: dict) -> set[str]:
    """The Dispatches of the page's workers."""
    return {w["dispatchId"] for chat in page.get("chats") or [] for w in chat.get("workers") or [] if w.get("dispatchId")}


def with_worker_chats(page: dict, crew: dict) -> dict:
    """Each worker's own chat, from Orca's orchestration store (fire_engine/crew.py: a Dispatch's assignee), so its
    row opens that chat as Orca's openOrchestrationWorker does; a terminal worker, its terminal. One the store doesn't
    know yet has neither, and its row stays a line."""
    dispatches = crew.get("dispatches") if isinstance(crew, dict) else None
    for chat in page.get("chats") or []:
        for worker in chat.get("workers") or []:
            found = (dispatches or {}).get(worker.get("dispatchId") or "") or {}
            if isinstance(found.get("chat"), str) and found["chat"]:
                worker["chat"] = found["chat"]
            elif isinstance(found.get("handle"), str) and found["handle"].startswith("term_") and not worker.get("terminal"):
                # A terminal worker: its Dispatch's mailbox is its terminal (openOrchestrationWorker opens it).
                worker["terminal"] = found["handle"]
    return page


def link_dispatches(item: dict) -> set[str]:
    """The Dispatches an item's worker chips open: each chain's newest (botItemWorkerRow's dispatchId)."""
    return {link.get("latest") or link["ref"] for link in item.get("links") or []
            if link.get("kind") == "dispatch" and not link.get("neverStarted")}


def with_link_chats(item: dict, crew: dict) -> dict:
    """Each linked worker's own chat (with_worker_chats, for the item's chips)."""
    dispatches = crew.get("dispatches") if isinstance(crew, dict) else None
    for link in item.get("links") or []:
        if link.get("kind") != "dispatch" or link.get("neverStarted"):
            continue
        found = (dispatches or {}).get(link.get("latest") or link["ref"]) or {}
        if isinstance(found.get("chat"), str) and found["chat"]:
            link["chat"] = found["chat"]
    return item


def chats_view(tree: dict, bot_name: str) -> list[dict]:
    """bots.chatTree's chats as the Chats tab lists them (orderChatsTab): going ones first, then newest first."""
    rows = []
    for chat in tree.get("chats") or []:
        if not isinstance(chat, dict) or not isinstance(chat.get("chatId"), str):
            continue
        home = chat.get("origin") == "home"
        rows.append({
            "id": chat["chatId"],
            "title": "Home Chat" if home else str(chat.get("title") or "New chat")[:200],
            "origin": chat.get("origin") if isinstance(chat.get("origin"), str) else "side",
            "home": home,
            "closed": chat.get("closed") is True,
            "tab": chat.get("tab") is not False,
            "live": chat.get("live") if isinstance(chat.get("live"), str) else "idle",
            "unread": chat.get("unread") is True,
            "lastActiveAt": _ms(chat.get("lastActiveAt")) or 0,
            "line": chat_line(chat, bot_name),
            "running": int(chat.get("runningTotal") or 0),
            "needsYou": sum(1 for w in chat.get("running") or [] if isinstance(w, dict) and w.get("state") == "needs-you"),
            "run": _run(chat.get("run")),
            # The workers the chat started, nested under it and found by the search (BotChatTreeGroup).
            "workers": [worker_view(w) for w in (chat.get("running") or []) + (chat.get("finished") or [])
                        if isinstance(w, dict)],
        })
    rows.sort(key=lambda c: (not _going({"live": c["live"], "runningTotal": c["running"]}), -c["lastActiveAt"]))
    return rows


def item_group(item: dict, now_ms: int) -> str:
    """botItemGroupOf: done or canceled is Closed, a snoozed one Snoozed, else its status."""
    status = item.get("status")
    if status in ("done", "canceled"):
        return "closed"
    snoozed = _ms(item.get("snoozedUntil"))
    if snoozed and snoozed > now_ms:
        return "snoozed"
    if item.get("stale") is True:
        return "stale"
    return status if status in ITEM_GROUPS else "planned"


def _text(value, limit: int) -> str | None:
    return value[:limit] if isinstance(value, str) else None


def item_question(question) -> dict | None:
    """An item's open question as Orca's host keeps it (BotItem.question): the asking comment's event id, which the
    answer names (``questionId``), its words, and each decision with its quick replies."""
    if not isinstance(question, dict) or not isinstance(question.get("eventId"), str):
        return None
    decisions = []
    for decision in question.get("decisions") or []:
        if not isinstance(decision, dict) or not isinstance(decision.get("question"), str):
            continue
        replies = [{"label": reply["label"][:150], **({"detail": reply["detail"][:500]} if isinstance(reply.get("detail"), str) else {}),
                    "recommended": reply.get("recommended") is True}
                   for reply in decision.get("replies") or [] if isinstance(reply, dict) and isinstance(reply.get("label"), str)]
        decisions.append({"question": decision["question"][:500], "replies": replies, **({"multi": True} if decision.get("multi") is True else {})})
    return {"eventId": question["eventId"], "text": _text(question.get("text"), 5000) or "",
            "gist": _text(question.get("gist"), 500) or "", "decisions": decisions}


#: The event data an item's Activity reads (BotItemEventCard, BotItemCommentCard); nothing else leaves the engine.
# Each event's facts the view reads; "answers", "plain" and "cause" pair the user's comments with the ask they answer
# (bot-item-question-answers.ts).
ITEM_EVENT_DATA = ("text", "title", "status", "from", "to", "field", "note", "reason", "until", "answers", "plain", "cause")


def _ask(ask: dict) -> dict:
    """A Needs you comment's ask as BotItemAskSchema keeps it, its words cut to Orca's limits (BOT_ITEM_ASK_LIMITS)."""
    questions = []
    for question in ask.get("questions") or []:
        if not isinstance(question, dict) or not isinstance(question.get("prompt"), str):
            continue
        options = [{"label": option["label"][:150], **({"detail": option["detail"][:500]} if isinstance(option.get("detail"), str) else {})}
                   for option in question.get("options") or [] if isinstance(option, dict) and isinstance(option.get("label"), str)]
        recommended = question.get("recommended")
        questions.append({"prompt": question["prompt"][:500], "options": options[:8],
                          **({"recommended": recommended} if isinstance(recommended, int) and 0 <= recommended < len(options) else {}),
                          **({"multi": True} if question.get("multi") is True else {})})
    return {**({"context": ask["context"][:5000]} if isinstance(ask.get("context"), str) else {}), "questions": questions[:5]}


#: Orca's most images on one comment (AGENT_SESSION_MESSAGE_IMAGE_MAX_COUNT).
COMMENT_IMAGES_MAX = 20


def _images(value) -> list[dict]:
    """A ``commented`` event's images as botItemCommentImages keeps them: path, name and size, each a string, a string
    and a number."""
    if not isinstance(value, list):
        return []
    return [{"path": image["path"][:4096], "name": image["name"][:300], "bytes": image["bytes"]}
            for image in value[:COMMENT_IMAGES_MAX]
            if isinstance(image, dict) and isinstance(image.get("path"), str) and isinstance(image.get("name"), str)
            and isinstance(image.get("bytes"), (int, float)) and not isinstance(image.get("bytes"), bool)]


def _named(value) -> dict | None:
    """A bot as an item names it (its owner, its maker): its id and name."""
    if not isinstance(value, dict) or not isinstance(value.get("botId"), str):
        return None
    return {"botId": value["botId"], "name": _text(value.get("name"), 200) or ""}


def item_view(shown: dict, bot_name: str) -> dict | None:
    """One item as Orca's item view reads it (bots.items.show): its header, fields and Activity, oldest first."""
    item = shown.get("item") if isinstance(shown.get("item"), dict) else None
    if item is None or not isinstance(item.get("uid"), str):
        return None
    chat = item.get("chat") if isinstance(item.get("chat"), dict) else {}
    events = []
    for event in shown.get("events") or []:
        if not isinstance(event, dict) or not isinstance(event.get("id"), str) or not isinstance(event.get("kind"), str):
            continue
        actor = event.get("actor") if isinstance(event.get("actor"), dict) else {}
        data = event.get("data") if isinstance(event.get("data"), dict) else {}
        events.append({
            "id": event["id"], "kind": event["kind"], "at": _ms(event.get("at")) or 0,
            # Who (botItemActorName): the user, Orca, or a bot by its id (this one, its maker, or another agent).
            "actor": {"kind": actor["kind"] if actor.get("kind") in ("owner", "orca") else "bot",
                      **({"botId": actor["botId"]} if isinstance(actor.get("botId"), str) else {})},
            "data": {key: (value[:5000] if isinstance(value, str) else value) for key, value in data.items()
                     if key in ITEM_EVENT_DATA and isinstance(value, (str, int, float, bool))},
            # A Needs you comment's ask (BotItemAsk): its words and decisions, which its card shows in place of the
            # text copy Orca keeps of it.
            **({"ask": _ask(data["ask"])} if isinstance(data.get("ask"), dict) else {}),
            # A comment's images (botItemCommentImages): committed chat attachments on the bot's host, read back
            # through the chat image route; an entry shaped otherwise is dropped, as Orca drops it.
            **({"images": images} if (images := _images(data.get("images"))) else {}),
        })
    wait = item.get("wait") if isinstance(item.get("wait"), dict) else None
    return {
        "uid": item["uid"],
        "number": item.get("number") if isinstance(item.get("number"), int) else None,
        "title": _text(item.get("title"), 300) or "",
        "status": item.get("status") if isinstance(item.get("status"), str) else None,
        "description": _text(item.get("description"), 20000),
        "doneMeans": _text(item.get("doneMeans"), 2000),
        # The Chat row opens it (botItemChatTarget): its own chat while it exists, else the bot's Home Chat.
        "chat": {"home": chat.get("kind") == "home", "title": _text(chat.get("title"), 200),
                 "id": chat.get("id") if isinstance(chat.get("id"), str) else None, "gone": chat.get("gone") is True},
        "createdAt": _ms(item.get("createdAt")) or 0,
        "question": item_question(item.get("question")),
        "owner": _named(item.get("owner")) or {"botId": "", "name": bot_name},
        "madeBy": _named(item.get("madeBy")),
        # Who acts on it (botItemAssignee): the owning bot unless the user took it.
        "assignee": _assignee(item.get("assignee")),
        # Waiting: what it waits on (the status menu's note); a closed item's note (BotItemCloseNote).
        "wait": {"text": _text(wait.get("text"), 500) or "", "at": _ms(wait.get("at")) or 0} if wait else None,
        "closeNote": _text(item.get("closeNote"), 2000),
        "snoozedUntil": _ms(item.get("snoozedUntil")),
        "lastEventId": item.get("lastEventId") if isinstance(item.get("lastEventId"), str) else None,
        "othersLastEventId": item.get("othersLastEventId") if isinstance(item.get("othersLastEventId"), str) else None,
        # The ask the bot waits on now (BotItem.waitingAsk), when Orca names it.
        "waitingAsk": item.get("waitingAsk") if isinstance(item.get("waitingAsk"), str) else None,
        # Up to Orca's 1,000 (BOT_ITEM_LIMITS.links): the chips show the newest, "+N" the rest.
        "links": [link for link in (_link(raw) for raw in (item.get("links") or [])[:1000]) if link],
        "events": events,
    }


def _assignee(raw) -> dict | None:
    if not isinstance(raw, dict):
        return None
    if raw.get("kind") == "owner":
        return {"kind": "owner"}
    if raw.get("kind") == "bot" and isinstance(raw.get("botId"), str):
        return {"kind": "bot", "botId": raw["botId"], "name": _text(raw.get("name"), 200)}
    return None


WORKER_STATES = ("working", "completed", "failed", "stopped", "unknown", "missing")
PR_STATES = ("open", "draft", "merged", "closed")


def _pr(raw) -> dict | None:
    """A link's PR as Orca's cache read it (BotItemPullRequest): shown with its number, state and checks, or server work
    Orca hasn't read."""
    if not isinstance(raw, dict):
        return None
    if raw.get("shown") is False:
        return {"shown": False, "reason": "server"}
    if raw.get("shown") is not True or not isinstance(raw.get("url"), str) or not isinstance(raw.get("number"), int):
        return None
    return {"shown": True, "ref": _text(raw.get("ref"), 300) or "", "number": raw["number"], "url": raw["url"][:2000],
            "state": raw.get("state") if raw.get("state") in PR_STATES else "open",
            "checks": _text(raw.get("checks"), 40), "review": _text(raw.get("review"), 40), "title": _text(raw.get("title"), 300),
            "checkedAt": _ms(raw.get("checkedAt")), "worktreeId": _text(raw.get("worktreeId"), 300)}


def _link(raw) -> dict | None:
    """An item's link as Orca hands it to its views (BotItemLinkView), field for field, for the header's chips
    (bot-item-link-rows.ts): a worker, a PR, a web page or issue, a file, or a wait that wakes the bot. A worker's
    report keeps its subject only."""
    if not isinstance(raw, dict) or not isinstance(raw.get("ref"), str) or raw.get("kind") not in (
            "dispatch", "pr", "url", "file", "automation"):
        return None
    kind, ref = raw["kind"], raw["ref"][:2000]
    if kind == "dispatch":
        report = raw.get("report") if isinstance(raw.get("report"), dict) else None
        out = {"kind": kind, "ref": ref, "latest": _text(raw.get("latest"), 300), "title": _text(raw.get("title"), 300),
               "state": raw.get("state") if raw.get("state") in WORKER_STATES else "unknown",
               "host": _text(raw.get("host"), 300), "startedAt": _ms(raw.get("startedAt")),
               "settledAt": _ms(raw.get("settledAt")),
               "report": {"subject": _text(report.get("subject"), 300) or "", "body": None} if report else None,
               "pr": _pr(raw.get("pr"))}
        if isinstance(raw.get("agent"), str):
            out["agent"] = raw["agent"][:100]
        if raw.get("neverStarted") is True:
            out["neverStarted"] = True
        if isinstance(raw.get("hostEnvironmentId"), str):
            out["hostEnvironmentId"] = raw["hostEnvironmentId"][:300]
        return out
    if kind == "pr":
        return {"kind": kind, "ref": ref, "pr": _pr(raw.get("pr"))}
    if kind == "url":
        issue = raw.get("issue") if isinstance(raw.get("issue"), dict) else None
        return {"kind": kind, "ref": ref, **({"issue": {
            "title": _text(issue.get("title"), 300) or "",
            "state": issue.get("state") if issue.get("state") in ("open", "closed") else "open"}} if issue else {})}
    if kind == "file":
        return {"kind": kind, "ref": ref}
    on = [{"source": t["source"][:100], "event": t["event"][:100],
           **({"subject": t["subject"][:300]} if isinstance(t.get("subject"), str) else {})}
          for t in (raw.get("on") or [])[:20] if isinstance(t, dict) and isinstance(t.get("source"), str)
          and isinstance(t.get("event"), str)] if isinstance(raw.get("on"), list) else None
    wakes = _ms(raw.get("wakesAt"))
    return {"kind": kind, "ref": ref, "name": _text(raw.get("name"), 200), "active": raw.get("active") is True,
            **({"on": on} if on is not None else {}), **({"wakesAt": wakes} if wakes is not None else {})}


async def read_item(call, bot_id: str, uid: str) -> dict | None:
    """One of the bot's items (bots.items.show with the bot named), or None when Orca has no such item of this bot."""
    asked = {"item": uid, "botId": bot_id}
    shown = await call("bots.items.show", asked)
    shown = shown if isinstance(shown, dict) else {}
    # Orca answers 50 events at a time, oldest first (BOT_ITEM_LIMITS.eventsPage): the newest comment and the open
    # question of a busy item are on its last page.
    events, after = list(shown.get("events") or []), shown.get("nextCursor")
    while isinstance(after, str) and after:
        more = await call("bots.items.show", {**asked, "after": after})
        events += more.get("events") or []
        after = more.get("nextCursor") if more.get("nextCursor") != after else None
    view = item_view({**shown, "events": events}, "")
    if view is None or view["owner"]["botId"] != bot_id:
        return None
    # The Assignee menu's choices (BotItemAssigneeRow): the user's bots, each named, paused ones marked.
    try:
        listing = await call("bots.list", {})
    except Exception:  # noqa: BLE001 - without the list the menu offers the user and this bot
        listing = {}
    view["bots"] = [{"id": b["id"], "name": _text(b.get("name"), 200) or "Bot", "paused": b.get("paused") is True}
                    for b in (listing.get("bots") or []) if isinstance(b, dict) and isinstance(b.get("id"), str)]
    return view


def items_view(listing: dict, now_ms: int) -> dict:
    """The Home tab's items, grouped in Orca's order, and the needs-you count its tab shows."""
    groups: dict[str, list[dict]] = {group: [] for group in ITEM_GROUPS}
    for item in listing.get("items") or []:
        if not isinstance(item, dict):
            continue
        groups[item_group(item, now_ms)].append({
            "uid": str(item.get("uid") or item.get("id") or ""),
            # The newest event by anyone but the owner that this view shows: Orca's snooze names it (BotItemsOwnerSnooze).
            "othersLastEventId": item.get("othersLastEventId") if isinstance(item.get("othersLastEventId"), str) else None,
            "number": item.get("number") if isinstance(item.get("number"), int) else None,
            "title": str(item.get("title") or item.get("text") or "")[:300],
            "status": item.get("status"),
            "updatedAt": _ms(item.get("updatedAt")) or 0,
            # Needs you's question, which the row's hover card shows (BotItemRow) and its view answers.
            "question": item_question(item.get("question")) if item.get("status") == "needs_you" else None,
        })
    for rows in groups.values():
        rows.sort(key=lambda row: -row["updatedAt"])
    return {
        "groups": [{"id": group, "title": ITEM_GROUP_TITLES[group], "folded": group in ITEM_GROUPS_FOLDED,
                    "items": groups[group]} for group in ITEM_GROUPS if groups[group]],
        "count": sum(len(rows) for rows in groups.values()),
        "needsYou": len(groups["needs_you"]),
    }


def _next_tidy(now_ms: int) -> int:
    at = datetime.fromtimestamp(now_ms / 1000).replace(hour=TIDY_FROM_HOUR, minute=0, second=0, microsecond=0)
    if at.timestamp() * 1000 <= now_ms:
        at += timedelta(days=1)
    return int(at.timestamp() * 1000)


#: An automation started only by events stores this schedule start, Jan 1 9999 UTC (EVENT_ONLY_SCHEDULE.dtstart).
EVENT_ONLY_DTSTART = 253370764800000


def _scheduled(automation: dict) -> bool:
    """hasAutomationSchedule: a schedule of its own (its row's CalendarClock), not only events (its Zap)."""
    start = automation.get("dtstart")
    return isinstance(start, (int, float)) and not isinstance(start, bool) and start < EVENT_ONLY_DTSTART


def automation_rows(bot: dict, activity: dict, tidy: dict | None, now_ms: int) -> list[dict]:
    """The Automations card (botUpcomingRows, botAutomationCardRows, rankAutomationCardRows): Tidy memory, Look around,
    the bot's automations and its waits; failed first, then running, then soonest next, paused last."""
    agent = bot.get("agent") if isinstance(bot.get("agent"), str) else ""
    rows: list[dict] = []
    setting = (tidy or {}).get("setting") if isinstance((tidy or {}).get("setting"), dict) else {}
    tidy_on = setting.get("on", (bot.get("tidyUp") or {}).get("on", True)) is not False
    every = setting.get("every") or (bot.get("tidyUp") or {}).get("every") or "night"
    rows.append({"kind": "tidy-up", "name": "Tidy memory", "on": tidy_on, "running": (tidy or {}).get("running") is True,
                 "failed": False, "nextAt": _next_tidy(now_ms) if every == "night" else None, "exact": False})
    if agent in LOOK_AROUND_AGENTS:
        state = ((activity.get("upNext") or {}).get("state") or {}) if isinstance(activity.get("upNext"), dict) else {}
        look = bot.get("lookAround") if isinstance(bot.get("lookAround"), dict) else {}
        running = state.get("running") is True
        on = look.get("on", True) is not False
        next_at = _ms(state.get("nextAt"))
        rows.append({"kind": "look-around", "name": "Look around", "on": on, "running": running,
                     "failed": on and not running and bool(state.get("error")),
                     "nextAt": None if running else now_ms if state.get("dueNow") else
                     (next_at if next_at and next_at > now_ms else None), "exact": True})
    in_progress = {row.get("automationId") for row in activity.get("inProgress") or [] if isinstance(row, dict)}
    automations = [row for row in activity.get("automations") or [] if isinstance(row, dict)]
    automations.sort(key=lambda row: _ms((row.get("automation") or {}).get("createdAt")) or 0)
    for row in automations:
        automation = row.get("automation") if isinstance(row.get("automation"), dict) else {}
        next_at = _ms(automation.get("nextRunAt"))
        rows.append({"kind": "automation", "id": automation.get("id"), "name": str(automation.get("name") or "Automation"),
                     "on": automation.get("enabled") is not False, "running": automation.get("id") in in_progress,
                     "failed": row.get("failing") is True,
                     "nextAt": next_at if next_at and next_at > now_ms else None, "exact": True,
                     "scheduled": _scheduled(automation)})
    for row in activity.get("waits") or []:
        automation = (row or {}).get("automation") if isinstance((row or {}).get("automation"), dict) else {}
        by = _ms((automation.get("once") or {}).get("by")) if isinstance(automation.get("once"), dict) else None
        rows.append({"kind": "wait", "name": str(automation.get("name") or "Waiting"), "on": True, "running": False,
                     "failed": False, "nextAt": by if by and by > now_ms else None, "exact": True,
                     # The item's wait chip finds its card here (ItemAutomationChip: useItemAutomation), by the
                     # automation's id; its deadline, if it has one (waitRowDetail).
                     **({"waitId": automation["id"]} if isinstance(automation.get("id"), str) else {}),
                     "until": by})

    def rank(row: dict) -> int:
        return 0 if row["failed"] else 1 if row["running"] else 4 if not row["on"] else 2 if row["nextAt"] else 3

    ordered = [row for _, row in sorted(enumerate(rows), key=lambda pair: (
        rank(pair[1]), pair[1]["nextAt"] or float("inf"), pair[0]))]
    listed = [row for row in ordered if row["kind"] == "automation"]
    kept = {id(row) for row in listed[:AUTOMATION_CARD_CAP]}
    shown = [row for row in ordered if row["kind"] != "automation" or id(row) in kept]
    for row in shown:
        row["time"] = row_time(row["nextAt"], now_ms) if row["nextAt"] and row["exact"] and row["on"] else None
    return shown


def quiet_line(rows: list[dict], now_ms: int) -> str:
    """botQuietLine: "Running <name>", else "Idle · next <when> · <name>" for the soonest next run, else "Idle"."""
    running = next((row for row in rows if row["running"]), None)
    if running:
        return f"Running {running['name']}"
    upcoming = [row for row in rows if row["on"] and row["nextAt"]]
    if not upcoming:
        return "Idle"
    soonest = min(upcoming, key=lambda row: row["nextAt"])
    return f"Idle · next {when(soonest['nextAt'], now_ms)} · {soonest['name']}"


def connectors_view(bot: dict, tools: dict | None) -> list[dict]:
    """The bot's connectors, one row per workspace, org or app (BotConnectorsSection's entries, as named)."""
    rows: list[dict] = []
    for team in (bot.get("slackApps") or ([bot["slack"]] if isinstance(bot.get("slack"), dict) else [])):
        if isinstance(team, dict):
            rows.append({"kind": "slack", "title": str(team.get("teamName") or team.get("teamId") or "Slack")})
    if isinstance(bot.get("linear"), dict):
        rows.append({"kind": "linear", "title": str(bot["linear"].get("orgName") or bot["linear"].get("org") or "Linear")})
    if isinstance(bot.get("github"), dict):
        rows.append({"kind": "github", "title": str(bot["github"].get("account") or bot["github"].get("login") or "GitHub")})
    for server in bot.get("discordServers") or []:
        if isinstance(server, dict):
            rows.append({"kind": "discord", "title": str(server.get("name") or server.get("guildName") or "Discord")})
    if bot.get("google"):
        rows.append({"kind": "google", "title": "Google"})
    for app in (tools or {}).get("own") or []:
        if isinstance(app, dict):
            rows.append({"kind": "app", "title": str(app.get("name") or app.get("title") or app.get("id") or "App")})
    return rows


def up_next_view(activity: dict) -> dict | None:
    """Up next (BotUpNextSection): Look around's suggestions, newest first, and whether any came since the owner saw."""
    up = activity.get("upNext") if isinstance(activity.get("upNext"), dict) else None
    if up is None:
        return None
    state = up.get("state") if isinstance(up.get("state"), dict) else {}
    seen = _ms(state.get("seenAt")) or 0
    items = [{"id": row["id"], "title": str(row.get("title") or ""), "why": str(row.get("why") or ""),
              "new": (_ms(row.get("createdAt")) or 0) > seen}
             for row in up.get("items") or [] if isinstance(row, dict) and isinstance(row.get("id"), str)]
    items.sort(key=lambda row: not row["new"])
    return {"items": items, "running": state.get("running") is True, "newCount": sum(1 for row in items if row["new"])}


async def read_page(call, bot_id: str, *, now_ms: int | None = None, line: str | None = None) -> dict | None:
    """One bot's page. ``call(method, params)`` answers Orca's result or raises; a part Orca can't give is left empty,
    so the page still shows the rest. ``None`` for a bot Orca doesn't list."""
    now_ms = int(time.time() * 1000) if now_ms is None else now_ms
    listing = await call("bots.list", {})
    bot = next((b for b in listing.get("bots") or [] if isinstance(b, dict) and b.get("id") == bot_id), None)
    if bot is None:
        return None
    name = str(bot.get("name") or "Bot")

    async def part(method: str, params: dict) -> dict:
        try:
            result = await call(method, params)
        except Exception:  # noqa: BLE001 - one part's failure leaves that part empty
            return {}
        return result if isinstance(result, dict) else {}

    tree = await part("bots.chatTree", {"botId": bot_id})
    activity = (await part("bots.activity", {"botId": bot_id})).get("activity") or {}
    items = items_view(await part("bots.items.list", {"botId": bot_id}), now_ms)
    # The user's seen mark (Bot.itemsSeen, the owner's): a row whose others' newest event is past it has Orca's dot.
    seen = bot.get("itemsSeen")
    items["seenEventId"] = f"e{seen}" if isinstance(seen, int) and not isinstance(seen, bool) and seen > 0 else "e0"
    tidy = (await part("bots.tidyUp.get", {"botId": bot_id})).get("tidyUp")
    tools = await part("bots.tools.list", {"botId": bot_id})
    choices = await part("bots.agentChoices", {"botId": bot_id})
    rows = automation_rows(bot, activity if isinstance(activity, dict) else {}, tidy if isinstance(tidy, dict) else None,
                           now_ms)
    connectors = connectors_view(bot, tools)
    counts = listing.get("needsYou") if isinstance(listing.get("needsYou"), dict) else {}
    needs_you = counts.get(bot_id) if isinstance(counts.get(bot_id), int) else items["needsYou"]
    return {
        "bot": {"id": bot_id, "name": name, "agent": bot.get("agent") if isinstance(bot.get("agent"), str) else None,
                "paused": bot.get("paused") is True, "homeChat": bot.get("chatSessionId"),
                "folderWorkspaceId": bot.get("folderWorkspaceId")},
        "line": line or quiet_line(rows, now_ms),
        "needsYou": needs_you,
        "items": items,
        "automations": rows,
        "connectors": connectors,
        "connectorsNeedingOwner": 0,
        "emptyConnectorLogos": list(EMPTY_CONNECTOR_LOGOS),
        "chats": await with_places(part, chats_view(tree, name)),
        "upNext": up_next_view(activity if isinstance(activity, dict) else {}),
        "agents": new_chat_agents(choices, bot.get("agent") if isinstance(bot.get("agent"), str) else None),
        "readAt": now_ms,
    }


def new_chat_agents(choices: dict, own: str | None) -> list[str]:
    """The + menu's side chats (bots.agentChoices' newChatAgents): the bot's own agent first, then Orca's order."""
    rows = choices.get("newChatAgents") if isinstance(choices.get("newChatAgents"), list) else [
        {"agent": agent} for agent in choices.get("agents") or []]
    agents = [str(row["agent"]) for row in rows if isinstance(row, dict) and isinstance(row.get("agent"), str)
              and not row.get("unavailable")]
    return ([own] if own in agents else []) + [agent for agent in agents if agent != own]


def history_view(sessions: list[dict], open_ids: set[str], allowed: set[str] | None = None) -> list[dict]:
    """Orca's Agent Session History rows (the AI Vault's indexed sessions): each chat's title, where it ran (the
    folder's last two parts, "bots/scout"), its agent, its message count, when it was last updated, and its last
    messages, newest first."""
    rows = []
    for entry in sessions:
        ref = entry.get("structuredSession") if isinstance(entry.get("structuredSession"), dict) else {}
        session_id, workspace = str(ref.get("sessionId") or ""), str(ref.get("workspaceId") or "")
        if not session_id or (allowed is not None and session_id not in allowed):
            continue
        cwd = str(entry.get("cwd") or "").replace("\\", "/").rstrip("/")
        place = "/".join(cwd.split("/")[-2:]) if cwd else workspace
        messages = [{"role": m.get("role"), "text": str(m.get("text") or "")[:600]}
                    for m in entry.get("previewMessages") or [] if isinstance(m, dict) and m.get("role") in ("user", "assistant")]
        updated = entry.get("modifiedAt") or entry.get("updatedAt")
        try:
            updated_ms = int(datetime.fromisoformat(str(updated).replace("Z", "+00:00")).timestamp() * 1000)
        except ValueError:
            updated_ms = 0
        rows.append({"sessionId": session_id, "workspaceId": workspace, "place": place,
                     "title": str(entry.get("title") or session_id)[:200],
                     "agent": entry.get("agent") if isinstance(entry.get("agent"), str) else "",
                     "messageCount": entry.get("messageCount") if isinstance(entry.get("messageCount"), int) else None,
                     "updatedAt": updated_ms, "open": session_id in open_ids, "messages": messages[-6:]})
    rows.sort(key=lambda row: -row["updatedAt"])
    return rows


def tab_closed_ids(tree: dict) -> set[str]:
    """Chats Orca keeps open whose tab is closed: off the sidebar, in Chats, a tab again with one click."""
    return {chat["chatId"] for chat in tree.get("chats") or []
            if isinstance(chat, dict) and isinstance(chat.get("chatId"), str) and chat.get("closed") is not True}


__all__ = ["AUTOMATION_CARD_CAP", "ITEM_GROUPS", "automation_rows", "chat_line", "chats_view", "clock",
           "connectors_view", "item_group", "items_view", "quiet_line", "read_page", "row_time", "tab_closed_ids",
           "when"]
