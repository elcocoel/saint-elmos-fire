"""The parts behind ``test_the_chat_itself.py`` that one app alone has, or that no stand-in can be made to do."""
from __future__ import annotations

import asyncio
import base64
import json
import runpy
from pathlib import Path
from types import SimpleNamespace

import pytest

from fire_engine import acp_home, world_home
from fire_engine.homes import layers
from fire_engine.homes.chat import _call_items, page_of
from fire_engine.homes.supervisor import start_said
from saint_elmo_kit.host import Host
from saint_elmo_kit.start_reason import START_SAID, say_start_failed, start_reason
from saint_elmo_kit.tool_facts import ASKED_BECAUSE, PLAN

CONNECTIONS = Path(__file__).resolve().parents[1] / "connections"


# ── an app that does not start says why ──

@pytest.mark.parametrize("printed, reason", [
    ("Error: error loading config: unknown variant `max`, expected one of `low`, `high`\n    at line 3",
     "error loading config: unknown variant `max`, expected one of `low`, `high`"),
    ("\x1b[2m2026-12-23T22:05:50Z\x1b[0m \x1b[31mERROR\x1b[0m codex_core::x: Could not open the state folder\nbye",
     "Could not open the state folder"),
    ("node:internal/errors:540\n    throw err;\n\nError: Cannot find module 'left'\n    at x (y.js:1)\n\nNode.js v26.0.0",
     "Cannot find module 'left'"),
    ("", ""), ("}\n", ""),
])
def test_the_reason_is_what_the_app_printed(printed, reason):
    assert start_reason(printed) == reason


def test_the_reason_goes_from_the_bridges_log_to_the_notice(tmp_path, capsys):
    say_start_failed("Error: The config is broken.")
    log = tmp_path / "bridge.log"
    log.write_text(f"{START_SAID}an older reason\n")
    since = log.stat().st_size
    assert start_said(log, since) == ""
    log.write_text(log.read_text() + capsys.readouterr().err)
    assert start_said(log, since) == "The config is broken."


@pytest.mark.parametrize("method, failure, told", [
    ("createSession", RuntimeError("failed to load configuration: /x/config.toml:1:8: string values must be quoted"),
     "failed to load configuration: /x/config.toml:1:8: string values must be quoted"),
    ("createSession", KeyError("cwd"), "Internal error"),
    ("createSession", RuntimeError(""), "Internal error"),
    ("listSessions2", RuntimeError("failed on the inside"), "Internal error"),
])
def test_a_chat_the_app_would_not_start_says_why(method, failure, told):
    """The app's own words reach the user; a fault of the bridge itself stays in its log."""
    async def fails(_conn, _params):
        raise failure

    sent = []
    bridge = SimpleNamespace(requests={method: fails}, lists=None, profile=None)
    bridge._dispatch_request = lambda *given: Host._dispatch_request(bridge, *given)
    asyncio.run(Host._answer(bridge, SimpleNamespace(initialized=True, send=sent.append), 1, method, {}))
    assert sent[0]["error"]["message"] == told


def test_a_slow_app_has_the_whole_minute_for_its_first_chat():
    """The engine waits as long as it says, and the app's bridge gives up just before it."""
    asked = []

    async def request(method, params, *, timeout_s=None):
        asked.append((method, timeout_s))

    home = SimpleNamespace(link=SimpleNamespace(client=SimpleNamespace(request=request)))
    asyncio.run(layers.Layers._ask(SimpleNamespace(), "slow", home, "createSession", {}, timeout_s=layers.START_TIMEOUT_S))
    assert asked == [("createSession", layers.START_TIMEOUT_S)] and layers.START_TIMEOUT_S == 60
    assert 50 <= acp_home.START_S < layers.START_TIMEOUT_S


# ── the approval card says why the app asks ──

def test_the_approval_says_why_the_app_asks():
    call = {"toolCallId": "c", "status": "pending-confirmation", "confirmationTitle": "Run rm -rf ./gone?", "toolInput": "rm -rf ./gone",
            "options": [{"id": "accept", "label": "Accept", "kind": "approve"}]}
    said = lambda meta: next((i["body"]["detail"], i["body"].get("decisionReason")) for i in page_of({"activeTurn": {"id": "t", "startedAt": 1, "message": {"text": "x"}, "responseParts": [  # noqa: E731
        {"kind": "toolCall", "toolCall": {**call, **meta}}]}})["items"] if i["body"]["kind"] == "approval")
    assert said({"_meta": {ASKED_BECAUSE: "It deletes a folder."}}) == ("rm -rf ./gone", "It deletes a folder.")
    assert said({}) == ("rm -rf ./gone", None)


def test_only_a_plan_is_marked_as_one():
    call = {"toolCallId": "c", "status": "pending-confirmation", "confirmationTitle": "Finish planning?", "toolInput": "# Beds",
            "options": [{"id": "accept", "label": "Accept", "kind": "approve"}]}
    body = lambda meta: next(i["body"] for i in page_of({"activeTurn": {"id": "t", "startedAt": 1, "message": {"text": "x"}, "responseParts": [  # noqa: E731
        {"kind": "toolCall", "toolCall": {**call, "_meta": meta}}]}})["items"] if i["body"]["kind"] == "approval")
    assert body({PLAN: True})["subject"] == {"kind": "plan", "text": "# Beds"}
    assert "subject" not in body({}), "a command stays in the card's code box"


def test_a_plan_on_its_card_is_not_said_again_on_the_row_above_it():
    row = lambda status, meta: _call_items({"toolCallId": "c", "status": status, "displayName": "Plan", "_meta": meta,  # noqa: E731
                                            "toolInput": "# Beds"}, "t:c", tool_details=False)[0]["body"]["input"]
    assert row("pending-confirmation", {PLAN: True}) == ""
    assert row("completed", {PLAN: True}) == "# Beds" == row("pending-confirmation", {})


# ── Claude Code's own transcript, read again ──

@pytest.fixture
def claude(monkeypatch):
    monkeypatch.syspath_prepend(str(CONNECTIONS / "claude-code"))


def _transcript(tmp_path, *entries):
    reader = runpy.run_path(str(CONNECTIONS / "claude-code/transcript.py"))["TranscriptReader"]
    path = tmp_path / "chat.jsonl"
    path.write_text("".join(json.dumps({"uuid": f"u{n}", "entrypoint": "sdk-py", **entry}) + "\n" for n, entry in enumerate(entries)))
    return reader(path, lambda name, given: (name, name, name)).read_new()


def _said(at, role, text, **more):
    return {"type": role, "timestamp": f"2026-12-23T10:{at}Z", "message": {"role": role, "content": [{"type": "text", "text": text}],
            **({"stop_reason": "end_turn"} if role == "assistant" else {})}, **more}


def test_a_message_sent_from_fire_reads_as_it_was_sent(claude, tmp_path):
    words = "Look at these\n\nAttached files:\n- a (1).png: /tmp/a b/a (1).png (69 bytes, image/png)\n- notes.md: /tmp/notes.md (8 bytes, text/markdown)"
    began = _transcript(tmp_path, _said("00:00", "user", words, turnOrigin="sdk"))[0]
    assert began["message"] == {"text": "Look at these", "attachments": [
        {"type": "resource", "uri": "file:///tmp/a%20b/a%20%281%29.png", "label": "a (1).png", "contentType": "image/png", "displayKind": "image"},
        {"type": "resource", "uri": "file:///tmp/notes.md", "label": "notes.md", "contentType": "text/markdown"}]}
    for own in ("I wrote:\nAttached files:\n- nothing here", "Attached files:\n"):
        assert _transcript(tmp_path, _said("00:00", "user", own, turnOrigin="human"))[0]["message"] == {"text": own.strip()}
    typed = _transcript(tmp_path, _said("00:00", "user", words, turnOrigin="human", entrypoint="cli"))[0]
    assert typed["message"] == {"text": words}, "words typed in Claude Code itself stay as they are"


def test_a_chat_claude_code_shortened_says_so_and_keeps_its_summary_to_itself(claude, tmp_path):
    shortened = {"type": "system", "subtype": "compact_boundary", "content": "Conversation compacted", "timestamp": "2026-12-23T10:00:09Z"}
    summary = _said("00:10", "user", "This session is being continued", isCompactSummary=True, turnOrigin="sdk")
    asked, reply = _said("00:00", "user", "One", turnOrigin="human"), _said("00:12", "assistant", "Done.")
    part = {"kind": "systemNotification", "content": "Conversation compacted", "_meta": {"saint-elmo/notice": {"kind": "compaction"}}}
    actions = _transcript(tmp_path, asked, shortened, summary, reply)
    assert [action["type"] for action in actions] == ["chat/turnStarted", "chat/responsePart", "chat/responsePart"]
    assert actions[1]["part"] == part, "in the turn that runs"
    actions = _transcript(tmp_path, shortened, summary)
    assert [action["type"] for action in actions] == ["chat/turnStarted", "chat/responsePart", "chat/turnComplete"]
    assert (actions[0]["message"]["text"], actions[1]["part"]) == ("", part), "between two turns, on /compact"


def test_a_turn_ends_with_its_own_last_line(claude, tmp_path):
    actions = _transcript(tmp_path, _said("00:00", "user", "One", turnOrigin="human"), _said("00:08", "assistant", "Done."),
                          {"type": "queue-operation", "timestamp": "2026-12-23T10:10:43Z"},  # written as the next message is sent
                          _said("10:44", "user", "Two", turnOrigin="human"),
                          _said("10:46", "assistant", "API Error: 400 no", isApiErrorMessage=True), _said("20:00", "user", "Three", turnOrigin="human"))
    ends = [(a["type"], a["duration"]) for a in actions if a["type"] in ("chat/turnComplete", "chat/turnCancelled", "chat/error")]
    assert ends == [("chat/turnComplete", 8000), ("chat/error", 2000)]


def test_a_message_claude_was_stopped_at_before_it_answered_has_no_made_up_reply(claude, tmp_path):
    mark = _said("00:20", "assistant", "No response requested.")
    mark["message"]["model"] = "<synthetic>"  # written when the chat goes on
    actions = _transcript(tmp_path, _said("00:00", "user", "One", turnOrigin="human"), mark, _said("00:21", "user", "Two", turnOrigin="human"))
    assert [a["type"] for a in actions] == ["chat/turnStarted", "chat/turnCancelled", "chat/turnStarted"]
    assert "No response requested." not in json.dumps(actions)


@pytest.mark.parametrize("told, words", [
    ("The user said no: Move it\nto old", "Move it\nto old"),
    ("The user denied this action and said: Move it", "Move it"),
    ("The user doesn't want to proceed with this tool use. The tool use was rejected (eg. if it was a file edit, the new_string was NOT "
     "written to the file). To tell you how to proceed, the user said:\nMove it", "Move it"),
    ("The user said no.", None), ("rm: notes: is a directory", None)])
def test_the_words_beside_a_no_are_read_again(claude, tmp_path, told, words):
    """As the user wrote them, under what they said no to; any other failed call stays one."""
    from saint_elmo_kit.extension import reduce_any

    called = {"type": "assistant", "timestamp": "2026-12-23T10:00:01Z", "message": {"role": "assistant", "content": [
        {"type": "tool_use", "id": "tu", "name": "Bash", "input": {"command": "rm notes"}}]}}
    result = {"type": "user", "timestamp": "2026-12-23T10:00:02Z", "message": {"role": "user", "content": [
        {"type": "tool_result", "tool_use_id": "tu", "is_error": True, "content": told}]}}
    state = {"turns": [], "status": 1}
    for action in _transcript(tmp_path, _said("00:00", "user", "Tidy", turnOrigin="human"), called, result):
        state = reduce_any("ahp-chat:/c", state, action)
    kept = [i["body"] for i in page_of(state)["items"] if i["body"]["kind"] == "approval"]
    assert [(b["toolName"], b["detail"], b["resolution"].get("feedback")) for b in kept] == ([("Bash", "Bash", words)] if words else [])


# ── Gemini gets the file the user attached with the message, so it has no folder to ask for ──

def test_gemini_is_given_the_file_itself(monkeypatch, tmp_path):
    monkeypatch.syspath_prepend(str(CONNECTIONS / "gemini-cli"))
    embedded = runpy.run_path(str(CONNECTIONS / "gemini-cli/bridge.py"))["embedded"]

    def given(name, data, kind):
        (tmp_path / name).write_bytes(data)
        return embedded(tmp_path / name, {"type": "resource_link", "uri": (tmp_path / name).as_uri(), "name": name, "mimeType": kind})["resource"]
    assert given("a.md", b"# Notes\n", "text/markdown")["text"] == "# Notes"
    assert given("a.pdf", b"%PDF", "application/pdf")["blob"] == base64.b64encode(b"%PDF").decode()
    assert given("a.bin", b"\xff\xfe\x00", "application/octet-stream")["text"] == "Cannot display content of binary file: a.bin"
    long = given("long.txt", b"line\n" * 5000, "text/plain")["text"]
    assert long.startswith("[WARNING: This file was truncated]") and long.count("\nline") == 2000
    gone = {"type": "resource_link", "uri": "file:///gone", "name": "gone", "mimeType": "text/plain"}
    assert embedded(tmp_path / "gone", gone) == gone


# ── Hermes' dashboard handlers, called without its server ──

def test_hermes_handlers_get_what_their_server_would_give_them():
    from fastapi import Query, Request
    from fastapi.responses import JSONResponse

    from connections.hermes.world import call

    def older(limit: int = Query(20), archived: str = "exclude"):
        return {"limit": limit, "archived": archived}

    def newer(request: Request, limit: int = Query(20), archived: str = "exclude"):
        return JSONResponse({"limit": limit, "archived": archived, "headers": len(request.headers)})
    assert call(older, archived="only") == {"limit": 20, "archived": "only"}
    assert call(newer, limit=5) == {"limit": 5, "archived": "exclude", "headers": 0}


# ── a list asked for while its app is starting is not "none" ──

def test_an_app_that_is_starting_has_no_empty_list(monkeypatch):
    monkeypatch.setattr(world_home, "_home", lambda app, home: None)
    told = []
    manager = SimpleNamespace(homes={"opencode": object()}, connected=lambda home: None, away=lambda home: "OpenCode isn't connected.")
    app = SimpleNamespace(state=SimpleNamespace(world_homes=manager, lane=SimpleNamespace(allowed=None)))
    ask = lambda homes, kinds: asyncio.run(world_home.snapshot(app, homes, kinds, None, 0, False, lambda *row: told.append(row)))  # noqa: E731
    assert ask({"opencode"}, {"agent"}) == [] and [(row[1], row[2], row[3]) for row in told] == [("opencode", 503, "OpenCode isn't connected.")]
    told.clear()
    ask(None, None)
    assert told == [], "a look at everything says nothing of the apps that aren't there"
