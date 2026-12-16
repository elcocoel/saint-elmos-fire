"""Orca's quiet marker is never said aloud.

The bug: after an Orca bot's turn ended, the voice said "no reply". A bot that ends its turn silently writes the literal
marker NO_REPLY as its last message. Fire's page hides it as Orca does (packages/transcript, "NO_REPLY" in
orca-transcript-layout.test.tsx), but the engine spoke the turn from its raw text. These mirror the page's cases for
the voice: live, speaking an unheard reply on select, and replay.
"""

from __future__ import annotations

import pytest

from conftest import THROWAWAY, run
from fire_engine.bot_quiet_result import is_quiet_bot_result, quiet_bot_result_text
from fire_engine.lane import AssistantItemDone, AssistantText, TurnStarted
from fire_engine.speech_log import SpeechLog, artifacts_after, history_turns, listed_phrases
from fire_engine.speech_text import prepare
from test_pipeline import Harness
from test_speech_identity import TURN, _assistant, _media, _page, _speak_turn, _turn_item
from test_speech_replay import ScriptedOrca, assistant, client_for, rendered, turn  # noqa: F401  (rendered: a fixture)

pytestmark = pytest.mark.usefixtures("only_kokoro")

REPORT = "The shortlist is ready."


def _spoken(h: Harness) -> list[str]:
    return [text for text, _ in h.session.spoken]


def _live(tmp_path, items, *, streaming: bool = True):
    """Speak one turn live; answer what was said, the media frames and the turn's settle frames."""
    async def scenario():
        async with Harness(page=_page(), phrase_streaming=streaming) as h:
            h.pipeline.speech_log = SpeechLog(tmp_path)
            await _speak_turn(h, items)
            return _spoken(h), _media(h.frames), h.events("turn_settled")

    return run(scenario())


# ─── the marker itself, as Orca reads it (bot-quiet-result.ts) ───


def test_the_marker_and_its_dressing_say_nothing_and_an_identifier_is_words():
    for marker in ("NO_REPLY", " **NO_REPLY** ", "`NO_REPLY`", "NO_REPLY.", "NO_REPLYgm"):
        assert is_quiet_bot_result(marker) and quiet_bot_result_text(marker) == "" and prepare(marker) == "", marker
    for words in ("NO_REPLY_TOKEN", "Set the flag to NO_REPLY"):
        assert not is_quiet_bot_result(words) and quiet_bot_result_text(words) == words, words
    assert quiet_bot_result_text("All set.\n\nNO_REPLY") == "All set."
    assert quiet_bot_result_text("All set. NO_REPLY") == "All set."
    assert quiet_bot_result_text("NO_REPLY\nAll set.") == "All set."


# ─── live: NO_REPLY: a settled bot turn says nothing ───


def test_a_turn_whose_answer_is_only_the_marker_says_nothing(tmp_path):
    spoken, media, _ = _live(tmp_path, [("a1", ["NO_", "REPLY"])])
    assert spoken == [] and media == []


def test_a_turn_whose_answer_is_only_the_marker_says_nothing_on_a_whole_answer_stack(tmp_path):
    spoken, media, _ = _live(tmp_path, [("a1", ["NO_", "REPLY"])], streaming=False)
    assert spoken == [] and media == []


# ─── live: NO_REPLY: a report before the marker is said without it ───


def test_a_report_before_the_marker_is_the_answer_and_is_said(tmp_path):
    # Before: the marker's message was the turn's answer, so the report was dropped as commentary and the marker said.
    spoken, _, settled = _live(tmp_path, [("a0", [REPORT]), ("a1", ["NO_REPLY"])])
    assert spoken == [REPORT]
    assert [f["messageId"] for f in settled] == ["a0"]


def test_a_report_before_the_marker_is_said_on_a_whole_answer_stack(tmp_path):
    spoken, _, _ = _live(tmp_path, [("a0", [REPORT]), ("a1", ["NO_REPLY"])], streaming=False)
    assert spoken == [REPORT]


def test_a_report_and_its_marker_in_one_message_say_the_report(tmp_path):
    assert _live(tmp_path, [("a1", ["All set.\n\n", "NO_REPLY"])])[0] == ["All set."]
    assert _live(tmp_path, [("a1", ["All set. ", "NO_REPLY"])])[0] == ["All set."]
    assert _live(tmp_path, [("a1", ["All set. ", "NO_REPLY"])], streaming=False)[0] == ["All set."]


# ─── live: NO_REPLY: a marker arriving while the turn still works is never said ───


def test_a_marker_arriving_while_the_turn_streams_is_never_said(tmp_path):
    async def scenario():
        async with Harness(page=_page()) as h:
            h.pipeline.speech_log = SpeechLog(tmp_path)
            q = h.pipeline._lane_queue
            q.put_nowait(TurnStarted(THROWAWAY, TURN))
            for delta, text in (("NO_", "NO_"), ("REP", "NO_REP"), ("LY", "NO_REPLY")):
                q.put_nowait(AssistantText(THROWAWAY, TURN, "a1", delta, text))
            q.put_nowait(AssistantItemDone(THROWAWAY, TURN, "a1", "NO_REPLY"))  # the message ends; the turn works on
            q.put_nowait(AssistantText(THROWAWAY, TURN, "a2", "Checking the queue now. It", "Checking the queue now. It"))
            await h.pipeline.turn_speaker.idle()
            return _spoken(h)

    assert run(scenario()) == ["Checking the queue now."]


# ─── speaking an unheard reply on select ───


def _select(tmp_path, items) -> tuple[int, list[str]]:
    async def scenario():
        async with Harness(page=_page()) as h:
            h.pipeline.speech_log = SpeechLog(tmp_path)
            queued = h.pipeline.turn_speaker.speak_turn(history_turns(items)[0])
            await h.pipeline.turn_speaker.idle()
            return queued, _spoken(h)

    return run(scenario())


def test_an_unheard_quiet_turn_says_nothing_on_select(tmp_path):
    assert _select(tmp_path, [_turn_item(done=True), _assistant("a1", 41, "NO_REPLY")]) == (0, [])


def test_an_unheard_report_before_the_marker_is_said_on_select(tmp_path):
    items = [_turn_item(done=True), _assistant("a0", 41, REPORT), _assistant("a1", 43, "NO_REPLY")]
    assert _select(tmp_path, items) == (1, [REPORT])
    assert _select(tmp_path, [_turn_item(done=True), _assistant("a1", 41, "All set. NO_REPLY")])[1] == ["All set."]


# ─── replay ───


def test_replay_never_lists_the_marker_and_keeps_the_live_names(tmp_path):
    turns = history_turns([_turn_item(done=True), _assistant("a0", 41, REPORT), _assistant("a1", 43, "NO_REPLY")])
    assert [(p.index, p.text, p.message) for p in listed_phrases(turns[0])] == [(0, REPORT, "a0")]
    assert [a.speech_id for a in artifacts_after(turns, {})] == [f"{TURN}#0"]


def test_replay_renders_a_report_without_its_marker(tmp_path, rendered):  # noqa: F811
    rpc = ScriptedOrca(older=[], tail=[turn("t1", 5), assistant("a1", 6, "All set. NO_REPLY", "t1"),
                                       turn("t2", 7), assistant("a2", 8, "NO_REPLY", "t2")])
    client, _ = client_for(rpc, tmp_path)
    with client:
        listed = [e["speechId"] for e in client.get(f"/api/sessions/{THROWAWAY}/speech").json()["speech"]]
        fetched = client.get(f"/api/sessions/{THROWAWAY}/speech/t1%230")
        quiet = client.get(f"/api/sessions/{THROWAWAY}/speech/t2%230")
    assert listed == ["t1#0"]
    assert fetched.status_code == 200 and quiet.status_code == 404
    assert rendered == [("All set.", "af_heart")]


def test_words_that_mention_the_marker_are_said_whole(tmp_path):
    spoken, _, _ = _live(tmp_path, [("a1", ["Set the reply flag to NO_REPLY for bots."])])
    assert spoken == ["Set the reply flag to NO_REPLY for bots."]
