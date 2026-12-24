"""Orca's saved chats: every one Orca keeps, as its own list gives them (``aiVault.listSessions``, ``unlimited``).

Orca reads them from its own index and answers in one go, so they are not read in batches as the other apps' old chats are
(``saint_elmo_kit/chat_list.py``): each workspace says how many it closed, however old they are. The list has terminal
sessions too; a chat carries ``structuredSession``.
"""

from __future__ import annotations

from datetime import datetime
from typing import Any

EVERY = {"unlimited": True}
ANSWER_S = 20.0


def ms(value: Any) -> int | None:
    """Orca's ISO timestamps (or numbers) as epoch milliseconds."""
    if isinstance(value, (int, float)):
        return int(value)
    if isinstance(value, str) and value:
        try:
            return int(datetime.fromisoformat(value.replace("Z", "+00:00")).timestamp() * 1000)
        except ValueError:
            return None
    return None


def chat_of(entry: dict) -> str:
    ref = entry.get("structuredSession")
    return str(ref.get("sessionId") or "") if isinstance(ref, dict) else ""


def sessions(found: dict) -> list[dict]:
    return [entry for entry in found.get("sessions") or [] if isinstance(entry, dict)]


class SavedChats:
    """The saved chats, in Orca's order, as it last listed them."""

    def __init__(self) -> None:
        self.rows: dict[str, dict] = {}
        self.version = 0  # another one whenever a row came, went or changed

    def take(self, found: dict) -> None:
        rows = {chat: entry for entry in sessions(found) if (chat := chat_of(entry))}
        if rows != self.rows:
            self.rows = rows
            self.version += 1


__all__ = ["ANSWER_S", "EVERY", "SavedChats", "chat_of", "ms", "sessions"]
