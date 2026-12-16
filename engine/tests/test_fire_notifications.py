import json

import pytest
from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

from conftest import FakeOrcaChat, FakeResources
from fire_engine.chat_voices import ChatVoices
from fire_engine.doors import Door, Engine
from fire_engine.fire_notifications import Feed, Module, Preferences, home_event, orca_event, paired_machines


@pytest.mark.parametrize("door_name,kind,allowed,flag,available", [
    ("fire", "fire", None, "on", True),
    ("fire", "fire", set(), "on", False),
    ("fire", "fire", None, "off", False),
    ("phone", "fire", None, "on", False),
    ("myapp", "myapp", None, "on", False),
])
def test_page_advertises_notification_access(tmp_path, monkeypatch, door_name, kind, allowed, flag, available):
    monkeypatch.setenv("FIRE_NOTIFICATIONS", flag)
    monkeypatch.setenv("FIRE_SESSION_SECRET", "shell-session")
    (tmp_path / "index.html").write_text("<!doctype html><html><head></head><body>Fire</body></html>")
    engine = Engine([Door(door_name, kind, 8848, tmp_path)], resources=FakeResources(), orca=FakeOrcaChat(),
                    allowed=allowed, chat_voices=ChatVoices(tmp_path), warm=False)
    door = engine.by_name[door_name]
    door.asgi.agent_token = b"agent-token"
    agent = {"Authorization": "Bearer agent-token"}
    with TestClient(door.asgi, base_url="http://127.0.0.1:8848", cookies={"fire_session": "shell-session"}) as client:
        for path in ("/", "/index.html"):
            page = client.get(path)
            assert page.status_code == 200
            assert ('name="fire-notifications"' in page.text) is available
            agent_page = client.get(path, headers=agent)
            assert agent_page.status_code == 200
            assert 'name="fire-notifications"' not in agent_page.text
        assert client.get("/api/notifications").status_code == (
            200 if available else 403 if allowed is not None else 404
        )
        if kind == "fire" and door_name != "phone" and flag == "on":
            with pytest.raises(WebSocketDisconnect) as refused:
                with client.websocket_connect("ws://127.0.0.1:8848/api/notifications/socket", headers=agent):
                    pass
            assert refused.value.code == 1008 and refused.value.reason.startswith("Notification controls")
            assert client.post("/api/notifications", headers=agent, json={"volume": 42}).status_code == 403
            assert client.post("/api/notifications/test", headers=agent).status_code == 403
            assert client.get("/api/notifications/history", headers=agent).status_code == 403
            assert client.get("/api/notifications/machines", headers=agent).status_code == 403


def test_the_page_socket_sends_settings_then_notices_after_its_cursor(tmp_path, monkeypatch):
    """A WebSocket, so it holds none of the browser's six connections per host; a reconnect replays only what it missed."""
    monkeypatch.setenv("FIRE_NOTIFICATIONS", "on")
    monkeypatch.delenv("FIRE_SESSION_SECRET", raising=False)
    engine = Engine([Door("fire", "fire", 8848, tmp_path)], resources=FakeResources(), orca=FakeOrcaChat(),
                    chat_voices=ChatVoices(tmp_path), warm=False)
    door = engine.by_name["fire"]
    page = {"Origin": "http://127.0.0.1:8848"}
    with TestClient(door.asgi, base_url="http://127.0.0.1:8848") as client:
        feed = door.app.state.notification_feed
        with client.websocket_connect("ws://127.0.0.1:8848/api/notifications/socket", headers=page) as socket:
            assert socket.receive_json() == {"type": "settings", "settings": Preferences(tmp_path).read()}
            client.portal.call(feed.publish, {"id": "one"})
            first = socket.receive_json()
            assert first["type"] == "notice" and first["notice"] == {"id": "one"}
            client.post("/api/notifications", json={"volume": 42}, headers=page)
            assert socket.receive_json()["settings"]["volume"] == 42
            client.portal.call(feed.publish, {"id": "two"})
            assert socket.receive_json()["notice"] == {"id": "two"}
        assert client.get("/api/notifications/history").json()["notices"] == [{"id": "two"}, {"id": "one"}]
        assert client.post("/api/notifications/test", headers=page, json={}).status_code == 400
        assert client.post("/api/notifications/test", headers=page, json={"confirmed": 1}).status_code == 400
        assert client.post("/api/notifications/test", headers=page, json={"confirmed": True}).json()["kind"] == "test"
        audio = {**page, "Content-Type": "audio/wav"}
        assert client.post("/api/notifications/sound?name=test.wav", headers=audio, content=b"fixture").status_code == 400
        assert not (tmp_path / "notification-sounds").exists()
        with client.websocket_connect(f"ws://127.0.0.1:8848/api/notifications/socket?after={first['cursor']}", headers=page) as socket:
            assert socket.receive_json()["type"] == "settings"
            assert socket.receive_json()["notice"] == {"id": "two"}


def test_defaults_and_atomic_partial_updates(tmp_path):
    prefs = Preferences(tmp_path)
    assert prefs.read()["suppressFocused"] is True
    assert prefs.read()["terminalBell"] is False
    prefs.update({"volume": 25, "apps": {"codex": False}})
    prefs.update({"voice": True, "apps": {"orca": False}})
    assert Preferences(tmp_path).read()["apps"] == {"codex": False, "orca": False}
    assert Preferences(tmp_path).read()["volume"] == 25
    prefs.update({"hosts": {"remote-1": False}})
    prefs.update({"terminalAttention": True, "hosts": {"local": True}})
    saved = Preferences(tmp_path).read()
    assert saved["hosts"] == {"remote-1": False, "local": True}
    assert saved["terminalAttention"] is True
    assert saved["volume"] == 25
    with pytest.raises(ValueError):
        prefs.update({"hosts": {"../../elsewhere": True}})


def test_orca_events_carry_native_identity_and_ignore_cancellation():
    def completion(outcome):
        return {"type": "turnCompletion", "frame": {"type": "completion", "completion": {
            "sessionId": "chat", "turnId": "turn", "completedAt": 1000, "outcome": outcome,
            "scope": {"executionHostId": "relay:desk"}}}}

    event = orca_event(completion("failure"), "runtime")
    assert (event["kind"], event["chat"], event["at"]) == ("error", "chat", 1000)
    assert event["id"] == orca_event(completion("failure"), "runtime")["id"]
    assert event["host"] == "relay:desk"
    bell = orca_event({"type": "terminalBell", "frame": {"notificationId": "ring", "emittedAt": 1000,
                       "workspaceExecutionHostId": "relay:desk"}}, "runtime")
    assert bell["host"] == "relay:desk"
    runtime_bell = orca_event({"type": "terminalBell", "frame": {
        "notificationId": "ring", "emittedAt": 1000, "executionHost": "runtime:remote"}}, "runtime")
    assert runtime_bell["host"] == "runtime:remote"
    assert orca_event(completion("cancellation"), "runtime") is None


def test_an_orca_needs_input_names_its_question_and_agent_as_orca_reads_them():
    # Orca 1.4.309: a blocked chat's alert body names awaitsBlockingQuestion.text (agent-turn-notification-fields.ts
    # agentSessionPendingQuestionFields); an approval adds nothing. The page turns it into Orca's body.
    from types import SimpleNamespace

    def prompt(chat):
        return {"type": "turnCompletion", "frame": {"type": "prompt", "prompt": {
            "sessionId": chat, "promptId": "item", "raisedAt": 1000, "scope": {}}}}

    status = {
        "asks": {"agent": "claude", "status": "blocked", "awaitsBlockingQuestion": {"text": "Keep `legacy_mode`?" + "x" * 5000}},
        "approves": {"agent": "codex", "status": "blocked", "awaitsApproval": {"tool": "Run ls?"}},
        "blank": {"agent": "codex", "status": "blocked", "awaitsBlockingQuestion": {"text": "  "}},
    }
    live = SimpleNamespace(state=SimpleNamespace(runtime_id="runtime", status=status))
    module = Module()
    for chat in ("asks", "approves", "blank", "unknown"):
        module._orca(live, prompt(chat))
    events = {event["chat"]: event for _, event in module.feed.since(f"{module.feed.epoch}:0")}
    assert events["asks"]["kind"] == "needsInput" and events["asks"]["agent"] == "claude"
    assert events["asks"]["question"].startswith("Keep `legacy_mode`?") and len(events["asks"]["question"]) == 4096
    for chat in ("approves", "blank", "unknown"):
        assert "question" not in events[chat] and "agent" not in events[chat]
    # A finished turn never carries one, even while the record still holds an old question.
    module._orca(live, {"type": "turnCompletion", "frame": {"type": "completion", "completion": {
        "sessionId": "asks", "turnId": "turn", "completedAt": 2000, "outcome": "success"}}})
    finished = [event for _, event in module.feed.since(f"{module.feed.epoch}:0") if event["kind"] == "finished"]
    assert len(finished) == 1 and "question" not in finished[0]


def test_ahp_projects_background_summary_transitions_without_history():
    before = {"_meta": {"saint-elmo/status": "working"}}
    summary = {"title": "Build", "workingDirectories": ["file:///tmp/fixture"], "_meta": {"saint-elmo/status": "blocked"}}
    assert home_event("codex", "ahp-session:/a", None, summary, 1) is None
    event = home_event("codex", "ahp-session:/a", before, summary, 1)
    assert (event["kind"], event["chat"], event["title"]) == ("needsInput", "codex~a", "Build")
    assert event["workspace"] == "codex~/tmp/fixture"
    assert home_event("codex", "ahp-session:/a", before, {"_meta": {"saint-elmo/status": "idle"}}, 2) is None


def test_feed_deduplicates_and_only_replays_to_reconnecting_readers():
    feed = Feed()
    event = {"id": "one"}
    feed.publish(event)
    feed.publish(event)
    assert feed.since(None) == []
    assert feed.since(f"{feed.epoch}:0") == [(1, event)]
    assert feed.since(f"{feed.epoch}:1") == []


def test_cancelled_turn_is_quiet_and_failure_is_distinct():
    before = {"_meta": {"saint-elmo/status": "working"}}
    cancelled = {"_meta": {"saint-elmo/status": "done", "saint-elmo/lastTurn": {"id": "1", "state": "cancelled"}}}
    assert home_event("codex", "ahp-session:/a", before, cancelled, 1) is None
    failed = {"_meta": {"saint-elmo/status": "failed", "saint-elmo/lastTurn": {"id": "2", "state": "error"}}}
    event = home_event("codex", "ahp-session:/a", before, failed, 2)
    assert event["kind"] == "error"


def test_invalid_settings_never_replace_the_file(tmp_path):
    prefs = Preferences(tmp_path)
    prefs.update({"system": False})
    before = prefs.path.read_bytes()
    for invalid in ({"volume": 101}, {"system": 1}, {"apps": {"unsafe/path": True}}, {"preset": "custom"}):
        with pytest.raises(ValueError):
            prefs.update(invalid)
        assert prefs.path.read_bytes() == before


def test_nested_workspace_and_scoped_events_keep_their_host(tmp_path):
    host = "nested:paired/target"
    emitted = orca_event({"type": "terminalBell", "frame": {"notificationId": "bell", "emittedAt": 1,
                        "workspaceExecutionHostId": host}}, "runtime")
    completed = orca_event({"type": "turnCompletion", "frame": {"type": "completion", "completion": {
        "sessionId": "chat", "turnId": "turn", "completedAt": 2, "outcome": "success",
        "scope": {"workspaceId": "worktree", "executionHostId": host}}}}, "runtime")
    assert emitted["host"] == completed["host"] == host
    preferences = Preferences(tmp_path)
    assert preferences.update({"hosts": {host: False}})["hosts"] == {host: False}
    for invalid in ("nested:paired/", "nested:/target", "nested:paired/../target", "../local"):
        with pytest.raises(ValueError):
            preferences.update({"hosts": {invalid: False}})


def test_pairing_inventory_projects_only_labels_and_machine_aliases(tmp_path):
    runtime = tmp_path / "orca-runtime.json"
    (tmp_path / "orca-environments.json").write_text(json.dumps({"version": 1, "environments": [
        {"id": "paired", "name": "Fixture server", "token": "fixture-only", "orcadDeployment": {"kind": "ssh", "sshTargetId": "ssh-one"}},
        {"id": "wsl-env", "orcadDeployment": {"kind": "wsl", "sshTargetId": "unrelated"}},
        {"id": "invalid/child", "name": "Invalid"},
    ]}))
    assert paired_machines(runtime) == [
        {"id": "runtime:paired", "label": "Fixture server", "aliases": ["ssh:ssh-one"]},
        {"id": "runtime:wsl-env", "label": "wsl-env", "aliases": []},
    ]


def test_paired_machine_alias_uses_only_current_sidecar_binding(tmp_path):
    runtime = tmp_path / "orca-runtime.json"
    base = {"id": "paired", "name": "Paired", "createdAt": 1, "pairingRevision": 2, "preferredEndpointId": "remote"}
    (tmp_path / "orca-environments.json").write_text(json.dumps({"version": 1, "environments": [base]}))
    sidecar = tmp_path / "orca-environment-sidecar.json"
    entry = {"binding": {"createdAt": 1, "pairingRevision": 1, "preferredEndpointId": "remote"},
             "orcadDeployment": {"sshTargetId": "managed"}}
    sidecar.write_text(json.dumps({"version": 1, "entries": {"paired": entry}}))
    assert paired_machines(runtime)[0]["aliases"] == []
    entry["pendingBinding"] = {"createdAt": 1, "pairingRevision": 2, "preferredEndpointId": "remote"}
    sidecar.write_text(json.dumps({"version": 1, "entries": {"paired": entry}}))
    assert paired_machines(runtime)[0]["aliases"] == ["ssh:managed"]
