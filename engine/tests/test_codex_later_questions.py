"""A question Codex asks without waiting for the answer (0.180.0): the question card, while Codex works and after its turn.
The answer goes to it as its own apps send one: into the running turn, or as the next one."""

from __future__ import annotations

import asyncio
import json

import pytest

from test_agent_cards import _asked, _item
from test_codex_reasoning import _read, _said
from test_codex_steer import _until_said
from test_connections import _log, _new_chat, _until, root  # noqa: F401

ASKED = "Which one?\n\n- blue\n- green\n\nHow many?"
REPLY = ("<send_user_message_question_reply>", "</send_user_message_question_reply>")


def _sent(root, method):  # noqa: F811
    return [m["params"]["input"][0]["text"] for m in _log(root / "codex-calls.jsonl") if m.get("method") == method]


async def _card(homes, lane, root, words):  # noqa: F811
    chat = await _new_chat(homes, "codex", root)
    assert (await lane.send(chat, words)).ok
    item = await _item(lane, chat, _asked("pending"), "the question")
    assert item["actionable"]
    one, many = item["body"]["questions"]
    assert [o["label"] for o in one["options"]] == ["blue", "green"] and one["freeTextQuestionId"] and not many["options"]
    return chat, item, one["id"], many["id"]


@pytest.mark.parametrize(("words", "method"), [("wait-asks", "turn/steer"), ("asks and ends", "turn/start")])
def test_the_answer_reaches_codex_at_once(root, words, method):  # noqa: F811
    async def answer(homes, lane):
        chat, item, one, many = await _card(homes, lane, root, words)
        assert await lane.respond_question(chat, item["itemId"], item["revision"], [
            {"questionId": one, "optionIds": ["green"]}, {"questionId": many, "optionIds": [], "other": "costs $home"}]) == {"ok": True}
        await _until(lambda: any(REPLY[0] in text for text in _sent(root, method)), 10, "the answer")
        shown = "> Which one?\n\ngreen\n\n> How many?\n\ncosts $home"
        for _ in range(100):
            said = (await _said(lane, chat))[1]
            if ("user", shown) in said:
                return said
            await asyncio.sleep(0.1)
        raise AssertionError(said)

    said = _read(root, answer, FAKE_LOG=str(root / "codex-calls.jsonl"))
    assert ("assistant", ASKED) not in said, "it stands in the answer"
    text = _sent(root, method)[-1]
    assert text.startswith(REPLY[0]) and text.endswith(REPLY[1])
    assert json.loads(text[len(REPLY[0]):-len(REPLY[1])]) == [
        {"answer": "green", "question": "Which one?", "questionItemId": '["request_user_input_async","msg-q",0]'},
        {"answer": "costs $home", "question": "How many?", "questionItemId": '["request_user_input_async","msg-q",1]'}]


@pytest.mark.parametrize(("words", "method"), [("wait-asks", "turn/steer"), ("asks and ends", "turn/start")])
def test_words_typed_instead_go_at_once_and_the_question_stays_in_view(root, words, method):  # noqa: F811
    async def write(homes, lane):
        chat, *_ = await _card(homes, lane, root, words)
        assert (await lane.send(chat, "blue, please")).ok
        await _until(lambda: "blue, please" in _sent(root, method), 10, "the words")
        said = await _until_said(lane, chat, ASKED)
        assert not (await lane.history(chat))["actionablePromptIds"]
        return said

    _read(root, write, FAKE_LOG=str(root / "codex-calls.jsonl"))


def test_a_question_nobody_answers_stays_as_words(root):  # noqa: F811
    async def skip(homes, lane):
        chat, item, *_ = await _card(homes, lane, root, "asks and ends")
        await lane.respond_question(chat, item["itemId"], item["revision"], None)
        return await _until_said(lane, chat, ASKED, ended=True)

    assert _read(root, skip, FAKE_LOG=str(root / "codex-calls.jsonl"))[-1] == ("assistant", ASKED)
    assert len(_sent(root, "turn/start")) == 1, "nothing was said for the user"
