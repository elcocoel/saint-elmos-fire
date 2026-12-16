"""One render at a time per phrase: an ask for a phrase being rendered right now waits for that render.

Without this, speak-on-select speaking a reply while the page fetches the Replay of the same reply renders each
phrase twice, the two renders queued behind each other on the one voice engine (Kokoro's ``mlx_lock``, Chatterbox's
one worker), and renders slow to 3-5 s.

Every render of a phrase's audio, live (the stacks' ``speak``) or for Replay (``speech_replay``), goes through
``PhraseRenders.render``, one per engine (``renders_for(resources)``, shared by every door):

* The key is what the renderer is given: the voice it renders in and the text after the sanitizer.
* A render in flight is awaited, never started again. The second asker waits for the first one's bytes.
* A finished render is NOT kept (Replay renders again: the machine may have been busy the first time; no
  waveform copies linger). A phrase asked for after its render finished is rendered again.
* One render at a time (the engines already run one at a time behind their own locks): a phrase waits its turn HERE,
  where a render nobody waits for any more is dropped before it starts, rather than in a thread that cannot be
  called back. Before, jumping around a replay left the renders jumped away from queued ahead of the phrase
  jumped to.
* A render nobody waits for any more (its phrase was stopped, and nobody else asked) is cancelled, as the
  stopped phrase's own render was before. One still awaited goes on.

A voice changed while a phrase renders is a different key: the next ask renders it in the new voice.
"""

from __future__ import annotations

import asyncio
import logging
from typing import Awaitable, Callable

logger = logging.getLogger(__name__)

Key = tuple[str, str]


class _Flight:
    __slots__ = ("task", "waiters")

    def __init__(self, task: asyncio.Future) -> None:
        self.task = task
        self.waiters = 0


class PhraseRenders:
    def __init__(self) -> None:
        self._flights: dict[Key, _Flight] = {}
        self._turn = asyncio.Lock()
        #: Renders started (tests and the log).
        self.started = 0

    def _landed(self, key: Key, flight: _Flight) -> None:
        if self._flights.get(key) is flight:
            del self._flights[key]

    async def render(self, voice: str | None, text: str, make: Callable[[], Awaitable[bytes | None]]) -> bytes | None:
        """``text`` (sanitized) in ``voice``: the render in flight, or a new one by ``make``."""
        key = (voice or "", text)
        flight = self._flights.get(key)
        if flight is None:
            async def _in_turn(make=make):
                async with self._turn:
                    return await make()

            task = asyncio.ensure_future(_in_turn())
            flight = _Flight(task)
            self._flights[key] = flight
            self.started += 1
            task.add_done_callback(lambda _done, key=key, flight=flight: self._landed(key, flight))
        else:
            logger.info("speech render shared: %d chars in %s, waiting for the render in flight", len(text), voice)
        flight.waiters += 1
        try:
            return await asyncio.shield(flight.task)
        finally:
            flight.waiters -= 1
            if flight.waiters == 0 and not flight.task.done():
                # Nobody wants it any more (a stopped phrase): drop it, as its own render was dropped before.
                if self._flights.get(key) is flight:
                    del self._flights[key]
                flight.task.cancel()


def renders_for(resources) -> PhraseRenders:
    """The engine's one ``PhraseRenders`` (kept in ``resources``, which every door shares)."""
    found = getattr(resources, "phrase_renders", None)
    if found is None:
        found = PhraseRenders()
        resources.phrase_renders = found
    return found
