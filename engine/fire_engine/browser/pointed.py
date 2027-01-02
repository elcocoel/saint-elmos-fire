"""What the person pointed at on a page. The message box holds its picture, as it holds any; what Orca writes about it (the
address, the element, its text, its styles) waits here by that picture's place in the chat's own store, and goes along with
the message that carries the picture, however that is sent: typed, spoken, or into a running turn."""
from __future__ import annotations

import contextlib
import hashlib
from pathlib import Path

MOST_KEPT = 500


class Pointed:
    def __init__(self, state_root: Path) -> None:
        self.folder = Path(state_root) / "browser" / "pointed"

    def _place(self, path: str) -> Path:
        return self.folder / hashlib.sha256(path.encode()).hexdigest()[:32]

    def keep(self, path: str, note: str) -> None:
        """Blocking. A draft outlives a quit, so this does too."""
        self.folder.mkdir(parents=True, exist_ok=True)
        self._place(path).write_text(note, encoding="utf-8")
        for old in sorted(self.folder.iterdir(), key=lambda one: one.stat().st_mtime, reverse=True)[MOST_KEPT:]:
            old.unlink(missing_ok=True)

    def told(self, text: str, attachments: list) -> str:
        """The person's words, and after them the note of each thing they pointed at, in the order of the pictures."""
        notes = []
        for one in attachments:
            path = one.get("path") if isinstance(one, dict) else one
            if isinstance(path, str):
                with contextlib.suppress(OSError):
                    notes.append(self._place(path).read_text(encoding="utf-8"))
        return "\n\n".join([*([text.rstrip()] if text.strip() else []), *notes]) if notes else text
