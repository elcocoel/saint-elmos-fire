"""The world's chat data, through the normal command and snapshot entry points."""


from conftest import THROWAWAY
from test_world_routes import AGENT, ENTITY, ORIGIN, served  # noqa: F401
from fire_engine import orca_live


class ScratchFrames:
    def __init__(self):
        self.calls = []

    async def call(self, method, params, **kwargs):
        self.calls.append((method, params))
        results = {
            "agentSession.sendRecorded": {"recorded": True},
            "agentSessionAttachment.uploadAppend": {"receivedBytes": 70000},
            "settings.getAgentLaunch": {"settings": {"defaultTuiAgent": "codex", "agentDefaultArgs": {"codex": "--help"}}},
            "settings.get": {"settings": {"nativeChatQueueFollowUps": True}},
        }
        return {"ok": True, "result": results.get(method, {"ok": False, "error": "stale-publication"})}


def invoke(client, action, arguments=None, *, headers=ORIGIN, target=None):
    return client.post("/api/commands", headers=headers, json={
        "operation": "invoke", "action": action, "arguments": arguments, "target": target,
    }).json()


def test_rpc_commands_derive_scope_and_preserve_host_results(served, monkeypatch):
    client, chat, *_ = served
    rpc = ScratchFrames()
    monkeypatch.setattr(chat, "rpc", rpc, raising=False)
    names = {c["name"]: c for c in client.get("/api/commands").json()["result"]["commands"]}
    assert names["chats.sendRecorded"]["effect"] == "read"
    assert invoke(client, "chats.sendRecorded", {"clientMessageId": "draft"}, headers=AGENT,
                  target={"home": "orca", "kind": "chat", "id": THROWAWAY})["result"]["view"] == {"recorded": True}
    assert rpc.calls == [("agentSession.sendRecorded", {"clientMessageId": "draft", "sessionId": THROWAWAY})]
    denied = invoke(client, "placement.moveTab", {"worktree": "id:scratch", "tabId": "a"}, headers=AGENT)
    assert not denied["ok"]
    assert len(rpc.calls) == 1
    refused = invoke(client, "placement.moveTab", {"worktree": "id:scratch", "tabId": "a"})
    assert refused["result"]["view"]["error"] == "stale-publication"
    assert refused["ok"] is False
    arbitrary = invoke(client, "agentSession.unlistedMethod", {})
    assert arbitrary["code"] == "action_unavailable"
    outside = invoke(client, "chats.sendRecorded", {"clientMessageId": "draft"}, headers=AGENT,
                     target={"home": "orca", "kind": "chat", "id": "other-session"})
    assert outside["result"]["status"] == 403
    assert len(rpc.calls) == 2


def test_world_returns_typed_launch_and_chat_preferences(served, monkeypatch):
    client, chat, *_ = served
    monkeypatch.setattr(chat, "rpc", ScratchFrames(), raising=False)
    snapshot = client.get("/api/world?home=orca&kind=profile,chatSettings").json()
    by_ref = {(row["ref"]["kind"], row["ref"]["id"]): row["entity"] for row in snapshot["entities"]}
    assert by_ref["profile", "codex"]["defaults"]["arguments"] == "--help"
    assert by_ref["chatSettings", "chat"]["nativeChatQueueFollowUps"] is True
    for (kind, _), row in by_ref.items():
        ENTITY[kind].validate(row)
    assert snapshot["unavailable"] == []
    agent_snapshot = client.get("/api/world?home=orca&kind=profile,agentLaunchSettings", headers=AGENT).json()
    assert agent_snapshot["entities"] == []
    assert {row["source"] for row in agent_snapshot["unavailable"] if row["status"] == 403} == {
        "profile", "agentLaunchSettings",
    }
    assert invoke(client, "agents.launchProfile", headers=AGENT)["code"] == "action_unavailable"


def test_layout_and_native_transcript_streams_reconcile_records():
    state = orca_live.LiveState()

    def feed(stream, stream_key, **result):
        return state.apply({"t": "frame", "key": stream_key, "stream": stream, "runtimeId": "scratch", "result": result})

    layout = feed("layout.subscribe", "layout", type="snapshot", epoch="e", seq=1, workspaces=[{"key": "w", "layout": {"version": 1}}])
    assert layout[-1]["type"] == "hostLayout"
    assert state.view()["hostLayouts"]["w"] == {"version": 1}
    feed("layout.subscribe", "layout", type="workspace", key="w", seq=2, layout={"version": 2})
    assert state.view()["hostLayouts"]["w"]["version"] == 2
    feed("layout.subscribe", "layout", type="removed", key="w", seq=3)
    assert state.view()["hostLayouts"] == {}

    feed("nativeChat.subscribe", "native:codex:my-preview", type="snapshot", messages=[{"id": "1"}], hasMore=True)
    feed("nativeChat.subscribe", "native:codex:my-preview", type="appended", messages=[{"id": "2"}])
    assert state.view()["nativeChats"]["codex:my-preview"]["messages"] == [{"id": "1"}, {"id": "2"}]
    feed("nativeChat.subscribe", "native:codex:my-preview", type="replacement", messages=[{"id": "3"}], hasMore=False)
    assert state.view()["nativeChats"]["codex:my-preview"]["messages"] == [{"id": "3"}]
    state.apply({"t": "close", "key": "native:codex:my-preview"})
    assert state.view()["nativeChats"] == {}


def test_world_distinguishes_entity_kind_from_orca_record_kind(served, monkeypatch):
    client, *_ = served
    from types import SimpleNamespace

    state = orca_live.LiveState()
    monkeypatch.setattr(orca_live, "hub", lambda: SimpleNamespace(state=state))
    state.apply({"t": "open", "key": "chat:" + THROWAWAY})
    state.apply({
        "t": "frame", "stream": "agentSession.subscribe", "key": "chat:" + THROWAWAY,
        "result": {
            "type": "snapshot", "sessionId": THROWAWAY,
            "page": {"items": [{"itemId": "m", "sequence": 1, "revision": 0, "observedAt": 8,
                                "body": {"kind": "message", "role": "assistant", "blocks": []}}]},
            "backgroundTasks": {"state": "monitoring", "tasks": [{"id": "bg", "kind": "command"}]},
        },
    })
    rows = client.get("/api/world?home=orca&kind=item,childWork").json()["entities"]
    assert {(row["ref"]["kind"], row["entity"]["kind"]) for row in rows} == {
        ("item", "message"), ("childWork", "command"),
    }
    for row in rows:
        ENTITY[row["ref"]["kind"]].validate(row["entity"])


def test_upload_append_supports_a_native_sized_chunk(served, monkeypatch):
    from base64 import b64encode

    client, chat, *_ = served
    rpc = ScratchFrames()
    monkeypatch.setattr(chat, "rpc", rpc, raising=False)
    params = {"uploadId": "scratch", "offset": 0, "contentBase64": b64encode(b"x" * 70000).decode()}
    assert invoke(client, "attachments.uploadAppend", params)["result"]["view"] == {"receivedBytes": 70000}
    assert rpc.calls == [("agentSessionAttachment.uploadAppend", params)]
