"""Close, reopen, start and open in Orca, and the tree's closed folds and hidden marks,
against a scripted Orca socket."""

from __future__ import annotations

import os

import pytest
from fastapi.testclient import TestClient

from conftest import THROWAWAY, FakeResources
from fire_engine.app import create_app
from fire_engine.chat_lifecycle import ChatLifecycle
from fire_engine.lane import ChatLane
from fire_engine.orca_chat import OrcaChat, build_tree

BASE = "http://127.0.0.1:8848"
ORIGIN = {"Origin": BASE}
HOME = os.path.expanduser("~")  # any home folder will do; nothing here depends on whose
WS_A = f"repo-1::{HOME}/projects/Fire"
WS_B = f"repo-1::{HOME}/projects/Fire/wt-b"     # registered, only closed chats
WS_GONE = f"repo-9::{HOME}/old/thing"                          # Orca no longer lists it
WS_ARCHIVED = f"repo-1::{HOME}/projects/Fire/wt-arch"
REAL = "claude_00000000_0000_0000_0000_000000000000"
CLOSED_1 = "opencode_aaaaaaaa_0000_0000_0000_000000000001"
CLOSED_2 = "codex_bbbbbbbb_0000_0000_0000_000000000002"
NEW = "opencode_cccccccc_0000_0000_0000_000000000003"


class ScriptedOrca:
    def __init__(self, *, working=False, launch_settings=None, launch_outcome=None):
        self.calls: list[tuple[str, dict]] = []
        self.launch_outcome = launch_outcome  # agent.launch's outcome; None: a structured chat
        self.working = working
        self.launch_settings = launch_settings  # settings.getAgentLaunch's answer; None: unscripted (a failed read)
        self.open = {THROWAWAY: WS_A, REAL: WS_A}

    async def call(self, method, params, timeout_s=8.0):
        self.calls.append((method, params))
        ok = lambda result: {"ok": True, "result": result}  # noqa: E731
        if method == "session.tabs.listAll":
            by_ws: dict[str, list] = {}
            for sid, ws in self.open.items():
                by_ws.setdefault(ws, []).append({"type": "agent-session", "sessionId": sid, "agent": sid.split("_")[0],
                                                  "title": f"chat {sid[:8]}", "chatStatus": {"state": "idle"}})
            return ok({"snapshots": [{"worktree": ws, "tabs": tabs} for ws, tabs in by_ws.items()]})
        if method == "worktree.list":
            return ok({"worktrees": [
                {"id": WS_A, "repoId": "repo-1", "projectId": "repo:repo-1", "displayName": "Fire"},
                {"id": WS_B, "repoId": "repo-1", "projectId": "repo:repo-1", "displayName": "wt-b"},
                {"id": WS_ARCHIVED, "repoId": "repo-1", "projectId": "repo:repo-1", "displayName": "wt-arch", "isArchived": True},
            ]})
        if method == "repo.list":
            return ok({"repos": [{"id": "repo-1", "displayName": "Fire", "path": f"{HOME}/projects/Fire"}]})
        if method == "worktree.detectedList":
            return ok({"worktrees": [{"id": WS_A, "visible": True}, {"id": WS_B, "visible": False}]})
        if method == "aiVault.listSessions":
            return ok({"sessions": [
                {"structuredSession": {"sessionId": CLOSED_1, "workspaceId": WS_A}, "title": "Old mutex chat",
                 "agent": "opencode", "modifiedAt": "2026-11-15T10:00:00.000Z", "messageCount": 12},
                {"structuredSession": {"sessionId": CLOSED_2, "workspaceId": WS_B}, "title": "Codex side quest",
                 "agent": "codex", "modifiedAt": "2026-11-14T10:00:00.000Z"},
                {"structuredSession": {"sessionId": THROWAWAY, "workspaceId": WS_A}, "title": "open one"},
                {"sessionId": "terminal-only", "title": "not an Orca chat"},
            ]})
        if method == "agentSession.history":
            return ok({"page": {"epoch": "e", "fence": 3, "working": self.working, "items": []}})
        if method in ("agentSession.close", "session.tabs.close"):
            self.open.pop(params.get("sessionId") or params["tabId"].split(":", 1)[1], None)
            return ok({})
        if method == "agentSession.reveal":
            self.open[params["sessionId"]] = WS_A
            return ok({})
        if method == "agentSession.agents":
            return ok({"agents": [{"agent": a} for a in ("codex", "claude", "opencode", "grok")]})
        if method == "preflight.detectAgents":
            return ok(["claude", "codex", "opencode"])
        if method == "settings.getAgentLaunch" and self.launch_settings is not None:
            return ok({"settings": self.launch_settings})
        if method == "agentSession.modelCatalog":
            return ok({"models": [
                {"id": "claude-opus-5-5", "label": "Claude Opus 5.5", "isDefault": True,
                 "efforts": [{"value": "high", "label": "High"}, {"value": "max", "label": "Max"}], "defaultEffort": "high"},
                {"id": "claude-sonnet-5-5", "label": "Claude Sonnet 5.5", "efforts": []},
            ]})
        if method == "agent.launch":
            return ok({"outcome": self.launch_outcome or {"kind": "structured", "sessionId": NEW, "handle": "h"},
                       "worktreeId": params["target"]["worktree"]})
        if method in ("session.tabs.activate", "worktree.activate"):
            return ok({})
        return {"ok": False, "error": {"message": f"unscripted {method}"}}

    def methods(self):
        return [m for m, _ in self.calls]


@pytest.fixture
def make():
    def build(**script):
        rpc = ScriptedOrca(**script)
        lane = ChatLane(OrcaChat(rpc=rpc), allowed={THROWAWAY, CLOSED_1})
        opened = []

        async def opener():
            opened.append(True)

        lane.lifecycle = ChatLifecycle(opener=opener)
        guard, _ = create_app(port=8848, lane=lane, resources=FakeResources(), warm=False)
        return guard, rpc, lane, opened
    return build


def _workspaces(tree):
    out = {}
    def walk(ws):
        out[ws["id"]] = ws
        for child in ws.get("children") or []:
            walk(child)
    for project in tree["projects"]:
        for ws in project["workspaces"]:
            walk(ws)
    return out


def test_the_tree_has_closed_folds_and_marks_what_orca_hides(make):
    guard, _, _, _ = make()
    with TestClient(guard, base_url=BASE) as client:
        tree = client.get("/api/tree").json()
    workspaces = _workspaces(tree)
    assert [c["sessionId"] for c in workspaces[WS_A]["closed"]] == [CLOSED_1]   # the open one is not "closed"
    closed = workspaces[WS_A]["closed"][0]
    assert closed["title"] == "Old mutex chat" and closed["selectable"] is True and closed["lastActiveAt"] > 0
    assert WS_B in workspaces and workspaces[WS_B]["chats"] == []                # a workspace with only closed chats
    assert workspaces[WS_B]["closed"][0]["selectable"] is False                  # outside the allowlist
    assert workspaces[WS_B].get("hiddenInOrca") is True                          # Orca marks it not visible
    assert workspaces[WS_A].get("hiddenInOrca") is None


def test_unlisted_and_archived_workspaces_mark_their_chats_hidden_in_orca():
    snapshots = [{"worktree": WS_GONE, "tabs": [{"type": "agent-session", "sessionId": "x_1", "agent": "opencode"}]},
                 {"worktree": WS_ARCHIVED, "tabs": [{"type": "agent-session", "sessionId": "y_2", "agent": "codex"}]}]
    worktrees = [{"id": WS_ARCHIVED, "repoId": "repo-1", "projectId": "repo:repo-1", "isArchived": True}]
    tree = build_tree(snapshots, worktrees, [], hidden={WS_ARCHIVED})
    marks = {c["sessionId"]: c.get("hiddenInOrca") for ws in _workspaces(tree).values() for c in ws["chats"]}
    assert marks == {"x_1": True, "y_2": True}
    plain = build_tree([{"worktree": WS_ARCHIVED, "tabs": [{"type": "agent-session", "sessionId": "y_2"}]}], worktrees, [])
    assert "hiddenInOrca" not in next(iter(_workspaces(plain).values()))["chats"][0]


def test_an_empty_workspace_orca_hides_is_listed_marked_for_the_pages_worktree_sources():
    """Settings › Worktrees from other tools: Orca hides a Claude Code worktree until asked; with no chats it is still a
    row of the sidebar, marked hiddenInOrca, so the page's choice (Show/Hide) decides, as Orca's own setting does."""
    empty = "repo-1::/scratch/repo/.claude/worktrees/empty"
    worktrees = [{"id": empty, "repoId": "repo-1", "projectId": "repo:repo-1", "path": "/scratch/repo/.claude/worktrees/empty"},
                 {"id": WS_ARCHIVED, "repoId": "repo-1", "projectId": "repo:repo-1", "isArchived": True}]
    tree = build_tree([], worktrees, [{"id": "repo-1"}], hidden={empty, WS_ARCHIVED}, sidebar=True)
    rows = _workspaces(tree)
    assert rows[empty]["hiddenInOrca"] is True and rows[empty]["chats"] == []
    assert WS_ARCHIVED not in rows


def test_close_sends_what_orcas_close_sends_and_the_chat_moves_to_the_fold(make):
    guard, rpc, _, _ = make()
    with TestClient(guard, base_url=BASE) as client:
        response = client.post(f"/api/chats/{THROWAWAY}/close", json={}, headers=ORIGIN)
        assert response.status_code == 200 and response.json() == {"ok": True, "sessionId": THROWAWAY, "stopped": False}
        closes = {m: p for m, p in rpc.calls if m in ("agentSession.close", "session.tabs.close")}
        assert closes["agentSession.close"] == {"sessionId": THROWAWAY}
        assert closes["session.tabs.close"] == {"worktree": WS_A, "tabId": f"agent-session:{THROWAWAY}", "reason": "user"}
        tree = client.get("/api/tree").json()
    workspaces = _workspaces(tree)
    assert THROWAWAY in [c["sessionId"] for c in workspaces[WS_A]["closed"]]     # remembered before the vault lists it
    assert THROWAWAY not in [c["sessionId"] for c in workspaces[WS_A]["chats"]]


def test_a_working_chat_is_only_closed_when_the_caller_says_stop(make):
    guard, rpc, _, _ = make(working=True)
    with TestClient(guard, base_url=BASE) as client:
        refused = client.post(f"/api/chats/{THROWAWAY}/close", json={}, headers=ORIGIN)
        assert refused.status_code == 409 and refused.json()["needsConfirm"] is True
        assert "agentSession.close" not in rpc.methods()
        stopped = client.post(f"/api/chats/{THROWAWAY}/close", json={"stop": True}, headers=ORIGIN)
    assert stopped.status_code == 200 and stopped.json()["stopped"] is True


def test_real_chats_stay_closed_to_a_test_instance_and_reopen_reveals(make):
    guard, rpc, _, _ = make()
    with TestClient(guard, base_url=BASE) as client:
        assert client.post(f"/api/chats/{REAL}/close", json={"stop": True}, headers=ORIGIN).status_code == 403
        assert client.post(f"/api/chats/{REAL}/reopen", headers=ORIGIN).status_code == 403
        reopened = client.post(f"/api/chats/{CLOSED_1}/reopen", headers=ORIGIN)
    assert reopened.status_code == 200
    assert ("agentSession.reveal", {"sessionId": CLOSED_1}) in rpc.calls
    assert not any(m == "agentSession.close" and p.get("sessionId") == REAL for m, p in rpc.calls)


def test_start_launches_in_the_workspace_with_the_chosen_model_and_effort(make):
    guard, rpc, lane, _ = make()
    with TestClient(guard, base_url=BASE) as client:
        agents = client.get("/api/workspaces/agents", params={"worktree": WS_A}).json()["agents"]
        assert agents == ["codex", "claude", "opencode"]
        models = client.get("/api/workspaces/models", params={"worktree": WS_A, "agent": "claude"}).json()["models"]
        assert models[0]["id"] == "claude-opus-5-5" and [e["value"] for e in models[0]["efforts"]] == ["high", "max"]
        response = client.post("/api/workspaces/start", json={"worktree": WS_A, "agent": "claude",
                                                              "model": "claude-opus-5-5", "effort": "max", "prompt": "hello"},
                               headers=ORIGIN)
    assert response.status_code == 200 and response.json()["sessionId"] == NEW
    launch = next(p for m, p in rpc.calls if m == "agent.launch")
    assert launch["target"] == {"kind": "existing", "worktree": WS_A}
    assert launch["sessionOptions"] == {"model": "claude-opus-5-5", "effort": "max"}
    assert launch["prompt"] == {"text": "hello", "delivery": "submit"}
    assert launch["surface"] == "chat" and launch["presentation"] == "background"
    assert NEW in lane.allowed


def test_new_terminal_agent_starts_the_cli_in_a_terminal_listed_as_a_chat(make):
    """A "+" row that opens in a terminal (Orca's "Open agents as"): agent.launch with surface 'terminal'; the chat is agent:orca:<handle>."""
    guard, rpc, lane, _ = make(launch_outcome={"kind": "terminal", "handle": "term_1", "paneKey": "t:l"})
    with TestClient(guard, base_url=BASE) as client:
        response = client.post("/api/workspaces/start", json={"worktree": WS_A, "agent": "codex", "prompt": "hi",
                                                              "terminal": True}, headers=ORIGIN)
    assert response.status_code == 200
    assert next(p for m, p in rpc.calls if m == "agent.launch")["surface"] == "terminal"
    assert response.json()["sessionId"] == "agent:orca:term_1" and response.json()["terminal"] is True
    assert "agent:orca:term_1" in lane.allowed


@pytest.mark.parametrize("settings, expected", [
    ({"defaultTuiAgent": "claude", "disabledTuiAgents": []}, "claude"),   # the user's default, installed here
    ({"defaultTuiAgent": "grok", "disabledTuiAgents": []}, None),         # not installed here: the page picks
    ({"defaultTuiAgent": "codex", "disabledTuiAgents": ["codex"]}, None), # disabled in Orca
    ({"defaultTuiAgent": "blank"}, None),                                 # Orca's "blank" (a terminal) is no chat
    (None, None),                                                         # the read failed: never an error
])
def test_the_workspace_agents_name_orcas_default_agent(make, settings, expected):
    """The tab strip's "+": Orca's default agent (pickTuiAgent's preference), read-only."""
    guard, rpc, _, _ = make(launch_settings=settings)
    with TestClient(guard, base_url=BASE) as client:
        response = client.get("/api/workspaces/agents", params={"worktree": WS_A})
    assert response.status_code == 200
    # This Orca answers no settings.get: where each agent opens ("Open agents as") is unknown, so the "+" starts chats.
    assert response.json() == {"worktreeId": WS_A, "agents": ["codex", "claude", "opencode"], "defaultAgent": expected,
                               "surfaces": {}}
    assert "settings.getAgentLaunch" in rpc.methods() and "agent.launch" not in rpc.methods()


@pytest.mark.parametrize("body", [
    {"worktree": WS_A, "agent": "grok"},                                  # not installed here
    {"worktree": WS_A, "agent": "claude", "model": "made-up"},            # not one of its models
    {"worktree": WS_A, "agent": "claude", "model": "claude-sonnet-5-5", "effort": "max"},  # no such effort
    {"agent": "claude"},                                                  # no workspace
])
def test_start_refuses_before_launching(make, body):
    guard, rpc, _, _ = make()
    with TestClient(guard, base_url=BASE) as client:
        response = client.post("/api/workspaces/start", json=body, headers=ORIGIN)
    assert response.status_code == 400 and "agent.launch" not in rpc.methods()


def test_a_chat_with_no_first_message_starts_idle(make):
    guard, rpc, _, _ = make()
    with TestClient(guard, base_url=BASE) as client:
        assert client.post("/api/workspaces/start", json={"worktree": WS_A, "agent": "opencode"}, headers=ORIGIN).status_code == 200
    launch = next(p for m, p in rpc.calls if m == "agent.launch")
    assert "prompt" not in launch and "sessionOptions" not in launch


def test_open_in_orca_selects_the_spot_then_raises_orca_with_a_hint(make):
    guard, rpc, _, opened = make()
    with TestClient(guard, base_url=BASE) as client:
        settings = client.post("/api/orca/open", json={"action": "settings"}, headers=ORIGIN).json()
        archive = client.post("/api/orca/open", json={"action": "archive", "worktree": WS_A}, headers=ORIGIN).json()
        show = client.post("/api/orca/open", json={"action": "show", "sessionId": THROWAWAY}, headers=ORIGIN).json()
        refused = client.post("/api/orca/open", json={"action": "format-disk"}, headers=ORIGIN)
        real = client.post("/api/orca/open", json={"action": "show", "sessionId": REAL}, headers=ORIGIN)
    assert settings["hint"].startswith("Opening Orca") and settings["selected"] is None
    assert archive["selected"] == "workspace" and ("worktree.activate", {"worktree": WS_A}) in rpc.calls
    assert show["selected"] == "chat"
    assert ("session.tabs.activate", {"worktree": WS_A, "tabId": f"agent-session:{THROWAWAY}"}) in rpc.calls
    assert refused.status_code == 400 and real.status_code == 403
    assert len(opened) == 3  # Orca raised once per accepted action, never for a refused one


@pytest.fixture
def windows_orca(monkeypatch, tmp_path):
    """Windows with a stand-in for the system's launch: no app starts, and it records what it was handed."""
    from fire_engine import connection_setup
    exe = tmp_path / "Orca.exe"
    exe.write_bytes(b"MZ")
    launched, installed = [], [exe]
    monkeypatch.setattr(connection_setup.desktop, "registered_app", lambda name: installed[0] if installed else None)
    monkeypatch.setattr(connection_setup.desktop, "launch_outside", lambda target: launched.append(str(target)))
    return launched, installed, exe


def on_windows(monkeypatch):
    """The platform is Windows only once the app is built (building it asks for a supported desktop target)."""
    import sys
    monkeypatch.setattr(sys, "platform", "win32")


def test_windows_open_in_orca_returns_after_the_launch(make, windows_orca, monkeypatch):
    launched, _, exe = windows_orca
    guard, rpc, lane, _ = make()
    lane.lifecycle = ChatLifecycle()  # the real opener: setup's discovery, then the launch outside Fire
    on_windows(monkeypatch)
    with TestClient(guard, base_url=BASE) as client:
        shown = client.post("/api/orca/open", json={"action": "show", "sessionId": THROWAWAY}, headers=ORIGIN)
    assert shown.status_code == 200 and shown.json()["selected"] == "chat"
    assert launched == [str(exe)]  # wherever Orca is installed; nothing waits for Orca to exit


def test_windows_open_in_orca_without_orca_is_the_routes_refusal(make, windows_orca, monkeypatch):
    launched, installed, _ = windows_orca
    installed.clear()
    guard, _, lane, _ = make()
    lane.lifecycle = ChatLifecycle()
    on_windows(monkeypatch)
    with TestClient(guard, base_url=BASE) as client:
        refused = client.post("/api/orca/open", json={"action": "settings"}, headers=ORIGIN)
    assert refused.status_code == 400 and refused.json() == {"ok": False, "error": "Orca isn't installed on this computer."}
    assert launched == []


def test_windows_open_in_orca_launch_failure_is_not_absence(make, windows_orca, monkeypatch):
    from fire_engine import connection_setup
    guard, _, lane, _ = make()
    lane.lifecycle = ChatLifecycle()
    on_windows(monkeypatch)

    def refuse(target):
        raise OSError("The system could not open it (5).")
    monkeypatch.setattr(connection_setup.desktop, "launch_outside", refuse)
    with TestClient(guard, base_url=BASE) as client:
        refused = client.post("/api/orca/open", json={"action": "settings"}, headers=ORIGIN)
    assert refused.status_code == 400 and refused.json() == {"ok": False, "error": "Orca couldn't be opened."}


def test_writes_need_the_pages_origin(make):
    guard, rpc, _, _ = make()
    with TestClient(guard, base_url=BASE) as client:
        assert client.post(f"/api/chats/{THROWAWAY}/close", json={}).status_code == 403
        assert client.post("/api/workspaces/start", json={"worktree": WS_A, "agent": "opencode"}).status_code == 403
        assert client.post("/api/orca/open", json={"action": "settings"}).status_code == 403
    assert not {"agentSession.close", "agent.launch"} & set(rpc.methods())
