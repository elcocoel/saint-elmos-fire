"""The spoken Steer (second item).

While the chat in view has a queued card, an utterance that is exactly "steer", "steer it" or "steer that" (after
Fire's transcript cleanup) steers the first card, as its Steer button does (``agentSession.queuedMessageSend``).
Anything else takes the ordinary path. A pending approval comes first, as Fire's consent rule says.
"""

from __future__ import annotations

import pytest

from conftest import THROWAWAY, run
from test_pipeline import Harness, _approval_page

CARD = {"messageId": "q1", "body": {"kind": "message", "role": "user", "blocks": [{"type": "text", "text": "and add tests"}]}}
LATER = {"messageId": "q2", "body": {"kind": "message", "role": "user", "blocks": [{"type": "text", "text": "then ship"}]}}


def _queued_page(*cards) -> dict:
    return {"items": [], "working": True, "fence": 2, "queuedMessages": list(cards),
            "nextQueuedMessageId": cards[0]["messageId"] if cards else None}


@pytest.mark.parametrize("said", ["steer", "Steer it.", "steer that!", "Steer steer it."])
def test_saying_steer_steers_the_first_queued_card(said):
    async def scenario():
        async with Harness(page=_queued_page(CARD, LATER)) as h:
            await h.say(said)
            return h

    h = run(scenario())
    assert h.chat.queued_actions == [(THROWAWAY, "send", "q1")], "the spoken steer did not steer the first card"
    assert h.chat.sent == []  # never a turn of its own
    assert h.notices() == [{"type": "notice", "level": "info", "code": "steer", "delivered": True,
                            "text": "Sent to the running turn: and add tests"}]


@pytest.mark.parametrize("said", ["steer the car left", "please steer it", "steering"])
def test_anything_else_takes_the_ordinary_path(said):
    async def scenario():
        async with Harness(page=_queued_page(CARD)) as h:
            await h.say(said)
            return h

    h = run(scenario())
    assert h.chat.queued_actions == []
    assert [t for _, t in h.chat.sent] == ([said] if len(said.split()) > 1 else [])  # one word is dropped, as ever


def test_with_nothing_queued_steer_is_ordinary_words():
    async def scenario():
        async with Harness(page=_queued_page()) as h:
            await h.say("steer it")
            return h

    h = run(scenario())
    assert h.chat.queued_actions == [] and [t for _, t in h.chat.sent] == ["steer it"]


def test_a_pending_approval_comes_first():
    async def scenario():
        page = {**_approval_page(), "queuedMessages": [CARD], "nextQueuedMessageId": "q1"}
        async with Harness(page=page) as h:
            await h.say("steer it")
            return h

    h = run(scenario())
    assert h.chat.queued_actions == []
    assert h.notices()[0]["code"] == "consent"


def test_dictation_never_steers():
    async def scenario():
        async with Harness(page=_queued_page(CARD)) as h:
            await h.pipeline.handle_message({"event": "dispatch", "mode": "manual"})
            await h.say("steer it")
            return h

    h = run(scenario())
    assert h.chat.queued_actions == [] and h.chat.sent == []


def test_a_card_gone_before_the_steer_says_so():
    async def scenario():
        async with Harness(page=_queued_page(CARD)) as h:
            h.pipeline._lane._sel.queue = {"queuedMessages": [], "queuePause": None, "nextQueuedMessageId": None}
            h.pipeline._lane._sel.queue = {**h.pipeline._lane._sel.queue, "queuedMessages": [CARD]}

            async def gone(*_a, **_k):
                h.pipeline._lane._sel.queue = {"queuedMessages": [], "queuePause": None, "nextQueuedMessageId": None}
                return False

            h.pipeline._lane.queued_message = gone
            await h.say("steer")
            return h

    h = run(scenario())
    assert h.chat.sent == []
    assert h.notices() == [{"type": "notice", "level": "info", "code": "steer", "delivered": False,
                            "text": "That message is no longer queued."}]
