"""Going back to an earlier message: which of the app's messages it is, and what an app's own files say of it afterwards."""
from __future__ import annotations

import json
import sys

import pytest

from fire_engine.acp_home import point_of
from fire_engine.connections import LIBRARY_DIR


def _turn(ident, words, state="complete", added=()):
    return {"id": ident, "state": state, "message": {"text": words},
            "responseParts": [{"kind": "markdown", "content": word, "_meta": {"saint-elmo/role": "user"}} for word in added]}


def test_the_message_is_found_from_the_end_or_not_at_all():
    turns = [_turn("a", "yes"), _turn("b", "count", "cancelled"), _turn("c", "yes", added=["and this"])]
    assert point_of(turns, 2, [("yes", 1), ("count", 2), ("yes", 3)]) == 3
    assert point_of(turns, 0, [("yes", 1), ("yes", 3)]) == 1, "the app left out the turn that was stopped"
    assert point_of(turns, 2, [("yes", 1), ("yes", 3), ("and this", 4)]) == 3, "words added to a turn, as a message of their own"
    assert point_of(turns, 0, [("yes", 1), ("count", 2), ("something else", 3)]) is None, "written elsewhere meanwhile"


@pytest.fixture
def module(monkeypatch):
    def load(app, name):
        monkeypatch.syspath_prepend(str(LIBRARY_DIR / app))
        for known in [key for key, value in sys.modules.items() if str(LIBRARY_DIR) in str(getattr(value, "__file__", ""))]:
            monkeypatch.delitem(sys.modules, known)
        return __import__(name)
    return load


def test_a_codex_chat_gone_back_in_is_read_through_the_files_before_it(module, tmp_path):
    """As codex-cli 0.180.0 keeps it: a new file each time, which names the one before it and where that one counts to."""
    journal = module("codex", "journal")
    day, other = tmp_path / "sessions/2026/12/29", tmp_path / "sessions/2026/12/30"
    day.mkdir(parents=True), other.mkdir()

    def write(path, base, *words):
        lines = [{"type": "session_meta", "payload": {"id": "chat", **({"history_base": base} if base else {})}},
                 *({"type": "event_msg", "payload": {"type": "user_message", "message": word}} for word in words)]
        path.write_text("".join(json.dumps(line) + "\n" for line in lines))
        return path

    def until(path, count):
        return sum(len(line) for line in path.read_bytes().splitlines(keepends=True)[:count])

    def told(path):
        out, offset, last = [], 0, False
        while not last:
            events, offset, last, _, _ = journal.piece(path, offset, None)
            out += [event["payload"]["message"] for _, event in events]
        return out, offset
    first = write(day / "rollout-1-chat.jsonl", None, "one", "two", "three")
    second = write(other / "rollout-2-chat_b.jsonl", {"thread_id": "chat", "end_byte_offset": until(first, 3)}, "four", "five")
    third = write(other / "rollout-3-chat_c.jsonl", {"thread_id": "b", "end_byte_offset": until(second, 2)})
    assert told(second)[0] == ["one", "two", "four", "five"]
    words, offset = told(third)
    assert words == ["one", "two", "four"] and offset == journal.before(third) + third.stat().st_size
    with third.open("a") as file:
        file.write(json.dumps({"type": "event_msg", "payload": {"type": "user_message", "message": "six"}}) + "\n")
    assert [event["payload"]["message"] for _, event in journal.piece(third, offset, None)[0]] == ["six"]


def test_a_claude_code_chat_gone_back_in_shows_what_stayed(module, tmp_path):
    """As Claude Code 2.1.358 keeps it: every message stays in the file, and a line says which one was gone back to."""
    transcript = module("claude-code", "transcript")
    path = tmp_path / "chat.jsonl"

    def says(ident, words):
        return [{"type": "user", "uuid": ident, "turnOrigin": "human", "message": {"content": words}},
                {"type": "assistant", "uuid": ident + "-a", "message": {"content": [{"type": "text", "text": "Yes."}], "stop_reason": "end_turn"}}]

    def write(*entries):
        with path.open("a") as file:
            file.write("".join(json.dumps(entry) + "\n" for entry in entries))
    reader = transcript.TranscriptReader(path, lambda name, _input: (name, name, name))
    write(*says("one", "First"), *says("two", "Second"), *says("three", "Third"))
    second = [action["turnId"] for action in reader.read_new() if action["type"] == "chat/turnStarted"][1]
    write({"type": "last-prompt", "lastPrompt": "Third", "explicit": True, "rewound": True, "cutUuid": "two"}, *says("four", "Fourth"))
    after = reader.read_new()
    assert after[0] == {"type": "chat/truncated", "before": second}
    assert [words for words, _, _ in reader.begun] == ["First", "Fourth"]


def test_a_claude_code_command_is_shown_and_gone_back_to_as_it_was_typed(module, tmp_path):
    """As Claude Code 2.1.358 keeps a "/goal": its name and its words in marks of its own."""
    transcript = module("claude-code", "transcript")
    path = tmp_path / "chat.jsonl"
    kept = ("<command-name>/goal</command-name>\n            <command-message>goal</command-message>\n"
            "            <command-args>the harbour plan is ready</command-args>")
    path.write_text(json.dumps({"type": "user", "uuid": "one", "turnOrigin": "sdk", "message": {"content": kept}}) + "\n")
    reader = transcript.TranscriptReader(path, lambda name, _input: (name, name, name))
    assert reader.read_new()[0]["message"] == {"text": "/goal the harbour plan is ready"}
    assert point_of([_turn("a", "/goal the harbour plan is ready")], 0, [(words, uuid) for words, uuid, _ in reader.begun]) == "one"
    assert transcript.typed("What does <command-name>/goal</command-name> mean?") == "What does <command-name>/goal</command-name> mean?"


def test_an_opencode_goal_is_found_by_opencodes_own_mark(module):
    """As OpenCode 2.7.0 keeps it: a message in its own words that names the goal; the rounds after it name the same one."""
    chats = module("opencode", "server_chats")

    def own(goal, words):
        return {"type": "synthetic", "text": words, "metadata": {"source": "goal", "goalID": goal}}
    messages = [{"type": "user", "text": "Hello"}, own("g1", "A goal is now active. Objective: the plan is ready"),
                own("g1", "Go on. Objective: the plan is ready"), own("g2", "A goal is now active. Objective: the plan")]
    assert chats.goals_given(messages, ["Hello", "/goal the plan", "/goal the plan is ready", "/goal clear"]) == {
        1: "/goal the plan is ready", 3: "/goal the plan"}
