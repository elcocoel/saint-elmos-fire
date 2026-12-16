"""Orca 1.4.301's Bots in Fire's tree: each bot listed with its picture, name and status line, its Home Chat first.

A bot (``bots.list``) lives in a folder workspace of Orca's hidden Bots project group (``folderWorkspaceId``); its Home
Chat is ``chatSessionId`` and its side chats are the other chats in that folder. The workspace reader marks such a
folder hidden in Orca (workspace_sidebar.py); ``place_bots`` takes it out of its project and lists it under the bot in
a Bots group, where Orca's own window lists it.

Ported from Orca 1.4.301 (MIT, Copyright (c) 2026 Lovecast Inc.; THIRD-PARTY-NOTICES.md): the row's second line
(``shared/bots/bot-row-line.ts``, ``selectBotRowLine`` and ``botRowLineText``), its status dot
(``shared/bots/bot-row-status.ts``), the bots' order (``sortBotsBySidebarOrder`` in ``shared/bots/bot-homes.ts``, and
the Bot options' sort and Hide paused in ``shared/bots/bot-sidebar-view.ts``), the mascot tile and its dark-color rim (``shared/bot-avatar.ts``,
``shared/bots/bot-avatar-color.ts``). What a chat says is its verdict ("Failed") or its last reply, from Orca's live
status record (``lastAssistantMessage``), as ``compactAgentStatusLine`` ends; Orca's tool previews and attention words
are not read yet, so a chat that is working says "Replying" and one stopped on the owner "Needs you". A paired
server's permission prompt is not said yet either.
"""
from __future__ import annotations

import re
import time
from datetime import datetime

from fire_engine.orca_bot_page import tab_closed_ids

#: Orca's mascots (shared/bot-avatar.ts BOT_MASCOT_IDS); ids are never renamed, since bots store them.
MASCOT_IDS = frozenset({"A1", "B1", "D1", "E1", "F1", "G1", "H1", "H2", "I1", "J1", "K2", "L2", "M1", "N1", "O1",
                        "P3", "Q1", "R3", "S2", "T1"})
#: The mascots' own sky blue, shown when a bot has no color.
DEFAULT_COLOR = "#b3dbf4"
#: The group's id in the tree's projects: never a repo's or a project group's (those are ``repo:…``/``group:…``).
BOTS_PROJECT = "bots"
#: A bot id as Orca makes it (a UUID); anything else is not passed on to a deep link.
BOT_ID = re.compile(r"^[A-Za-z0-9-]{1,128}$")
_COLOR = re.compile(r"^#[0-9a-fA-F]{6}$")
_LIVE = ("working", "blocked", "waiting")


def _channel(hex_pair: str) -> float:
    c = int(hex_pair, 16) / 255
    return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4


def is_dark(color: str) -> bool:
    """Dark enough that a dark mascot would sink into it, so the mascot gets a light rim (isDarkBotAvatarColor)."""
    r, g, b = (_channel(color[i:i + 2]) for i in (1, 3, 5))
    return 0.2126 * r + 0.7152 * g + 0.0722 * b < 0.18


def avatar_view(bot: dict) -> dict:
    """The bot's picture as the panel draws it: a mascot on its color's tile (with a rim on a dark one), an upload
    read through bots.avatar.read, else an emoji or the name's initial on the tile."""
    raw = bot.get("avatarColor")
    color = raw.lower() if isinstance(raw, str) and _COLOR.match(raw) else DEFAULT_COLOR
    avatar = bot.get("avatar") if isinstance(bot.get("avatar"), str) else ""
    view: dict = {"color": color}
    if avatar.startswith("mascot:") and avatar[7:] in MASCOT_IDS:
        view.update(kind="mascot", mascot=avatar[7:], rim=is_dark(color))
    elif avatar.startswith("upload:") and len(avatar) > 7:
        view.update(kind="upload", version=avatar[7:])
    elif avatar and not avatar.startswith(("mascot:", "upload:")):
        view.update(kind="emoji", emoji=avatar[:16])
    else:
        view.update(kind="initial")
    return view


def _newest(chats: list[dict]) -> dict | None:
    return max(chats, key=lambda c: c.get("lastActiveAt") or 0, default=None)


def _wait_time(by_ms: int, now_ms: int) -> str:
    """A wait's deadline as Orca says it (botWaitTimeFormat): "2:14 AM" today, "Fri 5 PM" within the week, "Nov 14,
    5 PM" further; minutes only off the hour."""
    at, now = datetime.fromtimestamp(by_ms / 1000), datetime.fromtimestamp(now_ms / 1000)
    hour = str(at.hour % 12 or 12)
    clock = f"{hour}:{at.minute:02d}" + (f":{at.second:02d}" if at.second else "") if at.minute or at.second else hour
    clock += " AM" if at.hour < 12 else " PM"
    if at.date() == now.date():
        return clock
    if abs(by_ms - now_ms) < 6 * 86_400_000:
        return f"{at.strftime('%a')} {clock}"
    return f"{at.strftime('%b')} {at.day}, {clock}"


def said(chat: dict, live: dict | None) -> str | None:
    """What a quiet chat says on its bot's row: its failure, else its last reply's first line, else nothing."""
    if chat.get("state") == "done" and chat.get("outcome") == "failure":
        return "Failed"
    text = (live or {}).get("lastAssistantMessage")
    line = next((part.strip() for part in text.splitlines() if part.strip()), "") if isinstance(text, str) else ""
    return line[:200] or None


def row_line(bot: dict, chats: list[dict], *, needs_you: int = 0, waits: list | None = None,
             statuses: dict | None = None, now_ms: int | None = None) -> str | None:
    """The row's second line (selectBotRowLine, read from Fire's chat rows and Orca's live status records): paused;
    else a chat of its stopped on the owner, else its Needs you items; else a chat of its working; else what its newest
    chat said; else what it waits for. ``None`` when nothing says anything. A side chat is named before what it says,
    as Orca names it."""
    now_ms = int(time.time() * 1000) if now_ms is None else now_ms
    statuses = statuses or {}
    if bot.get("paused") is True:
        return "Paused"
    home = bot.get("chatSessionId")

    def place(chat: dict) -> str | None:
        return None if chat.get("sessionId") == home else str(chat.get("title") or "") or None

    asking = _newest([c for c in chats if c.get("state") in ("blocked", "waiting")])
    if asking is not None:
        where = place(asking)
        return f"{where} · Needs you" if where else "Needs you"
    if needs_you > 0:
        return "1 needs you" if needs_you == 1 else f"{needs_you} need you"
    working = _newest([c for c in chats if c.get("state") == "working"])
    if working is not None:
        where = place(working)
        return f"Replying in {where}" if where else "Replying"
    spoken = [(c, text) for c in chats if (text := said(c, statuses.get(str(c.get("sessionId") or ""))))]
    if spoken:
        last, text = max(spoken, key=lambda pair: pair[0].get("lastActiveAt") or 0)
        where = place(last)
        return f"{where} · {text}" if where else text
    pending = [w for w in waits or [] if isinstance(w, dict) and isinstance(w.get("label"), str)
               and (not isinstance(w.get("by"), (int, float)) or w["by"] > now_ms)]
    if len(pending) > 1:
        return f"Waiting on {len(pending)} events"
    if pending:
        wait = pending[0]
        if isinstance(wait.get("by"), (int, float)):
            return f"Waiting for {wait['label']} · until {_wait_time(int(wait['by']), now_ms)}"
        return f"Waiting for {wait['label']}"
    return None


def row_status(bot: dict, chats: list[dict]) -> str:
    """The row's dot (foldBotStatus): needs you, working, available or paused."""
    states = {c.get("state") for c in chats}
    if states & {"blocked", "waiting"}:
        return "permission"
    if "working" in states:
        return "working"
    return "inactive" if bot.get("paused") is True else "active"


def _num(value) -> float:
    return value if isinstance(value, (int, float)) and not isinstance(value, bool) else float("-inf")


def sidebar_order(bots: list[dict]) -> list[dict]:
    """Orca's Manual order (sortBotsBySidebarOrder): bots no drag placed first, newest first, then the placed ones in
    their saved order."""
    indexed = list(enumerate(bots))
    indexed.sort(key=lambda pair: (_num(pair[1].get("sidebarOrder")), -_num(pair[1].get("createdAt")), pair[0]))
    return [bot for _, bot in indexed]


def arranged(bots: list[dict], view: dict | None, newest: dict[str, float]) -> list[dict]:
    """The Bot options this host keeps (botSidebarView): Hide paused bots, then Manual, Name or, for Recent and Agent
    Activity, most recent activity first (Fire does not rank Agent Activity's signals yet)."""
    view = view if isinstance(view, dict) else {}
    shown = [b for b in sidebar_order(bots) if not (view.get("hidePausedBots") is True and b.get("paused") is True)]
    sort = view.get("sortBy")
    if sort == "name":
        return sorted(shown, key=lambda b: str(b.get("name") or "").casefold())
    if sort in ("recent", "smart"):
        return sorted(shown, key=lambda b: -newest.get(b["id"], 0))
    return shown


def _empty_home(key: str, name: str) -> dict:
    """A bot whose home holds no open chat yet: listed all the same, so its + starts one."""
    return {"id": key, "name": name, "status": None, "lastActivityAt": None, "unread": False, "pinned": False,
            "unregistered": False, "chats": [], "closed": [], "children": [], "kind": "folder"}


def _take(projects: list[dict], key: str) -> dict | None:
    for project in projects:
        for index, workspace in enumerate(project.get("workspaces") or []):
            if workspace.get("id") == key:
                return project["workspaces"].pop(index)
    return None


def _clear_hidden(node: dict) -> None:
    node.pop("hiddenInOrca", None)
    for chat in [*node.get("chats", []), *node.get("hidden", [])]:
        chat.pop("hiddenInOrca", None)


def place_bots(tree: dict, listing: dict, *, statuses: dict | None = None, now_ms: int | None = None,
               chat_trees: dict[str, dict] | None = None) -> None:
    """Move each bot's home out of its project into the Bots group, first among the projects; the bot's facts ride on
    its workspace as ``bot``. Its Home Chat comes first, then its side chats, newest first. A project left empty is
    dropped. Bots come in the order Orca's sidebar shows them (its Bot options); a paused bot it hides is left where
    it was (hidden in Orca)."""
    bots = [b for b in listing.get("bots") or [] if isinstance(b, dict) and isinstance(b.get("id"), str)
            and isinstance(b.get("folderWorkspaceId"), str) and b["folderWorkspaceId"]]
    if not bots:
        return
    projects: list[dict] = tree.setdefault("projects", [])
    newest = {}
    for bot in bots:
        node = next((w for p in projects for w in p.get("workspaces") or [] if w.get("id") == "folder:" + bot["folderWorkspaceId"]), None)
        newest[bot["id"]] = max((c.get("lastActiveAt") or 0 for c in (node or {}).get("chats") or []), default=0)
    bots = arranged(bots, listing.get("botSidebarView"), newest)
    needs_you = listing.get("needsYou") if isinstance(listing.get("needsYou"), dict) else {}
    waits = listing.get("waits") if isinstance(listing.get("waits"), dict) else {}
    homes = []
    for bot in bots:
        key = "folder:" + bot["folderWorkspaceId"]
        name = str(bot.get("name") or "Bot")
        node = _take(projects, key) or _empty_home(key, name)
        _clear_hidden(node)
        # Closed is Orca's word for it (bots.chatTree's ``closed``): a side chat whose tab closed (a finished one Orca
        # closes itself) is still open, so it leaves the sidebar and lives in the page's Chats, not under "closed".
        bot_tree = (chat_trees or {}).get(bot["id"])
        if isinstance(bot_tree, dict):
            still_open = tab_closed_ids(bot_tree)
            node["closed"] = [c for c in node.get("closed") or [] if c.get("sessionId") not in still_open]
        node["name"] = name
        node["keep"] = True
        home = bot.get("chatSessionId")
        chats = node.get("chats") or []
        for index, chat in enumerate(chats):
            chat["tabIndex"] = index  # Orca's tab order, which the bot's pane keeps (the panel sorts its own way)
        chats.sort(key=lambda c: (c.get("sessionId") != home, -(c.get("lastActiveAt") or 0)))
        for chat in chats:
            if chat.get("sessionId") == home:
                chat["botHome"] = True
                chat["title"] = "Home Chat"  # as Orca's own sidebar names it, whatever its tab says ("Home")
        count = needs_you.get(bot["id"])
        node["bot"] = {
            "id": bot["id"],
            "name": name,
            "agent": bot.get("agent") if isinstance(bot.get("agent"), str) else None,
            "paused": bot.get("paused") is True,
            "homeChat": home if isinstance(home, str) else None,
            "folder": bot.get("folder") if isinstance(bot.get("folder"), str) else None,
            "avatar": avatar_view(bot),
            "status": row_status(bot, chats),
            "line": row_line(bot, chats, needs_you=count if isinstance(count, int) else 0,
                             waits=waits.get(bot["id"]) if isinstance(waits.get(bot["id"]), list) else None,
                             statuses=statuses, now_ms=now_ms),
        }
        homes.append(node)
    projects[:] = [p for p in projects if p.get("workspaces")]
    newest = max((c.get("lastActiveAt") or 0 for node in homes for c in node.get("chats") or []), default=0)
    projects.insert(0, {"id": BOTS_PROJECT, "name": "Bots", "workspaces": homes, "lastActiveAt": newest})


__all__ = ["BOTS_PROJECT", "BOT_ID", "DEFAULT_COLOR", "MASCOT_IDS", "avatar_view", "is_dark", "place_bots",
           "row_line", "row_status", "said", "sidebar_order"]
