"""Orca's administration in the world (entities and commands), exercised through the guarded Fire API."""
from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

from conftest import FakeResources
from fire_engine.app import create_app
from fire_engine.homes.routes import OrcaOnly
from fire_engine.lane import ChatLane
from fire_engine.orca_chat import OrcaChat
from fire_engine.orca_live import LiveState
from test_world_routes import ANSWER, BASE, ORIGIN, PORT, REF, world_check, REGISTRY


class ScratchFrames:
    def __init__(self):
        self.calls = []
        self.envelopes = []
        self.failures = {}
        self.results = {
            "worktree.list": {"worktrees": [{
                "id": "r::/tmp/repo", "instanceId": "w", "repoId": "r", "displayName": "main",
                "path": "/tmp/repo", "isMainWorktree": True, "isPinned": True, "linkedItems": [],
            }]},
            "folderWorkspace.list": {"folderWorkspaces": [{"id": "f", "name": "Folder", "folderPath": "/tmp/f"}]},
            "project.list": {"projects": [{"id": "repo:r", "displayName": "Repo", "sourceRepoIds": ["r"]}]},
            "projectHostSetup.list": {"setups": [{"id": "setup", "projectId": "repo:r", "hostId": "local",
                                                 "setupState": "ready", "path": "/tmp/repo"}]},
            "repo.list": {"repos": [{"id": "r", "displayName": "Repo", "path": "/tmp/repo", "kind": "git"}]},
            "aiVault.listSessions": {"sessions": [{"id": "v", "sessionId": "native", "agent": "codex",
                                                   "title": "Saved", "titleKind": "named"}]},
            "aiVault.searchStatus": {"enabled": False, "phase": "idle"},
            "aiVault.searchSessions": {"kind": "results", "hits": [{
                "agent": "codex", "sessionId": "native", "title": "Saved",
                "source": {"presence": "present", "filePath": "/tmp/rollout.jsonl"},
            }]},
            "orchestration.federationShow": {"dispatchId": "ctx_1", "runtimeEpoch": "r",
                                              "observation": {"status": "unverifiable", "exactWorker": False}},
            "orchestration.runShow": {"run": {"id": "run_1", "objective": "Scratch"}},
            "orchestration.taskList": {"tasks": [{"id": "task_1", "run_id": "run_1", "deps": '["task_0"]',
                                                  "task_title": "Task", "status": "ready", "dispatch_id": "ctx_1"}]},
            "orchestration.gateList": {"gates": [{"id": "gate_1", "run_id": "run_1", "task_id": "task_1",
                                                 "question": "Proceed?", "options": '["yes"]', "status": "pending"}]},
            "orchestration.dispatchShow": {"dispatch": {"id": "ctx_1", "task_id": "task_1", "status": "pending"}},
            "orchestration.workerList": {"workers": [{"dispatchId": "ctx_1", "workerState": "ready"}]},
            "orchestration.inbox": {"messages": [{"id": "mail_1", "from_handle": "run:run_1", "subject": "Scratch"}]},
            "worktree.prefetchCreateBase": None,
        }

    async def call(self, method, arguments, *, timeout_s, **envelope):
        self.calls.append((method, arguments))
        self.envelopes.append(envelope)
        if method in self.failures:
            return {"ok": False, "error": self.failures[method]}
        if method == "repo.searchRefs":
            return {"ok": False, "error": {"code": "invalid_argument", "message": "Missing repo selector"}}
        return {"ok": True, "result": self.results.get(method, {"ok": True}), "_meta": {"runtimeId": "scratch"}}


@pytest.fixture
def admin():
    rpc = ScratchFrames()
    chat = OrcaChat(rpc)
    guard, _ = create_app(port=PORT, lane=ChatLane(chat), resources=FakeResources(), warm=False, modules=[OrcaOnly(None)])
    with TestClient(guard, base_url=BASE) as client:
        yield client, rpc


def test_scoped_world_projects_workspace_and_vault_rpc_records(admin):
    client, rpc = admin
    body = client.get("/api/world", params={"home": "orca", "kind": "workspace,project,projectHostSetup,vaultRecord"}).json()
    by = {(row["ref"]["kind"], row["ref"]["id"]): row for row in body["entities"]}
    main = by["workspace", "r::/tmp/repo"]["entity"]
    assert main["flags"]["pinned"] and main["isMainWorktree"] and main["project"] == "repo:r"
    assert by["workspace", "folder:f"]["entity"]["kind"] == "folder"
    assert by["project", "repo:r"]["entity"]["repos"] == ["r"]
    assert by["projectHostSetup", "setup"]["entity"]["state"] == "ready"
    assert by["vaultRecord", "v"]["entity"]["nativeId"] == "native"
    for (kind, _), row in by.items():
        REF.validate(row["ref"])
        schema = {"workspace": "Workspace", "project": "Project", "projectHostSetup": "ProjectHostSetup",
                  "vaultRecord": "VaultRecord"}[kind]
        world_check.validator(REGISTRY, "world.schema.json#/$defs/" + schema).validate(row["entity"])
    assert ("orchestration.runList", {}) not in rpc.calls


def test_world_vault_hit_retains_transcript_and_orca_provenance(admin):
    client, _ = admin
    body = client.get("/api/world", params={"home": "orca", "kind": "vaultSearchHit", "query": "scratch"}).json()
    [row] = body["entities"]
    value = row["entity"]
    assert value["transcript"]["filePath"] == "/tmp/rollout.jsonl"
    assert value["source"]["name"] == "aiVault.searchSessions"
    assert "/tmp/rollout.jsonl" in row["ref"]["id"]
    world_check.validator(REGISTRY, "world.schema.json#/$defs/VaultSearchHit").validate(value)


def test_saved_resume_uses_the_recording_workspace_and_provider_identity(admin):
    client, rpc = admin
    record = rpc.results["aiVault.listSessions"]["sessions"][0]
    record.update(cwd="/tmp/repo/subfolder", executionHostId="local", messageCount=2)
    rpc.results["agentSession.createSupport"] = {"supported": True}
    rpc.results["agentSession.create"] = {"ok": True, "value": {"tabId": "host-tab"}}
    target = {"home": "orca", "kind": "vaultRecord", "id": "v"}
    action = {"operation": "invoke", "action": "history.resumeInChat", "target": target}
    result = client.post("/api/commands", json=action, headers=ORIGIN).json()
    assert result["ok"], result
    create = next(params for method, params in rpc.calls if method == "agentSession.create")
    assert create["resumeFrom"] == {"providerSessionId": "native"}
    assert create["worktree"] == "id:r::/tmp/repo"
    assert result["result"]["view"] == {"sessionId": create["envelope"]["sessionId"], "worktreeId": "r::/tmp/repo"}


def test_saved_handoff_offers_the_workspaces_agents_and_launches_the_choice(admin):
    client, rpc = admin
    record = rpc.results["aiVault.listSessions"]["sessions"][0]
    record.update(cwd="/tmp/repo", executionHostId="local", filePath="/saved/transcript.jsonl",
                  agent="claude", lastUserPrompt="handoff context")
    rpc.results.update({
        "agentSession.agents": {"agents": [{"agent": "codex"}, {"agent": "claude"}]},
        "preflight.detectAgents": {"agents": ["codex"]},
        "settings.getAgentLaunch": {"settings": {"defaultTuiAgent": "codex"}},
        "agent.launch": {"outcome": {"kind": "structured", "sessionId": "destination"}},
    })
    target = {"home": "orca", "kind": "vaultRecord", "id": "v"}

    def command(name, arguments=None):
        result = client.post("/api/commands", headers=ORIGIN, json={
            "operation": "invoke", "action": name, "target": target, "arguments": arguments or {},
        }).json()
        assert result["ok"], result
        return result["result"]["view"]

    prepared = command("history.prepareHandoff")
    assert prepared["agents"] == ["codex"]
    assert prepared["request"]["source"]["lastPrompt"] == "handoff context"
    assert not any(method == "agent.launch" for method, _ in rpc.calls)
    assert command("history.startHandoff", {"agent": "codex", "prompt": "Continue this"})["sessionId"] == "destination"
    launch = next(params for method, params in rpc.calls if method == "agent.launch")
    assert launch["target"] == {"kind": "existing", "worktree": "r::/tmp/repo"}
    assert launch["surface"] == "chat"
    assert launch["cwd"] == "/tmp/repo"


def test_world_federation_snapshot_uses_the_selected_dispatch(admin):
    client, rpc = admin
    body = client.get("/api/world", params={"home": "orca", "kind": "federationWorker", "dispatch": "ctx_1"}).json()
    [row] = body["entities"]
    assert rpc.calls == [("orchestration.federationShow", {"dispatchId": "ctx_1"})]
    assert row["entity"]["observation"]["exactWorker"] is False
    world_check.validator(REGISTRY, "world.schema.json#/$defs/FederationWorker").validate(row["entity"])


def test_world_reads_run_rows_without_consuming_mail(admin):
    client, rpc = admin
    body = client.get("/api/world", params={"home": "orca", "kind": "run,task,dispatch,worker,gate,message",
                                           "run": "run_1"}).json()
    by = {row["ref"]["kind"]: row["entity"] for row in body["entities"]}
    assert by["run"]["id"] == "run_1"
    assert by["task"]["deps"] == ["task_0"]
    assert by["dispatch"]["task"] == "task_1"
    assert by["worker"]["dispatch"] == "ctx_1"
    assert by["gate"]["options"] == ["yes"]
    assert by["message"]["from"] == "run:run_1"
    assert ("orchestration.taskList", {"run": "run_1"}) in rpc.calls
    assert not any(method == "orchestration.check" for method, _ in rpc.calls)


def test_home_commands_preserve_orca_arguments_results_and_refuse_agent_writes(admin):
    client, rpc = admin
    agent = {**ORIGIN, "Authorization": "Bearer scratch"}
    listing = {c["name"]: c for c in client.get("/api/commands", headers=agent).json()["result"]["commands"]}
    for action in ("worktree.set", "orchestration.check"):  # the agent's (world/agency-rules.json A1)
        assert listing[action]["support"]["state"] == "supported"
    for action in ("aiVault.setSearchEnabled", "orchestration.send", "orchestration.dispatch"):
        assert listing[action]["support"]["state"] == "denied"
        denied = client.post("/api/commands", headers=agent, json={"operation": "invoke", "action": action}).json()
        assert denied["code"] == "action_unavailable"
    assert not rpc.calls

    def invoke(action, arguments, headers=ORIGIN):
        answer = client.post("/api/commands", headers=headers,
                             json={"operation": "invoke", "action": action, "arguments": arguments}).json()
        ANSWER.validate(answer)
        return answer

    params = {"projectId": "repo:r", "branch": "main"}
    assert invoke("worktree.prefetchCreateBase", params)["result"]["view"] is None
    assert rpc.calls[-1] == ("worktree.prefetchCreateBase", params)
    assert invoke("repo.show", {"repo": "id:r"}, agent)["ok"]
    assert invoke("repo.searchRefs", {})["result"]["homeCode"] == "invalid_argument"
    assert invoke("worktree.set", {"worktree": "id:r::/tmp/repo", "isPinned": True})["ok"]
    assert not invoke("some.unlistedMethod", {})["ok"]
    call = {"operation": "invoke", "action": "orchestration.runCreate",
            "operationId": "3989fed7-4d47-480f-93b4-3ecbb9ee6d54", "arguments": {"from": "term_1", "objective": "Scratch"}}
    assert client.post("/api/commands", headers=ORIGIN, json=call).json()["ok"]
    assert rpc.envelopes[-1] == {"orchestration_contract_version": 1,
                                "orchestration_request_id": call["operationId"]}


def test_workspace_event_keeps_the_typed_change_and_a_crew_frame_is_ignored():
    """Orca 1.4.287 removed orchestration.crewSubscribe; a frame of it from an older Orca changes nothing."""
    state = LiveState()
    change = {"type": "worktreeRowsChanged", "keys": ["wt2:local:1"]}
    events = state.apply({"t": "frame", "stream": "runtime.clientEvents.subscribe", "result": change})
    assert events == [{"type": "workspaces", "change": change}]
    stream = {"t": "frame", "stream": "orchestration.crewSubscribe", "key": "crew:codex_1"}
    for result in ({"type": "begin", "status": "ok"}, {"type": "complete"}):
        assert state.apply({**stream, "result": result}) == []
    assert state.view()["crew"] == {}


def test_orca_crew_in_the_world_asks_orca_for_nothing(admin, monkeypatch):
    client, rpc = admin
    from fire_engine import orca_live

    monkeypatch.setattr(orca_live, "_hub", orca_live.OrcaLive(None))
    before = len(rpc.calls)
    body = client.get("/api/world", params={"home": "orca", "kind": "crew", "party": "run:run_1"}).json()
    assert body["entities"] == [] and len(rpc.calls) == before


def test_world_pages_a_long_list_and_drops_what_the_view_does_not_read(admin):
    client, rpc = admin
    rpc.results["aiVault.listSessions"] = {"sessions": [
        {"id": f"v{i}", "sessionId": f"native{i}", "agent": "codex", "title": f"Saved {i}", "titleKind": "named"}
        for i in range(7)]}
    whole = client.get("/api/world", params={"home": "orca", "kind": "vaultRecord"}).json()
    assert "page" not in whole and len(whole["entities"]) == 7 and "raw" in whole["entities"][0]["entity"]
    first = client.get("/api/world", params={"home": "orca", "kind": "vaultRecord", "limit": 3, "omit": "raw"}).json()
    assert first["page"] == {"offset": 0, "limit": 3, "total": 7}
    assert [row["ref"]["id"] for row in first["entities"]] == ["v0", "v1", "v2"]
    assert all("raw" not in row["entity"] and row["entity"]["title"] for row in first["entities"])
    last = client.get("/api/world", params={"home": "orca", "kind": "vaultRecord", "limit": 3, "offset": 6}).json()
    assert [row["ref"]["id"] for row in last["entities"]] == ["v6"] and last["page"]["total"] == 7
    for params in ({"limit": 0}, {"limit": 5000}, {"offset": -1}, {"omit": "id"}, {"omit": "raw,a b"}):
        assert client.get("/api/world", params={"home": "orca", "kind": "vaultRecord", **params}).status_code == 400


def test_world_narrows_saved_sessions_to_the_scope_as_orca_does(admin):
    client, rpc = admin
    client.get("/api/world", params={"home": "orca", "kind": "vaultRecord", "scopePath": ["/tmp/repo", "/tmp/other"]})
    assert ("aiVault.listSessions", {"scopePaths": ["/tmp/repo", "/tmp/other"], "scopeOnly": True}) in rpc.calls
    client.get("/api/world", params={"home": "orca", "kind": "vaultRecord"})
    assert rpc.calls[-1] == ("aiVault.listSessions", {})


RESUME = {"operation": "invoke", "action": "history.resumeInTerminal",
          "target": {"home": "orca", "kind": "vaultRecord", "id": "v"}}
LINE = "cd '/tmp/repo/subfolder' && codex resume 'native'"


def _saved(rpc, **fields) -> dict:
    """A session a terminal agent left, and an Orca that can resume it (as 1.4.274, 1.4.315 and 1.4.322 answered)."""
    row = rpc.results["aiVault.listSessions"]["sessions"][0]
    row.update(cwd="/tmp/repo", executionHostId="local", messageCount=2, filePath="/tmp/saved.jsonl", codexHome=None,
               resumeCommand=LINE)
    row.update(fields)
    rpc.results["aiVault.prepareSessionResume"] = {"useRealCodexHome": False}
    rpc.results["terminal.ensureAgentSession"] = {"terminal": {"handle": "pty-by-id"}, "disposition": "created"}
    rpc.results["session.tabs.createTerminal"] = {"tab": {"id": "tab", "terminal": "pty-by-line"}}
    return row


def _asked(rpc, method):
    return [params for name, params in rpc.calls if name == method]


def test_terminal_resume_is_orcas_own_in_the_workspaces_folder(admin):
    """Orca plans the line itself, from the user's launch settings: no file of Orca's is read."""
    client, rpc = admin
    row = _saved(rpc)
    answer = client.post("/api/commands", json=RESUME, headers=ORIGIN).json()
    assert answer["ok"], answer
    assert answer["result"]["view"] == {"terminal": "pty-by-id", "workspace": "r::/tmp/repo"}
    methods = [method for method, _ in rpc.calls]
    assert methods.index("aiVault.prepareSessionResume") < methods.index("terminal.ensureAgentSession")
    assert _asked(rpc, "terminal.ensureAgentSession") == [{
        "kind": "explicit", "worktree": "id:r::/tmp/repo", "agent": "codex", "presentation": "background",
        "providerSession": {"key": "session_id", "id": "native", "transcriptPath": "/tmp/saved.jsonl"}}]
    assert "session.tabs.createTerminal" not in methods

    row["codexHome"] = "/tmp/managed"
    rpc.calls.clear()
    assert not client.post("/api/commands", json=RESUME, headers=ORIGIN).json()["ok"]
    assert not {"terminal.ensureAgentSession", "session.tabs.createTerminal"} & {method for method, _ in rpc.calls}


def test_terminal_resume_in_a_subfolder_runs_orcas_line_there(admin):
    """Orca's own resume opens in the workspace's folder, and an agent finds its session by the folder."""
    client, rpc = admin
    _saved(rpc, cwd="/tmp/repo/subfolder")
    answer = client.post("/api/commands", json=RESUME, headers=ORIGIN).json()
    assert answer["ok"] and answer["result"]["view"]["terminal"] == "pty-by-line", answer
    assert not _asked(rpc, "terminal.ensureAgentSession")
    create, = _asked(rpc, "session.tabs.createTerminal")
    assert create["worktree"] == "id:r::/tmp/repo" and create["cwd"] == "/tmp/repo/subfolder"
    assert create["command"] == LINE + " -c check_for_update_on_startup=false"
    assert create["launchAgent"] == "codex" and create["envToDelete"] == ["CODEX_HOME", "ORCA_CODEX_HOME"]
    assert create["resumeProviderSession"] == {"key": "session_id", "id": "native"}


@pytest.mark.parametrize("refusal", [
    {"code": "method_not_found", "message": "Unknown method: terminal.ensureAgentSession"},
    {"code": "invalid_argument", "message": "Provider session is not resumable for this agent"},
    {"code": "runtime_error", "message": "agent_session_legacy_required"},
])
def test_terminal_resume_falls_back_to_orcas_line_when_it_wont_resume_by_id(admin, refusal):
    client, rpc = admin
    _saved(rpc)
    rpc.failures = {"terminal.ensureAgentSession": refusal}
    answer = client.post("/api/commands", json=RESUME, headers=ORIGIN).json()
    assert answer["ok"] and answer["result"]["view"]["terminal"] == "pty-by-line", answer


def test_terminal_resume_says_why_orca_refused_and_starts_nothing_else(admin):
    client, rpc = admin
    _saved(rpc)
    said = "Selected agent is disabled. Choose an enabled agent before resuming."
    rpc.failures = {"terminal.ensureAgentSession": {"code": "runtime_error", "message": said}}
    refused = client.post("/api/history/resume-terminal", json={"record": "v"}, headers=ORIGIN)
    assert refused.status_code == 409 and refused.json()["error"] == said
    assert not _asked(rpc, "session.tabs.createTerminal")


def test_continue_in_terminal_asks_orca_to_fork_the_chat_as_its_paired_clients_do(admin):
    client, rpc = admin
    rpc.results["session.tabs.createTerminal"] = {"tab": {"id": "tab", "terminal": "pty-fork"}}
    body = {"chat": "c-1", "workspace": "r::/tmp/repo"}
    answer = client.post("/api/history/continue-in-terminal", json=body, headers=ORIGIN)
    assert answer.status_code == 200, answer.text
    assert answer.json() == {"terminal": "pty-fork", "workspace": "r::/tmp/repo"}
    create = next(params for method, params in rpc.calls if method == "session.tabs.createTerminal")
    # Orca's createMobileChatForkTerminal plans the CLI's fork itself; a fork carries no command of Fire's.
    assert create["worktree"] == "id:r::/tmp/repo" and create["sourceChatFork"] == {"sessionId": "c-1"}
    assert create["clientMutationId"].startswith("fire-fork-")
    assert not {"command", "env", "cwd", "launchAgent", "launchConfig"} & set(create)
    rpc.results["session.tabs.createTerminal"] = {"tab": {"id": "tab"}}
    assert client.post("/api/history/continue-in-terminal", json=body, headers=ORIGIN).status_code == 409
    assert client.post("/api/history/continue-in-terminal", json={"chat": "c-1"}, headers=ORIGIN).status_code == 422


def test_folder_workspace_creation_uses_local_group_and_returns_workspace_key(admin):
    client, rpc = admin
    rpc.results["projectGroup.list"] = {"groups": [{"id": "notes", "name": "Notes", "parentPath": "/tmp/notes"}]}
    rpc.results["folderWorkspace.create"] = {"folderWorkspace": {"id": "journal", "name": "Journal"}}
    action = {"operation": "invoke", "action": "workspaces.createFolder",
              "arguments": {"name": "Journal", "project": "notes", "path": ""}}
    answer = client.post("/api/commands", json=action, headers=ORIGIN).json()
    assert answer["ok"], answer
    assert answer["result"]["view"] == {"workspace": "folder:journal"}
    assert ("folderWorkspace.create", {"projectGroupId": "notes", "name": "Journal"}) in rpc.calls

    rpc.results["projectGroup.list"]["groups"][0]["connectionId"] = "ssh"
    rpc.calls.clear()
    assert not client.post("/api/commands", json=action, headers=ORIGIN).json()["ok"]
    assert "folderWorkspace.create" not in [method for method, _ in rpc.calls]


def test_terminal_resume_uses_the_displayed_folder_when_cwds_match(admin):
    client, rpc = admin
    _saved(rpc, cwd="/tmp/notes/outline")
    rpc.results["folderWorkspace.list"]["folderWorkspaces"] = [
        {"id": "old", "folderPath": "/tmp/notes"},
        {"id": "displayed", "folderPath": "/tmp/notes"},
        {"id": "unrelated", "folderPath": "/tmp/elsewhere"},
    ]
    request = {"operation": "invoke", "action": "history.resumeInTerminal",
               "target": {"home": "orca", "kind": "vaultRecord", "id": "v"},
               "arguments": {"workspace": "folder:displayed"}}
    result = client.post("/api/commands", json=request, headers=ORIGIN).json()
    assert result["ok"], result
    assert result["result"]["view"]["workspace"] == "folder:displayed"
    request["arguments"]["workspace"] = "folder:unrelated"
    assert not client.post("/api/commands", json=request, headers=ORIGIN).json()["ok"]


def test_agent_cannot_launch_a_folder_agent_through_either_start_address(admin):
    client, rpc = admin
    expected = {"home": "orca", "kind": "workspace", "id": "folder:notes"}
    caller = {**ORIGIN, "Authorization": "Bearer scratch-agent"}
    commands = [
        {"action": "workspaces.startFolderAgent", "target": expected, "arguments": {"agent": "codex"}},
        {"action": "chats.start", "arguments": {"worktree": "folder:notes", "agent": "codex"}},
    ]
    for command in commands:
        assert not client.post("/api/commands", json={"operation": "invoke", **command}, headers=caller).json()["ok"]
    assert client.post("/api/workspaces/start", json={"worktree": "folder:notes", "agent": "codex"}, headers=caller).status_code == 403
    assert not any(method == "agent.launch" for method, _ in rpc.calls)
