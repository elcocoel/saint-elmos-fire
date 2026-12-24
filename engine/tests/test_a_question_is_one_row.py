"""A question and the tool the app asked it with are one row: "Asked: 2 questions", as Orca's chats have it, with the
questions' words and never the call's own arguments. The same for every app, live and when an old chat is read back."""
from __future__ import annotations

import json

import pytest

from fire_engine.homes.chat import page_of
from saint_elmo_kit.tool_facts import ASKS, asks_meta

HOW, NAME = "How should the notes be delivered?", "What heading should the notes use?"
FORM = {"type": "object", "properties": {"delivery": {"type": "string", "title": "Delivery", "description": HOW},
                                         "heading": {"type": "string", "description": NAME}}}
#: What a call that asks looks like in each app's own arguments
ASKING = {
    "a list (OpenCode, a Pi extension)": {"questions": [{"question": HOW, "options": [{"label": "Summary"}]}, {"question": NAME, "options": []}]},
    "a form (Copilot, an MCP server)": {"message": "Two questions about the notes", "requestedSchema": FORM},
}


@pytest.mark.parametrize("arguments", ASKING.values(), ids=ASKING)
def test_a_call_that_asks_is_known_by_its_own_arguments(arguments):
    assert asks_meta(arguments) == {ASKS: [HOW, NAME]}
    assert asks_meta({"question": HOW, "options": [{"label": "Summary"}]}) == {ASKS: [HOW]}


@pytest.mark.parametrize("arguments", [
    None, "ls", {}, {"command": "ls"}, {"question": "What does this code do?"}, {"questions": []}, {"questions": "How?"},
    {"questions": [{"question": HOW}, {"text": NAME}]}, {"requestedSchema": {"properties": {}}}, {"options": ["--all"]}])
def test_any_other_call_is_not_a_question(arguments):
    assert asks_meta(arguments) == {}


def call(status="completed", meta=True, success=True, **more):
    return {"kind": "toolCall", "toolCall": {"toolCallId": "ask", "toolName": "other", "displayName": "ask_user", "status": status, "success": success,
                                             "toolInput": json.dumps(ASKING["a list (OpenCode, a Pi extension)"]),
                                             **({"_meta": {ASKS: [HOW, NAME]}} if meta else {}), **more}}


def card(*questions, response="accept"):
    return {"kind": "inputRequest", "request": {"id": "card", "questions": [
        {"id": str(n), "kind": "text", "message": words} for n, words in enumerate(questions)]}, **({"response": response} if response else {})}


def rows(*parts, running=False):
    turn = {"id": "t", "message": {"text": "Ask me"}, "responseParts": list(parts), "state": "complete", "startedAt": "2026-12-01T10:00:00Z"}
    page = page_of({"turns": [], "activeTurn": turn} if running else {"turns": [turn]})
    return [(item["body"]["name"], item["body"]["state"], item["body"]["input"]) for item in page["items"] if item["body"]["kind"] == "tool-call"]


ASKED = json.dumps({"questions": [{"question": HOW}, {"question": NAME}]})


def test_the_call_and_its_answered_card_are_one_row():
    # the first question of a form is said with the form's own words over it
    assert rows(call(), card(f"Two questions about the notes\n\n{HOW}", NAME)) == [("AskUserQuestion", "completed", ASKED)]
    assert rows(call(), card(HOW), card(NAME)) == [("AskUserQuestion", "completed", ASKED)], "asked one at a time"


def test_it_is_the_same_row_while_the_user_is_being_asked_and_in_an_old_chat():
    assert rows(call("running"), card(HOW, NAME, response=None), running=True) == [("AskUserQuestion", "running", ASKED)]
    assert rows(call()) == [("AskUserQuestion", "completed", ASKED)]


def test_a_question_no_call_asked_keeps_its_row_and_so_does_another_one():
    assert rows(card(HOW)) == [("AskUserQuestion", "completed", json.dumps({"questions": [{"question": HOW}]}))]
    assert len(rows(call(), card("Go on?"))) == 2


def test_a_call_that_failed_says_its_questions_in_words():
    assert rows(call(success=False)) == [("ask_user", "failed", f"{HOW}\n{NAME}")]


def test_a_question_put_as_a_choice_is_not_listed_again():
    choice = {"kind": "toolCall", "toolCall": {"toolCallId": "choice", "toolName": "dialog", "displayName": HOW, "status": "completed", "success": True,
                                               "confirmed": "user-action", "options": [{"id": "0", "label": "Summary", "kind": "approve"}]}}
    assert rows(call(), choice) == [("AskUserQuestion", "completed", ASKED)]
    assert [name for name, *_ in rows(choice)] == [HOW], "without a call that asked it, it is there as before"
