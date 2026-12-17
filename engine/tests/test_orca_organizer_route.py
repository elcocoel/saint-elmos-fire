"""GET /api/orca/organizer serves the reads Fire's organizer takes (OrcaChat.organizer_reads): the same read
methods as packages/orca-sidebar/tools/read_orca.py and nothing that writes, the saved environment values and the
machine's name left out, each workspace's chats in Orca's tab listing, and an unchanged answer as its version alone."""
from __future__ import annotations

import asyncio
from pathlib import Path
from types import SimpleNamespace

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from fire_engine import orca_live, workspace_sidebar
from fire_engine.lane import ChatLane
from fire_engine.orca_chat import OrcaChat
from fire_engine.orca_live import LiveState

READS = {"status.get", "project.list", "projectHostSetup.list", "projectGroup.list", "folderWorkspace.list",
         "worktree.lineageList", "ui.get", "settings.get", "worktree.detectedList", "worktree.list", "repo.list",
         "session.tabs.listAll", "worktree.ps", "bots.list", "bots.groups.list", "bots.chatTree", "bots.access.list"}
WT = "r1::/scratch/alpha"


class ReadOnlyOrca:
    """Answers the read methods from a table and records every call."""

    def __init__(self) -> None:
        self.calls: list[tuple[str, dict]] = []
        self.answers = {
            "status.get": {"appVersion": "1.4.308", "machine": {"name": "the machine"}},
            "project.list": {"projects": [{"id": "r1"}]},
            "projectHostSetup.list": {"setups": []},
            "projectGroup.list": {"groups": []},
            "folderWorkspace.list": {"folderWorkspaces": []},
            "worktree.lineageList": {"lineage": {}},
            "ui.get": {"ui": {"groupBy": "repo", "collapsedGroups": ["project:repo:r2"]}},
            "settings.get": {"settings": {"showPinnedWorktreesInGroups": True, "agentDefaultEnv": {"TOKEN": "x"}}},
            "worktree.list": {"worktrees": [{"id": WT, "repoId": "r1"}]},
            "repo.list": {"repos": [{"id": "r1", "displayName": "alpha"}, {"id": "r2", "displayName": "beta"}]},
            "session.tabs.listAll": {"snapshots": [{"worktree": WT, "tabs": [
                {"type": "agent-session", "sessionId": "second", "agent": "codex"},
                {"type": "agent-session", "sessionId": "first", "agent": "codex"},
                {"type": "browser", "id": "page"},
                # A plain terminal: no Fire chat, but an agent row on its pane opens it (paneTerminals).
                {"type": "terminal", "id": "t1::l1", "parentTabId": "t1", "leafId": "l1", "terminal": "term_1",
                 "title": "Terminal"}]}]},
            "worktree.ps": {"worktrees": [{"worktreeId": WT, "liveTerminalCount": 1, "hasAttachedPty": True,
                                           "preview": "a terminal's last screen", "path": "/scratch/alpha", "agents": [
                {"paneKey": "structured-agent-session-first", "state": "working", "prompt": "Build it", "agentType": "codex",
                 "stateStartedAt": 1, "updatedAt": 2, "interrupted": False, "parentPaneKey": None,
                 "address": "orca_session_id:first", "activity": {"listed": True}}], "sidebarStatus": "working"}]},
            "bots.list": {"bots": [{"id": "b1", "hostId": "local", "name": "Ada", "folderWorkspaceId": "h1", "createdAt": 5,
                                    "paused": False, "googleAccounts": [{"email": "someone@example.com"}]}],
                          "needsYou": {"b1": 2}, "needsYouOthersLast": {"b1": 9}, "pairedServerAskBotIds": []},
            "bots.groups.list": {"groups": []},
            "bots.chatTree": {"chats": [], "workspaceChats": {}},
            "bots.access.list": {"ok": True, "value": [{"requestId": "q1", "botId": "b1", "source": "slack",
                                                        "requester": {"id": "u1", "name": "Sam", "handle": "sam", "detail": ""},
                                                        "workspaceId": "w", "workspaceName": "W", "createdAt": 1, "expiresAt": 2}]},
        }

    async def call(self, method: str, params: dict | None = None, *, timeout_s: float = 8.0) -> dict:
        self.calls.append((method, params or {}))
        if method == "worktree.detectedList":
            if params["repo"] == "r2":
                return {"ok": False, "error": {"message": "not a git project"}}
            return {"ok": True, "result": {"worktrees": []}}
        return {"ok": True, "result": self.answers[method]}


@pytest.fixture
def organizer_app(monkeypatch, tmp_path):
    class Hub:
        state = LiveState()
        owner_calls: list[tuple[str, dict]] = []

        async def owner_call(self, method: str, params: dict) -> dict:
            # The owner's reads over the pairing: the bot's items, each with fields the inbox does not read.
            self.owner_calls.append((method, params))
            return {"ok": True, "result": {"seenEventId": "e4", "items": [
                {"uid": "i1", "number": 3, "title": "Pick a vendor", "status": "needs_you", "question": None,
                 "othersLastEventId": "e9", "lastEventId": "e9", "snoozedUntil": None, "lastActivityAt": 7,
                 "description": "the item's body", "links": [{"url": "https://example.com"}]}]}}

    Hub.owner_calls = []

    monkeypatch.setattr(orca_live, "offer_path", lambda value=None: Path("/scratch/offer"))
    monkeypatch.setattr(orca_live, "hub", lambda: Hub())
    rpc = ReadOnlyOrca()
    app = FastAPI()
    app.state.lane = ChatLane(OrcaChat(rpc=rpc), allowed=None)
    app.state.chat_voices = SimpleNamespace(state_root=tmp_path)  # the preferences routes mount beside it
    workspace_sidebar.mount(app)
    return app, rpc


def test_the_organizer_reads_are_reads_only_and_keep_nothing_private(organizer_app):
    app, rpc = organizer_app
    with TestClient(app) as client:
        first = client.get("/api/orca/organizer").json()
        again = client.get(f"/api/orca/organizer?version={first['version']}").json()
    assert {method for method, _ in rpc.calls} <= READS
    assert first["status"] == {"appVersion": "1.4.308"}  # the machine's name stays in the engine
    assert "agentDefaultEnv" not in first["settings"] and first["settings"]["showPinnedWorktreesInGroups"] is True
    assert first["ui"]["collapsedGroups"] == ["project:repo:r2"]
    assert first["detectedByRepo"] == {"r1": {"worktrees": []}}  # a project Orca cannot list is left out, not guessed
    assert first["chatOrder"] == {WT: ["second", "first"]}  # Orca's tab listing, as it lists them
    assert [r["id"] for r in first["repos"]] == ["r1", "r2"] and first["worktrees"][0]["id"] == WT
    assert again == {"version": first["version"], "same": True}
    # The card's agents, the Agents body and the sleeping inputs: worktree.ps's agent fields and the tabs' kinds, nothing else.
    window = first["window"]
    assert window["ps"] == {"worktrees": [{"worktreeId": WT, "liveTerminalCount": 1, "hasAttachedPty": True,
                                           "sidebarStatus": "working", "agents": [
        {"paneKey": "structured-agent-session-first", "state": "working", "prompt": "Build it", "agentType": "codex",
         "stateStartedAt": 1, "updatedAt": 2, "interrupted": False, "parentPaneKey": None,
         "activity": {"listed": True}}]}]}  # the desktop window's Agents-list verdict, kept for the Agents body
    assert window["tabs"] == [{"worktree": WT, "tabs": [{"type": "agent-session", "sessionId": "second"},
                                                        {"type": "agent-session", "sessionId": "first"},
                                                        {"id": "page", "type": "browser"},
                                                        {"id": "t1::l1", "type": "terminal"}]}]
    assert window["paneChats"] == {}
    assert window["paneTerminals"] == {"t1:l1": "term_1"}  # Orca's pane key <tab>:<leaf>, to its live terminal
    assert window["models"] == {}  # no status stream yet: no chat's model is known, none is guessed
    assert window["agentStatus"] == {}  # no terminal here carries an agent's status
    assert "statusSleep" not in window  # nor any Sleep mark before the census
    # The Bots section's reads: each bot's sidebar fields only (its accounts stay in the engine), groups, chat trees.
    bots = first["bots"]
    assert bots["listing"]["bots"] == [{"id": "b1", "hostId": "local", "name": "Ada", "folderWorkspaceId": "h1",
                                        "createdAt": 5, "paused": False}]
    assert bots["listing"]["needsYou"] == {"b1": 2} and bots["groups"] == []
    assert bots["chatTrees"] == {"b1": {"chats": [], "workspaceChats": {}}}
    # The inbox's reads: each counted bot's items as its owner reads them (over the pairing, never the socket), the
    # fields the rows read only, and the access requests this host lists.
    assert bots["listing"]["needsYouOthersLast"] == {"b1": 9}
    assert orca_live.hub().owner_calls == [("bots.items.owner.list", {"botId": "b1", "summary": True})]
    assert bots["items"] == {"b1": {"seenEventId": "e4", "items": [
        {"uid": "i1", "number": 3, "title": "Pick a vendor", "status": "needs_you", "question": None,
         "othersLastEventId": "e9", "lastEventId": "e9", "snoozedUntil": None, "lastActivityAt": 7}]}}
    assert [r["requestId"] for r in bots["accessRequests"]] == ["q1"]


def test_an_items_list_orca_does_not_answer_is_left_unread(organizer_app, monkeypatch):
    app, rpc = organizer_app

    async def refused(self, method, params):
        return {"ok": False, "error": {"code": "invalid_argument", "message": "Only your owner changes items this way, in Orca."}}

    monkeypatch.setattr(type(orca_live.hub()), "owner_call", refused)
    rpc.answers["bots.access.list"] = {"ok": False, "error": "signed_out"}
    with TestClient(app) as client:
        bots = client.get("/api/orca/organizer").json()["bots"]
    assert bots["items"] == {"b1": None}  # named in the inbox's gaps, never a guessed row
    assert bots["accessRequests"] == []  # a signed-out host lists none, as Orca's window does


def test_the_reads_are_kept_until_the_sidebar_changes(organizer_app):
    app, rpc = organizer_app
    with TestClient(app) as client:
        client.get("/api/orca/organizer")
        client.get("/api/orca/organizer")
        assert sum(method == "ui.get" for method, _ in rpc.calls) == 1
        app.state.lane._chat.invalidate_sidebar()
        client.get("/api/orca/organizer")
    assert sum(method == "ui.get" for method, _ in rpc.calls) == 2


def test_a_door_with_its_own_chats_is_not_served_orcas_sidebar(organizer_app):
    app, _ = organizer_app
    app.state.lane.allowed = {"one-chat"}
    with TestClient(app) as client:
        assert client.get("/api/orca/organizer").status_code == 403


def _status(state: LiveState, result: dict) -> None:
    state.apply({"t": "frame", "stream": "agentSession.subscribeStatus", "result": result})


def test_each_chat_keeps_the_last_model_its_status_reported(organizer_app):
    """Orca's row keeps the last model it was told about (structured-agent-session-status-projection.ts:162-178): a
    status without one keeps it, a chat that leaves drops it, and the organizer serves them as window.models."""
    app, _ = organizer_app
    state = orca_live.hub().state
    _status(state, {"type": "snapshot", "sessions": [{"sessionId": "first", "status": "working", "model": "gpt-5.5"},
                                                     {"sessionId": "second", "status": "idle"}]})
    _status(state, {"type": "status", "session": {"sessionId": "first", "status": "idle"}})
    _status(state, {"type": "status", "session": {"sessionId": "second", "status": "idle", "model": "o4"}})
    assert state.models == {"first": "gpt-5.5", "second": "o4"}
    with TestClient(app) as client:
        window = client.get("/api/orca/organizer").json()["window"]
    assert window["models"] == {"first": "gpt-5.5", "second": "o4"}
    assert window["statusSleep"] == {"first": {}, "second": {}}
    _status(state, {"type": "removed", "sessionIds": ["second"]})
    _status(state, {"type": "snapshot", "sessions": [{"sessionId": "first", "status": "idle"}]})
    assert state.models == {"first": "gpt-5.5"}


def test_the_census_brings_each_chats_sleep_fields(organizer_app):
    """The window's sleep marks come from the status census (structured-agent-session-status-feed.ts): each chat's
    sleptAt and hostExecutionOwned, nothing else of its record."""
    app, _ = organizer_app
    state = orca_live.hub().state
    _status(state, {"type": "snapshot", "namingActiveSessionIds": [], "conversationNames": [], "sessions": []})
    assert not state.census  # the naming frame that opens the stream says nothing about Sleep
    _status(state, {"type": "snapshot", "sessions": [
        {"sessionId": "first", "status": "idle", "sleptAt": 1700, "latestPrompt": "private"},
        {"sessionId": "second", "status": "working", "sleptAt": 1800, "hostExecutionOwned": True}]})
    with TestClient(app) as client:
        window = client.get("/api/orca/organizer").json()["window"]
    assert window["statusSleep"] == {"first": {"sleptAt": 1700}, "second": {"sleptAt": 1800, "hostExecutionOwned": True}}


def test_a_terminal_agents_session_dates_reach_the_page_and_nothing_else_of_its_status(organizer_app):
    """The cards order their agents by each session's first start (card-agents.ts datedEntry): a terminal tab's
    agentStatus brings the fields Orca dates a session by, keyed by its pane key; its prompt and messages stay here."""
    app, rpc = organizer_app
    tabs = rpc.answers["session.tabs.listAll"]["snapshots"][0]["tabs"]
    tabs.append({"type": "terminal", "id": "t2::l1", "parentTabId": "t2", "leafId": "l1", "terminal": "term_2",
                 "title": "claude", "agentStatus": {
                     "paneKey": "t2:l1", "state": "working", "prompt": "a private prompt", "agentType": "claude",
                     "stateStartedAt": 90, "updatedAt": 95, "firstStateStartedAt": 10, "worktreeId": WT,
                     "lastAssistantMessage": "a private answer",
                     "providerSession": {"key": "session_id", "id": "s1", "transcriptPath": "/scratch/t.jsonl"},
                     "stateHistory": [{"state": "working", "startedAt": 20, "prompt": "an older prompt"},
                                      {"state": "done", "startedAt": 50}]}})
    # A terminal whose status names no pane key is keyed <tab>:<leaf>, as Orca keys it.
    tabs.append({"type": "terminal", "id": "t3::l2", "parentTabId": "t3", "leafId": "l2", "terminal": "term_3",
                 "title": "pi", "agentStatus": {"state": "idle", "prompt": "", "agentType": "pi", "stateStartedAt": 7,
                                                "updatedAt": 8, "providerSession": {"key": "session_id", "id": "p",
                                                                                    "transcriptPath": "/scratch/p"}}})
    with TestClient(app) as client:
        window = client.get("/api/orca/organizer").json()["window"]
    assert window["agentStatus"] == {
        "t2:l1": {"agentType": "claude", "worktreeId": WT, "firstStateStartedAt": 10, "stateStartedAt": 90,
                  "updatedAt": 95, "providerSession": {"key": "session_id", "id": "s1"},
                  "stateHistory": [{"startedAt": 20}]},
        # Pi's transcript names its conversation (agent-provider-session-equality.ts), so it is kept for Pi alone.
        "t3:l2": {"agentType": "pi", "stateStartedAt": 7, "updatedAt": 8,
                  "providerSession": {"key": "session_id", "id": "p", "transcriptPath": "/scratch/p"}}}


def test_a_project_slow_to_list_its_discovered_worktrees_does_not_hold_the_panel(organizer_app, monkeypatch):
    app, rpc = organizer_app
    monkeypatch.setattr(OrcaChat, "DETECTED_WAIT_S", 0.05)
    answer, plain = asyncio.Event(), rpc.call

    async def call(method, params=None, **kwargs):
        if method == "worktree.detectedList" and params["repo"] == "r1":
            await answer.wait()
        return await plain(method, params, **kwargs)

    rpc.call = call

    async def scenario():
        chat = app.state.lane._chat
        async with asyncio.timeout(2):
            first = await chat.organizer_reads()
        assert first["worktrees"][0]["id"] == WT and first["chatOrder"] == {WT: ["second", "first"]}
        assert first["detectedByRepo"] == {}  # not known yet: not guessed
        answer.set()
        assert (await chat.organizer_reads())["detectedByRepo"] == {"r1": {"worktrees": []}}

    asyncio.run(scenario())
