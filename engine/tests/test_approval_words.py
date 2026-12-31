"""One card, one set of words, for every app (saint_elmo_kit/approval_words.py). Every app Fire connects is asked for a
command and a file change by its stand-in, and what reaches the card is held to the same rules, so a new app can't bring
words of its own: the choices are the shared ones, the title is a few plain words, and nothing the user allows is left out."""

from __future__ import annotations

import json
import re
from pathlib import Path

import pytest

from connections.opencode import chat_forms
from fire_engine.acp_dialect import approval_choices
from fire_engine.homes.chat import page_of
from saint_elmo_kit import approval_words as words
from saint_elmo_kit.tool_facts import ASKED_BECAUSE, CHANGES, GIVEN
from test_agent_cards import _item, _talk
from test_connections import root  # noqa: F401 - root is a fixture

HERE = Path(__file__).resolve().parent
#: What a choice may be called when it is one of the shared seven: never what it covers.
SHARED = re.compile(r"Allow|Allow for turn|Allow for session|Always allow|Deny|Deny and stop|Always deny")
#: Words other apps have for the same seven: never on Fire's card.
FOREIGN = re.compile(r"yes\b.*|no\b.*|(allow|accept|approve|reject|decline) once|accept.*|approve|reject.*|decline.*|cancel|allow always|.+ for this (session|turn)", re.I)


@pytest.mark.parametrize("name, kind, shown", [
    ("Allow once", "allow_once", "Allow"), ("Yes", "allow_once", "Allow"), ("Accept", "allow_once", "Allow"), ("allow_once", "allow_once", "Allow"),
    ("Yes, proceed", "allow_once", "Allow"), ("Yes, run this subagent", "allow_once", "Allow"),
    ("Allow for session", "allow_always", "Allow for session"), ("Accept for session", None, "Allow for session"),
    ("Yes, allow edits in work/ and memory for this session", "allow_always", "Allow for session"),
    ("Yes, and don't ask again for bash commands", "allow_always", "Always allow"),
    ("Yes, and don't ask again for this command in this session", None, "Allow for session"),
    ("Allow this command for all future sessions", "allow_always", "Always allow"), ("Always allow npm test", "allow_always", "Always allow"),
    ("Allow always", "allow_always", "Always allow"), ("Reject", "reject_once", "Deny"), ("No", "reject_once", "Deny"),
    ("No, and tell Grok what to do differently", "reject_once", "Deny and stop"), ("Never", "reject_always", "Always deny"),
    ("No, and don't ask again for this command", "reject_always", "Always deny"),
    # a yes that lasts is never called by the word for once, however plainly the app names it
    ("Yes", "allow_always", "Always allow"), ("Allow", "allow_always", "Always allow"), ("No", "reject_always", "Always deny"),
    # what says something else stays the app's
    ("Yes, and switch to auto mode", "allow_once", "Yes, and switch to auto mode"), ("Request changes", "reject_once", "Request changes"),
    ("Quit plan", "reject_always", "Quit plan"), ("Trust this workspace", "allow_always", "Trust this workspace"),
])
def test_one_meaning_has_one_word(name, kind, shown):
    assert words.labels([(name, kind)]) == [shown]


@pytest.mark.parametrize("offered, shown", [
    # Gemini CLI, for a server's tool (its toPermissionOptions, 0.74.1)
    ([('Allow all "notes" server tools for this session', "allow_always"), ('Allow tool "ask_page" for this session', "allow_always"),
      ('Allow tool "ask_page" for all future sessions', "allow_always"), ("Allow", "allow_once"), ("Reject", "reject_once")],
     ["Allow all server tools for session", "Allow tool for session", "Always allow", "Allow", "Deny"]),
    ([('Always allow "a"', "allow_always"), ('Always allow "b"', "allow_always"), ("Always allow", "allow_always")], ['Always allow "a"', 'Always allow "b"', "Always allow"]),
    ([("Yes", "allow_once"), ("Yes, proceed", "allow_once"), ("No", "reject_once")], ["Yes", "Yes, proceed", "Deny"]),
])
def test_a_card_never_has_two_equal_buttons(offered, shown):
    assert words.labels(offered) == shown


@pytest.mark.parametrize("tool, said, changes, shown", [
    ("mcp__notes__ask_page", "", (), "Use ask_page from Notes?"), (None, 'Allow the notes MCP server to run tool "ask_page"?', (), "Use ask_page from Notes?"),
    ("other", "ask_page (notes MCP Server)", (), "Use ask_page from Notes?"), ("Bash", "Allow Bash?", (), "Run this?"), ("execute", "rm -rf ./gone", (), "Run this?"),
    ("Write", "", [{"path": "/w/a", "kind": "add"}], "Create this file?"), ("edit", "2 files", [{"path": "/w/a", "kind": "update"}, {"path": "/w/b", "kind": "add"}], "Change these files?"),
    ("other", "read_page", (), "Use read_page?"), ("other", "Send the weekly letter", (), "Send the weekly letter"), (None, "Allow Calendar to create an event?", (), "Allow Calendar to create an event?"),
])
def test_the_title_is_a_short_question(tool, said, changes, shown):
    assert words.title(tool, said, changes) == shown


def test_every_command_tool_the_page_knows_is_one_here():
    """The page reads a command out of a call by the tool's name; the title goes by the same names."""
    source = (HERE.parents[1] / "packages/transcript/src/orca/shared/native-chat-tool-run.ts").read_text(encoding="utf-8")
    names = re.search(r"COMMAND_TOOL_NAMES.*?\[(.*?)\]", source, re.S)[1]
    assert [name for name in re.findall(r"'([\w ]+)'", names) if words.DOES.get(name) != "run"] == []


def _card(call: dict) -> dict:
    asked = {"toolCallId": "c", "status": "pending-confirmation", "options": [{"id": "a", "label": "Allow", "kind": "approve"}], **call}
    page = page_of({"activeTurn": {"id": "t", "startedAt": 1, "message": {"text": "x"}, "responseParts": [{"kind": "toolCall", "toolCall": asked}]}})
    return next(item["body"] for item in page["items"] if item["body"]["kind"] == "approval")


def test_nothing_of_a_call_is_left_out_or_cut():
    long = "echo " + "x" * 5000
    body = _card({"toolName": "Bash", "invocationMessage": long[:300] + "…", "_meta": {GIVEN: {"command": long, "timeout": 5}}})
    assert body["title"] == "Run this?" and json.loads(body["detail"]) == {"command": long, "timeout": 5}
    assert _card({"toolName": "execute", "invocationMessage": "ls -la notes"})["detail"] == "ls -la notes"
    # a call that was given nothing has nothing under its title: not the tool's raw name
    empty = _card({"toolName": "mcp__notes__list", "invocationMessage": "mcp__notes__list", "toolInput": "mcp__notes__list", "_meta": {GIVEN: {}}})
    assert (empty["title"], empty["detail"], empty.get("description")) == ("Use list from Notes?", None, None)
    # what the app's own title says beside the command, and why it asks, stand in places of their own: never in the command's
    body = _card({"toolName": "execute", "invocationMessage": "recursive delete: rm -rf ./gone", "_meta": {GIVEN: {"command": "rm -rf ./gone"}, ASKED_BECAUSE: "It cleans up."}})
    assert (body["detail"], body["description"], body["decisionReason"]) == ("rm -rf ./gone", "recursive delete", "It cleans up.")
    change = {"path": "/w/a.md", "kind": "add", "patch": "@@ -0,0 +1 @@\n+a\n"}
    body = _card({"toolName": "edit", "invocationMessage": "/w/a.md", "_meta": {CHANGES: [change]}})
    assert (body["title"], body["detail"], body.get("description"), body["changes"][0]["path"]) == ("Create this file?", None, None, "/w/a.md")


def test_orcas_own_requests_say_the_same():
    """An Orca chat's request is read in the shared words, with its ids and order as Orca sent them."""
    body = {"kind": "approval", "title": "Run a command?", "detail": "ls", "options": [
        {"id": "accept", "label": "Allow", "intent": "allow_once"}, {"id": "acceptForSession", "label": "Allow for this session", "intent": "allow_always", "sessionOnly": True},
        {"id": "decline", "label": "Deny", "intent": "reject_once"}, {"id": "cancel", "label": "Stop"}]}
    shown = words.orca_words(body)
    assert shown["title"] == "Run this?" and shown["detail"] == "ls"
    assert [(o["id"], o["label"]) for o in shown["options"]] == [("accept", "Allow"), ("acceptForSession", "Allow for session"), ("decline", "Deny"), ("cancel", "Deny and stop")]
    plan = words.orca_words({"title": "Review proposed plan", "subject": {"kind": "plan", "text": "# A"}, "options": [
        {"id": "allow", "label": "Approve plan", "intent": "allow_once"}, {"id": "deny", "label": "Keep planning", "intent": "reject_once"}]})
    assert (plan["title"], [o["label"] for o in plan["options"]]) == (words.PLAN_TITLE, ["Allow", "Keep planning"])
    page = words.orca_words({"title": "Sign-in requested", "subject": {"kind": "url", "url": "https://a.example"}, "options": [
        {"id": "open", "label": "Open sign-in page"}, {"id": "decline", "label": "Decline"}]})
    assert (page["title"], [o["label"] for o in page["options"]]) == (words.PAGE_TITLE, ["Open", "Deny"])


def _own(label: str) -> bool:
    return bool(FOREIGN.fullmatch(label)) or not SHARED.fullmatch(label)


@pytest.mark.parametrize("asked", ["Run `rm -rf ./gone`", "WAVE2_A_FILE_APPROVAL"])
@pytest.mark.parametrize("app", ["claude-code", "codex"])
def test_an_app_brings_no_words_of_its_own(root, app, asked):  # noqa: F811
    async def script(chats, chat, _homes):
        assert (await chats.send(chat, "clean" if app == "claude-code" and asked.startswith("Run") else asked)).ok
        body = (await _item(chats, chat, lambda b: b["kind"] == "approval", "the approval"))["body"]
        labels = [option["label"] for option in body["options"]]
        assert [label for label in labels if _own(label)] == [] and labels[0] == "Allow" and len(set(labels)) == len(labels)
        assert body["title"] in {*words.TITLES.values(), *(t for pair in words.CHANGED.values() for t in pair), *words.CHANGE}
        await chats.cancel(chat)

    _talk(root, app, script)


def _within(value, key: str):
    """Every dict that has ``key``, anywhere in what an app said."""
    if isinstance(value, dict):
        if key in value:
            yield value
        value = list(value.values())
    for one in value if isinstance(value, list) else ():
        yield from _within(one, key)


@pytest.mark.parametrize("path", sorted((HERE / "recordings/acp").glob("*.json")), ids=lambda path: path.stem)
def test_what_a_real_app_offers_reads_in_the_shared_words(path):
    """The choices each app sent for real, by its recording: a new app comes with one, and is held to this."""
    seen = [choice for asked in _within(json.loads(path.read_text(encoding="utf-8")), "options") for choice in asked["options"] or []
            if isinstance(choice, dict) and "optionId" in choice]
    assert seen and [choice["name"] for choice in seen if _own(approval_choices([choice])[0]["label"])] == []


@pytest.mark.parametrize("path", sorted((HERE / "recordings/opencode").glob("*.json")), ids=lambda path: path.stem)
def test_opencodes_choices_say_no_more_than_yes_and_no(path):
    seen = {}
    for event in _within(json.loads(path.read_text(encoding="utf-8")), "type"):
        if event["type"] == "permission.asked":
            data = event["data"]
            seen[data["action"]] = [choice["label"] for choice in approval_choices(chat_forms.approval(data, None, "/w")["options"])]
    assert seen["edit"] == ["Allow", "Always allow", "Deny and stop"]
    assert ["Allow", "Always allow", "Deny and stop"] == seen["shell"]


def test_no_connection_writes_a_choice_beside_the_shared_words():
    """Read from the bridges themselves, so an app without a stand-in for it is held to it as well."""
    label = re.compile(r"""["'](?:label|name)["']\s*:\s*(["'])(.*?)\1[^{}]*["']kind["']\s*:\s*["'](?:approve|deny|allow_\w+|reject_\w+)["']""")
    found = [(str(path.relative_to(HERE.parent)), name) for path in sorted((HERE.parent / "connections").rglob("*.py")) for _, name in label.findall(path.read_text(encoding="utf-8"))
             if FOREIGN.fullmatch(name) or SHARED.fullmatch(name)]
    assert found == [], "take it from saint_elmo_kit/approval_words.py"
