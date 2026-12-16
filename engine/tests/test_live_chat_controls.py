import asyncio
from unittest.mock import AsyncMock

import pytest

from fire_engine.chat_lifecycle import LifecycleRefused
from fire_engine.live_chat_controls import ChatControls, latest_fork_point, tab_facts


def test_fork_point_uses_latest_completed_assistant_response():
    items = [
        {"itemId": "settled", "body": {"kind": "turn", "state": "completed"}},
        {"itemId": "first", "body": {"kind": "message", "role": "assistant"},
         "turnScope": {"turnItemId": "settled"}},
        {"itemId": "running", "body": {"kind": "turn", "state": "working"}},
        {"itemId": "draft", "body": {"kind": "message", "role": "assistant"},
         "turnScope": {"turnItemId": "running"}},
    ]
    assert latest_fork_point(items) == "first"
    assert latest_fork_point(items[2:]) is None


def test_tab_facts_project_host_identity_and_pin():
    assert tab_facts({"id": "actual-tab", "isPinned": True, "color": "#3b82f6"}) == {
        "id": "actual-tab", "pinned": True, "color": "#3b82f6",
    }


def test_crew_jump_does_not_open_a_disallowed_chat():
    lane = AsyncMock()
    lane._require_allowed = lambda session_id: (_ for _ in ()).throw(PermissionError()) if session_id == "other-chat" else None
    controls = ChatControls(lane)
    controls.call = AsyncMock(return_value={"location": {"kind": "chat", "sessionId": "other-chat"}})
    with pytest.raises(PermissionError):
        asyncio.run(controls.open_party("orca_session_id:other-chat"))
    controls.call.assert_awaited_once_with("orchestration.partyLocation", {"address": "orca_session_id:other-chat"})
    lane.reopen_chat.assert_not_awaited()


def test_reveal_never_starts_a_local_app_in_scratch(monkeypatch, tmp_path):
    from fire_engine import file_links

    opener = AsyncMock()
    monkeypatch.setattr(file_links, "run_open", opener)
    monkeypatch.setenv("FIRE_NO_OPEN", "1")
    controls = ChatControls(AsyncMock())
    controls.vault_record = AsyncMock(return_value={"cwd": str(tmp_path), "executionHostId": "local"})
    with pytest.raises(LifecycleRefused, match="does not open local apps"):
        asyncio.run(controls.reveal("scratch", "workspace"))
    opener.assert_not_awaited()


def test_saved_prompt_copies_exclude_orca_routing_envelopes():
    lane = AsyncMock()
    lane.lifecycle.recent_closed = {}
    lane._chat.history.return_value = {"items": [
        {"itemId": "prompt", "body": {"kind": "message", "role": "user",
                                     "blocks": [{"type": "text", "text": "Original request"}]}},
        {"itemId": "crew", "body": {"kind": "message", "role": "user", "from": {"kind": "agent"},
                                   "blocks": [{"type": "text", "text": "Update from another agent"}]}},
        {"itemId": "legacy", "body": {"kind": "message", "role": "user",
                                     "blocks": [{"type": "text", "text": "──── From: fixture\n[Reply: orca orchestration reply --id fixture]"}]}},
    ]}
    controls = ChatControls(lane)
    controls.vault_record = AsyncMock(return_value={"lastUserPrompt": "──── From: fixture\n[Reply: orca orchestration reply --id fixture]"})
    preview = asyncio.run(controls.preview("scratch"))
    assert preview["firstPrompt"] == preview["recentPrompt"] == "Original request"
    assert [item["itemId"] for item in preview["items"]] == ["prompt", "crew"]
