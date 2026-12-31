"""A chat begun in Codex itself is as complete in Fire as one begun in Fire. ``recordings/codex/every_kind.jsonl`` is what the
real codex-cli 0.180.0 wrote for one chat of every kind, with a made-up model: a message wrapped by its desktop app, changed
files, commands, a server's tools, a web search, a helper, a plan, words into a running turn, a chat it shortened, a review,
and a command that ended after its turn."""

from __future__ import annotations

import importlib
import json
import sys
from pathlib import Path

import pytest

from fire_engine.connections import LIBRARY_DIR
from fire_engine.homes.chat import page_of
from saint_elmo_kit.ahp_reducers import reduce

RECORDING = Path(__file__).with_name("recordings") / "codex" / "every_kind.jsonl"
MODULES = ("journal", "asks", "recorded", "notices", "permissions")


@pytest.fixture
def codex(monkeypatch):
    monkeypatch.syspath_prepend(str(LIBRARY_DIR / "codex"))
    before = {name: sys.modules.pop(name, None) for name in MODULES}
    yield {name: importlib.import_module(name) for name in MODULES}
    for name, module in before.items():
        sys.modules.pop(name, None)
        if module is not None:
            sys.modules[name] = module


def _printed(item):
    result = item.get("result") or {}
    found = "\n".join(page["title"] for page in item.get("results") or [])
    return item.get("aggregatedOutput") or "".join(block["text"] for block in result.get("content") or []) or found


WORDS = (lambda item: item.get("tool") or item["type"], _printed, lambda item: "")


def _rows(state):
    for item in page_of(state, 200)["items"]:
        body = item["body"]
        if body["kind"] == "message" and body["blocks"][0].get("text"):
            yield body["role"], body["blocks"][0]["text"].strip()
        elif body["kind"] == "diff":
            yield "diff", body["path"]
        elif body["kind"] == "tool-call":
            yield body["name"], body["state"], body["input"], body.get("outputChars", 0) > 0
        elif body["kind"] == "status":
            yield body.get("presentation") or body["tone"], body["text"]


def test_every_kind_a_chat_of_codexs_own_can_hold_shows(codex, tmp_path):
    journal = codex["journal"]
    begun = {"status": 1, "modifiedAt": "2026-12-01T09:00:00Z", "turns": [], "title": "A chat"}
    events, *_ = journal.piece(RECORDING, 0, None)
    state, chat, book, unseen = begun, type("Chat", (), {})(), journal.Book(begun), type("Chat", (), {})()
    for start, event in events:
        for action in journal.told(start, event, (state.get("activeTurn") or {}).get("id"), chat, WORDS):
            state = reduce("chat", state, action)
        for action in journal.told(start, event, book.active(), unseen, WORDS):
            book.add(action)
    done = ("assistant", "Done with that.")
    rows = list(_rows(state))
    helped = rows.pop(next(n for n, row in enumerate(rows) if row[0] == "assistant" and "FINAL_ANSWER" in row[1]))
    assert helped and rows == [
        ("user", "files please"), ("diff", "/work/notes/one.md"), ("diff", "/work/README.md"), ("diff", "/work/notes/one.md"), done,
        ("user", "command please"), ("commandExecution", "completed", "/bin/zsh -lc 'echo one; echo two'", True),
        ("commandExecution", "failed", "/bin/zsh -lc 'ls /nowhere-at-all'", True), done,
        ("user", "tool please"), ("say", "completed", '{"words": "hello from the tool"}', True), ("fail", "failed", "asks", True), done,
        ("user", "standalone please"), ("webSearch", "completed", "how tall is the lighthouse", True), done,
        ("user", "helper please"),
        ("user", "plan please"), ("assistant", "Here is the plan."), ("assistant", "# Count the notes\n\n1. List the files.\n2. Write the count."),
        ("user", "slow please"), ("user", "and also this"), ("assistant", "You said: and also this"),
        ("compaction", "Context compacted"),
        ("notice", ">> Code review started: current changes <<"), ("notice", "<< Code review finished >>"),
        ("assistant", "One small thing.\n\nReview comment:\n\n- [P2] Heading lost — /work/README.md:1-1\n  The old heading is gone."),
        ("commandExecution", "completed", "/bin/zsh -lc 'sleep 6; echo woke'", True)]
    assert "activeTurn" not in state and len({turn["id"] for turn in state["turns"]}) == len(state["turns"]), "each turn once, and over"
    assert state["turns"][0]["duration"] > 0 and state["turns"][0]["message"]["attachments"][0]["label"] == "README.md"
    assert book.into(begun, False)["turns"] == state["turns"], "put together unseen, it is the same chat"
    helpers = [said for _, event in events if (said := codex["recorded"].helper(event))]
    assert [(one["kind"], one["agentPath"], bool(one["agentThreadId"] and one["startedAtMs"])) for one in helpers] == [
        ("started", "/root/count_notes", True), ("completed", "/root/count_notes", True)]


@pytest.mark.parametrize(("sent", "words", "files"), [
    (["Hello"], "Hello", []),
    (["# My plan\n\n## My request:\nis a heading of mine"], "is a heading of mine", []),
    (["## My request:\nis how I begin"], "## My request:\nis how I begin", []),
    (["# Files mentioned by the user:\n\n## a.md: /work/a.md\n\n## My request for Codex:\nRead it\n"], "Read it", [("a.md", "document")]),
    (["Look", "# Files mentioned by the user:\n\n## b.png: /work/b.png\nImage attachment: true\n"], "Look", [("b.png", "image")]),
])
def test_a_message_is_the_users_own_words_and_files(codex, sent, words, files):
    said = codex["recorded"].message([{"type": "text", "text": text} for text in sent])
    assert said["text"] == words and [(one["label"], one["displayKind"]) for one in said.get("attachments", [])] == files


def test_a_moved_file_and_an_opened_page_say_what_they_are(codex):
    live = codex["recorded"].live
    moved = live({"type": "FileChange", "id": "1", "changes": {"/work/a": {"type": "update", "unified_diff": "@@ -1 +1 @@\n-a\n+b\n", "move_path": "/work/b"}}})
    assert moved["changes"] == [{"path": "/work/a", "kind": {"type": "update"}, "diff": "@@ -1 +1 @@\n-a\n+b\n\n\nMoved to: /work/b"}]
    opened = live({"type": "Extension", "kind": "web.search", "id": "2", "query": "", "action": {"type": "open_page", "url": "https://example.com"}})
    assert opened["type"] == "webSearch" and codex["asks"].tool_words(opened) == "https://example.com"
    assert live({"type": "Extension", "kind": "clock.sleep", "id": "3"})["type"] not in codex["recorded"].CALLS
    assert json.loads(json.dumps(moved)) == moved
