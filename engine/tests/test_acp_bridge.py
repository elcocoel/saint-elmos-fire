"""What the shared ACP bridge does with what an app sends: its questions, words added to a running turn, the order of a
reply, an old chat whole, effort, the app's own titles and its "/" commands. A scripted app plays each case
(fake_apps/recorded_acp.py); what the real apps send is in test_acp_recordings.py. No tokens."""

from __future__ import annotations

import asyncio
import base64
import json
import os
import time
from pathlib import Path

import pytest

from fire_engine import acp_agents, acp_dialect
from fire_engine.connections import Library
from fire_engine.homes.chat import HomesChat, NoAnswerYet, StaleQuestion
from fire_engine.orca_chat import OrcaCallError
from fire_engine.homes.layers import Layers
from fire_engine.homes.supervisor import Homes
from saint_elmo_kit.tool_facts import CHANGES
from test_agent_cards import _asked, _item, _said
from test_connections import _chats, _program, _shipped, _until, _with_env, root  # noqa: F401 - root is a fixture

END = {"result": {"stopReason": "end_turn"}}
STEERS = {"steering": {"supported": True}}


@pytest.fixture(autouse=True)
def _every_row(monkeypatch):
    monkeypatch.setenv("FIRE_ACP_TRY", "all")  # a row Fire doesn't offer yet speaks through the same bridge


async def _new_chat(homes, home_id, folder) -> str:
    layers, place = Layers(homes), f"{home_id}~{folder}"
    started = await layers.start(place, (await layers.agents(place))[0], model=None, effort=None)
    assert started["ok"], started
    return started["sessionId"]


def words(text, message=None, kind="agent_message_chunk"):
    return {"update": {"sessionUpdate": kind, "content": {"type": "text", "text": text}, **({"messageId": message} if message else {})}}


def call(ident, status, update="tool_call_update", **more):
    return {"update": {"sessionUpdate": update, "toolCallId": ident, "status": status, **more}}


def printed(text):
    return [{"type": "content", "content": {"type": "text", "text": text}}]


def _talk(root: Path, home_id: str, script: dict, play, *, own_chat=True, env=None) -> list[dict]:  # noqa: F811
    """Connect ``home_id`` to an app that plays ``script``; run ``play(chats, chat, homes)``. What Fire sent the app."""
    script = {"initialize": {"protocolVersion": 1, "agentCapabilities": {"loadSession": True, "sessionCapabilities": {"list": {}}},
                             **({"_meta": script.pop("announces")} if "announces" in script else {})}, "prompts": {}, "launch": acp_agents.launch_args(home_id), **script}
    path, log, folder = root / "script.json", root / "heard.jsonl", root / "work"
    path.write_text(json.dumps(script))
    folder.mkdir(exist_ok=True)
    library = Library(root, shipped=_shipped(home_id, _program(root, home_id, "recorded_acp.py")))

    async def run():
        homes = Homes(root, root / "engine-state", tick_s=0.05, library=library)
        await homes.start()
        try:
            assert library.connect(home_id)[0] == 200
            _with_env(root, home_id, HOME=str(root), RECORDED_ACP=str(path), RECORDED_ACP_LOG=str(log), RECORDED_ACP_CWD=str(folder), **(env or {}))
            await _until(lambda: homes.connected(home_id), 30, f"{home_id} connected")
            chat = await _new_chat(homes, home_id, folder) if own_chat else None
            await play(HomesChat(object(), homes), chat, homes)
        finally:
            await homes.close()

    asyncio.run(asyncio.wait_for(run(), 60))
    return [json.loads(line) for line in log.read_text().splitlines()]


def answers(log):
    """What Fire answered the app's own requests."""
    return [message.get("result", message.get("error")) for message in log if "method" not in message]


def bodies(page):
    return [item["body"] for item in page["items"] if item["body"]["kind"] != "turn"]


def shape(page):
    """The turn as the page draws it: who said what, and what each row is."""
    out = []
    for body in bodies(page):
        if body["kind"] == "message":
            out.append((body["role"], "".join(block["text"] for block in body["blocks"])))
        else:
            out.append((body["kind"], body.get("path") or body.get("name") or body.get("text")))
    return out


def _listed(homes, home_id, chat) -> dict:
    """The chat's row in the panel's list."""
    return next(row for p in homes.tree(home_id)["projects"] for w in p["workspaces"] for row in w["chats"] if row["sessionId"] == chat)


async def _done(chats, chat, turns=1):
    for _ in range(200):
        page = await chats.history(chat, 0)
        ended = [i for i in page["items"] if i["body"]["kind"] == "turn" and i["body"]["state"] != "running"]
        if len(ended) >= turns and not page["working"]:
            return page
        await asyncio.sleep(0.05)
    raise AssertionError(f"the turn never ended: {bodies(await chats.history(chat, 0))}")


async def _put_away(chats, chat):
    """Until the question about the folder is answered and gone."""
    for _ in range(200):
        page = await chats.history(chat, 0)
        if not page["items"] and not page["working"]:
            return page
        await asyncio.sleep(0.05)
    raise AssertionError(f"it is still there: {bodies(page)}")


# ── questions ──────────────────────────────────────────────────────────────────────────────────────────────────

FORM = {"mode": "form", "sessionId": "{session}", "message": "Questions", "requestedSchema": {"type": "object", "required": [], "properties": {
    "q0": {"type": "string", "title": "Colour", "description": "Which colour?",
           "oneOf": [{"const": "Red", "title": "Red", "description": "warm"}, {"const": "Blue", "title": "Blue"}]},
    "q0_custom": {"type": "string", "title": "Colour (other)"},
    "q1": {"type": "array", "title": "Extras", "items": {"enum": ["Milk", "Sugar"]}},
    "q2": {"type": "boolean", "description": "Go on?"},
    "q3": {"type": "integer", "description": "How many?", "default": 2}}}}
ASKS = {"ASK": [{"ask": "elicitation/create", "params": FORM}, words("The app got {answer}"), END]}


def test_an_acp_app_asks_and_gets_the_users_answers_in_its_own_form(root):  # noqa: F811
    async def play(chats, chat, _homes):
        assert (await chats.send(chat, "ASK")).ok
        item = await _item(chats, chat, _asked("pending"), "the question")
        assert item["actionable"]
        colour, extras, go, many = item["body"]["questions"]
        assert (colour["header"], colour["question"]) == ("Colour", "Which colour?"), "the app's own words, no filler"
        assert colour["options"] == [{"id": "Red", "label": "Red", "description": "warm"}, {"id": "Blue", "label": "Blue"}]
        assert colour["freeTextQuestionId"] and "freeTextQuestionId" not in extras and extras["multiSelect"]
        assert [o["label"] for o in go["options"]] == ["Yes", "No"] and many["freeTextInput"]["initialValue"] == "2"
        assert await chats.respond_question(chat, item["itemId"], item["revision"], [
            {"questionId": "q0", "optionIds": [], "other": "Green"}, {"questionId": "q1", "optionIds": ["Milk", "Sugar"]},
            {"questionId": "q2", "optionIds": ["true"]}, {"questionId": "q3", "optionIds": [], "other": "5"}]) == {"ok": True}
        await _done(chats, chat)
        assert not (await _item(chats, chat, _asked("resolved"), "the answered card"))["actionable"]

    log = _talk(root, "opencode", {"prompts": ASKS}, play)
    opened = next(message for message in log if message.get("method") == "initialize")
    assert opened["params"]["clientCapabilities"]["elicitation"] == {"form": {}, "url": {}}, "Fire says it shows forms"
    assert answers(log) == [{"action": "accept", "content": {"q0_custom": "Green", "q1": ["Milk", "Sugar"], "q2": True, "q3": 5}}]


def test_a_dismissed_question_a_stop_and_a_withdrawn_one_leave_no_card_waiting(root):  # noqa: F811
    prompts = {**ASKS, "BACK": [{"ask": "elicitation/create", "params": FORM, "withdraw": True}, words("Never mind."), END]}

    async def play(chats, chat, _homes):
        assert (await chats.send(chat, "ASK")).ok
        item = await _item(chats, chat, _asked("pending"), "the question")
        assert await chats.respond_question(chat, item["itemId"], item["revision"], None) == {"cancelled": True}
        await _done(chats, chat)
        assert (await chats.send(chat, "ASK again")).ok
        item = await _item(chats, chat, _asked("pending"), "the second question")
        await chats.cancel(chat)
        page = await _done(chats, chat, 2)
        assert not page["actionablePromptIds"] and page["latestTurn"]["turn"]["state"] == "interrupted"
        with pytest.raises(StaleQuestion):
            await chats.respond_question(chat, item["itemId"], item["revision"], None)
        assert (await chats.send(chat, "BACK")).ok
        page = await _done(chats, chat, 3)
        assert not page["actionablePromptIds"] and ("assistant", "Never mind.") in shape(page)

    log = _talk(root, "opencode", {"prompts": prompts}, play)
    assert [answer.get("action") or answer.get("code") for answer in answers(log)] == ["cancel", "cancel", -32800]


def test_a_question_ends_with_the_app(root):  # noqa: F811
    prompts = {"ASK": [{"ask": "elicitation/create", "params": FORM, "withdraw": True}, {"exit": 3}]}

    async def play(chats, chat, homes):
        first = homes.connected("opencode").link
        assert (await chats.send(chat, "ASK")).ok
        await _until(lambda: homes.connected("opencode") and homes.connected("opencode").link is not first, 30, "the app back")
        page = await chats.history(chat, 0)
        assert not page["actionablePromptIds"] and not page["working"], bodies(page)
        assert "OpenCode stopped" in str(bodies(page)), "in words, not with the name of a protocol"
        [row] = [row for project in homes.tree("opencode")["projects"] for w in project["workspaces"] for row in w["chats"]
                 if row["sessionId"] == chat]
        assert (row["state"], row["outcome"]) == ("done", "failure"), "the list marks it as failed, also once the app is back"

    _talk(root, "opencode", {"prompts": prompts}, play)


def test_what_waits_stays_when_the_app_stops_and_goes_when_the_user_clears_it(root):  # noqa: F811
    prompts = {"FAIL": [words("Working."), {"pause": 2}, {"exit": 3}]}
    kept = {}

    async def play(chats, chat, homes):
        first = homes.connected("opencode").link
        assert (await chats.send(chat, "FAIL")).ok
        await _item(chats, chat, _said("Working."), "the first words")
        assert (await chats.send(chat, "next", queue=True)).queued
        await _until(lambda: homes.connected("opencode") and homes.connected("opencode").link is not first, 30, "the app back")
        page = await chats.history(chat, 0)
        assert "OpenCode stopped" in str(bodies(page))
        [card] = page["queuedMessages"]
        assert page["queuePause"], "it waits for the user"
        await chats.queued_message(chat, "delete", card["messageId"])
        kept["chat"] = chat

    _talk(root, "opencode", {"prompts": prompts}, play)

    async def again():
        homes = Homes(root, root / "engine-state", tick_s=0.05, library=Library(root))
        await homes.start()
        try:
            await _until(lambda: homes.connected("opencode"), 30, "opencode connected again")
            assert not (await HomesChat(object(), homes).history(kept["chat"], 0))["queuedMessages"]
        finally:
            await homes.close()

    asyncio.run(asyncio.wait_for(again(), 60))


def test_cursors_own_question_even_without_a_session(root):  # noqa: F811
    """From Orca's public source (cursor-dialect.ts, 1.4.319): not seen from the real app."""
    asked = {"title": "Setup", "questions": [
        {"id": "a", "prompt": "Which database?", "options": [{"id": "pg", "label": "Postgres"}, {"id": "lite", "label": "SQLite"}]},
        {"id": "b", "prompt": "Which checks?", "allowMultiple": True, "options": [{"id": "1", "label": "Unit"}, {"id": "2", "label": "Lint"}]}]}

    async def play(chats, chat, homes):
        rows = [c for p in homes.tree("cursor")["projects"] for w in p["workspaces"] for c in w["chats"]]
        assert all(row.get("composerPrompts") for row in rows), "the app announced one, so the page can ask for it"
        for _ in range(2):
            assert (await chats.send(chat, "ASK")).ok
            item = await _item(chats, chat, _asked("pending"), "the question")
            first, second = item["body"]["questions"]
            assert first["question"] == "Which database?" and "freeTextQuestionId" not in first and second["multiSelect"]
            given = [{"questionId": "a", "optionIds": ["lite"]}, {"questionId": "b", "optionIds": ["1", "2"]}]
            await chats.respond_question(chat, item["itemId"], item["revision"], given if _ == 0 else None)
            await _done(chats, chat, _ + 1)

    new = [{"update": {"sessionUpdate": "available_commands_update", "availableCommands": [{"name": "review"}]}}, {"result": {"sessionId": "{session}"}}]
    log = _talk(root, "cursor", {"new": new, "prompts": {"ASK": [{"ask": "cursor/ask_question", "params": asked}, END]}}, play)
    assert answers(log) == [
        {"outcome": {"outcome": "answered", "answers": [{"questionId": "a", "selectedOptionIds": ["lite"]},
                                                        {"questionId": "b", "selectedOptionIds": ["1", "2"]}]}},
        {"outcome": {"outcome": "cancelled"}}]


def test_a_question_without_its_chat_shows_in_the_chat_whose_call_asks(root):  # noqa: F811
    """Cursor names only its call; the user has more than one Cursor chat at work."""
    asked = {"toolCallId": "ask-1", "questions": [{"id": "a", "prompt": "Which database?", "options": [{"id": "lite", "label": "SQLite"}]}]}
    prompts = {"SLOW": [words("One."), {"pause": 30}, END],
               "ASK": [call("ask-1", "pending", "tool_call", title="Two questions", kind="think"), {"ask": "cursor/ask_question", "params": asked}, END]}

    async def play(chats, chat, homes):
        assert (await chats.send(chat, "SLOW")).ok
        await _item(chats, chat, _said("One."), "the first chat at work")
        other = await _new_chat(homes, "cursor", root / "work")
        assert (await chats.send(other, "ASK")).ok
        item = await _item(chats, other, _asked("pending"), "the question, in its own chat")
        await chats.respond_question(other, item["itemId"], item["revision"], [{"questionId": "a", "optionIds": ["lite"]}])
        await _done(chats, other)
        await chats.cancel(chat)
        assert not any(body["kind"] == "question" for body in bodies(await _done(chats, chat)))

    log = _talk(root, "cursor", {"prompts": prompts}, play)
    assert {"outcome": {"outcome": "answered", "answers": [{"questionId": "a", "selectedOptionIds": ["lite"]}]}} in answers(log)


def test_a_form_the_card_cannot_hold_is_refused_and_choices_take_words_only_where_the_app_says_so():
    form = acp_dialect.form_question
    assert form({"mode": "url", "url": "file:///etc/hosts"}, {}) is None
    assert form({"requestedSchema": {"properties": {"a": {"type": "object"}}}}, {}) is None
    assert form({"requestedSchema": {"properties": {"a": {"type": "string"}}, "required": ["b"]}}, {}) is None
    copilot = {"message": "Which colour?", "requestedSchema": {"properties": {"colour": {"type": "string", "title": "Colour", "enum": ["Red"]}}}}
    assert form(copilot, {}).request["questions"][0]["allowFreeformInput"] is False
    asked = form(copilot, acp_dialect.dialect_of("copilot"))
    question, = asked.request["questions"]
    assert question["allowFreeformInput"] is True and question["message"] == "Which colour?"
    typed = {"colour": {"state": "submitted", "value": {"kind": "text", "value": "Teal"}}}
    assert asked.accept(typed) == {"action": "accept", "content": {"colour": "Teal"}}
    assert asked.accept({"colour": {"state": "skipped"}}) == {"action": "accept", "content": {}}
    assert asked.decline == {"action": "decline"}


def test_each_field_of_a_form_asks_its_own_question_and_the_forms_words_open_the_first():
    def asks(fields, message="Who is the notebook for?"):
        form = acp_dialect.form_question({"message": message, "requestedSchema": {"properties": fields}}, {})
        return [(question.get("title"), question["message"]) for question in form.request["questions"]]

    gift, name, size = {"type": "boolean", "title": "Gift wrap"}, {"type": "string", "title": "Name"}, {"type": "string", "enum": ["S", "M"]}
    assert asks({"gift": gift, "name": name, "size": size, "note": {**name, "title": "Note", "description": "What should the card say?"}}) == [
        ("Gift wrap", "Who is the notebook for?\n\nGift wrap"), ("Name", "Name"), (None, "size"), ("Note", "What should the card say?")]
    assert asks({"name": name, "gift": gift}, "") == [("Name", "Name"), ("Gift wrap", "Gift wrap")]
    # a field on its own: the form's words are its question, before the field's own when it has them
    assert asks({"name": name}) == [("Name", "Who is the notebook for?")]
    assert asks({"name": {**name, "description": "First name"}}) == [("Name", "Who is the notebook for?\n\nFirst name")]
    assert asks({"name": name}, "") == [("Name", "Name")]
    # a choice and the field for its typed words are one question
    assert asks({"size": {**size, "title": "Size"}, "size_custom": {"type": "string"}}) == [("Size", "Who is the notebook for?")]


# ── approvals ──


def test_an_approvals_first_choice_is_once_whatever_order_the_app_lists_them_in(root):  # noqa: F811
    geminis = [("proceed_always", "Allow for this session", "allow_always"), ("proceed_once", "Allow", "allow_once"), ("cancel", "Reject", "reject_once")]
    hermes = [("never", "Deny always", "reject_always"), ("no", "Deny", "reject_once"), ("session", "Allow for session", "allow_always"),
              ("always", "Allow always", "allow_always"), ("once", "Allow once", "allow_once"), ("odd", "Odd", "something_new")]
    def asked(rows):
        return [{"optionId": ident, "name": name, "kind": kind} for ident, name, kind in rows]
    assert [(c["id"], c["kind"]) for c in acp_dialect.approval_choices(asked(hermes))] == [
        ("once", "approve"), ("session", "approve"), ("always", "approve"), ("no", "deny"), ("never", "deny")]
    ask = {"ask": "session/request_permission", "answer": {"outcome": {"outcome": "selected", "optionId": "proceed_once"}},
           "params": {"sessionId": "{session}", "options": asked(geminis), "toolCall": {"toolCallId": "c", "title": "date", "kind": "execute"}}}

    async def play(chats, chat, _homes):
        assert (await chats.send(chat, "GO")).ok
        card = await _item(chats, chat, lambda body: body["kind"] == "approval", "the approval")
        assert [option["label"] for option in card["body"]["options"]] == ["Allow", "Allow for session", "Deny"]
        await chats.respond_approval(chat, card["itemId"], card["revision"], card["body"]["options"][0]["id"])
        assert ("assistant", "Done.") in shape(await _done(chats, chat))

    _talk(root, "gemini", {"prompts": {"GO": [ask, words("Done."), END]}}, play)


# ── words added to the running turn ────────────────────────────────────────────────────────────────────────────


def _steered(way, reply, then=()):
    return {"SLOW": [words("One ", "m1"), {"wait": way, "reply": reply, "then": list(then)}, words("two.", "m1"), words("Added: seen.", "m2"), END]}


@pytest.mark.parametrize("home_id, extra, prompts, sent", [
    ("opencode", {"announces": STEERS}, _steered("_session/steering", {"outcome": "injected"}), "also this"),
    ("hermes", {"new": [{"update": {"sessionUpdate": "available_commands_update", "availableCommands": [{"name": "steer"}]}},
                        {"result": {"sessionId": "{session}"}}]},
     _steered("session/prompt", {"stopReason": "end_turn"}, [words("\u23e9 Steer queued for the active turn: also this\n")]), "/steer also this")])
def test_added_words_reach_the_running_turn_and_show_where_they_went(root, home_id, extra, prompts, sent):  # noqa: F811
    async def play(chats, chat, homes):
        assert homes.allows(home_id, "steer")
        assert (await chats.send(chat, "SLOW")).ok
        await _item(chats, chat, _said("One"), "the reply")
        receipt = await chats.send(chat, "also this")
        assert receipt.ok and not receipt.queued
        page = await _done(chats, chat)
        assert shape(page) == [("user", "SLOW"), ("assistant", "One two."), ("user", "also this"), ("assistant", "Added: seen.")]
        assert receipt.user_item_id in {item["itemId"] for item in page["items"]}, "the page finds the words it sent"
        assert not page["queuedMessages"]

    log = _talk(root, home_id, {**extra, "prompts": prompts}, play)
    steered = [m for m in log if m.get("method") in ("_session/steering", "session/prompt")][1]
    assert steered["params"]["prompt"] == [{"type": "text", "text": sent}]
    assert not any(m.get("method") == "session/cancel" for m in log), "the turn is never stopped for it"


@pytest.mark.parametrize("home_id, announces", [("opencode", STEERS), ("gemini", None)])
def test_words_the_app_does_not_take_wait_their_turn(root, home_id, announces):  # noqa: F811
    prompts = {"SLOW": [words("One."), *([{"wait": "_session/steering", "reply": {"outcome": "promptRequired"}}] if announces else []),
                        {"pause": 0.5}, END]}

    async def play(chats, chat, homes):
        assert homes.allows(home_id, "steer") is bool(announces)
        assert (await chats.send(chat, "SLOW")).ok
        await _item(chats, chat, _said("One"), "the reply")
        assert (await chats.send(chat, "Later")).ok
        page = await _done(chats, chat, 2)
        assert shape(page) == [("user", "SLOW"), ("assistant", "One."), ("user", "Later"), ("assistant", "Heard Later")]

    log = _talk(root, home_id, {**({"announces": announces} if announces else {}), "prompts": prompts}, play)
    assert [m["params"]["prompt"][0]["text"] for m in log if m.get("method") == "session/prompt"] == ["SLOW", "Later"]


def test_waiting_messages_are_edited_and_moved_and_any_of_them_is_sent_after_a_stop(root):  # noqa: F811
    """For an app that takes no words into its running turn: Send on a card is its next turn, not a refusal."""
    async def play(chats, chat, homes):
        async def waiting():
            page = await chats.history(chat, 0)
            return {m["body"]["blocks"][0]["text"]: m["messageId"] for m in page["queuedMessages"]}

        assert (await chats.send(chat, "SLOW")).ok
        await _item(chats, chat, _said("One"), "the reply")
        for text in ("a", "b", "c"):
            assert (await chats.send(chat, text, queue=True)).ok
        cards = await waiting()
        with pytest.raises(OrcaCallError, match="^Gemini CLI doesn't take that from Fire yet"):
            await chats.queued_message(chat, "send", cards["b"])
        assert (await chats.history(chat, 0))["queuePause"] is None
        await chats.cancel(chat)
        await _done(chats, chat)
        await asyncio.sleep(0.2)
        assert (await chats.history(chat, 0))["queuePause"], "the page says it waits, with Resume"
        await chats.queued_message(chat, "update", cards["c"], {"text": "c, better"})
        await chats.queued_message(chat, "move", cards["c"], {"beforeMessageId": cards["a"]})
        await asyncio.sleep(0.2)
        assert list(await waiting()) == ["c, better", "a", "b"], "a held queue stays held while it is changed"
        await chats.queued_message(chat, "send", cards["b"])
        page = await _done(chats, chat, 4)
        assert page["queuePause"] is None
        return [text for who, text in shape(page) if who == "user"]

    log = _talk(root, "gemini", {"prompts": {"SLOW": [words("One."), {"wait": "session/cancel"}, {"result": {"stopReason": "cancelled"}}]}}, play)
    assert [m["params"]["prompt"][0]["text"] for m in log if m.get("method") == "session/prompt"] == ["SLOW", "b", "c, better", "a"]


# ── a reply in its order, and an old chat whole ────────────────────────────────────────────────────────────────

WORK = [words("Let me see.", kind="agent_thought_chunk"), words("I will write it. "),
        call("w", "pending", "tool_call", title="write", kind="edit", locations=[{"path": "{cwd}/a.txt"}], rawInput={}),
        call("w", "in_progress", rawInput={"path": "{cwd}/a.txt", "content": "one\n"}),
        call("w", "completed", content=printed("Created.")),
        words("Now I run it. "), call("c", "pending", "tool_call", title="echo hi", kind="execute"),
        call("c", "completed", content=printed("hi\n")), words("All done.")]
DRAWN = [("reasoning", "Let me see."), ("assistant", "I will write it. "), ("diff", "{cwd}/a.txt"),
         ("assistant", "Now I run it. "), ("tool-call", "execute"), ("assistant", "All done.")]


def _drawn(root, first):  # noqa: F811
    return [("user", first), *((kind, words.replace("{cwd}", str(root / "work"))) for kind, words in DRAWN)]


def test_a_reply_keeps_its_order(root):  # noqa: F811
    async def play(chats, chat, _homes):
        assert (await chats.send(chat, "WORK")).ok
        page = await _done(chats, chat)
        assert shape(page) == _drawn(root, "WORK")
        change = next(item for item in page["items"] if item["body"]["kind"] == "diff")
        assert "+one" in change["body"]["patch"]["head"], "read from what the tool was told to write: the app sends no diff"
        printed_by = next(item for item in page["items"] if item["body"].get("name") == "execute")
        assert printed_by["body"]["input"] == "echo hi", "the command is said once: ACP's one title is not also its name"
        assert (await chats.home_tool_detail(chat, printed_by["itemId"]))["text"] == "hi"

    _talk(root, "opencode", {"prompts": {"WORK": [*WORK, END]}}, play)


@pytest.mark.parametrize(("lost", "line"), [
    ("Error: RetriableError: [unavailable] connect ECONNREFUSED 127.0.0.1:9", "Could not connect to the model service."),
    ("Upgrade your plan to continue", "Upgrade your plan to continue. Or pick another model."),
    *((f"{do} to continue", f"{do} to continue") for do in ("Please sign in", "Add a payment method", "Check your settings"))])
def test_an_error_said_as_a_reply_is_the_turns_failure(root, lost, line):  # noqa: F811
    """Cursor writes why it couldn't answer as its reply, and calls the turn finished: never the agent's words, so never read aloud."""
    talk = "Upgrade your plan to continue is what it says without one."
    prompts = {"LOST": [words("Let me look. "), words(f"\n\n{lost}"), END], "Why": [words(talk), END]}

    async def play(chats, chat, _homes):
        assert (await chats.send(chat, "LOST")).ok
        page = await _done(chats, chat)
        assert [i["body"]["state"] for i in page["items"] if i["body"]["kind"] == "turn"] == ["failed"]
        assert [body.get("text") or body["blocks"][0]["text"].strip() for body in bodies(page)] == ["LOST", "Let me look.", line]
        assert bodies(page)[-1] == {"kind": "status", "type": "text", "text": line, "tone": "error"}
        assert (await chats.send(chat, "Why")).ok
        page = await _done(chats, chat, 2)
        assert [i["body"]["state"] for i in page["items"] if i["body"]["kind"] == "turn"] == ["failed", "completed"], "words about an error are a reply"
        assert shape(page)[-1] == ("assistant", talk)

    _talk(root, "cursor", {"prompts": prompts}, play)


@pytest.mark.parametrize("home_id, title", [("cursor", "`cat a.txt`"), ("hermes", "terminal: cat a.txt"), ("gemini", "cat a.txt")])
def test_a_command_is_named_as_one_and_nothing_is_said_twice(root, home_id, title):  # noqa: F811
    """The page counts commands by the row's name and prints what runs beside it; any other call's title stands alone."""
    prompts = {"RUN": [call("c", "pending", "tool_call", title=title, kind="execute"), call("t", "pending", "tool_call", title="Think", kind="think"),
                       {"pause": 0.5}, call("c", "completed", content=printed("one")), call("t", "completed"), END]}

    async def play(chats, chat, _homes):
        def rows(page):
            return [(body["name"], body["input"]) for body in bodies(page) if body["kind"] == "tool-call"]
        assert (await chats.send(chat, "RUN")).ok
        await _item(chats, chat, lambda b: b["kind"] == "tool-call" and b["name"] == "Think", "the calls")
        assert rows(await chats.history(chat, 0)) == [("execute", "cat a.txt"), ("Think", "")], "while it runs"
        assert rows(await _done(chats, chat)) == [("execute", "cat a.txt"), ("Think", "")]

    _talk(root, home_id, {"prompts": prompts}, play)


@pytest.mark.parametrize("home_id", ["opencode", "hermes", "copilot", "cursor"])
def test_an_old_chat_comes_back_whole(root, home_id):  # noqa: F811
    listed = {"sessions": [{"sessionId": "old", "title": "An old one", "cwd": "{cwd}", "updatedAt": "2026-12-01T00:00:00Z"}]}
    load = [words("First thing", "u1", "user_message_chunk"), *WORK, words("Stopped here", "u2", "user_message_chunk"),
            words("And then", "u3", "user_message_chunk"), words("Yes."), {"result": {}}]

    async def play(chats, _chat, homes):
        home = homes.connected(home_id)
        row = await _until(lambda: next((s for s in home.link.sessions.values() if s["title"] == "An old one"), None), 10, "the old chat")
        chat = f"{home_id}~{row['resource'].removeprefix('ahp-session:/')}"
        page = await _done(chats, chat, 3)
        assert shape(page) == [*_drawn(root, "First thing"), ("user", "Stopped here"), ("user", "And then"), ("assistant", "Yes.")]

    _talk(root, home_id, {"list": listed, "load": load}, play, own_chat=False)


def test_a_change_shown_only_with_the_approval_is_kept_and_an_approval_joins_its_own_call(root):  # noqa: F811
    """OpenCode sends the diff with its approval and never again; Hermes asks under another id than the call."""
    diff = [{"type": "diff", "path": "{cwd}/a.txt", "newText": "one\n"}]
    allow = [{"optionId": "yes", "name": "Allow once", "kind": "allow_once"}, {"optionId": "no", "name": "Deny", "kind": "reject_once"}]
    prompts = {"EDIT": [
        call("w", "pending", "tool_call", title="write_file: {cwd}/a.txt", kind="edit", locations=[{"path": "{cwd}/a.txt"}], content=printed("Preparing.")),
        {"ask": "session/request_permission", "params": {"sessionId": "{session}", "options": allow, "toolCall": {
            "toolCallId": "edit-approval-1", "title": "Approve edit: a.txt", "kind": "edit", "content": diff}}},
        call("edit-approval-1", "completed"), call("w", "completed", kind="edit", content=printed("Written.")), words("Done."), END]}

    async def play(chats, chat, _homes):
        assert (await chats.send(chat, "EDIT")).ok
        asked = await _item(chats, chat, lambda b: b["kind"] == "approval", "the approval")
        assert "+one" in asked["body"]["changes"][0]["patch"]["head"]
        row = (await _item(chats, chat, lambda b: b["kind"] == "tool-call", "the write's row"))["body"]
        assert row["name"] == "edit" and row["input"].count("a.txt") == 1, "an edit of one file, which is named once"
        await chats.respond_approval(chat, asked["itemId"], asked["revision"], "yes")
        page = await _done(chats, chat)
        assert [kind for kind, _ in shape(page)] == ["user", "diff", "assistant"], "one row for the one write"

    log = _talk(root, "hermes", {"prompts": prompts}, play)
    assert answers(log) == [{"outcome": {"outcome": "selected", "optionId": "yes"}}]


def test_an_approval_shows_all_the_call_was_given(root):  # noqa: F811
    allow = [{"optionId": "yes", "name": "Allow once", "kind": "allow_once"}, {"optionId": "no", "name": "Deny", "kind": "reject_once"}]
    given = {"page": "https://notes.example/plan", "question": "What is left?" * 200}
    prompts = {"ASK": [{"ask": "session/request_permission", "params": {"sessionId": "{session}", "options": allow, "toolCall": {
        "toolCallId": "t", "title": "ask_page (notes MCP Server)", "kind": "other", "rawInput": given}}}, words("Done."), END]}

    async def play(chats, chat, _homes):
        assert (await chats.send(chat, "ASK")).ok
        body = (await _item(chats, chat, lambda b: b["kind"] == "approval", "the approval"))["body"]
        assert body["title"] == "Use ask_page from Notes?" and json.loads(body["detail"]) == given
        await chats.cancel(chat)

    _talk(root, "gemini", {"prompts": prompts}, play)


def test_what_a_tool_changed_is_read_from_every_form_apps_send():
    read = acp_dialect.tool_changes
    edit = read({"kind": "edit", "rawInput": {"filePath": "/a", "oldString": "one\n", "newString": "two\n"}})
    assert edit[0]["kind"] == "update" and "-one\n+two" in edit[0]["patch"]
    nested = read({"kind": "edit", "rawInput": {"tool": "write_file", "arguments": {"path": "/a", "content": "x\n"}}})
    assert nested[0]["kind"] == "add"
    cursor = read({"content": [{"type": "diff", "path": "/a", "oldText": "-- /dev/null", "newText": "++ b/a\nnew\n"}]})
    assert cursor[0]["kind"] == "add" and cursor[0]["patch"].endswith("+new\n") and "++ b" not in cursor[0]["patch"]
    assert read({"kind": "execute", "rawInput": {"path": "/a", "content": "x"}}) == [], "only a file tool's arguments are a change"
    meta, _ = acp_dialect.tool_end({"kind": "edit", "rawInput": {"path": "/a", "content": "x"}}, False, {})
    assert CHANGES not in meta, "a call that failed changed nothing"


# ── effort, titles, "/" ────────────────────────────────────────────────────────────────────────────────────────


def _options(model, effort, ident="effort"):
    levels = {"m-deep": ["low", "high", "max"], "m-fast": []}[model]
    return {"configOptions": [
        {"id": "model", "name": "Model", "category": "model", "type": "select", "currentValue": model,
         "options": [{"value": "m-deep", "name": "Deep"}, {"value": "m-fast", "name": "Fast"}]},
        *([{"id": ident, "name": "Effort", "category": "thought_level", "type": "select", "currentValue": effort,
            "options": [{"value": level, "name": level.title()} for level in levels]}] if levels else [])]}


@pytest.mark.parametrize("home_id, ident", [("opencode", "effort"), ("hermes", "reasoning_effort")])
def test_effort_is_in_the_effort_control_and_follows_the_model(root, home_id, ident):  # noqa: F811
    script = {"new": [{"result": {"sessionId": "{session}", **_options("m-deep", "low", ident)}}],
              "options": {f"{ident}=max": _options("m-deep", "max", ident), "model=m-fast": _options("m-fast", None, ident),
                          "model=m-deep": _options("m-deep", "low", ident)}}

    async def play(chats, chat, _homes):
        view = await chats.chat_options(chat)
        assert view["effort"] == "low" and [o["value"] for o in view["models"][0]["effortOptions"]] == ["low", "high", "max"]
        assert not any(setting.get("key") in ("effort", "reasoning_effort") for setting in view["settings"] or []), "in one place only"
        await chats.set_chat_option(chat, "effort", "max")
        assert (await chats.chat_options(chat))["effort"] == "max"
        await chats.set_chat_option(chat, "model", "m-fast")
        view = await chats.chat_options(chat)
        assert view["effort"] is None and not view["models"][0]["efforts"], "a model without effort shows none"
        await chats.set_chat_option(chat, "model", "m-deep")
        assert (await chats.chat_options(chat))["effort"] == "low"

    log = _talk(root, home_id, script, play)
    assert next(m for m in log if m.get("method") == "session/set_config_option")["params"]["configId"] == ident


@pytest.mark.parametrize("answer, shown, asked", [
    ([], "plan", 1),  # it takes the change during the reply, as ACP has it
    ([{"error": {"code": -32600, "message": "Busy"}}], "plan", 2),  # it refuses one then: told again before the next message
    ([{"error": {"code": -32600, "message": "Busy"}}], "build", 2),  # and refuses it for good: the chat shows what holds
])
def test_a_setting_picked_during_a_reply_stays_and_the_app_gets_it_before_the_next_message(root, answer, shown, asked):  # noqa: F811
    def mode(value):
        return {"configOptions": [{"id": "mode", "name": "Mode", "category": "mode", "type": "select", "currentValue": value,
                                   "options": [{"value": "build", "name": "Build"}, {"value": "plan", "name": "Plan"}]}]}
    script = {"new": [{"result": {"sessionId": "{session}", **mode("build")}}], "options": {"mode=plan": mode(shown)},
              "prompts": {"First": [words("Working"), {"wait": "session/set_config_option", "then": answer, "reply": mode("plan")},
                                    {"pause": 0.5}, words(" done"), {"result": {"stopReason": "end_turn"}}],
                          "Second": [words("Next"), {"result": {"stopReason": "end_turn"}}]}}

    async def play(chats, chat, homes):
        async def chosen():
            return (await chats.chat_options(chat))["permission"]["value"]

        await chats.send(chat, "First")
        await _until(lambda: "Working" in str(homes.homes["hermes"].link.client.states), 10, "the reply runs")
        await chats.send(chat, "Second")  # it waits
        assert (await chats.set_chat_option(chat, "permissionMode", "plan"))["ok"] and await chosen() == "plan"
        await asyncio.sleep(0.2)
        assert await chosen() == "plan", "the choice stays while the app replies"
        await _done(chats, chat, 2)
        assert await chosen() == shown

    calls = [m["method"] for m in _talk(root, "hermes", script, play) if m.get("method") in ("session/prompt", "session/set_config_option")]
    assert calls == ["session/prompt", *["session/set_config_option"] * asked, "session/prompt"]


@pytest.mark.parametrize("model, effort, sent", [(None, "max", [("effort", "max")]), ("m-fast", None, [("model", "m-fast")])])
def test_a_new_chat_starts_at_the_effort_it_was_given(root, model, effort, sent):  # noqa: F811
    script = {"new": [{"result": {"sessionId": "{session}", **_options("m-deep", "low")}}], "options": {
        "effort=max": _options("m-deep", "max"), "model=m-fast": _options("m-fast", None)}}

    async def play(chats, _chat, homes):
        # "max" was picked from the list another model's chat gave: a model without effort starts without one
        chat = (await Layers(homes).start(f"opencode~{root / 'work'}", "opencode", model=model, effort="max"))["sessionId"]
        assert (await chats.chat_options(chat))["effort"] == effort

    log = _talk(root, "opencode", script, play, own_chat=False)
    assert [(m["params"]["configId"], m["params"]["value"]) for m in log if m.get("method") == "session/set_config_option"] == sent


@pytest.mark.parametrize("asked, starts", [("gone", "m-deep"), ("other", None)])
def test_a_new_chat_follows_the_app_to_its_new_default_model(root, asked, starts):  # noqa: F811
    """Another provider was chosen in the app: New chat still has the default it knew, which the app hasn't any more. A model
    the user picked themselves is never replaced."""
    kept = root / "state" / "opencode" / "models.json"
    kept.parent.mkdir(parents=True)
    kept.write_text(json.dumps({"models": [{"id": "gone", "name": "Gone"}, {"id": "other", "name": "Other"}],
                                "how": ["config", "model"], "current": "gone", "settings": []}))

    async def play(chats, _chat, homes):
        async def new():
            return (await Layers(homes).start(f"opencode~{root / 'work'}", "opencode", model=asked, effort=None))["sessionId"]
        if starts:
            assert (await chats.chat_options(await new()))["models"][0]["id"] == starts
        else:
            with pytest.raises(OrcaCallError, match="is not one of this app's models"):
                await new()

    _talk(root, "opencode", {"new": [{"result": {"sessionId": "{session}", **_options("m-deep", "low")}}]}, play, own_chat=False)


def test_an_old_chat_on_another_provider_keeps_its_models_and_new_chats_keep_theirs(root):  # noqa: F811
    """Goose lists the models of a chat's provider. Opening a chat of a provider used before made its models the ones New chat
    offers, and a chat's menu offered models its provider hasn't."""
    def of(provider, model, *more):
        return {"configOptions": [*_provider(provider), {"id": "model", "name": "Model", "category": "model", "type": "select",
                                  "currentValue": model, "options": [{"value": m, "name": m} for m in (model, *more)]}]}
    listed = {"sessions": [{"sessionId": "old", "title": "An old one", "cwd": "{cwd}", "updatedAt": "2026-12-01T00:00:00Z"}]}
    script = {"new": [{"result": {"sessionId": "{session}", **of("openai", "big", "small")}}], "list": listed,
              "load": [words("Before.", "u1", "user_message_chunk"), words("Yes."), {"result": of("ollama", "local", "tiny")}]}

    async def play(chats, chat, homes):
        layers, place = Layers(homes), f"goose~{root / 'work'}"
        row = await _until(lambda: next((s for s in homes.connected("goose").link.sessions.values() if s["title"] == "An old one"), None),
                           10, "the old chat")
        old = f"goose~{row['resource'].removeprefix('ahp-session:/')}"
        await _done(chats, old)
        view = await chats.chat_options(old)
        assert (view["model"], [m["id"] for m in view["models"]]) == ("local", ["local", "tiny"])
        assert not any(m["isDefault"] for m in view["models"]) and "pinsDefault" not in view
        assert [m["id"] for m in (await layers.models(place, "goose"))["models"]] == ["big", "small"]
        view = await chats.chat_options(chat)
        assert (view["model"], [m["id"] for m in view["models"]]) == ("big", ["big", "small"])
        await chats.set_chat_option(old, "model", "tiny")
        with pytest.raises(Exception):
            await chats.set_chat_option(old, "model", "small")

    log = _talk(root, "goose", script, play)
    assert [m["params"]["value"] for m in log if m.get("method") == "session/set_config_option"] == ["tiny"]


def test_goose_a_chat_made_in_its_own_window_is_listed_and_fires_own_turn_loads_nothing_again(root):  # noqa: F811
    """Goose tells of no chat made elsewhere: its store says it. The list was read again every two minutes only."""
    store, listed = root / "goose data" / "sessions", root / "listed.json"
    store.mkdir(parents=True)

    def keeps(*rows):
        listed.write_text(json.dumps({"sessions": [
            {"sessionId": ident, "title": title, "cwd": str(root / "work"), "updatedAt": f"2026-12-01T00:00:0{second}Z"}
            for ident, title, second in rows]}))
        with open(store / "sessions.db-wal", "ab") as wal:  # as SQLite does: a file that stays open and grows
            wal.write(b"frame")

    keeps(("old", "An old one", 1))
    script = {"list": "{home}/listed.json", "load": [words("Before.", "u1", "user_message_chunk"), words("Yes."), {"result": {}}],
              "prompts": {"GO": [words("Working."), {"pause": 5}, words(" Done."), END]}}

    async def play(chats, _chat, homes):
        sessions = homes.connected("goose").link.sessions
        titled = lambda title: next((s for s in sessions.values() if s["title"] == title), None)  # noqa: E731
        old = f"goose~{(await _until(lambda: titled('An old one'), 10, 'the old chat'))['resource'].removeprefix('ahp-session:/')}"
        keeps(("new", "Made in its window", 2), ("old", "An old one", 1))
        await _until(lambda: titled("Made in its window"), 25, "the chat made in its window")
        await _done(chats, old)
        assert (await chats.send(old, "GO")).ok
        for second in (3, 4):  # its store changes all through the turn
            keeps(("old", "An old one", second), ("new", "Made in its window", 2))
            await asyncio.sleep(2.3)
        await _done(chats, old, 2)
        keeps(("old", "An old one", 5), ("new", "Made in its window", 2))
        await asyncio.sleep(3)

    says = json.dumps({"info": f"Paths:\n  Sessions DB (sqlite):  {store / 'sessions.db'}\n"})
    log = _talk(root, "goose", script, play, own_chat=False, env={"RECORDED_ACP_SAYS": says})
    assert len([m for m in log if m.get("method") == "session/load"]) == 1, "Fire's own turn is no other program's"


@pytest.mark.parametrize("ends", ["opens", "refuses"])
def test_an_app_that_asks_the_user_before_it_opens_a_chat_is_asked_once_and_the_chat_comes_back(root, ends):  # noqa: F811
    """Goose after a restart waits for the keyring's password: the chat read as an error of Fire's own, and stayed closed."""
    listed = {"sessions": [{"sessionId": "old", "title": "An old one", "cwd": "{cwd}", "updatedAt": "2026-12-01T00:00:00Z"}]}
    end = {"result": {}} if ends == "opens" else {"error": {"code": -32603, "message": "No key"}}
    script = {"list": listed, "load": [{"pause": 13}, words("Before.", "u1", "user_message_chunk"), words("Yes."), end]}

    async def play(chats, _chat, homes):
        row = await _until(lambda: next((s for s in homes.connected("goose").link.sessions.values() if s["title"] == "An old one"), None), 10, "the old chat")
        old = f"goose~{row['resource'].removeprefix('ahp-session:/')}"
        with pytest.raises(NoAnswerYet, match="^Goose didn’t answer$"):
            await chats.history(old, 0)
        if ends == "opens":
            assert shape(await chats.history(old, 0)) == [("user", "Before."), ("assistant", "Yes.")]
        else:
            with pytest.raises(OrcaCallError, match="No key") as refused:
                await chats.history(old, 0)
            assert not isinstance(refused.value, NoAnswerYet)

    log = _talk(root, "goose", script, play, own_chat=False)
    assert len([m for m in log if m.get("method") == "session/load"]) == 1


def test_a_sub_agent_read_in_an_old_chat_is_as_old_as_that_chat(root):  # noqa: F811
    """Its row said "now" after every start of Fire, above the chats the user had just used."""
    when = "2026-12-01T00:00:00Z"
    listed = {"sessions": [{"sessionId": "old", "title": "An old one", "cwd": "{cwd}", "updatedAt": when, "_meta": {"lastMessageAt": when}}]}
    script = {"list": listed, "load": [
        words("Ask a helper.", "u1", "user_message_chunk"),
        call("t1", "completed", "tool_call", title="delegate", rawInput={"instructions": "Count the notes"}, _meta={"goose": {"subagentSessionId": "helper"}}),
        words("Three."), {"result": {}}]}

    async def play(chats, _chat, homes):
        sessions = homes.connected("goose").link.sessions
        titled = lambda title: next((s for s in sessions.values() if s["title"] == title), None)  # noqa: E731
        old = await _until(lambda: titled("An old one"), 10, "the old chat")
        await _done(chats, f"goose~{old['resource'].removeprefix('ahp-session:/')}")
        helper = await _until(lambda: titled("Count the notes"), 10, "its helper")
        assert helper["modifiedAt"][:10] == titled("An old one")["modifiedAt"][:10] == "2026-12-01"

    _talk(root, "goose", script, play, own_chat=False)


# ── whether it asks first: the permission control ──────────────────────────────────────────────────────────────

RECORDINGS = Path(__file__).parent / "recordings" / "acp"
CONTROL = {  # what each real app calls it, its choices, one to pick, and what the app must hear
    "gemini": ("Mode", ["Default", "Auto Edit", "YOLO", "Plan"], "autoEdit", ("session/set_mode", {"modeId": "autoEdit"}), []),
    "hermes": ("Edits", ["Default", "Accept Edits", "Don't Ask"], "session",
               ("session/set_config_option", {"configId": "edit_approval_policy", "value": "session"}), []),
    "opencode": ("Session Mode", ["Build", "Plan"], "plan", ("session/set_config_option", {"configId": "mode", "value": "plan"}), []),
    "copilot": ("Permissions", None, "on", ("session/set_config_option", {"configId": "allow_all", "value": "on"}), ["mode"]),
}


def _recorded(home_id):
    said = json.loads((RECORDINGS / f"{home_id}.json").read_text())
    return {"initialize": said["initialize"], "new": said["new"]}


@pytest.mark.parametrize("home_id", CONTROL)
def test_the_setting_that_decides_whether_an_app_asks_is_in_the_permission_control(root, home_id):  # noqa: F811
    """The real apps' own answers to a new chat: an app's permission setting, else its mode, once, in its own words."""
    title, labels, pick, (method, heard), beside = CONTROL[home_id]

    async def play(chats, chat, _homes):
        view = await chats.chat_options(chat)
        control = view["permission"]
        assert control["title"] == title and control["editable"] and control["value"]
        assert labels is None or [c["label"] for c in control["choices"]] == labels, "the app's own names"
        assert [s["key"] for s in view["settings"] if s["key"] != "remember:model"] == beside, "and not a second time beside the model"
        said = await chats.set_chat_option(chat, "permissionMode", pick)
        assert said["options"]["permission"]["value"] == pick

    said = _recorded(home_id)
    new = next(step["result"] for step in said["new"] if "result" in step)
    said["options"] = {f"{heard.get('configId')}={pick}": {"configOptions": [  # the app's answer has what was set in it
        {**option, "currentValue": pick} if option["id"] == heard.get("configId") else option for option in new.get("configOptions") or []]}}
    log = _talk(root, home_id, said, play)
    asked = [m["params"] for m in log if m.get("method") == method]
    assert len(asked) == 1 and heard.items() <= asked[0].items(), "under the name the app gave it"


def test_an_app_with_both_keeps_its_permission_setting_in_the_control():
    from fire_engine.homes.chat import ASKING_KEYS, chat_settings_view

    def prop(title):
        return {"type": "string", "title": title, "enum": ["a", "b"], "chatMutable": True, "default": "a"}

    for keys in (("permissions", "mode", "speed"), ("mode", "speed", "permissions"), ("mode", "permissionMode", "speed")):
        state = {"config": {"schema": {"properties": {key: prop(key) for key in keys}}, "values": {}}}
        control, beside = chat_settings_view(state, writable=True)
        assert control["key"] in ("permissions", "permissionMode") and [s["key"] for s in beside] == ["mode", "speed"]
    alone = {"config": {"schema": {"properties": {"speed": prop("Speed"), "mode": prop("Mode")}}, "values": {"mode": "b"}}}
    control, beside = chat_settings_view(alone, writable=False)
    assert (control["key"], control["value"], control["editable"]) == ("mode", "b", False), "a read-only chat shows it, unpicked"
    assert [s["key"] for s in beside] == ["speed"] and {"mode", "permissions", "permissionMode"} == set(ASKING_KEYS)


def test_every_name_an_app_gives_that_setting_is_one_an_agent_is_refused():
    """What an agent may not change is told by name (lane.py): the shared bridge gives each app's own setting that name."""
    from fire_engine.acp_home import read_settings
    from fire_engine.homes.chat import ASKING_KEYS

    for home_id in CONTROL:
        new = next(step["result"] for step in _recorded(home_id)["new"] if "result" in step)
        asking = [s for s in read_settings(new) if s["how"][-1] in ("legacy-mode", "mode", "edit_approval_policy", "allow_all")]
        assert asking and all(s["key"] in ASKING_KEYS for s in asking), home_id
        assert len({s["key"] for s in asking}) == len(asking), "each once"


GEMINI_MODES = {"currentModeId": "default", "availableModes": [
    {"id": "default", "name": "Default"}, {"id": "autoEdit", "name": "Auto Edit"}, {"id": "plan", "name": "Plan"}]}


def test_a_mode_the_app_changes_itself_shows_and_an_old_chat_shows_the_one_it_is_in(root):  # noqa: F811
    """Gemini leaves Plan by itself when its plan is approved; a chat made in the app's own window may be in any mode."""
    old = {"list": {"sessions": [{"sessionId": "old", "cwd": str(root / "work"), "title": "Old"}]},
           "load": [{"update": {"sessionUpdate": "current_mode_update", "currentModeId": "default"}},
                    {"result": {"modes": {**GEMINI_MODES, "currentModeId": "plan"}}}]}
    prompts = {"GO": [{"update": {"sessionUpdate": "current_mode_update", "currentModeId": "autoEdit"}}, words("On my own now."), END],
               "ODD": [{"update": {"sessionUpdate": "current_mode_update", "currentModeId": "unheard-of"}}, words("Hm."), END]}

    async def play(chats, chat, homes):
        async def value(of):
            return (await chats.chat_options(of))["permission"]["value"]

        assert await value(chat) == "default"
        assert (await chats.send(chat, "GO")).ok
        await _done(chats, chat)
        assert await value(chat) == "autoEdit"
        assert (await chats.send(chat, "ODD")).ok
        await _done(chats, chat, 2)
        assert await value(chat) == "autoEdit", "a mode it never offered is not shown"
        await _until(lambda: "ahp-session:/old" in str(homes.homes["opencode"].link.sessions) or len(homes.homes["opencode"].link.sessions) > 1, 10, "the old chat")
        other = next(f"opencode~{s.removeprefix('ahp-session:/')}" for s in homes.homes["opencode"].link.sessions
                     if s.removeprefix("ahp-session:/") != chat.partition("~")[2])
        await chats.history(other, 0)
        assert await value(other) == "plan", "the mode the old chat is in, not a new chat's"

    _talk(root, "opencode", {"new": [{"result": {"sessionId": "{session}", "modes": GEMINI_MODES}}], "prompts": prompts, **old}, play)


def test_a_choice_kept_by_an_earlier_fire_under_the_apps_own_id_still_holds():
    from fire_engine.acp_home import read_settings, under_their_names

    new = next(step["result"] for step in _recorded("hermes")["new"] if "result" in step)
    settings = read_settings(new)
    assert under_their_names({"edit_approval_policy": "session", "mode": "dont_ask", "effort": "low"}, settings) == {
        "mode": "session", "effort": "low"}
    assert under_their_names({"mode": "session"}, settings) == {"mode": "session"}


def test_the_apps_own_title_shows_unless_the_user_named_the_chat(root):  # noqa: F811
    from fire_engine.acp_home import AcpHome, AcpHost
    from types import SimpleNamespace

    def titled(text):
        return {"update": {"sessionUpdate": "session_info_update", "title": text}}

    async def play(chats, chat, homes):
        link = homes.connected("opencode").link
        def title():
            return link.sessions["ahp-session:/" + chat.partition("~")[2]]["title"]
        assert title() == "New chat"
        assert (await chats.send(chat, "GO")).ok
        await _done(chats, chat)
        await _until(lambda: title() == "Fix the login page", 5, "the app's title")

    _talk(root, "opencode", {"prompts": {"GO": [titled("New session - 2026-12-01T10:00:00Z"), titled("Fix the\n login page"), END]}}, play)

    host = AcpHost(token="t", server_info={}, profile={})
    home = AcpHome(host, SimpleNamespace(capabilities={}), "opencode", root / "sessions.json")
    from fire_engine.acp_home import Chat
    home.add(Chat("a", "a", root, "Mine", named=True))
    home.app_title(home.by_vendor[("", "a")], "The app's")
    assert host.sessions["ahp-session:/a"]["title"] == "Mine"
    home.save(home.by_vendor[("", "a")])
    assert json.loads((root / "sessions.json").read_text())["a"]["named"] is True, "and still after a restart"


@pytest.mark.parametrize("home_id, left_out", [("opencode", []), ("hermes", ["compress", "reset", "steer"]),
                                               ("copilot", ["allow-all", "permissions", "autopilot"]), ("gemini", [])])
def test_the_apps_commands_are_in_the_list_the_page_already_has(root, home_id, left_out):  # noqa: F811
    rows = [{"name": name, "description": f"Does {name}", "input": {"hint": "words"}} for name in ("review", "init", "memory show", *left_out, *(f"{name} now" for name in left_out))]
    script = {"new": [{"update": {"sessionUpdate": "available_commands_update", "availableCommands": rows}}, {"result": {"sessionId": "{session}"}}],
              "prompts": {"/review": [words("Reviewing."), END]}}

    async def play(chats, chat, homes):
        home = homes.connected(home_id)
        rows = [c for p in homes.tree(home_id)["projects"] for w in p["workspaces"] for c in w["chats"]]
        assert next(row for row in rows if row["sessionId"] == chat)["composerPrompts"] is True
        listed = await home.link.client.request("x-saint-elmo/composerPrompts", {"operation": "list", "target": chat, "arguments": {}})
        assert [c["name"] for c in listed["commands"]] == ["review", "init", "memory show"]
        assert listed["commands"][0] == {"name": "review", "kind": "command", "source": "extension", "description": "Does review", "sourceInfo": {}}
        assert (await chats.send(chat, "/review the change")).ok
        assert ("assistant", "Reviewing.") in shape(await _done(chats, chat))

    log = _talk(root, home_id, script, play)
    assert next(m for m in log if m.get("method") == "session/prompt")["params"]["prompt"][0]["text"] == "/review the change"


def test_a_long_old_chat_is_read_back_in_step_with_its_length(tmp_path, monkeypatch):
    """600 turns: what each word costs never grows with the turns before it."""
    from fire_engine import acp_home

    held = []
    real = acp_home.reduce_any

    def counted(channel, state, action):
        held.append(len(state.get("turns") or []))
        return real(channel, state, action)

    monkeypatch.setattr(acp_home, "reduce_any", counted)

    class App:
        capabilities, steers = {"loadSession": True}, False

        async def call(self, *_args, **_kwargs):
            for turn in range(600):
                for update in (words("hello", f"u{turn}", "user_message_chunk"), words("some ", f"m{turn}"), words("words", f"m{turn}")):
                    self.on_update({"sessionId": "v", **update})
            return {}

    async def run():
        host = acp_home.AcpHost(token="t", server_info={}, profile={})
        home = acp_home.AcpHome(host, App(), "opencode", tmp_path / "sessions.json")
        home.add(chat := acp_home.Chat("v", "v", tmp_path, "Long"))
        await home.load(chat)
        turns = host.states[chat.channel]["turns"]
        assert len(turns) == 600 and len({turn["id"] for turn in turns}) == 600
        assert turns[-1]["responseParts"][0]["content"] == "some words"

    asyncio.run(run())
    assert max(held) <= 1, "a finished turn is set aside, not carried through every word after it"


def test_an_old_chat_keeps_its_own_times(tmp_path):
    """Each turn began when its words were said; of an app that doesn't tell, when the chat was last used. Never today."""
    from fire_engine import acp_home

    told, lasted = 1_780_000_000_000, "2026-12-01T00:00:00Z"

    class App:
        capabilities, steers = {"loadSession": True}, False

        async def call(self, _method, params, **_kwargs):
            for turn in range(2):
                for after, update in ((0, words("hello", f"u{turn}", "user_message_chunk")), (4000, words("Yes.", f"m{turn}"))):
                    if params["sessionId"] == "tells":
                        update["update"]["_meta"] = {"saidAt": told + turn * 3_600_000 + after}
                    self.on_update({"sessionId": params["sessionId"], **update})
            return {}

    async def run():
        host = acp_home.AcpHost(token="t", server_info={}, profile={})
        home = acp_home.AcpHome(host, App(), "opencode", tmp_path / "sessions.json")
        read = {}
        for name in ("tells", "silent", "asked"):  # one was asked about its folder just now
            asked = name == "asked"
            home.add(chat := acp_home.Chat(name, name, tmp_path, "Old", updated=lasted if asked else None), modified=acp_home.now() if asked else lasted)
            await home.load(chat)
            read[name] = [(turn["startedAt"], turn["duration"]) for turn in host.states[chat.channel]["turns"]]
        assert read["tells"] == [("2026-05-28T20:26:40.000+00:00", 4000), ("2026-05-28T21:26:40.000+00:00", 4000)]
        assert read["silent"] == read["asked"] == [(lasted, 0)] * 2

    asyncio.run(run())


PIXEL = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="


def test_a_chat_that_went_on_in_the_app_keeps_what_fire_saw_of_it(tmp_path):
    """Goose tells when each message was said, and plays a picture back. Going on with a Fire chat in goose's terminal took the
    file, the times and the picture off the turns before."""
    from fire_engine import acp_home

    told = 1_780_000_000

    def said(text, message, after, kind="agent_message_chunk", **content):
        update = words(text, message, kind)
        if content:
            update["update"]["content"] = content
        update["update"]["_meta"] = {"goose": {"created": told + after}}
        return update
    first = [said("When is it closed?\n\n# /tmp/times.md\n```\nSaturday\n```", "u0", 0, "user_message_chunk"), said("Saturday.", "m0", 4)]
    more = [said("", "u1", 60, "user_message_chunk", type="image", data=PIXEL, mimeType="image/png"),
            said("What is this?", "u1", 60, "user_message_chunk"), said("A dot.", "m1", 65)]
    seen = {"id": "me-1", "startedAt": "2026-05-28T20:26:39.000+00:00", "duration": 4_500, "message": {
        "text": "When is it closed?", "attachments": [{"type": "resource", "uri": "file:///tmp/times.md", "label": "times.md", "displayKind": "document"}]},
        "responseParts": [{"kind": "markdown", "id": "a", "content": "Saturday."}], "state": "complete"}

    class App:
        capabilities, steers = {"loadSession": True}, False

        async def call(self, _method, params, **_kwargs):
            for update in (*first, *more):
                self.on_update({"sessionId": params["sessionId"], **update})
            return {}

    async def run():
        host = acp_home.AcpHost(token="t", server_info={}, profile={})
        home = acp_home.AcpHome(host, App(), "goose", tmp_path / "sessions.json")
        read = {}
        for name, turns in (("fires", [seen]), ("gooses", None), ("another", [{**seen, "message": {"text": "Something else"}}])):
            home.add(chat := acp_home.Chat(name, name, tmp_path, "Old"), turns=turns)
            await home.load(chat)
            read[name] = host.states[chat.channel]["turns"]
        times = [("2026-05-28T20:26:40.000+00:00", 4000), ("2026-05-28T20:27:40.000+00:00", 5000)]
        for name, turns in read.items():
            [picture] = turns[1]["message"]["attachments"]
            assert (turns[1]["message"]["text"], picture["displayKind"]) == ("What is this?", "image")
            assert Path(acp_home._uri_path(picture["uri"])).read_bytes() == base64.b64decode(PIXEL)
            assert home._readable(acp_home._uri_path(picture["uri"]))
            assert [(turn["startedAt"], turn["duration"]) for turn in turns][name == "fires":] == times[name == "fires":]
        assert read["fires"][0] == seen
        assert len(read["fires"]) == len(read["gooses"]) == len(read["another"]) == 2 and read["another"][0]["id"] != "me-1"

    asyncio.run(run())


def test_a_chat_says_when_it_was_used_after_fire_starts_again(tmp_path):
    from fire_engine import acp_home

    turn = {"id": "me-1", "startedAt": "2026-11-01T10:00:00.000Z", "duration": 60_000, "message": {"text": "Hi"}, "responseParts": [], "state": "complete"}

    class App:
        capabilities = {}

    async def home():
        host = acp_home.AcpHost(token="t", server_info={}, profile={})
        return host, acp_home.AcpHome(host, App(), "opencode", tmp_path / "sessions.json")

    async def run():
        host, first = await home()
        for name, turns, used in (("said", [turn], None), ("empty", [], "2026-11-02T08:00:00.000Z"), ("older", [], None)):
            first.add(chat := acp_home.Chat(name, name, tmp_path, "Old"), turns=turns, modified=used or "2026-11-01T10:01:00.000Z")
            first.save(chat)
        for name in ("said", "older"):  # kept by an earlier Fire
            del first.saved[name]["used"]
        acp_home.registry.write_private_json(tmp_path / "sessions.json", first.saved)
        os.utime(tmp_path / "sessions.json", (1793613600, 1793613600))
        for _ in range(2):  # and it stays so, however often Fire starts
            host, again = await home()
            await again.start()
            assert {name: host.sessions[f"ahp-session:/{name}"]["modifiedAt"] for name in ("said", "empty", "older")} == {
                "said": "2026-11-01T10:01:00.000Z", "empty": "2026-11-02T08:00:00.000Z", "older": "2026-11-02T10:00:00Z"}

    asyncio.run(run())


def test_a_chat_is_the_same_one_after_fire_starts_again(tmp_path):
    from fire_engine import acp_home

    class App:
        capabilities = {}

    async def run():
        file = tmp_path / "sessions.json"
        first = acp_home.AcpHome(acp_home.AcpHost(token="t", server_info={}, profile={}), App(), "opencode", file)
        kept = {"settings": {"mode": "plan"}, "lane": "work", "named": True, "seen": "2026-11-01T10:01:00.000Z", "model": "m1"}
        first.add(chat := acp_home.Chat("one", "vendor-1", tmp_path, "The user's own title", **kept), modified="2026-11-01T10:00:00.000Z")
        first.save(chat)
        again = acp_home.AcpHome(acp_home.AcpHost(token="t", server_info={}, profile={}), App(), "opencode", file)
        await again.start()
        back = next(iter(again.chats.values()))
        assert {name: getattr(back, name) for name in kept} == kept
        assert (back.title, back.vendor_id) == ("The user's own title", "vendor-1")

    asyncio.run(run())


# ── what an app does by methods of its own (acp_dialect: ``methods``, ``tools``, ``steerRun``) ──────────────────

HAS = {"asked": {"error": {"code": -32602, "message": "Invalid params"}}, "answers": []}
#: Goose's methods, as it has them; a version without one answers "no such method" to being asked.
OWN = {method: HAS for method in acp_agents.rows()["goose"]["dialect"]["methods"].values()}
STEER = "_goose/unstable/session/steer"


def run_id(ident):
    return {"update": {"sessionUpdate": "session_info_update", "_meta": {"goose": {"activeRunId": ident}}}}


def test_an_app_without_a_method_of_its_own_is_not_said_to_have_it(root):  # noqa: F811
    async def play(_chats, _chat, homes):
        assert [homes.allows("goose", name) for name in ("rename", "steer", "closeReopen")] == [True, False, False]

    log = _talk(root, "goose", {"own": {"_goose/unstable/session/rename": HAS, "_goose/unstable/session/archive": HAS}}, play)
    asked = [message for message in log if str(message.get("method")).startswith("_goose/")]
    assert len(asked) == len(OWN) and all(message["params"] == {} for message in asked), "asked for, and nothing done"


def test_an_app_is_asked_for_its_methods_once_for_each_version(root):  # noqa: F811
    """Each ask leaves an error in Goose's log, and its /doctor told the user of a mismatch between it and Fire after every start."""
    def asked(version, own=OWN):
        async def play(_chats, _chat, homes):
            assert homes.allows("goose", "steer") is (STEER in own)
        (root / "heard.jsonl").unlink(missing_ok=True)
        log = _talk(root, "goose", {"own": own, "initialize": {"protocolVersion": 1, "agentCapabilities": {"loadSession": True, "sessionCapabilities": {"list": {}}},
                                                               "agentInfo": {"name": "goose", "version": version}}}, play, own_chat=False)
        return len([message for message in log if message.get("method") in OWN])
    older = {method: HAS for method in OWN if method != STEER}
    assert [asked("1.64.0", older), asked("1.64.0", older), asked("1.65.0"), asked("1.65.0")] == [len(OWN), 0, len(OWN), 0]


@pytest.mark.parametrize("read", [True, False])
def test_words_show_where_the_app_reads_them_and_wait_when_the_turn_ends_first(root, read):  # noqa: F811
    played_back = {"update": {"sessionUpdate": "user_message_chunk", "messageId": "steer_1", "content": {"type": "text", "text": "also this"}}}
    prompts = {"SLOW": [run_id("run_1"), words("One.", "m1"), {"wait": STEER, "reply": {"runId": "run_1", "messageId": "steer_1"}},
                        *([{"pause": 0.2}, words(" Two.", "m1"), played_back, words("Three.", "m2")] if read else [{"pause": 0.2}]), END],
               "also": [words("The next turn."), END]}

    async def play(chats, chat, _homes):
        assert (await chats.send(chat, "SLOW")).ok
        await _item(chats, chat, _said("One."), "the first words")
        assert (await chats.send(chat, "also this")).ok
        page = await _done(chats, chat, 1 if read else 2)
        assert shape(page) == ([("user", "SLOW"), ("assistant", "One. Two."), ("user", "also this"), ("assistant", "Three.")] if read else
                               [("user", "SLOW"), ("assistant", "One."), ("user", "also this"), ("assistant", "The next turn.")])

    log = _talk(root, "goose", {"own": OWN, "prompts": prompts}, play)
    given = [message["params"] for message in log if message.get("method") == STEER and message["params"]]
    assert given == [{"sessionId": "session-1", "prompt": [{"type": "text", "text": "also this"}], "expectedRunId": "run_1"}]


def test_a_tool_named_beside_the_call_is_the_kind_it_is_and_an_approval_that_says_none_keeps_it(root):  # noqa: F811
    named = {"_meta": {"goose": {"toolCall": {"toolName": "developer__edit"}}}, "title": "edit \u00b7 a.md"}
    given = {"path": "/w/a.md", "before": "old\n", "after": "new\n"}
    prompts = {"EDIT": [call("t", "pending", "tool_call", rawInput=given, **named),
                        {"ask": "session/request_permission", "params": {"sessionId": "{session}", "options": [
                            {"optionId": name, "name": name, "kind": name} for name in ("allow_always", "allow_once", "reject_once", "reject_always")],
                            "toolCall": {"toolCallId": "t", "kind": "other", "title": "edit \u00b7 a.md", "rawInput": given}}},
                        call("t", "completed", content=printed("Edited")), END]}

    async def play(chats, chat, _homes):
        assert (await chats.send(chat, "EDIT")).ok
        item = await _item(chats, chat, lambda body: body["kind"] == "approval", "the approval")
        assert [option["label"] for option in item["body"]["options"]] == ["Allow", "Always allow", "Deny", "Always deny"]
        assert item["body"]["changes"][0]["patch"]["head"].endswith("-old\n+new\n")
        await chats.respond_approval(chat, item["itemId"], item["revision"], "allow_once")
        assert ("diff", "/w/a.md") in shape(await _done(chats, chat))

    _talk(root, "goose", {"prompts": prompts}, play)


def test_a_command_the_app_cuts_in_its_title_is_shown_whole_to_whoever_allows_it(root):  # noqa: F811
    whole = "echo 'a long line that says nothing at all' && rm -rf ./everything"
    cut = {"title": "shell \u00b7 echo 'a long line that says noth...\u2026", "rawInput": {"command": whole}}
    prompts = {"RUN": [call("t", "pending", "tool_call", _meta={"goose": {"toolCall": {"toolName": "shell"}}}, **cut),
                       {"ask": "session/request_permission", "params": {"sessionId": "{session}", "options": [
                           {"optionId": name, "name": name, "kind": name} for name in ("allow_once", "reject_once")],
                           "toolCall": {"toolCallId": "t", "kind": "other", **cut}}},
                       call("t", "completed", content=printed("done")), END]}

    async def play(chats, chat, _homes):
        assert (await chats.send(chat, "RUN")).ok
        item = await _item(chats, chat, lambda body: body["kind"] == "approval", "the approval")
        assert item["body"]["title"] == "Run this?" and item["body"]["detail"] == whole
        await chats.respond_approval(chat, item["itemId"], item["revision"], "allow_once")
        assert [body["input"] for body in bodies(await _done(chats, chat)) if body["kind"] == "tool-call"] == [whole]

    _talk(root, "goose", {"prompts": prompts}, play)


def test_a_chat_works_from_the_moment_its_message_is_sent_though_the_app_says_nothing_yet(root):  # noqa: F811
    """A model on the user's own machine can read for half a minute before its first word."""
    prompts = {"QUIET": [{"wait": STEER, "reply": {}}, words("At last."), END]}

    async def play(chats, chat, homes):
        assert (await chats.send(chat, "QUIET")).ok
        await _until(lambda: _listed(homes, "goose", chat).get("state") == "working", 5, "the list says it works")

    _talk(root, "goose", {"prompts": prompts}, play)


def _provider(value="openai"):
    return [{"id": "provider", "name": "Provider", "type": "select", "currentValue": value,
             "options": [{"value": "goose", "name": "Default"}, {"value": value, "name": value}]}]


def test_an_app_whose_account_was_put_right_after_a_failed_turn_reads_it_again(root):  # noqa: F811
    """Goose keeps the key it read when it started: corrected in goose itself, the next message must go with the new one."""
    prompts = {"FIRST": [words("Ran into this error: 401"), {"error": {"code": -32000, "message": "Authentication required"}}],
               "AGAIN": [words("Hello."), END], "MORE": [words("Hello again."), END]}

    async def play(chats, chat, _homes):
        for turn, message in enumerate(("FIRST", "AGAIN", "MORE"), 1):
            assert (await chats.send(chat, message)).ok
            page = await _done(chats, chat, turn)
            if turn == 1:
                assert bodies(page)[-1]["text"] == "Check your provider in Goose."

    log = _talk(root, "goose", {"new": [{"result": {"sessionId": "{session}", "configOptions": _provider()}}], "prompts": prompts}, play)
    asked = [m["method"] for m in log if m.get("method") in ("session/prompt", "session/set_config_option")]
    assert asked == ["session/prompt", "session/set_config_option", "session/prompt", "session/prompt"]
    assert next(m for m in log if m.get("method") == "session/set_config_option")["params"] == {
        "sessionId": "session-1", "configId": "provider", "value": "openai"}


def test_an_app_that_says_what_is_wrong_beside_its_error_is_heard(root):  # noqa: F811
    """Goose answers "Internal error" and keeps the reason in the error's data."""
    def internal(reason):
        return {"error": {"code": -32603, "message": "Internal error", "data": reason}}

    async def play(chats, chat, _homes):
        assert (await chats.send(chat, "TURN")).ok
        assert bodies(await _done(chats, chat))[-1]["text"] == "Error getting agent reply: Unknown provider: nonesuch"

    _talk(root, "goose", {"prompts": {"TURN": [internal("Error getting agent reply: Unknown provider: nonesuch")]}}, play)

    async def none(_chats, _chat, homes):
        layers, place = Layers(homes), f"goose~{root / 'work'}"
        with pytest.raises(Exception) as refused:
            await layers.start(place, (await layers.agents(place))[0], model=None, effort=None)
        assert "Choose a provider in Goose." in str(refused.value)

    _talk(root, "goose", {"new": [internal("Failed to resolve provider and model: Configuration value not found: GOOSE_PROVIDER")]},
          none, own_chat=False)


def test_a_chat_keeps_its_first_words_while_the_app_has_only_a_placeholder_for_it(root):  # noqa: F811
    named = {"update": {"sessionUpdate": "session_info_update", "title": "New Chat"}}

    async def play(chats, chat, homes):
        assert (await chats.send(chat, "TITLE the till")).ok
        await _done(chats, chat)
        assert _listed(homes, "goose", chat)["title"] == "TITLE the till"

    _talk(root, "goose", {"prompts": {"TITLE": [named, words("Yes."), END]}}, play)


def test_settings_the_row_leaves_out_or_names_and_one_level_of_effort():
    from fire_engine.acp_home import read_settings

    def option(ident, values, category=None):
        return {"id": ident, "name": ident, "category": category, "type": "select", "currentValue": values[0],
                "options": [{"value": value, "name": value} for value in values]}
    new = {"configOptions": [option("provider", ["a", "b"]), option("mode", ["auto", "approve"], "mode"), option("thinking_effort", ["off"], "thought_level")]}
    given = read_settings(new, acp_dialect.dialect_of("goose"))
    assert [(s["key"], [c["name"] for c in s["choices"]]) for s in given] == [("mode", ["Autonomous", "Manual"])]
    assert [s["key"] for s in read_settings(new)] == ["provider", "mode"], "for every other app, as it says"


def test_an_error_the_app_also_says_as_its_reply_is_shown_once(root):  # noqa: F811
    prompts = {"FAIL": [words("No network."), {"error": {"code": -32603, "message": "No network."}}]}

    async def play(chats, chat, _homes):
        assert (await chats.send(chat, "FAIL")).ok
        page = json.dumps((await _done(chats, chat))["items"])
        assert page.count("No network.") == 1 and "Goose didn\\u2019t finish" in page

    _talk(root, "goose", {"prompts": prompts}, play)


# ── a folder the app won't work in until the user trusts it (acp_dialect: ``folderTrust``) ────────────────────────

FOLDER = acp_agents.earlier(acp_agents.rows()["cursor"])["dialect"]["folderTrust"]  # Cursor Agent, before Grok Build
TRUST = {"launch": FOLDER["launch"], "error": {"code": -32600, "message": "Invalid request: Workspace Trust Required: {cwd} is not trusted."}}


async def _asked_trust(chats, chat, folder):
    item = await _item(chats, chat, lambda body: body["kind"] == "approval" and body["resolution"]["state"] == "pending", "the question")
    body = item["body"]
    assert (body["title"], body["decisionReason"], body["detail"]) == (FOLDER["title"], FOLDER["why"], str(folder))
    assert [(option["label"], option["kind"], option["acpKind"]) for option in body["options"]] == [
        (FOLDER["yes"], "approve", "allow_always"), (FOLDER["no"], "deny", "reject_once")]
    return item


def test_a_folder_is_trusted_only_when_the_user_says_so(root):  # noqa: F811
    told = root / ".recorded-acp-trusted"

    async def play(chats, chat, homes):
        item = await _asked_trust(chats, chat, root / "work")
        assert not told.exists(), "a new chat is not a yes"
        await chats.respond_approval(chat, item["itemId"], item["revision"], "leave")
        page = await _done(chats, chat)
        assert bodies(page)[-1] == {"kind": "status", "type": "text", "text": FOLDER["refused"], "tone": "error"}
        assert not told.exists()

        assert (await chats.send(chat, "GO now")).ok  # the next message asks again, and is said after a yes
        item = await _asked_trust(chats, chat, root / "work")
        await chats.respond_approval(chat, item["itemId"], item["revision"], "trust")
        assert shape(await _done(chats, chat, 2))[-1] == ("assistant", "Went.")
        assert told.read_text().split() == [str((root / "work").resolve())], "that one folder, once"
        other = await _new_chat(homes, "cursor", root / "work")
        assert not (await chats.history(other, 0))["items"], "the folder is trusted: nothing to ask"

    log = _talk(root, "cursor", {"trust": TRUST, "prompts": {"GO": [words("Went."), END]}}, play)
    assert [m["params"]["prompt"][0]["text"] for m in log if m.get("method") == "session/prompt"] == ["GO now"]


def test_a_look_at_the_list_asks_nothing_about_a_folder(root):  # noqa: F811
    """The list reads each row's chat for its ring. Only opening a chat is a reason to ask the user."""
    old = {"sessions": [{"sessionId": f"old-{n}", "cwd": "{cwd}", "title": f"Old {n}"} for n in range(3)]}

    async def play(chats, _none, homes):
        await _until(lambda: len(_chats(homes, "cursor")) == 3, 10, "the old chats")
        for chat in _chats(homes, "cursor"):
            with pytest.raises(OrcaCallError):
                await chats.chat_options_summary(chat)
        assert not any(session.get("activeTurn") for session in homes.connected("cursor").link.client.states.values())
        first, *others = _chats(homes, "cursor")
        # Opened, it asks, though its row and its message box are read at the same moment.
        await asyncio.gather(*(read(first) for read in (chats.chat_options_summary, chats.history, chats.chat_options, chats.chat_options_summary)),
                             return_exceptions=True)
        item = await _asked_trust(chats, first, root / "work")
        await chats.respond_approval(first, item["itemId"], item["revision"], "trust")
        await _put_away(chats, first)
        assert (await chats.chat_options_summary(others[0]))["sessionId"] == others[0], "and the folder's other rows are read"

    _talk(root, "cursor", {"trust": TRUST, "list": old}, play, own_chat=False)


def test_words_sent_while_the_question_about_the_folder_waits_are_said_after_a_yes(root):  # noqa: F811
    async def play(chats, chat, _homes):
        item = await _asked_trust(chats, chat, root / "work")
        assert (await chats.send(chat, "GO", queue=True)).ok
        await chats.respond_approval(chat, item["itemId"], item["revision"], "trust")
        assert shape(await _done(chats, chat)) == [("user", "GO"), ("assistant", "Went.")]

    _talk(root, "cursor", {"trust": TRUST, "prompts": {"GO": [words("Went."), END]}}, play)


def test_one_yes_is_enough_for_every_open_chat_of_a_folder(root):  # noqa: F811
    told = root / ".recorded-acp-trusted"
    (root / "other").mkdir()

    async def play(chats, first, homes):
        second = await _new_chat(homes, "cursor", root / "work")
        third = await _new_chat(homes, "cursor", root / "work")
        elsewhere = await _new_chat(homes, "cursor", root / "other")
        items = {chat: await _asked_trust(chats, chat, root / ("other" if chat == elsewhere else "work"))
                 for chat in (first, second, third, elsewhere)}
        await chats.respond_approval(third, items[third]["itemId"], items[third]["revision"], "leave")
        await _done(chats, third)
        assert (await chats.history(second, 0))["actionablePromptIds"], "a no is that chat's alone"
        assert (await chats.send(second, "GO", queue=True)).ok
        await chats.respond_approval(first, items[first]["itemId"], items[first]["revision"], "trust")
        assert not (await _put_away(chats, first))["items"], "nothing was asked of the agent: no row says it worked"
        page = await _done(chats, second)
        assert shape(page)[-1] == ("assistant", "Went.") and not page["actionablePromptIds"], "it goes on by itself"
        assert told.read_text().split() == [str((root / "work").resolve())], "said once, for that folder"
        assert (await chats.history(elsewhere, 0))["actionablePromptIds"], "another folder still waits for the user"

    _talk(root, "cursor", {"trust": TRUST, "prompts": {"GO": [words("Went."), END]}}, play)


def test_stopping_the_question_about_the_folder_trusts_nothing(root):  # noqa: F811
    async def play(chats, chat, _homes):
        await _asked_trust(chats, chat, root / "work")
        await chats.cancel(chat)
        page = await _done(chats, chat)
        assert page["items"][0]["body"]["state"] == "interrupted" and not page["actionablePromptIds"]

    log = _talk(root, "cursor", {"trust": TRUST}, play)
    assert not (root / ".recorded-acp-trusted").exists() and not any(m.get("method") == "session/cancel" for m in log)


def test_a_chat_without_a_message_that_its_app_forgot_starts_again_as_it_was(tmp_path):
    """Cursor keeps no chat before its first message: after a restart, the empty chat is still there to write in."""
    from fire_engine import acp_home
    from fire_engine.acp_client import AcpError

    class App:
        capabilities, steers, made = {"loadSession": True}, False, 0

        async def call(self, method, params, **_):
            if method == "session/load":
                raise AcpError("Invalid params", -32602)
            if method == "session/new":
                self.made += 1
                return {"sessionId": f"s{self.made}", "models": {"currentModelId": "one", "availableModels": [
                    {"modelId": name, "name": name} for name in ("one", "two")]}}
            return {}

    async def run():
        host = acp_home.AcpHost(token="t", server_info={}, profile={})
        home = acp_home.AcpHome(host, App(), "opencode", tmp_path / "sessions.json")
        home.add(chat := acp_home.Chat("a", "gone", tmp_path, "New chat", model="two"))
        home.save(chat)
        await home.load(chat)
        assert (chat.vendor_id, chat.model, chat.loaded) == ("s1", "two", True) and home.by_vendor == {("", "s1"): chat}
        assert json.loads((tmp_path / "sessions.json").read_text())["a"]["vendor"] == "s1"

        home.add(used := acp_home.Chat("b", "used", tmp_path, "Used"), turns=[
            {"id": "me-1", "message": {"text": "Hi"}, "responseParts": [], "state": "complete"}])
        home.save(used)
        with pytest.raises(AcpError):  # one with words in it is never quietly another chat
            await home.load(used)
        await home.show(used)  # opened, it shows what Fire kept
        assert not used.loaded and used.vendor_id == "used"

        home.add(failed := acp_home.Chat("c", "lost", tmp_path, "Failed"), turns=[
            {"id": "me-2", "message": {"text": "Hi"}, "responseParts": [], "state": "error"}])
        home.save(failed)
        await home.show(failed)  # nothing was ever answered in it: it can go on
        assert (failed.vendor_id, failed.loaded) == ("s2", True) and len(host.states[failed.channel]["turns"]) == 1

    asyncio.run(run())


@pytest.mark.parametrize(("home_id", "fails"), [("copilot", False), ("opencode", False), ("copilot", True)])
def test_what_waits_after_a_stop_or_a_failure_says_it_is_paused_and_goes_on_when_resumed(root, home_id, fails):  # noqa: F811
    prompts = {"SLOW": [words("One."), {"pause": 1.0 if fails else 30}, *([{"error": {"code": -32603, "message": "No network."}}] if fails else [END])],
               "next": [words("The next turn."), END], "last": [words("The last turn."), END]}

    async def play(chats, chat, _homes):
        assert (await chats.send(chat, "SLOW")).ok
        await _item(chats, chat, _said("One."), "the first words")
        for text in ("next", "last"):
            assert (await chats.send(chat, text, queue=True)).queued
        assert (await chats.history(chat, 0))["queuePause"] is None, "it goes on by itself while the turn runs"
        if not fails:
            await chats.cancel(chat)
        page = await _done(chats, chat)
        assert page["queuePause"] == {"reason": "failed" if fails else "stopped"}
        assert [card["content"] if "content" in card else card.get("text") for card in page["queuedMessages"]], "both still wait"
        await chats.queued_message(chat, "delete", page["queuedMessages"][1]["messageId"])
        assert (await chats.history(chat, 0))["queuePause"], "one less card is still paused"
        await chats.queued_message(chat, "resume", "")
        page = await _done(chats, chat, 2)
        assert not page["queuedMessages"] and page["queuePause"] is None and ("assistant", "The next turn.") in shape(page)

    _talk(root, home_id, {"prompts": prompts}, play)


def test_copilots_own_notices_of_what_the_chat_shows_are_not_part_of_its_reply(root):  # noqa: F811
    prompts = {"ADD": [words("I'll write it.", "m1"), call("t", "pending", "tool_call", kind="edit", title="Creating /w/a.md"),
                       words("Info: /w/a.md"), call("t", "completed"), words("Info: Disk is nearly full."), END]}

    async def play(chats, chat, _homes):
        assert (await chats.send(chat, "ADD")).ok
        said = [text for role, text in shape(await _done(chats, chat)) if role == "assistant"]
        assert said == ["I'll write it.", "Info: Disk is nearly full."]

    _talk(root, "copilot", {"prompts": prompts}, play)


@pytest.mark.parametrize("home_id", ["copilot", "opencode"])
def test_a_chat_that_finished_is_done_as_codexs_is_and_an_old_one_too(root, home_id):  # noqa: F811
    """What the "finished" notice and the fold of older chats go by. A chat nobody wrote in yet is idle."""
    from fire_engine.fire_notifications import home_event
    from fire_engine.homes.supervisor import split_chat_id, tree_state

    listed = {"sessions": [{"sessionId": "old", "title": "An old one", "cwd": "{cwd}", "updatedAt": "2026-12-01T00:00:00Z"}]}

    async def play(chats, chat, homes):
        sessions = homes.connected(home_id).link.sessions
        session = split_chat_id(chat)[1]
        old = await _until(lambda: next((s for s in sessions.values() if s["title"] == "An old one"), None), 10, "the old chat")
        assert tree_state(old) == ("done", None) and tree_state(sessions[session]) == ("idle", None)
        assert (await chats.send(chat, "SLOW")).ok
        working = await _until(lambda: tree_state(sessions[session])[0] == "working" and dict(sessions[session]), 10, "at work")
        await _done(chats, chat)
        done = await _until(lambda: tree_state(sessions[session])[0] == "done" and dict(sessions[session]), 10, "done")
        assert home_event(home_id, session, working, done, 1)["kind"] == "finished"
        assert (await chats.send(chat, "LONG")).ok
        working = await _until(lambda: tree_state(sessions[session])[0] == "working" and dict(sessions[session]), 10, "at work again")
        await chats.cancel(chat)
        await _done(chats, chat, 2)
        stopped = await _until(lambda: tree_state(sessions[session])[0] == "done" and dict(sessions[session]), 10, "stopped")
        assert home_event(home_id, session, working, stopped, 2) is None, "the user stopped it: nothing to tell them"

    prompts = {"SLOW": [words("One."), {"pause": 0.5}, END], "LONG": [words("Two."), {"pause": 30}, END]}
    _talk(root, home_id, {"list": listed, "prompts": prompts}, play)


def test_an_answered_question_leaves_the_row_that_says_what_was_asked(root):  # noqa: F811
    async def play(chats, chat, _homes):
        assert (await chats.send(chat, "ASK")).ok
        item = await _item(chats, chat, _asked("pending"), "the question")
        assert not any(body.get("name") == "AskUserQuestion" for body in bodies(await chats.history(chat, 0)))
        await chats.respond_question(chat, item["itemId"], item["revision"], [
            {"questionId": "q0", "optionIds": ["Red"]}, {"questionId": "q1", "optionIds": ["Milk"]},
            {"questionId": "q2", "optionIds": ["true"]}, {"questionId": "q3", "optionIds": [], "other": "5"}])
        [asked] = [body for body in bodies(await _done(chats, chat)) if body.get("name") == "AskUserQuestion"]
        assert asked["state"] == "completed"
        assert [q["question"] for q in json.loads(asked["input"])["questions"]][0] == "Which colour?"

    _talk(root, "opencode", {"prompts": ASKS}, play)


def test_an_old_gemini_chat_takes_a_message_and_shows_what_its_own_window_writes_after(root):  # noqa: F811
    ident, at = "0000000a-0000-4000-8000-000000000000", "2026-12-01T10:00:00.000Z"
    folder = root / ".gemini" / "tmp" / "work"
    (folder / "chats").mkdir(parents=True)
    (folder / ".project_root").write_text(str((root / "work").resolve()))
    (root / ".gemini" / "projects.json").write_text(json.dumps({"projects": {str((root / "work").resolve()): "work"}}))
    path = folder / "chats" / f"session-2026-12-01T10-00-{ident[:8]}.jsonl"

    def said(n, kind, text):
        return json.dumps({"id": f"{kind}{n}", "timestamp": at, "type": kind, "content": [{"text": text}]}) + "\n"

    path.write_text(json.dumps({"sessionId": ident, "projectHash": "h", "kind": "main", "startTime": at, "lastUpdated": at}) + "\n"
                    + said(1, "user", "Old words") + said(1, "gemini", "Old answer."))
    played = [words("Old words", "u1", "user_message_chunk"), words("[Thought: true]Old answer."),  # its replay, as 0.74.1 sends it
              words("[Function Response: run_shell_command]", "u2", "user_message_chunk"), {"result": {}}]

    async def play(chats, _chat, homes):
        link = homes.connected("gemini").link
        await _until(lambda: f"ahp-session:/native-{ident}" in link.sessions, 10, "the old chat")
        chat = f"gemini~native-{ident}"
        assert shape(await _done(chats, chat)) == [("user", "Old words"), ("assistant", "Old answer.")]
        assert (await chats.send(chat, "MORE")).ok, "it goes on here"
        page = await _done(chats, chat, 2)
        assert shape(page) == [("user", "Old words"), ("assistant", "Old answer."), ("user", "MORE"), ("assistant", "More.")]
        with path.open("a") as file:  # Fire's own turn, and one from the terminal
            file.write(said(2, "user", "MORE") + said(2, "gemini", "More.") + said(3, "user", "Elsewhere") + said(3, "gemini", "Also."))
        page = await _done(chats, chat, 3)
        assert shape(page)[-2:] == [("user", "Elsewhere"), ("assistant", "Also.")]
        assert (await chats.send(chat, "MORE")).ok, "and it is read again first"
        await _done(chats, chat, 4)

    log = _talk(root, "gemini", {"load": played, "prompts": {"MORE": [words("More."), END]}}, play, own_chat=False)
    assert [m["params"]["sessionId"] for m in log if m.get("method") in ("session/load", "session/prompt")] == [ident] * 4


@pytest.mark.parametrize("kept", [True, False])
def test_an_old_chat_shows_when_it_was_said_not_when_it_was_opened(root, kept):  # noqa: F811
    ident, times = "0000000b-0000-4000-8000-000000000000", ["2026-11-01T10:00:00.000Z", "2026-11-02T10:00:00.000Z"]
    if kept:  # Copilot's own record of the chat has each message's time
        folder = root / ".copilot" / "session-state" / ident
        folder.mkdir(parents=True)
        (folder / "events.jsonl").write_text("".join(json.dumps(
            {"type": "user.message", "timestamp": at, "data": {"content": "Words"}}) + "\n" for at in times))
    changed = "2026-12-01T00:00:00Z"
    listed = {"sessions": [{"sessionId": ident, "title": "An old one", "cwd": "{cwd}", "updatedAt": changed}]}
    load = [step for n in (1, 2) for step in (words(f"Words {n}", f"u{n}", "user_message_chunk"), words("Yes."))]

    async def play(chats, _chat, homes):
        link = homes.connected("copilot").link
        row = await _until(lambda: next((s for s in link.sessions.values() if s["title"] == "An old one"), None), 10, "the old chat")
        await _done(chats, f"copilot~{row['resource'].removeprefix('ahp-session:/')}", 2)
        turns = link.client.states[row["resource"].replace("ahp-session:", "ahp-chat:")]["turns"]
        assert [turn["startedAt"] for turn in turns] == (times if kept else [changed] * 2)

    _talk(root, "copilot", {"list": listed, "load": [*load, {"result": {}}]}, play, own_chat=False)


def test_a_file_the_user_attached_is_a_file_not_words_of_theirs(root):  # noqa: F811
    from saint_elmo_kit.attached import own_words, told_apart
    link = "file:///x/attachments/1/tide%20times.md"
    for told in (f"Look at this\n[Resource link: {link}]",  # Copilot 1.0.129, Gemini 0.74.1
                 f"Look at this @{link}\n--- Content from referenced context ---\nContent from @{link}:\n# Tide times"):
        words_, [file] = told_apart(told)
        assert (words_, file["label"], file["uri"], file["displayKind"]) == ("Look at this", "tide times.md", link, "document")
        assert acp_dialect.title_of(told) == "Look at this"
    assert own_words(f"[Resource link: {link}]") == "tide times.md", "a file alone names the chat"
    assert told_apart("What is file:// for?") == ("What is file:// for?", [])

    listed = {"sessions": [{"sessionId": "old", "title": f"Look at this\n[Resource link: {link}]", "cwd": "{cwd}"}]}
    load = [words("Look at this", "u1", "user_message_chunk"), words(f"\n[Resource link: {link}]", "u1", "user_message_chunk"),
            words("Seen."), {"result": {}}]

    async def play(chats, _chat, homes):
        sessions = homes.connected("copilot").link.sessions
        row = await _until(lambda: next((s for s in sessions.values() if s["title"] == "Look at this"), None), 10, "the old chat")
        page = await _done(chats, f"copilot~{row['resource'].removeprefix('ahp-session:/')}")
        said = next(body for body in bodies(page) if body.get("role") == "user")
        assert [block["type"] for block in said["blocks"]] == ["text", "file-ref"]
        assert (said["blocks"][0]["text"], said["blocks"][1]["name"]) == ("Look at this", "tide times.md")

    _talk(root, "copilot", {"list": listed, "load": load}, play, own_chat=False)


def test_fire_closed_in_the_middle_of_an_answer_keeps_the_message_the_words_so_far_and_the_queue(root):  # noqa: F811
    prompts = {"SLOW": [words("As far as it got."), {"pause": 30}, END], "next": [words("The next turn."), END]}
    kept = {}

    async def play(chats, chat, _homes):
        assert (await chats.send(chat, "SLOW")).ok
        await _item(chats, chat, _said("As far as it got."), "the first words")
        assert (await chats.send(chat, "next", queue=True)).queued
        kept["chat"] = chat

    _talk(root, "copilot", {"prompts": prompts}, play)

    async def again():
        opened = int(time.time() * 1000)
        homes = Homes(root, root / "engine-state", tick_s=0.05, library=Library(root))
        await homes.start()
        try:
            await _until(lambda: homes.connected("copilot"), 30, "copilot connected again")
            chats, chat = HomesChat(object(), homes), kept["chat"]
            page = await _done(chats, chat)
            assert shape(page)[:2] == [("user", "SLOW"), ("assistant", "As far as it got.")]
            turn = next(item["body"] for item in page["items"] if item["body"]["kind"] == "turn")
            assert (turn["state"], turn["outcome"]) == ("interrupted", "cancellation")
            assert len(page["queuedMessages"]) == 1 and page["queuePause"] == {"reason": "stopped"}, "nothing goes by itself"
            assert _listed(homes, "copilot", chat)["lastActiveAt"] < opened, "the list says when it was used, not when Fire opened"
            await chats.queued_message(chat, "resume", "")
            page = await _done(chats, chat, 2)
            assert ("assistant", "The next turn.") in shape(page) and not page["queuedMessages"]
        finally:
            await homes.close()

    asyncio.run(asyncio.wait_for(again(), 60))
