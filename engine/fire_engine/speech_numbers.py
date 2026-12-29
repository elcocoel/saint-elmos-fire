"""How long the last pieces of speech took, as numbers: the last twenty sentences heard with a time for each step of the voice
loop, the last twenty phrases spoken, the self-check of each voice box and how many sentences Voice ID turned away, for a
report the person chooses to send (support_facts.py). A clock read beside work that happens anyway; nothing is asked of the
machine, nothing waits, nothing runs by itself, and no word, chat or name is given to it.

They are kept over a restart in one small file, ``speech-numbers.json`` in Fire's state folder (``keep_in``): never more than
those rows, written whole after a step, on a thread of its own, so a spoken turn never waits for the disk."""
from __future__ import annotations

import json
import logging
import os
import time
from collections import deque
from concurrent.futures import ThreadPoolExecutor
from dataclasses import asdict, dataclass
from functools import lru_cache
from pathlib import Path
from typing import Callable

logger = logging.getLogger(__name__)

KEEP = 20
#: An answer that begins later than this belongs to no sentence.
ANSWER_WITHIN_S = 600.0
FILE = "speech-numbers.json"


@dataclass(eq=False, slots=True)
class Heard:
    """One sentence. A step it had no part in (a pause inside a message ends no turn, dictation has no answer) is None."""
    sound_s: float  # how long the sound was
    waited_s: float  # from its end until the listener began on it
    words_s: float  # the listener's work, as Fire's log has it ("STT #3 (0.17s)")
    cut_at: float  # on this engine's clock, as the other ``CLOCKS``: never told
    id_s: float | None = None  # Voice ID's look at who speaks, as its gate clocks it
    mode: str | None = None  # open, push-to-talk or dictation (talk_over.speaking_mode)
    end_s: float | None = None  # from its end until the turn was taken as over
    end_by: str | None = None  # what said so: the model, or the longest wait
    asks: int | None = None  # how often the model was asked for that
    ask_s: float | None = None  # what one ask took, on average
    agent_s: float | None = None  # from the message's send until there was a phrase to speak
    voice_s: float | None = None  # what that phrase took to make
    answer_s: float | None = None  # from its end until that phrase's sound was sent to the page
    play_s: float | None = None  # from then until the page sounded it
    gaps: int = 0  # how often the answer fell silent and went on
    stopped: str | None = None  # who stopped the answer: the person speaking over it, or a press
    at: float | None = None  # when, on the wall's clock
    listener: str | None = None
    voice: str | None = None  # the voice engine that answered
    release: str | None = None  # Fire's version
    front: bool | None = None  # Fire's window was in front
    sent_at: float | None = None
    sounded_at: float | None = None
    more: bool = False  # sound was sent since the page last took it up

    def ended(self, now: float, by: str, asks: int | None = None, ask_s: float | None = None) -> None:
        self.end_s, self.end_by, self.asks, self.ask_s = now - self.cut_at, by, asks, ask_s
        _save()

    def agent_began(self, now: float) -> None:
        if self.sent_at is not None and self.agent_s is None:
            self.agent_s = now - self.sent_at

    def answered(self, now: float) -> None:
        if now - self.cut_at <= ANSWER_WITHIN_S:
            self.answer_s, self.sounded_at, self.more = now - self.cut_at, now, True
            if spoken:
                self.voice_s, self.voice = spoken[-1].took_s, spoken[-1].voice
            _save()

    def sounding(self, now: float) -> None:
        """The page took the answer up: for the first time, or again after it fell silent."""
        if self.sounded_at is None or not self.more:
            return
        self.more = False
        if self.play_s is None:
            self.play_s = now - self.sounded_at
        else:
            self.gaps += 1
        _save()

    def stop(self, who: str) -> None:
        if self.stopped is None:
            self.stopped = who
            _save()


#: What of a sentence is only for this run of the engine, and never written down.
CLOCKS = ("cut_at", "sent_at", "sounded_at", "more")
BY_MODEL, BY_WAIT = "model", "longest wait"


@dataclass(eq=False, slots=True)
class Spoken:
    took_s: float  # what one phrase took to make
    characters: int  # how long the phrase was
    voice: str  # the voice engine
    at: float
    release: str | None
    front: bool | None


heard: deque[Heard] = deque(maxlen=KEEP)
spoken: deque[Spoken] = deque(maxlen=KEEP)
#: Voice box -> its last self-check that passed, the one an install runs: its whole time, the model's loading in it.
checks: dict[str, dict] = {}
#: The sentences Voice ID turned away in this version of Fire: how many, and when the last one was.
turned_away: dict = {}
pipeline: str | None = None  # the voice box that heard the last sentence
#: Whether Fire's window is in front now, as its page last said (surface.py); None: no page said.
in_front: Callable[[], bool | None] = lambda: None

_file: Path | None = None
_waiting = False  # a write that has not begun will hold what comes until then
_writer = ThreadPoolExecutor(1, thread_name_prefix="fire-speech-numbers")


@lru_cache(maxsize=1)
def release() -> str | None:
    """Fire's version (0.2.113); None in a checkout."""
    try:
        return json.loads((Path(__file__).resolve().parents[2] / "web" / "release.json").read_text(encoding="utf-8")).get("release")
    except (OSError, ValueError, AttributeError):
        return None


def note_heard(one: Heard, box: str | None) -> Heard:
    global pipeline
    from fire_engine.voice_boxes import current
    pipeline = box
    one.at, one.listener, one.release, one.front = time.time(), current(box)[0], release(), in_front()
    heard.append(one)
    _save()
    return one


def note_spoken(took_s: float, voice: str, characters: int) -> None:
    spoken.append(Spoken(took_s, characters, voice, time.time(), release(), in_front()))
    _save()


def note_check(box: str, took_s: float | None) -> None:
    if took_s is not None:
        checks[box] = {"took_s": took_s, "at": time.time(), "release": release()}
        _save()


def note_turned_away() -> None:
    count = turned_away.get("count", 0) if turned_away.get("release") == release() else 0
    turned_away.update(count=count + 1, at=time.time(), release=release())
    _save()


def keep_in(state_root: Path) -> None:
    """Keeps the numbers in this state folder, and takes up what an earlier start left there. Once per folder."""
    global _file, pipeline
    path = Path(state_root) / FILE
    if path == _file:
        return
    _file = path
    heard.clear(), spoken.clear(), checks.clear(), turned_away.clear()
    pipeline = None
    try:
        kept = json.loads(path.read_text(encoding="utf-8"))
        rows = [Heard(cut_at=0.0, **row) for row in kept["heard"]], [Spoken(**row) for row in kept["spoken"]], dict(kept["checks"]), dict(kept["turned_away"])
        before = kept["pipeline"]
    except FileNotFoundError:
        return
    except (OSError, ValueError, KeyError, TypeError):  # damaged, or another version's: it begins again
        logger.info("speech numbers: %s didn't read; it begins again", FILE)
        return
    heard.extend(rows[0]), spoken.extend(rows[1]), checks.update(rows[2]), turned_away.update(rows[3])
    pipeline = before


def _save() -> None:
    global _waiting
    if _file is None or _waiting:
        return
    _waiting = True
    try:
        _writer.submit(_write, _file)
    except RuntimeError:  # the engine is closing
        _waiting = False


def _write(path: Path) -> None:
    global _waiting
    _waiting = False
    rows = [asdict(one) for one in list(heard)]
    for row in rows:
        for clock in CLOCKS:
            del row[clock]
    body = {"pipeline": pipeline, "heard": rows, "spoken": [asdict(one) for one in list(spoken)], "checks": dict(checks),
            "turned_away": dict(turned_away)}
    part = path.with_name(path.name + ".tmp")
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        part.write_text(json.dumps(body), encoding="utf-8")
        os.replace(part, path)
    except OSError:
        logger.debug("speech numbers: not kept", exc_info=True)
