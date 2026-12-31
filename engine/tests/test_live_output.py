"""What a command prints while it runs reaches the chat a few times a second, whole, and stops when the call is over."""
from __future__ import annotations

import asyncio

from saint_elmo_kit import live_output
from saint_elmo_kit.tool_facts import OUTPUT_MAX


def test_a_running_call_says_what_it_printed_so_far(monkeypatch):
    monkeypatch.setattr(live_output, "EVERY_S", 0.02)
    said = []

    async def run():
        live = live_output.LiveOutput(lambda action: said.append((action["toolCallId"], action["content"][0]["text"])))
        for piece in ("one\n", "two\n", "", None):
            live.add("a", piece)
        await asyncio.sleep(0.1)
        assert said == [("a", "one\ntwo\n")], "many pieces are one message"
        live.so_far("a", "one\ntwo\n")
        await asyncio.sleep(0.1)
        assert len(said) == 1, "nothing new, nothing said"
        live.add("a", "x" * OUTPUT_MAX)
        await asyncio.sleep(0.1)
        assert said[-1] == ("a", "x" * OUTPUT_MAX), "a long one is its end"
        live.add("a", "late")
        live.add("b", "late")
        live.done("a")
        live.close()
        await asyncio.sleep(0.1)
        assert len(said) == 2, "a call that is over says nothing more"

    asyncio.run(run())
