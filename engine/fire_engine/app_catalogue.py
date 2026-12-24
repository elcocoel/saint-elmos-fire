"""What each app says about itself, for the code that serves every app.

An app's catalogue is ``packages/saint-elmo-contract/world/homes/<app>.json``: its families, and under ``offers`` what the
shared code would otherwise have to know the app by name for (``world/schema/app-offers.schema.json`` says each one). An
app without a catalogue (one the user added over ACP) offers none of it.
"""
from __future__ import annotations

import json
from dataclasses import dataclass
from pathlib import Path

CATALOGS = Path(__file__).resolve().parents[2] / "packages" / "saint-elmo-contract" / "world" / "homes"
#: The rows Fire makes of an app's chats itself.
OF_CHATS = {"home", "chat", "chatOptions", "providerConversation", "turn", "item", "request", "queuedMessage",
            "childWork", "terminal"}


@dataclass(frozen=True)
class App:
    commands: frozenset[str]
    #: The rows it is asked for: the app's own, a chat's, and those of a chat's that only the user's session reads.
    rows: frozenset[str]
    chat_rows: frozenset[str]
    user_rows: frozenset[str]
    #: ``chats.start`` with this app's id as the agent is a start in this app. One that doesn't say is taken for one that is:
    #: a start in an app is the user's, so an agent is refused it.
    started_by_name: bool
    traits: frozenset[str]


def _read(path: Path) -> App | None:
    data = json.loads(path.read_text(encoding="utf-8"))
    if "families" not in data:
        return None
    families, offers = data["families"].values(), data.get("offers") or {}
    named = {name[0].lower() + name[1:] for family in families for name in family.get("entities", [])} - OF_CHATS
    # An app that lists no rows has the ones its families name: those that begin with "session" are a chat's.
    own = {kind for kind in named if not kind.startswith("session")}
    return App(
        commands=frozenset([*(name for family in families for name in family.get("commands", [])), *offers.get("commands", [])]),
        rows=frozenset(offers.get("rows", own)), chat_rows=frozenset(offers.get("chatRows", named - own)),
        user_rows=frozenset(offers.get("userRows", [])),
        started_by_name=offers.get("startedByName") is not False, traits=frozenset(offers.get("traits", [])))


APPS = {path.stem: app for path in sorted(CATALOGS.glob("*.json")) if (app := _read(path)) is not None}


def says(home: str, trait: str) -> bool:
    """Whether the app says this of itself (``offers.traits``)."""
    app = APPS.get(home)
    return app is not None and trait in app.traits


__all__ = ["APPS", "App", "CATALOGS", "says"]
