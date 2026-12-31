"""The pictures of a chat that its app hands over as bytes, in the one form every bridge sends and Fire's chat draws.

A picture the user sent from the app's own window is an attachment of their message, as one sent from Fire
(``of_message``). One a tool gave back (a file the agent looked at, a screenshot, a picture it made) is a ``resource`` of the
call's ``result.content``, beside what the call printed (``of_result``). Both name a file in the bridge's own store, so that
the page reads it as it reads any picture of a chat (``resourceRead``) and a chat's state holds no bytes.

One that arrives now is kept at once (``keep``). One in an old chat that the app still has on disk is only given its place
(``later``) and is read there when somebody looks at it (``fetch``): reading a list of chats writes no pictures.
"""

from __future__ import annotations

import base64
import binascii
from collections.abc import Callable
import hashlib
import os
from pathlib import Path
import re

ENDINGS = {"image/png": ".png", "image/jpeg": ".jpg", "image/gif": ".gif", "image/webp": ".webp"}
#: One picture. Its answer to the page, in base64, has to fit in one frame (host.py ``MAX_FRAME``).
LARGEST = 11 * 1024 * 1024
#: The pictures of one call.
MOST = 20
NAME = "picture"


def kind_of(data: bytes) -> str | None:
    """What the bytes are, whatever the app calls them; None: no picture the page draws."""
    if data.startswith(b"\x89PNG\r\n\x1a\n"):
        return "image/png"
    if data.startswith(b"\xff\xd8\xff"):
        return "image/jpeg"
    if data.startswith((b"GIF87a", b"GIF89a")):
        return "image/gif"
    return "image/webp" if data[:4] == b"RIFF" and data[8:12] == b"WEBP" else None


def decoded(data) -> bytes | None:
    """The bytes of a picture an app sends as base64, bare or as a ``data:`` address; None: too large, or none."""
    if not isinstance(data, str) or not data:
        return None
    if data.startswith("data:"):
        head, _, data = data.partition(",")
        if not head.endswith(";base64"):
            return None
    if len(data) > LARGEST * 4 // 3 + 4:
        return None
    try:
        return base64.b64decode(data)
    except (binascii.Error, ValueError):
        return None


def _named(name: str | None, kind: str) -> str:
    """The file's name: what the page calls the picture. The ending says what it is."""
    stem = re.sub(r"[\x00-\x1f/\\:*?\"<>|]", " ", os.path.splitext(re.split(r"[/\\]", name or "")[-1])[0]).strip(" .")[:80]
    return (stem or NAME) + ENDINGS[kind]


class Pictures:
    def __init__(self, store: Path) -> None:
        self.store = Path(store)
        self._later: dict[tuple[str, str], Callable[[], object]] = {}  # (folder, name) in the store -> its bytes

    def _write(self, path: Path, data: bytes) -> None:
        if path.exists():
            return
        path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
        part = path.with_name(f".{os.getpid()}.part")
        part.write_bytes(data)
        os.chmod(part, 0o600)
        os.replace(part, path)

    def keep(self, data, name: str | None = None) -> Path | None:
        """A picture's bytes (or their base64) as a file of the store; None when they are no picture, or too large."""
        data = data if isinstance(data, bytes) else decoded(data)
        kind = kind_of(data) if data and len(data) <= LARGEST else None
        if kind is None:
            return None
        path = self.store / hashlib.sha256(data).hexdigest()[:32] / _named(name, kind)
        try:
            self._write(path, data)
        except OSError:
            return None
        return path

    def later(self, place: str, kind, read: Callable[[], object], name: str | None = None) -> Path | None:
        """The file a picture gets once it is looked at. ``place`` says where the app has it, the same each time; ``read``
        gets its bytes (or their base64) from there."""
        if kind not in ENDINGS:
            return None
        path = self.store / hashlib.sha256(place.encode()).hexdigest()[:32] / _named(name, kind)
        self._later[path.parent.name, path.name] = read
        return path

    def fetch(self, path: Path) -> None:
        """Before a file of the store is read: a picture that waits to be looked at is put there."""
        read = self._later.get((path.parent.name, path.name))
        if read is None or path.exists():
            return
        try:
            found = read()
            data = found if isinstance(found, bytes) else decoded(found)
            if data and len(data) <= LARGEST and kind_of(data):
                self._write(path, data)
        except (OSError, ValueError, LookupError, TypeError, AttributeError, StopIteration):
            return  # the app has it no more


def of_message(path: Path) -> dict:
    """A picture of the user's, as an attachment of their message (AHP ``Message.attachments``)."""
    return {"type": "resource", "uri": path.as_uri(), "label": path.name, "displayKind": "image"}


def of_result(paths: list[Path | None]) -> list[dict]:
    """The pictures a call gave back, for its ``result.content``."""
    return [{"type": "resource", "uri": path.as_uri(), "contentType": next(kind for kind, end in ENDINGS.items() if end == path.suffix)}
            for path in dict.fromkeys(filter(None, paths))][:MOST]


def in_result(content) -> list[str]:
    """The addresses of the pictures in a call's ``result.content``."""
    return [block["uri"] for block in content if isinstance(block, dict) and block.get("type") == "resource"
            and isinstance(block.get("uri"), str) and str(block.get("contentType") or "").startswith("image/")] if isinstance(content, list) else []


__all__ = ["ENDINGS", "LARGEST", "MOST", "Pictures", "decoded", "in_result", "kind_of", "of_message", "of_result"]
