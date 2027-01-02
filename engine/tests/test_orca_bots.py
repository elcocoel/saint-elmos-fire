"""Orca 1.4.301's Bots in Fire: each bot in a Bots group with its picture, line and dot, its Home Chat first; a new chat
with a bot; its uploaded picture; Open in Orca on the bot; botsChanged re-reads the tree."""
from __future__ import annotations

import base64
from datetime import datetime

import pytest
from fastapi.testclient import TestClient

from conftest import FakeResources
from fire_engine.app import create_app
from fire_engine.chat_lifecycle import ChatLifecycle
from fire_engine.hidden_chats import HiddenChats
from fire_engine.lane import ChatLane
from fire_engine.orca_bots import arranged, avatar_view, is_dark, place_bots, row_line, row_status, sidebar_order
from fire_engine.orca_chat import OrcaChat, build_tree
from fire_engine.orca_live import LiveState
from fire_engine.workspace_sidebar import WorkspaceSidebar

BASE = "http://127.0.0.1:8848"
ORIGIN = {"Origin": BASE}
SCOUT, LEDGER = "c1539d85-8b36-4f89-9fcc-713af6a71333", "75444ce2-72d8-435f-913e-4cb81c2319b1"
HOME_CHAT, SIDE_CHAT, LEDGER_HOME = "home-scout", "side-scout", "home-ledger"
NOW = 1_796_850_000_000

SCOUT_BOT = {"id": SCOUT, "name": "Scout", "agent": "codex", "avatar": "mascot:H1", "paused": False,
             "chatSessionId": HOME_CHAT, "folderWorkspaceId": "f-scout", "createdAt": 1}
LEDGER_BOT = {"id": LEDGER, "name": "Ledger", "agent": "codex", "avatar": "mascot:Q1", "avatarColor": "#1d2b44",
              "paused": False, "chatSessionId": LEDGER_HOME, "folderWorkspaceId": "f-ledger", "createdAt": 2}


def tab(session_id: str, title: str, state: str = "idle", at: int = NOW - 60_000) -> dict:
    return {"type": "agent-session", "sessionId": session_id, "agent": "codex", "title": title,
            "chatStatus": {"state": state, "updatedAt": at}}


async def sidebar_folders():
    """A host with one ordinary project group and two bot homes in Orca's hidden Bots group, as 1.4.301 lists them."""
    async def result(method, params):
        return {
            "ui.get": {"ui": {}},
            "project.list": {"projects": []},
            "projectGroup.list": {"groups": [{"id": "work", "name": "Work", "parentPath": "/work"}]},
            "folderWorkspace.list": {"folderWorkspaces": [
                {"id": "notes", "name": "Notes", "folderPath": "/work/notes", "projectGroupId": "work"},
                {"id": "f-scout", "name": "Scout", "folderPath": "/h/.orca/bots/scout", "projectGroupId": "bots"},
                {"id": "f-ledger", "name": "Ledger", "folderPath": "/h/.orca/bots/ledger", "projectGroupId": "bots"},
            ]},
        }[method]
    _sidebar, projects, folders = await WorkspaceSidebar(result).view()
    return projects, folders


@pytest.mark.anyio
async def test_each_bot_leaves_other_for_the_bots_group_with_its_home_chat_first():
    projects, folders = await sidebar_folders()
    snapshots = [
        {"worktree": "folder:f-scout", "tabs": [tab(SIDE_CHAT, "Release notes", "working", NOW - 1000),
                                                tab(HOME_CHAT, "Home", "done", NOW - 50_000)]},
        {"worktree": "folder:notes", "tabs": [tab("n1", "Notes chat")]},
    ]
    tree = build_tree(snapshots, folders, [], sidebar=True, host_projects=projects,
                      hidden={row["id"] for row in folders if row.get("hiddenInOrca")})
    assert sorted(p["id"] for p in tree["projects"]) == ["group:work", "other"]  # before: the homes under Other

    place_bots(tree, {"bots": [SCOUT_BOT, LEDGER_BOT], "needsYou": {}, "waits": {}}, now_ms=NOW)

    ids = [p["id"] for p in tree["projects"]]
    assert ids[0] == "bots" and "other" not in ids  # the bot homes were Other's only workspaces
    bots = tree["projects"][0]
    assert bots["name"] == "Bots" and [w["name"] for w in bots["workspaces"]] == ["Ledger", "Scout"]  # newest on top
    ledger, scout = bots["workspaces"]
    assert [c["sessionId"] for c in scout["chats"]] == [HOME_CHAT, SIDE_CHAT]  # Home Chat first, though older
    home = scout["chats"][0]
    assert home["botHome"] is True and home["title"] == "Home Chat" and "hiddenInOrca" not in home
    assert "hiddenInOrca" not in scout and scout["keep"] is True
    assert scout["bot"] == {
        "id": SCOUT, "name": "Scout", "agent": "codex", "paused": False, "homeChat": HOME_CHAT, "folder": None,
        "avatar": {"color": "#b3dbf4", "kind": "mascot", "mascot": "H1", "rim": False},
        "status": "working", "line": "Replying in Release notes",
    }
    # A bot with no open chat yet is listed all the same, so its + can start one.
    assert ledger["id"] == "folder:f-ledger" and ledger["chats"] == [] and ledger["bot"]["line"] is None
    assert ledger["bot"]["avatar"] == {"color": "#1d2b44", "kind": "mascot", "mascot": "Q1", "rim": True}
    assert ledger["bot"]["status"] == "active"
    # The ordinary project is untouched.
    notes, = next(p for p in tree["projects"] if p["id"] == "group:work")["workspaces"]
    assert notes["name"] == "Notes"


def test_an_orca_without_bots_leaves_the_tree_as_it_is():
    tree = {"projects": [{"id": "other", "name": "Other", "workspaces": [{"id": "folder:x", "chats": []}]}]}
    place_bots(tree, {"bots": []})
    place_bots(tree, {"bots": [{"id": "b", "name": "No home"}]})  # a bot without a home folder: nothing to place
    assert [p["id"] for p in tree["projects"]] == ["other"]


def chat(session_id, state="idle", at=NOW - 1000, title="Side", outcome=None):
    return {"sessionId": session_id, "state": state, "lastActiveAt": at, "title": title, "outcome": outcome}


def test_the_row_line_says_what_orca_says_first():
    bot = dict(SCOUT_BOT)
    assert row_line({**bot, "paused": True}, [chat(HOME_CHAT, "working")]) == "Paused"
    assert row_line(bot, [chat(HOME_CHAT, "blocked"), chat(SIDE_CHAT, "working")]) == "Needs you"
    assert row_line(bot, [chat(SIDE_CHAT, "waiting", title="Triage")]) == "Triage · Needs you"
    assert row_line(bot, [chat(SIDE_CHAT, "working")], needs_you=2) == "2 need you"
    assert row_line(bot, [], needs_you=1) == "1 needs you"
    assert row_line(bot, [chat(HOME_CHAT, "working")]) == "Replying"
    assert row_line(bot, [chat(HOME_CHAT, "done", outcome="failure")]) == "Failed"
    assert row_line(bot, []) is None


def test_a_quiet_bot_says_what_its_newest_chat_said_last():
    bot = dict(SCOUT_BOT)
    statuses = {SIDE_CHAT: {"lastAssistantMessage": "\n  Here is a short answer.\nMore."},
                HOME_CHAT: {"lastAssistantMessage": "Morning report sent."}}
    side = chat(SIDE_CHAT, "done", NOW - 1000, title="What do you watch for me?")
    home = chat(HOME_CHAT, "done", NOW - 9000)
    assert row_line(bot, [home, side], statuses=statuses) == "What do you watch for me? · Here is a short answer."
    assert row_line(bot, [home], statuses=statuses) == "Morning report sent."
    # A failed turn says so, newest first; a chat with nothing to say is passed over.
    failed = chat(HOME_CHAT, "done", NOW - 500, outcome="failure")
    assert row_line(bot, [failed, side], statuses=statuses) == "Failed"
    assert row_line(bot, [chat(HOME_CHAT, "done", NOW), side], statuses={SIDE_CHAT: statuses[SIDE_CHAT]}) \
        == "What do you watch for me? · Here is a short answer."
    # Something working or asking still comes first.
    assert row_line(bot, [home, chat(SIDE_CHAT, "working", title="Triage")], statuses=statuses) == "Replying in Triage"


def test_a_wait_is_said_only_when_nothing_else_is_and_a_passed_deadline_is_no_wait():
    bot = dict(SCOUT_BOT)
    at_five = int(datetime.fromtimestamp(NOW / 1000).replace(hour=17, minute=0, second=0, microsecond=0).timestamp() * 1000)
    later_today = at_five if at_five > NOW else None
    assert row_line(bot, [], waits=[{"label": "the nightly build"}], now_ms=NOW) == "Waiting for the nightly build"
    assert row_line(bot, [], waits=[{"label": "a", "by": NOW - 1}], now_ms=NOW) is None
    assert row_line(bot, [], waits=[{"label": "a"}, {"label": "b"}], now_ms=NOW) == "Waiting on 2 events"
    assert row_line(bot, [chat(HOME_CHAT, "working")], waits=[{"label": "a"}], now_ms=NOW) == "Replying"
    if later_today:
        assert row_line(bot, [], waits=[{"label": "CI", "by": later_today}], now_ms=NOW) == "Waiting for CI · until 5 PM"
    far = NOW + 20 * 86_400_000
    said = row_line(bot, [], waits=[{"label": "CI", "by": far}], now_ms=NOW)
    assert said.startswith("Waiting for CI · until ") and ", " in said  # "Dec 29, 5 PM": month and day further out


def test_the_dot_folds_like_orcas():
    assert row_status(SCOUT_BOT, [chat("a", "waiting"), chat("b", "working")]) == "permission"
    assert row_status(SCOUT_BOT, [chat("a", "working")]) == "working"
    assert row_status(SCOUT_BOT, [chat("a", "done")]) == "active"
    assert row_status({**SCOUT_BOT, "paused": True}, []) == "inactive"


def test_the_picture_is_orcas_mascot_on_its_tile_with_a_rim_when_the_tile_is_dark():
    assert is_dark("#1f2126") and is_dark("#3a3f4b") and not is_dark("#b3dbf4") and not is_dark("#8fa3b8")
    assert avatar_view({"avatar": "mascot:J1"}) == {"color": "#b3dbf4", "kind": "mascot", "mascot": "J1", "rim": False}
    assert avatar_view({"avatar": "upload:v3", "avatarColor": "#FFFFFF"}) == {"color": "#ffffff", "kind": "upload", "version": "v3"}
    assert avatar_view({"avatar": "🦊"})["kind"] == "emoji"
    assert avatar_view({"avatar": "mascot:ZZ"})["kind"] == "initial"  # an id this Fire doesn't carry
    assert avatar_view({"avatar": None, "avatarColor": "red"}) == {"color": "#b3dbf4", "kind": "initial"}


class BotOrca:
    """Orca with two bots: the tree's reads, bots.list, bots.session.start and bots.avatar.read."""

    def __init__(self):
        self.calls: list[tuple[str, dict]] = []
        self.open = {HOME_CHAT: "folder:f-scout"}
        self.lists = 0

    async def call(self, method, params, timeout_s=8.0):
        self.calls.append((method, params))
        ok = lambda result: {"ok": True, "result": result}  # noqa: E731
        if method == "session.tabs.listAll":
            by: dict[str, list] = {}
            for sid, ws in self.open.items():
                by.setdefault(ws, []).append(tab(sid, "Home" if sid == HOME_CHAT else "New chat"))
            return ok({"snapshots": [{"worktree": ws, "tabs": tabs} for ws, tabs in by.items()]})
        if method in ("worktree.list", "repo.list"):
            return ok({"worktrees": [], "repos": []})
        if method == "bots.list":
            self.lists += 1
            return ok({"bots": [SCOUT_BOT, LEDGER_BOT], "needsYou": {LEDGER: 1}, "waits": {}})
        if method == "bots.session.start":
            new = f"side-{len(self.open)}"
            self.open[new] = "folder:f-scout"
            return ok({"sessionId": new})
        if method == "bots.avatar.read":
            png = base64.b64encode(b"\x89PNG\r\n\x1a\nfake").decode() if params["botId"] == LEDGER else None
            return ok({"png": png})
        return {"ok": False, "error": {"message": f"unscripted {method}"}}


@pytest.fixture
def bots_app():
    rpc = BotOrca()
    lane = ChatLane(OrcaChat(rpc=rpc), allowed=None)
    links: list[str] = []

    async def opener():
        raise AssertionError("a bot opens through its own link, not the plain app")

    async def link_opener(url):
        links.append(url)

    lane.lifecycle = ChatLifecycle(opener=opener, link_opener=link_opener)
    guard, _ = create_app(port=8848, lane=lane, resources=FakeResources(), warm=False)
    return guard, rpc, lane, links


def test_the_tree_lists_bots_and_a_new_chat_with_one_starts_on_its_own_agent(bots_app):
    guard, rpc, lane, _ = bots_app
    with TestClient(guard, base_url=BASE) as client:
        tree = client.get("/api/tree").json()
        started = client.post(f"/api/bots/{SCOUT}/chats", headers=ORIGIN, json={})
        agent = client.post(f"/api/bots/{SCOUT}/chats", headers={**ORIGIN, "authorization": "Bearer x"}, json={})
        bad = client.post("/api/bots/not a bot!/chats", headers=ORIGIN, json={})
    bots = tree["projects"][0]
    assert bots["id"] == "bots" and [w["bot"]["name"] for w in bots["workspaces"]] == ["Ledger", "Scout"]
    assert bots["workspaces"][0]["bot"]["line"] == "1 needs you"
    assert started.status_code == 200 and started.json() == {"ok": True, "sessionId": "side-1"}
    assert ("bots.session.start", {"botId": SCOUT}) in rpc.calls  # no agent named: the bot's own
    assert agent.status_code == 403  # an agent never starts a chat with a bot by itself
    assert bad.status_code == 400


def test_a_closed_empty_side_chat_orca_hands_out_again_is_shown_again(bots_app, tmp_path):
    guard, rpc, lane, _ = bots_app
    lane.hidden_chats = HiddenChats(tmp_path)
    call = rpc.call

    async def reusing(method, params, timeout_s=8.0):  # Orca answers with the empty side chat it still has open
        if method == "bots.session.start" and "side-1" in rpc.open:
            return {"ok": True, "result": {"sessionId": "side-1"}}
        return await call(method, params, timeout_s)

    rpc.call = reusing
    with TestClient(guard, base_url=BASE) as client:
        def ask():
            return client.post(f"/api/bots/{SCOUT}/chats", headers=ORIGIN, json={"agent": "claude"}).json()["sessionId"]

        def scout():
            bots = next(p for p in client.get("/api/tree").json()["projects"] if p["id"] == "bots")
            node = next(w for w in bots["workspaces"] if w["bot"]["name"] == "Scout")
            return [[c["sessionId"] for c in node.get(fold) or []] for fold in ("chats", "hidden")]

        first = ask()
        client.post(f"/api/chats/{first}/hide", headers=ORIGIN, json={"doors": ["fire", "phone"]})
        closed = scout()
        again = ask()
        shown = scout()
    assert first == again == "side-1"
    assert closed == [[HOME_CHAT], ["side-1"]] and shown == [[HOME_CHAT, "side-1"], []]
    assert lane.hidden_chats.doors_of("side-1") == ["phone"]  # another door's closed chats are its own


def test_an_uploaded_picture_is_served_and_a_mascot_is_not(bots_app):
    guard, _, _, _ = bots_app
    with TestClient(guard, base_url=BASE) as client:
        upload = client.get(f"/api/bots/{LEDGER}/picture")
        mascot = client.get(f"/api/bots/{SCOUT}/picture")
    assert upload.status_code == 200 and upload.headers["content-type"] == "image/png"
    assert upload.content.startswith(b"\x89PNG")
    assert mascot.status_code == 404


def test_open_in_orca_on_a_bot_hands_orca_its_bot_link(bots_app, monkeypatch):
    from fire_engine import desktop_platform
    monkeypatch.setattr(desktop_platform, "opening_allowed", lambda: True)
    guard, _, _, links = bots_app
    with TestClient(guard, base_url=BASE) as client:
        opened = client.post("/api/orca/open", headers=ORIGIN, json={"action": "bot", "bot": SCOUT})
        bad = client.post("/api/orca/open", headers=ORIGIN, json={"action": "bot", "bot": "../settings"})
    assert opened.status_code == 200 and opened.json()["hint"] == "Opening Orca. Set the bot up there"
    assert links == [f"orca://bot/{SCOUT}"]
    assert bad.status_code == 400 and links == [f"orca://bot/{SCOUT}"]


def test_a_scratch_world_opens_nothing_for_a_bot(bots_app, monkeypatch):
    from fire_engine import desktop_platform
    monkeypatch.setattr(desktop_platform, "opening_allowed", lambda: False)
    guard, _, _, links = bots_app
    with TestClient(guard, base_url=BASE) as client:
        opened = client.post("/api/orca/open", headers=ORIGIN, json={"action": "bot", "bot": SCOUT})
    assert opened.status_code == 200 and links == []


def test_bots_changed_passes_through_and_the_tree_reads_bots_again():
    state = LiveState()
    event = {"t": "frame", "stream": "runtime.clientEvents.subscribe", "key": "workspaces", "runtimeId": "r1"}
    change = {"type": "botsChanged", "botIds": [SCOUT], "kinds": ["status"]}
    out = state.apply({**event, "result": change})
    assert {"type": "bots", "change": change} in out and state.bots_revision == 1
    before = state.workspace_revision
    state.apply({**event, "result": {"type": "botsChanged"}})
    assert state.bots_revision == 2 and state.workspace_revision == before  # the workspace lists stay cached
    out = state.apply({**event, "result": {"type": "automationsChanged"}})  # a new automation shows on its bot's page
    assert {"type": "bots", "change": {"type": "automationsChanged"}} in out and state.bots_revision == 3
    out = state.apply({**event, "result": {"type": "settingsChanged"}})  # Settings › Bots reads again; the tree doesn't
    assert out == [{"type": "orcaSettings", "change": {"type": "settingsChanged"}}] and state.bots_revision == 3


@pytest.mark.anyio
async def test_the_bot_list_is_kept_until_bots_change(monkeypatch):
    from fire_engine import orca_live

    class Hub:
        state = LiveState()

    hub = Hub()
    monkeypatch.setattr(orca_live, "hub", lambda: hub)
    rpc = BotOrca()
    orca = OrcaChat(rpc=rpc)
    await orca._bots()
    await orca._bots()
    assert rpc.lists == 1
    hub.state.apply({"t": "frame", "stream": "runtime.clientEvents.subscribe", "key": "workspaces",
                     "result": {"type": "botsChanged", "kinds": ["bot"]}})
    await orca._bots()
    assert rpc.lists == 2


def test_bots_come_in_the_order_orcas_sidebar_shows_them():
    a = {"id": "a", "name": "beta", "createdAt": 10}
    b = {"id": "b", "name": "Alpha", "createdAt": 30}
    c = {"id": "c", "name": "gamma", "createdAt": 20, "sidebarOrder": 1, "paused": True}
    d = {"id": "d", "name": "delta", "createdAt": 40, "sidebarOrder": 0}
    assert [x["id"] for x in sidebar_order([a, b, c, d])] == ["b", "a", "d", "c"]  # unplaced newest first, then placed
    assert [x["id"] for x in arranged([a, b, c, d], {"sortBy": "name"}, {})] == ["b", "a", "d", "c"]
    assert [x["id"] for x in arranged([a, b, c, d], {"sortBy": "recent"}, {"c": 5, "a": 9})] == ["a", "c", "b", "d"]
    assert [x["id"] for x in arranged([a, b, c, d], {"hidePausedBots": True}, {})] == ["b", "a", "d"]
