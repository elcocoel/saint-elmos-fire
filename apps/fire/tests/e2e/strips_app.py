"""A made-up app for test_strips.py: the kit's fixture home wearing a connected app's own id, name and pages.

    python strips_app.py <id> <name> <agent> <pages.json> <folder>

The pages are the ones that app's bridge declares (``declared`` below reads them), or a test's own; what they show is
made up here: three records of every kind a page asks for, and a value for every setting. No app is started and none is asked.
"""
import ast
import asyncio
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[4]
CONNECTIONS = ROOT / "engine/connections"
#: id -> name, agent, and the file its bridge declares its pages in.
APPS = {
    "claude-code": ("Claude Code", "claude", "claude-code/claude_world.py"),
    "codex": ("Codex", "codex", "codex/world.py"),
    "copilot": ("Copilot", "copilot", "copilot/sections.json"),
    "gemini": ("Gemini CLI", "gemini", "gemini-cli/sections.json"),
    "hermes": ("Hermes", "hermes", "hermes/sections.json"),
    "nod": ("Nod", "nod", "nod/sections.json"),
    "opencode": ("OpenCode", "opencode", "opencode/sections.json"),
    "pi": ("Pi", "pi", "pi/sections.json"),
}


def declared(app: str) -> list[dict]:
    """The pages this app's bridge declares, read from its file without running it."""
    path = CONNECTIONS / APPS[app][2]
    if path.suffix == ".json":
        return json.loads(path.read_text())
    for node in ast.parse(path.read_text()).body:
        if isinstance(node, ast.Assign) and getattr(node.targets[0], "id", None) == "SECTIONS":
            return ast.literal_eval(node.value)
    raise ValueError(f"{path} declares no SECTIONS")


def settings(app: str) -> tuple[set[str], dict]:
    """What this app's settings pages read: their kinds, and a value for every setting they name."""
    kinds, values = {"settingsScope"}, {}
    for path in (ROOT / "packages/saint-elmo-contract/world/homes" / app).glob("*.json"):
        page = json.loads(path.read_text())
        if page.get("kind") != "settings-form":
            continue
        kinds.add(page.get("inventory") or "settingsScope")
        for field in (field for group in page["groups"] for field in group["fields"]):
            value = {"toggle": True, "number": 4, "list": ["one", "two"], "text": "garden", "path": "/work/garden",
                     "choice": ((field.get("options") or [{}])[0]).get("value", "")}.get(field["kind"])
            values[field["id"]] = {"state": "unavailable"} if value is None else {"state": "set", "value": value}
    return kinds, values


#: An app whose own list of settings Fire reads from the installed app.
FORM = {"origin": "files", "pages": [{"id": "general", "label": "General", "groups": ["general"]}], "groups": [
    {"id": "general", "label": "General", "fields": [{"id": "greeting", "label": "Greeting", "kind": "text"},
                                                     {"id": "tidy", "label": "Tidy up", "kind": "toggle"}]}]}


def records(kinds: list[str], app: str = "") -> list[dict]:
    scopes, values = settings(app)
    values |= {"greeting": {"state": "set", "value": "Hello"}, "tidy": {"state": "set", "value": True}}
    rows = [{"kind": "settingsForm", "id": "form", "fields": FORM}] if "settingsForm" in kinds else []
    rows += [{"kind": kind, "id": "user", "fields": {"label": "Your settings", "revision": "1", "access": "editable", "values": values}}
             for kind in kinds if kind in scopes]
    return rows + _named([kind for kind in kinds if kind != "settingsForm" and kind not in scopes])


def _named(kinds: list[str]) -> list[dict]:
    words = ("Tidy the notes", "Check the release", "Review the plan")
    return [{"kind": kind, "id": f"{kind}-{number}", "fields": {
        "name": name, "title": name, "label": name, "description": f"{name} before the end of the day.", "enabled": number != 2,
        "status": "ready", "state": "ready", "scope": "user", "source": "user", "path": f"/work/garden/{kind}-{number}.md",
        "updatedAt": "2026-12-20T09:00:00Z", "createdAt": "2026-12-18T09:00:00Z",
    }} for kind in kinds for number, name in enumerate(words)]


def main() -> None:
    from saint_elmo_kit import fixture_home, registry

    home_id, name, agent, pages, folder = sys.argv[1:6]
    plain, setup = fixture_home.FixtureHome.profile, fixture_home.FixtureHome.__init__

    def profile(home: str = "fixture") -> dict:
        kept = plain(home)
        return {**kept, "home": {**kept["home"], "name": name, "agent": agent}, "world": 1,
                "sections": json.loads(Path(pages).read_text())}

    async def world(conn, params: dict) -> dict:
        return {"rows": records(params.get("kinds") or [], home_id)}

    def with_world(self, host, *args, **options) -> None:
        setup(self, host, *args, **options)
        host.requests["x-saint-elmo/world"] = world

    fixture_home.FixtureHome.profile = staticmethod(profile)
    fixture_home.FixtureHome.__init__ = with_world
    asyncio.run(fixture_home.run(registry.homes_dir(), Path(folder), mode="full", tcp=False, home_id=home_id, delta_ms=30))


if __name__ == "__main__":
    main()
