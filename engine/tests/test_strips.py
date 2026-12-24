"""Where every connected app's pages stand: each bridge says it, by one rule.

Every declaration in ``engine/connections`` is found, not listed here, so a new app is held to the rule from its first day.
What the window makes of it is ``apps/fire/tests/e2e/test_strips.py``'s, which needs a browser.
"""

from __future__ import annotations

import ast
import json
from pathlib import Path

import pytest
from fire_engine.home_sections import ORCA_SECTIONS, PLACEMENTS, read_sections

CONNECTIONS = Path(__file__).resolve().parents[1] / "connections"
#: What a person sets once: in Settings, under that app.
SET_ONCE = {"settings", "agents", "skills", "hooks", "plugins", "extensions", "mcp", "memory", "instructions", "lsp", "permissions",
            "model", "models", "accounts", "auth", "commands", "environments", "integrations", "channels"}
#: The left strip holds a few pages about the whole app, beside its lists of chats.
FEW = 6


def _declared() -> dict[str, list[dict]]:
    found = {path.parent.name: json.loads(path.read_text()) for path in CONNECTIONS.glob("*/sections.json")}
    for path in CONNECTIONS.glob("*/*.py"):
        for node in ast.parse(path.read_text()).body:
            if isinstance(node, ast.Assign) and getattr(node.targets[0], "id", None) == "SECTIONS" and isinstance(node.value, (ast.List, ast.Tuple)):
                found[path.parent.name] = list(ast.literal_eval(node.value))
    return found


DECLARED = _declared()


def test_every_app_with_pages_is_here():
    assert {"claude-code", "codex", "copilot", "gemini-cli", "hermes", "nod", "opencode", "pi"} <= set(DECLARED)


@pytest.mark.parametrize("app", sorted(DECLARED))
def test_an_apps_pages_stand_by_the_one_rule(app):
    pages = DECLARED[app]
    assert [page["id"] for page in read_sections(pages) or []] == [page["id"] for page in pages], "the engine drops one"
    places: dict[str, list[dict]] = {}
    for page in pages:
        assert page.get("placement", "left") in PLACEMENTS
        places.setdefault(page.get("placement", "left"), []).append(page)
    misplaced = [page["id"] for page in pages if page["id"] in SET_ONCE and page.get("placement") != "settings"]
    assert not misplaced, f"set once and forgotten, so in Settings: {misplaced}"
    left = [page for page in places.get("left", []) if page["view"] != "workspace-tree"]
    assert len(left) <= FEW, f"the left strip holds a few pages about the whole app, not {len(left)}"
    assert len(places.get("top", [])) <= 1, "above the logos: the app's search at most"
    for place, here in places.items():
        usable = [not page.get("unavailable") for page in here]
        assert usable == sorted(usable, reverse=True), f"{place}: a page that can't be used here stands last"


def test_orcas_own_order_is_kept():
    """Orca's strips are the model: a few pages on the left, the open workspace's on the right."""
    pages = read_sections(ORCA_SECTIONS)
    assert pages and any(page.get("placement") == "right" for page in pages)
    assert not any(page.get("placement") == "settings" for page in pages)
    assert [page["id"] for page in pages if page.get("placement") == "top"] == ["search"]  # above the logos, as in 0.2.102


def test_a_page_with_a_place_nobody_knows_is_kept_on_the_left():
    page = {"id": "one", "label": "One", "icon": "files", "view": "one", "placement": "ceiling"}
    assert [("placement" in row, row["id"]) for row in read_sections([page])] == [(False, "one")]
