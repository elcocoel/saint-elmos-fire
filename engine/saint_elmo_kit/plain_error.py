"""An app's error as one line a person can read: its own sentence, never the code, number or envelope around it."""
from __future__ import annotations

import ast
import json
import re

#: The line when an app gave nothing a person can read.
NO_REASON = "The app did not finish the turn."
#: Where an envelope keeps its sentence, in the order they are asked.
KEYS = ("message", "error", "detail", "errorMessage", "error_description", "description", "reason")
#: What comes before a sentence: a status number, the kind of error, the connection's own label.
BEFORE = re.compile(
    r"^(?:(?:API )?Error:\s*|(?:Error code|status(?: code)?|code):?\s*\d{3}\s*[-:,]?\s*|unexpected status \d{3}[^:]{0,40}:\s*"
    r"|(?:HTTP\s*)?[45]\d\d\s*[-:]\s*|(?:HTTP\s*)?[45]\d\d\s+(?=(?-i:[A-Z{\[])))", re.IGNORECASE)
#: What comes after or inside one: the address it was asked at, the request's number, the status again.
AROUND = re.compile(r"\s+for url \(\S+\)|,?\s*\b(?:url|request[ _-]id|cf-ray):\s*\S+|\s*\((?:HTTP|status(?: code)?)\s*\d{3}\)|\bHTTP \d{3}:\s*|\[Errno -?\d+\]\s*", re.IGNORECASE)
#: One word a person can read ("Overloaded"); any other single word is a code ("billing", "model_not_found", "429").
WORD = re.compile(r"[A-Z][a-z]+[.!]?")


def _sentence(value, depth: int = 0) -> str:
    """The sentence inside a parsed envelope."""
    if isinstance(value, str):
        return value.strip()
    if depth < 6 and isinstance(value, (list, tuple)):
        return next((found for one in value if (found := _sentence(one, depth + 1))), "")
    if depth < 6 and isinstance(value, dict):
        return next((found for key in KEYS if (found := _sentence(value.get(key), depth + 1))), "")
    return ""


def _opened(text: str) -> tuple[str, str] | None:
    """(the words before an envelope, the sentence in it), when the text holds one."""
    for at in (i for i, letter in enumerate(text) if letter in "{["):
        try:
            value, _ = json.JSONDecoder().raw_decode(text[at:])
        except (ValueError, RecursionError):
            try:
                value = ast.literal_eval(text[at:text.rindex("}" if text[at] == "{" else "]") + 1])
            except (ValueError, SyntaxError, MemoryError, RecursionError):
                continue
        if isinstance(value, (dict, list)) and value:
            return text[:at], _sentence(value)
    return None


def plain_error(words) -> str:
    """``words`` as one line: the app's own sentence, or NO_REASON when there is none in it."""
    text = str(words or "").strip()[:20_000]
    for _ in range(5):  # an envelope can hold another
        opened = _opened(text)
        if opened is None:
            break
        text = opened[1] or opened[0].rstrip(" :,-")
    text = " ".join(next((part for part in re.split(r"\n\s*\n", text) if part.strip()), "").split())
    while (cut := BEFORE.sub("", text, count=1)) != text:
        text = cut
    text = AROUND.sub("", text).strip()
    if text.startswith(("{", "[")) or not re.search(r"[^\W\d_]", text) or (" " not in text and text.isascii() and not WORD.fullmatch(text)):
        return NO_REASON
    return text
