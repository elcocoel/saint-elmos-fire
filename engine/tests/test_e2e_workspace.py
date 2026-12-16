"""Test chats nobody sees: tests run in the background, on chats the user never sees.

The e2e harness (apps/fire/tests/e2e/e2e_chats.py) launches its throwaway chats in a git worktree under the repo's
``.claude/worktrees/fire-e2e``: Orca counts that as agent scratch (a built-in visibility source), keeps it out
of its sidebar and out of its "new external worktrees" inbox. Fire's tree leaves those chats out too, open and
closed, unless the door's allowlist names them (a test engine sees its own run's chats; live, with no allowlist,
sees none)."""

from __future__ import annotations

import os
import sys
from pathlib import Path

import pytest

from fire_engine.orca_chat import E2E_WORKTREE, build_tree, is_e2e_workspace

HOME = os.path.expanduser("~")  # any home folder will do; nothing here depends on whose
REPO = f"{HOME}/projects/fire"
WS = f"repo-1::{REPO}"
E2E = f"repo-1::{REPO}/.claude/worktrees/{E2E_WORKTREE}"
TEST_CHAT = "codex_e2e00000_0000_0000_0000_000000000001"
OLD_TEST_CHAT = "codex_e2e00000_0000_0000_0000_000000000002"
WORK = "claude_work0000_0000_0000_0000_000000000003"
WORKTREES = [{"id": WS, "repoId": "repo-1", "projectId": "repo:repo-1", "displayName": "main"}]
REPOS = [{"id": "repo-1", "displayName": "fire", "path": REPO}]
SNAPSHOTS = [
    {"worktree": WS, "tabs": [{"type": "agent-session", "sessionId": WORK, "agent": "claude"}]},
    {"worktree": E2E, "tabs": [{"type": "agent-session", "sessionId": TEST_CHAT, "agent": "codex"}]},
]
CLOSED = {E2E: [{"sessionId": OLD_TEST_CHAT, "title": "old run", "agent": "codex", "selectable": True},
                {"sessionId": TEST_CHAT, "title": "this run", "agent": "codex", "selectable": True}]}


def _ids(tree: dict, key: str) -> set[str]:
    out: set[str] = set()

    def walk(ws: dict) -> None:
        out.update(c["sessionId"] for c in ws.get(key) or [])
        for child in ws.get("children") or []:
            walk(child)
    for project in tree["projects"]:
        for ws in project["workspaces"]:
            walk(ws)
    return out


def _names(tree: dict) -> set[str]:
    return {ws["name"] for p in tree["projects"] for ws in p["workspaces"]}


def test_the_harness_worktree_is_known_by_its_place():
    assert is_e2e_workspace(f"{REPO}/.claude/worktrees/{E2E_WORKTREE}")
    assert is_e2e_workspace(f"/elsewhere/clone/.claude/worktrees/{E2E_WORKTREE}/")      # any repo, any machine
    assert not is_e2e_workspace(REPO)
    assert not is_e2e_workspace(f"{REPO}/.claude/worktrees/someone-elses")
    assert not is_e2e_workspace(f"{REPO}/{E2E_WORKTREE}")                                # only under .claude/worktrees


def test_a_door_without_an_allowlist_never_lists_test_chats():
    tree = build_tree(SNAPSHOTS, WORKTREES, REPOS, closed=CLOSED)
    assert _ids(tree, "chats") == {WORK}
    assert _ids(tree, "closed") == set()
    assert E2E_WORKTREE not in _names(tree)                                               # no empty workspace row


def test_a_test_engine_lists_its_own_run_only():
    tree = build_tree(SNAPSHOTS, WORKTREES, REPOS, allowed={TEST_CHAT}, closed=CLOSED)
    assert _ids(tree, "chats") == {WORK, TEST_CHAT}
    assert _ids(tree, "closed") == {TEST_CHAT}                                            # not an earlier run's


def test_a_workspace_named_in_the_harness_setting_counts_too(monkeypatch):
    monkeypatch.setenv("FIRE_E2E_WORKSPACE", "/tmp/my-e2e-place")
    assert is_e2e_workspace("/tmp/my-e2e-place")
    snapshots = [{"worktree": "repo-1::/tmp/my-e2e-place", "tabs": [{"type": "agent-session", "sessionId": TEST_CHAT}]}]
    assert _ids(build_tree(snapshots, [], REPOS), "chats") == set()


def test_the_harness_stops_and_names_the_command_when_its_worktree_is_missing(monkeypatch, tmp_path):
    sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "apps/fire/tests/e2e"))
    import e2e_chats

    monkeypatch.setattr(e2e_chats, "WORKSPACE", str(tmp_path / "nope" / ".claude/worktrees" / E2E_WORKTREE))
    touched = []
    monkeypatch.setattr(e2e_chats, "_sweep_once", lambda: touched.append("sweep"))
    monkeypatch.setattr(e2e_chats.subprocess, "run", lambda *a, **k: touched.append("orca") or pytest.fail("launched"))
    with pytest.raises(RuntimeError) as refused:
        e2e_chats.launch("codex")
    assert "git -C" in str(refused.value) and f"worktree add --detach .claude/worktrees/{E2E_WORKTREE}" in str(refused.value)
    assert touched == []                                                                   # nothing reached Orca


def test_a_fresh_test_chat_reads_as_active_now_so_its_workspace_opens():
    # A just-launched chat has no status yet (chatStatus null): in the harness's worktree, which holds nothing else,
    # the page would start the workspace folded and the run's row out of view. There it reads as active now.
    tree = build_tree(SNAPSHOTS, WORKTREES, REPOS, allowed={TEST_CHAT}, captured_at=1_800_000_000_000)
    rows = {c["sessionId"]: c for p in tree["projects"] for ws in p["workspaces"] for c in ws["chats"]}
    assert rows[TEST_CHAT]["lastActiveAt"] == 1_800_000_000_000
    assert rows[WORK]["lastActiveAt"] is None                                              # anywhere else: as Orca says
