"""The files the user attached to a message, out of the words an app keeps for them.

An app told of a file by its address writes that address into the message's words, and so into the title it makes of them:
``[Resource link: file:///…/tide-times.md]`` (Copilot), ``@file:///…/tide-times.md`` and then the file's whole text
(Gemini). The user wrote none of it: the words are theirs, and the files show as files.
"""

from pathlib import PurePosixPath
import re
from urllib.parse import unquote, urlsplit

LINK = re.compile(r"\s*(?:\[Resource link: (file://[^\]\s]+)\]|@(file://\S+))")
READ_OUT = "\n--- Content from referenced context ---"
PICTURES = (".png", ".jpg", ".jpeg", ".gif", ".webp")


def attachment(uri: str) -> dict:
    name = PurePosixPath(unquote(urlsplit(uri).path)).name
    return {"type": "resource", "uri": uri, "label": name,
            "displayKind": "image" if name.lower().endswith(PICTURES) else "document"}


def told_apart(text: str) -> tuple[str, list[dict]]:
    """The user's own words, and the files the app wrote among them (AHP ``Message.attachments``)."""
    if "file://" not in text:
        return text, []
    links = [one or other for one, other in LINK.findall(text.partition(READ_OUT)[0])]
    return (LINK.sub("", text.partition(READ_OUT)[0]), [attachment(uri) for uri in dict.fromkeys(links)]) if links else (text, [])


def own_words(text: str) -> str:
    """What a chat with this first message is called: the user's words, or the file's name when there are none."""
    words, files = told_apart(text)
    return words if words.strip() or not files else files[0]["label"]
