"""What each connection offers, answered in one file per connection: engine/connections/<app>/features.json.

The names are the contract's (packages/saint-elmo-contract/contract.json): its ``capabilities``, which a bridge declares to
Fire, its ``behaviours``, which it doesn't, the ``metrics`` of its usage, and the ``places`` where Fire
names an app (its logo, setup, updates). The file has a section for each, and every name has one answer in it:

- ``yes``: a list of names. It works in Fire.
- ``app-cant``: name -> ``reason``, and the ``interface``, ``version`` and date (``checked``) it was seen on. Never a guess.
- ``not-built``: name -> a short reason. Fire's own gap, or not known.

``told``: the capabilities whose reason the page tells the user (the profile's ``notOffered``). ``apps``: an app's own
answers over the shared ones (the shared ACP folder), or those of the program an app was before (cursor's ``cursor-agent``). ``messageBox``: why a place of the message box's control row is empty
at one moment though the app has it (moment -> name -> reason), or ``notPlayed``, why no stand-in of the app can show its row;
engine/tests/test_message_box_row.py holds every connection to it. ``notPlayed`` by itself: Fire's own behaviours that are
``yes`` by the code though nobody has run them in this app (name -> what is known). ``helperChats``: how the app marks the chats it
starts for itself, which no list shows (``saint_elmo_kit/helper_chats.py`` reads it). ``halfwayInFiles``: the bridge has turns of the app's own chats from
files, also ones that stopped halfway, and why (``homes/at_work.py``). ``test_connections.py`` fails on a name without an
answer, ``test_usage_every_app.py`` on a metric that doesn't reach Fire's shared parts, and ``test_app_places.py`` on a place
where the code and the answer differ.

What the app itself says when it connects wins over the file (``offers``), and ``mismatches`` names where they differ.
"""
from __future__ import annotations

import json
from pathlib import Path

ANSWERS = ("yes", "app-cant", "not-built")
SECTIONS = ("capabilities", "behaviours", "metrics", "places")


def answers(section: dict) -> dict[str, tuple[str, object]]:
    """name -> (answer, its reason or None), in the file's order."""
    out = {}
    for answer in ANSWERS:
        names = section.get(answer) or {}
        for name in names:
            if name in out:
                raise ValueError(f"{name} has two answers: {out[name][0]} and {answer}")
            out[name] = (answer, names[name] if isinstance(names, dict) else None)
    return out


def load(path: Path | str, app: str | None = None) -> dict:
    """A connection's file: ``capabilities`` and ``behaviours`` as ``answers`` gives them, ``told`` and ``notPlayed``."""
    data = json.loads(Path(path).read_text(encoding="utf-8"))
    own = (data.get("apps") or {}).get(app) or {}
    return {"told": frozenset(data.get("told") or ()), "notPlayed": {**(data.get("notPlayed") or {}), **(own.get("notPlayed") or {})}, "messageBox": {**(data.get("messageBox") or {}), **(own.get("messageBox") or {})},
            **{section: {**answers(data.get(section) or {}), **answers(own.get(section) or {})} for section in SECTIONS}}


def reason(said) -> str:
    return str(said["reason"] if isinstance(said, dict) else said)


def offers(features: dict, announced: dict[str, bool] | None = None) -> dict:
    """The profile's ``capabilities`` and ``notOffered``. ``announced``: what the app said of itself when it connected."""
    announced = announced or {}
    found = features["capabilities"]
    names = [name for name, (answer, _) in found.items() if announced.get(name, answer == "yes")]
    return {"capabilities": names,
            "notOffered": {name: reason(said) for name, (answer, said) in found.items()
                           if name in features["told"] and name not in names and answer != "yes"}}


def mismatches(features: dict, announced: dict[str, bool]) -> list[str]:
    """Where the app says something else than the file: it got better (or lost something), and the file is out of date."""
    known = {**features["capabilities"], **features["behaviours"]}
    return [f"{name}: the app says it {'has' if has else 'does not have'} it, and features.json says {known[name][0]}"
            for name, has in announced.items() if name in known and has is not (known[name][0] == "yes")]


__all__ = ["ANSWERS", "SECTIONS", "answers", "load", "mismatches", "offers", "reason"]
