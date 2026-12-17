"""A stretch of an utterance the recogniser failed on (or the full queue dropped): nothing is sent by itself, in any
speaking mode. The words that were heard go to the chat's message box and the page is told that part wasn't heard."""
from __future__ import annotations

import asyncio

import numpy as np
import pytest

from conftest import THROWAWAY, run
from test_pipeline import Harness, _approval_page

KEY = "voice-input:gap"
PART = "Part of that wasn't heard, so it was not sent. The rest is in the message box."


async def stretches(h: Harness, *script, key: str = KEY) -> None:
    """One utterance's stretches, through the real worker: an exception in the script is a recogniser that failed."""
    p = h.pipeline
    ears = list(script)

    async def transcribe(audio, sample_rate, **_):
        said = ears.pop(0)
        if isinstance(said, Exception):
            raise said
        return said

    h.session.transcribe = transcribe
    p._voice_input_key, p._is_accumulating = key, True
    for _ in script:
        p._transcription_queue.put_nowait((1, np.zeros(16000, dtype=np.float32), key))
    await p._transcription_queue.join()


def box(h: Harness) -> list[dict]:
    return [f for f in h.events("utterance") if f["outcome"] == "draft"]


@pytest.mark.parametrize("script", [
    (RuntimeError("broke"), "delete the old one"),
    ("delete the old one", RuntimeError("broke")),
])
@pytest.mark.parametrize("hold", [False, True], ids=["always open", "push to talk"])
def test_a_failed_stretch_is_never_sent_without(script, hold):
    async def scenario():
        async with Harness() as h:
            h.pipeline._dispatch_on_flush = hold
            await stretches(h, *script)
            await (h.pipeline._flush_pending_speech() if hold else h.pipeline._finalize_and_send())
            boxed = box(h)
            h.pipeline._dispatch_on_flush = False
            await h.say("and this one was heard whole")
            return h, boxed

    h, boxed = run(scenario())
    assert boxed == [{"event": "utterance", "correlationKey": KEY, "chat": THROWAWAY, "outcome": "draft",
                      "text": "delete the old one", "reason": PART}]
    assert h.chat.sent == [(THROWAWAY, "and this one was heard whole")], "only the next, whole message goes"


def test_dictation_keeps_its_words_and_says_part_was_not_heard():
    async def scenario():
        async with Harness() as h:
            h.pipeline._dispatch_manual = True
            await stretches(h, "dear team", RuntimeError("broke"), "kind regards")
            await h.pipeline._finalize_and_send()
            return h

    h = run(scenario())
    finals = [f["text"] for f in h.events("text") if f.get("complete")]
    assert finals == ["dear team kind regards"], "the composer's words, once"
    assert box(h) == [{"event": "utterance", "correlationKey": KEY, "chat": THROWAWAY, "outcome": "draft", "text": "",
                       "reason": "Part of that wasn't heard."}]
    assert h.chat.sent == []


@pytest.mark.parametrize("manual", [False, True])
def test_nothing_heard_at_all_is_said(manual):
    async def scenario():
        async with Harness() as h:
            h.pipeline._dispatch_manual = manual
            await stretches(h, RuntimeError("broke"))
            await h.pipeline._finalize_and_send()
            return h

    h = run(scenario())
    assert [(f["text"], f["reason"]) for f in box(h)] == [("", "That wasn't heard.")]
    assert h.chat.sent == []


def test_half_an_answer_never_answers_an_approval():
    async def scenario():
        async with Harness(page=_approval_page()) as h:
            await stretches(h, RuntimeError("broke"), "yes")
            await h.pipeline._finalize_and_send()
            return h

    h = run(scenario())
    assert h.chat.approvals == [] and h.chat.sent == []
    assert [f["text"] for f in box(h)] == ["yes"]


def test_a_stretch_the_full_queue_dropped_counts_as_not_heard():
    async def scenario():
        async with Harness() as h:
            p = h.pipeline
            p._voice_input_key, p._is_accumulating, p._accumulated_text = KEY, True, "the first part"
            whole, p._transcription_queue = p._transcription_queue, asyncio.Queue(maxsize=1)
            p._transcription_queue.put_nowait(None)
            p.detector.current_segment = np.zeros(16000, dtype=np.float32)
            await p._queue_transcription()
            p._transcription_queue = whole
            left = p.detector.current_segment
            await p._finalize_and_send()
            return h, left

    h, left = run(scenario())
    assert h.chat.sent == [] and [f["text"] for f in box(h)] == ["the first part"]
    assert left is None, "the dropped stretch never opens the next message"


def test_a_mute_after_a_failed_stretch_puts_the_words_in_the_box_not_in_front_of_the_next_message():
    async def scenario():
        async with Harness() as h:
            await stretches(h, "the first part", RuntimeError("broke"))
            await h.pipeline.hold_heard()
            return h, h.pipeline.held_words.waiting(THROWAWAY)

    h, waiting = run(scenario())
    assert [f["text"] for f in box(h)] == ["the first part"] and waiting == []


def test_a_socket_that_closes_after_a_failed_stretch_hands_the_words_to_the_box():
    async def scenario():
        relayed = []
        async with Harness() as h:
            h.pipeline.relay_outcome = lambda frame, source: relayed.append(frame)
            await stretches(h, "the first part", RuntimeError("broke"))
            await h.pipeline.shutdown()
            return h, relayed, h.pipeline.unsent_at_close, h.pipeline.held_words.waiting(THROWAWAY)

    h, relayed, unsent, waiting = run(scenario())
    assert [(f["outcome"], f["text"]) for f in relayed] == [("draft", "the first part")]
    assert unsent is None and waiting == [] and h.chat.sent == []
