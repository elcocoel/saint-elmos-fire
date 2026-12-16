"""Orca 1.4.309's chat history size and cleanup through the engine (orca_chat_history.py, orca_requests.py): reads pass
Orca's values through, only three settings ever leave, and the switch and Free up space are the user's own presses."""
from types import SimpleNamespace

from fastapi import FastAPI
from fastapi.testclient import TestClient

from fire_engine import orca_live, orca_requests
from fire_engine.orca_chat import OrcaChat
from fire_engine.orca_rpc import OrcaUnavailable

PREVIEW = "0f8fad5b-d9cb-469f-a165-70867728950e"


class Host:
    def __init__(self, answers=None):
        self.calls = []
        self.answers = answers or {}

    async def call(self, method, params, *, timeout_s):
        self.calls.append((method, params, timeout_s))
        answer = self.answers.get(method)
        if isinstance(answer, Exception):
            raise answer
        if answer is None:
            raise AssertionError(method)
        return {"ok": True, "result": answer}


def client_for(monkeypatch, host):
    monkeypatch.setattr(orca_live, "hub", lambda: SimpleNamespace(state=SimpleNamespace(chats={}, status={})))
    app = FastAPI()
    chat = OrcaChat(host)
    from fire_engine.lane import ChatLane
    lane = SimpleNamespace(_chat=chat, _require_allowed=lambda c: None)
    for name in ("_timed", "chat_history", "chat_history_preview", "chat_history_switch", "chat_history_delete"):
        setattr(lane, name, getattr(ChatLane, name).__get__(lane))
    orca_requests.mount(app, lane)
    return TestClient(app)


SETTINGS = {"deleteOrcaChatsWithWorkspace": False, "orcaChatHistoryNoticeEligible": True, "perfNoticesOff": [],
            "agentDefaultEnv": {"SECRET_TOKEN": "x"}, "hostSettingWrites": ["deleteOrcaChatsWithWorkspace"]}


def test_the_reads_pass_orcas_values_and_only_three_settings(monkeypatch):
    host = Host({"workspaceCleanup.orcaChatHistoryDiskUsage": {"bytes": 6 * 1024 ** 3}, "settings.get": SETTINGS,
                 "workspaceCleanup.oldOrcaChats": {"previewId": PREVIEW, "chats": 12, "bytes": 5 * 1024 ** 3, "expiresAt": 9}})
    client = client_for(monkeypatch, host)
    read = client.get("/api/orca/chat-history").json()
    assert read == {"usage": {"bytes": 6 * 1024 ** 3},
                    "settings": {"deleteOrcaChatsWithWorkspace": False, "orcaChatHistoryNoticeEligible": True, "perfNoticesOff": []},
                    "supported": True, "writable": True}
    assert "SECRET" not in str(read)
    assert client.get("/api/orca/chat-history/old").json() == {
        "preview": {"previewId": PREVIEW, "chats": 12, "bytes": 5 * 1024 ** 3, "expiresAt": 9}}
    # Orca's own limits: the size within 10 s (use-perf-notices.ts), the preview within 60 s plus the socket's margin.
    limits = {method: timeout for method, _, timeout in host.calls}
    assert limits["workspaceCleanup.orcaChatHistoryDiskUsage"] == 10.0 and limits["workspaceCleanup.oldOrcaChats"] == 70.0
    # The notice's first read: the settings alone, so a notice that can't show measures nothing (Orca's nextNotice).
    host.calls.clear()
    assert client.get("/api/orca/chat-history?size=0").json()["usage"] is None
    assert [method for method, _, _ in host.calls] == ["settings.get"]


def test_an_older_host_or_a_failed_stat_reads_as_nothing(monkeypatch):
    host = Host({"workspaceCleanup.orcaChatHistoryDiskUsage": OrcaUnavailable("no such method"), "settings.get": {},
                 "workspaceCleanup.oldOrcaChats": None})
    host.answers["workspaceCleanup.oldOrcaChats"] = {}
    client = client_for(monkeypatch, host)
    assert client.get("/api/orca/chat-history").json() == {"usage": None, "settings": {}, "supported": False, "writable": False}
    assert client.get("/api/orca/chat-history/old").json() == {"preview": None}


def test_the_switch_and_the_delete_are_the_users_own(monkeypatch):
    host = Host({"settings.update": {"settings": {"deleteOrcaChatsWithWorkspace": True}},
                 "workspaceCleanup.deleteOldOrcaChats": {"status": "done", "deleted": 3, "bytes": 2048, "left": 0, "extra": 1}})
    client = client_for(monkeypatch, host)
    agent = {"Authorization": "Bearer agent-token"}
    assert client.post("/api/orca/chat-history/switch", json={"on": True}, headers=agent).status_code == 403
    assert client.post("/api/orca/chat-history/delete", json={"previewId": PREVIEW}, headers=agent).status_code == 403
    assert client.post("/api/orca/chat-history/switch", json={"on": "yes"}).status_code == 400
    assert client.post("/api/orca/chat-history/delete", json={"previewId": "../../x"}).status_code == 400
    assert host.calls == []
    assert client.post("/api/orca/chat-history/switch", json={"on": True}).json() == {"ok": True, "on": True}
    assert host.calls[-1][:2] == ("settings.update", {"deleteOrcaChatsWithWorkspace": True})
    done = client.post("/api/orca/chat-history/delete", json={"previewId": PREVIEW}).json()
    assert done == {"ok": True, "result": {"status": "done", "deleted": 3, "bytes": 2048, "left": 0}}
    method, params, timeout = host.calls[-1]
    assert method == "workspaceCleanup.deleteOldOrcaChats" and params["previewId"] == PREVIEW
    assert timeout == 600.0 and isinstance(params["replyBy"], int)


def test_an_unanswered_delete_is_reply_unknown(monkeypatch):
    host = Host({"workspaceCleanup.deleteOldOrcaChats": OrcaUnavailable("Orca did not answer")})
    client = client_for(monkeypatch, host)
    assert client.post("/api/orca/chat-history/delete", json={"previewId": PREVIEW}).json() == {
        "ok": True, "result": {"status": "reply-unknown"}}
    host.answers["workspaceCleanup.deleteOldOrcaChats"] = {"status": "something-new"}
    assert client.post("/api/orca/chat-history/delete", json={"previewId": PREVIEW}).json()["result"] == {"status": "reply-unknown"}
    host.answers["workspaceCleanup.deleteOldOrcaChats"] = {"status": "expired"}
    assert client.post("/api/orca/chat-history/delete", json={"previewId": PREVIEW}).json()["result"] == {"status": "expired"}
