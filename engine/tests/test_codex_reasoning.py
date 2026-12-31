"""Codex's thinking in a chat connected directly: live from the app-server's own events, and in an old chat from its
recording, each through the ``reasoning`` form Claude Code's chats use. The fake sends what codex-cli 0.179.0 sends."""

from __future__ import annotations

import asyncio
import json

import pytest

from fire_engine.homes.chat import HomesChat
from fire_engine.homes.supervisor import Homes
from test_connections import Library, _new_chat, _program, _shipped, _until, _with_env, root  # noqa: F401

OLD = "codex~thread-from-the-app"


def _read(root, then, **env):  # noqa: F811
    library = Library(root, shipped=_shipped("codex", _program(root, "codex", "fake_codex.py")))

    async def run():
        homes = Homes(root, root / "engine-state", tick_s=0.2)
        await homes.start()
        try:
            assert library.connect("codex")[0] == 200
            _with_env(root, "codex", HOME=str(root), **env)
            await _until(lambda: homes.connected("codex"), 60, "Codex connected")
            return await then(homes, HomesChat(object(), homes))
        finally:
            await homes.close()

    return asyncio.run(asyncio.wait_for(run(), 90))


async def _said(lane, chat):
    page = await lane.history(chat)
    return page["working"], [(item["body"]["role"], item["body"]["blocks"][0]["text"].strip())
                             for item in page["items"] if item["body"]["kind"] == "message"]


@pytest.mark.parametrize(("words", "thought"), [
    ("think-summary", "**Reading**\n\nOne line."), ("think-raw", "raw words"),
    ("think-both", "**Reading**\n\nOne line."), ("think-whole", "**Reading**\n\nOne line."), ("no thinking", None)])
def test_a_turn_shows_what_codex_thinks_once_and_before_its_answer(root, words, thought):  # noqa: F811
    async def turn(homes, lane):
        chat = await _new_chat(homes, "codex", root)
        receipt = await lane.send(chat, words)
        assert receipt.ok, receipt.error
        for _ in range(100):
            working, said = await _said(lane, chat)
            if not working and len(said) > 1:
                return said
            await asyncio.sleep(0.1)
        raise AssertionError(said)

    assert _read(root, turn) == [("user", words), *([("reasoning", thought)] if thought else []), ("assistant", f"ok: {words}")]


@pytest.mark.parametrize(("words", "whole"), [
    ("say-whole", ["Which one: blue or green?"]), ("plan-whole", ["1. Look\n2. Change"]), ("say-deltas", [])])
def test_words_codex_sends_whole_show_once(root, words, whole):  # noqa: F811
    """Codex 0.179.0 sends what it tells the user while it works, and a plan, as one finished item with no deltas."""
    async def turn(homes, lane):
        chat = await _new_chat(homes, "codex", root)
        assert (await lane.send(chat, words)).ok
        for _ in range(100):
            working, said = await _said(lane, chat)
            if not working and len(said) > 1:
                sent = [item for item in (await lane.history(chat))["items"] if item["body"].get("delivery") == "async"]
                assert len(sent) == (words == "say-whole"), "what it sent the user meanwhile is marked, so it stays in view"
                return said
            await asyncio.sleep(0.1)
        raise AssertionError(said)

    assert _read(root, turn) == [("user", words), *(("assistant", text) for text in whole), ("assistant", f"ok: {words}")]


@pytest.mark.parametrize(("words", "outcome", "why"), [("ends early", "cancellation", "stopped"), ("fails", "failure", "failed")])
def test_a_turn_codex_ended_early_says_so_and_what_waits_goes_on_when_resumed(root, words, outcome, why):  # noqa: F811
    async def turn(homes, lane):
        async def ended(turns):
            for _ in range(100):
                page = await lane.history(chat)
                rows = [item["body"] for item in page["items"] if item["body"]["kind"] == "turn"]
                if not page["working"] and len(rows) == turns:
                    return page, rows
                await asyncio.sleep(0.1)
            raise AssertionError(page)

        chat = await _new_chat(homes, "codex", root)
        assert (await lane.send(chat, words)).ok
        assert (await lane.send(chat, "then this", queue=True)).queued
        page, rows = await ended(1)
        assert rows[0]["outcome"] == outcome and page["queuePause"] == {"reason": why} and page["queuedMessages"]
        await lane.queued_message(chat, "resume", "")
        page, rows = await ended(2)
        assert rows[-1]["outcome"] == "success" and not page["queuedMessages"] and page["queuePause"] is None

    _read(root, turn)


def test_a_codex_chat_the_user_stopped_is_not_said_to_have_finished(root):  # noqa: F811
    from fire_engine.fire_notifications import home_event
    from fire_engine.homes.supervisor import split_chat_id, tree_state

    async def turn(homes, lane):
        chat = await _new_chat(homes, "codex", root)
        sessions, session = homes.connected("codex").link.sessions, split_chat_id(chat)[1]
        kinds = []
        for words in ("hello", "wait"):
            assert (await lane.send(chat, words)).ok
            if words == "wait":
                await _until(lambda: tree_state(sessions[session])[0] == "working", 10, "at work")
                await asyncio.sleep(0.3)
                await lane.cancel(chat)
            done = await _until(lambda: tree_state(sessions[session])[0] == "done" and dict(sessions[session]), 10, "over")
            event = home_event("codex", session, {**done, "_meta": {"saint-elmo/status": "working"}}, done, 1)
            kinds.append(event and event["kind"])
        return kinds

    assert _read(root, turn) == ["finished", None]


def test_an_old_chat_shows_the_thinking_its_recording_kept(root):  # noqa: F811
    recording = root / "rollout.jsonl"

    def item(kind, **fields):
        return {"type": "item_completed", "turn_id": "turn-1", "item": {"type": kind, "id": f"{kind}-{len(rows)}", **fields}}

    rows: list[dict] = []
    for event in [
        lambda: {"type": "task_started", "turn_id": "turn-1"},
        lambda: item("UserMessage", content=[{"type": "text", "text": "Hello"}]),
        lambda: item("Reasoning", summary_text=["**Reading**", "One line."], raw_content=["never shown beside a summary"]),
        lambda: item("Reasoning", summary_text=[], raw_content=["raw words"]),
        lambda: item("Reasoning", summary_text=[], raw_content=[]),
        lambda: item("AgentMessage", content=[{"type": "Text", "text": "Hi."}]),
        lambda: {"type": "task_complete", "turn_id": "turn-1"},
        # an earlier Codex's names
        lambda: {"type": "task_started", "turn_id": "turn-2"},
        lambda: {"type": "user_message", "message": "Again"},
        lambda: {"type": "agent_reasoning", "text": "**Thinking**"},
        lambda: {"type": "agent_message", "message": "Hi again."},
        lambda: {"type": "token_count", "info": None},  # Codex writes one before it knows
        lambda: {"type": "token_count", "info": {"last_token_usage": {"input_tokens": 900, "output_tokens": 100, "total_tokens": 1000},
                                                 "model_context_window": 4000}},
        lambda: {"type": "task_complete", "turn_id": "turn-2"},
    ]:
        rows.append(event())
    recording.write_text("".join(json.dumps({"timestamp": "2026-12-01T10:00:00Z", "type": kind, "payload": row}) + "\n"
                                 for kind, row in [("session_meta", {"id": "thread-from-the-app"}),
                                                   *(("event_msg", row) for row in rows)]))

    async def old(homes, lane):
        for _ in range(100):
            if homes.tree("codex") and OLD in json.dumps(homes.tree("codex")) and (said := (await _said(lane, OLD))[1]):
                context = (await lane.chat_options(OLD))["context"]
                assert (context["usedTokens"], context["windowTokens"]) == (1000, 4000), "and how full its context was"
                return said
            await asyncio.sleep(0.1)
        raise AssertionError("the old chat never showed")

    assert _read(root, old, FAKE_CODEX_RECORDING=str(recording)) == [
        ("user", "Hello"), ("reasoning", "**Reading**\n\nOne line."), ("reasoning", "raw words"), ("assistant", "Hi."),
        ("user", "Again"), ("reasoning", "**Thinking**"), ("assistant", "Hi again.")]
