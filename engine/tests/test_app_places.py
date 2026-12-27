"""One standing check over every place where Fire names a connected app: its logo, finding it, setup, its pages, updates.

Each app answers for each place in its features.json (``places``; the names are the contract's). Here the answers are held
against the code, both ways: a yes that isn't there fails, and so does a no that is. Every app needs its logo, offered in
setup or not: Updates shows an app to anyone who has it. For an app users can see, "Not known" is no answer, and without
its name in the README it fails. The logo itself is read by
``packages/ui/test/app-logos.test.tsx``. A new shared file that names apps is a new place, or says below why it isn't one.
"""
from __future__ import annotations

import json
import re
from pathlib import Path

import pytest

import every_connection
from fire_engine import (acp_agents, app_catalogue, command_line_tools, connected_updates, connection_features, connection_setup,
                         desktop_platform, key_folders, mcp_inventory, mcp_registration, shortcut_preferences, terminal_routes, window_tools)
from fire_engine.connections import LIBRARY_DIR, SHIPPED

REPO = LIBRARY_DIR.parents[1]
WORLD = REPO / "packages/saint-elmo-contract/world"
PLACES = json.loads((WORLD.parent / "contract.json").read_text(encoding="utf-8"))["places"]
APPS = every_connection.apps()
SHOWN = every_connection.shown()
#: The public README: the maintainers keep it here, a public checkout has it at its root.
README = next(path for path in (REPO / "tools/export/products/fire/public/README.md", REPO / "README.md") if path.is_file())

#: An app Fire shows with the first letter of its name, and why. Empty since Pi got its logo; a new one is the user's to decide.
LETTER: dict[str, str] = {}


def _agent(app: str) -> str:
    return SHIPPED[app].agent if app in SHIPPED else app


def _source(app: str) -> dict:
    return next((row for row in connected_updates.sources().values() if row["home"] == app and "managedBy" not in row), {})


def _signs_in(app: str) -> bool:
    if app in acp_agents.rows():
        return bool(acp_agents.sign_in(app).get("login"))
    return app in connection_setup.NAMES  # Codex, Claude Code and Pi: connection_setup.account and its sign-in


def _servers(app: str) -> bool:
    """Does Fire look in the app's own settings? With no workspace, so another app's project file is not an answer."""
    issues: list[str] = []
    return bool(list(mcp_inventory.registries(app, [], issues, {})) or issues)


def _readme() -> str:
    line = next(line for line in README.read_text(encoding="utf-8").splitlines() if "all at once" in line)
    return line.split("Upcoming:")[0]


def _named(app: str) -> str:
    return SHIPPED[app].name.removesuffix(" Agent") if app in SHIPPED else app.capitalize()


#: place -> is the app there, read from the code. The logo is the page's (app-logos.test.tsx).
THERE = {
    "found": lambda app: app in SHIPPED,
    "desktopApp": lambda app: _agent(app) in desktop_platform.APP_IDS,
    "install": lambda app: app in connection_setup.DOWNLOADS,
    "setup": lambda app: app in connection_setup.NAMES,
    "signIn": _signs_in,
    "pages": lambda app: any((WORLD / "homes" / app).glob("*.json")),
    "settingsPage": lambda app: (WORLD / "homes" / app / "settings.json").is_file(),
    "catalogue": lambda app: app in app_catalogue.APPS,
    "windowInApp": lambda app: app in window_tools.APPS,
    "mcpServers": _servers,
    "mcpAdd": lambda app: app in mcp_registration.APPS,
    "updates": lambda app: bool(_source(app)),
    "updatesHeld": lambda app: "control" in _source(app),
    "shortcuts": lambda app: bool(shortcut_preferences.sources().get(app)),
    "commandLine": lambda app: app in command_line_tools.PROGRAMS,
    "noticeProfile": lambda app: (WORLD / "notification-profiles" / f"{app}.json").is_file(),
    "ownTerminal": lambda app: app in terminal_routes.ADAPTERS,
    "keyFolder": lambda app: bool(key_folders.said().get(app)),
    "readme": lambda app: re.search(rf"\b{re.escape(_named(app))}\b", _readme()) is not None,
}


def wrong(app: str, said: dict, there: dict[str, bool], *, shown: bool) -> list[str]:
    """What is wrong with an app's answers. ``there``: place -> what the code has."""
    out = []
    for place, about in PLACES.items():
        answer, why = said.get(place, ("", ""))
        where = f"{place} ({about['what']} {', '.join(about['where'])})"
        if not answer:
            out.append(f"{app}: no answer for {where}")
        elif place in there and there[place] is not (answer == "yes"):
            out.append(f"{app}: features.json says {answer}, and the code {'has' if there[place] else 'does not have'} {where}")
        elif place == "logo" and answer != "yes" and app not in LETTER:
            out.append(f"{app}: Fire shows this app without {where}")
        elif shown and place == "readme" and answer != "yes":
            out.append(f"{app}: users see this app without {where}")
        elif shown and answer != "yes" and "not known" in connection_features.reason(why).lower():
            out.append(f"{app}: users see this app, and nobody looked at {where}")
    return out


@pytest.mark.parametrize("app", APPS)
def test_every_app_answers_for_every_place(app):
    there = {place: bool(look(app)) for place, look in THERE.items()}
    found = wrong(app, every_connection.features(app)["places"], there, shown=app in SHOWN)
    assert not found, "\n".join(["", *found])


def test_every_place_is_read_from_the_code_and_says_where_it_is():
    assert set(THERE) | {"logo"} == set(PLACES)
    exported = README.parent == REPO
    for place, about in PLACES.items():
        for path in about["where"]:
            assert (REPO / path).exists() or exported and path.startswith("tools/"), f"{place}: {path} is gone"


def test_an_app_users_see_without_a_logo_or_an_answer_fails_by_name():
    good = {place: ("yes", None) for place in PLACES}
    there = dict.fromkeys(THERE, True)
    assert wrong("made-up", good, there, shown=True) == []
    for shown in (True, False):  # Updates shows an app nobody is offered yet, to anyone who has it
        [said] = wrong("made-up", {**good, "logo": ("not-built", "No logo.")}, there, shown=shown)
        assert said.startswith("made-up: Fire shows this app without logo")
    [said] = wrong("made-up", {**good, "readme": ("not-built", "Not named.")}, {**there, "readme": False}, shown=True)
    assert said.startswith("made-up: users see this app without readme")
    [said] = wrong("made-up", {**good, "updates": ("not-built", "Not known.")}, {**there, "updates": False}, shown=True)
    assert "nobody looked at updates" in said
    [said] = wrong("made-up", {**good, "updates": ("not-built", "No feed.")}, there, shown=True)
    assert "the code has updates" in said
    [said] = wrong("made-up", good, {**there, "updates": False}, shown=False)
    assert "does not have updates" in said
    assert "no answer for updates" in wrong("made-up", {k: v for k, v in good.items() if k != "updates"}, there, shown=False)[0]
    # An app nobody sees yet may still say it isn't known.
    assert wrong("made-up", {**good, "updates": ("not-built", "Not known.")}, {**there, "updates": False}, shown=False) == []


def test_no_app_is_let_through_with_a_letter():
    assert not LETTER, f"{', '.join(LETTER)}: users would see a letter. Give it its logo (AgentIcon.tsx)"


# ── lists of apps in shared code ───────────────────────────────────────────────────────────────────────────────

#: Shared files that name three connected apps or more and are no place of their own. A new app is not added to these.
NO_PLACE = {
    "engine/fire_engine/mcp_connectors.py": "which servers can be copied to an app: goes by mcpAdd",
    "engine/fire_engine/orca_chat.py": "Orca's own agents",
    "engine/fire_engine/orca_history.py": "Orca's own agents",
    "engine/fire_engine/orca_keeper.py": "the updates held for what Orca starts: goes by updatesHeld",
    "engine/fire_engine/preview_settings.py": "the preview, which no user sees",
    "engine/fire_engine/usage_routes.py": "Orca's own usage providers",
    "packages/fire-floor/src/orca-rail-views.tsx": "pages drawn before a description could say it; a new app has none here",
    "packages/fire-floor/src/terminal-agents.tsx": "the agents whose chats Orca can carry on in a terminal",
    "packages/saint-elmo-contract/world/fire-shortcuts.json": "Orca's agents for a new tab",
    "packages/saint-elmo-contract/world/schema/world.schema.json": "Orca's own agents",
    "packages/ui/src/orca/shared/agent-launch/catalog/tui-agent-display-names.ts": "Orca's own agents",
    "packages/ui/src/orca/shared/agent-launch/catalog/tui-agent-selection.ts": "Orca's own agents",
}
#: Orca's status bar, copied, and the commands of the apps that have one: each names an app where it serves it.
NO_PLACE_IN = ("packages/side-pane/src/orca/", "packages/saint-elmo-contract/world/families/")
#: The answers themselves, a place's own schema, and code that is copied or made.
NOT_READ = ("/test", "/tests/", "/lift/", "/node_modules/", "/dist/", "/world/orca-", "/world/homes/", "/examples/", "/generated/", ".generated.", "/recordings/", "/contract.json")
HOMES_LISTS = ("packages/saint-elmo-contract/world/homes/update-sources.json", "packages/saint-elmo-contract/world/homes/shortcut-sources.json")


def names_apps(text: str) -> set[str]:
    names = "|".join(map(re.escape, APPS))
    return {*re.findall(rf"""['"`]({names})['"`]""", text), *re.findall(rf"^\s*({names}):\s", text, re.M)}


def lists_of_apps() -> dict[str, set[str]]:
    out = {}
    for folder in ("engine/fire_engine", "engine/saint_elmo_kit", "engine/voice", "packages"):
        for path in (REPO / folder).rglob("*"):
            name = path.relative_to(REPO).as_posix()
            if path.suffix not in {".py", ".ts", ".tsx", ".mts", ".mjs", ".cjs", ".js", ".json", ".css"} or not path.is_file():
                continue
            if name not in HOMES_LISTS and any(part in f"/{name}" for part in NOT_READ):
                continue
            found = names_apps(path.read_text(encoding="utf-8", errors="ignore"))
            if len(found) >= 3:
                out[name] = found
    return out


def test_a_shared_file_that_lists_apps_is_a_place_or_says_why_not():
    places = {path for about in PLACES.values() for path in about["where"]}
    lists = lists_of_apps()
    new = {name: sorted(apps) for name, apps in lists.items()
           if name not in places and name not in NO_PLACE and not name.startswith(NO_PLACE_IN)}
    assert new == {}, "ask the app's row, its folder or its catalogue instead, or add the place to contract.json and an answer to every app"
    assert [name for name in NO_PLACE if name not in lists] == [], "no longer a list of apps: take it out"
