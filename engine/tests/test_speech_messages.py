"""Per-message Replay: every phrase names the assistant message it belongs to.

Replay plays the message it sits under, not the whole turn. An Orca turn can hold several assistant messages
(Claude: words, a tool, more words), so the engine says which message each phrase is from, on the live
media frames and in the speech list, and the splitter finishes a phrase at the end of each message, so no
phrase holds the end of one message and the start of the next.
"""

from __future__ import annotations

import asyncio

from conftest import THROWAWAY, FakeResources, run
from fastapi.testclient import TestClient
from fire_engine.app import create_app
from fire_engine.chat_voices import ChatVoices
from fire_engine.lane import AssistantItemDone, AssistantText, ChatLane, TurnStarted
from fire_engine.orca_chat import OrcaChat
from fire_engine.speech_log import (
    Cut,
    HistoryTurn,
    SpeechLog,
    artifacts_after,
    history_turns,
    listed_phrases,
    phrase_hash,
)
from fire_engine.turn_speaker import TurnSpeaker
from test_pipeline import Harness
from test_speech_identity import TURN, _assistant, _media, _page, _speak_turn, _turn_item
from test_speech_replay import ScriptedOrca, assistant, turn

#: Claude's usual shape: a few words that end in a colon, a tool call, then the answer.
FIRST = "Let me check the build:"
SECOND = "Found the build file. All the tests pass now."


def _history() -> list[dict]:
    return [_turn_item(done=True), _assistant("a1", 41, FIRST), _assistant("a2", 43, SECOND)]


def _named(frames: list[dict]) -> list[tuple]:
    return [(f.get("speechId"), f.get("messageId")) for f in _media(frames)]


def test_each_listed_phrase_names_its_message_and_none_crosses_two():
    turns = history_turns(_history())
    phrases = listed_phrases(turns[0])
    assert [(p.text, p.message) for p in phrases] == [
        (FIRST, "a1"), ("Found the build file.", "a2"), ("All the tests pass now.", "a2"),
    ]
    listed = artifacts_after(turns, {})
    assert [(a.speech_id, a.turn_id, a.message_id) for a in listed] == [
        (f"{TURN}#0", TURN, "a1"), (f"{TURN}#1", TURN, "a2"), (f"{TURN}#2", TURN, "a2"),
    ]


def test_a_live_turn_names_each_phrase_s_message_as_the_list_does(tmp_path):
    log = SpeechLog(tmp_path)

    async def scenario():
        async with Harness(page=_page()) as h:
            h.pipeline.speech_log = log
            await _speak_turn(h, [("a1", ["Let me ", "check the build:"]), ("a2", ["Found the build file. ", "All the tests pass now."])])
            return h.frames, h.session.spoken

    frames, spoken = run(scenario())
    # The turn settled before the commentary was spoken: only the answer is said; the list still names all (its Play).
    assert [text for text, _ in spoken] == ["Found the build file.", "All the tests pass now."]
    assert _named(frames) == [(f"{TURN}#1", "a2"), (f"{TURN}#2", "a2")]
    listed = artifacts_after(history_turns(_history()), log.cuts(THROWAWAY))
    assert [(a.speech_id, a.message_id) for a in listed] == [(f"{TURN}#0", "a1"), *_named(frames)]


def test_a_message_s_last_words_are_spoken_when_it_ends_not_after_the_next_one(tmp_path):
    # The words before a tool call used to wait in the splitter until the next message's first full stop.
    async def scenario():
        async with Harness(page=_page()) as h:
            h.pipeline.speech_log = SpeechLog(tmp_path)
            q = h.pipeline._lane_queue
            q.put_nowait(TurnStarted(THROWAWAY, TURN))
            q.put_nowait(AssistantText(THROWAWAY, TURN, "a1", FIRST, FIRST))
            q.put_nowait(AssistantItemDone(THROWAWAY, TURN, "a1", FIRST))
            await h.pipeline.turn_speaker.idle()
            return [text for text, _ in h.session.spoken], _named(h.frames)

    spoken, named = run(scenario())
    assert spoken == [FIRST]
    assert named == [(f"{TURN}#0", "a1")]


def test_a_new_message_finishes_the_last_one_even_without_its_done(tmp_path):
    async def scenario():
        async with Harness(page=_page()) as h:
            h.pipeline.speech_log = SpeechLog(tmp_path)
            q = h.pipeline._lane_queue
            q.put_nowait(TurnStarted(THROWAWAY, TURN))
            q.put_nowait(AssistantText(THROWAWAY, TURN, "a1", FIRST, FIRST))
            q.put_nowait(AssistantText(THROWAWAY, TURN, "a2", "Found the build file. All", "Found the build file. All"))
            await h.pipeline.turn_speaker.idle()
            return [text for text, _ in h.session.spoken], _named(h.frames)

    spoken, named = run(scenario())
    assert spoken == [FIRST, "Found the build file."]
    assert named == [(f"{TURN}#0", "a1"), (f"{TURN}#1", "a2")]


def test_a_phrase_logged_across_two_messages_belongs_to_the_one_it_starts_in():
    # Spoken before this change, one phrase held both messages' words; its log line stands, named by its start.
    spanning = f"{FIRST}\n\nFound the build file."
    turns = history_turns(_history())
    cuts = [Cut(TURN, 0, len(spanning), phrase_hash(spanning), "af_heart")]
    assert [(p.text, p.message) for p in listed_phrases(turns[0], cuts)] == [
        (spanning, "a1"), ("All the tests pass now.", "a2"),
    ]


def test_speak_on_select_names_each_phrase_s_message(tmp_path):
    async def scenario():
        async with Harness(page=_page()) as h:
            h.pipeline.speech_log = SpeechLog(tmp_path)
            h.pipeline.turn_speaker.speak_turn(history_turns(_history())[0])
            await h.pipeline.turn_speaker.idle()
            return _named(h.frames)

    assert run(scenario()) == [(f"{TURN}#1", "a2"), (f"{TURN}#2", "a2")]  # only the answer


def test_a_reply_taken_up_mid_way_finishes_each_message_and_names_it(tmp_path):
    async def scenario():
        async with Harness(page=_page()) as h:
            h.pipeline.speech_log = SpeechLog(tmp_path)
            h.lane.open_turn_texts = lambda session_id: (TURN, [("a1", FIRST), ("a2", "Found the build file. All the tests")])
            speaker = TurnSpeaker(h.pipeline, asyncio.Queue(), lane=h.lane, conversation_id=THROWAWAY)
            speaker.start()
            await speaker.idle()
            await speaker.stop()
            return [text for text, _ in h.session.spoken], _named(h.frames)

    spoken, named = run(scenario())
    assert spoken == [FIRST, "Found the build file."]
    assert named == [(f"{TURN}#0", "a1"), (f"{TURN}#1", "a2")]


def test_chunked_media_carries_the_message_on_start_and_end(tmp_path):
    async def scenario():
        async with Harness(page=_page()) as h:
            await h.pipeline._send_media_bytes(mime="audio/ogg; codecs=opus", audio_bytes=b"x" * 700_000,
                                               generation=1, speech_id=f"{TURN}#3", speech_sequence=4000003,
                                               turn_id=TURN, message_id="a2")
            return h.frames

    frames = run(scenario())
    assert [f.get("messageId") for f in frames if f["event"] in ("media_start", "media_end")] == ["a2", "a2"]


def test_the_speech_list_carries_each_phrase_s_message(tmp_path):
    tail = [turn("t1", 10), assistant("a1", 12, "One:", "t1"), assistant("a2", 14, "Check the build file. Send the whole result.", "t1")]
    rpc = ScriptedOrca(tail=tail, older=[])
    lane = ChatLane(OrcaChat(rpc=rpc), allowed={THROWAWAY})
    guard, _ = create_app(port=8848, lane=lane, resources=FakeResources(), warm=False,
                          chat_voices=ChatVoices(tmp_path), speech_log=SpeechLog(tmp_path))
    with TestClient(guard, base_url="http://127.0.0.1:8848") as client:
        body = client.get(f"/api/sessions/{THROWAWAY}/speech").json()
    assert [(e["speechId"], e["turnId"], e["messageId"]) for e in body["speech"]] == [
        ("t1#0", "t1", "a1"), ("t1#1", "t1", "a2"), ("t1#2", "t1", "a2"),
    ]


def test_a_turn_with_no_text_items_names_no_message():
    assert [p.message for p in listed_phrases(HistoryTurn("t1", 10, "Check the build file. Send the whole result.", True))] == [None, None]
