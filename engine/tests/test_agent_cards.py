"""What an app's agent asks and does, as the page gets it: its questions and their answers, the files it would change and
did change, what a command printed, how full its context is, and a chat closed and opened again. The shipped bridges run
against the fake apps (tests/fake_apps/); the shared pieces are tried on their own. No tokens."""

from __future__ import annotations

import asyncio
import json
import sys
from pathlib import Path

import pytest

from fire_engine.connections import Library
from fire_engine.homes.chat import HomesChat, StaleQuestion, _given_answers, page_of
from fire_engine.homes.supervisor import Homes
from fire_engine.orca_chat import OrcaCallError
from saint_elmo_kit import tool_facts
from test_connections import FAKES, _new_chat, _program, _shipped, _until, _with_env, root  # noqa: F401 - root is a fixture

SHIPPED = {"codex": "scratch_codex.py", "claude-code": "fake_claude.py"}


def _talk(root: Path, home_id: str, script, **env: str) -> None:
    """Connect ``home_id`` to its fake (with ``env``), start a chat, and run ``script(chats, chat, homes)``."""
    library = Library(root, shipped=_shipped(home_id, _program(root, home_id.split("-")[0], SHIPPED[home_id])))
    folder = root / "work"
    folder.mkdir()

    async def run():
        homes = Homes(root, root / "engine-state", tick_s=0.2)
        await homes.start()
        try:
            assert library.connect(home_id)[0] == 200
            _with_env(root, home_id, HOME=str(root), CLAUDE_CONFIG_DIR=str(root / "profile"), CLAUDE_CODE_OAUTH_TOKEN="fixture",
                      PYTHONPATH=str(FAKES), **env)
            await _until(lambda: homes.connected(home_id), 60, f"{home_id} connected")
            await script(HomesChat(object(), homes), await _new_chat(homes, home_id, folder), homes)
        finally:
            await homes.close()

    asyncio.run(asyncio.wait_for(run(), 120))


async def _item(chats: HomesChat, chat: str, found, what: str) -> dict:
    """The first item ``found`` picks, once there."""
    for _ in range(1200):  # a minute at least: a busy computer takes its time
        page = await chats.history(chat)
        item = next((i for i in page["items"] if found(i["body"])), None)
        if item:
            return {**item, "actionable": item["itemId"] in (page.get("actionablePromptIds") or [])}
        await asyncio.sleep(0.05)
    raise AssertionError(f"never saw {what}: {[i['body'] for i in (await chats.history(chat))['items']]}")


def _asked(state: str):
    return lambda body: body["kind"] == "question" and body["resolution"]["state"] == state


def _said(words: str):
    return lambda body: body["kind"] == "message" and words in json.dumps(body)


# ── questions ──────────────────────────────────────────────────────────────────────────────────────────────────


def test_codex_asks_and_gets_an_option_and_the_users_own_words(root):  # noqa: F811
    async def script(chats, chat, _homes):
        assert (await chats.send(chat, "WAVE2_A_QUESTION")).ok
        item = await _item(chats, chat, _asked("pending"), "the question")
        assert item["actionable"], "the page is told it waits for the user"
        first, second = item["body"]["questions"]
        assert first["question"] == "How should the notes be delivered?" and first["header"] == "Delivery"
        assert [o["label"] for o in first["options"]] == ["Summary", "Transcript"]
        assert second["options"] == [] and second["freeTextQuestionId"] == second["id"], "typed, not picked"
        again = await _item(chats, chat, _asked("pending"), "the question after a reload")
        assert (again["itemId"], again["revision"]) == (item["itemId"], item["revision"]), "a reload finds the same card"
        answers = [{"questionId": first["id"], "optionIds": [first["options"][0]["id"]], "other": None},
                   {"questionId": second["id"], "optionIds": [], "other": "Meeting notes"}]
        with pytest.raises(StaleQuestion):
            await chats.respond_question(chat, item["itemId"], item["revision"] + 1, answers)
        with pytest.raises(StaleQuestion):
            await chats.respond_question(chat, item["itemId"], item["revision"], answers[:1])
        assert await chats.respond_question(chat, item["itemId"], item["revision"], answers) == {"ok": True}
        await _item(chats, chat, _said("Both answers received."), "Codex going on")
        assert not (await _item(chats, chat, _asked("resolved"), "the answered card"))["actionable"]
        with pytest.raises(StaleQuestion):
            await chats.respond_question(chat, item["itemId"], item["revision"], answers)

    _talk(root, "codex", script)


@pytest.mark.parametrize("home_id, words", [("codex", "WAVE2_A_QUESTION"), ("claude-code", "question")])
def test_stopping_the_turn_ends_its_question(root, home_id, words):  # noqa: F811
    async def script(chats, chat, _homes):
        assert (await chats.send(chat, words)).ok
        item = await _item(chats, chat, _asked("pending"), "the question")
        await chats.cancel(chat)
        assert not (await _item(chats, chat, _asked("resolved"), "the question ended"))["actionable"]
        with pytest.raises(StaleQuestion):
            await chats.respond_question(chat, item["itemId"], item["revision"], None)

    _talk(root, home_id, script)


def test_claude_asks_one_of_each_and_a_cancelled_question_lets_it_go_on(root):  # noqa: F811
    async def script(chats, chat, _homes):
        assert (await chats.send(chat, "question")).ok
        item = await _item(chats, chat, _asked("pending"), "the question")
        drink, extras = item["body"]["questions"]
        assert (drink["multiSelect"], extras["multiSelect"]) == (False, True)
        assert await chats.respond_question(chat, item["itemId"], item["revision"], [
            {"questionId": drink["id"], "optionIds": [], "other": "Water"},
            {"questionId": extras["id"], "optionIds": ["Milk", "Sugar"], "other": "Honey"}]) == {"ok": True}
        said = await _item(chats, chat, _said("answers"), "Claude going on")
        assert "Water" in json.dumps(said["body"]) and "Milk, Sugar, Honey" in json.dumps(said["body"])
        assert (await chats.send(chat, "question")).ok
        item = await _item(chats, chat, _asked("pending"), "the second question")
        assert await chats.respond_question(chat, item["itemId"], item["revision"], None) == {"cancelled": True}
        await _item(chats, chat, _said("answers null"), "Claude going on without an answer")

    _talk(root, "claude-code", script)


def test_a_question_of_any_kind_becomes_the_same_card_and_its_answer_goes_back_in_its_kind():
    asked = {"id": "r", "questions": [
        {"id": "yes", "kind": "boolean", "message": "Go on?"}, {"id": "n", "kind": "integer", "message": "How many?", "defaultValue": 3},
        {"id": "t", "kind": "text", "message": "Any words?", "required": False},
        {"id": "m", "kind": "multi-select", "message": "Which?", "options": [{"id": "a", "label": "A"}, {"id": "b", "label": "B"}]}]}
    state = {"turns": [], "activeTurn": {"id": "T", "responseParts": [{"kind": "inputRequest", "id": "p", "request": asked}]}}
    page = page_of(state)
    card = page["items"][-1]
    assert page["actionablePromptIds"] == [card["itemId"]]
    yes, number, text, many = card["body"]["questions"]
    assert [o["label"] for o in yes["options"]] == ["Yes", "No"] and "freeTextQuestionId" not in many
    assert number["freeTextInput"] == {"allowEmpty": False, "initialValue": "3"} and text["freeTextInput"]["allowEmpty"] is True
    assert text["optional"] is True and not any("optional" in question for question in (yes, number, many)), "the card says Skip and means it"
    given = _given_answers(asked, [{"questionId": "yes", "optionIds": ["false"]}, {"questionId": "n", "optionIds": [], "other": "7"},
                                   {"questionId": "t", "optionIds": [], "other": ""}, {"questionId": "m", "optionIds": ["a", "b"]}])
    assert [given[k]["value"] for k in ("yes", "n", "m")] == [
        {"kind": "boolean", "value": False}, {"kind": "number", "value": 7}, {"kind": "selected-many", "value": ["a", "b"]}]
    with pytest.raises(OrcaCallError, match="Type a number"):
        _given_answers({"questions": [asked["questions"][1]]}, [{"questionId": "n", "optionIds": [], "other": "some"}])


# ── files, output, context ─────────────────────────────────────────────────────────────────────────────────────


def test_codex_shows_the_change_before_the_yes_and_after_it(root):  # noqa: F811
    async def script(chats, chat, _homes):
        assert (await chats.send(chat, "WAVE2_A_FILE_APPROVAL")).ok
        asked = await _item(chats, chat, lambda b: b["kind"] == "approval", "the approval")
        change, = asked["body"]["changes"]
        assert change["path"].endswith("notes.md") and "+A line the agent asked about." in change["patch"]["head"]
        assert asked["body"]["title"] == "Change this file?" and not asked["body"]["detail"], "the change itself, no filler"
        page = await chats.history(chat)
        assert not any(i["body"]["kind"] == "diff" for i in page["items"]), "nothing is shown as changed before the yes"
        names = {i["body"].get("name") for i in page["items"] if i["body"]["kind"] == "tool-call"}
        assert not names & {"fileChange", "commandExecution", "File change"}, names
        await chats.respond_approval(chat, asked["itemId"], asked["revision"], asked["body"]["options"][0]["id"])
        row = await _item(chats, chat, lambda b: b["kind"] == "diff", "the change")
        assert "+A line the agent asked about." in row["body"]["patch"]["head"]
        assert not (await chats.history(chat)).get("actionablePromptIds"), "and nothing waits any more"
        assert (await chats.home_tool_detail(chat, row["itemId"]))["text"].startswith("@@"), "the whole patch can be read"

    _talk(root, "codex", script)


def test_codex_says_what_a_command_printed_and_how_full_its_context_is(root):  # noqa: F811
    async def script(chats, chat, _homes):
        assert (await chats.send(chat, "WAVE2_A_COMMAND_OUTPUT")).ok
        row = await _item(chats, chat, lambda b: b["kind"] == "tool-call" and b.get("outputChars"), "the command")
        assert row["body"]["name"] == "Shell" and row["body"]["state"] == "completed" and row["body"]["input"] == "ls notes"
        assert row["body"]["detailAvailable"] is True
        assert (await chats.home_tool_detail(chat, row["itemId"])) == {"text": "first.md\nsecond.md\nthird.md", "partial": False}
        await _item(chats, chat, _said("Three notes."), "the reply")
        for _ in range(100):
            usage = (await chats.chat_options(chat)).get("contextUsage")
            if usage:
                break
            await asyncio.sleep(0.05)
        assert usage["current"]["window"]["tokens"] == 16384 and usage["current"]["used"]["usage"]["inputTokens"] == 4160

    _talk(root, "codex", script)


def test_claude_shows_its_whole_plan_before_the_yes(root):  # noqa: F811
    async def script(chats, chat, _homes):
        assert (await chats.send(chat, "plan")).ok
        asked = await _item(chats, chat, lambda b: b["kind"] == "approval", "the approval")
        plan = asked["body"]["subject"]
        assert asked["body"]["title"] == "Start this plan?" and plan["kind"] == "plan"
        assert plan["text"].startswith("# Count the notes\n") and plan["text"].endswith("their dates."), "the plan, whole"
        assert "Count the notes" not in json.dumps([i["body"] for i in (await chats.history(chat))["items"] if i["body"]["kind"] == "tool-call"])
        assert [o["label"] for o in asked["body"]["options"]] == [
            "Allow", "Allow for session", "Keep planning", "Deny and stop"]
        await chats.respond_approval(chat, asked["itemId"], asked["revision"], "allow")
        await _item(chats, chat, _said("started"), "the reply")

    _talk(root, "claude-code", script)


@pytest.mark.parametrize("words, told", [("Count the drafts too", " and said: Count the drafts too"), ("", ".")])
def test_claude_hears_what_should_change_in_its_plan(root, words, told):  # noqa: F811
    async def script(chats, chat, _homes):
        assert (await chats.send(chat, "plan")).ok
        asked = await _item(chats, chat, lambda b: b["kind"] == "approval", "the approval")
        assert asked["body"]["declineFeedback"] is True
        [no] = [o for o in asked["body"]["options"] if o.get("intent") == "reject_once"]
        await chats.respond_approval(chat, asked["itemId"], asked["revision"], no["id"], words=words)
        await _item(chats, chat, _said("still planning: The user asked you to keep planning" + told), "the reply")

    _talk(root, "claude-code", script)


@pytest.mark.parametrize("asks, words, told, tool", [
    ("clean", "Move it to old", "left alone: The user said no: Move it to old", "Bash"),
    ("clean", "", "left alone: The user said no.", None),
    ("plan", "Count the drafts too", "still planning: The user asked you to keep planning and said: Count the drafts too", "ExitPlanMode")])
def test_claude_hears_the_words_beside_a_no_and_the_chat_keeps_them(root, asks, words, told, tool):  # noqa: F811
    async def script(chats, chat, _homes):
        assert (await chats.send(chat, asks)).ok
        asked = await _item(chats, chat, lambda b: b["kind"] == "approval", "the approval")
        assert asked["body"]["declineFeedback"] is True
        [no] = [o for o in asked["body"]["options"] if o.get("intent") == "reject_once"]
        assert no["label"] == ("Keep planning" if asks == "plan" else "Deny")
        await chats.respond_approval(chat, asked["itemId"], asked["revision"], no["id"], words=words)
        await _item(chats, chat, _said(told), "the reply")
        kept = [i["body"] for i in (await chats.history(chat))["items"] if i["body"]["kind"] == "approval"]
        assert [(b["resolution"], b.get("toolName")) for b in kept] == (
            [({"state": "resolved", "selectedOptionId": "deny", "feedback": words}, tool)] if words else [])

    _talk(root, "claude-code", script)


def test_claude_shows_the_file_before_the_yes_what_it_ran_and_its_context(root):  # noqa: F811
    async def script(chats, chat, _homes):
        assert (await chats.send(chat, "write")).ok
        asked = await _item(chats, chat, lambda b: b["kind"] == "approval", "the approval")
        change, = asked["body"]["changes"]
        assert "+one\n+two" in change["patch"]["head"]
        await chats.respond_approval(chat, asked["itemId"], asked["revision"], "allow")
        row = await _item(chats, chat, lambda b: b["kind"] == "diff", "the change")
        assert row["body"]["path"].endswith("notes.md")
        await _item(chats, chat, _said("wrote"), "the reply")
        assert (await chats.send(chat, "run")).ok
        ran = await _item(chats, chat, lambda b: b["kind"] == "tool-call" and b.get("outputChars"), "the command")
        assert (await chats.home_tool_detail(chat, ran["itemId"]))["text"] == "first.md\nsecond.md"
        await _item(chats, chat, _said("two notes"), "the reply")
        for _ in range(100):
            usage = (await chats.chat_options(chat)).get("contextUsage")
            if usage:
                break
            await asyncio.sleep(0.05)
        assert usage["current"]["window"]["tokens"] == 200000

    _talk(root, "claude-code", script)


def test_long_output_and_long_patches_stay_bounded():
    content, cut = tool_facts.output("line\n" * 100_000)
    assert len(content[0]["text"]) <= tool_facts.OUTPUT_MAX + 200 and cut == {tool_facts.OUTPUT_CUT: True}
    assert tool_facts.output("short")[1] == {} and tool_facts.output("") == ([], {})
    change = tool_facts.text_change("a.md", "", "word\n" * 100_000)
    assert len(change["patch"]) <= tool_facts.PATCH_MAX and change["truncated"] is True
    many = tool_facts.changes_meta([tool_facts.text_change(f"{n}.md", "", "x\n" * 5000) for n in range(200)])[tool_facts.CHANGES]
    assert len(many) <= tool_facts.FILES_MAX and sum(len(c["patch"]) for c in many) <= tool_facts.CALL_MAX


def test_a_call_that_changes_several_files_leaves_later_rows_where_they_were():
    def state(files: int) -> dict:
        changes = [{"path": f"{n}.md", "kind": "add", "patch": "@@ -0,0 +1 @@\n+x\n"} for n in range(files)]
        call = {"toolCallId": "c", "toolName": "edit", "displayName": "Edit", "status": "completed", "success": True,
                "_meta": {tool_facts.CHANGES: changes}, "content": []}
        return {"turns": [{"id": "T", "state": "complete", "responseParts": [
            {"kind": "toolCall", "toolCall": call}, {"kind": "markdown", "id": "m", "content": "done"}]}]}

    one, three = (page_of(state(n))["items"] for n in (1, 3))
    assert [i["body"].get("path") for i in three if i["body"]["kind"] == "diff"] == ["0.md", "1.md", "2.md"]
    assert [i["sequence"] for i in three] == sorted(i["sequence"] for i in three)
    assert one[-1]["sequence"] == three[-1]["sequence"], "the reply is not sent again because files were added before it"


# ── a closed chat ──────────────────────────────────────────────────────────────────────────────────────────────


def test_a_closed_chat_leaves_the_open_list_at_once_and_comes_back(root):  # noqa: F811
    from fire_engine.homes.layers import Layers

    async def script(chats, chat, homes):
        layers = Layers(homes)
        seen: list[bool] = []
        homes.connected("claude-code").link.on_tree = lambda _home, membership: seen.append(membership)
        assert (await chats.send(chat, "hello")).ok
        await _item(chats, chat, _said("ok: hello"), "the reply")

        def rows(tree):
            places = [w for p in tree["projects"] for w in p["workspaces"]]
            return [c["sessionId"] for w in places for c in w["chats"]], [c["sessionId"] for w in places for c in w.get("closed") or []]

        await layers.closed("claude-code")  # the list was read once already, as on a running Fire
        await layers.close(chat, stop=True)
        await _until(lambda: chat not in rows(layers.fill_so_far("claude-code", homes.tree("claude-code")))[0], 5, "it to leave")
        await _until(lambda: True in seen, 5, "the closed list to be read again")
        layers.invalidate_closed("claude-code")
        assert rows(await layers.fill_tree("claude-code", homes.tree("claude-code"))) == ([], [chat]), "found where closed chats are"
        await layers.reopen(chat)
        await _until(lambda: rows(layers.fill_so_far("claude-code", homes.tree("claude-code"))) == ([chat], []), 5, "it back")
        assert (await chats.send(chat, "again")).ok, "and it can be written in"

    _talk(root, "claude-code", script)


def test_an_answer_and_an_output_need_no_orca(tmp_path, monkeypatch):
    """With Orca's live connection off, another app's question is still answered and its rows still open."""
    from conftest import FakeOrcaChat, FakeResources
    from fastapi.testclient import TestClient

    from fire_engine import orca_live
    from fire_engine.app import create_app
    from fire_engine.chat_voices import ChatVoices
    from fire_engine.lane import ChatLane

    monkeypatch.setattr(orca_live, "offer_path", lambda value=None: None)
    chats, given = FakeOrcaChat(), []

    async def respond(*args):
        given.append(args)

    async def detail(chat, item):
        return {"text": f"{item} printed", "partial": False}

    chats.respond_question, chats.home_tool_detail = respond, detail
    lane = ChatLane(chats, allowed=None)
    guard, app = create_app(port=8848, lane=lane, resources=FakeResources(), warm=False, name="fire", chat_voices=ChatVoices(tmp_path))
    app.state.lane.layers = type("Layers", (), {"names_home": staticmethod(lambda chat: "~" in chat), "__getattr__": lambda *_: None})()
    with TestClient(guard, base_url="http://127.0.0.1:8848", headers={"Origin": "http://127.0.0.1:8848"}) as client:
        answer = client.post("/api/chats/codex~c1/requests/t1:q1:question/answer",
                             json={"expectedRevision": 7, "answers": [{"questionId": "q", "optionIds": ["a"]}]})
        assert answer.status_code == 200, answer.text
        assert given and given[0][:3] == ("codex~c1", "t1:q1:question", 7)
        # A tool server's form has a question for each of its fields, more than the four Orca asks at most.
        many = [{"questionId": f"q{n}", "optionIds": [], "other": "7"} for n in range(9)]
        assert client.post("/api/chats/codex~c1/requests/t1:q2:question/answer",
                           json={"expectedRevision": 7, "answers": many}).status_code == 200
        assert [answer["questionId"] for answer in given[1][3]] == [f"q{n}" for n in range(9)]
        assert client.get("/api/orca/composer/codex~c1/item", params={"itemId": "t1:c1"}).json()["text"] == "t1:c1 printed"


@pytest.mark.parametrize("chat", ["claude-code~c1", "codex~c1", "orca-chat"])
def test_an_agent_can_neither_answer_nor_cancel_the_users_question(tmp_path, monkeypatch, chat):
    """These commands are there with or without Orca, and stay the user's own: an agent's call is refused by the route,
    by its command and through the agents' door, whichever app it says the chat is, and nothing reaches the app."""
    from types import SimpleNamespace

    from conftest import FakeOrcaChat, FakeResources
    from fastapi.testclient import TestClient

    from fire_engine import orca_live, world_routes
    from fire_engine.app import create_app
    from fire_engine.chat_voices import ChatVoices
    from fire_engine.lane import ChatLane

    monkeypatch.setattr(orca_live, "offer_path", lambda value=None: None)
    waiting = {"itemId": "q1", "revision": 7, "body": {"kind": "question"}}
    live = SimpleNamespace(state=SimpleNamespace(chats={"orca-chat": {"requestItems": [waiting]}}))
    monkeypatch.setattr(orca_live, "hub", lambda: live)
    chats, given = FakeOrcaChat(), []

    async def respond(*args):
        given.append(args)
        return {"ok": True}

    async def mutate(*args, **kwargs):
        given.append(args)
        return None, {"ok": True, "result": {"value": {"ok": True}}}

    chats.respond_question, chats._mutate = respond, mutate
    guard, _app = create_app(port=8848, lane=ChatLane(chats, allowed=None), resources=FakeResources(), warm=False, name="fire",
                             chat_voices=ChatVoices(tmp_path))
    user = {"Origin": "http://127.0.0.1:8848"}
    agent = {**user, "Authorization": "Bearer agent-token"}
    answers = {"expectedRevision": 7, "answers": [{"questionId": "q", "optionIds": ["a"]}]}
    calls = {"answer": ("chats.answer", answers), "cancel": ("chats.cancelRequest", {"expectedRevision": 7})}
    theirs = "This action is available from Fire's window."
    speaks = "Your user's own: Speaks into an agent's chat"
    with TestClient(guard, base_url="http://127.0.0.1:8848") as client:
        for path, (command, body) in calls.items():
            route = client.post(f"/api/chats/{chat}/requests/q1/{path}", headers=agent, json=body)
            assert (route.status_code, route.json()["error"]) == (403, theirs)
            invoke = {"operation": "invoke", "action": command}
            arguments = {"item_id": "q1", **body}
            for home in {chat.split("~")[0] if "~" in chat else "orca", "orca"}:
                target = {"home": home, "kind": "chat", "id": chat}
                for door, asked in (("/api/commands", {**invoke, "arguments": arguments, "target": target}),
                                    ("/api/surface", {**invoke, "arguments": {**arguments, "target": target}})):
                    told = client.post(door, headers=agent, json=asked).json()
                    assert told["ok"] is False, (door, told)
                    if path == "answer":
                        assert told["code"] == "action_unavailable" and told["message"].startswith(speaks), (door, told)
                    else:  # another app's chat is refused before its route is asked, Orca's by the route
                        assert (told["code"], told["message"]) == (
                            ("refused", theirs) if chat == "orca-chat" else
                            ("action_unavailable", world_routes.AGENT_REFUSAL)), (door, told)
            assert given == []
        # The user's own press still reaches the app.
        for path, (_command, body) in calls.items():
            assert client.post(f"/api/chats/{chat}/requests/q1/{path}", headers=user, json=body).status_code == 200
        assert len(given) == 2
