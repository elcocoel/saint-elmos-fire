"""When Voice ID says it refused someone: "Unknown voice", never in silence and rarely for others.

It only reads what the detector and the gate already worked out, after each chunk; it decides nothing about who gets in.
Speech Voice ID refuses is mostly doing its job: other people in a loud place. So what was measured (sessions of the
real detector and gate: 10 readers, with good and bad recordings, in cafés, restaurants, babble, and beside someone else
talking) decides when it is worth a line:

* A good recording lets its owner in with a similarity of 0.64 (the median; 0.50 and up for 9 of 10 sentences), a
  recording of a room or of someone else seldom or never. So a recording that passed its proof, or let three sentences in
  at 0.50, works (``works``, kept beside it), and what it refuses is taken for somebody else.
* Unless it nearly matches, twice, with nothing let in between: other people's best similarity reached 0.34 for 1
  sentence in 100, the owner's own refused ones for 6 in 10.
* A recording that hasn't shown it works says so at the first refused sentence. That is what helps a bad one from
  before the proof existed.
* Holding Push to Talk is saying "this is me": speech in a hold that never got in says so at the release.
* Never within a minute of someone getting in, for 15 seconds at a time, and with a minute between two (a release has
  no such pause: the person has just spoken).

With a recording that works that was no line in nine hours of rooms full of people, none in an hour of the owner and
somebody else in turn, and three in two hours of somebody else talking beside the microphone while the owner was silent.
With a bad recording the line came in 136 of 150 sessions, at the first sentence.
"""

from __future__ import annotations

import hashlib
from pathlib import Path

import numpy as np

from fire_engine import speech_numbers
from voice.config import CHUNK_SIZE, SAMPLE_RATE

CHUNK_S = CHUNK_SIZE / SAMPLE_RATE
SPEECH_AT = 0.5  # the detector's smoothed level
QUIET_AT = 0.3
ENDS_AFTER_S = 0.6  # the gate forgets a voice after this much quiet too
SENTENCE_S = 1.5  # under it the gate had one look at most
RUNNING_S = 10.0  # a long message is told while it is spoken
HELD_S = 0.3
NEAR = 0.34
CLEAR = 0.50
CLEAR_TIMES = 3
GETTING_IN_S = 60.0
SHOWN_S = 15.0
BETWEEN_S = 60.0


def _marker(root: Path) -> Path:
    return root / "voice_id" / "works"


def _name(embedding: np.ndarray) -> str:
    return hashlib.sha256(np.asarray(embedding, dtype=np.float32).tobytes()).hexdigest()


def works(root: Path, embedding: np.ndarray) -> bool:
    try:
        return _marker(root).read_text(encoding="utf-8").strip() == _name(embedding)
    except OSError:
        return False


def mark_works(root: Path, embedding: np.ndarray) -> None:
    path = _marker(root)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(_name(embedding) + "\n", encoding="utf-8")


def forget(root: Path) -> None:
    _marker(root).unlink(missing_ok=True)


class Notice:
    """One gate's refusals. ``hear`` after each chunk; ``shown`` is what the page is to say."""

    def __init__(self, *, works: bool) -> None:
        self.works = works
        self.shown = False
        self._shown_at: float | None = None
        self._clear = 0
        self._got_in: float | None = None
        self._near: float | None = None  # when the last refused sentence that nearly matched ended
        self._reset()

    def _reset(self) -> None:
        self._speech = 0.0  # from the first loud chunk to the last one
        self._quiet = 0.0
        self._peak: float | None = None
        self._inside = False

    def hear(self, level: float, similarity: float | None, inside: bool, now: float, *, held: bool = False) -> None:
        """``level``: the detector's speech level; ``similarity``: the gate's last reading; ``inside``: an utterance is
        open; ``held``: a Push-to-Talk hold, judged at its release (``released``)."""
        if inside:
            self._got_in, self._near, self.shown, self._inside = now, None, False, True
        if level >= SPEECH_AT:
            self._speech += self._quiet + CHUNK_S
            self._quiet = 0.0
        elif self._speech:
            self._quiet = self._quiet + CHUNK_S if level < QUIET_AT else 0.0
        if similarity is not None and self._speech:
            self._peak = similarity if self._peak is None else max(self._peak, similarity)
        self.expire(now)
        if held:
            return
        if self._quiet >= ENDS_AFTER_S:
            self._ended(now)
        elif not self.works and self._speech >= RUNNING_S:
            self._refused(now)

    def expire(self, now: float) -> None:
        if self.shown and now - self._shown_at >= SHOWN_S:
            self.shown = False

    def released(self, now: float) -> None:
        """A Push-to-Talk hold ended."""
        if self._speech >= HELD_S and not self._inside:
            speech_numbers.note_turned_away()
            self._show(now)
        self._sentence_in()
        self._reset()

    def dropped(self) -> None:
        """The capture was ended by hand and thrown away: nothing to say about it."""
        self._reset()

    def _ended(self, now: float) -> None:
        if self._inside:
            self._sentence_in()
        elif self._speech >= SENTENCE_S:
            speech_numbers.note_turned_away()
            if not self.works:
                self._refused(now)
            elif self._peak is not None and self._peak >= NEAR:
                if self._near is not None and now - self._near <= GETTING_IN_S:
                    self._refused(now)
                self._near = now
        self._reset()

    def _refused(self, now: float) -> None:
        if self.shown or self._inside or (self._got_in is not None and now - self._got_in <= GETTING_IN_S):
            return
        if self._shown_at is None or now - self._shown_at > SHOWN_S + BETWEEN_S:
            self._show(now)

    def _show(self, now: float) -> None:
        self.shown, self._shown_at = True, now

    def _sentence_in(self) -> None:
        if self._inside and self._peak is not None and self._peak >= CLEAR:
            self._clear += 1
            self.works = self.works or self._clear >= CLEAR_TIMES
