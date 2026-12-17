"""Play and Resume wait for the person to finish, as a live phrase does.

A replayed or resumed phrase is sounded by the page, which takes the voice's floor and stops streaming the mic. Taken
while an utterance was open, the utterance never ended and no talk-over of the reply was ever heard. So the page asks
first (``GET /api/sessions/{id}/speech-floor``), and the engine answers by the rule live phrases have
(``voice_floor.py``): the same wait, the same limits, no second copy.
"""

from __future__ import annotations

import asyncio
import time

import httpx

from conftest import THROWAWAY, FakeResources, run
from fire_engine import voice_floor
from fire_engine.app import create_app
from test_pipeline import Harness
from test_voice_floor import SILENCE, SPEECH, WORDS, fake_mic, hear, speak_on

BASE = "http://127.0.0.1:8848"
ROUTE = f"/api/sessions/{THROWAWAY}/speech-floor"


class Page:
    """The page's side: presses Play (asks for the floor) on the real app, around a real pipeline with a fake mic."""

    def __init__(self, h: Harness) -> None:
        self.h = h
        guard, app = create_app(port=8848, lane=h.lane, resources=FakeResources(), warm=False)
        self.app = app
        app.state.voice.pipeline = h.pipeline
        self.http = httpx.AsyncClient(transport=httpx.ASGITransport(app=guard), base_url=BASE)

    def play(self) -> asyncio.Task:
        return asyncio.create_task(self.http.get(ROUTE))


async def soon(task: asyncio.Task, within: float = 3.0) -> float:
    started = time.monotonic()
    answer = await asyncio.wait_for(task, timeout=within)
    assert answer.status_code == 204, answer.text
    return time.monotonic() - started


def test_play_waits_until_the_utterance_has_ended_and_the_words_go_once():
    async def scenario():
        async with Harness() as h:
            vad, page = fake_mic(h), Page(h)
            h.session.transcripts = [WORDS]
            await h.pipeline.handle_message({"event": "start"})
            await h.say("an earlier turn")
            await h.pipeline.turn_speaker.idle()
            await h.pipeline.handle_message({"event": "stop", "target": "playback", "source": "operator"})
            h.session.transcripts = [WORDS]
            h.chat.sent.clear()
            await hear(h, vad, SPEECH, 20)  # a reply stopped earlier must not let Play through
            play = page.play()
            await speak_on(h, vad, 0.4)  # words said during the wait
            during = play.done()
            await hear(h, vad, SILENCE, 40, pause=0.005)
            await soon(play)
            return during, h

    during, h = run(scenario())
    assert during is False, "Play had the floor while the user was speaking"
    assert h.chat.sent == [(THROWAWAY, WORDS)]  # neither lost nor sent twice
    assert h.pipeline.detector.state.value == "quiet"


def test_play_after_the_words_waits_out_the_end_of_turn():
    # The last word is over and the detector still waits for more: the utterance is open, so Play waits.
    async def scenario():
        async with Harness() as h:
            vad, page = fake_mic(h), Page(h)
            h.session.transcripts = [WORDS]
            await h.pipeline.handle_message({"event": "start"})
            await hear(h, vad, SPEECH, 20)
            await hear(h, vad, SILENCE, 1)
            assert h.pipeline.detector.state.value != "quiet"
            play = page.play()
            await asyncio.sleep(0.1)
            during = play.done()
            await hear(h, vad, SILENCE, 40, pause=0.005)
            await soon(play)
            return during

    assert run(scenario()) is False


def test_nobody_speaking_play_is_answered_at_once():
    async def scenario():
        async with Harness() as h:
            vad, page = fake_mic(h), Page(h)
            await h.pipeline.handle_message({"event": "start"})
            await hear(h, vad, SILENCE, 5)
            await soon(page.play())  # the first call builds the app's routes
            return await soon(page.play())

    assert run(scenario()) < 0.1


def test_voice_never_started_answers_at_once():
    async def scenario():
        async with Harness() as h:
            page = Page(h)
            await soon(page.play(), 1)  # a pipeline that isn't listening
            page.app.state.voice.pipeline = None
            await soon(page.play(), 1)  # no voice socket at all

    run(scenario())


def test_a_muted_mic_or_voice_off_cannot_hold_play(monkeypatch):
    monkeypatch.setattr(voice_floor, "FRAMES_STALE_S", 0.2)

    async def scenario():
        async with Harness() as h:
            vad, page = fake_mic(h), Page(h)
            await h.pipeline.handle_message({"event": "start"})
            await hear(h, vad, SPEECH, 20)  # mid-utterance, then no frame and no end signal
            await soon(page.play(), 1)
            await hear(h, vad, SPEECH, 5)
            play = page.play()
            await asyncio.sleep(0.05)
            assert not play.done()
            await h.pipeline.handle_message({"event": "stop", "target": "listening"})
            await soon(play, 1)

    run(scenario())


def test_a_cough_holds_play_only_until_the_detector_lets_go():
    async def scenario():
        async with Harness() as h:
            vad, page = fake_mic(h), Page(h)
            await h.pipeline.handle_message({"event": "start"})
            await hear(h, vad, SPEECH, 2)
            play = page.play()
            await hear(h, vad, SILENCE, 60, pause=0.005)
            await soon(play, 1)
            return h

    assert run(scenario()).chat.sent == []


def test_the_socket_closing_lets_play_go():
    async def scenario():
        async with Harness() as h:
            vad, page = fake_mic(h), Page(h)
            await h.pipeline.handle_message({"event": "start"})
            await hear(h, vad, SPEECH, 20)
            play = page.play()
            await speak_on(h, vad, 0.05)
            assert not play.done()
            h.pipeline._transport_detached = True
            await soon(play, 0.5)

    run(scenario())


def test_dictation_holds_play_too():
    # Dictation and the Dictate shortcut: the words go to the composer, and an open utterance is as open.
    async def scenario():
        async with Harness() as h:
            vad, page = fake_mic(h), Page(h)
            h.session.transcripts = [WORDS]
            await h.pipeline.handle_message({"event": "dispatch", "mode": "manual"})
            await h.pipeline.handle_message({"event": "start"})
            await hear(h, vad, SPEECH, 20)
            play = page.play()
            await speak_on(h, vad, 0.2)
            during = play.done()
            await hear(h, vad, SILENCE, 40, pause=0.005)
            await soon(play)
            return during, h

    during, h = run(scenario())
    assert during is False and h.chat.sent == []


def test_push_to_talk_holds_play_until_the_release():
    async def scenario():
        async with Harness() as h:
            vad, page = fake_mic(h), Page(h)
            h.session.transcripts = [WORDS]
            await h.pipeline.handle_message({"event": "dispatch", "mode": "release"})
            await h.pipeline.handle_message({"event": "start"})
            await hear(h, vad, SPEECH, 20)
            play = page.play()
            await hear(h, vad, SILENCE, 60, pause=0.01)  # a pause inside the hold
            during = play.done()
            await h.pipeline.handle_message({"event": "flush", "id": "ptt-1"})
            await soon(play)
            return during, h

    during, h = run(scenario())
    assert during is False and h.chat.sent == [(THROWAWAY, WORDS)]


def test_a_chat_that_is_not_the_lanes_is_refused():
    async def scenario():
        async with Harness() as h:
            page = Page(h)
            h.lane.allowed = {THROWAWAY}
            return await page.http.get("/api/sessions/claude_00000000_0000_0000_0000_000000000000/speech-floor")

    assert run(scenario()).status_code in (403, 404)


def test_a_page_that_hangs_up_ends_the_wait(monkeypatch):
    # Stop or Pause during the wait: the page drops the request, and the engine stops asking.
    ended = asyncio.Event()

    async def forever(pipeline, generation):
        try:
            await asyncio.sleep(60)
        finally:
            ended.set()

    monkeypatch.setattr(voice_floor, "wait_for_the_floor", forever)

    async def scenario():
        async with Harness() as h:
            page = Page(h)
            gone = asyncio.Event()

            async def receive():
                if not hasattr(receive, "sent"):
                    receive.sent = True
                    return {"type": "http.request", "body": b"", "more_body": False}
                await gone.wait()
                return {"type": "http.disconnect"}

            async def send(_message): ...

            scope = {"type": "http", "asgi": {"version": "3.0"}, "http_version": "1.1", "method": "GET",
                     "scheme": "http", "path": ROUTE, "raw_path": ROUTE.encode(), "query_string": b"",
                     "headers": [(b"host", b"127.0.0.1:8848")], "client": ("127.0.0.1", 1),
                     "server": ("127.0.0.1", 8848), "root_path": ""}
            asking = asyncio.create_task(page.app(scope, receive, send))
            await asyncio.sleep(0.2)
            assert not asking.done()
            gone.set()
            await asyncio.wait_for(ended.wait(), timeout=1)
            await asyncio.wait_for(asking, timeout=1)

    run(scenario())
