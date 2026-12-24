"""Words sent into a running turn of a Codex chat connected directly: the user's own line shows in that turn, where Codex
took the words in, as it does in every other app's chat. Words the turn never took in wait as a card; none are lost."""

from __future__ import annotations

import asyncio

import pytest

from fire_engine.homes.chat import HomesChat
from fire_engine.homes.layers import Layers
from fire_engine.homes.supervisor import Homes
from test_codex_reasoning import _read, _said
from test_connections import _log, _new_chat, _until, root  # noqa: F401


async def _until_said(lane, chat, words, *, ended=False):
    for _ in range(100):
        working, said = await _said(lane, chat)
        if ("assistant", words) in said and not (ended and working):
            return said
        await asyncio.sleep(0.1)
    raise AssertionError(said)


@pytest.mark.parametrize("words", ["wait", "wait-older"])
def test_steered_words_show_in_the_turn_as_the_users_own_line(root, words):  # noqa: F811
    async def steer(homes, lane):
        chat = await _new_chat(homes, "codex", root)
        assert (await lane.send(chat, words)).ok
        await _until_said(lane, chat, "Working.")
        receipt = await lane.send(chat, "also this")
        assert receipt.ok and receipt.queued is None, receipt
        said = await _until_said(lane, chat, "Seen.", ended=True)
        page = await lane.history(chat)
        assert receipt.user_item_id in {item["itemId"] for item in page["items"]}, "the sender's row is the turn's row"
        assert page["queuedMessages"] == []
        return said, [item["body"]["state"] for item in page["items"] if item["body"]["kind"] == "turn"]

    said, turns = _read(root, steer, FAKE_LOG=str(root / "codex-calls.jsonl"))
    assert said == [("user", words), ("assistant", "Working."), ("user", "also this"), ("assistant", "Seen.")]
    assert turns == ["completed"], "one turn, never stopped"
    assert [m["method"] for m in _log(root / "codex-calls.jsonl") if m.get("method") in ("turn/start", "turn/steer", "turn/interrupt")] \
        == ["turn/start", "turn/steer"]


def test_words_codex_refuses_wait_as_a_card(root):  # noqa: F811
    async def steer(homes, lane):
        chat = await _new_chat(homes, "codex", root)
        assert (await lane.send(chat, "wait-refused")).ok
        await _until_said(lane, chat, "Working.")
        assert (await lane.send(chat, "also this")).ok
        for _ in range(100):
            page = await lane.history(chat)
            if page["queuedMessages"]:
                break
            await asyncio.sleep(0.1)
        await lane.cancel(chat)
        await asyncio.sleep(0.5)
        return [card["body"]["blocks"][0]["text"] for card in (await lane.history(chat))["queuedMessages"]], (await _said(lane, chat))[1]

    assert _read(root, steer) == (["also this"], [("user", "wait-refused"), ("assistant", "Working.")])


def test_a_closed_chat_says_when_it_was_last_used(root):  # noqa: F811
    async def close(homes, lane):
        chat = await _new_chat(homes, "codex", root)
        assert (await lane.send(chat, "hello")).ok
        await _until_said(lane, chat, "ok: hello", ended=True)
        layers = Layers(homes)
        await layers.close(chat, stop=True)
        return [(row["sessionId"] == chat, row["lastActiveAt"]) for rows in (await layers.closed("codex", max_age=0)).values() for row in rows]

    (mine, used), = _read(root, close)
    assert mine and used, "the row has its time, as every app's closed chats do"


def test_a_turn_codex_stopped_in_says_so_and_keeps_what_it_said(root):  # noqa: F811
    async def crash(homes, lane):
        chat = await _new_chat(homes, "codex", root)
        first = homes.connected("codex").link
        assert (await lane.send(chat, "wait-crash")).ok
        await _until(lambda: homes.connected("codex") and homes.connected("codex").link is not first, 30, "Codex back")
        page = await lane.history(chat)
        [turn] = [item["body"] for item in page["items"] if item["body"]["kind"] == "turn"]
        return page["working"], turn["state"], turn["outcome"], str(page["items"])

    working, state, outcome, said = _read(root, crash)
    assert not working and (state, outcome) == ("failed", "failure")
    assert "Working." in said and "Codex stopped before it finished this turn." in said


def test_what_waited_when_fire_closed_waits_paused_when_it_opens_again(root):  # noqa: F811
    async def before(homes, lane):
        chat = await _new_chat(homes, "codex", root)
        assert (await lane.send(chat, "wait")).ok
        await _until_said(lane, chat, "Working.")
        assert (await lane.send(chat, "then this", queue=True)).queued
        return chat

    chat = _read(root, before)

    async def after():
        homes = Homes(root, root / "engine-state", tick_s=0.2)
        await homes.start()
        try:
            await _until(lambda: homes.connected("codex"), 60, "Codex connected again")
            lane = HomesChat(object(), homes)
            page = await lane.history(chat)
            rows = [item["body"] for item in page["items"] if item["body"]["kind"] == "turn"]
            assert rows[0]["outcome"] == "cancellation" and len(page["queuedMessages"]) == 1
            assert page["queuePause"] == {"reason": "stopped"}, "it says it is paused, and the user can send it on"
            await lane.queued_message(chat, "resume", "")
            await _until_said(lane, chat, "ok: then this", ended=True)
        finally:
            await homes.close()

    asyncio.run(asyncio.wait_for(after(), 90))
