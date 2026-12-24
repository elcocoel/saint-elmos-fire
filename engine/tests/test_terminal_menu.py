"""The terminal menu's agent-session rows (terminal_menu.py): the facts Orca's hooks report for a pane, Copy Orca
Session ID through terminal.agentId, and Create fork's worktree, against a scripted Orca socket."""

from __future__ import annotations

import asyncio

import pytest

from fire_engine import terminal_menu
from fire_engine.chat_lifecycle import LifecycleRefused

WT = "repo-1::/work/repo"
HANDLE = "term_1"
PANE = "tab-1:leaf-1"


class Rpc:
    def __init__(self, *, branch="refs/heads/main", kind="git", status=None, archived=False):
        self.calls: list[tuple[str, dict]] = []
        self.branch, self.kind, self.archived = branch, kind, archived
        self.status = status if status is not None else {
            "agentType": "codex", "paneKey": PANE, "prompt": "fix it", "lastAssistantMessage": "done",
            "providerSession": {"id": "prov-1", "transcriptPath": "/t/x.jsonl", "cwd": "/work/repo/src"},
            "orcaSessionId": None, "terminalHandle": HANDLE}

    async def call(self, method, params, timeout_s=8.0):
        self.calls.append((method, params))
        ok = lambda result: {"ok": True, "result": result}  # noqa: E731
        if method == "session.tabs.listAll":
            return ok({"snapshots": [{"worktree": WT, "tabs": [
                {"type": "terminal", "terminal": "term_other", "title": "zsh", "agentStatus": None},
                {"type": "terminal", "terminal": HANDLE, "title": "Terminal 2", "launchAgent": "claude",
                 "agentStatus": self.status}]}]})
        if method == "worktree.list":
            return ok({"worktrees": [{"id": WT, "repoId": "repo-1", "path": "/work/repo", "branch": self.branch,
                                      "displayName": "main", "isArchived": self.archived, "isBare": False}]})
        if method == "repo.list":
            return ok({"repos": [{"id": "repo-1", "kind": self.kind}]})
        if method == "terminal.agentId":
            return ok({"orcaSessionId": "orca_session_id:abc"})
        if method == "worktree.create":
            return ok({"worktree": {"id": "repo-1::/work/main-fork", "path": "/work/main-fork"}})
        raise AssertionError(f"unexpected {method}")


class Lifecycle:
    def __init__(self):
        self.started: list[tuple[str, str]] = []

    async def start(self, rpc, worktree, agent, *, model, effort, prompt):
        self.started.append((worktree, agent))
        return {"ok": True, "sessionId": "codex_new"}


def run(coro):
    return asyncio.run(coro)


def test_facts_follow_orca_hooks():
    facts = run(terminal_menu.agent_facts(Rpc(), HANDLE))
    assert facts["agent"] == "codex"  # the detected agent before the launched one (resolveSourceAgent)
    assert facts["paneKey"] == PANE and facts["worktreeId"] == WT and facts["branch"] == "main"
    assert facts["transcriptPath"] == "/t/x.jsonl" and facts["lastPrompt"] == "fix it"
    assert facts["orcaSessionIdOffered"] is True  # stamped, even as null (canPaneOfferAgentId)
    plain = run(terminal_menu.agent_facts(Rpc(status={"paneKey": PANE, "terminalHandle": HANDLE}), HANDLE))
    assert plain["orcaSessionIdOffered"] is False and plain["agent"] == "claude"
    restored = run(terminal_menu.agent_facts(Rpc(status={"orcaSessionId": "x", "restoredUnconfirmed": True}), HANDLE))
    assert restored["orcaSessionIdOffered"] is False
    with pytest.raises(terminal_menu.NotFound):
        run(terminal_menu.agent_facts(Rpc(), "term_missing"))


def test_orca_session_id_asks_the_host():
    rpc = Rpc()
    assert run(terminal_menu.orca_session_id(rpc, HANDLE, None)) == {"orcaSessionId": "orca_session_id:abc"}
    assert ("terminal.agentId", {"paneKey": PANE, "worktreeId": WT}) in rpc.calls


def test_fork_makes_a_top_level_worktree_then_the_agent_chat():
    rpc, lifecycle = Rpc(), Lifecycle()
    answer = run(terminal_menu.create_fork(rpc, HANDLE, name="main-fork", display_name="Fork of main", agent="codex",
                                           lifecycle=lifecycle))
    assert answer["worktreeId"] == "repo-1::/work/main-fork" and answer["sessionId"] == "codex_new"
    create = next(params for method, params in rpc.calls if method == "worktree.create")
    assert create["repo"] == "repo-1" and create["baseBranch"] == "main" and create["noParent"] is True
    # the branch's own setup script: the dialog never asked the user, so Orca is told to leave it
    assert create["setupDecision"] == "skip"
    assert lifecycle.started == [("repo-1::/work/main-fork", "codex")]
    plain = run(terminal_menu.create_fork(Rpc(), HANDLE, name="n", display_name="d", agent=None, lifecycle=Lifecycle()))
    assert plain["sessionId"] is None  # no agent: the page copies the context, as Orca does


@pytest.mark.parametrize("rpc", [Rpc(branch=""), Rpc(kind="folder"), Rpc(archived=True)])
def test_fork_refuses_what_orca_refuses(rpc):
    with pytest.raises(LifecycleRefused, match="cannot be forked"):
        run(terminal_menu.create_fork(rpc, HANDLE, name="n", display_name="d", agent="codex", lifecycle=Lifecycle()))
    assert not any(method == "worktree.create" for method, _ in rpc.calls)
