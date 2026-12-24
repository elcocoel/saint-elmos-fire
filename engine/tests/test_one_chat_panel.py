"""Every connected app's chats are in the one chat panel: no page of an app lists them again, and the rail's buttons that
opened such a page open the panel."""
from __future__ import annotations

import json
import re
from pathlib import Path

import pytest

from fire_engine.home_sections import read_sections

ENGINE = Path(__file__).resolve().parents[1]
CONNECTIONS = ENGINE / "connections"
PAGES = ENGINE.parent / "packages" / "saint-elmo-contract" / "world" / "homes"
CHATS = {"hermes": {"sessions": False, "search-sessions": True, "projects": False}, "copilot": {"sessions": False},
         "opencode": {"sessions": False}, "nod": {"chat": False}}


@pytest.mark.parametrize("app", CHATS)
def test_the_button_opens_the_panel_and_a_search_its_filter(app):
    sections = {row["id"]: row for row in read_sections(json.loads((CONNECTIONS / app / "sections.json").read_text(encoding="utf-8")))}
    for ident, filters in CHATS[app].items():
        assert sections[ident]["view"] == "workspace-tree"
        assert sections[ident].get("filter", False) is filters
        assert not (PAGES / app / f"{ident}.json").exists(), "a page of its own would take the panel's place"


def test_no_app_has_a_page_in_the_place_of_the_panel():
    """A section that shows the panel has no page of its own: whichever app, also one made later."""
    for source in CONNECTIONS.glob("*/*.*"):
        if source.suffix not in (".json", ".py"):
            continue
        for ident in re.findall(r'"id":\s*"([\w-]+)"[^{}]*"view":\s*"workspace-tree"', source.read_text(encoding="utf-8")):
            home = {"gemini-cli": "gemini"}.get(source.parent.name, source.parent.name)
            assert not (PAGES / home / f"{ident}.json").exists(), f"{home}/{ident}"
