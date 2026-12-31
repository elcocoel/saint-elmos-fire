"""The files the user attached to a message, out of the words an app keeps for them.

An app told of a file by its address writes that address into the message's words, and so into the title it makes of them:
``[Resource link: file:///…/tide-times.md]`` (Copilot), ``@file:///…/tide-times.md`` and then the file's whole text
(Gemini). The user wrote none of it: the words are theirs, and the files show as files.

A file the user named with ``@`` is in the words already, as the message box writes it (packages/files/src/FileMentions.tsx):
``@notes/tide-times.md``, or in quotes when its path has a space. It shows there and nowhere else.
"""

from __future__ import annotations

from collections.abc import Callable
import os

from pathlib import PurePosixPath
import re
from urllib.parse import unquote, urlsplit

from saint_elmo_kit.find_text import inside

LINK = re.compile(r"\s*(?:\[Resource link: (file://[^\]\s]+)\]|@(file://\S+))")
READ_OUT = "\n--- Content from referenced context ---"
PICTURES = (".png", ".jpg", ".jpeg", ".gif", ".webp")


NAMED = re.compile(r"""(?<!\S)@(?:"((?:\\"|[^"\n])+)"|'([^'\n]+)'|([^\s"']\S*))""")


def _names(text: str):
    """Everything written as a named file: where it stands, and what the path may be (the whole, or without the sentence's own signs)."""
    for found in NAMED.finditer(text):
        double, single, bare = found.groups()
        if bare is None:
            yield found.start(), found.end(), double.replace('\\"', '"') if double else single
            continue
        for path in dict.fromkeys((bare, bare.rstrip(".,;:!?)]}"))):
            if path:
                yield found.start(), found.start() + 1 + len(path), path


def named(text: str, folder) -> list[tuple[int, int, str]]:
    """The files of ``folder`` these words name, and where. None in a "/" command: its words are the app's to read."""
    found: dict[int, tuple[int, str]] = {}
    if text.lstrip().startswith("/"):
        return []
    for start, end, name in _names(text):
        path = os.path.join(folder, name)
        if start not in found and os.path.isfile(path) and inside(folder, path):
            found[start] = end, path
    return [(start, *there) for start, there in found.items()]


def named_files(text: str, folder) -> list[str]:
    return list(dict.fromkeys(path for _, _, path in named(text, folder)))


def with_paths(text: str, folder, form: Callable[[str], str] = lambda path: path) -> str:
    """The words with each named file as the app itself writes one: ``form`` of what stands after the ``@``."""
    for start, end, _ in reversed(named(text, folder)):
        text = text[:start] + form(text[start + 1:end]) + text[end:]
    return text


def named_at(text: str, uri: str) -> tuple[int, int] | None:
    """Where these words name this file (``file://``)."""
    path = unquote(urlsplit(uri).path)
    return next(((start, end) for start, end, name in _names(text) if path.endswith("/" + name.replace(os.sep, "/"))), None)


def attachment(uri: str) -> dict:
    name = PurePosixPath(unquote(urlsplit(uri).path)).name
    return {"type": "resource", "uri": uri, "label": name,
            "displayKind": "image" if name.lower().endswith(PICTURES) else "document"}


def told_apart(text: str) -> tuple[str, list[dict]]:
    """The user's own words, and the files the app wrote among them (AHP ``Message.attachments``)."""
    if "file://" not in text:
        return text, []
    links = [one or other for one, other in LINK.findall(text.partition(READ_OUT)[0])]
    if not links:
        return text, []
    words = LINK.sub("", text.partition(READ_OUT)[0])
    return words, [attachment(uri) for uri in dict.fromkeys(links) if named_at(words, uri) is None]


def own_words(text: str) -> str:
    """What a chat with this first message is called: the user's words, or the file's name when there are none."""
    words, files = told_apart(text)
    return words if words.strip() or not files else files[0]["label"]
