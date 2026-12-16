from types import SimpleNamespace

from fastapi import FastAPI
from fastapi.testclient import TestClient

from conftest import run
from fire_engine import orca_live
from fire_engine.orca_chat import OrcaChat
from fire_engine.orca_live import OrcaLive


CHAT = "codex_test"
WORKTREE = "repo::/src/repo"
CURSOR = {"epoch": "journal", "sequence": 12}


def frame(hub, stream, key, result):
    hub.on_event({"t": "frame", "runtimeId": "scratch", "stream": stream, "key": key, "result": result})


def completion(hub, cursor=CURSOR):
    frame(hub, "agentSession.subscribeTurnCompletions", "attention", {
        "type": "completion", "completion": {"sessionId": CHAT, "turnId": f"turn-{cursor['sequence']}",
                                               "outcome": "success", "completedAt": 100, "journalCursor": cursor},
    })


class Rpc:
    def __init__(self):
        self.calls = []

    async def call(self, method, params, **_kwargs):
        self.calls.append((method, params))
        results = {
            "worktree.list": {"worktrees": [{"id": WORKTREE, "repoId": "repo"}]},
            "repo.list": {"repos": [{"id": "repo", "path": "/src/repo"}]},
            "session.tabs.listAll": {"snapshots": []},
            "agentSession.acknowledgeAttention": {"acknowledged": True},
            "bots.list": {"bots": []},  # Orca 1.4.301: the tree asks for its bots too
        }
        return {"ok": True, "result": results[method]}


def snapshot(version, title):
    return {"worktree": WORKTREE, "publicationEpoch": "tabs", "snapshotVersion": version,
            "tabs": [{"type": "agent-session", "id": f"agent-session:{CHAT}", "sessionId": CHAT, "title": title}]}


def test_tree_uses_versioned_census_then_falls_back_when_it_closes(monkeypatch):
    live = OrcaLive(None)
    monkeypatch.setattr(orca_live, "_hub", live)
    rpc = Rpc()
    orca = OrcaChat(rpc)
    frame(live, "session.tabs.subscribeAll", "tabs", {"type": "snapshots", "snapshots": [snapshot(2, "Live chat")]})
    frame(live, "session.tabs.subscribeAll", "tabs", {"type": "updated", **snapshot(1, "Old title")})
    frame(live, "agentSession.subscribeStatus", "status", {"type": "status", "session": {
        "sessionId": CHAT, "latestPrompt": "Check the inbox.",
    }})
    completion(live)
    tree = run(orca.list_tree())
    row = tree["projects"][0]["workspaces"][0]["chats"][0]
    assert row["title"] == "Live chat"
    assert row["attention"]["prompt"] == "Check the inbox."
    assert row["attention"]["kind"] == "turnCompleted"
    assert "session.tabs.listAll" not in [method for method, _ in rpc.calls]

    frame(live, "session.tabs.subscribeAll", "tabs", {"type": "updated", **snapshot(3, ""), "removed": True})
    frame(live, "session.tabs.subscribeAll", "tabs", {"type": "updated", **snapshot(2, "Closed chat")})
    assert run(orca.list_tree())["projects"] == []
    assert "session.tabs.listAll" not in [method for method, _ in rpc.calls]
    live.on_event({"t": "close", "key": "tabs"})
    assert run(orca.list_tree())["projects"] == []
    assert rpc.calls[-1] == ("session.tabs.listAll", {})


def test_acknowledges_only_the_observed_cursor_and_keeps_newer_attention(monkeypatch):
    live = OrcaLive(None)
    monkeypatch.setattr(orca_live, "_hub", live)
    rpc = Rpc()
    app = FastAPI()
    app.state.lane = SimpleNamespace(allowed={CHAT}, _chat=OrcaChat(rpc))
    orca_live.Module().mount(app)
    completion(live)
    newer = {**CURSOR, "sequence": 13}
    completion(live, newer)
    frame(live, "agentSession.subscribe", f"chat:{CHAT}", {
        "type": "snapshot", "sessionId": CHAT, "page": {"liveCursor": newer, "items": []},
    })
    endpoint = f"/api/chats/{CHAT}/acknowledge-attention"
    with TestClient(app) as client:
        assert client.post(endpoint, json={"observedCursor": {**CURSOR, "sequence": 14}}).status_code == 409
        assert client.post("/api/chats/other/acknowledge-attention", json={"observedCursor": CURSOR}).status_code == 403
        assert client.post(endpoint, json={"observedCursor": CURSOR}).json() == {"acknowledged": True}
        assert live.state.attention[CHAT]["journalCursor"] == newer
        assert client.post(endpoint, json={"observedCursor": newer}).json() == {"acknowledged": True}
        assert client.post(endpoint, json={"observedCursor": newer}).json() == {"acknowledged": True}
        assert CHAT not in live.state.attention

    assert rpc.calls == [("agentSession.acknowledgeAttention", {"sessionId": CHAT, "observedCursor": x})
                         for x in (CURSOR, newer)]
    completion(live, newer)
    assert CHAT not in live.state.attention


def test_prompt_attention_uses_status_prompt_context():
    live = OrcaLive(None)
    frame(live, "agentSession.subscribeStatus", "status", {"type": "status", "session": {
        "sessionId": CHAT, "latestPrompt": "Review these changes.",
    }})
    frame(live, "agentSession.subscribeTurnCompletions", "attention", {
        "type": "prompt", "prompt": {"sessionId": CHAT, "promptId": "approval", "raisedAt": 100,
                                       "journalCursor": CURSOR},
    })
    assert live.state.attention[CHAT] == {
        "id": "approval", "kind": "prompt", "at": 100, "journalCursor": CURSOR, "prompt": "Review these changes.",
    }
