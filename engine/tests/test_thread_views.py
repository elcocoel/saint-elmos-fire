import json
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "connections/copilot"))

from fire_engine.orca_activity import activity_threads
from timeline import timeline_page


def test_activity_uses_native_titles_and_structured_identity():
    worktrees = [{"worktreeId": "repo::scratch", "repo": "repo", "displayName": "main", "agents": [
        {"paneKey": "structured-agent-session-chat-id:leaf", "structuredHostOwned": True,
         "conversationName": "Scratch chat", "agentType": "codex", "state": "done", "updatedAt": 10},
        {"paneKey": "terminal:leaf2", "conversationName": "Scratch terminal", "agentType": "codex",
         "state": "working", "updatedAt": 20},
    ]}]
    rows = activity_threads(worktrees)
    assert [row["title"] for row in rows] == ["Scratch terminal", "Scratch chat"]
    assert "chat" not in rows[0]
    assert rows[1]["chat"] == "chat-id"
    assert rows[1]["workspace"] == "main"


def test_copilot_page_keeps_tool_at_its_start_and_correlates_later_output(tmp_path):
    journal = tmp_path / "events.jsonl"
    events = [
        ("user.message", {"content": "Read the witness", "transformedContent": "Internal context"}),
        ("tool.execution_start", {"toolCallId": "shell-1", "toolTitle": "Running command",
                                  "toolName": "bash", "arguments": {"command": "cat witness", "description": "Read witness"}}),
        ("tool.execution_complete", {"toolCallId": "shell-1", "success": True,
                                     "shellExecution": {"exitCode": 0},
                                     "result": {"content": "WITNESS\n<shellId: 0 completed with exit code 0>"}}),
        ("assistant.message", {"content": "Done"}),
    ]
    journal.write_text("".join(json.dumps({"id": str(i), "type": kind, "data": data}) + "\n"
                               for i, (kind, data) in enumerate(events)) + '{"torn":')
    recent = timeline_page(journal, before=None, limit=1)
    assert recent["items"][0]["text"] == "Done"
    assert recent["hasOlder"]
    earlier = timeline_page(journal, before=recent["oldestSequence"], limit=2)
    assert [item["itemId"] for item in earlier["items"]] == ["0", "1"]
    assert earlier["items"][0]["text"] == "Read the witness"
    assert earlier["items"][1]["tool"]["output"] == "WITNESS"
    assert earlier["items"][1]["tool"]["input"] == "cat witness"
    assert earlier["items"][1]["tool"]["name"] == "Shell · Read witness"
    assert not earlier["hasOlder"]


def test_timeline_composer_refuses_authenticated_agent_request(monkeypatch):
    from fastapi.testclient import TestClient

    from conftest import FakeOrcaChat, FakeResources
    from fire_engine.app import create_app
    from fire_engine.homes.routes import OrcaOnly
    from fire_engine.lane import ChatLane

    monkeypatch.setenv("FIRE_SESSION_SECRET", "thread-test-owner")
    base = "http://127.0.0.1:8231"
    guard, _ = create_app(port=8231, lane=ChatLane(FakeOrcaChat()), resources=FakeResources(),
                          warm=False, modules=[OrcaOnly(None)])
    guard.agent_token = b"thread-test-agent"
    command = {"operation": "invoke", "action": "chats.send", "arguments": {"text": "Refuse this prompt."},
               "target": {"home": "copilot", "kind": "chat", "id": "copilot~scratch"}}
    with TestClient(guard, base_url=base) as client:
        result = client.post("/api/commands", json=command, headers={"Authorization": "Bearer thread-test-agent"})
    assert result.status_code == 200
    assert result.json()["code"] == "action_unavailable"
    assert result.json()["message"].startswith("Your user's own:") and "Ask your user" in result.json()["message"]


def test_native_tool_detail_matches_only_the_requested_call(tmp_path):
    from timeline import timeline_tool_detail

    journal = tmp_path / "events.jsonl"
    events = [
        ("tool.execution_start", {"toolCallId": "unrelated", "arguments": {"command": "wrong"}}),
        ("tool.execution_complete", {"toolCallId": "unrelated", "result": {"content": "wrong"}}),
        ("tool.execution_start", {"toolCallId": "wanted", "arguments": {"command": "printf witness"}}),
        ("tool.execution_complete", {"toolCallId": "wanted", "shellExecution": {"exitCode": 0},
                                     "result": {"content": "witness\n<shellId: 0 completed with exit code 0>"}}),
    ]
    journal.write_text("".join(json.dumps({"type": kind, "data": data}) + "\n" for kind, data in events))
    assert timeline_tool_detail(journal, "wanted") == {"text": "printf witness\n\nwitness", "partial": False}
    assert timeline_tool_detail(journal, "missing") is None
