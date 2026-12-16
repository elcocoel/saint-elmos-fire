"""The chat navigator's two reads (outline, older history), against a scripted Orca socket."""

from __future__ import annotations

from fastapi.testclient import TestClient

from conftest import THROWAWAY, FakeResources
from fire_engine.app import create_app
from fire_engine.lane import ChatLane
from fire_engine.orca_chat import OrcaChat

BASE = "http://127.0.0.1:8848"
REAL = "claude_00000000_0000_0000_0000_000000000000"
WRITES = {"agentSession.send", "agentSession.cancel", "agentSession.close", "agent.launch", "agentSession.setOption"}


def message(item_id, sequence, role, text):
    return {"itemId": item_id, "sequence": sequence, "revision": 1,
            "body": {"kind": "message", "role": role, "blocks": [{"type": "text", "text": text}]}}


class ScriptedOrca:
    def __init__(self):
        self.calls = []

    async def call(self, method, params, timeout_s=8.0):
        self.calls.append((method, params))
        ok = lambda result: {"ok": True, "result": result}  # noqa: E731
        if method == "agentSession.conversationOutline":
            return ok({"sessionId": params["sessionId"], "cursor": {"epoch": "e1", "sequence": 90}, "omittedEntries": 0,
                       "entries": [
                           {"itemId": "u2", "sequence": 40, "preview": "second", "imageCount": 0, "reply": "ok two"},
                           {"itemId": "u1", "sequence": 3, "preview": "x" * 300, "imageCount": 1},
                           {"itemId": None, "sequence": 5},
                       ]})
        if method == "agentSession.history" and params["direction"] == "tail":
            return ok({"page": {"epoch": "e1", "fence": 2, "items": [], "hasOlder": True}})
        if method == "agentSession.history" and params["direction"] == "before":
            return ok({"page": {"epoch": "e1", "hasOlder": True,
                                "window": {"oldest": {"epoch": "e1", "sequence": 11}, "newest": {"epoch": "e1", "sequence": 12}},
                                "items": [message("a1", 12, "assistant", "reply one"), message("u1", 11, "user", "first")]}})
        return {"ok": False, "error": {"message": f"unscripted {method}"}}


def client_for(rpc):
    lane = ChatLane(OrcaChat(rpc=rpc), allowed={THROWAWAY})
    guard, _ = create_app(port=8848, lane=lane, resources=FakeResources(), warm=False)
    return TestClient(guard, base_url=BASE)


def test_outline_lists_every_user_message_oldest_first_capped_like_orca():
    rpc = ScriptedOrca()
    with client_for(rpc) as client:
        body = client.get(f"/api/chats/{THROWAWAY}/outline").json()
    assert [e["itemId"] for e in body["entries"]] == ["u1", "u2"]      # sorted, the malformed one dropped
    assert len(body["entries"][0]["preview"]) == 200 and body["entries"][0]["imageCount"] == 1
    assert body["entries"][1]["reply"] == "ok two" and "reply" not in body["entries"][0]
    assert ("agentSession.conversationOutline", {"sessionId": THROWAWAY}) in rpc.calls


def test_older_history_pages_before_a_sequence_with_the_chats_epoch():
    rpc = ScriptedOrca()
    with client_for(rpc) as client:
        body = client.get(f"/api/chats/{THROWAWAY}/history", params={"before": 40, "limit": 999}).json()
    before = next(p for m, p in rpc.calls if m == "agentSession.history" and p["direction"] == "before")
    assert before == {"sessionId": THROWAWAY, "direction": "before", "cursor": {"epoch": "e1", "sequence": 40}, "limit": 200}
    assert [i["itemId"] for i in body["items"]] == ["u1", "a1"]           # oldest first, normalised
    assert body["items"][0]["role"] == "user" and body["items"][0]["text"] == "first"
    assert body["hasOlder"] is True and body["oldestSequence"] == 11


def test_both_reads_keep_to_the_allowlist_and_never_write():
    rpc = ScriptedOrca()
    with client_for(rpc) as client:
        assert client.get(f"/api/chats/{REAL}/outline").status_code == 403
        assert client.get(f"/api/chats/{REAL}/history", params={"before": 10}).status_code == 403
        client.get(f"/api/chats/{THROWAWAY}/outline")
        client.get(f"/api/chats/{THROWAWAY}/history", params={"before": 10})
    assert not WRITES & {m for m, _ in rpc.calls}
    assert not any(p.get("sessionId") == REAL for _, p in rpc.calls)
