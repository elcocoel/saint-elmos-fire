"""The agents' door to the engine's world commands: one list, as the window's.

An agent operates Fire through ``POST /api/surface`` (fire_engine/surface.py; the window tools, fire_engine/window_mcp.py).
That door reached only the open page's commands. The engine's own (each connected app's: its workspaces, its chats'
options, its settings…; the catalog in the contract's world/families, run by ``POST /api/commands``,
fire_engine/world_routes.py) had no agent's way in. Now, by name, through the same door:

* ``invoke``: a name the open page holds runs there, as before (the page's live window). Any other name the catalog has
  runs here, as an agent's call: ``/api/commands`` answers it with every check it has, and refuses what the engine's
  rule keeps from agents (world_routes._agent_refused: what is the user's own, and an app's writes not yet opened to
  agents). An agent's ``arguments.target`` is the command's ``{home, kind, id}``. It works with no window open too.
* ``discover`` with ``world: true`` (or ``family``) adds the world commands an agent may run, each with what it does,
  what it acts on and its arguments; the page's own come first, as before.
"""

from __future__ import annotations

import time

from fire_engine import world_routes

#: How long the page's own names are trusted before asking again (a page mounts commands as its parts come and go).
PAGE_NAMES_S = 3.0
SURFACE = "POST /api/surface"


async def catalog(app, request) -> list[dict]:
    """Every world command this door serves, as an agent sees it (``support`` says when it is refused)."""
    status, answer = await world_routes.call_route(app, request, "POST", "/api/commands",
                                                   body={"operation": "discover"}, agent=True)
    if status != 200 or not isinstance(answer, dict) or not answer.get("ok"):
        return []
    commands = (answer.get("result") or {}).get("commands")
    return [c for c in commands if isinstance(c, dict) and isinstance(c.get("name"), str)] if isinstance(commands, list) else []


def allowed(entry: dict) -> bool:
    return entry.get("engine") != SURFACE and (entry.get("support") or {}).get("state") != "denied"


def as_action(entry: dict) -> dict:
    """A world command in the page's action shape, so one list reads the same whoever holds the command."""
    target = entry.get("target") or "none"
    does = {"read": "Reads", "write": "Changes", "destructive": "Removes or ends"}.get(entry.get("effect"), "Runs")
    words = [f"{does} {'nothing in particular' if target == 'none' else 'a ' + target} in its app ({entry.get('family')})."]
    if entry.get("params"):
        words.append(f"Its arguments: {entry['params']}.")
    if target != "none":
        words.append(f"Name it in arguments.target: {{home, kind: \"{target}\", id}}"
                     + (f" (id in {entry['targetArgument']})" if entry.get("targetArgument") else "") + ".")
    if entry.get("userArguments"):
        words.append(f"The user's own, not yours to say: {', '.join(entry['userArguments'])}.")
    if entry.get("confirm") == "human":
        words.append("The user confirms it in Fire.")
    return {"name": entry["name"], "description": " ".join(words), "world": True, "family": entry.get("family"),
            "inputSchema": {"type": "object", "properties": {"target": {"type": "object", "description": "{home, kind, id}"}},
                            "additionalProperties": True}}


async def world_actions(app, request, family: str | None = None) -> list[dict]:
    return [as_action(e) for e in await catalog(app, request)
            if allowed(e) and (family is None or e.get("family") == family)]


class PageNames:
    """The open page's command names, asked of the page and kept a few seconds (per door)."""

    def __init__(self) -> None:
        self._kept: dict[str, tuple[float, frozenset[str]]] = {}

    async def get(self, relay, door: str | None, *, arrived: str) -> frozenset[str] | None:
        key = relay.door_for(door, arrived=arrived)
        kept = self._kept.get(key)
        if kept and time.monotonic() - kept[0] < PAGE_NAMES_S:
            return kept[1]
        answer = await relay.command(door, {"operation": "discover"}, arrived=arrived, timeout_s=5.0)
        if not answer.get("ok"):
            return None
        names = frozenset(a.get("name") for a in (answer.get("result") or {}).get("actions") or [] if isinstance(a, dict))
        self._kept[key] = (time.monotonic(), names)
        return names


async def invoke(app, request, action: str, arguments: dict) -> dict:
    """A world command, as an agent's call: what ``/api/commands`` answers."""
    args = dict(arguments)
    target = args.pop("target", None)
    body = {"operation": "invoke", "action": action, "arguments": args, **({"target": target} if target is not None else {})}
    status, answer = await world_routes.call_route(app, request, "POST", "/api/commands", body=body, agent=True)
    if isinstance(answer, dict) and "ok" in answer:
        return answer
    return {"ok": False, "code": "engine_error", "message": f"The engine answered {status}."}


# ── COMMANDS.md: the whole list, for an agent to read (served at /connect/COMMANDS.md, homes/connect.py) ─────────

PAGE = "COMMANDS.md"


def _standing(entry: dict) -> str:
    if entry.get("userOnly") is not True and entry.get("agency") is True and entry.get("confirm") == "human":
        return "asks"
    return "user" if world_routes._agent_refused(entry) else "agent"


def commands_page(folder=None) -> str:
    """Every command in the catalog (the window's and each app's), grouped by family: what an agent may run, what
    the user confirms, and what is the user's own. Written from the catalog, so it is never out of date."""
    commands = world_routes.load_commands(folder or world_routes.FAMILIES)
    families: dict[str, list[dict]] = {}
    for entry in commands.values():
        families.setdefault(str(entry.get("family")), []).append(entry)
    total = {s: sum(_standing(e) == s for e in commands.values()) for s in ("agent", "asks", "user")}
    lines = [
        "# Every command in Fire",
        "",
        "Fire's window and every connected app's own commands, by name: the same names its buttons and keys run. Call "
        "one with `chats_panes_act` (action: its name; arguments: its arguments, and `target` as `{home, kind, id}` "
        "where it acts on something), or `POST /api/surface` with `{\"operation\":\"invoke\",\"action\":…,"
        "\"arguments\":{…}}`. `chats_panes_view` with `family` lists one family's commands with their arguments; "
        "`{\"operation\":\"discover\",\"world\":true}` lists them all. An `arguments` schema is in `world/schema/` "
        "here. AGENCY.md says how to operate the window.",
        "",
        f"{total['agent']} you may run; {total['asks']} the user confirms in Fire (for now, ask your user to do them); "
        f"{total['user']} are the user's own (you'll get `action_unavailable` with the reason: ask your user to do it "
        "in Fire).",
        "",
    ]
    for family in sorted(families):
        entries = sorted(families[family], key=lambda e: e["name"])
        mine = [e for e in entries if _standing(e) != "user"]
        theirs = [e["name"] for e in entries if _standing(e) == "user"]
        asks = sum(_standing(e) == "asks" for e in entries)
        lines += [f"## {family}", "", f"{len(mine) - asks} you may run, {asks} the user confirms, {len(theirs)} the "
                  "user's own.", ""]
        for e in mine:
            target = e.get("target") or "none"
            words = [{"read": "reads", "write": "changes", "destructive": "removes or ends"}.get(e.get("effect"), "runs")]
            if target != "none":
                words.append(f"target `{target}`")
            if e.get("params"):
                words.append(f"arguments `{e['params']}`")
            if e.get("userArguments"):
                words.append("not yours to say: " + ", ".join(f"`{name}`" for name in e["userArguments"]))
            if _standing(e) == "asks":
                words.append("the user confirms it in Fire (for now, ask your user to do it)")
            lines.append(f"- `{e['name']}`: " + "; ".join(words) + ".")
        if theirs:
            lines += ["", "The user's own: " + ", ".join(f"`{n}`" for n in theirs) + "."]
        lines.append("")
    return "\n".join(lines)
