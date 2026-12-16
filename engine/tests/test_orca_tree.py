"""The panel: the Orca tree join and the model/context view (pure, no Orca)."""

from __future__ import annotations

from fire_engine.orca_chat import build_tree, options_view

T0 = 1794785437832
H = 3_600_000


def _tab(sid, title, state="done", *, at=None, outcome="success", monitoring=False, status=True):
    tab = {"type": "agent-session", "id": f"agent-session:{sid}", "sessionId": sid, "title": title,
           "agent": sid.split("_", 1)[0], "isActive": True}
    if status:
        tab["chatStatus"] = {"state": state, "mainAgent": {"state": "done" if monitoring else state,
                                                           "outcome": outcome, "stateStartedAt": at},
                             "updatedAt": T0}
        if monitoring:
            tab["chatStatus"]["workingMode"] = "monitoring"
    return tab


SNAPSHOTS = [
    {"worktree": "global-floating-terminal", "tabs": []},
    {"worktree": "rFM::/u/Fire", "tabs": [
        _tab("claude_a", "Coordinator", "working", at=T0 - 1000, monitoring=True),
        _tab("opencode_t", "Test chat", "done", at=T0 - 2 * H),
        {"type": "terminal", "id": "term-1", "title": "zsh"},
    ]},
    {"worktree": "rNH::/u/Harbour", "tabs": [_tab("codex_old", "zz close", "done", at=T0 - 50 * H)]},
    {"worktree": "rNH::/u/Harbour::workspace:w1", "tabs": [_tab("claude_meta", "META", "blocked", at=T0 - 10 * H)]},
    # repo 9c1 is no longer registered: placed by its folder under Harbour
    {"worktree": "r9c1::/u/Harbour/build", "tabs": [_tab("codex_b", "Codex Chat", status=False)]},
    # the same chat seen twice keeps its first place
    {"worktree": "rSE::/u/Saint", "tabs": [_tab("claude_a", "Coordinator (dup)"),
                                            _tab("claude_w", "Waiting", "waiting", at=T0 - 5 * H),
                                            _tab("claude_f", "Failed", "done", at=T0 - 6 * H, outcome="failure"),
                                            _tab("claude_x", "Odd", "weird-state", at=T0 - 7 * H)]},
    {"worktree": "rSE::/u/orca/workspaces/Saint/frugal", "tabs": []},
]
WORKTREES = [
    {"id": "rFM::/u/Fire", "repoId": "rFM", "projectId": "repo:rFM", "displayName": "Fire",
     "workspaceStatus": "in-progress", "lastActivityAt": T0 - 3 * H, "isUnread": True, "isPinned": False},
    {"id": "rNH::/u/Harbour", "repoId": "rNH", "projectId": "repo:rNH", "displayName": "Atlas servers",
     "workspaceStatus": "completed", "lastActivityAt": T0 - 40 * H},
    {"id": "rNH::/u/Harbour::workspace:w1", "repoId": "rNH", "projectId": "repo:rNH", "displayName": "Atlas chats",
     "workspaceStatus": "in-progress"},
    {"id": "rSE::/u/Saint", "repoId": "rSE", "projectId": "github:me/saint", "displayName": "main"},
    {"id": "rSE::/u/orca/workspaces/Saint/frugal", "repoId": "rSE", "projectId": "github:me/saint", "displayName": "frugal"},
]
REPOS = [
    {"id": "rFM", "path": "/u/Fire", "displayName": "Fire"},
    {"id": "rNH", "path": "/u/Harbour", "displayName": "Harbour"},
    {"id": "rSE", "path": "/u/Saint", "displayName": "Garden"},
]


def _tree(**kw):
    return build_tree(SNAPSHOTS, WORKTREES, REPOS, captured_at=T0, **kw)


def _find(tree, sid):
    for p in tree["projects"]:
        for w in p["workspaces"]:
            for c in w["chats"]:
                if c["sessionId"] == sid:
                    return p, w, c
    raise AssertionError(sid)


def test_projects_workspaces_chats_newest_first():
    tree = _tree(selected="opencode_t")
    assert tree["capturedAt"] == T0 and tree["selected"] == "opencode_t"
    assert [p["name"] for p in tree["projects"]] == ["Fire", "Garden", "Harbour"]
    fire = tree["projects"][0]
    assert [c["sessionId"] for c in fire["workspaces"][0]["chats"]] == ["claude_a", "opencode_t"]
    near = tree["projects"][2]
    assert [w["name"] for w in near["workspaces"]] == ["Atlas chats", "Atlas servers", "build"]


def test_folder_workspace_key_is_matched_in_full():
    _, ws, chat = _find(_tree(), "claude_meta")
    assert ws["name"] == "Atlas chats" and ws["id"].endswith("::workspace:w1")
    assert chat["state"] == "blocked"


def test_unregistered_repo_is_placed_by_its_folder():
    project, ws, chat = _find(_tree(), "codex_b")
    assert project["name"] == "Harbour"
    assert ws["name"] == "build" and ws["unregistered"] is True
    assert chat["state"] == "idle" and chat["lastActiveAt"] is None


def test_workspaces_without_chats_and_terminals_are_left_out():
    tree = _tree()
    names = [w["name"] for p in tree["projects"] for w in p["workspaces"]]
    assert "frugal" not in names
    all_ids = [c["sessionId"] for p in tree["projects"] for w in p["workspaces"] for c in w["chats"]]
    assert "term-1" not in all_ids and all_ids.count("claude_a") == 1


def test_states_background_outcome_and_last_active():
    _, ws, chat = _find(_tree(), "claude_a")
    assert chat["state"] == "working" and chat["background"] is True and chat["lastActiveAt"] == T0 - 1000
    assert ws["status"] == "in-progress" and ws["unread"] is True
    assert _find(_tree(), "claude_w")[2]["state"] == "waiting"
    assert _find(_tree(), "claude_f")[2]["outcome"] == "failure"
    assert _find(_tree(), "claude_x")[2]["state"] == "idle"
    assert _find(_tree(), "codex_old")[1]["status"] == "completed"


def test_allowlist_marks_chats_unselectable():
    tree = _tree(allowed={"opencode_t"})
    assert _find(tree, "opencode_t")[2]["selectable"] is True
    assert _find(tree, "claude_a")[2]["selectable"] is False
    assert _find(_tree(), "claude_a")[2]["selectable"] is True


def test_options_view_claude_report():
    view = options_view("claude_q", {
        "models": [{"id": "opus", "label": "Opus", "isDefault": False,
                    "efforts": [{"value": "low", "label": "Low"}, {"value": "xhigh", "label": "Extra high"}]},
                   {"id": "haiku", "label": "Haiku", "efforts": []}],
        "current": {"model": "claude-opus-5-5", "effort": "xhigh", "fastMode": False, "permissionMode": "full-access"},
        "contextUsage": {"current": {"used": {"kind": "report", "model": "claude-opus-5-5", "usedTokens": 70708,
                                              "windowTokens": 1000000, "percentage": 7},
                                     "window": {"tokens": 1000000}}},
    }, "claude")
    assert view["model"] == "claude-opus-5-5" and view["effort"] == "xhigh" and view["fastMode"] is False
    assert view["models"][0] == {"id": "opus", "label": "Opus", "isDefault": False, "efforts": ["low", "xhigh"],
                                 "effortOptions": [{"value": "low", "label": "Low"}, {"value": "xhigh", "label": "Extra high"}],
                                 "defaultEffort": None, "description": None, "supportsFastMode": False}
    assert view["context"] == {"kind": "report", "usedTokens": 70708, "windowTokens": 1000000, "percentage": 7,
                               "estimated": False, "categories": []}
    # The settings pickers read the permission and plan modes too.
    assert view["agent"] == "claude" and view["permissionMode"] == "full-access"
    assert view["permissionModes"] == ["ask", "accept-edits", "auto", "full-access"] and view["planSupported"] is True


def test_options_view_opencode_estimate_without_model():
    view = options_view("opencode_t", {
        "models": [], "current": {"defaulted": [], "permissionMode": "own"},
        "contextUsage": {"current": {"used": {"kind": "estimate", "usage": {
            "inputTokens": 36797, "cacheReadInputTokens": 0, "cacheCreationInputTokens": 0, "outputTokens": 0}},
            "window": {"tokens": 262144}}},
    })
    assert view["model"] is None and view["effort"] is None and view["models"] == []
    assert view["context"] == {"kind": "estimate", "usedTokens": 36797, "windowTokens": 262144, "percentage": 14,
                               "estimated": True, "categories": []}


def test_options_view_passes_orca_context_usage_as_sent():
    """Orca 1.4.309: the composer runs Orca's selector on the host's whole answer, floor included."""
    usage = {"current": {"used": {"kind": "percentage", "percentage": 41.26, "capturedAt": 3}},
             "contextFloor": {"epoch": "e1", "sequence": 4}}
    view = options_view("x", {"contextUsage": usage})
    assert view["contextUsage"] == usage and view["context"] is None
    assert options_view("x", {})["contextUsage"] is None


def test_options_view_without_usage_or_window():
    assert options_view("x", {})["context"] is None
    assert options_view("x", {"contextUsage": {"current": {"used": {"kind": "estimate", "usage": {}}}}})["context"] is None


# ── nesting: Orca's parentWorktreeId puts a workspace inside another, across projects ──

NEST_SNAPSHOTS = [
    {"worktree": "rWD::/u/WD", "tabs": [_tab("claude_meta", "META", "done", at=T0 - 3 * H)]},
    {"worktree": "rWD::/u/WD::workspace:c1", "tabs": [_tab("claude_coord", "Coordinator", "working", at=T0 - 5 * H)]},
    {"worktree": "rNB::/u/neobank", "tabs": [_tab("claude_nb", "BRAIN-KEEPER · neobank", "done", at=T0 - 4 * H)]},
    {"worktree": "rDG::/u/depeg", "tabs": [_tab("claude_dg", "Grandchild", "waiting", at=T0 - 1000)]},
    {"worktree": "rCT::/u/container/kid", "tabs": [_tab("claude_kid", "Kid of a container", "done", at=T0 - 2 * H)]},
    {"worktree": "rOR::/u/orphan", "tabs": [_tab("claude_orphan", "Unknown parent", "done", at=T0 - 6 * H)]},
    {"worktree": "rX1::/u/x1", "tabs": [_tab("claude_x1", "Loop one", "done", at=T0 - 7 * H)]},
    {"worktree": "rX2::/u/x2", "tabs": [_tab("claude_x2", "Loop two", "done", at=T0 - 8 * H)]},
]
NEST_WORKTREES = [
    {"id": "rWD::/u/WD", "repoId": "rWD", "projectId": "repo:rWD", "displayName": "002-strategist",
     "childWorktreeIds": ["rWD::/u/WD::workspace:c1", "rNB::/u/neobank"]},
    {"id": "rWD::/u/WD::workspace:c1", "repoId": "rWD", "projectId": "repo:rWD", "displayName": "coordinators",
     "parentWorktreeId": "rWD::/u/WD"},
    # another project's only workspace, nested under Workflow Design's workspace
    {"id": "rNB::/u/neobank", "repoId": "rNB", "projectId": "repo:rNB", "displayName": "neobank-brain",
     "parentWorktreeId": "rWD::/u/WD", "childWorktreeIds": ["rDG::/u/depeg"]},
    # a third project, two levels down
    {"id": "rDG::/u/depeg", "repoId": "rDG", "projectId": "repo:rDG", "displayName": "depeg-brain",
     "parentWorktreeId": "rNB::/u/neobank"},
    # a parent with no chats of its own, kept as the container of one that has some
    {"id": "rCT::/u/container", "repoId": "rCT", "projectId": "repo:rCT", "displayName": "container"},
    {"id": "rCT::/u/container/kid", "repoId": "rCT", "projectId": "repo:rCT", "displayName": "kid",
     "parentWorktreeId": "rCT::/u/container"},
    # a parent Orca doesn't list: the workspace stays at its own project's top level
    {"id": "rOR::/u/orphan", "repoId": "rOR", "projectId": "repo:rOR", "displayName": "orphan",
     "parentWorktreeId": "rGONE::/u/gone"},
    # a loop must not hang or lose a workspace
    {"id": "rX1::/u/x1", "repoId": "rX1", "projectId": "repo:rX1", "displayName": "x1", "parentWorktreeId": "rX2::/u/x2"},
    {"id": "rX2::/u/x2", "repoId": "rX2", "projectId": "repo:rX2", "displayName": "x2", "parentWorktreeId": "rX1::/u/x1"},
]
NEST_REPOS = [
    {"id": "rWD", "path": "/u/WD", "displayName": "Workflow Design"},
    {"id": "rNB", "path": "/u/neobank", "displayName": "neobank-brain"},
    {"id": "rDG", "path": "/u/depeg", "displayName": "depeg-brain"},
    {"id": "rCT", "path": "/u/container", "displayName": "Container"},
    {"id": "rOR", "path": "/u/orphan", "displayName": "Orphan"},
    {"id": "rX1", "path": "/u/x1", "displayName": "X1"},
    {"id": "rX2", "path": "/u/x2", "displayName": "X2"},
]


def _nested():
    return build_tree(NEST_SNAPSHOTS, NEST_WORKTREES, NEST_REPOS, captured_at=T0)


def _walk(workspaces, depth=0):
    for w in workspaces:
        yield w, depth
        yield from _walk(w["children"], depth + 1)


def test_children_nest_under_their_parent_across_projects():
    tree = _nested()
    names = [p["name"] for p in tree["projects"]]
    assert "neobank-brain" not in names and "depeg-brain" not in names, names
    wd = next(p for p in tree["projects"] if p["name"] == "Workflow Design")
    assert [w["name"] for w in wd["workspaces"]] == ["002-strategist"]
    top = wd["workspaces"][0]
    assert [c["sessionId"] for c in top["chats"]] == ["claude_meta"]
    # newest subtree first: neobank-brain holds the waiting grandchild (moved 1 s ago)
    assert [w["name"] for w in top["children"]] == ["neobank-brain", "coordinators"]
    neobank = top["children"][0]
    assert [c["sessionId"] for c in neobank["chats"]] == ["claude_nb"]
    assert [w["name"] for w in neobank["children"]] == ["depeg-brain"]
    assert neobank["children"][0]["chats"][0]["state"] == "waiting"
    assert [(w["name"], d) for w, d in _walk(wd["workspaces"])] == [
        ("002-strategist", 0), ("neobank-brain", 1), ("depeg-brain", 2), ("coordinators", 1)]


def test_a_project_counts_its_nested_workspaces_activity():
    tree = _nested()
    assert tree["projects"][0]["name"] == "Workflow Design"
    assert tree["projects"][0]["lastActiveAt"] == T0 - 1000


def test_a_parent_without_chats_stays_as_their_container():
    container = next(p for p in _nested()["projects"] if p["name"] == "Container")
    top = container["workspaces"][0]
    assert top["name"] == "container" and top["chats"] == []
    assert [w["name"] for w in top["children"]] == ["kid"]


def test_unknown_parent_and_loops_stay_listed_once():
    tree = _nested()
    orphan = next(p for p in tree["projects"] if p["name"] == "Orphan")
    assert [w["name"] for w in orphan["workspaces"]] == ["orphan"]
    every = [w["name"] for p in tree["projects"] for w, _ in _walk(p["workspaces"])]
    assert sorted(n for n in every if n in ("x1", "x2")) == ["x1", "x2"]
    sessions = [c["sessionId"] for p in tree["projects"] for w, _ in _walk(p["workspaces"]) for c in w["chats"]]
    assert len(sessions) == len(set(sessions)) == len(NEST_SNAPSHOTS)


def test_flat_workspaces_have_no_children():
    assert all(w["children"] == [] for p in _tree()["projects"] for w in p["workspaces"])


def test_context_view_carries_the_reported_breakdown():
    """Orca's context card lists the provider's categories (name, tokens, deferred); junk rows are dropped."""
    view = options_view("claude_x", {
        "contextUsage": {"current": {"used": {
            "kind": "report", "usedTokens": 470100, "windowTokens": 1000000, "percentage": 47,
            "categories": [
                {"name": "MCP tools (deferred)", "tokens": 531738, "deferred": True},
                {"name": "Messages", "tokens": 37111},
                {"name": "", "tokens": 5},
                {"name": "Bad", "tokens": "many"},
                {"name": "Flag", "tokens": True},
                "nonsense",
            ],
        }}},
    })
    assert view["context"]["estimated"] is False
    assert view["context"]["categories"] == [
        {"name": "MCP tools (deferred)", "tokens": 531738, "deferred": True},
        {"name": "Messages", "tokens": 37111},
    ]


def test_workspace_removal_notice_is_live_and_does_not_expose_host_error():
    failed = {**WORKTREES[0], "removalError": "git error with a private path"}

    def workspace(**options):
        tree = build_tree(SNAPSHOTS, [failed, *WORKTREES[1:]], REPOS, **options)
        return _find(tree, "claude_a")[1]

    assert workspace(sidebar=True)["removalFailed"] is True
    assert "git error" not in str(workspace(sidebar=True))
    assert "removalFailed" not in workspace(sidebar=False)
    failed["removing"] = True
    assert "removalFailed" not in workspace(sidebar=True)
