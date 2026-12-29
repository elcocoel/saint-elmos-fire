"""The numbers of the last sentences (fire_engine/speech_numbers.py): a time for each step of the voice loop, read beside work
that happens anyway, in one small file that never grows and holds no word."""
from __future__ import annotations

import asyncio
import json
import time

import numpy as np
import pytest

from conftest import run
from fire_engine import speech_numbers
from fire_engine.speech_numbers import KEEP, Heard
from fire_engine.voice_id_notice import CHUNK_S, Notice
from test_pipeline import Harness
from test_voice_floor import SILENCE, SPEECH, WORDS, fake_mic, hear, unrequested_turn

MODE = {"event": "dispatch", "mode": "auto"}


@pytest.fixture(autouse=True)
def fresh(tmp_path, monkeypatch):
    """A folder of its own, and nothing left for the next test."""
    monkeypatch.setattr(speech_numbers, "_file", None)
    speech_numbers.keep_in(tmp_path)
    yield tmp_path
    written()
    monkeypatch.setattr(speech_numbers, "_file", None)
    for kept in (speech_numbers.heard, speech_numbers.spoken, speech_numbers.checks, speech_numbers.turned_away):
        kept.clear()
    speech_numbers.pipeline = None


def written() -> None:
    speech_numbers._writer.submit(lambda: None).result(5)


def kept(folder) -> dict:
    written()
    return json.loads((folder / speech_numbers.FILE).read_text(encoding="utf-8"))


async def sentence(h: Harness, vad, *, mode=MODE) -> None:
    await h.pipeline.handle_message(mode)
    await h.pipeline.handle_message({"event": "start"})
    await hear(h, vad, SPEECH, 25)
    await hear(h, vad, SILENCE, 260, pause=0.0005)  # the longest wait ends the turn: no turn model here


def test_a_sentence_has_a_time_for_each_step_of_the_loop(fresh):
    async def scenario():
        async with Harness() as h:
            vad = fake_mic(h)
            h.session.transcripts = [WORDS]
            h.session.on_speak = lambda text, _voice: speech_numbers.note_spoken(1.2, "kitten", len(text))
            await sentence(h, vad)
            await asyncio.sleep(0.05)
            unrequested_turn(h)
            await h.pipeline.turn_speaker.idle()
            floor = {"event": "talk_over", "at": "floor"}
            await h.pipeline.handle_message(floor)  # the page sounds it
            await h.pipeline.handle_message(floor)  # it fell silent before the second phrase, and went on
            await h.pipeline.handle_message(floor)  # and a press of Play later is no gap
            await h.pipeline.handle_message({"event": "stop", "target": "playback", "source": "barge"})
            return h.chat.sent

    assert [words for _chat, words in run(scenario())] == [WORDS]
    (one,) = speech_numbers.heard
    assert one.mode == "open" and one.end_by == speech_numbers.BY_WAIT and one.voice == "kitten" and one.voice_s == 1.2
    assert 0 < one.words_s < one.end_s and 0.04 < one.agent_s and one.end_s + one.agent_s <= one.answer_s
    assert one.play_s >= 0 and one.stopped == "barge" and one.id_s is None  # Voice ID is off
    row, = kept(fresh)["heard"]
    assert WORDS not in json.dumps(kept(fresh)) and not set(speech_numbers.CLOCKS) & set(row)


def test_dictation_has_no_answer(fresh):
    async def scenario():
        async with Harness() as h:
            vad = fake_mic(h)
            h.session.transcripts = [WORDS]
            await sentence(h, vad, mode={"event": "dispatch", "mode": "manual"})

    run(scenario())
    (one,) = speech_numbers.heard
    assert (one.mode, one.agent_s, one.answer_s, one.play_s) == ("dictation", None, None, None) and one.end_s > 0


def test_the_turn_ended_by_the_model_says_so():
    async def scenario():
        async with Harness() as h:
            h.pipeline.detector._eou_last_conf = 0.95
            sure = h.pipeline._ended_by()
            h.pipeline.detector._eou_last_conf = 0.4
            return sure, h.pipeline._ended_by()

    assert run(scenario()) == (speech_numbers.BY_MODEL, speech_numbers.BY_WAIT)


class Unsure:
    """A turn model that is asked, and is sure at the third time of a sentence, or never."""
    available, audio_buffer = True, np.zeros(0, dtype=np.float32)
    add_audio = has_enough_audio = lambda self, *_: True

    def __init__(self, sure_at: int | None) -> None:
        self.sure_at, self.asked = sure_at, 0

    def reset(self) -> None:
        self.asked = 0

    def detect(self) -> dict:
        self.asked += 1
        time.sleep(0.002)
        sure = self.sure_at is not None and self.asked >= self.sure_at
        return {"ended": sure, "confidence": 0.95 if sure else 0.4}


@pytest.mark.parametrize("sure_at, asks, by", [(3, 3, speech_numbers.BY_MODEL), (None, 188, speech_numbers.BY_WAIT)])
def test_how_often_the_model_was_asked_and_what_one_ask_took(fresh, sure_at, asks, by):
    async def scenario():
        async with Harness() as h:
            vad = fake_mic(h)
            h.session.transcripts = [WORDS, WORDS]
            h.pipeline.detector.eou = Unsure(sure_at)
            h.pipeline._clock_asks(h.pipeline.detector.eou)
            await sentence(h, vad)
            await sentence(h, vad)

    run(scenario())
    assert [(one.asks, one.end_by) for one in speech_numbers.heard] == [(asks, by)] * 2  # each sentence its own
    assert all(0.002 <= one.ask_s < 0.02 for one in speech_numbers.heard)
    assert [row["asks"] for row in kept(fresh)["heard"]] == [asks] * 2


def test_without_a_turn_model_there_are_no_asks():
    async def scenario():
        async with Harness() as h:
            vad = fake_mic(h)
            h.session.transcripts = [WORDS]
            await sentence(h, vad)

    run(scenario())
    assert [(one.asks, one.ask_s) for one in speech_numbers.heard] == [(None, None)]


def test_a_gap_and_a_late_answer():
    one = Heard(2.0, 0.0, 0.1, cut_at=100.0)
    one.answered(100.0 + speech_numbers.ANSWER_WITHIN_S + 1)
    assert one.answer_s is None
    one.answered(103.0)
    one.sounding(103.2)
    one.sounding(104.0)  # nothing new was sent: someone pressed Play
    assert one.play_s == pytest.approx(0.2) and one.gaps == 0
    one.more = True
    one.sounding(105.0)
    assert one.gaps == 1


def test_the_file_keeps_the_last_ones_over_a_restart_and_never_grows(fresh, monkeypatch):
    monkeypatch.setattr(speech_numbers, "in_front", lambda: False)
    sizes = []
    for index in range(3 * KEEP):
        speech_numbers.note_heard(Heard(float(index), 0.0, 0.1, cut_at=1.0), "parakeet_unified_pvad")
        speech_numbers.note_spoken(1.0, "kitten", index)
        if index >= KEEP:
            written()
            sizes.append((fresh / speech_numbers.FILE).stat().st_size)
    speech_numbers.note_check("kitten", 2.5)
    before = kept(fresh)
    assert max(sizes) - min(sizes) < 200 and len(before["heard"]) == len(before["spoken"]) == KEEP
    monkeypatch.setattr(speech_numbers, "_file", None)  # the engine starts anew
    speech_numbers.keep_in(fresh)
    assert [one.sound_s for one in speech_numbers.heard] == [float(index) for index in range(2 * KEEP, 3 * KEEP)]
    assert speech_numbers.heard[-1].listener == "parakeet" and speech_numbers.heard[-1].front is False
    assert speech_numbers.checks["kitten"]["took_s"] == 2.5 and speech_numbers.pipeline == "parakeet_unified_pvad"


@pytest.mark.parametrize("damaged", ["", "[]", "{}", '{"heard": [{"no": 1}], "spoken": [], "checks": {}, "turned_away": {}, "pipeline": null}'])
def test_a_damaged_file_begins_again(tmp_path, monkeypatch, damaged):
    folder = tmp_path / "other"
    folder.mkdir()
    (folder / speech_numbers.FILE).write_text(damaged, encoding="utf-8")
    speech_numbers.keep_in(folder)
    assert not speech_numbers.heard and not speech_numbers.checks
    speech_numbers.note_spoken(1.0, "kitten", 3)
    assert len(kept(folder)["spoken"]) == 1


def test_what_voice_id_turned_away_is_counted_and_nothing_else_is_kept(fresh, monkeypatch):
    def say(notice, seconds, level, inside, held=False):
        for index in range(round(seconds / CHUNK_S)):
            notice.hear(level, 0.1, inside, index * CHUNK_S, held=held)

    notice = Notice(works=True)
    say(notice, 3, 0.9, False), say(notice, 2, 0.0, False)
    assert speech_numbers.turned_away["count"] == 1 and not notice.shown  # not worth a line on screen, and still counted
    say(notice, 3, 0.9, True), say(notice, 2, 0.0, False)
    assert speech_numbers.turned_away["count"] == 1  # let in
    say(notice, 1, 0.9, False, held=True)
    notice.released(9.0)
    assert speech_numbers.turned_away["count"] == 2  # a hold of Push to Talk that never got in
    assert set(kept(fresh)["turned_away"]) == {"count", "at", "release"}
    monkeypatch.setattr(speech_numbers, "release", lambda: "0.2.999")
    speech_numbers.note_turned_away()
    assert speech_numbers.turned_away["count"] == 1  # another version of Fire begins its own count
