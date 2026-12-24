"""The automation and integration command boundary, against Orca-shaped frames."""
import pytest

from fastapi.testclient import TestClient

from conftest import FakeOrcaChat, FakeResources
from fire_engine.app import create_app
from fire_engine.lane import ChatLane

BASE = "http://127.0.0.1:8849"
USER = {"Origin": BASE}
AGENT = {**USER, "Authorization": "Bearer agent-token"}


class RecordedRpc:
    def __init__(self):
        self.calls = []

    async def call(self, method, params, *, timeout_s):
        self.calls.append((method, params))
        results = {
            "automation.list": {"automations": [{"id": "a1", "agentId": "codex", "name": "Daily", "rrule": "FREQ=DAILY"}],
                                "items": [{"automationId": "a1", "selector": {"kind": "self"}}], "orphanCount": 0},
            "automation.runs": {"runs": [{"id": "r1", "automationId": "a1", "status": "completed", "scheduledAt": 17}]},
            "github.repoSlug": None,
            "github.prComments": [
                {"author": "Ada", "body": "Looks good."},
                {"author": "worker", "isBot": True},
                {"author": "builder[bot]"},
                {"author": "coderabbitai", "isBot": False},
                {"author": "Fixture Reviewer"},
            ],
            "settings.get": {"settings": {"prBotAuthorOverrides": ["  fixture reviewer "]}},
            "github.workItemDetails": {
                "item": {"type": "issue", "number": 17, "state": "open", "author": "fixture", "labels": ["mapping"]},
                "assignees": ["fixture"], "body": "Survey the entrance.",
                "comments": [{"author": "fixture", "body": "Surveyed."}],
            },
            "github.updateIssue": {"ok": True},
            "github.addIssueComment": {"ok": True},
            "worktree.list": {"worktrees": [
                {"repoId": "other-repo", "linkedIssue": 17, "displayName": "Wrong project"},
                {"repoId": "scratch-repo", "linkedIssue": 17, "displayName": "Shoreline"},
            ]},
            "automation.update": {"automation": {"id": "a1", "enabled": False}},
        }
        if method not in results:
            return {"ok": False, "error": {"code": "runtime_error", "message": "Plugin service is not available on this runtime"}}
        return {"ok": True, "result": results[method]}


def door(*, allowed=None):
    chat = FakeOrcaChat()
    chat.rpc = RecordedRpc()
    guard, _ = create_app(port=8849, lane=ChatLane(chat, allowed=allowed), resources=FakeResources(), warm=False)
    return TestClient(guard, base_url=BASE), chat.rpc


def invoke(client, action, arguments=None, headers=USER, **extra):
    return client.post("/api/commands", json={"operation": "invoke", "action": action,
                                              "arguments": arguments or {}, **extra}, headers=headers).json()


def test_dispatch_keeps_null_and_reports_headless_refusals():
    client, rpc = door()
    with client:
        answer = invoke(client, "github.repoSlug", {"repo": "id:scratch"}, AGENT)
        assert answer["ok"] and answer["result"]["view"] is None
        assert rpc.calls == [("github.repoSlug", {"repo": "id:scratch"})]
        refused = invoke(client, "plugins.list")
        assert refused["code"] == "not_supported" and "Plugin service" in refused["message"]


def test_pull_request_comment_read_returns_audience_as_world_data():
    client, rpc = door()
    target = {"home": "orca", "kind": "githubRepository", "id": "scratch"}
    with client:
        answer = invoke(client, "github.prComments", {"repo": "id:scratch", "prNumber": 42}, target=target)
        comments = answer["result"]["view"]
        assert [row["audience"] for row in comments] == ["human", "bot", "bot", "bot", "bot"]
        assert comments[0]["body"] == "Looks good."
        assert comments[3]["isBot"] is False
        assert rpc.calls == [
            ("github.prComments", {"repo": "id:scratch", "prNumber": 42}),
            ("settings.get", {}),
        ]


def test_commands_refuse_agent_writes_and_arbitrary_rpc_names():
    client, rpc = door()
    with client:
        action = "automations.update"
        discovered = client.get("/api/commands", headers=AGENT).json()["result"]["commands"]
        assert next(c for c in discovered if c["name"] == action)["support"]["state"] == "denied"
        assert not invoke(client, action, {"id": "a1", "updates": {"enabled": False}}, AGENT)["ok"]
        assert not invoke(client, "automation.update", {"id": "a1"}, USER)["ok"]
        assert not invoke(client, "orca.rawMethod", {"method": "automation.update"}, USER)["ok"]
        assert not rpc.calls
        target = {"home": "orca", "kind": "automation", "id": "a1"}
        assert invoke(client, action, {"updates": {"enabled": False}}, target=target)["ok"]
        assert rpc.calls == [("automation.update", {"id": "a1", "updates": {"enabled": False}})]


def test_world_projects_automation_and_run_fields():
    client, rpc = door()
    with client:
        snapshot = client.get("/api/world", params={"kind": "automation,automationRun", "home": "orca"}).json()
        entities = {row["ref"]["kind"]: row["entity"] for row in snapshot["entities"]}
        assert entities["automation"]["agent"] == "codex"
        assert entities["automation"]["schedule"] == "FREQ=DAILY"
        assert entities["automation"]["owner"] == {"kind": "self"}
        assert entities["automationRun"]["automation"] == "a1"
        assert entities["automationRun"]["state"] == "completed"
        assert entities["automationRun"]["stateLabel"] == "Done" and entities["automationRun"]["automationName"] == "Daily"
        assert {method for method, _ in rpc.calls} == {"automation.list", "automation.runs", "repo.list"}
        assert ("automation.runs", {"limit": 100, "preview": True}) in rpc.calls
        empty = client.get("/api/world", params={"kind": "automation", "home": "fire"}).json()
        assert empty["entities"] == empty["unavailable"] == []


def test_world_keeps_unavailable_distinct_from_an_empty_plugin_catalog():
    client, _ = door()
    with client:
        snapshot = client.get("/api/world", params={"kind": "plugin", "home": "orca"}).json()
        assert snapshot["entities"] == []
        assert snapshot["unavailable"][0]["source"] == "plugins.list"
        assert snapshot["unavailable"][0]["status"] == 503


def test_jira_stream_only_sends_frames_for_the_request(monkeypatch):
    from fire_engine import orca_live

    live = orca_live.OrcaLive(None)
    live.connected = True
    commands = []

    def send(command):
        commands.append(command)
        if command["op"] == "integrationStream":
            key, method = command["key"], command["method"]
            base = {"t": "frame", "stream": method}
            for candidate, result in [
                ("integration:other", {"type": "chunk", "content": "other scope"}),
                (key, {"type": "chunk", "content": "{\"id\":\"J-1\"}"}),
                (key, {"type": "end"}),
            ]:
                live.on_event({**base, "key": candidate, "result": result})

    monkeypatch.setattr(live, "_send", send)
    monkeypatch.setattr(orca_live, "_hub", live)
    client, _ = door()
    with client:
        rejected = client.post("/api/world/streams/connector.watch", json={}, headers=USER)
        assert rejected.status_code == 404
        response = client.post("/api/world/streams/jira.getIssueStream", json={"key": "J-1"}, headers=AGENT)
        assert response.status_code == 200
        assert response.headers["content-type"].startswith("text/event-stream")
        assert "other scope" not in response.text and "J-1" in response.text
        assert commands[0]["params"] == {"key": "J-1"}
        assert commands[-1] == {"op": "closeIntegrationStream", "key": commands[0]["key"]}


def test_provider_error_stays_inside_the_command_answer_schema():
    from test_world_routes import ANSWER

    client, rpc = door()

    async def refuse(method, params, *, timeout_s):
        return {"ok": True, "result": {"ok": False, "code": "unsupported_provider",
                                       "error": {"message": "The scratch repo has no remote."}}}

    rpc.call = refuse
    with client:
        answer = invoke(client, "hostedReview.create", {"repo": "id:scratch"})
    ANSWER.validate(answer)
    assert answer["code"] == "refused"
    assert answer["result"]["homeCode"] == "unsupported_provider"
    assert answer["message"] == "The scratch repo has no remote."


def test_fire_no_longer_asks_orca_for_its_removed_connector_seam():
    """Orca 1.4.265 removed connector.watch/pendingPrompt/start/send/answer/cancel and the experimentalConnectors
    setting (1.4.301's settings.update refuses the key). A world read asks for none of them, their kinds and
    commands are gone, and connector.reply (still Orca's) stays."""
    import asyncio

    from fire_engine import orca_integrations

    client, rpc = door()
    asyncio.run(orca_integrations.snapshot(rpc, None, orca_integrations.Scope(), 0, lambda *failure: None))
    assert rpc.calls and not [method for method, _ in rpc.calls if method.startswith("connector.")]
    with client:
        for kind in ("externalConversation", "externalPrompt"):
            assert client.get("/api/world", params={"kind": kind}).status_code == 400
        names = {entry["name"] for entry in client.get("/api/commands", headers=USER).json()["result"]["commands"]}
        assert "connector.reply" in names
        for name in ("connector.start", "connector.send", "connector.pendingPrompt", "connector.answer",
                     "connector.cancel", "connector.watch", "connector.setSettings"):
            assert name not in names
            assert invoke(client, name, {})["code"] == "action_unavailable"
        assert not [params for method, params in rpc.calls if method == "settings.update"]


def test_tasks_scope_reads_selected_repo_and_current_standalone_provider():
    client, rpc = door()

    async def reply(method, params, *, timeout_s):
        rpc.calls.append((method, params))
        result = {
            "github.listWorkItems": {"items": [{"number": 42, "title": "Fix path", "state": "OPEN"}]},
            "gitlab.listWorkItems": {"items": []},
            "jira.readStatus": {"connected": True, "selectedSiteId": "scratch"},
            "jira.listIssues": {"issues": [{"key": "WEB-17", "summary": "Update docs", "status": {"name": "In progress"}}]},
            "linear.status": {"connected": False},
        }[method]
        return {"ok": True, "result": result}

    rpc.call = reply
    with client:
        data = client.get("/api/world", params={"home": "orca", "kind": "hostedWorkItem", "repo": "scratch-repo"}).json()
    assert not data["unavailable"]
    assert ("github.listWorkItems", {"repo": "id:scratch-repo", "limit": 50}) in rpc.calls
    assert ("jira.listIssues", {"siteId": "scratch", "limit": 50}) in rpc.calls
    assert [(row["entity"]["displayKey"], row["entity"]["title"], row["entity"]["stateLabel"]) for row in data["entities"]] == [
        ("#42", "Fix path", "Open"), ("WEB-17", "Update docs", "In progress"),
    ]


def test_an_automation_is_made_and_paused_by_the_user_only():
    client, rpc = door()

    async def reply(method, params, *, timeout_s):
        rpc.calls.append((method, params))
        return {"ok": True, "result": {"automation": {"id": "a1", "enabled": False}}}

    rpc.call = reply
    form = {"name": "Daily", "prompt": "Review notes", "agentId": "codex", "frequency": "daily", "clock": "09:00",
            "workspaceMode": "existing", "workspace": "r::/scratch", "timezone": "Europe/Berlin", "graceMinutes": "720"}
    target = {"home": "orca", "kind": "automation", "id": "a1"}
    with client:
        assert not invoke(client, "automations.add", form, headers=AGENT)["ok"]
        assert not invoke(client, "automations.edit", form, headers=AGENT, target=target)["ok"]
        assert not invoke(client, "automations.setAvailability", {"enabled": True}, headers=AGENT, target=target)["ok"]
        assert not rpc.calls
        assert invoke(client, "automations.add", form)["ok"]
        assert invoke(client, "automations.setAvailability", {"enabled": False}, target=target)["ok"]
    method, created = rpc.calls[0]
    assert method == "automation.create" and created.pop("dtstart") > 0
    assert created == {"name": "Daily", "prompt": "Review notes", "agentId": "codex", "rrule": "0 9 * * *",
                       "workspaceMode": "existing", "workspace": "id:r::/scratch", "reuseSession": False,
                       "missedRunGraceMinutes": 720, "precheck": None, "timezone": "Europe/Berlin", "enabled": True}
    assert rpc.calls[1] == ("automation.update", {"id": "a1", "updates": {"enabled": False}, "expectedOwner": {"selector": {"kind": "self"}}})


def test_github_issue_detail_is_scoped_and_reads_typed_activity():
    client, rpc = door()
    target = {"home": "orca", "kind": "hostedWorkItem", "id": "github:scratch-repo:issue:issue:17"}
    reply = invoke(client, "github.issueDetail", target=target)
    assert reply["ok"]
    assert reply["result"]["view"] == {
        "issueState": "open", "stateLabel": "Open", "openedBy": "fixture",
        "assigneeNames": "fixture", "labelNames": "mapping", "workspaceName": "Shoreline",
        "body": "Survey the entrance.", "activity": [{"role": "comment", "author": "fixture", "body": "Surveyed."}],
    }
    assert ("github.workItemDetails", {"repo": "id:scratch-repo", "number": 17, "type": "issue", "canonical": True}) in rpc.calls
    assert not invoke(client, "github.issueDetail", target={**target, "id": target["id"].replace("github:", "gitlab:")})["ok"]


def test_github_issue_writes_take_target_identity_and_refuse_agents():
    client, rpc = door()
    target = {"home": "orca", "kind": "hostedWorkItem", "id": "github:scratch-repo:issue:issue:17"}
    assert not invoke(client, "github.issuePostComment", {"body": "Local fixture."}, headers=AGENT, target=target)["ok"]
    assert not invoke(client, "github.issueSetState", {"state": "closed"}, headers=AGENT, target=target)["ok"]
    assert not rpc.calls
    assert not invoke(client, "github.issuePostComment", {"body": "Local fixture.", "number": 20}, target=target)["ok"]
    assert invoke(client, "github.issueSetState", {"state": "closed"}, target=target)["ok"]
    assert invoke(client, "github.issuePostComment", {"body": "Local fixture."}, target=target)["ok"]
    assert rpc.calls == [
        ("github.updateIssue", {"repo": "id:scratch-repo", "number": 17, "updates": {"state": "closed"}}),
        ("github.addIssueComment", {"repo": "id:scratch-repo", "number": 17, "type": "issue", "body": "Local fixture."}),
    ]

def test_issue_activity_includes_native_events_and_assignment_changes_require_an_owner():
    client, rpc = door()
    target = {"home": "orca", "kind": "hostedWorkItem", "id": "github:scratch-repo:issue:issue:17"}
    original_call = rpc.call

    async def recorded(method, params, *, timeout_s):
        if method == "github.listAssignableUsers":
            return {"ok": True, "result": [{"login": "Ada", "name": "Ada Lovelace"}]}
        result = await original_call(method, params, timeout_s=timeout_s)
        if method == "github.workItemDetails":
            result["result"]["timelineItems"] = [
                {"event": "assigned", "actor": "fixture", "assignee": "Ada", "createdAt": "2026-11-20T10:00:00Z"},
            ]
        return result

    rpc.call = recorded
    assert not invoke(client, "github.issueDetail", target=target, headers=AGENT)["ok"]
    assert not rpc.calls
    detail = invoke(client, "github.issueDetail", target=target)["result"]["view"]
    assert {"role": "event", "author": "fixture", "body": "Assigned Ada"} in detail["activity"]
    assert {"label": "Assign Ada Lovelace", "value": "add:Ada"} in detail["assigneeOptions"]
    assert not invoke(client, "github.issueAssign", {"change": "add:Ada"}, target=target, headers=AGENT)["ok"]
    assert invoke(client, "github.issueAssign", {"change": "add:Ada"}, target=target)["ok"]
    assert rpc.calls[-1] == ("github.updateIssue", {
        "repo": "id:scratch-repo", "number": 17, "updates": {"addAssignees": ["Ada"]},
    })

@pytest.mark.parametrize(("provider", "owner", "item_id", "issue", "scope", "user_field"), [
    ("linear", "linear-workspace", "uuid-22", {
        "id": "uuid-22", "identifier": "REEF-22", "title": "Check tide tables", "workspaceId": "linear-workspace",
        "url": "https://linear.app/reef/issue/REEF-22",
        "team": {"id": "team-1"}, "state": {"name": "In progress"}, "labels": ["fieldwork"],
        "assignee": {"id": "ada", "displayName": "Ada"},
    }, {"workspaceId": "linear-workspace"}, "assigneeId"),
    ("jira", "jira-site", "REEF-23", {
        "key": "REEF-23", "title": "Review tide tables", "siteId": "jira-site",
        "url": "https://jira.example/browse/REEF-23",
        "status": {"name": "To do"}, "labels": [], "assignee": {"accountId": "ada", "displayName": "Ada"},
    }, {"siteId": "jira-site"}, "assigneeAccountId"),
])
def test_recorded_provider_detail_comment_and_assignment_are_issue_scoped(provider, owner, item_id, issue, scope, user_field):
    client, rpc = door()
    selection = "id" if provider == "linear" else "key"
    comment_selection = "issueId" if provider == "linear" else "key"
    people = "linear.teamMembers" if provider == "linear" else "jira.listAssignableUsers"

    async def recorded(method, params, *, timeout_s):
        rpc.calls.append((method, params))
        reply = {
            f"{provider}.getIssue": issue,
            f"{provider}.issueComments": [{"body": "Recorded survey", "user": {"displayName": "Ada"}}],
            people: [{("id" if provider == "linear" else "accountId"): "beck", "displayName": "Beck"}],
            "worktree.list": {"worktrees": []},
            "worktree.create": {"worktree": {"id": "new-scratch-worktree"}},
            f"{provider}.addIssueComment": {"ok": True},
            f"{provider}.updateIssue": {"ok": True},
        }
        return {"ok": True, "result": reply[method]}

    rpc.call = recorded
    target = {"home": "orca", "kind": "hostedWorkItem", "id": f"{provider}:{owner}:item:{item_id}"}
    data = invoke(client, f"{provider}.taskDetail", target=target)["result"]["view"]
    assert data["assigneeNames"] == "Ada"
    assert data["activity"] == [{"role": "comment", "author": "Ada", "body": "Recorded survey"}]
    assert {"label": "Assign Beck", "value": "set:beck"} in data["assigneeOptions"]
    assert not invoke(client, f"{provider}.taskComment", {"body": "Scratch"}, target=target, headers=AGENT)["ok"]
    assert invoke(client, f"{provider}.taskComment", {"body": "Scratch"}, target=target)["ok"]
    assert invoke(client, f"{provider}.taskAssign", {"change": "set:beck"}, target=target)["ok"]
    assert rpc.calls[-2:] == [
        (f"{provider}.addIssueComment", {**scope, comment_selection: item_id, "body": "Scratch"}),
        (f"{provider}.updateIssue", {**scope, selection: item_id, "updates": {user_field: "beck"}}),
    ]
    create = {"name": "tide-tables", "repo": "scratch-repo"}
    assert not invoke(client, "workspaces.createForTask", create, target=target, headers=AGENT)["ok"]
    assert invoke(client, "workspaces.createForTask", create, target=target)["ok"]
    method, arguments = rpc.calls[-1]
    assert method == "worktree.create"
    assert arguments["repo"] == "id:scratch-repo"
    assert arguments["linkedWorkItem"]["provider"] == provider
    assert arguments["linkedWorkItem"]["url"] == issue["url"]
