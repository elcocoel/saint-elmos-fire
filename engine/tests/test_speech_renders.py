"""No double renders: a replay fetch of a phrase being spoken, or just spoken, reuses
that render instead of rendering it again.

Without it, speak-on-select speaking a reply while the page fetches its Replay renders each phrase twice, the renders
queued behind each other on the one voice engine, and they slow to 3-5 s.
"""

from __future__ import annotations

import asyncio
import threading

import httpx
import pytest

from conftest import THROWAWAY, FakeResources, run
from fire_engine import speech_renders
from fire_engine.app import create_app
from fire_engine.chat_voices import ChatVoices
from fire_engine.lane import ChatLane
from fire_engine.orca_chat import OrcaChat
from fire_engine.speech_log import SpeechLog
from fire_engine.stacks.pvad import PvadSession
from test_speech_replay import ScriptedOrca, assistant, turn

pytestmark = pytest.mark.usefixtures("only_kokoro")
BASE = "http://127.0.0.1:8848"
TAIL = [turn("t1", 10), assistant("a1", 12, "Open the report file. Read the whole result.", "t1")]


class SlowRender:
    """Kokoro's render, held at a gate so a test can act while it is in flight."""

    def __init__(self) -> None:
        self.calls: list[tuple[str, str | None]] = []
        self.gate = threading.Event()

    def __call__(self, text, voice="af_heart", voice_id=None, **_):
        self.calls.append((text, voice_id))
        self.gate.wait(5)
        return b"OggS-fake-" + text.encode()


@pytest.fixture
def slow_render(monkeypatch):
    render = SlowRender()
    from fire_engine import speech_text

    monkeypatch.setattr(speech_text, "render_kokoro_bytes", render)
    return render


def _app(tmp_path, resources):
    lane = ChatLane(OrcaChat(rpc=ScriptedOrca(tail=TAIL, older=[])), allowed={THROWAWAY})
    guard, _ = create_app(port=8848, lane=lane, resources=resources, warm=False,
                          chat_voices=ChatVoices(tmp_path), speech_log=SpeechLog(tmp_path))
    return httpx.AsyncClient(transport=httpx.ASGITransport(app=guard), base_url=BASE)


async def _speak(resources, text: str, sent: list[bytes], cancelled=lambda: False) -> bool:
    async def send_media(audio: bytes, mime: str, generation: int) -> bool:
        sent.append(audio)
        return True

    async def send_json(payload):
        return True

    session = PvadSession(send_json=send_json, resources=resources)
    return await session.speak(text, generation=1, send_media=send_media, cancelled=cancelled)


async def _until(condition, limit_s: float = 2.0) -> None:
    for _ in range(int(limit_s / 0.01)):
        if condition():
            return
        await asyncio.sleep(0.01)
    raise AssertionError("timed out")


def test_a_replay_fetch_of_a_phrase_being_spoken_waits_for_that_render(tmp_path, slow_render):
    async def scenario():
        resources = FakeResources()
        sent: list[bytes] = []
        async with _app(tmp_path, resources) as client:
            live = asyncio.create_task(_speak(resources, "Open the report file.", sent))
            await _until(lambda: len(slow_render.calls) == 1)          # the live render is in flight
            fetch = asyncio.create_task(client.get(f"/api/sessions/{THROWAWAY}/speech/t1%230"))
            await asyncio.sleep(0.2)                                    # the replay fetch has arrived and waits
            slow_render.gate.set()
            await live
            response = await fetch
        return sent, response

    sent, response = run(scenario())
    assert slow_render.calls == [("Open the report file.", "af_heart")], "the phrase was rendered twice"
    assert response.status_code == 200 and response.content == sent[0]


def test_a_phrase_just_spoken_is_replayed_by_a_fresh_render(tmp_path, slow_render):
    slow_render.gate.set()

    async def scenario():
        resources = FakeResources()
        sent: list[bytes] = []
        async with _app(tmp_path, resources) as client:
            await _speak(resources, "Open the report file.", sent)
            response = await client.get(f"/api/sessions/{THROWAWAY}/speech/t1%230")
        return sent, response

    sent, response = run(scenario())
    # Every Replay renders again from the text; the finished render is not kept.
    assert slow_render.calls == [("Open the report file.", "af_heart"), ("Open the report file.", "af_heart")]
    assert response.status_code == 200


def test_two_replays_in_a_row_each_render_again(tmp_path, slow_render):
    slow_render.gate.set()

    async def scenario():
        async with _app(tmp_path, FakeResources()) as client:
            return [await client.get(f"/api/sessions/{THROWAWAY}/speech/t1%230") for _ in range(2)]

    first, second = run(scenario())
    assert first.status_code == second.status_code == 200
    assert slow_render.calls == [("Open the report file.", "af_heart")] * 2, "the second press was served from a kept render"


def test_a_phrase_replayed_first_is_spoken_from_that_render(tmp_path, slow_render):
    # Speak-on-select queues the reply's phrases one by one; the page's Replay may ask for a later one first.
    async def scenario():
        resources = FakeResources()
        sent: list[bytes] = []
        async with _app(tmp_path, resources) as client:
            fetch = asyncio.create_task(client.get(f"/api/sessions/{THROWAWAY}/speech/t1%231"))
            await _until(lambda: len(slow_render.calls) == 1)
            live = asyncio.create_task(_speak(resources, "Read the whole result.", sent))
            await asyncio.sleep(0.2)
            slow_render.gate.set()
            response = await fetch
            await live
        return sent, response

    sent, response = run(scenario())
    assert slow_render.calls == [("Read the whole result.", "af_heart")]
    assert sent == [response.content]


def test_another_voice_or_other_words_render_afresh(tmp_path, slow_render):
    slow_render.gate.set()

    async def scenario():
        resources = FakeResources()
        renders = speech_renders.renders_for(resources)

        async def make(text, voice):
            return await renders.render(voice, text, lambda: asyncio.sleep(0, result=f"{voice}:{text}".encode()))

        return [await make("One.", "af_heart"), await make("One.", "am_eric"), await make("Two.", "af_heart"),
                await make("One.", "af_heart")], renders.started

    audio, started = run(scenario())
    assert audio == [b"af_heart:One.", b"am_eric:One.", b"af_heart:Two.", b"af_heart:One."]
    assert started == 4  # nothing is kept: the last One. renders again


def test_a_finished_render_is_not_kept_each_ask_renders_again():
    async def scenario():
        renders = speech_renders.PhraseRenders()
        made: list[str] = []

        async def make():
            made.append("x")
            return b"audio"

        for _ in range(3):
            await renders.render("v", "One.", make)
        return made

    assert run(scenario()) == ["x", "x", "x"]


def test_a_stopped_phrase_s_render_is_dropped_unless_someone_else_waits_for_it():
    async def scenario():
        renders = speech_renders.PhraseRenders()
        gate = asyncio.Event()
        cancelled: list[str] = []

        async def make():
            try:
                await gate.wait()
                return b"audio"
            except asyncio.CancelledError:
                cancelled.append("render")
                raise

        alone = asyncio.create_task(renders.render("v", "One.", make))
        await asyncio.sleep(0)
        alone.cancel()                       # Stop: nobody else wants it, so the render goes too
        with pytest.raises(asyncio.CancelledError):
            await alone
        await asyncio.sleep(0)
        first = asyncio.create_task(renders.render("v", "Two.", make))
        second = asyncio.create_task(renders.render("v", "Two.", make))
        await asyncio.sleep(0)
        first.cancel()                       # one stopped, one still waiting: the render goes on
        await asyncio.sleep(0)
        gate.set()
        return cancelled, await second, renders.started

    cancelled, audio, started = run(scenario())
    assert cancelled == ["render"]
    assert audio == b"audio" and started == 2


def test_renders_run_one_at_a_time_and_a_dropped_one_never_starts():
    """Jumping around a replay must not leave renders jumped away from queued ahead of the phrase
    jumped to. A render waits its turn in the engine; one nobody waits for any more is dropped before it starts."""
    async def scenario():
        renders = speech_renders.PhraseRenders()
        started: list[str] = []
        gate = asyncio.Event()

        def make(word):
            async def go():
                started.append(word)
                await gate.wait()
                return word.encode()
            return go

        asked = {w: asyncio.create_task(renders.render("v", w, make(w))) for w in ("One.", "Two.", "Three.", "Four.")}
        await asyncio.sleep(0.05)
        assert started == ["One."], "two renders ran at once"
        for word in ("Two.", "Three."):          # the page jumped away from them
            asked[word].cancel()
        await asyncio.sleep(0.05)
        gate.set()
        done = await asyncio.gather(asked["One."], asked["Four."])
        return started, done

    started, done = run(scenario())
    assert started == ["One.", "Four."], f"a dropped render ran: {started}"
    assert done == [b"One.", b"Four."]
