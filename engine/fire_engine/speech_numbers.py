"""How long the last pieces of speech took, as numbers: the last twenty sentences heard and the last twenty phrases spoken,
in memory only, for a report the person chooses to send (support_facts.py). A clock read beside work that happens anyway;
nothing is asked of the machine, nothing waits, nothing runs by itself, and no word, chat or name is given to it."""
from __future__ import annotations

from collections import deque
from dataclasses import dataclass

KEEP = 20
#: An answer that begins later than this belongs to no sentence.
ANSWER_WITHIN_S = 600.0


@dataclass(eq=False, slots=True)
class Heard:
    sound_s: float  # how long the sound was
    waited_s: float  # from its end until the listener began on it
    words_s: float  # the listener's work, as Fire's log has it ("STT #3 (0.17s)")
    cut_at: float  # on the engine's clock: never told
    answer_s: float | None = None  # from its end until the first sound of the answer was sent to the page

    def answered(self, now: float) -> None:
        if now - self.cut_at <= ANSWER_WITHIN_S:
            self.answer_s = now - self.cut_at


heard: deque[Heard] = deque(maxlen=KEEP)
spoken: deque[float] = deque(maxlen=KEEP)  # seconds one phrase took to make
pipeline: str | None = None  # the voice box that heard the last sentence


def note_heard(one: Heard, box: str | None) -> Heard:
    global pipeline
    pipeline = box
    heard.append(one)
    return one


def note_spoken(took_s: float) -> None:
    spoken.append(took_s)
