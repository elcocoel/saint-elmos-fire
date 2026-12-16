"""The spec check refuses what it should (pytest; no network, no engine).

    .venv/bin/python -m pytest packages/saint-elmo-contract/tools -q -p no:cacheprovider
"""

from __future__ import annotations

import copy
import re
import json
from pathlib import Path

import pytest

from spec_check import PKG, Checker

CHAT = "ahp-chat:/019a7c1e-5d2b-7c3e-9f10-2b6d8e4a1c55"


def failures(frames: list[dict]) -> list[str]:
    checker = Checker()
    requests: dict = {}
    for i, frame in enumerate(frames):
        checker.check_frame(f"t{i}", frame, requests)
    return checker.failures


def test_the_package_validates():
    assert Checker().run([]) == 0


def test_every_example_has_frames_or_files():
    for path in (PKG / "examples").glob("*.json"):
        data = json.loads(path.read_text())
        assert data.get("frames") or data.get("files"), path.name


@pytest.mark.parametrize("frame,needle", [
    ({"jsonrpc": "2.0", "method": "action", "params": {"channel": CHAT, "serverSeq": 1, "action": {"type": "chat/delta", "turnId": "t"}}}, "partId"),
    ({"jsonrpc": "2.0", "method": "action", "params": {"channel": CHAT, "serverSeq": 1, "action": {"type": "x-saint-elmo/nope"}}}, "unknown extension action"),
    ({"jsonrpc": "2.0", "method": "action", "params": {"channel": CHAT, "serverSeq": 1, "action": {"type": "x-saint-elmo/item", "item": {"kind": "message"}}}}, "itemId"),
    ({"jsonrpc": "2.0", "id": 1, "method": "x-saint-elmo/teleport", "params": {"channel": CHAT}}, "unknown extension request"),
    ({"jsonrpc": "2.0", "id": 1, "method": "x-saint-elmo/close", "params": {"channel": CHAT}}, "stop"),
    ({"jsonrpc": "2.0", "id": 1, "method": "x-saint-elmo/where", "params": {"channel": "ahp-root://"}}, "ahp-chat"),
    ({"jsonrpc": "2.0", "id": 1, "method": "listSessions", "params": {}}, "channel"),
    ({"jsonrpc": "2.0", "id": 1, "method": "subscribe", "params": {"channel": CHAT, "_meta": {"saint-elmo/pace": "sometimes"}}}, "saint-elmo/pace"),
    ({"jsonrpc": "2.0", "id": 1, "method": "subscribe", "params": {"channel": CHAT, "_meta": {"saint-elmo/unheard-of": 1}}}, "unknown key"),
    ({"jsonrpc": "2.0", "method": "dispatchAction", "params": {"channel": CHAT, "clientSeq": 1, "action": {"type": "chat/pendingMessageSet", "id": "m1", "message": {"text": "x", "origin": {"kind": "user"}}}}}, "kind"),
    ({"jsonrpc": "2.0", "method": "dispatchAction", "params": {"channel": CHAT, "clientSeq": 1, "action": {"type": "x-saint-elmo/item", "item": {}}}}, "don't dispatch"),
    ({"jsonrpc": "2.0", "id": 9, "result": {}}, "no request before it"),
    ({"id": 1, "method": "ping", "params": {"channel": "ahp-root://"}}, "JSON-RPC 2.0"),
])
def test_bad_frames_are_refused(frame, needle):
    found = failures([frame])
    assert found and any(needle in f for f in found), found


def test_a_result_is_checked_against_its_request():
    request = {"jsonrpc": "2.0", "id": 5, "method": "x-saint-elmo/outline", "params": {"channel": CHAT}}
    bad = {"jsonrpc": "2.0", "id": 5, "result": {"sessionId": "s", "entries": [{"itemId": "u1"}]}}
    assert any("omittedEntries" in f or "sequence" in f for f in failures([request, bad]))
    good = {"jsonrpc": "2.0", "id": 5, "result": {"sessionId": "s", "entries": [], "omittedEntries": 0}}
    assert failures([request, good]) == []


def test_an_extension_error_carries_a_known_kind():
    request = {"jsonrpc": "2.0", "id": 6, "method": "x-saint-elmo/close", "params": {"channel": CHAT, "stop": False}}
    good = {"jsonrpc": "2.0", "id": 6, "error": {"code": -32011, "message": "The chat is working", "data": {"kind": "saint-elmo/needsConfirm"}}}
    bad = copy.deepcopy(good)
    bad["error"]["data"]["kind"] = "please"
    assert failures([request, good]) == []
    assert failures([request, bad])


def test_a_registry_entry_is_read_as_it_is():
    """The user's 180: no field of an entry is required, and nothing in it is a grant."""
    checker = Checker()
    for value in ({}, {"name": "Other App"}, {"recipe": {"command": ["bridge"]}}, {"anything": ["else"]}):
        checker.check_file_entry("t", {"schema": "registry#HomeEntry", "value": value})
    assert checker.failures == []
    assert "Grant" not in checker.s.docs["registry"]["$defs"] and "grants" not in CONTRACT


def test_a_live_file_on_another_host_is_refused():
    example = json.loads((PKG / "examples" / "registry.json").read_text())
    entry = copy.deepcopy(next(f for f in example["files"] if f["schema"].endswith("LiveFile")))
    entry["value"]["url"] = "ws://0.0.0.0:9000"
    checker = Checker()
    checker.check_file_entry("t", entry)
    assert checker.failures


def test_markdown_blocks_are_checked(tmp_path: Path):
    md = tmp_path / "guide.md"
    md.write_text("Some words.\n\n```json frame\n" + json.dumps(
        {"jsonrpc": "2.0", "id": 1, "method": "x-saint-elmo/where", "params": {"channel": "ahp-root://"}}) + "\n```\n")
    checker = Checker()
    checker.check_markdown(md)
    assert checker.failures


# ── the levels: talk first, then all chats, then the layers ─────

CONTRACT = json.loads((PKG / "contract.json").read_text())


def level_failures(contract: dict) -> list[str]:
    checker = Checker()
    checker.check_levels(contract)
    return checker.failures


def test_every_capability_is_in_exactly_one_group():
    assert level_failures(CONTRACT) == []
    ids = [layer["id"] for layer in CONTRACT["levels"]["layers"]]
    ordered = ["usage", "files", "closeReopen", "handoff", "crew", "history", "settings", "queue"]
    assert [i for i in ids if i in ordered] == ordered, "the order"
    assert ids[0] == "continue", "carrying on a read-only chat comes first: it is the all-chats level's write side"
    layer = lambda contract, layer_id: next(l for l in contract["levels"]["layers"] if l["id"] == layer_id)  # noqa: E731
    broken = copy.deepcopy(CONTRACT)
    layer(broken, "usage")["capabilities"].remove("usage")
    assert any("usage is in no layer" in f for f in level_failures(broken))
    broken = copy.deepcopy(CONTRACT)
    layer(broken, "files")["capabilities"].append("usage")
    assert any("usage is in two layers" in f for f in level_failures(broken))


def test_the_mapping_template_and_the_guide_name_every_layer():
    template = (PKG / "connect" / "templates" / "MAPPING.md").read_text()
    guide = (PKG / "connect" / "GUIDE.md").read_text()
    for layer in CONTRACT["levels"]["layers"]:
        assert f"| {layer['label']} |" in guide, f"GUIDE.md's layers table has no row for {layer['label']}"
        assert f"| {layer['label']} |" in template, f"templates/MAPPING.md's layers table has no row for {layer['label']}"
    for cap in CONTRACT["capabilities"]:
        assert f"`{cap}`" in guide, f"GUIDE.md never names {cap}"



def test_new_chats_and_model_choice_are_grouped_with_talk():
    """New chats and the model choice are "a highly desired feature, not secondary": the guide lists them
    with Talk. A grouping for reading (the 180): nothing is required, and no capability carries a grant."""
    talk = CONTRACT["levels"]["talk"]
    assert talk["capabilities"] == ["start", "models"] and "requires" not in talk and "needs" not in talk
    assert "required" not in CONTRACT["core"]
    assert not any("grant" in spec for spec in CONTRACT["capabilities"].values())
    in_layers = {c for layer in CONTRACT["levels"]["layers"] for c in layer["capabilities"]}
    assert not {"start", "models"} & in_layers
    broken = copy.deepcopy(CONTRACT)
    broken["levels"]["layers"][0]["capabilities"].append("start")
    assert any("start is in two" in f for f in level_failures(broken))



def test_read_only_chats_carry_on_here():
    """Read-only chats carry on here (Claude Code's agent: its desktop chats are read-only because
    the app gives no local way to send into them). continue forks or resumes such a chat into one
    the bridge runs, with its whole history; Fire then sends the user's words into it as an ordinary turn."""
    request = CONTRACT["extension"]["requests"]["x-saint-elmo/continue"]
    assert (request["channel"], request["params"], request["result"], request["capability"]) == (
        "chat", "ChatParams", "ContinueResult", "continue")
    assert CONTRACT["extension"]["meta"]["saint-elmo/continues"]["def"] == "ContinuesMeta"
    assert failures([
        {"jsonrpc": "2.0", "id": 9, "method": "x-saint-elmo/continue", "params": {"channel": CHAT}},
        {"jsonrpc": "2.0", "id": 9, "result": {"session": "ahp-session:/copy-1", "title": "Fix the login form"}},
    ]) == []
    assert failures([
        {"jsonrpc": "2.0", "id": 9, "method": "x-saint-elmo/continue", "params": {"channel": CHAT}},
        {"jsonrpc": "2.0", "id": 9, "result": {"title": "no session"}},
    ])


# ── the 180: the guide and the message inform; nothing in them is a rule ─────────────────────────────

RULE_WORDS = re.compile(r"\b(must|required|never|don't ask|grants?|otherWriters)\b", re.I)


def test_the_guide_and_the_message_carry_no_rules_and_say_local_only_first():
    guide = (PKG / "connect" / "GUIDE.md").read_text()
    start = (PKG / "connect" / "START.md").read_text()
    message = start.split("\n---\n")[1].strip()
    assert RULE_WORDS.findall(guide) == [] and RULE_WORDS.findall(start) == []
    assert "running locally on this computer" in guide.split("## ")[0], "the guide says it, at the top"
    first = message.splitlines()[0]
    assert "running locally" in first and "local mode" in first and "carry on" in first
    assert len(message.split()) < 140, "the message is a few lines"
    assert len(guide.splitlines()) < 120, "the guide is one page"
