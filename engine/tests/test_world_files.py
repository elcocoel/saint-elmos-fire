"""Files and editor through the world and command entry points."""

import pytest
from fastapi.testclient import TestClient

from conftest import FakeOrcaChat, FakeResources
from fire_engine.app import create_app
from fire_engine.homes.routes import OrcaOnly
from fire_engine.lane import ChatLane
from fire_engine.orca_live import OrcaLive
from test_world_routes import ANSWER, BASE, ORIGIN, PORT, REF, REGISTRY, world_check

WORKSPACE = "r1::/tmp/Fire"
SELECTOR = "id:" + WORKSPACE
TARGET = {"home": "orca", "kind": "workspace", "id": WORKSPACE}


class RecordedFiles:
    def __init__(self):
        self.calls = []

    async def call(self, method, params, **kwargs):
        self.calls.append((method, params))
        if method == "files.list":
            return {"ok": True, "result": {"worktree": WORKSPACE, "rootPath": "/tmp/Fire",
                    "files": [{"relativePath": "README.md", "basename": "README.md", "kind": "text"}],
                    "totalCount": 1, "truncated": False}}
        if method == "worktree.show":
            return {"ok": True, "result": {"worktree": {"id": WORKSPACE, "hostId": "local",
                    "identity": {"executionHostId": "local"},
                    "diffComments": [{"id": "note-1", "worktreeId": WORKSPACE, "filePath": "README.md",
                                      "source": "markdown", "body": "Clarify.", "lineNumber": 1,
                                      "createdAt": 100, "side": "modified"}]}}}
        if method == "session.tabs.list":
            return {"ok": True, "result": {"worktree": WORKSPACE, "snapshotVersion": 7,
                    "tabs": [{"id": "tab-1", "type": "markdown", "title": "README.md",
                              "filePath": "/tmp/Fire/README.md", "relativePath": "README.md",
                              "mode": "edit", "documentVersion": "file:test", "isDirty": False}]}}
        if method == "folderWorkspace.update":
            return {"ok": True, "result": {"folderWorkspace": {"id": "folder-1", "diffComments": []}}}
        if method == "files.writeIfUnchanged":
            return {"ok": True, "result": {"ok": False, "diskConflict": "changed"}}
        raise AssertionError(method)


@pytest.fixture
def file_engine():
    chat = FakeOrcaChat()
    rpc = chat.rpc = RecordedFiles()
    guard, _ = create_app(port=PORT, lane=ChatLane(chat, allowed=None), resources=FakeResources(),
                          warm=False, modules=[OrcaOnly(None)])
    with TestClient(guard, base_url=BASE) as client:
        yield client, rpc


def invoke(client, action, arguments=None, headers=ORIGIN, target=TARGET):
    return client.post("/api/commands", headers=headers, json={
        "operation": "invoke", "action": action, "arguments": arguments or {}, "target": target,
    }).json()


def test_workspace_file_read_preserves_native_paths_and_result(file_engine):
    client, rpc = file_engine
    answer = invoke(client, "files.workspaceList")
    assert answer["ok"] is True
    assert answer["result"]["view"]["files"][0]["relativePath"] == "README.md"
    assert rpc.calls == [("files.list", {"worktree": SELECTOR})]


def test_workspace_file_mutations_keep_the_disk_precondition_and_deletes_ask_the_user(file_engine):
    client, rpc = file_engine
    args = {"relativePath": "README.md", "content": "Edited.", "diskPrecondition": {"expectedSignature": "older-revision"}}
    agent = {**ORIGIN, "Authorization": "Bearer agent-token"}
    # A workspace's files are the agent's to edit (world/agency-rules.json A2); a delete is the user's to confirm.
    deleted = invoke(client, "files.delete", {"relativePath": "README.md"}, agent)
    assert deleted["code"] == "action_unavailable" and "ask your user" in deleted["message"]
    assert rpc.calls == []
    by_agent = invoke(client, "files.writeIfUnchanged", args, agent)
    assert not by_agent["ok"] and by_agent["code"] == "stale", "the agent's write meets the same disk check"
    answer = invoke(client, "files.writeIfUnchanged", args)
    ANSWER.validate(answer)
    assert not answer["ok"] and answer["code"] == "stale"
    assert answer["result"]["view"]["diskConflict"] == "changed"
    assert rpc.calls[-1] == ("files.writeIfUnchanged", {**args, "worktree": SELECTOR,
                                                     "expectedExecutionHostId": "local"})


def test_world_projects_workspace_files_review_notes_and_editor_tabs(file_engine):
    client, rpc = file_engine
    body = client.get("/api/world", params={"kind": "fileRoot,file,reviewNote,editorTab",
                                          "workspace": WORKSPACE}).json()
    assert body["ok"] and body["unavailable"] == []
    entries = {entry["ref"]["kind"]: entry for entry in body["entities"]}
    defs = {"fileRoot": "FileRoot", "file": "File", "reviewNote": "ReviewNote", "editorTab": "EditorTab"}
    assert set(entries) == set(defs)
    for kind, entry in entries.items():
        REF.validate(entry["ref"])
        world_check.validator(REGISTRY, f"world.schema.json#/$defs/{defs[kind]}").validate(entry["entity"])
        assert entry["entity"]["workspace"] == WORKSPACE
    assert entries["fileRoot"]["entity"]["totalCount"] == 1
    assert entries["file"]["entity"]["relativePath"] == "README.md"
    assert entries["reviewNote"]["entity"]["body"] == "Clarify."
    assert entries["editorTab"]["entity"]["documentVersion"] == "file:test"


def test_file_watch_keeps_native_batches_and_lifecycle_for_data_clients():
    live = OrcaLive(None)
    queue = live.watch_file_events(WORKSPACE)
    recorded = [
        {"type": "starting", "subscriptionId": "watch-1"},
        {"type": "ready", "subscriptionId": "watch-1"},
        {"type": "changed", "worktree": WORKSPACE, "events": [
            {"kind": "rename", "absolutePath": "/tmp/new", "oldAbsolutePath": "/tmp/old"},
            {"kind": "overflow", "absolutePath": "/tmp"},
        ]},
        {"type": "end"},
    ]
    for payload in recorded:
        live.on_event({"key": "files:" + WORKSPACE, "stream": "files.watch", "t": "frame", "result": payload})
        assert queue.get_nowait() == payload
    live.unwatch_file(WORKSPACE, queue)
    assert not live.file_watchers

def test_agent_cannot_mint_a_host_file_grant(file_engine):
    client, rpc = file_engine
    agent = {**ORIGIN, "Authorization": "Bearer agent-token"}
    answer = invoke(client, "files.resolveTerminalPath", {"pathText": "/tmp/other/file"}, agent)
    assert answer["code"] == "refused"
    assert rpc.calls == []


def test_direct_file_route_applies_the_same_agent_write_refusal(file_engine):
    client, rpc = file_engine
    agent = {**ORIGIN, "Authorization": "Bearer agent-token"}
    answer = client.post("/api/orca/files/files.delete", headers=agent,
                         json={"worktree": WORKSPACE, "relativePath": "README.md"})
    assert answer.status_code == 403
    assert rpc.calls == []


def test_folder_review_notes_use_folder_workspace_ownership(file_engine):
    client, rpc = file_engine
    folder_target = {**TARGET, "id": "folder:folder-1"}
    result = invoke(client, "reviewNotes.save", {"diffComments": [], "comment": "other metadata"},
                    target=folder_target)
    assert result["ok"]
    assert rpc.calls == [("folderWorkspace.update", {"folderWorkspaceId": "folder-1", "requireUniqueId": True,
                                                    "updates": {"diffComments": []}})]
