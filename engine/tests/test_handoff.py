"""Hand off to another agent: the read route and the launch route,
against a scripted Orca socket."""

from __future__ import annotations

import os

import pytest
from fastapi.testclient import TestClient

from conftest import THROWAWAY, FakeResources
from fire_engine.app import create_app
from fire_engine.chat_speech import ChatSpeech
from fire_engine.chat_voices import ChatVoices
from fire_engine.lane import ChatLane
from fire_engine.orca_chat import OrcaChat

@pytest.fixture(autouse=True)
def _no_wait_for_a_list(monkeypatch):
    """The Orca here never lists the new chat."""
    monkeypatch.setattr("fire_engine.lane.NEW_CHAT_TAB_WAIT_S", 0)


BASE = "http://127.0.0.1:8848"
ORIGIN = {"Origin": BASE}
HOME = os.path.expanduser("~")  # any home folder will do; nothing here depends on whose
WORKTREE = f"repo-1::{HOME}/projects/Fire"
OTHER = "claude_00000000_0000_0000_0000_000000000000"
NEW = "opencode_11111111_2222_3333_4444_555555555555"
WRITES = {"agent.launch", "agentSession.send", "agentSession.cancel", "agentSession.setOption",
          "agentSession.respondToApproval", "agentSession.create"}


class ScriptedRpc:
    def __init__(self, *, context=None, context_error=None, outcome=None, detected=None):
        self.calls: list[tuple[str, dict]] = []
        self.context = context if context is not None else {
            "status": "current", "capturedText": "[user] fix the sidebar", "transcriptPath": "/tmp/orca-handoff/x.txt"}
        self.context_error = context_error
        self.outcome = outcome if outcome is not None else {"kind": "structured", "sessionId": NEW, "handle": "h"}
        self.detected = detected if detected is not None else ["claude", "claude-agent-teams", "codex", "hermes", "opencode"]

    async def call(self, method, params, timeout_s=8.0):
        self.calls.append((method, params))
        ok = lambda result: {"ok": True, "result": result}  # noqa: E731
        if method == "session.tabs.listAll":
            return ok({"snapshots": [{"worktree": WORKTREE, "tabs": [
                {"type": "agent-session", "sessionId": THROWAWAY, "agent": "opencode", "title": "What Is a Mutex?"},
                {"type": "agent-session", "sessionId": OTHER, "agent": "claude", "title": "Real chat"}]}]})
        if method == "agentSession.history":
            return ok({"page": {"epoch": "epoch-1", "fence": 7, "items": []}})
        if method == "agentSession.continuationContext":
            if self.context_error:
                return {"ok": False, "error": {"message": self.context_error}}
            return ok(self.context)
        if method == "agentSession.agents":
            return ok({"agents": [{"agent": a} for a in ("pi", "codex", "claude", "grok", "opencode", "opencode2")]})
        if method == "preflight.detectAgents":
            return ok(self.detected)
        if method == "agentSession.modelCatalog":
            return ok({"origin": "probe", "listingNamesConfiguredModel": False, "models": [
                {"id": "small", "isDefault": True},
                {"id": "large", "efforts": [{"value": "low"}, {"value": "high"}], "defaultEffort": "low"}]})
        if method == "agentSession.createSupport":
            return ok({"supported": True, "seedOptions": {"model": "large", "effort": "high"}})
        if method == "agent.launch":
            return ok({"outcome": self.outcome, "worktreeId": WORKTREE, "receipt": {"detail": "chat"},
                       "prompt": {"delivery": "submit", "outcome": "journaled", "messageId": "m1"}})
        return {"ok": False, "error": {"message": f"unscripted {method}"}}

    def methods(self):
        return [method for method, _ in self.calls]


@pytest.fixture
def handoff_app(tmp_path):
    def make(**script):
        rpc = ScriptedRpc(**script)
        lane = ChatLane(OrcaChat(rpc=rpc), allowed={THROWAWAY})
        voices = ChatVoices(tmp_path)
        speech = ChatSpeech({"kokoro": voices}, tmp_path, available=lambda engine: engine == "kokoro")
        guard, _ = create_app(port=8848, lane=lane, resources=FakeResources(), warm=False,
                              chat_voices=voices, chat_speech=speech)
        return guard, rpc, lane
    return make


def test_read_returns_orcas_context_checkout_and_the_agents_that_can_take_over(handoff_app):
    guard, rpc, _ = handoff_app()
    with TestClient(guard, base_url=BASE) as client:
        body = client.get(f"/api/chats/{THROWAWAY}/handoff").json()
    assert body["status"] == "current"
    assert body["capturedText"] == "[user] fix the sidebar"
    assert body["transcriptPath"] == "/tmp/orca-handoff/x.txt"
    assert body["agent"] == "opencode" and body["title"] == "What Is a Mutex?"
    assert body["worktreeId"] == WORKTREE
    assert body["workingDirectory"] == f"{HOME}/projects/Fire"
    assert body["agents"] == ["codex", "claude", "opencode"]  # chat-capable AND installed, Orca's order
    context = next(params for method, params in rpc.calls if method == "agentSession.continuationContext")
    assert context == {"sessionId": THROWAWAY, "workspaceId": WORKTREE,
                       "expectedCursor": {"epoch": "epoch-1", "sequence": 0}}
    assert not WRITES & set(rpc.methods())


def test_read_falls_back_when_orca_cannot_give_the_context(handoff_app):
    guard, _, _ = handoff_app(context_error="method not found")
    with TestClient(guard, base_url=BASE) as client:
        response = client.get(f"/api/chats/{THROWAWAY}/handoff")
    body = response.json()
    assert response.status_code == 200
    assert body["status"] == "unavailable" and body["capturedText"] is None and "method not found" in body["error"]


def test_both_routes_refuse_chats_outside_the_allowlist(handoff_app):
    guard, rpc, _ = handoff_app()
    with TestClient(guard, base_url=BASE) as client:
        assert client.get(f"/api/chats/{OTHER}/handoff").status_code == 403
        response = client.post(f"/api/chats/{OTHER}/handoff", json={"agent": "codex", "prompt": "go"}, headers=ORIGIN)
    assert response.status_code == 403
    assert "agent.launch" not in rpc.methods()


def test_launch_opens_a_new_chat_in_the_source_chats_checkout(handoff_app):
    guard, rpc, lane = handoff_app()
    with TestClient(guard, base_url=BASE) as client:
        response = client.post(
            f"/api/chats/{THROWAWAY}/handoff",
            # a caller-supplied checkout is ignored: the launch goes where Orca says the chat works
            json={"agent": "opencode", "prompt": "Continue work from the prior Orca session…", "worktree": "/etc"},
            headers=ORIGIN,
        )
    body = response.json()
    assert response.status_code == 200 and body["ok"] is True and body["sessionId"] == NEW
    launch = next(params for method, params in rpc.calls if method == "agent.launch")
    assert launch["agent"] == "opencode"
    assert launch["target"] == {"kind": "existing", "worktree": WORKTREE}
    assert launch["prompt"] == {"text": "Continue work from the prior Orca session…", "delivery": "submit"}
    assert launch["surface"] == "chat" and launch["presentation"] == "background"
    assert "sessionOptions" not in launch
    assert launch["operationId"]
    assert NEW in lane.allowed  # the page may open the chat it just made
    assert not {"agentSession.send", "agentSession.cancel", "agentSession.setOption"} & set(rpc.methods())


@pytest.mark.parametrize("payload, status", [
    ({"agent": "grok", "prompt": "go"}, 400),        # chat-capable but not installed here
    ({"agent": "codex", "prompt": "   "}, 400),      # empty prompt
    ({"agent": "codex"}, 400),                       # no prompt
    ({"prompt": "go"}, 400),                         # no agent
])
def test_launch_refuses_before_calling_orca(handoff_app, payload, status):
    guard, rpc, _ = handoff_app()
    with TestClient(guard, base_url=BASE) as client:
        response = client.post(f"/api/chats/{THROWAWAY}/handoff", json=payload, headers=ORIGIN)
    assert response.status_code == status and response.json()["ok"] is False
    assert "agent.launch" not in rpc.methods()


def test_a_terminal_instead_of_a_chat_is_reported_not_adopted(handoff_app):
    guard, _, lane = handoff_app(outcome={"kind": "terminal", "handle": "t1"})
    with TestClient(guard, base_url=BASE) as client:
        response = client.post(f"/api/chats/{THROWAWAY}/handoff", json={"agent": "codex", "prompt": "go"}, headers=ORIGIN)
    assert response.status_code == 400 and "did not open a chat" in response.json()["error"]
    assert lane.allowed == {THROWAWAY}


def test_launch_needs_the_pages_origin(handoff_app):
    guard, rpc, _ = handoff_app()
    with TestClient(guard, base_url=BASE) as client:
        response = client.post(f"/api/chats/{THROWAWAY}/handoff", json={"agent": "codex", "prompt": "go"})
    assert response.status_code == 403
    assert "agent.launch" not in rpc.methods()


def test_handoff_uses_new_chat_catalog_and_structured_launch_defaults(handoff_app):
    guard, rpc, _ = handoff_app()
    with TestClient(guard, base_url=BASE) as client:
        query = {"worktree": WORKTREE, "agent": "codex"}
        new_chat = client.get("/api/workspaces/models", params=query).json()
        handoff = client.get("/api/workspaces/models", params={**query, "handoff": "true"}).json()
        assert handoff["models"] == new_chat["models"]
        assert (handoff["defaultModel"], handoff["defaultEffort"]) == ("large", "high")
        response = client.post(f"/api/chats/{THROWAWAY}/handoff", headers=ORIGIN,
                               json={"agent": "codex", "prompt": "go", "model": "large", "effort": "high"})
    assert response.status_code == 200
    launches = [params for method, params in rpc.calls if method == "agent.launch"]
    assert [p["sessionOptions"] for p in launches] == [{"model": "large", "effort": "high"}]


@pytest.mark.parametrize("options", [{"model": "unknown"}, {"model": "small", "effort": "high"}, {"effort": 2}])
def test_invalid_handoff_options_never_launch(handoff_app, options):
    guard, rpc, _ = handoff_app()
    with TestClient(guard, base_url=BASE) as client:
        response = client.post(f"/api/chats/{THROWAWAY}/handoff", headers=ORIGIN,
                               json={"agent": "codex", "prompt": "go", **options})
    assert response.status_code == 400
    assert "agent.launch" not in rpc.methods()


@pytest.mark.parametrize("source", ["pinned", "default", "missing-box"])
def test_handoff_copies_only_explicit_voice_state(handoff_app, tmp_path, source):
    guard, _, _ = handoff_app()
    with TestClient(guard, base_url=BASE) as client:
        if source == "pinned":
            response = client.post(f"/api/chats/{THROWAWAY}/speech", json={"scope": "chat", "voice": "af_bella"},
                                   headers=ORIGIN)
            assert response.status_code == 200
        elif source == "missing-box":
            response = client.post(f"/api/chats/{THROWAWAY}/voice?pipeline=parakeet_unified_pvad",
                                   json={"voice": "af_bella"}, headers=ORIGIN)
            assert response.status_code == 200
        else:
            # A chat can have its own language while still using the default voice.
            response = client.post(f"/api/chats/{THROWAWAY}/speech", json={"scope": "chat", "language": "en"},
                                   headers=ORIGIN)
            assert response.status_code == 200
        response = client.post(f"/api/chats/{THROWAWAY}/handoff", headers=ORIGIN,
                               json={"agent": "codex", "prompt": "go"})
        assert response.status_code == 200
    # Reopen from disk: legacy voices keep their absent pin, and default-only chats acquire no state.
    voices = ChatVoices(tmp_path)
    restored = ChatSpeech({"kokoro": voices}, tmp_path, available=lambda engine: engine == "kokoro")
    assert voices.get(NEW) == (None if source == "default" else "af_bella")
    assert restored._chat(NEW) == ({"engine": "kokoro", "language": "en"} if source == "pinned" else {})
