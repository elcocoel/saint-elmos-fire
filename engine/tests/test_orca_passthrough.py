"""Each ItemView carries Orca's own item fields (`orca`) for the page's row
classifiers, minus a tool's output, a turn's contextUsage, and anything past the caps (pure, no Orca)."""

import json

from fire_engine.orca_chat import ORCA_INPUT_MAX, ORCA_TEXT_MAX, normalize_item, orca_passthrough


def test_message_passes_through_with_its_blocks_scope_and_time():
    item = {
        "itemId": "m1", "revision": 2, "sequence": 7, "observedAt": 1794847150735, "agentId": "a1",
        "body": {"kind": "message", "role": "assistant",
                 "from": {"senders": [{"name": "coordinator", "agent": "claude", "relation": "coordinator"}]},
                 "blocks": [{"type": "text", "text": "hello", "presentation": "turn-notice"}]},
        "turnScope": {"kind": "turn", "turnItemId": "turn-1"},
    }
    view = normalize_item(item)
    assert view["observedAt"] == 1794847150735
    assert view["text"] == "hello"
    assert view["orca"] == {
        "body": item["body"], "turnScope": item["turnScope"], "observedAt": 1794847150735, "agentId": "a1",
    }


def test_tool_output_never_travels_but_its_size_and_timing_do():
    item = {
        "itemId": "t1", "sequence": 9,
        "body": {"kind": "tool-call", "name": "Bash", "callId": "c1", "state": "completed", "exitCode": 0,
                 "durationMs": 1200, "input": {"command": "x" * (ORCA_INPUT_MAX + 50)}, "output": "SECRET OUTPUT"},
    }
    body = orca_passthrough(item)["body"]
    assert "output" not in body and "SECRET OUTPUT" not in json.dumps(normalize_item(item))
    assert body["outputChars"] == len("SECRET OUTPUT")
    assert body["durationMs"] == 1200 and body["exitCode"] == 0
    assert isinstance(body["input"], str) and len(body["input"]) == ORCA_INPUT_MAX


def test_turn_keeps_its_timing_and_drops_context_usage():
    item = {
        "itemId": "turn-1", "sequence": 3, "observedAt": 10,
        "body": {"kind": "turn", "turnId": "u", "state": "completed", "outcome": "success", "userItemId": "m0",
                 "startedAt": 100, "requestedAt": 90, "completedAt": 5000, "durationMs": 4800,
                 "contextUsage": {"used": {"kind": "report", "categories": [{"name": "Messages", "tokens": 1}]}}},
        "turnScope": {"kind": "thread"},
    }
    body = normalize_item(item)["orca"]["body"]
    assert "contextUsage" not in body
    assert {k: body[k] for k in ("startedAt", "requestedAt", "completedAt", "durationMs", "outcome", "userItemId")} == {
        "startedAt": 100, "requestedAt": 90, "completedAt": 5000, "durationMs": 4800, "outcome": "success", "userItemId": "m0",
    }


def test_long_text_blocks_are_capped_and_the_source_is_not_mutated():
    text = "y" * (ORCA_TEXT_MAX + 10)
    item = {"itemId": "m2", "body": {"kind": "message", "role": "reasoning", "blocks": [{"type": "text", "text": text}]}}
    body = orca_passthrough(item)["body"]
    assert len(body["blocks"][0]["text"]) == ORCA_TEXT_MAX
    assert len(item["body"]["blocks"][0]["text"]) == ORCA_TEXT_MAX + 10
