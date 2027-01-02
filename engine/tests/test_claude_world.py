"""Claude Code's AHP bridge projected through Fire's world routes."""
from types import SimpleNamespace

from fastapi.testclient import TestClient

from conftest import FakeOrcaChat, FakeResources
from fire_engine.app import create_app
from fire_engine.homes.chat import HomesChat
from fire_engine.lane import ChatLane
from test_world_routes import AGENT, BASE, ENTITY, ORIGIN, PORT, REF

HOME = "claude-code"
SID = "claude-code~talk"
SESSION = "ahp-session:/talk"
CHANNEL = "ahp-chat:/talk"
NATIVE = "2bb61812-ceef-4910-a231-b07c655f4ab7"
ITEM = "turn-1:toolu_1:approval"


def engine(allowed=None):
    states = {
        SESSION: {"defaultChat": CHANNEL, "_meta": {"saint-elmo/childWork": {
            "a123": {"kind": "agent", "state": "done", "membership": "settled", "agentType": "general-purpose",
                     "lastMessage": "Marker found", "totalTokens": 5573},
        }}},
        CHANNEL: {
            "interactivity": "full",
            "config": {"values": {"model": "haiku", "permissions": "ask"}},
            "activeTurn": {"id": "turn-1", "message": {"text": "Write a scratch file"}, "responseParts": [
                {"kind": "toolCall", "toolCall": {
                    "toolName": "Write", "toolCallId": "toolu_1", "status": "pending-confirmation",
                    "toolInput": "note.txt", "confirmationTitle": "Write note.txt?",
                    "options": [{"id": "allow", "kind": "approve", "label": "Yes"}],
                }},
            ]},
            "queuedMessages": [{"id": "q1", "kind": "queued", "message": {"text": "Another prompt"}}],
        },
    }
    summary = {"resource": SESSION, "title": "Scratch", "status": 24, "provider": "claude",
               "workingDirectories": ["file:///tmp/world-claude"],
               "_meta": {"saint-elmo/agentRef": {
                   "agent": "claude", "id": NATIVE, "key": "session_id", "transport": "stream-json"}}}
    client = SimpleNamespace(states=states, listeners=[], profile={"world": 1}, url="fixture", _token="fixture")
    link = SimpleNamespace(sessions={SESSION: summary}, client=client, alive=True)
    home = SimpleNamespace(id=HOME, entry={"agent": "claude"}, link=link)
    homes = SimpleNamespace(connected=lambda name: home if name == HOME else None,
                            homes={HOME: home}, allows=lambda *_: True)
    chat = HomesChat(FakeOrcaChat(), homes)
    guard, app = create_app(port=PORT, lane=ChatLane(chat, allowed=allowed), resources=FakeResources(), warm=False)
    app.state.world_homes = homes
    return TestClient(guard, base_url=BASE), chat


def test_world_projects_claude_chat_and_pending_state_from_the_ahp_mirror():
    client, _ = engine()
    with client:
        body = client.get("/api/world", params={"home": HOME, "chat": SID,
                          "kind": "chat,turn,item,request,queuedMessage,chatOptions,childWork"}).json()
    for row in body["entities"]:
        ref, entity = row["ref"], row["entity"]
        assert REF.is_valid(ref)
        assert ENTITY[ref["kind"]].is_valid(entity), list(ENTITY[ref["kind"]].iter_errors(entity))
        assert ref["id"] == entity["id"] and ref["home"] == entity["home"]
    rows = {row["ref"]["kind"]: row["entity"] for row in body["entities"]}
    assert rows["chat"]["conversations"][0]["nativeId"] == NATIVE
    assert rows["chat"]["conversations"][0]["transport"] == "stream-json"
    assert rows["chat"]["interactivity"] == "full"
    assert rows["chat"]["status"] == "blocked"
    assert rows["turn"]["state"] == "running"
    assert rows["request"]["item"] == ITEM
    assert rows["queuedMessage"]["messageId"] == "q1"
    assert rows["chatOptions"]["model"] == "haiku"
    child = rows["childWork"]
    assert (child["agentType"], child["lastMessage"], child["totalTokens"]) == ("general-purpose", "Marker found", 5573)


def test_claude_world_scope_rejects_chat_outside_door():
    client, _ = engine(allowed={"elsewhere"})
    with client:
        response = client.get("/api/world", params={"home": HOME, "chat": SID, "kind": "item"})
        assert response.json()["unavailable"][0]["status"] == 403
        assert response.json()["entities"] == []
        response = client.get("/api/world/events", params={"home": HOME, "chat": SID})
        assert response.status_code == 403


def test_scoped_world_send_uses_target_chat_and_rejects_agent_token():
    from fire_engine.orca_chat import SendReceipt

    client, homes_chat = engine()
    calls = []

    async def send(session_id, text, **kwargs):
        calls.append((session_id, text))
        return SendReceipt(ok=True, client_operation_id="1", user_item_id="me-1:user", error=None)

    homes_chat.send = send
    match = {"home": HOME, "kind": "chat", "id": SID}
    call = {"operation": "invoke", "action": "chats.send", "target": match, "arguments": {"text": "Hi"}}
    with client:
        assert client.post("/api/commands", json=call, headers=AGENT).json()["ok"] is False
        assert client.post("/api/commands", json={
            **call, "target": {**match, "id": "orca~unrelated"},
        }, headers=ORIGIN).json()["ok"] is False
        assert client.post("/api/commands", json=call, headers=ORIGIN).json()["ok"] is True
    assert calls == [(SID, "Hi")]


def test_task_frames_preserve_native_ids_and_ignore_a_late_run(monkeypatch):
    from pathlib import Path

    monkeypatch.syspath_prepend(str(Path(__file__).resolve().parents[1] / "connections" / "claude-code"))
    from bridge import Chat, ClaudeCodeHome
    from claude_cli import parse_message
    from saint_elmo_kit.host import Host
    host = Host(token="fixture", server_info={"name": "fixture", "version": "1"})
    adapter = ClaudeCodeHome(host, HOME, Path("/tmp"), None, "2.1.319")
    chat = Chat("talk", "Scratch", Path("/tmp"), NATIVE, {})
    adapter.add_chat(chat)
    def event(subtype, **fields):
        adapter._on_message(chat, parse_message({"type": "system", "subtype": subtype,
                                                "task_id": "a123", "session_id": NATIVE, **fields}))

    event("task_started", run_id="2", task_type="local_agent", description="Check marker", tool_use_id="toolu_1")
    event("task_notification", run_id="1", status="stopped")
    row = host.states[SESSION]["_meta"]["saint-elmo/childWork"]["a123"]
    assert (row["kind"], row["state"], row["providerId"]) == ("agent", "working", "a123")
    assert row["raw"]["toolUseId"] == "toolu_1"
    event("task_updated", run_id="2", patch={"status": "completed", "end_time": 100})
    event("task_notification", run_id="2", status="completed", summary="Marker found")
    row = host.states[SESSION]["_meta"]["saint-elmo/childWork"]["a123"]
    assert (row["state"], row["outcome"], row["lastMessage"]) == ("done", "completed", "Marker found")
    assert row["settledAt"] == 100


def test_a_setting_claude_refuses_during_a_reply_leaves_the_reply_and_comes_with_the_next_message(monkeypatch, tmp_path):
    import asyncio
    from pathlib import Path

    monkeypatch.syspath_prepend(str(Path(__file__).resolve().parents[1] / "connections" / "claude-code"))
    from bridge import Chat, ClaudeCodeHome, Turn
    from saint_elmo_kit.host import Host

    asked = []

    class Refuses:
        async def set_permission_mode(self, mode):
            asked.append(mode)
            raise RuntimeError("not now")

    async def run():
        adapter = ClaudeCodeHome(Host(token="fixture", server_info={"name": "fixture", "version": "1"}), HOME, tmp_path, None, "2.1.319")
        chat = Chat("talk", "Scratch", tmp_path, NATIVE, {"model": "default", "effort": "default", "permissions": "default"}, check=True)
        adapter.add_chat(chat)
        chat.client, chat.client_effort, chat.stop_event = Refuses(), "default", asyncio.Event()
        chat.turn = Turn("turn-1", 0)
        await adapter._apply_settings(chat, {"permissions": "plan"})
        for _ in range(5):
            await asyncio.sleep(0)
        assert asked == ["plan"] and chat.settings["permissions"] == "plan"
        assert not chat.stop_event.is_set(), "the reply goes on"
        assert chat.client_effort != chat.settings["effort"], "the next message starts Claude Code afresh, with the choice"

    asyncio.run(run())


def test_resumed_turn_usage_reports_its_own_cost_instead_of_the_session_total(monkeypatch, tmp_path):
    from pathlib import Path

    monkeypatch.syspath_prepend(str(Path(__file__).resolve().parents[1] / "connections" / "claude-code"))
    from bridge import Chat, ClaudeCodeHome, Turn
    from claude_cli import parse_message
    from saint_elmo_kit.host import Host

    host = Host(token="fixture", server_info={"name": "fixture", "version": "1"})
    adapter = ClaudeCodeHome(host, HOME, tmp_path, None, "2.1.319")
    chat = Chat("talk", "Scratch", tmp_path, NATIVE, {}, check=True)
    adapter.add_chat(chat)
    host.emit(CHANNEL, {"type": "chat/turnStarted", "turnId": "turn-1", "startedAt": "2026-11-27T12:00:00Z",
                        "message": {"text": "Resume"}})
    chat.turn = Turn("turn-1", 0)
    monkeypatch.setattr(adapter, "_arm_idle", lambda _: None)
    adapter._on_message(chat, parse_message({
        "type": "result", "subtype": "success", "terminal_reason": "completed",
        "total_cost_usd": 0.03, "usage": {"input_tokens": 2, "output_tokens": 17},
        "modelUsage": {"claude-haiku-5-5": {"contextWindow": 1000000, "costUSD": 0.03}},
        "model_usage_since_last_result": {"claude-haiku-5-5": {"costUSD": 0.001}},
    }))
    usage = host.states[CHANNEL]["turns"][-1]["usage"]
    assert usage["_meta"] == {"costUSD": 0.001, "contextWindow": 1000000, "turnInputTokens": 2}


def test_stopped_claude_turn_has_a_settled_transcript_timer():
    from fire_engine.homes.chat import page_of

    page = page_of({"turns": [{"id": "stop", "state": "cancelled", "startedAt": "2026-11-27T12:00:00Z",
                               "duration": 1317, "message": {"text": "List colors"}}]})
    turn = page["latestTurn"]["turn"]
    assert turn["state"] == "interrupted"
    assert turn["outcome"] == "cancellation"
    assert turn["completedAt"] - turn["startedAt"] == 1317


def test_connected_home_commands_advertise_and_enforce_owner_writes():
    client, _ = engine()
    with client:
        answer = client.get("/api/commands", params={"home": HOME}, headers=AGENT).json()
        names = {command["name"]: command for command in answer["result"]["commands"]}
        assert names["chats.rename"]["support"]["state"] == "denied"
        assert names["chats.send"]["support"]["state"] == "denied"
        assert "chats.nativeRead" not in names
        for call in (
            {"action": "chats.rename", "arguments": {"id": SID, "title": "No"}},
            {"action": "chats.rename", "target": {"home": HOME, "kind": "chat", "id": SID}},
            {"action": "chats.start", "arguments": {"worktree": f"{HOME}~/tmp", "agent": "claude"}},
        ):
            assert client.post("/api/commands", json={
                "operation": "invoke", **call,
            }, headers=AGENT).json()["code"] == "action_unavailable"


def test_live_stream_resolves_approval_and_ends_when_source_closes(monkeypatch):
    import asyncio

    from fire_engine import world_home
    from test_world_routes import REGISTRY, world_check

    _, chat = engine()
    home = chat._homes.connected(HOME)
    link = home.link
    validator = world_check.validator(REGISTRY, "events.schema.json#/$defs/Event")
    mirror = link.client

    async def no_connection():
        pass

    mirror.connect = no_connection
    mirror.close = no_connection
    mirror._reader = SimpleNamespace(done=lambda: not link.alive)
    monkeypatch.setattr(world_home, "HomeClient", lambda *_: mirror)

    async def check():
        stream = world_home.chat_events(HOME, SID, home, SESSION)
        seq = 1

        async def next_event():
            nonlocal seq
            frame = await anext(stream)
            assert validator.is_valid(frame), list(validator.iter_errors(frame))
            assert frame["seq"] == seq
            seq += 1
            return frame

        snapshot = await next_event()
        assert snapshot["type"] == "snapshot"
        assert any(e["kind"] == "request" for e in snapshot["entities"])
        call = mirror.states[CHANNEL]["activeTurn"]["responseParts"][0]["toolCall"]
        call.update(status="running", confirmed="user-action", selectedOption={"id": "allow"})
        mirror.listeners[0]({"method": "action", "params": {"channel": CHANNEL}})
        updates = [await next_event(), await next_event()]
        assert any(event["type"] == "remove" and event["ref"]["kind"] == "request" for event in updates)
        assert any(event["type"] == "put" for event in updates)
        link.alive = False
        assert (await next_event())["type"] == "end"
        await stream.aclose()

    asyncio.run(check())


def test_claude_catalog_projects_scoped_definitions_plugins_and_reported_options():
    client, chat = engine()
    state = chat._homes.connected(HOME).link.client.states[SESSION]
    state["_meta"] = {"saint-elmo/catalog": {
        "commands": [{"name": "review", "description": "Review changes", "argumentHint": "<path>"}],
        "agents": [{"name": "Explore", "description": "Inspect files", "model": "haiku"}],
        "plugins": [{"name": "scratch-plugin", "version": "1.0.0"}],
        "reportedModel": "claude-haiku-5-5", "reportedPermissionMode": "default",
    }}
    with client:
        result = client.get("/api/world", params={"home": HOME, "chat": SID, "kind": "chatOptions,profile,plugin"}).json()
    rows = {e["ref"]["kind"]: e["entity"] for e in result["entities"]}
    assert rows["profile"]["name"] == "Explore"
    assert rows["plugin"]["name"] == "scratch-plugin"
    assert rows["chatOptions"]["model"] == "haiku"
    assert rows["chatOptions"]["reportedModel"] == "claude-haiku-5-5"
    assert rows["chatOptions"]["commands"] == [{"name": "review", "argumentHint": "<path>"}]
    for kind, entity in rows.items():
        assert ENTITY[kind].is_valid(entity)


def test_command_arguments_cannot_override_a_claude_target():
    client, _ = engine()
    with client:
        answer = client.post("/api/commands", json={
            "operation": "invoke", "action": "chats.options",
            "target": {"home": HOME, "kind": "chat", "id": f"{HOME}~different"},
            "arguments": {"session_id": SID},
        }, headers=ORIGIN).json()
    assert answer["code"] == "invalid_arguments"


def test_a_saved_chat_tells_when_where_and_on_which_branch_it_was():
    from fire_engine.homes.supervisor import Homes

    client, chat = engine()
    summary = chat._homes.connected(HOME).link.sessions[SESSION]
    summary["_meta"]["saint-elmo/tree"] = {"workspace": "/tmp/world-claude", "lastActiveAt": 1800000000000}
    summary["_meta"]["saint-elmo/resume"] = {"sessionBranch": "main", "transcriptSize": "1.8KB"}
    with client:
        result = client.get("/api/world", params={"home": HOME, "kind": "chat"}).json()
    assert result["entities"][0]["entity"]["updatedAt"] == 1800000000000
    assert result["entities"][0]["entity"]["launchDirectory"] == "/tmp/world-claude"
    assert result["entities"][0]["entity"]["sessionBranch"] == "main"
    assert result["entities"][0]["entity"]["transcriptSize"] == "1.8KB"
    placed = Homes._placed(HOME, "claude", [{"resource": SESSION, **summary}])
    rows = [row for project in placed.values() for place in project["workspaces"].values() for row in place["chats"]]
    assert [row["branch"] for row in rows] == ["main"], "the panel's filter finds it by its branch"


def test_native_only_claude_surfaces_have_mountable_reasons(monkeypatch):
    from pathlib import Path
    from fire_engine import orca_live
    from fire_engine.homes.supervisor import Home

    monkeypatch.syspath_prepend(str(Path(__file__).resolve().parents[1] / "connections/claude-code"))
    from claude_world import SECTIONS
    monkeypatch.setattr(orca_live, "hub", lambda: None)
    link = SimpleNamespace(client=SimpleNamespace(profile={"world": 1, "userWritesOnly": True, "sections": SECTIONS}))
    sections = Home(id=HOME, state="connected", link=link).as_json()["sections"]
    assert len(sections) == 17
    assert {section["id"] for section in sections if section.get("unavailable")} == {
        "remote-control", "artifacts", "cloud-sessions",
    }


def test_claude_codes_list_is_on_unless_the_user_said_something(monkeypatch):
    from pathlib import Path

    monkeypatch.syspath_prepend(str(Path(__file__).resolve().parents[1] / "connections" / "claude-code"))
    from claude_cli import ClaudeAgentOptions, build_env

    monkeypatch.delenv("CLAUDE_CODE_ENABLE_TODO_TOOLS", raising=False)
    assert build_env(ClaudeAgentOptions())["CLAUDE_CODE_ENABLE_TODO_TOOLS"] == "1"
    monkeypatch.setenv("CLAUDE_CODE_ENABLE_TODO_TOOLS", "0")
    assert build_env(ClaudeAgentOptions())["CLAUDE_CODE_ENABLE_TODO_TOOLS"] == "0"
