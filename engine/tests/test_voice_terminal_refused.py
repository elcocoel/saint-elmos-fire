"""A terminal agent that stopped or asks for permission can't take spoken words: they go to the chat's message box with
why, and never wait to go with a later message."""
from __future__ import annotations

import pytest

from conftest import THROWAWAY, run
from fire_engine.orca_chat import SendReceipt
from test_pipeline import Harness

WHY = "The agent is asking for permission, so your message was not sent."


@pytest.mark.parametrize("queues", [True, False], ids=["into a new turn", "into a running turn"])
def test_spoken_words_a_terminal_agent_cannot_take_go_to_the_message_box(queues):
    async def scenario():
        async with Harness(page={"items": [], "working": not queues, "fence": 2}) as h:
            h.chat.queue_setting = queues
            taken = h.chat.send

            async def refused(session_id, text, *, queue=False):
                return SendReceipt(ok=False, client_operation_id="", user_item_id="", error=WHY, worded=True,
                                   to_message_box=True)

            h.chat.send = refused
            await h.say("rename the old folder")
            h.chat.send = taken
            await h.say("what changed today")
            return h

    h = run(scenario())
    assert [(f["outcome"], f["text"], f.get("reason")) for f in h.events("utterance")][0] == \
        ("draft", "rename the old folder", WHY)
    assert h.chat.sent == [(THROWAWAY, "what changed today")], "the refused words never ride on the next message"
