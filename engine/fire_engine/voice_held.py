"""Words that did not go out, waiting at the live edge for the next message in their chat (all of them).

Fire host module. Every way words fail to go out ends the same way: a one-word reply the voice holds back
(``voice_pipeline.py``: a lone "Yeah." is mostly noise), the mic muted mid-sentence (``hold_heard``), an engine Not sent
(an approval open, a refused send, an exit phrase, a repeat), a socket closing mid-sentence, and the rows the page itself
gives up on (``POST /api/heard {wait}``). Their row stays at the live edge, Not sent, with Send and Discard. If the user
does neither, the words go in front of the next message in the same chat: "Yeah." then "Let's do the lists." goes out
as one message, "Yeah, let's do the lists." Several go in order. A spoken message takes them here (``take``); a typed
one names them (``take_keys``: the page joins them in front, so it draws the joined message as their rows leave).

One store per door (``app.py``), keyed by chat, so words wait across that chat's voice sockets (a chat change opens a
new one). Send (``POST /api/turn {resend, held}``) releases its words first; Discard (``POST /api/heard {discard}``)
forgets them. Words that already went in front of a message are never sent again.
"""

from __future__ import annotations

from collections.abc import Iterable

#: How many words that went in front of a message a chat remembers (for a Send pressed as its word went out).
JOINED_KEPT = 64

#: Why a one-word reply waits: the one waiting row the page draws without its reason (the frame marks it ``held``).
ONE_WORD = "One word"


class HeldWords:
    """Per chat: the words waiting, oldest first, each by its utterance's correlation key (and why it waits)."""

    def __init__(self) -> None:
        self._waiting: dict[str, list[tuple[str, str]]] = {}
        self._joined: dict[str, list[str]] = {}
        self._reasons: dict[str, str] = {}

    def hold(self, chat: str, key: str, text: str, reason: str | None = None) -> None:
        if not chat or not key or not text.strip():
            return
        words = self._waiting.setdefault(chat, [])
        if all(held != key for held, _ in words):
            words.append((key, text))
            if reason:
                self._reasons[key] = reason

    def reason(self, key: str) -> str | None:
        """Why these words wait ("One word", "Voice off", Orca's refusal), for a socket that draws them again."""
        return self._reasons.get(key)

    def waiting(self, chat: str) -> list[tuple[str, str]]:
        return list(self._waiting.get(chat, ()))

    def take(self, chat: str) -> list[tuple[str, str]]:
        """Every word waiting in ``chat``, oldest first: they leave, to go in front of the message being sent."""
        words = self._waiting.pop(chat, [])
        self._went(chat, words)
        return words

    def take_keys(self, chat: str, keys: Iterable[str]) -> list[tuple[str, str]]:
        """The waiting words a typed message names (the page put them in front of it), in their order: they leave as
        ``take`` gives them out. A key not waiting here (another page sent it) is skipped."""
        wanted = set(keys)
        words = self._waiting.get(chat, [])
        taken = [held for held in words if held[0] in wanted]
        if not taken:
            return []
        rest = [held for held in words if held[0] not in wanted]
        if rest:
            self._waiting[chat] = rest
        else:
            del self._waiting[chat]
        self._went(chat, taken)
        return taken

    def _went(self, chat: str, words: list[tuple[str, str]]) -> None:
        if not words:
            return
        joined = self._joined.setdefault(chat, [])
        joined.extend(key for key, _ in words)
        del joined[:-JOINED_KEPT]

    def restore(self, chat: str, words: list[tuple[str, str]]) -> None:
        """Words ``take`` gave out for a message that did not go after all: waiting again, in front, as they were."""
        if not words:
            return
        keys = {key for key, _ in words}
        self._joined[chat] = [key for key in self._joined.get(chat, []) if key not in keys]
        self._waiting[chat] = [*words, *(held for held in self._waiting.get(chat, []) if held[0] not in keys)]

    def release(self, chat: str, key: str) -> str:
        """Send pressed on one word: ``"held"`` (it was waiting and no longer is), ``"joined"`` (it already went in
        front of a message: never again) or ``"unknown"`` (never held here, e.g. the engine restarted: send it)."""
        words = self._waiting.get(chat, [])
        for index, (held, _) in enumerate(words):
            if held == key:
                del words[index]
                if not words:
                    del self._waiting[chat]
                return "held"
        return "joined" if key in self._joined.get(chat, ()) else "unknown"

    def discard(self, chat: str, key: str) -> None:
        """Discard pressed: the words are forgotten, so they never go in front of a message."""
        self.release(chat, key)
        self._reasons.pop(key, None)


def joined_message(words: Iterable[str], text: str) -> str:
    """The held words in front of ``text``, as one message: "Yeah." + "Let's do the lists." -> "Yeah, let's do the
    lists." A word's final period (or comma) becomes a comma and what follows starts lower case ("I" and a word with
    more capitals, "OK", keep theirs); a question or an exclamation keeps its mark and what follows its capital
    ("Really? That's odd.")."""
    out = ""
    for piece in (*words, text):
        piece = piece.strip()
        if not piece:
            continue
        base = out.rstrip(".…,;: ")
        if not base:
            out = piece
        elif out.endswith(("?", "!")):
            out = f"{out} {piece}"
        else:
            out = f"{base}, {_lower_start(piece)}"
    return out


def _lower_start(text: str) -> str:
    first = text.split(maxsplit=1)[0]
    if first == "I" or first.startswith(("I'", "I’")) or not first[:1].isupper() or any(c.isupper() for c in first[1:]):
        return text
    return text[:1].lower() + text[1:]
