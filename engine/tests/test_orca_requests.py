from types import SimpleNamespace

from fastapi import FastAPI
from fastapi.testclient import TestClient

from fire_engine import orca_live
from fire_engine.orca_chat import OrcaChat, payload_fingerprint


CHAT = "codex_scratch"


class Host:
    def __init__(self):
        self.writes = []
        self.pending = {"question": 3, "sibling": 1}

    async def call(self, method, params, *, timeout_s):
        if method == "agentSession.history":
            return {"ok": True, "result": {"page": {"fence": 7}}}
        self.writes.append((method, params))
        target = params.get("prompt", params)
        item = target.get("itemId")
        if item and self.pending.get(item) != target.get("expectedRevision"):
            return {"ok": True, "result": {"ok": False, "error": {"code": "stale_revision"}}}
        self.pending.pop(item, None)
        return {"ok": True, "result": {"ok": True, "value": {}}}


def setup_client(monkeypatch, host):
    from fire_engine import orca_requests

    def require_allowed(chat):
        assert chat == CHAT

    async def person_write(method, params):  # Orca's answer is the same over the paired window
        return await host.call(method, params, timeout_s=20)

    live = SimpleNamespace(person_write=person_write, state=SimpleNamespace(chats={CHAT: {
        "currentRequests": {"version": "v3"},
        "requestItems": [
            {"itemId": "question", "revision": 3, "body": {"kind": "question"}},
            {"itemId": "sibling", "revision": 1, "body": {"kind": "approval"}},
        ],
    }}))
    monkeypatch.setattr(orca_live, "hub", lambda: live)
    app = FastAPI()
    orca_requests.mount(app, SimpleNamespace(_chat=OrcaChat(host), _require_allowed=require_allowed))
    return TestClient(app)


def test_question_uses_the_revision_the_person_saw(monkeypatch):
    host = Host()
    client = setup_client(monkeypatch, host)
    path = f"/api/chats/{CHAT}/requests/question/answer"
    answers = [
        {"questionId": "first", "optionIds": ["yes"]},
        {"questionId": "second", "optionIds": [], "other": "Custom answer"},
    ]
    assert client.post(path, json={"expectedRevision": 2, "answers": answers}).status_code == 409
    assert not host.writes
    assert client.post(path, json={"expectedRevision": 3, "answers": answers}).status_code == 200
    method, params = host.writes[-1]
    assert method == "agentSession.respondToQuestion"
    fields = {"itemId": "question", "expectedRevision": 3, "answers": answers}
    assert params["envelope"]["payloadFingerprint"] == payload_fingerprint("agentSession.respondTo:question", CHAT, fields)
    assert params["envelope"]["expectedRuntimeFence"] == 7
    assert host.pending == {"sibling": 1}
    assert client.post(path, json={"expectedRevision": 3, "answers": answers}).status_code == 409


def test_cancel_is_scoped_to_one_request(monkeypatch):
    host = Host()
    client = setup_client(monkeypatch, host)
    result = client.post(f"/api/chats/{CHAT}/requests/question/cancel", json={"expectedRevision": 3})
    assert result.status_code == 200
    method, params = host.writes[-1]
    assert method == "agentSession.cancel"
    assert params["prompt"] == {"itemId": "question", "expectedRevision": 3}
    assert "scope" not in params and "turnId" not in params
    assert host.pending == {"sibling": 1}


def test_background_stop_names_both_turn_and_task(monkeypatch):
    host = Host()
    client = setup_client(monkeypatch, host)
    route = f"/api/chats/{CHAT}/tasks/stop"
    assert client.post(route, json={}).status_code == 422
    assert client.post(route, json={"taskId": "child"}).status_code == 200
    method, params = host.writes[-1]
    assert method == "agentSession.cancel"
    assert {key: params[key] for key in ("scope", "turnId", "taskId")} == {
        "scope": "background-tasks", "turnId": "background-tasks", "taskId": "child",
    }


def test_command_keeps_clear_confirmation_outside_the_host_fingerprint(monkeypatch):
    host = Host()
    client = setup_client(monkeypatch, host)
    route = f"/api/chats/{CHAT}/conversation-command"
    assert client.post(route, json={"command": "clear"}).status_code == 400
    assert client.post(route, json={"command": "clear", "confirm": True}).status_code == 200
    assert set(host.writes[-1][1]) == {"command", "envelope"}


def test_live_request_snapshot_is_published_separately_from_journal_items():
    state = orca_live.LiveState()
    state.chats[CHAT] = {"currentRequests": {"version": "v3"}}
    item = {"itemId": "second", "revision": 4, "body": {"kind": "question", "question": "Choose"}}
    frames = state.apply({"t": "approvals", "key": f"chat:{CHAT}", "marker": {
        "sessionId": CHAT, "version": "v3",
    }, "items": [item]})
    assert frames[0]["requestItems"] == [item]
    assert frames[0]["items"] == []


def test_rewind_reset_replaces_the_selected_lane_journal():
    from fire_engine.lane import ChatLane, ChatSelected, _Selection
    from fire_engine.orca_chat import ChatInfo

    lane = ChatLane(allowed=None)
    chat = ChatInfo(CHAT, "Scratch", "codex", "work", None, True)
    lane._sel = _Selection(chat=chat, items={
        "old": {"itemId": "old", "sequence": 2, "body": {"kind": "message", "role": "user"}},
    })
    queue = lane.subscribe()
    state = SimpleNamespace(chats={CHAT: {
        "items": {"retained": {"itemId": "retained", "sequence": 1, "body": {"kind": "message", "role": "user"}}},
        "cursor": {"epoch": "after", "sequence": 1},
        "working": False,
    }})
    lane.on_live(SimpleNamespace(state=state), {"type": "chat", "reset": True, "chat": {"sessionId": CHAT}})
    assert [item["itemId"] for item in lane.snapshot_items()] == ["retained"]
    assert isinstance(queue.get_nowait(), ChatSelected)


class OrchestrationHost:
    """Orca's orchestration methods as the worker chip calls them; refuses an answer to a closed prompt. ``via`` says
    which way each call went: "socket" (the engine's Orca socket) or "person" (the paired window, as the person)."""

    def __init__(self):
        self.calls = []
        self.via = []

    async def call(self, method, params, *, timeout_s):
        self.via.append("socket")
        return self.answer(method, params)

    async def person_write(self, method, params):
        self.via.append("person")
        return self.answer(method, params)

    def answer(self, method, params):
        self.calls.append((method, params))
        if method == "orchestration.approvalAnswer" and params["prompt"] == "closed":
            return {"ok": False, "error": {"code": "approval_not_open", "message": "not open"}}
        return {"ok": True, "result": {"revision": 4} if method == "orchestration.workerDockRead" else {}}


def setup_orchestration(monkeypatch, approvals):
    from fire_engine import orca_requests

    host = OrchestrationHost()
    live = SimpleNamespace(state=SimpleNamespace(chats={}, worker_approvals={CHAT: approvals}),
                           person_write=host.person_write)
    monkeypatch.setattr(orca_live, "hub", lambda: live)
    app = FastAPI()
    orca_requests.mount(app, SimpleNamespace(_chat=OrcaChat(host), _require_allowed=lambda chat: None))
    return TestClient(app), host


def test_the_worker_chip_writes_name_this_chats_own_party(monkeypatch):
    """Orca 1.4.309 use-worker-dock-owner-actions.ts and use-structured-agent-session-stop.ts, the same params."""
    client, host = setup_orchestration(monkeypatch, [])
    party = f"orca_session_id:{CHAT}"
    assert client.post(f"/api/chats/{CHAT}/worker-dock/stop", json={"dispatch": "ctx_1", "requestId": "r1"}).json() == {
        "ok": True, "value": {}}
    assert host.calls[-1] == ("orchestration.workerDockStop", {"party": party, "dispatch": "ctx_1", "requestId": "r1"})
    client.post(f"/api/chats/{CHAT}/worker-dock/acknowledge", json={"settlements": [{"dispatchId": "ctx_1", "settlement": "s1"}]})
    assert host.calls[-1] == ("orchestration.workerDockAcknowledge", {
        "party": party, "settlements": [{"dispatchId": "ctx_1", "settlement": "s1"}], "acknowledged": True})
    assert client.post(f"/api/chats/{CHAT}/worker-dock/read", json={"anchor": "a", "revision": 3}).json()["value"] == {"revision": 4}
    assert host.calls[-1] == ("orchestration.workerDockRead", {"party": party, "currentOnly": True, "revision": 3, "anchor": "a"})
    # Stop and Clear go as the person over the paired window; the read over the socket.
    assert host.via == ["person", "person", "socket"]
    # A party is never taken from the page.
    assert client.post(f"/api/chats/{CHAT}/worker-dock/stop",
                       json={"dispatch": "ctx_1", "requestId": "r1", "party": "orca_session_id:other"}).status_code == 422


def test_a_worker_approval_is_answered_only_while_this_chat_holds_it(monkeypatch):
    held = [{"approval": {"approvalId": "p1", "worker": {"dispatchId": "ctx_1"}}},
            {"approval": {"approvalId": "closed", "worker": {"dispatchId": "ctx_1"}}}]
    client, host = setup_orchestration(monkeypatch, held)
    path = f"/api/chats/{CHAT}/worker-approvals/answer"
    assert client.post(path, json={"dispatch": "ctx_9", "prompt": "p1", "decision": "allow"}).json()["code"] == "approval_not_open"
    assert host.calls == []
    assert client.post(path, json={"dispatch": "ctx_1", "prompt": "p1", "decision": "deny", "reason": "Denied by the owner."}).json() == {
        "ok": True, "value": {}}
    assert host.calls[-1] == ("orchestration.approvalAnswer", {
        "dispatch": "ctx_1", "prompt": "p1", "decision": "deny", "reason": "Denied by the owner."})
    assert host.via == ["person"]
    refused = client.post(path, json={"dispatch": "ctx_1", "prompt": "closed", "decision": "allow"})
    assert refused.status_code == 409 and refused.json()["code"] == "approval_not_open"


def test_an_agents_call_cannot_stop_clear_or_answer_for_the_user(monkeypatch):
    """Orca keeps Stop, Clear and approval answers from its CLI (worker-approval-access.ts); Fire keeps them from its
    agents: a call with the agent token (window tools, the agents' door) is refused and nothing reaches Orca."""
    held = [{"approval": {"approvalId": "p1", "worker": {"dispatchId": "ctx_1"}}}]
    client, host = setup_orchestration(monkeypatch, held)
    agent = {"Authorization": "Bearer agent-token"}
    for path, body in (
        ("worker-dock/stop", {"dispatch": "ctx_1", "requestId": "r1"}),
        ("worker-dock/acknowledge", {"settlements": [{"dispatchId": "ctx_1", "settlement": "s1"}]}),
        ("worker-approvals/answer", {"dispatch": "ctx_1", "prompt": "p1", "decision": "allow"}),
        ("tasks/stop", {"taskId": "t1"}),
        ("tasks/stop-all", {}),
    ):
        refused = client.post(f"/api/chats/{CHAT}/{path}", json=body, headers=agent)
        assert refused.status_code == 403, path
    assert host.calls == [] and host.via == []


class SwitchHost:
    """An Orca that switches agents: status.get lists the capabilities; commands and sends are recorded."""

    def __init__(self, capabilities=("agent-session.switch-provider.v2", "agent-session.picked-agent-commands.v1")):
        self.calls = []
        self.capabilities = list(capabilities)

    async def call(self, method, params, *, timeout_s):
        self.calls.append((method, params))
        if method == "status.get":
            return {"ok": True, "result": {"capabilities": self.capabilities}}
        if method == "agentSession.commands":
            return {"ok": True, "result": {"commands": []}}
        raise AssertionError(method)


def setup_switch_client(monkeypatch, host):
    from fire_engine import orca_requests

    live = SimpleNamespace(state=SimpleNamespace(chats={}, status={CHAT: {"agent": "codex"}}, runtime_id="r1"))
    monkeypatch.setattr(orca_live, "hub", lambda: live)
    app = FastAPI()
    chat = OrcaChat(host)

    async def workspace_agents(worktree):
        return ["codex", "claude"]

    async def chat_tab(session_id):
        return "repo::/work", {"sessionId": session_id}

    chat._chat_tab = chat_tab
    orca_requests.mount(app, SimpleNamespace(_chat=chat, _require_allowed=lambda c: None, workspace_agents=workspace_agents))
    return TestClient(app), chat


def test_the_agent_pick_reads_and_writes_for_the_users_window_only(monkeypatch):
    host = SwitchHost()
    client, chat = setup_switch_client(monkeypatch, host)
    path = f"/api/chats/{CHAT}/agent-pick"
    # The composer's read of a chat with no pick asks Orca nothing.
    assert client.get(path).json() == {"activeAgent": None, "pick": None} and host.calls == []
    assert client.get(path, params={"agents": "true"}).json() == {
        "supported": True, "activeAgent": "codex", "pick": None, "worktree": "repo::/work", "agents": ["codex", "claude"]}
    # An agent's call never picks for the user (the same guard as every write here).
    refused = client.post(path, json={"agent": "claude"}, headers={"Authorization": "Bearer agent-token"})
    assert refused.status_code == 403 and CHAT not in chat._picks
    picked = client.post(path, json={"agent": "claude", "options": {"model": "opus"}, "modelLabel": "Opus"}).json()
    assert picked["pick"] == {"agent": "claude", "options": {"model": "opus"}, "modelLabel": "Opus", "pickedFromAgent": "codex"}
    assert client.get(path).json() == {"activeAgent": "codex", "pick": picked["pick"]}
    # The composer's commands are the picked agent's (use-native-chat-picked-agent-commands.ts).
    client.get(f"/api/chats/{CHAT}/commands")
    assert host.calls[-1] == ("agentSession.commands", {"sessionId": CHAT, "pickedAgent": {"agent": "claude"}})
    assert client.post(path, json={"agent": "codex"}).json()["pick"] is None
    client.get(f"/api/chats/{CHAT}/commands")
    assert host.calls[-1] == ("agentSession.commands", {"sessionId": CHAT})


def test_an_orca_without_switching_offers_none(monkeypatch):
    client, chat = setup_switch_client(monkeypatch, SwitchHost(capabilities=()))
    path = f"/api/chats/{CHAT}/agent-pick"
    assert client.get(path, params={"agents": "true"}).json() == {"supported": False, "activeAgent": "codex", "pick": None}
    refused = client.post(path, json={"agent": "claude"})
    assert refused.status_code == 409 and refused.json()["code"] == "switch_unavailable"


class CliUpdateHost:
    """A fake Orca for the CLI update section: the check answers, the run is recorded and never runs anything."""

    def __init__(self):
        self.calls = []

    async def call(self, method, params, *, timeout_s):
        self.calls.append((method, params, timeout_s))
        if method == "agentCliUpdate.check":
            return {"ok": True, "result": {"updates": [], "current": params["agents"]}}
        if method == "agentCliUpdate.run":
            return {"ok": True, "result": {"ok": False, "output": "fake: nothing ran", "command": "codex update"}}
        raise AssertionError(method)


def test_the_cli_update_check_is_a_read_and_the_run_is_the_users_own(monkeypatch):
    host = CliUpdateHost()
    client, _ = setup_switch_client(monkeypatch, host)
    check = f"/api/chats/{CHAT}/cli-update"
    assert client.get(check, params={"agent": "codex", "refresh": "true"}).json() == {"updates": [], "current": ["codex"]}
    assert client.get(check, params={"agent": "claude"}).status_code == 200
    assert [(m, p) for m, p, _ in host.calls] == [
        ("agentCliUpdate.check", {"agents": ["codex"], "refreshModelList": True}),
        ("agentCliUpdate.check", {"agents": ["claude"]}),
    ]
    assert host.calls[0][2] == 120.0  # Orca's own check limit
    assert client.get(check, params={"agent": "Bad Agent"}).status_code == 400
    # An agent's call to the run is refused before Orca is asked; so is a name that isn't an agent's.
    host.calls.clear()
    run = f"/api/chats/{CHAT}/cli-update/run"
    refused = client.post(run, json={"agent": "codex"}, headers={"Authorization": "Bearer agent-token"})
    assert refused.status_code == 403 and host.calls == []
    assert client.post(run, json={"agent": "codex; rm -rf /"}).status_code == 422 and host.calls == []
    # The user's press reaches Orca once, with Orca's own run limit; its answer comes back as Orca gave it.
    ran = client.post(run, json={"agent": "codex"})
    assert ran.json() == {"ok": False, "output": "fake: nothing ran", "command": "codex update"}
    assert host.calls == [("agentCliUpdate.run", {"agent": "codex"}, 720.0)]
