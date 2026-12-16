"""A bot's page as Orca 1.4.301 draws its right sidebar (Home, Connectors, Chats), and which of its chats are closed:
Orca's word (bots.chatTree), so a side chat whose tab closed stays open and never shows as closed."""
from __future__ import annotations

from datetime import datetime

import pytest
from fastapi.testclient import TestClient

from conftest import FakeResources
from fire_engine.app import create_app
from fire_engine.chat_lifecycle import ChatLifecycle
from fire_engine.lane import ChatLane
from fire_engine.orca_bot_page import (automation_rows, chat_line, chats_view, history_view, item_view, items_view,
                                       link_dispatches, new_chat_agents, quiet_line, read_item, read_page, row_time, when,
                                       with_link_chats, with_worker_chats)
from fire_engine.orca_bots import place_bots
from fire_engine.orca_chat import OrcaChat

BASE = "http://127.0.0.1:8848"
ORIGIN = {"Origin": BASE}
SCOUT = "234cc1e7-66b9-4caf-baa3-fe9e8f081331"
HOME, SIDE, AWAY, ENDED = "home-scout", "side-open", "side-tab-closed", "side-ended"
NOW = int(datetime(2026, 12, 10, 15, 0).timestamp() * 1000)
EIGHT_PM = int(datetime(2026, 12, 10, 20, 0).timestamp() * 1000)
BOT = {"id": SCOUT, "name": "Scout", "agent": "codex", "chatSessionId": HOME, "folderWorkspaceId": "f-scout",
       "avatar": "mascot:D1"}


def tree_chat(chat_id, origin="side", *, closed=False, tab=True, at=NOW - 60_000, live="idle", preview=None, **extra):
    return {"chatId": chat_id, "title": "Home Chat" if origin == "home" else f"Chat {chat_id}", "origin": origin,
            "live": live, "lastActiveAt": at, "closed": closed, "tab": tab, "preview": preview, "running": [],
            "runningTotal": 0, "finished": [], "finishedTotal": 0, **extra}


CHAT_TREE = {"chats": [
    tree_chat(HOME, "home", preview="Here is a short answer."),
    tree_chat(SIDE, at=NOW - 30_000),
    tree_chat(AWAY, tab=False, at=NOW - 120_000, preview="Draft ready."),
    tree_chat(ENDED, closed=True, tab=False, at=NOW - 600_000, closedAt=NOW - 500_000, preview="Getting set up"),
]}


def test_the_chats_tab_lists_going_chats_first_then_newest_with_orcas_lines():
    tree = {"chats": [*CHAT_TREE["chats"], tree_chat("busy", live="replying", at=NOW - 900_000)]}
    rows = chats_view(tree, "Scout")
    assert [row["id"] for row in rows] == ["busy", SIDE, HOME, AWAY, ENDED]
    by = {row["id"]: row for row in rows}
    assert by[HOME]["title"] == "Home Chat" and by[HOME]["home"] is True
    assert by[AWAY]["closed"] is False and by[AWAY]["tab"] is False  # a closed tab is not a closed chat
    assert by[ENDED]["closed"] is True and by[ENDED]["line"].startswith("closed Dec 10 · Getting set up"[:10])
    assert by[SIDE]["line"] == "No messages yet"
    assert chat_line({"origin": "home", "live": "idle"}, "Scout") == "Say hi to Scout"


def test_a_tab_closed_side_chat_leaves_the_closed_fold_and_an_ended_one_stays():
    node = {"id": "folder:f-scout", "name": "scout", "chats": [{"sessionId": HOME, "lastActiveAt": NOW}],
            "closed": [{"sessionId": AWAY, "title": "Draft"}, {"sessionId": ENDED, "title": "Claude Chat"}]}
    tree = {"projects": [{"id": "group:hidden", "name": "Bots", "workspaces": [node]}]}
    place_bots(tree, {"bots": [BOT]}, now_ms=NOW, chat_trees={SCOUT: CHAT_TREE})
    home = tree["projects"][0]["workspaces"][0]
    assert [c["sessionId"] for c in home["closed"]] == [ENDED]


def test_without_orcas_chat_tree_the_closed_fold_is_left_as_it_was():
    node = {"id": "folder:f-scout", "name": "scout", "chats": [], "closed": [{"sessionId": AWAY}]}
    tree = {"projects": [{"id": "group:hidden", "name": "Bots", "workspaces": [node]}]}
    place_bots(tree, {"bots": [BOT]}, now_ms=NOW)
    assert [c["sessionId"] for c in tree["projects"][0]["workspaces"][0]["closed"]] == [AWAY]


def test_items_group_in_orcas_order_and_count_needs_you():
    view = items_view({"items": [
        {"uid": "1", "title": "Ship notes", "status": "working", "updatedAt": 3},
        {"uid": "2", "title": "Pick a date", "status": "needs_you", "updatedAt": 2},
        {"uid": "3", "title": "Old", "status": "done", "updatedAt": 1},
        {"uid": "4", "title": "Later", "status": "waiting", "snoozedUntil": NOW + 1000, "updatedAt": 1},
    ]}, NOW)
    assert [g["id"] for g in view["groups"]] == ["needs_you", "working", "snoozed", "closed"]
    assert [g["title"] for g in view["groups"]] == ["Needs you", "In progress", "Snoozed", "Closed"]
    assert view["needsYou"] == 1 and view["count"] == 4
    assert {g["id"]: g["folded"] for g in view["groups"]} == {"needs_you": False, "working": False, "snoozed": True,
                                                              "closed": True}


def test_the_automations_card_ranks_look_around_before_tidy_memory_and_says_the_next_run():
    activity = {"upNext": {"state": {"running": False, "nextAt": EIGHT_PM}}, "automations": [], "waits": []}
    rows = automation_rows(BOT, activity, {"setting": {"on": True, "every": "night"}}, NOW)
    assert [(r["name"], r["time"]) for r in rows] == [("Look around", "8 PM"), ("Tidy memory", None)]
    assert quiet_line(rows, NOW) == "Idle · next 8:00 PM · Look around"
    claude_free = automation_rows({**BOT, "agent": "gemini"}, activity, None, NOW)
    assert [r["name"] for r in claude_free] == ["Tidy memory"]  # Look around runs only for Claude Code and Codex
    assert quiet_line([{**rows[0], "running": True}], NOW) == "Running Look around"
    assert quiet_line([], NOW) == "Idle"


def test_times_are_said_as_orca_says_them():
    assert row_time(EIGHT_PM, NOW) == "8 PM"
    assert when(EIGHT_PM + 86_400_000 - 17 * 3_600_000, NOW) == "tomorrow 3:00 AM"
    assert row_time(int(datetime(2026, 12, 11, 8, 30).timestamp() * 1000), NOW) == "Fri, 8:30 AM"


QUESTION = {"eventId": "e5", "text": "Two buyers asked.\n\nLowest price?\n   - 200\n   - 250 (recommended): firm",
            "gist": "Two buyers asked.", "decisions": [{"question": "Lowest price?", "replies": [
                {"label": "200", "recommended": False}, {"label": "250", "detail": "firm", "recommended": True}]}]}
SHOWN = {"item": {"uid": "item-2", "number": 2, "owner": {"botId": SCOUT, "name": "Scout"}, "title": "Price the sofa",
                  "description": "Two offers.", "doneMeans": None, "status": "needs_you", "chat": {"kind": "home", "title": "Home"},
                  "question": QUESTION, "lastEventId": "e6", "createdAt": NOW, "links": [], "secret": "never"},
         "events": [
             {"id": "e4", "kind": "made", "actor": {"kind": "bot", "botId": SCOUT}, "data": {"title": "Price the sofa", "status": "planned"}, "at": NOW},
             {"id": "e5", "kind": "commented", "actor": {"kind": "bot", "botId": SCOUT},
              "data": {"text": QUESTION["text"], "images": ["/a/path.png"], "ask": {"context": "Two buyers asked.", "questions": [
                  {"prompt": "Lowest price?", "options": [{"label": "200"}, {"label": "250", "detail": "firm"}], "recommended": 1, "extra": 1}]}},
              "at": NOW},
             {"id": "e6", "kind": "status", "actor": {"kind": "bot", "botId": SCOUT}, "data": {"from": "planned", "to": "needs_you"}, "at": NOW},
             {"id": "e7", "kind": "commented", "actor": {"kind": "owner"}, "data": {"text": "250"}, "at": NOW},
         ]}


def test_a_needs_you_row_carries_its_question_and_number_for_the_hover_card_and_the_answer():
    view = items_view({"items": [{"uid": "2", "number": 2, "title": "Price", "status": "needs_you", "question": QUESTION},
                                 {"uid": "3", "number": 3, "title": "Ship", "status": "working", "question": QUESTION}]}, NOW)
    asking, working = view["groups"][0]["items"][0], view["groups"][1]["items"][0]
    assert asking["number"] == 2 and asking["question"]["eventId"] == "e5"
    assert asking["question"]["decisions"][0]["replies"][1] == {"label": "250", "detail": "firm", "recommended": True}
    assert working["question"] is None


def test_an_items_view_has_its_fields_question_and_activity_and_nothing_else():
    view = item_view(SHOWN, "Scout")
    assert view["title"] == "Price the sofa" and view["number"] == 2
    assert view["chat"] == {"home": True, "title": "Home", "id": None, "gone": False}
    assert view["question"]["eventId"] == "e5" and view["description"] == "Two offers."
    assert [(e["id"], e["kind"], e["actor"]["kind"]) for e in view["events"]] == [
        ("e4", "made", "bot"), ("e5", "commented", "bot"), ("e6", "status", "bot"), ("e7", "commented", "owner")]
    assert view["events"][0]["actor"]["botId"] == SCOUT and view["owner"] == {"botId": SCOUT, "name": "Scout"}
    assert view["events"][1]["ask"] == {"context": "Two buyers asked.", "questions": [
        {"prompt": "Lowest price?", "options": [{"label": "200"}, {"label": "250", "detail": "firm"}], "recommended": 1}]}
    assert "images" not in view["events"][1]["data"]
    assert "secret" not in str(view)


def test_a_comments_images_come_as_orca_keeps_them_and_nothing_shaped_otherwise():
    """botItemCommentImages: path, name and size each; a bare path, a missing size or an extra key's value never leaves."""
    image = {"path": "/s/agent-session-attachments/0b5e9c2a-1111-4222-8333-444455556666/shot.png", "name": "shot.png",
             "bytes": 2048, "extra": "never"}
    shown = {**SHOWN, "events": [{"id": "e9", "kind": "commented", "actor": {"kind": "owner"}, "at": NOW,
                                  "data": {"text": "Here", "images": [image, "/bare.png", {"path": "/p.png", "name": "p.png"}]}}]}
    event = item_view(shown, "Scout")["events"][0]
    assert event["images"] == [{"path": image["path"], "name": "shot.png", "bytes": 2048}]
    assert "images" not in event["data"] and "never" not in str(event)


def test_a_wait_row_names_its_automation_and_its_deadline_for_the_items_wait_chip():
    """ItemAutomationChip finds its card among the bot's waits by the automation's id; Until … or no deadline."""
    activity = {"automations": [], "waits": [
        {"automation": {"id": "auto-1", "name": "Wait for the buyer", "once": {"by": EIGHT_PM}}},
        {"automation": {"id": "auto-2", "name": "Wait for mail"}}]}
    rows = [row for row in automation_rows(BOT, activity, None, NOW) if row["kind"] == "wait"]
    assert [(row["waitId"], row["until"]) for row in rows] == [("auto-1", EIGHT_PM), ("auto-2", None)]
    assert "id" not in rows[0], "a wait has no Run now, Pause or Delete menu"


def test_an_items_header_has_its_assignee_wait_snooze_close_note_chat_and_links():
    """BotItemHeader and the fields: who acts on it, what it waits on, its snooze, its close note, its chat, its links."""
    shown = {"item": {**SHOWN["item"], "status": "waiting", "assignee": {"kind": "owner"},
                      "wait": {"text": "The buyer's reply", "at": NOW}, "closeNote": None, "snoozedUntil": EIGHT_PM,
                      "othersLastEventId": "e6", "chat": {"id": "side-1", "kind": "side", "title": "Pricing", "gone": True},
                      "links": [{"kind": "dispatch", "ref": "ctx_1", "latest": None, "title": "Draft listing", "state": "working",
                                 "host": None, "startedAt": NOW, "settledAt": None, "report": {"subject": "x", "body": "secret"},
                                 "pr": None},
                                {"kind": "pr", "ref": "o/r#4", "pr": {"shown": True, "ref": "o/r#4", "number": 4,
                                                                      "url": "https://github.com/o/r/pull/4", "state": "open",
                                                                      "checks": None, "review": None, "checkedAt": None}},
                                {"kind": "url", "ref": "https://example.com/sofa"}, {"kind": "file", "ref": "notes.md"},
                                {"kind": "automation", "ref": "a1", "name": "Wait for reply", "active": True, "wakesAt": EIGHT_PM},
                                {"kind": "nonsense", "ref": "x"}]},
             "events": []}
    view = item_view(shown, "Scout")
    assert view["assignee"] == {"kind": "owner"} and view["wait"] == {"text": "The buyer's reply", "at": NOW}
    assert view["snoozedUntil"] == EIGHT_PM and view["closeNote"] is None and view["othersLastEventId"] == "e6"
    assert view["chat"] == {"home": False, "title": "Pricing", "id": "side-1", "gone": True}
    assert [link["kind"] for link in view["links"]] == ["dispatch", "pr", "url", "file", "automation"]
    # Orca's BotItemLinkView, field for field, for the lifted link rows; the worker's report keeps its subject only.
    assert view["links"][0] == {"kind": "dispatch", "ref": "ctx_1", "latest": None, "title": "Draft listing",
                                "state": "working", "host": None, "startedAt": NOW, "settledAt": None,
                                "report": {"subject": "x", "body": None}, "pr": None}
    assert view["links"][1]["pr"] == {"shown": True, "ref": "o/r#4", "number": 4, "url": "https://github.com/o/r/pull/4",
                                      "state": "open", "checks": None, "review": None, "title": None, "checkedAt": None,
                                      "worktreeId": None}
    assert view["links"][4] == {"kind": "automation", "ref": "a1", "name": "Wait for reply", "active": True, "wakesAt": EIGHT_PM}
    # Each worker chip opens its chat: the chain's newest Dispatch, from Orca's orchestration store.
    assert link_dispatches(view) == {"ctx_1"}
    assert with_link_chats(view, {"dispatches": {"ctx_1": {"chat": "w-1"}}})["links"][0]["chat"] == "w-1"
    assert "secret" not in str(view)
    # What pairs the user's comments with the ask they answer (bot-item-question-answers.ts), and the ask it waits on.
    paired = item_view({"item": {**SHOWN["item"], "waitingAsk": "e5"}, "events": [
        {"id": "e7", "kind": "commented", "at": NOW, "actor": {"kind": "owner"},
         "data": {"text": "Q → A", "answers": "e5", "plain": False, "secret": "never"}},
        {"id": "e8", "kind": "status", "at": NOW, "actor": {"kind": "orca"}, "data": {"to": "working", "cause": "answer"}}]}, "Scout")
    assert paired["waitingAsk"] == "e5"
    assert paired["events"][0]["data"] == {"text": "Q → A", "answers": "e5", "plain": False}
    assert paired["events"][1]["data"] == {"to": "working", "cause": "answer"}
    bot = item_view({"item": {**SHOWN["item"], "assignee": {"kind": "bot", "botId": "b2", "name": "Seller"}}}, "Scout")
    assert bot["assignee"] == {"kind": "bot", "botId": "b2", "name": "Seller"}


@pytest.mark.anyio
async def test_an_item_is_read_only_for_its_own_bot():
    async def call(method, params):
        if method == "bots.list":
            return {"bots": [BOT, {"id": "b2", "name": "Seller", "paused": True}, {"name": "no id"}]}
        assert method == "bots.items.show" and params == {"item": "item-2", "botId": params["botId"]}
        return SHOWN
    shown = await read_item(call, SCOUT, "item-2")
    assert shown["owner"]["name"] == "Scout"
    # The Assignee menu's choices: the user's bots.
    assert shown["bots"] == [{"id": SCOUT, "name": "Scout", "paused": False}, {"id": "b2", "name": "Seller", "paused": True}]
    assert await read_item(call, "someone-else", "item-2") is None


@pytest.mark.anyio
async def test_a_busy_items_every_page_of_events_is_read_to_its_newest():
    """Orca answers 50 events at a time, oldest first: an item past 50 events shows its newest comment
    and its open question."""
    events = [{"id": f"e{n}", "kind": "commented", "at": NOW, "actor": {"kind": "bot", "botId": SCOUT}, "data": {"text": f"Note {n}"}}
              for n in range(1, 121)]

    async def call(method, params):
        if method == "bots.list":
            return {"bots": [BOT]}
        start = int(params.get("after", "e0")[1:])
        page = events[start:start + 50]
        return {**SHOWN, "events": page, **({"nextCursor": page[-1]["id"]} if start + 50 < len(events) else {})}
    shown = await read_item(call, SCOUT, "item-2")
    assert [event["id"] for event in shown["events"]] == [event["id"] for event in events]


@pytest.mark.anyio
async def test_a_page_with_a_part_orca_refuses_still_shows_the_rest():
    async def call(method, params):
        if method == "bots.list":
            return {"bots": [BOT], "needsYou": {}}
        if method == "bots.chatTree":
            return CHAT_TREE
        if method == "bots.activity":
            return {"activity": {"upNext": {"state": {"nextAt": EIGHT_PM}}}}
        raise RuntimeError("refused")
    page = await read_page(call, SCOUT, now_ms=NOW)
    assert page["bot"]["name"] == "Scout" and [c["id"] for c in page["chats"]][:2] == [SIDE, HOME]
    assert page["items"]["groups"] == [] and page["connectors"] == []
    assert page["line"] == "Idle · next 8:00 PM · Look around"
    assert page["items"]["seenEventId"] == "e0"  # nothing seen yet
    assert await read_page(call, "someone-else", now_ms=NOW) is None


@pytest.mark.anyio
async def test_the_items_carry_the_users_seen_mark_for_the_rows_dots():
    async def call(method, params):
        if method == "bots.list":
            return {"bots": [{**BOT, "itemsSeen": 41}], "needsYou": {}}
        if method == "bots.items.list":
            return {"items": [{"uid": "u1", "number": 1, "title": "Sofa", "status": "working", "othersLastEventId": "e42"}]}
        return {}
    page = await read_page(call, SCOUT, now_ms=NOW)
    assert page["items"]["seenEventId"] == "e41"
    assert page["items"]["groups"][0]["items"][0]["othersLastEventId"] == "e42"


class PageOrca:
    def __init__(self):
        self.calls: list[tuple[str, dict]] = []

    async def call(self, method, params, timeout_s=8.0):
        self.calls.append((method, params))
        ok = lambda result: {"ok": True, "result": result}  # noqa: E731
        if method == "session.tabs.listAll":
            return ok({"snapshots": [{"worktree": "folder:f-scout", "tabs": [
                {"type": "agent-session", "sessionId": "new", "agent": "claude", "title": "New"}]}]})
        if method in ("worktree.list", "repo.list"):
            return ok({"worktrees": [], "repos": []})
        if method == "bots.list":
            return ok({"bots": [BOT]})
        if method == "bots.chatTree":
            return ok(CHAT_TREE)
        if method in ("bots.session.start", "bots.chat.reset"):
            return ok({"sessionId": "new"})
        if method == "bots.items.show":
            return ok(SHOWN) if params.get("item") == "item-2" else {"ok": False, "error": {"message": "No item"}}
        return {"ok": False, "error": {"message": f"unscripted {method}"}}


@pytest.fixture
def page_app():
    rpc = PageOrca()
    lane = ChatLane(OrcaChat(rpc=rpc), allowed=None)
    lane.lifecycle = ChatLifecycle()
    guard, _ = create_app(port=8848, lane=lane, resources=FakeResources(), warm=False)
    return guard, rpc


def test_the_page_route_and_a_side_chat_on_any_agent_or_a_fresh_home_chat(page_app):
    guard, rpc = page_app
    with TestClient(guard, base_url=BASE) as client:
        page = client.get(f"/api/bots/{SCOUT}/page")
        missing = client.get("/api/bots/nobody/page")
        side = client.post(f"/api/bots/{SCOUT}/chats", headers=ORIGIN, json={"agent": "claude"})
        home = client.post(f"/api/bots/{SCOUT}/chats", headers=ORIGIN, json={"home": True})
        odd = client.post(f"/api/bots/{SCOUT}/chats", headers=ORIGIN, json={"agent": "no such agent!"})
    assert page.status_code == 200 and page.json()["bot"]["id"] == SCOUT
    assert missing.status_code == 404
    assert side.status_code == 200 and ("bots.session.start", {"botId": SCOUT, "agent": "claude"}) in rpc.calls
    assert home.status_code == 200 and ("bots.chat.reset", {"botId": SCOUT}) in rpc.calls
    assert odd.status_code == 400


WORKERS_TREE = {"chats": [tree_chat(HOME, "home", running=[
    {"key": "worker:ctx_chat", "title": "Weekly plan", "state": "running", "dispatchId": "ctx_chat", "startedAt": NOW},
    {"key": "worker:ctx_term", "title": "In a terminal", "state": "running", "dispatchId": "ctx_term", "startedAt": NOW},
    {"key": "worker:ctx_never", "title": "Never ran", "state": "failed", "dispatchId": "ctx_never", "neverStarted": True,
     "startedAt": NOW},
    {"key": "handed", "title": "Handed over", "state": "running", "note": "handed-over", "startedAt": NOW}],
    runningTotal=4)]}
CREW = {"dispatches": {"ctx_chat": {"chat": "worker-chat", "handle": "term_a"}, "ctx_term": {"chat": None, "handle": "term_b"},
                       "ctx_never": {"chat": "never-chat", "handle": None}}}


def test_a_worker_opens_its_own_chat_when_orcas_store_names_one():
    """botChatTreeWorkerOpen: a worker with a Dispatch opens its chat, a terminal worker its terminal (the Dispatch's
    mailbox); one that never started or a handed-over agent stays a line."""
    page = with_worker_chats({"chats": chats_view(WORKERS_TREE, "Scout")}, CREW)
    workers = {w["key"]: w for w in page["chats"][0]["workers"]}
    assert workers["worker:ctx_chat"] == {"key": "worker:ctx_chat", "title": "Weekly plan", "state": "running",
                                          "startedAt": NOW, "dispatchId": "ctx_chat", "chat": "worker-chat"}
    assert "chat" not in workers["worker:ctx_term"] and workers["worker:ctx_term"]["dispatchId"] == "ctx_term"
    assert workers["worker:ctx_term"]["terminal"] == "term_b" and "terminal" not in workers["worker:ctx_chat"]
    assert "dispatchId" not in workers["worker:ctx_never"] and "chat" not in workers["worker:ctx_never"]
    assert "dispatchId" not in workers["handed"] and "chat" not in workers["handed"]
    assert with_worker_chats({"chats": chats_view(WORKERS_TREE, "Scout")}, {})["chats"][0]["workers"][0].get("chat") is None


def test_a_worker_row_carries_what_orcas_row_shows():
    """BotChatTreeWorkerRow: time, agent, result, note, branch, idle and background waits; a stand-in settled time
    dates nothing; a state Orca adds later reads as one it can't say."""
    from fire_engine.orca_bot_page import worker_view
    done = worker_view({"key": "w1", "title": "Draft", "state": "done", "startedAt": NOW, "settledAt": NOW + 65_000,
                        "agent": "claude", "summary": "Wrote it." * 100, "note": "from-closed-chat", "branch": "plan",
                        "idle": True, "waitsOnBackground": True, "hostId": "runtime:x", "dispatchId": "ctx_1"})
    assert done == {"key": "w1", "title": "Draft", "state": "done", "startedAt": NOW, "settledAt": NOW + 65_000,
                    "agent": "claude", "summary": ("Wrote it." * 100)[:500], "branch": "plan", "note": "from-closed-chat",
                    "waitsOnBackground": True, "idle": True, "dispatchId": "ctx_1"}
    undated = worker_view({"key": "w2", "title": "Old", "state": "failed", "startedAt": NOW, "settledAt": NOW,
                           "settledUndated": True, "note": "whatever"})
    assert "settledAt" not in undated and "note" not in undated
    assert worker_view({"key": "w3", "title": "New", "state": "pondering", "startedAt": NOW})["state"] == "unreachable"


@pytest.mark.anyio
async def test_a_worker_names_its_workspace_and_branch_and_a_pane_or_a_terminal_run_opens_its_terminal():
    """BotChatTreeWorkerRow's line 2 and hover card: the workspace by name and its branch when the record names none
    (Orca reads its store; Fire reads worker.list). revealWorkerPane: a worker or a terminal-only run with a pane opens
    the terminal there (terminal.list, by its tab and leaf); an exited one, or one Orca doesn't list, opens none."""
    from fire_engine.orca_bot_page import with_places
    ws, other = "repo-1::/w/sofa", "repo-1::/w/gone"
    tree = {"chats": [
        tree_chat(HOME, "home", running=[
            {"key": "w1", "title": "Resize photos", "state": "running", "startedAt": NOW, "worktreeId": ws, "paneKey": "tab1:leaf1"},
            {"key": "w2", "title": "Has a branch", "state": "running", "startedAt": NOW, "worktreeId": ws, "branch": "own"},
            {"key": "w3", "title": "Elsewhere", "state": "running", "startedAt": NOW, "worktreeId": other, "paneKey": "tab9:leaf9",
             "run": {"automationId": "auto-1", "runId": "run-1", "extra": 1}}]),
        {**tree_chat("run-chat", "automation"),
         "run": {"automationId": "auto-2", "runId": "run-2", "worktreeId": ws, "paneKey": "tab2:leaf2"}}]}
    asked = []

    async def part(method, params):
        asked.append(method)
        if method == "worktree.list":
            return {"worktrees": [{"id": ws, "branch": "refs/heads/sofa-listing", "displayName": "sofa-listing-draft"}]}
        if method == "terminal.list":
            return {"terminals": [{"handle": "term_1", "worktreeId": ws, "tabId": "tab1", "leafId": "leaf1"},
                                  {"handle": "term_2", "worktreeId": ws, "tabId": "tab2", "leafId": "leaf2"},
                                  {"handle": "term_9", "worktreeId": other, "tabId": "tab9", "leafId": "leaf9",
                                   "exitCause": "exited"}]}
        return {}
    chats = await with_places(part, chats_view(tree, "Seller"))
    rows = {w["key"]: w for c in chats for w in c["workers"]}
    assert (rows["w1"]["workspace"], rows["w1"]["branch"], rows["w1"]["terminal"]) == ("sofa-listing-draft", "sofa-listing", "term_1")
    assert rows["w2"]["branch"] == "own", "the record's own branch stays"
    assert "terminal" not in rows["w3"] and "workspace" not in rows["w3"], "an exited terminal and an unlisted workspace open nothing"
    assert rows["w3"]["run"] == {"automationId": "auto-1", "runId": "run-1"}
    run_chat = next(c for c in chats if c["id"] == "run-chat")
    assert run_chat["terminal"] == "term_2", "a terminal-only run's chat row opens its terminal"
    assert sorted(asked) == ["terminal.list", "worktree.list"]
    asked.clear()
    await with_places(part, chats_view({"chats": [tree_chat(HOME, "home")]}, "Seller"))
    assert asked == [], "a page with no worker in a workspace asks Orca nothing more"


def test_the_page_route_names_each_workers_chat_from_orcas_store(monkeypatch):
    rpc = PageOrca()
    monkeypatch.setitem(globals(), "CHAT_TREE", WORKERS_TREE)
    lane = ChatLane(OrcaChat(rpc=rpc), allowed=None)
    lane.lifecycle = ChatLifecycle()
    guard, app = create_app(port=8848, lane=lane, resources=FakeResources(), warm=False)
    reads: list[bool] = []
    # The cached store predates the newest worker: the route reads it fresh once.
    monkeypatch.setattr(app.state.crew, "read", lambda fresh=False, **k: reads.append(fresh) or (
        CREW if fresh else {"dispatches": {"ctx_term": CREW["dispatches"]["ctx_term"]}}))
    with TestClient(guard, base_url=BASE) as client:
        page = client.get(f"/api/bots/{SCOUT}/page").json()
    home = next(chat for chat in page["chats"] if chat["home"])
    assert [w.get("chat") for w in home["workers"]] == ["worker-chat", None, None, None]
    assert reads == [False, True]


def test_the_item_route_reads_orcas_item_and_refuses_an_unknown_one(page_app):
    guard, rpc = page_app
    with TestClient(guard, base_url=BASE) as client:
        shown = client.get(f"/api/bots/{SCOUT}/items/item-2")
        unknown = client.get(f"/api/bots/{SCOUT}/items/item-9")
        odd = client.get(f"/api/bots/{SCOUT}/items/not%20an%20id")
    assert shown.status_code == 200 and shown.json()["question"]["eventId"] == "e5"
    assert ("bots.items.show", {"item": "item-2", "botId": SCOUT}) in rpc.calls
    assert unknown.status_code == 404 and odd.status_code == 404


def test_the_plus_menus_side_chats_put_the_bots_own_agent_first():
    choices = {"newChatAgents": [{"agent": "claude"}, {"agent": "codex"}, {"agent": "gemini", "unavailable": "x"}]}
    assert new_chat_agents(choices, "codex") == ["codex", "claude"]
    assert new_chat_agents({"agents": ["claude"]}, None) == ["claude"]


def test_the_history_lists_orcas_indexed_chats_newest_first_with_where_they_ran():
    sessions = [
        {"structuredSession": {"sessionId": ENDED, "workspaceId": "folder:f-scout"}, "title": "Claude Chat", "agent": "claude",
         "cwd": "/home/u/.orca/bots/scout", "messageCount": 2, "modifiedAt": "2026-12-10T15:00:00Z",
         "previewMessages": [{"role": "user", "text": "Start"}, {"role": "assistant", "text": "Done."}]},
        {"structuredSession": {"sessionId": SIDE, "workspaceId": "folder:f-scout"}, "title": "Draft", "agent": "codex",
         "cwd": "/home/u/.orca/bots/scout", "messageCount": 4, "modifiedAt": "2026-12-10T16:00:00Z"},
        {"title": "no structured session"},
    ]
    rows = history_view(sessions, {SIDE})
    assert [row["sessionId"] for row in rows] == [SIDE, ENDED]
    assert rows[1]["place"] == "bots/scout" and rows[1]["messages"][-1] == {"role": "assistant", "text": "Done."}
    assert rows[0]["open"] is True and rows[1]["open"] is False
    assert history_view(sessions, set(), allowed={SIDE})[0]["sessionId"] == SIDE


def test_an_automation_on_a_schedule_and_one_on_events_are_told_apart():
    activity = {"automations": [
        {"automation": {"id": "a", "name": "Morning", "enabled": True, "dtstart": NOW - 1, "nextRunAt": EIGHT_PM}},
        {"automation": {"id": "b", "name": "On a PR", "enabled": True, "dtstart": 253370764800000}},
    ], "waits": []}
    rows = {r["name"]: r for r in automation_rows({**BOT, "agent": "gemini"}, activity, None, NOW)}
    assert rows["Morning"]["scheduled"] is True and rows["Morning"]["time"] == "8 PM"
    assert rows["On a PR"]["scheduled"] is False
