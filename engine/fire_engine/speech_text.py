"""Local reply speech. Keep raw source slices for history, prepare model input at the render boundary."""
from __future__ import annotations

import ctypes
from functools import lru_cache
import re
from urllib.parse import unquote, urlsplit

import numpy as np

from voice.speaker import _SPEECH_ABBREVIATIONS, sanitize_for_tts
from fire_engine.visual_directives import visual_line, without_visual_lines


# Twice each engine's median seconds/character on the fixed voice-glitch baseline (32 replies).
SECONDS_PER_CHAR = {
    "chatterbox": 0.1634640522875817,
    "fish": 0.1857688626126126,
    "kitten": 0.19058823529411764,
    "kokoro": 0.22225063938618927,
    "voxcpm2": 0.16349796195652172,
}

_NUMBER = re.compile(r"(?m)^[ \t]*(\d{1,15})[.)](?=\s|$)[ \t]*")
_TRAILING_MARKER = re.compile(r"(?m)^[ \t]*\d{1,15}[.)][ \t]*\Z")
_BULLET = re.compile(r"(?m)^[ \t]*(?:[-*+•◦▪‣])[ \t]+")
_LINK = re.compile(r"!?\[([^]\n]*)\]\((?:[^()\s]|\([^()\s]*\))+(?:[ \t]+\"[^\"]*\")?\)")
_LOCATION = re.compile(r"(?<![\w/])(?:https?://|(?:[A-Za-z]:[\\/]|[.~]{0,2}/)|[\w.-]+/)[^\s<>`|\"]+", re.I)
_FENCE = re.compile(r"(?:```[\s\S]*?(?:```|\Z)|~~~[\s\S]*?(?:~~~|\Z))")




@lru_cache(maxsize=1)
def _icu():
    # ICU's rule-based spellout covers every language in the voice picker; the platform layer loads the system's.
    from fire_engine.desktop_platform import system_icu
    lib = system_icu()
    if lib is None:
        return None
    ptr = ctypes.c_void_p
    i32 = ctypes.c_int32
    lib.unum_open.argtypes = [i32, ptr, i32, ctypes.c_char_p, ptr, ctypes.POINTER(i32)]
    lib.unum_open.restype = ptr
    lib.unum_formatInt64.argtypes = [ptr, ctypes.c_int64, ctypes.POINTER(ctypes.c_uint16), i32, ptr, ctypes.POINTER(i32)]
    lib.unum_formatInt64.restype = i32
    lib.unum_close.argtypes = [ptr]
    lib.unum_close.restype = None
    return lib


@lru_cache(maxsize=512)
def _number(value: int, language: str) -> str:
    try:
        return _spell(value, language)
    except (OSError, ValueError):
        from fire_engine.desktop_platform import icu_optional
        if not icu_optional():
            raise
        # No usable ICU or spellout rules on this Windows or Linux: the voice reads the digits.
        return str(value)


def _spell(value: int, language: str) -> str:
    lib = _icu()
    if lib is None:
        raise OSError("ICU is not available")
    status = ctypes.c_int32()
    fmt = lib.unum_open(5, None, 0, language.encode("ascii"), None, ctypes.byref(status))  # UNUM_SPELLOUT
    if not fmt or status.value > 0:
        raise ValueError(f"Cannot spell out a list number in {language}")
    try:
        buf = (ctypes.c_uint16 * 1024)()
        size = lib.unum_formatInt64(fmt, value, buf, len(buf), None, ctypes.byref(status))
        if status.value > 0:
            raise ValueError(f"List number formatting failed ({status.value})")
        word = bytes(buf)[:size * 2].decode("utf-16-le").replace("\xad", "")
        return word[:1].upper() + word[1:]
    finally:
        lib.unum_close(fmt)


def _last_part(location):
    value = location.rstrip(".,;:!?)]}")
    suffix = location[len(value):]
    if "://" in value:
        try:
            url = urlsplit(value)
            part = url.path.rstrip("/").rsplit("/", 1)[-1]
            if not part:
                return (url.hostname or "") + suffix
        except ValueError:
            part = ""
    else:
        part = re.split(r"[\\/]", value.rstrip("\\/"))[-1]
    # Separate name and extension as words. An embedded dot can make a voice run the
    # whole filename into the previous word, and recognizers typically format it as a file.
    return re.sub(r"[._]+", " ", unquote(part)).strip() + suffix


#: A rate's unit after a slash ("tokens/s", "MB/s", "km/h"), said as "per <unit>" in English.
_RATE_UNITS = {"s": "second", "sec": "second", "ms": "millisecond", "min": "minute", "h": "hour", "hr": "hour",
               "day": "day", "wk": "week", "week": "week", "mo": "month", "month": "month", "yr": "year", "year": "year"}
_FILE_EXTENSION = re.compile(r"\.[A-Za-z][A-Za-z0-9]{0,7}$")
_SCORE_NUMBER = re.compile(r"[1-9]\d{0,3}")


def _spoken_location(location: str, language: str) -> str:
    """A URL or a file path says its last part. Words joined by slashes are not a path: "tokens/s", "8/10",
    "and/or" and "12/9/2026" keep every part ("2.14 tokens/s" was said "2.14 s", "10/10" was said "10")."""
    core = location.rstrip(".,;:!?)]}")
    suffix = location[len(core):]
    parts = core.split("/")
    rooted = "://" in core or core.startswith(("/", "~", ".")) or re.match(r"[A-Za-z]:[\\/]", core)
    if rooted or "" in parts or "\\" in core:
        return _last_part(location)
    if all(part.isdigit() for part in parts):  # a score or a date
        left, right = parts[0], parts[-1]
        if (language == "en" and len(parts) == 2 and _SCORE_NUMBER.fullmatch(left) and _SCORE_NUMBER.fullmatch(right)
                and int(left) <= int(right)):
            return f"{left} out of {right}{suffix}"
        return " ".join(parts) + suffix if language == "en" else location
    if len(parts) != 2 or _FILE_EXTENSION.search(parts[1]):
        return _last_part(location)  # src/app.tsx, engine/fire_engine/speech_text.py
    left, right = parts
    if language != "en":
        return location
    unit = _RATE_UNITS.get(right.lower())
    return f"{left} per {unit}{suffix}" if unit else f"{left} {right}{suffix}"


#: A task list's box ("- [ ] Write it", "1. [x] Ship it"): the page draws it as a checkbox; it is not said.
_TASK_BOX = re.compile(r"(?m)(^[ \t]*(?:\d{1,9}[.)][ \t]+)?|(?<=, ))\[[ xX]\][ \t]+")
#: Emoji and pictographs, with their joiners and variation selectors: drawn, not said ("Ready ✅." says "Ready.").
_PICTOGRAPHS = re.compile(r"[ \t]*[\U0001F000-\U0001FAFF⌀-⏿☀-➿⬀-⯿️⃣‍]+")


def prepare(text: str, language: str | None = None) -> str:
    """What the renderer will actually say, independent of its voice family."""
    from voice.silent_blocks import strip_card_blocks

    from fire_engine.bot_quiet_result import quiet_bot_result_text

    # Orca's quiet marker (NO_REPLY) is never said: alone it says nothing, after a report the report is said.
    text = _FENCE.sub("", quiet_bot_result_text(strip_card_blocks(without_visual_lines(text))))
    # A newline makes some boxes synthesize separate clips with large pauses. A spoken
    # comma marks the next bullet while keeping a terse list in one utterance.
    text = re.sub(r"(?m)([^\s.,;:!?])([ \t]*\n)[ \t]*[-*+•◦▪‣][ \t]+", r"\1, ", text)
    text = _BULLET.sub("", text)
    text = _TASK_BOX.sub(r"\1", text)
    text = _LINK.sub(r"\1", text)
    language = language or "en"
    # Backticks delimit filenames containing spaces; otherwise the first space ends the path.
    text = re.sub(r"`((?:[.~]{0,2}/|[A-Za-z]:[\\/])[^`\n]+)`", lambda m: _last_part(m[1]), text)
    text = _LOCATION.sub(lambda m: _spoken_location(m[0], language), text)
    text = re.sub(r"(?m)^\s{0,3}>[ \t]?", "", text)
    text = re.sub(r"(?<!\w)(__|_|~~)(\S(?:.*?\S)?)\1(?!\w)", r"\2", text)
    text = _PICTOGRAPHS.sub("", text)
    if not any(ch.isalpha() for ch in text):
        return ""
    text = _NUMBER.sub(lambda m: _number(int(m[1]), language) + ": ", text)
    text = sanitize_for_tts(text)
    # A table's cells are joined by ", " for the cell edge: "| case | score |" says "case, score", not "case , score".
    text = re.sub(r"[ \t]+,", ",", text)
    return text if any(ch.isalpha() for ch in text) else ""


# ── phrases ─────────────────────────────────────────────────────────────────
#
# Where a reply is cut into spoken phrases. Every cut is decided on the text alone: a phrase
# is released once the characters that settle it have arrived, so the same text is cut the
# same way however its deltas came (live, or fed whole by replay).
#
# * Structure first. Each line is its own block: a heading, a list item, a line ending in a
#   colon, a table row. A line indented under the one before (not itself a list item)
#   continues it. A fenced code block is one block and is not spoken. No phrase spans two
#   blocks.
# * Inside a block, a phrase ends at a sentence end: . ! or ? (plus closing quotes, brackets
#   or emphasis) followed by a space and a word that does not start in lower case. Not after
#   an abbreviation (Mr., e.g.), a list number ("1.") or the day of a German date ("23. November").
# * A short sentence (under SHORT_CHARS, or under three words) joins the next one in its
#   block, while the two fit in MAX_CHARS.
# * A sentence longer than MAX_CHARS is cut at its last clause mark (; : , —) before the cap,
#   else at its last space.

#: Thresholds from the size distribution over the user's recent transcripts: under 20
#: characters are the shortest 7% of sentences; one sentence in about 2,700 passes 250.
SHORT_CHARS = 20
MAX_CHARS = 250
#: A clause cut leaves at least this much before it.
MIN_CLAUSE = 40

_CLOSERS = "\"'’”)]*_`"
#: Words with a dot that end no sentence, besides the speaker's (Mr., e.g.): "approx. 3 GB" is one sentence.
_ABBREVIATIONS = _SPEECH_ABBREVIATIONS | {"approx.", "fig.", "figs.", "cf.", "ca.", "vol.", "eq."}
_LIST_LINE = re.compile(r"[ \t]*(?:[-*+•◦▪‣]|\d{1,9}[.)])(?:[ \t]|$)")
_HEADING_LINE = re.compile(r"[ \t]{0,3}#{1,6}(?:[ \t]|$)")
_FENCE_LINE = re.compile(r"[ \t]{0,3}(```|~~~)")
_COLON_END = re.compile(r":[*_`\s]*$")
_LIST_NUMBER = re.compile(r"[ \t]*\d{1,9}\.")
#: A day before a German month ("am 23. November"). Danish, Finnish and Norwegian write the month in lower case, which
#: already ends no sentence; German writes it with a capital.
_DAY = re.compile(r"(?:0?[1-9]|[12]\d|3[01])\.")
_GERMAN_MONTHS = ("Januar", "Jänner", "Februar", "März", "April", "Mai", "Juni", "Juli", "August", "September",
                  "Oktober", "November", "Dezember")
_CLAUSE = re.compile(r"(?:[;:,]|\s[—–-])[\"'’”)\]*_]*(?=\s)|—(?=\S)")


def _short(text: str) -> bool:
    text = text.strip()
    return len(text) < SHORT_CHARS or len(re.findall(r"[^\W_]+", text)) < 3


def _line(text: str, start: int) -> tuple[str, int]:
    """The line beginning at ``start`` and where it ends (-1: its newline has not come yet)."""
    end = text.find("\n", start)
    return text[start:] if end < 0 else text[start:end], end


def _block(text: str, start: int, final: bool) -> tuple[str, int, bool]:
    """The block whose first line begins at ``start``: its kind, how far it surely reaches, and
    whether that is its end. Kinds: "fence", "visual" (silent raw slice), "heading", "text"."""
    first, end = _line(text, start)
    if visual_line(first, pending=end < 0 and not final):
        # Keep the entire raw slice for replay offsets. The renderer silences it as one unit.
        return "visual", len(text) if end < 0 else end, end >= 0 or final
    fence = _FENCE_LINE.match(first)
    if fence:
        while end >= 0:
            line, after = _line(text, end + 1)
            if after < 0 and not final:
                return "fence", len(text), False
            if line.lstrip().startswith(fence[1]):
                return "fence", len(text) if after < 0 else after, True
            end = after
        return "fence", len(text), final
    kind = "heading" if _HEADING_LINE.match(first) else "text"
    if end < 0:
        return kind, len(text), final
    line = first
    while kind == "text" and not _COLON_END.search(line):
        # The next line continues this block only when indented and not a list item or a fence.
        nxt = end + 1
        if nxt >= len(text):
            return kind, end, final
        if text[nxt] not in " \t":
            break
        following, after = _line(text, nxt)
        if not following.strip():
            if after < 0 and not final:
                return kind, end, False
            break
        if after < 0 and not final and (len(following.strip()) < 12 or
                                        (len(following) <= 513 and following.lstrip().startswith("::orca-"))):
            return kind, end, False  # too little of it to tell a list marker from prose yet
        if visual_line(following):
            break
        if _LIST_LINE.match(following) or _FENCE_LINE.match(following) or _HEADING_LINE.match(following.lstrip()):
            break
        if after < 0:
            return kind, len(text), final
        line, end = following, after
    return kind, end, True


def _sentence_end(text: str, block: int, start: int, limit: int, closed: bool):
    """Where the sentence from ``start`` ends in its block: an offset, "long" (none within
    MAX_CHARS), or None (the text that settles it has not come yet)."""
    for match in re.finditer(r"[.!?]", text[start:limit]):
        dot = start + match.start()
        end = dot + 1
        while end < limit and text[end] in _CLOSERS:
            end += 1
        if end - start > MAX_CHARS:
            return "long"
        if end >= limit:
            return limit if closed else None
        if not text[end].isspace():
            continue
        word = end
        while word < limit and text[word].isspace():
            word += 1
        if word >= limit:
            if not closed:
                return None
            return end
        token = text[max(block, dot - 64):dot + 1].rsplit(None, 1)[-1].lstrip(_CLOSERS + "(").lower()
        if token in _ABBREVIATIONS or re.fullmatch(r"(?:[a-z]\.){2,}", token):
            continue
        if text[dot] == "." and _LIST_NUMBER.fullmatch(text[block:dot + 1]):
            continue
        if text[word].islower():
            continue
        if _DAY.fullmatch(token):
            month = re.match(r"\w*", text[word:limit])[0]
            if month and word + len(month) == limit and not closed and any(m.startswith(month) for m in _GERMAN_MONTHS):
                return None  # "23. Nov" may still become a month, and "1. Mai" another word
            if month in _GERMAN_MONTHS:
                continue
        return end
    if limit - start > MAX_CHARS:
        return "long"
    return limit if closed else None


def _clause_cut(text: str, start: int) -> int:
    """Where an over-long sentence from ``start`` is cut: its last clause mark, else its last space."""
    window = text[start:start + MAX_CHARS]
    marks = [m.end() for m in _CLAUSE.finditer(window) if m.end() >= MIN_CLAUSE]
    if marks:
        return start + marks[-1]
    space = window.rfind(" ", MIN_CLAUSE)
    return start + (space if space > 0 else MAX_CHARS)


class SpeechPhraseStream:
    """Cut a message's text, fed in any deltas, into phrases (see the rules above).

    ``finish()`` ends the message: everything held is released. Each phrase is a slice of the
    fed text, stripped, so the speech log can find where it ended.
    """

    def __init__(self):
        self._text = ""
        self._block = 0   # where the block holding ``_at`` begins (a line start)
        self._at = 0      # where the next phrase begins

    def _phrases(self, final: bool) -> list[str]:
        text, out = self._text, []
        while True:
            kind, limit, closed = _block(text, self._block, final)
            while self._at < limit and text[self._at].isspace():
                self._at += 1
            if self._at >= limit:
                if not closed:
                    break
                # The next block begins on the line of the next character that is not a space.
                nxt = limit
                while nxt < len(text) and text[nxt].isspace():
                    nxt += 1
                if nxt >= len(text):
                    self._at = limit
                    break
                self._block, self._at = text.rfind("\n", 0, nxt) + 1, nxt
                continue
            if kind == "fence":
                if not closed:
                    break
                self._at = limit
                continue
            if kind == "visual":
                end = limit if closed else None
            elif kind == "heading":
                if limit - self._at > MAX_CHARS:
                    end = _clause_cut(text, self._at)
                else:
                    end = limit if closed else None
            else:
                end = self._phrase_end(self._at, limit, closed)
            if end is None:
                break
            out.append(text[self._at:end].strip())
            self._at = end
        return [p for p in out if p]

    def _phrase_end(self, start: int, limit: int, closed: bool):
        text = self._text
        end = _sentence_end(text, self._block, start, limit, closed)
        if end == "long":
            return _clause_cut(text, start)
        while end is not None and _short(text[start:end]):
            nxt = end
            while nxt < limit and text[nxt].isspace():
                nxt += 1
            if nxt >= limit:
                return end if closed else None
            more = _sentence_end(text, self._block, nxt, limit, closed)
            if more is None:
                return None
            if more == "long" or more - start > MAX_CHARS:
                return end
            end = more
        return end

    def feed(self, delta: str) -> list[str]:
        self._text += delta or ""
        return self._phrases(final=False)

    def finish(self) -> list[str]:
        result = self._phrases(final=True)
        self._text, self._block, self._at = "", 0, 0
        return result


class JoinedPhraseStream:
    """Fire's phrases, joined in order until a piece holds at least ``minimum`` characters (a voice that is weak on
    short inputs: VoxCPM2). Joining crosses Fire's blocks (a heading, list items) but never a message: ``finish()``
    releases what is held, however short. Each piece is a slice of the fed text, as Fire's phrases are, so the speech
    log finds where it ended."""

    def __init__(self, minimum: int):
        self._minimum = minimum
        self._inner = SpeechPhraseStream()
        self._text = ""
        self._cursor = 0          # where the last located phrase ended
        self._held: tuple[int, int] | None = None  # the piece being gathered: its start and end in ``_text``

    def _gather(self, phrases: list[str], final: bool) -> list[str]:
        out = []
        for phrase in phrases:
            start = self._text.find(phrase, self._cursor)
            if start < 0:  # not a slice of the text (cannot happen with Fire's phrases): speak it as it is
                out.append(phrase)
                continue
            self._cursor = end = start + len(phrase)
            self._held = (self._held[0] if self._held else start, end)
            if end - self._held[0] >= self._minimum:
                out.append(self._text[self._held[0]:end])
                self._held = None
        if final and self._held:
            out.append(self._text[self._held[0]:self._held[1]])
            self._held = None
        return out

    def feed(self, delta: str) -> list[str]:
        self._text += delta or ""
        return self._gather(self._inner.feed(delta), final=False)

    def finish(self) -> list[str]:
        out = self._gather(self._inner.finish(), final=True)
        self._text, self._cursor = "", 0
        return out


def decoder_seconds(text: str, box: str) -> float:
    # Budget half a second for the model's onset padding before applying the exact PCM limit.
    return len(text) * SECONDS_PER_CHAR[box] + .5


def bound_audio(samples, rate: int, text: str, box: str):
    """Fit a long render to its output budget. Discard leading silence first, then fade the cut."""
    limit = int(rate * len(text) * SECONDS_PER_CHAR[box])
    if len(samples) <= limit:
        return samples
    audible = np.flatnonzero(np.abs(samples) > .004)
    start = min(len(samples) - limit, max(0, int(audible[0]) - rate // 100)) if audible.size else 0
    out = np.array(samples[start:start + limit], copy=True)
    fade = min(len(out), max(1, rate // 100))
    if fade:
        out[-fade:] *= np.linspace(1., 0., fade)
    return out


def render_kokoro_bytes(text, **voice):
    from voice.speaker import encode_speech, render_speech, speech_sample_rate

    samples = render_speech(text, **voice)
    if samples is None:
        return None
    rate = speech_sample_rate()
    return encode_speech(bound_audio(samples, rate, text, "kokoro"), rate)
