"""The log line for a possible talk-over the engine never confirmed (``fire_engine/talk_over.py``)."""

from __future__ import annotations

import logging

from conftest import THROWAWAY, run
from fire_engine import talk_over
from test_pipeline import Harness
from test_speech_replay import BASE, OTHER, ScriptedOrca, client_for
from test_voice_floor import SILENCE, SPEECH, fake_mic, hear

END = {"event": "talk_over", "at": "unconfirmed", "ended": "no-answer", "started": "play", "reply_s": 6.04,
       "level_db": -24.31, "length_s": 0.864}


def lines(caplog) -> list[str]:
    return [r.getMessage() for r in caplog.records if "talk-over not confirmed" in r.getMessage()]


def test_the_line_says_what_the_detector_was_doing(caplog):
    async def scenario():
        async with Harness() as h:
            vad = fake_mic(h)
            await h.pipeline.handle_message({"event": "dispatch", "mode": "manual"})
            await h.pipeline.handle_message({"event": "start"})
            await hear(h, vad, SPEECH, 20)  # an utterance left open as the reply took the floor
            await h.pipeline.handle_message({"event": "talk_over", "at": "floor"})
            await h.pipeline.handle_message({"event": "talk_over", "at": "sound"})
            h.frames.clear()
            await h.pipeline.handle_message(END)
            return [f for f in h.frames if f["event"] != "metrics"]  # the open utterance's own transcription

    with caplog.at_level(logging.INFO):
        assert run(scenario()) == []  # nothing goes back to the page
    assert lines(caplog) == [
        f"voice talk-over not confirmed: chat={THROWAWAY} started=play mode=dictation reply=6.0s "
        "detector_at_floor=speaking detector_at_sound=speaking level=-24.3dBFS length=0.86s ended=no-answer"]


def test_each_state_is_read_when_its_frame_comes(caplog):
    async def scenario():
        async with Harness() as h:
            vad = fake_mic(h)
            await h.pipeline.handle_message({"event": "start"})
            await h.pipeline.handle_message({"event": "talk_over", "at": "floor"})
            await hear(h, vad, SPEECH, 20)
            await h.pipeline.handle_message({"event": "talk_over", "at": "sound"})
            await hear(h, vad, SILENCE, 3)
            await h.pipeline.handle_message(END)

    with caplog.at_level(logging.INFO):
        run(scenario())
    assert "mode=open" in lines(caplog)[0]
    assert "detector_at_floor=quiet detector_at_sound=speaking" in lines(caplog)[0]


def test_a_frame_that_cannot_be_read_never_reaches_the_voice_or_the_log(caplog, monkeypatch):
    async def scenario():
        async with Harness() as h:
            for frame in ({}, {"at": 7}, {"at": "floor", "words": "x"},
                          {"at": "unconfirmed", "started": "some words the user said", "ended": ["x"],
                           "level_db": "some words", "length_s": float("nan"), "reply_s": True}):
                await h.pipeline.handle_message({"event": "talk_over", **frame})
            monkeypatch.setattr(talk_over, "speaking_mode", lambda _p: 1 / 0)
            await h.pipeline.handle_message(END)

    with caplog.at_level(logging.INFO):
        run(scenario())
    assert len(lines(caplog)) == 1 and "some words" not in caplog.text
    assert "started=unknown" in lines(caplog)[0] and "level=unknown length=unknown ended=unknown" in lines(caplog)[0]


def test_pause_and_resume_are_one_line_each(tmp_path, caplog):
    client, _ = client_for(ScriptedOrca(), tmp_path)
    path, origin = f"/api/sessions/{THROWAWAY}/speech-playback", {"Origin": BASE}
    with client, caplog.at_level(logging.INFO):
        for event in ("paused", "resumed"):
            assert client.post(path, json={"event": event, "speechId": "t1#1"}, headers=origin).status_code == 204
        assert client.post(path, json={"event": "some words"}, headers=origin).status_code == 400
        assert client.post(path.replace(THROWAWAY, OTHER), json={"event": "paused"}, headers=origin).status_code == 403
    said = [r.getMessage() for r in caplog.records if r.getMessage().startswith("voice reply ")]
    assert said == [f"voice reply paused: speech=t1#1 session={THROWAWAY}",
                    f"voice reply resumed: speech=t1#1 session={THROWAWAY}"]


def test_speech_over_a_reply_the_page_does_not_hold_names_the_holder_and_the_key(caplog):
    unheld = {"event": "talk_over", "at": "unheld", "holder": "http://127.0.0.1:18848/runtime-doors/b::b",
              "key": "http://127.0.0.1:18848/runtime-doors/a::a", "own": False, "started": "live", "reply_s": 12.34}

    async def scenario():
        async with Harness() as h:
            vad = fake_mic(h)
            await h.pipeline.handle_message({"event": "start"})
            await hear(h, vad, SPEECH, 20)
            h.frames.clear()
            await h.pipeline.handle_message(unheld)
            await h.pipeline.handle_message({**unheld, "holder": "some words the user said <x>", "key": 7, "own": "yes"})
            return [f for f in h.frames if f["event"] != "metrics"]

    with caplog.at_level(logging.INFO):
        assert run(scenario()) == []  # nothing goes back to the page
    said = [r.getMessage() for r in caplog.records if "talk-over unheld" in r.getMessage()]
    assert said[0] == (f"voice talk-over unheld: chat={THROWAWAY} started=live mode=open reply=12.3s own=False "
                       "holder=http://127.0.0.1:18848/runtime-doors/b::b key=http://127.0.0.1:18848/runtime-doors/a::a "
                       "detector=speaking")
    assert "holder=unknown key=unknown" in said[1] and "own=False" in said[1] and "some words" not in caplog.text
