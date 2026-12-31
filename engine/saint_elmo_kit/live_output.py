"""What a call prints while it still runs, in the one form every bridge sends: AHP's ``chat/toolCallContentChanged``.

It carries what was printed so far, whole each time, or its last ``OUTPUT_MAX`` characters. A command can print a thousand
times a second, so the chat hears of it a few times a second. The finished call (``chat/toolCallComplete``) brings the
output itself; nothing said here outlives it.
"""

from __future__ import annotations

import asyncio
from collections.abc import Callable

from saint_elmo_kit.tool_facts import OUTPUT_MAX

EVERY_S = 0.25


class LiveOutput:
    """One turn's running calls. ``emit`` takes an action without its turn, on the event loop."""

    def __init__(self, emit: Callable[[dict], object]):
        self._emit, self._text, self._waits = emit, {}, {}

    def add(self, tool: str, words) -> None:
        """The next piece of what a call prints."""
        if isinstance(words, str) and words:
            self.so_far(tool, self._text.get(tool, "") + words)

    def so_far(self, tool: str, words) -> None:
        """All a call has printed until now."""
        if not isinstance(words, str) or not words or words[-OUTPUT_MAX:] == self._text.get(tool):
            return
        self._text[tool] = words[-OUTPUT_MAX:]
        if tool not in self._waits:
            self._waits[tool] = asyncio.get_running_loop().call_later(EVERY_S, self._tell, tool)

    def _tell(self, tool: str) -> None:
        self._waits.pop(tool, None)
        self._emit({"type": "chat/toolCallContentChanged", "toolCallId": tool,
                    "content": [{"type": "text", "text": self._text[tool]}]})

    def done(self, tool: str) -> None:
        """The call is over: its result says the rest."""
        self._text.pop(tool, None)
        if wait := self._waits.pop(tool, None):
            wait.cancel()

    def close(self) -> None:
        for tool in list(self._text):
            self.done(tool)
