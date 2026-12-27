"""When "Unknown voice" appears, and when it stays away (``fire_engine/voice_id_notice.py``)."""

from __future__ import annotations

import asyncio

import numpy as np
import pytest

from fire_engine import voice_id_controller, voice_id_notice
from fire_engine.voice_id_controller import LOCAL_PRINCIPAL, VoiceIdController
from fire_engine.voice_id_notice import CHUNK_S, Notice
from voice import voice_id
from voice.pipeline import SpeechState

ME = np.eye(1, 192, dtype=np.float32)


class _Day:
    """Sentences through one notice, chunk by chunk, with the time they take."""

    def __init__(self, *, works: bool) -> None:
        self.notice, self.now, self.shown = Notice(works=works), 0.0, []

    def _run(self, seconds: float, level: float, similarity, inside: bool, held: bool = False) -> None:
        for _ in range(round(seconds / CHUNK_S)):
            self.now += CHUNK_S
            before = self.notice.shown
            self.notice.hear(level, similarity, inside, self.now, held=held)
            if self.notice.shown and not before:
                self.shown.append(round(self.now))

    def refused(self, similarity: float = 0.1, seconds: float = 4.0) -> None:
        self._run(seconds, 0.9, similarity, False)
        self._run(2.0, 0.0, None, False)

    def let_in(self, similarity: float = 0.6) -> None:
        self._run(1.0, 0.9, 0.2, False)
        self._run(3.0, 0.9, similarity, True)
        self._run(2.0, 0.0, None, False)

    def silence(self, seconds: float) -> None:
        self._run(seconds, 0.0, None, False)


def test_a_recording_that_never_worked_says_so_at_the_first_refused_sentence():
    day = _Day(works=False)
    day.refused()
    assert day.shown == [5] and day.notice.shown


def test_a_long_message_is_told_while_it_is_spoken():
    day = _Day(works=False)
    day._run(12, 0.9, 0.1, False)
    assert day.shown == [10]


def test_other_people_never_show_it_once_the_recording_works():
    day = _Day(works=True)
    for _ in range(200):
        day.refused(0.3)
    assert day.shown == []


def test_a_working_recording_shows_it_only_for_two_near_matches_in_a_row():
    day = _Day(works=True)
    day.refused(0.36)
    assert day.shown == []
    day.silence(90)
    day.refused(0.36)
    assert day.shown == [], "a minute and a half later is not in a row"
    day.refused(0.36)
    assert len(day.shown) == 1


def test_never_while_the_owner_gets_through():
    for works in (True, False):
        day = _Day(works=works)
        for _ in range(20):
            day.let_in(0.45)
            for _ in range(5):
                day.refused(0.38)
        assert day.shown == []


def test_the_owner_getting_in_takes_it_away_at_once():
    day = _Day(works=False)
    day.refused()
    day._run(0.1, 0.9, 0.5, True)
    assert day.notice.shown is False


def test_it_goes_by_itself_and_waits_a_minute_before_it_comes_again():
    day = _Day(works=False)
    day.refused()
    day.silence(16)
    assert day.notice.shown is False
    for _ in range(20):
        day.refused()
    assert [b - a for a, b in zip(day.shown, day.shown[1:])] == [pytest.approx(78, abs=6)]


def test_a_word_or_a_cough_shows_nothing():
    day = _Day(works=False)
    for _ in range(20):
        day.refused(seconds=0.8)
    assert day.shown == []


def test_three_clear_sentences_are_a_recording_that_works():
    day = _Day(works=False)
    for _ in range(2):
        day.let_in(0.6)
    day.let_in(0.42)
    assert day.notice.works is False
    day.let_in(0.6)
    assert day.notice.works is True


@pytest.mark.parametrize("works", [True, False])
def test_a_push_to_talk_hold_that_never_got_in_says_so_at_the_release(works):
    day = _Day(works=works)
    day._run(1.0, 0.9, None, False, held=True)
    assert day.notice.shown is False
    day.notice.released(day.now)
    assert day.notice.shown is True
    day._run(1.0, 0.9, 0.5, True, held=True)
    day.notice.released(day.now)
    assert day.notice.shown is False
    day._run(2.0, 0.0, None, False, held=True)
    day.notice.released(day.now)
    assert day.notice.shown is False, "a silent hold refused nobody"


# ── on the voice socket ─────────────────────────────────────────────────────


class _Detector:
    voice_id_strategy = "faithful_pvad"
    state = SpeechState.QUIET

    class vad:
        smoothed_prob = 0.0

    def __init__(self) -> None:
        self.speaker_gate = None

    def set_speaker_gate(self, gate) -> None:
        self.speaker_gate = gate


@pytest.fixture
def wired(tmp_path, monkeypatch):
    monkeypatch.setattr(voice_id, "encoder_available", lambda: True)
    monkeypatch.setattr(voice_id, "_get_encoder", lambda: None)
    sent: list[dict] = []

    async def send(frame: dict) -> None:
        sent.append(frame)

    controller = VoiceIdController(send_json=send, state_root=tmp_path)
    return controller, sent, tmp_path


async def _speak(controller, seconds: float = 3.0) -> None:
    controller.detector.vad.smoothed_prob = 0.9
    for _ in range(round(seconds / CHUNK_S)):
        controller.watch(held=True)
        await controller.tell()


def test_the_page_is_told_when_it_comes_and_when_it_goes_and_never_between(wired, monkeypatch):
    controller, sent, root = wired
    monkeypatch.setattr(voice_id_notice, "SHOWN_S", 0.05)
    voice_id.save_embedding(root, LOCAL_PRINCIPAL, ME)
    controller.install_gate(_Detector())

    async def run():
        await _speak(controller)
        assert sent == []
        await controller.hold_ended(sent=True)
        await controller.tell()
        assert [f.get("unrecognised") for f in sent] == [True]
        await asyncio.sleep(0.2)  # no audio comes after a release: it goes by itself

    asyncio.run(run())
    assert [f.get("unrecognised") for f in sent] == [True, None]


def test_turned_off_right_there_it_is_gone(wired):
    controller, sent, root = wired
    voice_id.save_embedding(root, LOCAL_PRINCIPAL, ME)
    controller.install_gate(_Detector())
    controller.detector._voice_id_candidate = controller.detector._voice_id_candidate_prefix = []

    async def run():
        await _speak(controller)
        await controller.hold_ended(sent=True)
        voice_id.set_enabled(root, LOCAL_PRINCIPAL, False)
        await controller.apply_setting()

    asyncio.run(run())
    assert sent[0]["unrecognised"] is True
    assert "unrecognised" not in sent[-1] and sent[-1]["active"] is False


def test_with_voice_id_off_nothing_is_watched(wired):
    controller, sent, _root = wired
    assert controller.install_gate(_Detector()) is False

    async def run():
        await _speak(controller)
        await controller.hold_ended(sent=True)

    asyncio.run(run())
    assert sent == [] and controller._notice is None


def test_a_recording_that_works_is_remembered_for_that_recording_only(wired):
    controller, _sent, root = wired
    path = voice_id.save_embedding(root, LOCAL_PRINCIPAL, ME)
    controller.install_gate(_Detector())
    assert controller._notice.works is False
    controller._notice.works = True
    asyncio.run(controller.tell())
    controller.install_gate(_Detector())
    assert controller._notice.works is True
    voice_id.save_embedding(root, LOCAL_PRINCIPAL, np.eye(1, 192, k=1, dtype=np.float32))
    controller.install_gate(_Detector())
    assert controller._notice.works is False
    asyncio.run(controller.handle("enroll_clear"))
    assert list(path.parent.iterdir()) == []
