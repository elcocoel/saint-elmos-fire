"""The Codex bridge's permissions (engine/connections/codex/permissions.py): a chat starts from the user's own
default, sandbox and approvals together (Fire's pin, else Orca's agent setting, else Codex Desktop's own saved mode);
a mission's folders are only ever added; the reviewer is never fixed to the user (Approve for me is Codex's own
reviewer); and a mission's roots and Fire's window tools, both ``config`` overrides, never drop each other."""

from __future__ import annotations

import importlib.util
import json
import sqlite3

from fire_engine.connections import LIBRARY_DIR


def _permissions():
    spec = importlib.util.spec_from_file_location("codex_permissions", LIBRARY_DIR / "codex" / "permissions.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


P = _permissions()
WINDOW = {"config": {"mcp_servers.fire.command": "/py", "mcp_servers.fire.args": ["w.py"]}}


def _orca(folder, settings: dict | None):
    """A scratch Orca data folder: its profile index and the active profile's settings document."""
    (folder / "profiles" / "p1").mkdir(parents=True)
    (folder / "orca-profile-index.json").write_text(json.dumps({"activeProfileId": "p1"}))
    with sqlite3.connect(folder / "profiles" / "p1" / "profile-state.db") as conn:
        conn.execute("create table profile_state_documents (domain text primary key, payload text)")
        if settings is not None:
            conn.execute("insert into profile_state_documents values ('settings', ?)", (json.dumps(settings),))
    return folder


def _desktop(home, mode: str | None):
    home.mkdir(parents=True, exist_ok=True)
    atoms = {"agent-mode-by-host-id": {"local": mode}} if mode else {}
    (home / ".codex-global-state.json").write_text(json.dumps({"electron-owner-atoms:abc": atoms}))
    return home


# ── the user's default: pin, else Orca, else Codex's own ─────────────────────────────────────────────────────────


def test_fires_pin_comes_first(tmp_path):
    orca = _orca(tmp_path / "orca", {"agentPermissionDefault": "full-access"})
    assert P.default_mode("ask", orca=orca, home=_desktop(tmp_path / "codex", "guardian-approvals")) == ("ask", "fire")


def test_orcas_agent_default_and_its_codex_override(tmp_path):
    home = _desktop(tmp_path / "codex", "guardian-approvals")
    full = _orca(tmp_path / "a", {"agentPermissionDefault": "full-access", "agentPermissionOverrides": {"opencode": "own"}})
    assert P.default_mode(None, orca=full, home=home) == ("full-access", "orca")
    asks = _orca(tmp_path / "b", {"agentPermissionDefault": "full-access", "agentPermissionOverrides": {"codex": "auto"}})
    assert P.default_mode(None, orca=asks, home=home) == ("auto", "orca"), "Codex's own override in Orca wins"
    own = _orca(tmp_path / "c", {"agentPermissionDefault": "full-access", "agentPermissionOverrides": {"codex": "own"}})
    assert P.default_mode(None, orca=own, home=home) == ("auto", "codex"), "'own': Codex's own settings"


def test_codex_desktops_own_mode_when_orca_isnt_here(tmp_path):
    no_orca = tmp_path / "no-orca"
    assert P.default_mode(None, orca=no_orca, home=_desktop(tmp_path / "a", "guardian-approvals")) == ("auto", "codex")
    assert P.default_mode(None, orca=no_orca, home=_desktop(tmp_path / "b", "full-access")) == ("full-access", "codex")
    assert P.default_mode(None, orca=no_orca, home=_desktop(tmp_path / "c", None)) == (None, "codex"), \
        "no saved mode: Codex's config.toml and its own rule"


def test_approve_for_me_passes_codexs_own_reviewer():
    args = P.thread_args([], mode="auto")
    assert (args["sandbox"], args["approvalPolicy"], args["approvalsReviewer"]) == ("workspace-write", "on-request", "auto_review")
    assert P.turn_args("auto") == {"approvalPolicy": "on-request", "approvalsReviewer": "auto_review"}
    assert P.turn_args(None) == {}, "Codex's own: nothing of ours, no fixed reviewer"
    assert "approvalsReviewer" not in P.thread_args([], mode=None)


# ── a mission's folders: only ever added ────────────────────────────────────────────────────────────────────────


def test_full_access_stays_full_access_with_a_mission(tmp_path):
    args = P.thread_args([str(tmp_path)], WINDOW, mode="full-access")
    assert (args["sandbox"], args["approvalPolicy"]) == ("danger-full-access", "never")
    assert "sandbox_workspace_write.writable_roots" not in args["config"], "nothing to add: it writes everywhere"
    assert args["config"]["mcp_servers.fire.command"] == "/py"
    assert P.sandbox_policy("full-access", [str(tmp_path)]) == {"type": "dangerFullAccess"}


def test_a_workspace_mode_keeps_the_users_roots_and_gains_the_missions(tmp_path):
    own = {"sandbox_workspace_write": {"writable_roots": ["/own/root"], "network_access": True}}
    args = P.thread_args([str(tmp_path)], WINDOW, mode="auto", own=own)
    assert args["sandbox"] == "workspace-write"
    assert args["config"]["sandbox_workspace_write.writable_roots"] == ["/own/root", str(tmp_path.resolve())]
    assert "sandbox_workspace_write.network_access" not in args["config"], "the user's network, untouched"
    assert not any(k.startswith("sandbox_workspace_write.exclude") for k in args["config"]), "Codex's own /tmp"
    assert args["config"]["mcp_servers.fire.command"] == "/py", "the window's tools too"


def test_read_only_becomes_the_mission_folders_alone_with_no_network(tmp_path):
    own = {"sandbox_workspace_write": {"writable_roots": ["/own/root"], "network_access": True}}
    args = P.thread_args([str(tmp_path)], mode="ask", own=own)
    assert args["sandbox"] == "workspace-write" and args["approvalPolicy"] == "on-request"
    assert args["config"]["sandbox_workspace_write.writable_roots"] == [str(tmp_path.resolve())]
    assert args["config"]["sandbox_workspace_write.network_access"] is False, "never more network"
    assert P.sandbox_policy("ask", [str(tmp_path)], own)["networkAccess"] is False


def test_codexs_own_rule_with_a_mission_writes_in_its_folders(tmp_path):
    args = P.thread_args([str(tmp_path)], mode=None)
    assert args["sandbox"] == "workspace-write" and "approvalPolicy" not in args
    assert args["config"]["sandbox_workspace_write.writable_roots"] == [str(tmp_path.resolve())]
    assert P.thread_args([], WINDOW, mode=None) == WINDOW, "any other chat: only the window, Codex decides"


def test_the_permissions_control_sets_sandbox_and_approvals_together(tmp_path):
    assert P.sandbox_policy("ask", []) == {"type": "readOnly", "networkAccess": False}
    ww = P.sandbox_policy("workspace", [str(tmp_path)])
    assert ww["type"] == "workspaceWrite" and ww["writableRoots"] == [str(tmp_path.resolve())]
    assert P.turn_args("full-access") == {"approvalPolicy": "never", "approvalsReviewer": "user"}


def test_the_mode_codex_reports_back():
    assert P.chosen({"sandbox": {"type": "dangerFullAccess"}, "approvalPolicy": "never"}) == "full-access"
    assert P.chosen({"sandbox": {"type": "readOnly"}}) == "ask"
    assert P.chosen({"sandbox": {"type": "workspaceWrite"}, "approvalsReviewer": "auto_review"}) == "auto"
    assert P.chosen({"sandbox": {"type": "workspaceWrite"}, "approvalsReviewer": "user"}) == "workspace"


def test_the_modes_go_narrowest_first_so_an_app_only_widens():
    assert P.MODES == ["ask", "workspace", "auto", "full-access"]
    assert P.setting("full-access")["default"] == "full-access" and P.setting(None)["default"] == "workspace"
