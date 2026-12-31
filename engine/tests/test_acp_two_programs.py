"""An app that became another program (a row's ``earlier``), and what its new program says in notifications of its own: words
that settle later, turns it runs by itself, sub-agents, retries, a changed list, a folder's trust before its first chat.

Grok Build is the app that has them all, so its row is played (fake_apps/recorded_acp.py); no code names it. What the real
one sends is in test_acp_recordings.py. No tokens, and no program of this machine: PATH and HOME are the test's.
"""
from __future__ import annotations

import asyncio
import json
import sys
from types import SimpleNamespace

import pytest

from fire_engine import acp_agents, acp_dialect, acp_home
from fire_engine.connections import Library
from fire_engine.homes.chat import HomesChat
from fire_engine.homes.supervisor import Homes
from fire_engine.orca_chat import OrcaCallError
from test_acp_bridge import END, _done, _listed, _new_chat, _program, _put_away, _talk, answers, bodies, shape, words
from test_agent_cards import _asked, _item, _said
from test_connections import FAKES, _chats, _shipped, _until, _with_env, root  # noqa: F401 - root is a fixture

APP = "cursor"
ROW = acp_agents.rows()[APP]
DIALECT, EARLIER = ROW["dialect"], acp_agents.earlier(ROW)
SAYS = {"--version": "grok 2.0.25 (0000000) [unified]\n"}
OWN = {name: {"asked": {"error": {"code": -32602, "message": "Invalid params"}}, "answers": []} for name in DIALECT["methods"].values()}
SETTLED = DIALECT["steerSettled"]


@pytest.fixture(autouse=True)
def _every_row(monkeypatch):
    monkeypatch.setenv("FIRE_ACP_TRY", "all")


def told(method, **params):
    return {"tell": method, "params": {"sessionId": "{session}", **params}}


def own(kind, **more):
    return told(DIALECT["ownUpdates"][0], update={"sessionUpdate": kind, **more})


def runs(prompt):
    return told(DIALECT["ownTurns"]["method"], entries=[], runningPromptId=prompt)


def settled(state):
    return told(SETTLED["method"], interjectionId="{interjectionId}", state=state)


def play(root, script, scenario, **more):  # noqa: F811
    return _talk(root, APP, {"says": SAYS, "own": OWN, **script}, scenario, **more)


async def _steer(chats, chat):
    """A turn that runs, and words added to it."""
    assert (await chats.send(chat, "GO")).ok
    await _item(chats, chat, _said("Working"), "the reply")
    receipt = await chats.send(chat, "Also this")
    assert receipt.ok and not receipt.queued


# ── words added to a running turn, in two steps ────────────────────────────────────────────────────────────────


def test_added_words_show_where_the_app_read_them(root):  # noqa: F811
    async def scenario(chats, chat, _homes):
        await _steer(chats, chat)
        assert shape(await _done(chats, chat)) == [("user", "GO"), ("assistant", "Working"), ("user", "Also this"), ("assistant", "With that too.")]

    log = play(root, {"prompts": {"GO": [words("Working"), {"wait": DIALECT["methods"]["steer"], "reply": {"result": "queued"}},
                                         {"pause": 0.2}, settled(SETTLED["read"]), words("With that too."), END]}}, scenario)
    [sent] = [m["params"] for m in log if m.get("method") == DIALECT["methods"]["steer"] and m["params"]]
    assert sent["text"] == "Also this" and sent["interjectionId"]
    assert [m["params"]["prompt"][0]["text"] for m in log if m.get("method") == "session/prompt"] == ["GO"], "and never said twice"


def test_added_words_the_app_keeps_for_its_next_turn_are_that_turn(root):  # noqa: F811
    """The app says them itself, right after the turn: Fire shows the turn and sends nothing."""
    async def scenario(chats, chat, _homes):
        await _steer(chats, chat)
        assert shape(await _done(chats, chat, 2)) == [("user", "GO"), ("assistant", "Working"), ("user", "Also this"), ("assistant", "Now that.")]

    log = play(root, {"prompts": {"GO": [
        words("Working"), {"wait": DIALECT["methods"]["steer"], "reply": {"result": "queued"}}, settled(SETTLED["next"]), END,
        # the player answers with the first result; what follows is the app's own turn
        ]}, "after": {"GO": [{"pause": 0.3}, runs("p2"), words("Now that."), own("turn_completed", stop_reason="end_turn")]}}, scenario)
    assert [m["params"]["prompt"][0]["text"] for m in log if m.get("method") == "session/prompt"] == ["GO"]


def test_added_words_the_app_refuses_wait_their_turn(root):  # noqa: F811
    async def scenario(chats, chat, _homes):
        await _steer(chats, chat)
        assert shape(await _done(chats, chat, 2)) == [("user", "GO"), ("assistant", "Working"), ("user", "Also this"), ("assistant", "Heard Also")]

    log = play(root, {"prompts": {"GO": [words("Working"), {"wait": DIALECT["methods"]["steer"], "reply": {"result": "queued"}},
                                         settled("dropped"), {"pause": 0.2}, END]}}, scenario)
    assert [m["params"]["prompt"][0]["text"] for m in log if m.get("method") == "session/prompt"] == ["GO", "Also this"]


# ── what the app does by itself ────────────────────────────────────────────────────────────────────────────────


def test_a_turn_the_app_begins_itself_is_a_turn(root):  # noqa: F811
    async def scenario(chats, chat, _homes):
        assert (await chats.send(chat, "GO")).ok
        page = await _done(chats, chat, 2)
        assert shape(page)[:2] == [("user", "GO"), ("assistant", "Went.")] and shape(page)[-1] == ("assistant", "The build is done.")
        assert (await chats.send(chat, "AGAIN")).ok, "and the chat goes on"
        assert shape(await _done(chats, chat, 3))[-1] == ("assistant", "Heard AGAIN")

    play(root, {"prompts": {"GO": [words("Went."), END]},
                "after": {"GO": [{"pause": 0.3}, runs("p2"), words("The build is done."), own("turn_completed", stop_reason="end_turn")]}}, scenario)


def test_the_goal_is_the_apps_and_is_paused_by_its_own_call_and_cleared_by_its_command(root):  # noqa: F811
    """It says its goal again and again as it works: a row for each change, in its words. One it reached is no goal any more."""
    spec, methods = DIALECT["goal"], DIALECT["methods"]
    said = lambda status, ended=None: told(spec["notice"], goal=status and {"objective": "Count", "status": status}, ended=ended)  # noqa: E731
    calls = {**OWN, methods["goalPause"]: {**OWN[methods["goalPause"]], "answers": [{"params": {"sessionId": "{session}"}, "result": {"changed": True}}]}}

    async def scenario(chats, chat, _homes):
        assert await chats.goal(chat) == {"current": None}
        assert (await chats.send(chat, "GO")).ok
        rows = [body for body in bodies(await _done(chats, chat)) if "threadGoal" in body]
        assert [(row["text"], row["threadGoal"]) for row in rows] == [
            ("Goal: Count", {"state": "set", "goal": {"objective": "Count", "status": "active"}}),
            ("Goal paused: Count", {"state": "set", "goal": {"objective": "Count", "status": "paused"}})]
        assert (await chats.goal(chat))["current"]["status"] == "paused"
        await chats.change_goal(chat, {"kind": "status", "status": "paused"})
        await chats.change_goal(chat, {"kind": "clear"})
        page = await _done(chats, chat, 2)
        assert shape(page)[-1] == ("assistant", "Cleared.") and await chats.goal(chat) == {"current": None}
        assert (await chats.send(chat, "REACH")).ok
        rows = [body for body in bodies(await _done(chats, chat, 3)) if "threadGoal" in body]
        assert (rows[-1]["text"], rows[-1]["threadGoal"]) == ("Goal complete: Count", {"state": "cleared"})
        assert await chats.goal(chat) == {"current": None}

    log = play(root, {"session": "chat-1", "own": calls, "prompts": {
        "GO": [said("active"), said("active"), words("One."), said("active"), said("paused"), END],
        "/goal": [said(None), words("Cleared."), END],
        "REACH": [said("active"), words("All."), said(None, {"objective": "Count", spec["end"]: "complete"}), END]}}, scenario)
    assert len([m for m in log if m.get("method") == methods["goalPause"] and m["params"]]) == 1
    assert [m["params"]["prompt"][0]["text"] for m in log if m.get("method") == "session/prompt"] == ["GO", "/goal clear", "REACH"]


def test_a_sub_agent_told_by_notices_has_its_own_chat(root):  # noqa: F811
    async def scenario(chats, chat, homes):
        assert (await chats.send(chat, "GO")).ok
        await _done(chats, chat)
        meta = homes.connected(APP).link.sessions["ahp-session:/" + chat.partition("~")[2]]["_meta"]
        [work] = meta["saint-elmo/childWork"].values()
        assert (work["title"], work["state"]) == ("Count the notes", "done")
        helper = f"{APP}~" + work["chat"].removeprefix("ahp-session:/")
        assert shape(await chats.history(helper, 0)) == [("user", "Count them"), ("assistant", "Three.")]
        assert await chats.read_only_reason(helper)
        assert ("assistant", "Three.") not in shape(await chats.history(chat, 0)), "its words are in its own chat"
        assert _listed(homes, APP, helper)["title"] == "Count the notes"

    helper = "helper-1"
    play(root, {"prompts": {"GO": [
        own("subagent_spawned", child_session_id=helper, description="Count the notes"),
        {**words("Count them", kind="user_message_chunk"), "of": helper}, {**words("Three."), "of": helper},
        own("subagent_finished", child_session_id=helper, status="completed"), words("All counted."), END]}}, scenario)


def test_tries_that_fail_are_told_while_they_happen(root):  # noqa: F811
    async def scenario(chats, chat, _homes):
        assert (await chats.send(chat, "GO")).ok
        row = await _item(chats, chat, lambda body: (body.get("failure") or {}).get("kind") == "providerRetrying", "the notice")
        failure = row["body"]["failure"]
        assert failure["detail"]["text"] == "The model is busy." and failure["retry"]["attempt"] == 2
        page = await _done(chats, chat)
        assert shape(page)[-1] == ("assistant", "Went.") and "The model is busy." not in json.dumps(bodies(page)), "over, it is gone"

    play(root, {"prompts": {"GO": [own("retry_state", reason="The model is busy.", attempt=2, max_retries=5), {"pause": 1.5},
                                   words("Went."), END]}}, scenario)


#: What the real one sends for a tool server's form, but for its ids (2.0.25; it reads accept, decline and cancel).
A_SERVERS_FORM = {"sessionId": "{session}", "toolCallId": "mcp-elicit-1", "serverName": "asks", "message": "Two questions about the notes",
                  "mode": "form", "requestedSchema": {"type": "object", "required": ["delivery"], "properties": {
                      "delivery": {"type": "string", "title": "Delivery", "enum": ["Summary", "Transcript"]},
                      "heading": {"type": "string", "title": "Heading"}}}}


def test_a_tool_servers_form_is_a_question(root):  # noqa: F811
    async def scenario(chats, chat, _homes):
        assert (await chats.send(chat, "ASK")).ok
        item = await _item(chats, chat, _asked("pending"), "the question")
        assert [q["header"] for q in item["body"]["questions"]] == ["Delivery", "Heading"]
        assert await chats.respond_question(chat, item["itemId"], item["revision"], [
            {"questionId": "delivery", "optionIds": ["Summary"]}, {"questionId": "heading", "optionIds": [], "other": "Week"}]) == {"ok": True}
        await _done(chats, chat)

    log = play(root, {"prompts": {"ASK": [{"ask": "_x.ai/mcp/elicit", "params": A_SERVERS_FORM}, words("Noted."), END]}}, scenario)
    assert {"outcome": "accept", "content": {"delivery": "Summary", "heading": "Week"}} in answers(log)


@pytest.mark.parametrize("error", [
    {"code": -32603, "message": "Internal error", "data": {"message": "API error (status 402 Payment Required): Upgrade your plan to continue", "http_status": 402}},
    {"code": -32003, "message": "Rate limited", "data": "API error (status 429 Too Many Requests): Upgrade your plan to continue"}], ids=["a plan", "a limit"])
def test_a_refused_plan_is_the_turns_failure_in_the_apps_words(root, error):  # noqa: F811
    async def scenario(chats, chat, _homes):
        assert (await chats.send(chat, "GO")).ok
        assert bodies(await _done(chats, chat))[-1] == {"kind": "status", "type": "text", "text": "Upgrade your plan to continue. Or pick another model.", "tone": "error"}

    play(root, {"prompts": {"GO": [{"error": error}]}}, scenario)


def test_a_servers_form_with_nothing_to_fill_in_is_a_yes_or_a_no(root):  # noqa: F811
    async def scenario(chats, chat, _homes):
        for turn, (picked, body) in enumerate((("accept", None), ("decline", None), (None, None)), 1):
            assert (await chats.send(chat, "ASK")).ok
            item = await _item(chats, chat, _asked("pending"), "the question")
            [question] = item["body"]["questions"]
            assert question["question"] == "Delete all the notes?" and [o["label"] for o in question["options"]] == ["Yes", "No"]
            await chats.respond_question(chat, item["itemId"], item["revision"], picked and [{"questionId": question["id"], "optionIds": [picked]}])
            await _done(chats, chat, turn)

    form = {"sessionId": "{session}", "serverName": "notes", "mode": "form", "message": "Delete all the notes?", "requestedSchema": {"type": "object", "properties": {}}}
    log = play(root, {"prompts": {"ASK": [{"ask": "_x.ai/mcp/elicit", "params": form}, END]}}, scenario)
    assert [a for a in answers(log) if "outcome" in a] == [{"outcome": "accept", "content": {}}, {"outcome": "decline"}, {"outcome": "cancel"}]


LINK = {"mode": "url", "message": "Sign in to Notes", "url": "https://notes.example/sign-in", "elicitationId": "e1"}
ASKS_PAGE = {"ask": "_x.ai/mcp/elicit", "params": {"sessionId": "{session}", "serverName": "notes", **LINK}}
FINISHED = {"tell": DIALECT["pageFinished"], "params": {"elicitationId": "e1", "serverName": "notes"}}
#: Pages only this computer can finish: served here, or a sign-in that comes back here.
HERE = ("http://localhost:4100/sign-in", "http://127.0.0.1:4100/", "http://[::1]:4100/",
        "https://notes.example/authorize?client_id=a&redirect_uri=http%3A%2F%2Flocalhost%3A4100%2Fcallback",
        "https://notes.example/authorize?redirect_uri=http://127.0.0.1:4100/callback")


def _page(state):
    return lambda body: body["kind"] == "approval" and (body.get("subject") or {}).get("kind") == "url" and body["resolution"]["state"] == state


@pytest.fixture
def opened(monkeypatch):
    """What the engine would open on this computer; nothing is."""
    links = []

    async def opens(link):
        links.append(link)
    monkeypatch.setattr(acp_home, "open_link", opens)
    return links


def test_a_servers_page_is_the_card_orca_has_for_one(root, opened):  # noqa: F811
    """The page opens it where the user presses; the engine opens nothing on this computer."""
    async def scenario(chats, chat, _homes):
        for turn, picked in enumerate(("decline", "open", None), 1):
            assert (await chats.send(chat, "ASK")).ok
            item = await _item(chats, chat, _page("pending"), "the card")
            body = item["body"]
            assert (body["title"], body["description"], body["subject"]) == ("Open this page?", LINK["message"], {"kind": "url", "url": LINK["url"]})
            assert [(o["id"], o["label"], o["kind"]) for o in body["options"]] == [("open", "Open", "approve"), ("decline", "Deny", "deny")]
            with pytest.raises(OrcaCallError):
                await chats.respond_approval(chat, item["itemId"], item["revision"], "always")
            if picked:
                await chats.respond_approval(chat, item["itemId"], item["revision"], picked)
            else:
                assert await chats.respond_question(chat, item["itemId"], item["revision"], None) == {"cancelled": True}
            rows = await _done(chats, chat, turn)
            assert not [b for b in bodies(rows) if b.get("name") == "AskUserQuestion"], "Orca leaves no such row for a page"

    log = play(root, {"prompts": {"ASK": [ASKS_PAGE, END]}}, scenario)
    assert [a for a in answers(log) if "outcome" in a] == [{"outcome": "decline"}, {"outcome": "accept"}, {"outcome": "cancel"}]
    assert not opened


@pytest.mark.parametrize("tells", [DIALECT["pageFinished"], acp_dialect.PAGE_FINISHED])
def test_a_page_the_user_is_through_with_says_so(root, opened, tells):  # noqa: F811
    async def scenario(chats, chat, _homes):
        assert (await chats.send(chat, "ASK")).ok
        item = await _item(chats, chat, _page("pending"), "the card")
        await chats.respond_approval(chat, item["itemId"], item["revision"], "open")
        done = await _item(chats, chat, lambda body: _page("resolved")(body) and "completedAt" in body["subject"], "the app's word that it is finished")
        assert done["itemId"] == item["itemId"] and done["body"]["resolution"]["selectedOptionId"] == "open"
        await _done(chats, chat)

    play(root, {"prompts": {"ASK": [ASKS_PAGE, {"pause": 0.2}, {**FINISHED, "tell": tells}, END]}}, scenario)


def test_a_page_finished_after_its_turn_still_says_so_and_fire_keeps_it(root, opened):  # noqa: F811
    done, kept = lambda body: _page("resolved")(body) and "completedAt" in body["subject"], {}

    async def scenario(chats, chat, _homes):
        assert (await chats.send(chat, "ASK")).ok
        item = await _item(chats, chat, _page("pending"), "the card")
        await chats.respond_approval(chat, item["itemId"], item["revision"], "open")
        await _done(chats, chat)
        kept.update(chat=chat, body=(await _item(chats, chat, done, "the app's word, late"))["body"])

    play(root, {"prompts": {"ASK": [ASKS_PAGE, END]}, "after": {"ASK": [{"pause": 0.3}, FINISHED]}}, scenario)

    async def again():
        homes = Homes(root, root / "engine-state", tick_s=0.05, library=Library(root))
        await homes.start()
        try:
            await _until(lambda: homes.connected(APP), 30, "connected again")
            assert (await _item(HomesChat(object(), homes), kept["chat"], done, "the finished page"))["body"] == kept["body"]
        finally:
            await homes.close()

    asyncio.run(asyncio.wait_for(again(), 60))


def test_a_page_the_app_never_tells_of_says_nothing(root, opened):  # noqa: F811
    async def scenario(chats, chat, _homes):
        assert (await chats.send(chat, "ASK")).ok
        item = await _item(chats, chat, _page("pending"), "the card")
        await chats.respond_approval(chat, item["itemId"], item["revision"], "open")
        rows = await _done(chats, chat)
        [body] = [b for b in bodies(rows) if b["kind"] == "approval"]
        assert "completedAt" not in body["subject"]

    another = {**FINISHED, "params": {"elicitationId": "e2"}}
    play(root, {"prompts": {"ASK": [ASKS_PAGE, another, {"tell": FINISHED["tell"], "params": {}}, END]}}, scenario)


@pytest.mark.parametrize("url", HERE)
def test_a_page_only_this_computer_can_finish_stays_a_question_and_opens_here(opened, url):
    read = acp_dialect.question_reader("_x.ai/mcp/elicit", DIALECT)
    asked = read({**LINK, "url": url}, DIALECT)
    [question] = asked.request["questions"]
    assert asked.link == url and [(o["label"], o.get("description")) for o in question["options"]] == [("Open", url), ("Deny", None)]

    async def run():
        chat, told = SimpleNamespace(questions={}, pages={}), []
        home = SimpleNamespace(emit=lambda *_args, **more: told.append(more["request"]), close_question=lambda chat, ident: chat.questions.pop(ident), agent=APP)
        waiting = asyncio.ensure_future(acp_home.AcpHome.ask(home, chat, "t1", asked))
        await asyncio.sleep(0)
        assert not opened, "only the user's yes opens it"
        chat.questions[told[0]["id"]].set_result({"response": "accept", "answers": {"answer": {"value": {"kind": "selected", "value": "accept"}}}})
        return await waiting

    assert asyncio.run(run()) == {"outcome": "accept"} and opened == [url]


def test_only_a_web_page_is_asked_for():
    read = acp_dialect.question_reader("_x.ai/mcp/elicit", DIALECT)
    assert read({**LINK, "url": "file:///etc/passwd"}, DIALECT) is None
    for elsewhere in (LINK["url"], "https://notes.example/authorize?redirect_uri=https%3A%2F%2Fnotes.example%2Fback", "https://localhost.example/"):
        assert read({**LINK, "url": elsewhere}, DIALECT).request == {"url": elsewhere, "message": LINK["message"]}


def test_questions_with_several_choices_and_the_users_own_words(root):  # noqa: F811
    async def scenario(chats, chat, _homes):
        assert (await chats.send(chat, "ASK")).ok
        item = await _item(chats, chat, _asked("pending"), "the question")
        parts, heading = item["body"]["questions"]
        assert parts["multiSelect"] and not heading.get("multiSelect") and [o["label"] for o in parts["options"]] == ["Alpha", "Beta"]
        await chats.respond_question(chat, item["itemId"], item["revision"], [
            {"questionId": parts["id"], "optionIds": [o["id"] for o in parts["options"]], "other": "and Gamma"},
            {"questionId": heading["id"], "optionIds": [], "other": "Week"}])
        await _done(chats, chat)

    asked = [{"question": "Which parts?", "id": "p", "multiSelect": True, "options": [{"label": "Alpha", "description": "", "id": "a"}, {"label": "Beta", "description": "", "id": "b"}]},
             {"question": "Which heading?", "id": "h", "multiSelect": False, "options": [{"label": "Notes", "description": "", "id": "n"}, {"label": "Diary", "description": "", "id": "d"}]}]
    log = play(root, {"prompts": {"ASK": [{"ask": "_x.ai/ask_user_question", "params": {"sessionId": "{session}", "toolCallId": "q", "questions": asked, "mode": "plan"}}, END]}}, scenario)
    assert {"outcome": "accepted", "answers": {"Which parts?": ["Alpha", "Beta"], "Which heading?": "Other"},
            "annotations": {"Which parts?": {"notes": "and Gamma"}, "Which heading?": {"notes": "Week"}}} in answers(log)


# ── a plan the app waits with ─────────────────────────────────────────────────────────────────────────────────

PLANS = DIALECT["planApproval"]


def a_plan(text="---\nname: Beds\ntodos:\n  - id: a\n    content: \"Dig: deep\"\n---\n\n# Beds\n\n1. Dig.\n"):
    return [{"update": {"sessionUpdate": "tool_call", "toolCallId": "p1", "title": "CreatePlan"}},
            {"ask": PLANS["method"], "params": {"sessionId": "{session}", "toolCallId": "p1", PLANS["plan"]: text}}, words("Heard."), END]


async def _the_plan(chats, chat):
    return await _item(chats, chat, lambda body: body["kind"] == "approval" and body["resolution"]["state"] == "pending", "the plan")


def _plan_told(root, answer, text=None):  # noqa: F811
    """What the app is told once ``answer(chats, chat, card)`` has answered its plan."""
    async def scenario(chats, chat, _homes):
        assert (await chats.send(chat, "PLAN")).ok
        await answer(chats, chat, await _the_plan(chats, chat))
        page = await _done(chats, chat)
        assert not page["actionablePromptIds"], "nothing waits any more"

    log = play(root, {"prompts": {"PLAN": a_plan(*text or ())}}, scenario)
    [told] = [a for a in answers(log) if "outcome" in a]
    return told


def test_a_plan_is_read_and_approved_on_the_approval_form(root):  # noqa: F811
    async def answer(chats, chat, card):
        assert card["body"]["title"] == PLANS["title"] and card["body"]["detail"] == "# Beds\n\n1. Dig.\n\n- [ ] Dig: deep"
        assert card["body"]["subject"] == {"kind": "plan", "text": card["body"]["detail"]}, "drawn as an answer is, as Orca's journal names a plan"
        assert [o["label"] for o in card["body"]["options"]] == ["Allow", PLANS["change"]["name"], PLANS["quit"]["name"]]
        await chats.respond_approval(chat, card["itemId"], card["revision"], "approve")

    assert _plan_told(root, answer) == PLANS["approve"]["answer"]


def test_a_no_to_a_plan_carries_the_users_own_words(root):  # noqa: F811
    async def answer(chats, chat, card):
        assert card["body"]["declineFeedback"] is True, "the card has the line for them, as Orca's journal says it"
        assert [(o["id"], o.get("intent"), o.get("words")) for o in card["body"]["options"]] == [
            ("approve", None, None), ("change", "reject_once", "wanted"), ("quit", None, None)]
        await chats.respond_approval(chat, card["itemId"], card["revision"], "change", words=" Dig less ")

    assert _plan_told(root, answer) == {**PLANS["change"]["answer"], PLANS["words"]: "Dig less"}


def test_a_no_without_words_is_still_a_no(root):  # noqa: F811
    async def answer(chats, chat, card):  # a spoken one
        await chats.respond_approval(chat, card["itemId"], card["revision"], "change")

    assert _plan_told(root, answer) == PLANS["change"]["answer"], "and no second card asks for them"


def test_a_plan_is_given_up(root):  # noqa: F811
    async def answer(chats, chat, card):
        await chats.respond_approval(chat, card["itemId"], card["revision"], "quit", words="Dig less")

    assert _plan_told(root, answer) == PLANS["quit"]["answer"], "words go with the one choice marked for them"


def test_a_stop_while_a_plan_waits_approves_nothing(root):  # noqa: F811
    async def answer(chats, chat, _card):
        await chats.cancel(chat)

    assert _plan_told(root, answer) == PLANS["change"]["answer"]


@pytest.mark.parametrize("way", ["approve", "change"])
def test_leaving_plan_mode_without_a_plan_is_a_yes_or_a_no(root, way):  # noqa: F811
    async def answer(chats, chat, card):
        assert card["body"]["title"] == "Stop planning?" and not card["body"].get("detail")
        assert [o["label"] for o in card["body"]["options"]] == ["Allow", "Deny"] and "declineFeedback" not in card["body"]
        await chats.respond_approval(chat, card["itemId"], card["revision"], way)

    assert _plan_told(root, answer, text=(None,)) == PLANS[way]["answer"]


def test_a_restart_while_a_plan_waits_ends_that_turn(root):  # noqa: F811
    """The app plays the turn back as cut short and asks nothing again; the chat goes on."""
    path, log, folder = root / "script.json", root / "heard.jsonl", root / "work"
    folder.mkdir()
    path.write_text(json.dumps({"initialize": {"protocolVersion": 1, "agentCapabilities": {"loadSession": True, "sessionCapabilities": {"list": {}}}},
                                "launch": acp_agents.launch_args(APP), "says": SAYS, "own": OWN, "prompts": {"PLAN": a_plan()}}))
    library = Library(root, shipped=_shipped(APP, _program(root, APP, "recorded_acp.py")))

    async def run(chat, scenario):
        homes = Homes(root, root / "engine-state", tick_s=0.05, library=library)
        await homes.start()
        try:
            if chat is None:
                assert library.connect(APP)[0] == 200
                _with_env(root, APP, HOME=str(root), RECORDED_ACP=str(path), RECORDED_ACP_LOG=str(log), RECORDED_ACP_CWD=str(folder))
            await _until(lambda: homes.connected(APP), 30, "connected")
            chat = chat or await _new_chat(homes, APP, folder)
            await scenario(HomesChat(object(), homes), chat)
            return chat
        finally:
            await homes.close()

    async def before(chats, chat):
        assert (await chats.send(chat, "PLAN")).ok
        await _the_plan(chats, chat)

    async def after(chats, chat):
        page = await chats.history(chat, 0)
        assert not page["working"] and not page["actionablePromptIds"], "nothing waits for an answer nobody would hear"
        assert [i["body"]["state"] for i in page["items"] if i["body"]["kind"] == "turn"] == ["interrupted"], page["items"]
        assert (await chats.send(chat, "AGAIN")).ok
        assert shape(await _done(chats, chat, 2))[-1] == ("assistant", "Heard AGAIN")

    chat = asyncio.run(asyncio.wait_for(run(None, before), 60))
    asyncio.run(asyncio.wait_for(run(chat, after), 60))


def test_the_context_is_asked_for_after_a_turn(root):  # noqa: F811
    info = {**OWN, DIALECT["methods"]["context"]: {"asked": OWN[DIALECT["methods"]["context"]]["asked"], "answers": [
        {"params": {"sessionId": "{session}"}, "result": {"result": {"context": {"used": 1200, "total": 128000}}}}]}}

    async def scenario(chats, chat, _homes):
        assert (await chats.send(chat, "GO")).ok
        await _done(chats, chat)

        async def ring():
            return (await chats.chat_options(chat)).get("contextUsage")
        for _ in range(50):
            if found := await ring():
                break
            await asyncio.sleep(0.1)
        assert "1200" in json.dumps(found) and "128000" in json.dumps(found)

    play(root, {"session": "chat-1", "own": info, "prompts": {"GO": [words("Went."), END]}}, scenario)


def test_a_changed_list_is_read_at_once(root):  # noqa: F811
    async def scenario(chats, chat, homes):
        before = len(heard(root, "session/list"))
        assert (await chats.send(chat, "GO")).ok
        await _done(chats, chat)
        await _until(lambda: len(heard(root, "session/list")) > before, 10, "the list, read again")

    play(root, {"list": {"sessions": []}, "prompts": {"GO": [told(DIALECT["listNotice"], upserted=[], removed=[]), words("Went."), END]}}, scenario)


def heard(root, method):  # noqa: F811
    return [m for m in map(json.loads, (root / "heard.jsonl").read_text().splitlines()) if m.get("method") == method]


def test_a_new_chat_does_not_begin_on_what_another_chat_was_set_to(root):  # noqa: F811
    """The app starts its next chat on the last one's model. Fire's own choice for new chats is the app's default."""
    def models(current):
        return [{"result": {"sessionId": "{session}", "configOptions": [{
            "id": "model", "name": "Model", "category": "model", "type": "select", "currentValue": current,
            "options": [{"value": name, "name": name.title()} for name in ("one", "two")]}]}}]

    async def scenario(chats, chat, homes):
        await chats.set_chat_option(chat, "model", "two")
        script = json.loads((root / "script.json").read_text())
        assert script["new"] == models("one"), "the player says the same again; what counts is what Fire sets"
        assert (await chats.chat_options(chat))["model"] == "two"
        other = await _new_chat(homes, APP, root / "work")
        assert (await chats.chat_options(other))["model"] == "one"
        assert (await chats.chat_options(chat))["model"] == "two"

    play(root, {"new": models("one"), "options": {f"model={name}": models(name)[0]["result"] for name in ("one", "two")}}, scenario)


# ── a folder that isn't trusted ────────────────────────────────────────────────────────────────────────────────

TRUST = DIALECT["folderTrust"]


def _trust(root, answer, *, brings=True, trusted=False):  # noqa: F811
    """What the user is asked in a folder, and how the app was started."""
    (root / "work").mkdir()
    if brings:
        (root / "work" / "AGENTS.md").write_text("Water the plants.\n")
    seen = {}

    async def scenario(chats, chat, _homes):
        if answer:
            item = await _item(chats, chat, lambda body: body["kind"] == "approval" and body["resolution"]["state"] == "pending", "the question")
            seen.update(title=item["body"]["title"], labels=[option["label"] for option in item["body"]["options"]])
            await chats.respond_approval(chat, item["itemId"], item["revision"], answer)
            assert not (await _put_away(chats, chat))["items"], "nothing was asked of the agent: no row says it worked"
        assert (await chats.send(chat, "GO")).ok
        assert shape(await _done(chats, chat)) == [("user", "GO"), ("assistant", "Went.")]

    says = {**SAYS, " ".join(TRUST["check"]): json.dumps({TRUST["trusted"]: trusted})}
    # started with the row's words for a yes, the player only notes the folder (``trust``); it refuses no chat of an untrusted one
    play(root, {"says": says, "trust": {"launch": TRUST["launch"], "error": None, "says": {" ".join(TRUST["check"]): json.dumps({TRUST["trusted"]: True})}}, "prompts": {"GO": [words("Went."), END]}}, scenario)
    yes = root / ".recorded-acp-trusted"
    return seen, yes.read_text().split() if yes.exists() else []


def test_a_folder_that_brings_something_is_asked_about_before_its_first_chat(root):  # noqa: F811
    seen, trusted = _trust(root, "trust")
    assert seen == {"title": TRUST["title"], "labels": [TRUST["yes"], TRUST["no"]]}
    assert trusted == [str((root / "work").resolve())]


def test_a_no_leaves_the_folder_as_it_is_and_the_chat_goes_on(root):  # noqa: F811
    assert _trust(root, "leave")[1] == []


@pytest.mark.parametrize("folder", [{"brings": False}, {"trusted": True}], ids=["nothing in it", "trusted"])
def test_nothing_is_asked_about_a_folder_that_needs_no_trust(root, folder):  # noqa: F811
    assert _trust(root, None, **folder) == ({}, [])


# ── both programs here ─────────────────────────────────────────────────────────────────────────────────────────


def _both(root):  # noqa: F811
    """The present program and the one the app was before, each with a script and an old chat of its own."""
    (root / "bin").mkdir(exist_ok=True)
    (root / "work").mkdir(exist_ok=True)
    start = {"protocolVersion": 1, "agentCapabilities": {"loadSession": True, "sessionCapabilities": {"list": {}}}}
    programs = {}
    for name, says in ((ROW["programs"][0], SAYS), (EARLIER["programs"][0], {})):
        script = {"initialize": start, "launch": ROW["launch"], "says": says, "own": OWN if says else {},
                  "new": [{"result": {"sessionId": f"{name}-new"}}],
                  "list": {"sessions": [{"sessionId": f"{name}-old", "cwd": str(root / "work"), "title": f"Old in {name}"}]},
                  "prompts": {"WHO": [words(f"This is {name}."), END]}}
        (root / f"{name}.json").write_text(json.dumps(script))
        path = root / "bin" / name
        path.write_text(f"#!/bin/sh\nexport RECORDED_ACP={root}/{name}.json RECORDED_ACP_LOG={root}/{name}.jsonl RECORDED_ACP_CWD={root}/work\n"
                        f'exec {sys.executable} {FAKES / "recorded_acp.py"} "$@"\n')
        path.chmod(0o700)
        programs[name] = str(path)
    return programs


def _connect(root, program, scenario, *, other="1"):  # noqa: F811
    library = Library(root, shipped=_shipped(APP, program))

    async def run():
        homes = Homes(root, root / "engine-state", tick_s=0.05, library=library)
        await homes.start()
        try:
            if not (root / "homes" / f"{APP}.json").exists():
                assert library.connect(APP)[0] == 200
            _with_env(root, APP, HOME=str(root), PATH=f"{root / 'bin'}:/usr/bin:/bin", SHELL="/bin/sh", FIRE_OTHER_PROGRAM=other,
                      **{ROW["programEnv"]: program})
            await _until(lambda: homes.connected(APP), 30, "connected")
            await scenario(HomesChat(object(), homes), homes)
        finally:
            await homes.close()

    asyncio.run(asyncio.wait_for(run(), 60))


async def _who(chats, chat):
    before = sum(item["body"]["kind"] == "turn" for item in (await chats.history(chat, 0))["items"])
    assert (await chats.send(chat, "WHO")).ok
    return shape(await _done(chats, chat, before + 1))[-1][1]


def test_each_chat_goes_on_in_the_program_it_began_in(root):  # noqa: F811
    programs, kept = _both(root), {}
    new, old = (programs[row["programs"][0]] for row in (ROW, EARLIER))

    async def before(chats, homes):
        """An install of a Fire that knew only the earlier program."""
        kept["chat"] = await _new_chat(homes, APP, root / "work")
        assert await _who(chats, kept["chat"]) == "This is cursor-agent."

    async def after(chats, homes):
        await _until(lambda: len(_chats(homes, APP)) == 3, 15, "both programs' chats")
        named = {_listed(homes, APP, chat)["title"]: chat for chat in _chats(homes, APP)}
        assert {"Old in grok", "Old in cursor-agent"} <= set(named) and kept["chat"] in named.values(), named
        assert await _who(chats, kept["chat"]) == "This is cursor-agent.", "with its id, so its pin and its settings hold"
        assert await _who(chats, named["Old in cursor-agent"]) == "This is cursor-agent."
        assert await _who(chats, named["Old in grok"]) == "This is grok."
        assert await _who(chats, await _new_chat(homes, APP, root / "work")) == "This is grok.", "a new one begins in the present program"

    _connect(root, old, before)
    assert not (root / "grok.jsonl").exists(), "the present program isn't started by a connection on the earlier one"
    _connect(root, new, after)


def test_an_install_that_never_had_the_earlier_program_does_not_start_it(root):  # noqa: F811
    programs = _both(root)

    async def scenario(chats, homes):
        assert await _who(chats, await _new_chat(homes, APP, root / "work")) == "This is grok."

    _connect(root, programs["grok"], scenario)
    assert not (root / "cursor-agent.jsonl").exists()


def test_the_earlier_program_alone_is_as_it_was(root):  # noqa: F811
    programs = _both(root)
    (root / "bin" / "grok").unlink()

    async def scenario(chats, homes):
        chat = await _new_chat(homes, APP, root / "work")
        assert await _who(chats, chat) == "This is cursor-agent."
        assert ".grok" not in chat, "its chats keep the ids they had"
        offered = homes.connected(APP).link.client
        assert offered is not None and not homes.allows(APP, "steer") and not homes.allows(APP, "rename")

    _connect(root, programs["cursor-agent"], scenario)
    assert not [m for m in map(json.loads, (root / "cursor-agent.jsonl").read_text().splitlines()) if str(m.get("method")).startswith("_")]
