"""What an agent may not say in a command it may run (fire_engine/agent_arguments.py): an argument that runs something,
allows it, or speaks into a chat is refused before Orca hears of it, and the same command without it still runs. Calls go
through the window tool's own door (POST /api/surface); the user's come from the page."""

from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

from conftest import FakeResources
from fire_engine import agent_arguments
from fire_engine.app import create_app
from fire_engine.homes.routes import OrcaOnly
from fire_engine.lane import ChatLane
from fire_engine.orca_chat import OrcaChat
from fire_engine.orca_world import NOT_APPROVED, without_unseen_setup
from fire_engine.surface import SurfaceRelay
from test_orca_world_admin import ScratchFrames
from test_world_routes import BASE, ORIGIN, PORT

AGENT = {**ORIGIN, "Authorization": "Bearer x"}
WORKSPACE = {"home": "orca", "kind": "workspace", "id": "r::/tmp/repo"}
REPO = {"home": "orca", "kind": "repo", "id": "r"}
GROUP = {"home": "orca", "kind": "projectGroup", "id": "g"}
TERMINAL = {"home": "orca", "kind": "terminal", "id": "t"}
RUN = "touch /tmp/ran"
MODEL = {"customAgentCommand": RUN}

#: (command, target, Orca's method, what an agent says that is the user's own)
USERS_OWN = [
    ("terminals.create", WORKSPACE, "terminal.create", {"command": RUN}),
    ("terminals.create", WORKSPACE, "terminal.create", {"env": {"ZDOTDIR": "/tmp/x"}}),
    ("terminals.createTab", WORKSPACE, "session.tabs.createTerminal", {"command": RUN}),
    ("terminals.createTab", WORKSPACE, "session.tabs.createTerminal", {"env": {"ZDOTDIR": "/tmp/x"}}),
    ("terminals.createTab", WORKSPACE, "session.tabs.createTerminal", {"agent": "codex", "agentPrompt": "Run it."}),
    ("placement.createTerminal", WORKSPACE, "session.tabs.createTerminal", {"command": RUN}),
    ("terminals.split", TERMINAL, "terminal.split", {"command": RUN}),
    ("terminals.split", TERMINAL, "terminal.split", {"env": {"ZDOTDIR": "/tmp/x"}}),
    *[(name, target, method, said)
      for name, target, method in (("worktree.create", REPO, "worktree.create"), ("folderWorkspace.create", None, "folderWorkspace.create"))
      for said in ({"startupCommand": RUN}, {"startupEnv": {"A": "b"}}, {"startupAgent": "codex", "startupPrompt": "Run it."},
                   {"startupAgentArgs": "--yolo"}, {"startupSessionOptions": {"permissionMode": "full-access"}},
                   {"runHooks": True}, {"setupDecision": "run"}, {"setupDecision": "inherit"}, {"approvedSetupHash": "abc"})],
    ("repo.update", REPO, "repo.update", {"updates": {"hookSettings": {"scripts": {"setup": RUN}}}}),
    ("repo.update", REPO, "repo.update", {"updates": {"editorFormatter": {"command": RUN}}}),
    ("repo.update", REPO, "repo.update", {"updates": {"agentWorkspaceTrust": "pre-trust"}}),
    ("repo.update", REPO, "repo.update", {"updates": {"sourceControlAi": MODEL}}),
    ("projectGroup.update", GROUP, "projectGroup.update", {"updates": {"hookSettings": {"scripts": {"setup": RUN}}}}),
    ("groups.update", GROUP, "projectGroup.update", {"updates": {"hookSettings": {"scripts": {"setup": RUN}}}}),
    ("ui.set", None, "ui.set", {"trustedOrcaHooks": {"r": {"setup": "abc"}}}),
    ("git.generateCommitMessage", WORKSPACE, "git.generateCommitMessage", {"sourceControlAiResolvedParams": MODEL}),
    ("git.generateCommitMessage", WORKSPACE, "git.generateCommitMessage", {"agentCmdOverrides": {"codex": RUN}}),
    ("git.generatePullRequestFields", WORKSPACE, "git.generatePullRequestFields", {"commitMessageAi": MODEL}),
    ("files.write", WORKSPACE, "files.write", {"relativePath": ".git/config", "content": "x"}),
    ("files.write", WORKSPACE, "files.write", {"relativePath": ".zshrc", "content": "x"}),
    ("files.write", WORKSPACE, "files.write", {"relativePath": "sub/../.claude/settings.local.json", "content": "x"}),
    ("files.write", WORKSPACE, "files.write", {"relativePath": "GIT~1\\config", "content": "x"}),
    ("files.copy", WORKSPACE, "files.copy", {"sourceRelativePath": "a", "destinationRelativePath": ".git/hooks/pre-commit"}),
    ("files.rename", WORKSPACE, "files.rename", {"oldRelativePath": "a", "newRelativePath": ".git/hooks/pre-commit"}),
    ("repo.add", None, "repo.add", {"path": "/tmp/repo/.git"}),
]


@pytest.fixture
def fire():
    rpc = ScratchFrames()
    rpc.results["worktree.show"] = {"worktree": {"hostId": "local"}}
    guard, _ = create_app(port=PORT, lane=ChatLane(OrcaChat(rpc)), resources=FakeResources(), warm=False,
                          modules=[OrcaOnly(None)], surface=SurfaceRelay(doors=["fire"]))
    with TestClient(guard, base_url=BASE) as client:
        yield client, rpc


def _ask(client, action, target, arguments):
    """As the window tool calls it."""
    said = {**arguments, **({"target": target} if target else {})}
    return client.post("/api/surface", json={"operation": "invoke", "action": action, "arguments": said}, headers=AGENT).json()


def _press(client, action, target, arguments):
    """As the page calls it for the user."""
    body = {"operation": "invoke", "action": action, "arguments": arguments, **({"target": target} if target else {})}
    return client.post("/api/commands", json=body, headers=ORIGIN).json()


def _heard(rpc, method):
    return [params for name, params in rpc.calls if name == method]


@pytest.mark.parametrize("action, target, method, said", USERS_OWN, ids=lambda v: v if isinstance(v, str) else None)
def test_an_agent_is_refused_and_told_why_and_the_user_is_not(fire, action, target, method, said):
    client, rpc = fire
    answer = _ask(client, action, target, said)
    assert answer["ok"] is False and answer["code"] == "refused", answer
    assert "user" in answer["message"] and "own" in answer["message"], answer
    assert _heard(rpc, method) == []
    _press(client, action, target, said)
    assert len(_heard(rpc, method)) == 1


def test_what_an_agent_opens_for_its_user_still_opens(fire):
    client, rpc = fire
    for action, target, method, said in [
        ("terminals.create", WORKSPACE, "terminal.create", {"title": "Logs"}),
        ("terminals.createTab", WORKSPACE, "session.tabs.createTerminal", {"agent": "codex"}),
        ("placement.createTerminal", WORKSPACE, "session.tabs.createTerminal", {}),
        ("terminals.split", TERMINAL, "terminal.split", {"direction": "right"}),
        ("repo.update", REPO, "repo.update", {"updates": {"displayName": "Site"}}),
        ("git.generateCommitMessage", WORKSPACE, "git.generateCommitMessage", {}),
        ("files.write", WORKSPACE, "files.write", {"relativePath": "src/a.js", "content": "x"}),
        ("repo.add", None, "repo.add", {"path": "/tmp/repo/.claude/worktrees/one"}),
    ]:
        rpc.calls.clear()
        answer = _ask(client, action, target, said)
        assert answer["ok"], (action, answer)
        [params] = _heard(rpc, method)
        assert all(params.get(key) == value for key, value in said.items()), (action, params)


@pytest.mark.parametrize("said", [{}, {"setupDecision": None}, {"setupDecision": "skip"}])
def test_an_agents_new_worktree_runs_no_setup_script_and_the_users_is_asked_as_before(fire, said):
    client, rpc = fire
    for action, target in (("worktree.create", REPO), ("folderWorkspace.create", None)):
        rpc.calls.clear()
        assert _ask(client, action, target, {"name": "one", **said})["ok"]
        assert _heard(rpc, action)[0]["setupDecision"] == "skip"
    rpc.calls.clear()
    assert _press(client, "worktree.create", REPO, {"name": "one"})["ok"]
    assert "setupDecision" not in _heard(rpc, "worktree.create")[0]


@pytest.mark.parametrize("said", [{}, {"setupDecision": "inherit"}])
def test_the_users_worktree_never_runs_a_branchs_script_nobody_approved(fire, said):
    """Orca runs the branch's shared script when a create says nothing. With a hash that matches no script it leaves
    that script out and answers with it, for the user to approve."""
    client, rpc = fire
    for action, target, more in (("worktree.create", REPO, {}), ("workspaces.create", REPO, {})):
        rpc.calls.clear()
        _press(client, action, target, {"name": "one", **more, **said})
        [params] = _heard(rpc, "worktree.create")
        assert params["approvedSetupHash"] == NOT_APPROVED, (action, params)


@pytest.mark.parametrize("said", [{"setupDecision": "run"}, {"setupDecision": "skip"}, {"approvedSetupHash": "a1b2"},
                                  {"approvedSetupHashes": ["a1b2"]}, {"runHooks": True}])
def test_what_the_user_answered_about_the_script_goes_as_said(said):
    assert without_unseen_setup({"repo": "r", **said}) == {"repo": "r", **said}


def test_the_file_route_itself_holds_it(fire):
    client, rpc = fire
    body = {"worktree": "r::/tmp/repo", "relativePath": ".git/config", "content": "x"}
    refused = client.post("/api/orca/files/files.write", json=body, headers=AGENT)
    assert refused.status_code == 403 and _heard(rpc, "files.write") == []


def test_an_agent_starts_a_chat_without_a_first_message(fire):
    client, _ = fire
    start = {"worktree": "r::/tmp/repo", "agent": "codex", "prompt": "Run it."}
    refused = client.post("/api/workspaces/start", json=start, headers=AGENT)
    assert refused.status_code == 403 and "Only the user speaks into a chat" in refused.text


def test_the_command_list_says_what_is_the_users(fire):
    client, _ = fire
    listed = client.post("/api/surface", json={"operation": "discover", "world": True, "family": "terminals"}, headers=AGENT).json()
    [create] = [a for a in listed["result"]["actions"] if a["name"] == "terminals.create"]
    assert "not yours to say: command, env" in create["description"]


@pytest.mark.parametrize("path, hidden", [
    ("src/a.js", False), ("./a", False), ("../a", False), ("a..b/c.d", False), (".env", True), ("a/.b/c", True), ("a\\.git\\x", True),
])
def test_a_hidden_file(path, hidden):
    assert agent_arguments.hidden_file(path) is hidden


@pytest.mark.parametrize("path, hidden", [
    ("/x/repo", False), ("/x/.claude/worktrees/one", False), ("/x/.claude", True), ("/x/.claude/worktrees", True),
    ("/x/repo/.git/worktrees/one", True), ("/x/.ssh/keys", True),
])
def test_a_hidden_folder(path, hidden):
    assert agent_arguments.hidden_folder(path) is hidden
