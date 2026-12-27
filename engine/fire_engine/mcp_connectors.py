"""Fire's MCP choices and read-only view of connected apps' MCP inventories."""
from __future__ import annotations

import asyncio
import json
import logging
import os
import re
import threading
from collections import Counter
from pathlib import Path

from fire_engine import desktop_platform, mcp_inventory, mcp_registration, window_mcp
from fire_engine.mcp_inventory import inventory

logger = logging.getLogger(__name__)

COMMAND = "settings.mcp.update"
KINDS = {"mcpConnector": "McpConnector", "mcpPreferences": "McpPreferences"}
WRITABLE = {"fire", "codex"}  # Apps that apply Fire’s tool selections.
STATE_FILE = "mcp_preferences.json"
USAGE = "MCP calls in transcripts currently held by Fire"
_LOCK = threading.Lock()
_NAME = re.compile(r"[^\x00-\x1f\x7f]{1,160}\Z")
_CODEX_NAME = re.compile(r"[A-Za-z0-9_-]+\Z")


def enabled() -> bool:
    return os.environ.get("FIRE_MCP_CONNECTORS") != "0"


def tool_set(value) -> dict:
    if not isinstance(value, dict) or len(value) > 256:
        raise ValueError("Choose a valid list of MCP servers and tools.")
    result = {}
    for name, rule in value.items():
        exclude = isinstance(rule, dict) and rule.keys() == {"except"}
        tools = rule["except"] if exclude else rule
        if (not isinstance(name, str) or not _NAME.fullmatch(name) or not isinstance(tools, list)
                or len(tools) > 512 or any(not isinstance(tool, str) or not _NAME.fullmatch(tool) for tool in tools)):
            raise ValueError("Choose valid MCP tool names.")
        unique = list(dict.fromkeys(tools))
        result[name] = {"except": unique} if exclude else unique
    return result


def choice(value, *, default: bool) -> dict:
    if type(value) is not dict:
        raise ValueError("Choose a tool selection.")
    mode = value.get("mode")
    if mode in (("all",) if default else ("all", "inherit")) and set(value) == {"mode"}:
        return value
    if not default and mode == "some" and set(value) == {"mode", "tools"}:
        return {"mode": mode, "tools": tool_set(value["tools"])}
    if default and mode == "set" and set(value) == {"mode", "name", "tools"}:
        label, tools = value["name"], value["tools"]
        if (isinstance(label, str) and _NAME.fullmatch(label.strip()) and isinstance(tools, dict)
                and tools.keys() <= WRITABLE):
            return {"mode": mode, "name": label.strip(), "tools": {app: tool_set(picks) for app, picks in tools.items()}}
    raise ValueError("Choose all tools, a named default, or a list of tools for this app.")


class Preferences:
    def __init__(self, state_root: Path) -> None:
        self.path = state_root / STATE_FILE

    def read(self) -> dict:
        try:
            saved = json.loads(self.path.read_text())
        except FileNotFoundError:
            return {"default": {"mode": "all"}, "apps": {}}
        if (not isinstance(saved, dict) or saved.get("version") != 1 or not isinstance(saved.get("apps"), dict)
                or not saved["apps"].keys() <= WRITABLE):
            raise ValueError("Invalid MCP preferences.")
        return {"default": choice(saved.get("default"), default=True),
                "apps": {app: choice(pick, default=False) for app, pick in saved["apps"].items()}}

    def update(self, arguments: dict) -> dict:
        from saint_elmo_kit.registry import write_private_text

        with _LOCK:
            state = self.read()
            if set(arguments) == {"default"}:
                state["default"] = choice(arguments["default"], default=True)
            elif (set(arguments) == {"app", "choice"} and isinstance(arguments["app"], str)
                  and arguments["app"] in WRITABLE):
                app = arguments["app"]
                pick = choice(arguments["choice"], default=False)
                if pick["mode"] == "inherit":
                    state["apps"].pop(app, None)
                else:
                    state["apps"][app] = pick
            else:
                raise ValueError("This app’s tool selection is read-only in Fire.")
            self.path.parent.mkdir(parents=True, exist_ok=True)
            write_private_text(self.path, json.dumps({"version": 1, **state}) + "\n")
            return state


def selected(preferences: dict, app: str) -> dict | None:
    pick = preferences["apps"].get(app, {})
    if pick.get("mode") == "all":
        return None
    if pick.get("mode") == "some":
        return pick["tools"]
    default = preferences["default"]
    if default.get("mode") == "set":
        return default["tools"].get(app, {})
    return None


def codex_overrides(native: dict, selected_tools: dict) -> dict:
    """Intersect with native filters. Disabling a server also saves its connection startup cost."""
    overrides = {}
    for name, value in native.items():
        if not _CODEX_NAME.fullmatch(name) or not isinstance(value, dict) or value.get("enabled") is False:
            continue
        identity = mcp_inventory.server_identity(name, value)
        rule = selected_tools.get(identity, selected_tools.get(name, selected_tools.get("*", [])))
        allowed = value.get("enabled_tools")
        denied = dict.fromkeys(mcp_inventory.names(value.get("disabled_tools")))
        key = f"mcp_servers.{name}"
        if isinstance(rule, dict):
            excluded = rule["except"]
            if excluded:
                overrides[f"{key}.disabled_tools"] = list(dict.fromkeys([*denied, *excluded]))
            continue
        include = [tool for tool in rule if tool not in denied and (allowed is None or tool in allowed)]
        if include:
            overrides[f"{key}.enabled_tools"] = include
        else:
            overrides[f"{key}.enabled"] = False
    return overrides


def is_mcp(name) -> bool:
    return isinstance(name, str) and (name.startswith("mcp__") or name.lower() == "mcptoolcall")


def transcript_usage(client_states, orca_pages) -> Counter:
    return transcript_counts(client_states, orca_pages)[0]


def transcript_counts(client_states, orca_pages) -> tuple[Counter, Counter]:
    """Count distinct, identifiable calls in transcripts already held by Fire. Read no chat contents from disk."""
    result, servers = Counter(), Counter()

    def record(app, name, server=None):
        if not isinstance(server, str) and name.startswith("mcp__"):
            path = name.removeprefix("mcp__").rsplit("__", 1)
            server = path[0] if len(path) == 2 else None
        if isinstance(server, str) and server:
            servers[("fire" if server == window_mcp.NAME else app, server)] += 1
        result[app] += 1
        if app != "fire" and server == window_mcp.NAME:
            result["fire"] += 1

    for app, states in client_states.items():
        calls = {}
        for state in states:
            for turn in (*state.get("turns", []), state.get("activeTurn") or {}):
                for part in turn.get("responseParts", []):
                    if not isinstance(part, dict) or part.get("kind") != "toolCall":
                        continue
                    call = mcp_inventory.obj(part.get("toolCall"))
                    name = call.get("toolName", "")
                    if is_mcp(name) and call.get("toolCallId"):
                        calls[(state.get("id") or state.get("resource"), turn.get("id"), call["toolCallId"])] = (
                            name, mcp_inventory.obj(call.get("_meta")).get("mcpServer"))
        for name, server in calls.values():
            record(app, name, server)
    seen = {}
    for page in orca_pages:
        for item in page.get("items", []):
            if not isinstance(item, dict):
                continue
            body = mcp_inventory.obj(item.get("body"))
            name = body.get("name")
            if body.get("kind") != "tool-call" or not is_mcp(name):
                continue
            key = (page.get("sessionId"), item.get("itemId"))
            seen[key] = name
    for name in seen.values():
        record("orca", name)
    return result, servers


def add_observed(rows: list[dict], observed: list[dict], window: dict | None = None) -> None:
    """Overlay live status / names from the app; ambiguous matches keep separate scopes. Fire's own window is one server
    wherever it is seen: Fire gives it to a chat, and it is in the app's own settings too. ``window`` is its declaration."""
    for server in observed:
        name = server.get("name")
        if not isinstance(name, str) or not name:
            continue
        origin = str(server.get("origin") or "").lower()
        scope = {"project": "workspace", "global": "user", "system": "managed"}.get(origin, origin)
        own = name == window_mcp.NAME
        candidates = [row for row in rows if row["name"] == name and (own or not scope or row["scope"] == scope)]
        candidates = candidates[:1] if own else candidates
        status = server.get("status") or "Configured"
        if len(candidates) == 1:
            row = candidates[0]
            if status != "Configured":
                row["status"] = status
                if status == "Disabled":
                    row["enabled"] = False
        elif any(row["name"] == name for row in rows) and not server.get("toolDefinitions"):
            continue
        else:
            row = {"id": f"observed:{server.get('id') or name}", "scope": "session",
                   "origin": server.get("origin") or "Session", "name": name, "enabled": status != "Disabled",
                   "status": status, "transport": server.get("transport") or "Unknown",
                   "toolDefinitions": [], "toolInventory": "unavailable"}
            if own and window:  # the same declaration as Fire's own row, so the page shows one
                row["identity"] = mcp_inventory.server_identity(name, window)
            rows.append(row)
        tool_names = server.get("tools")
        tools = server.get("toolDefinitions")
        if not isinstance(tools, list):
            tools = [word.strip() for word in re.split(r"[,\n]", tool_names)] if isinstance(tool_names, str) else []
        if tools or server.get("toolInventory") == "listed":
            projected = tools if server.get("toolDefinitions") is tools else mcp_inventory.tool_rows(tools)
            existing = {tool["name"]: tool for tool in row["toolDefinitions"]}
            for tool in projected:
                if not isinstance(tool, dict) or not isinstance(tool.get("name"), str):
                    continue
                known = existing.get(tool["name"])
                if known and known["estimatedTokens"] is not None and tool.get("estimatedTokens") is None:
                    continue
                existing[tool["name"]] = {**tool, "enabled": row["enabled"] and tool.get("enabled") is not False
                                          and (not known or known["enabled"])}
            row["toolDefinitions"] = sorted(existing.values(), key=lambda tool: tool["name"].casefold())
            row["toolInventory"] = server.get("toolInventory") or "partial"


async def orca_folders(rpc) -> tuple[list[Path], bool]:
    from fire_engine import orca_world

    reads = (("worktree.list", "worktrees", "path"), ("folderWorkspace.list", "folderWorkspaces", "folderPath"))
    results = await asyncio.gather(*(orca_world.call(rpc, method, {}) for method, _, _ in reads), return_exceptions=True)
    folders, missing = [], False
    for result, (_, collection, field) in zip(results, reads):
        if isinstance(result, Exception):
            missing = True
            continue
        payload, _ = result
        for row in mcp_inventory.obj(payload).get(collection, []):
            path = row.get(field)
            if (isinstance(path, str) and Path(path).is_absolute()
                    and not row.get("isBare") and mcp_registration.orca_mcp.is_local(row)):
                folders.append(Path(path))
    return list(dict.fromkeys(folders)), missing


def app_rows(app, home_rows: list[dict], orca_workspaces: list[Path], at: int):
    manager = getattr(app.state, "world_homes", None)
    paths: dict[str, list[Path]] = {}
    connected = {}
    environments = {}
    for row in home_rows:
        home = manager.connected(row["id"]) if manager else None
        if home is None:
            continue
        connected[row["id"]] = home
        environments[row["id"]] = mcp_inventory.obj(mcp_inventory.obj(home.entry.get("recipe")).get("env"))
        folders = {}
        for summary in home.link.sessions.values():
            meta = summary.get("_meta") or {}
            folder = (meta.get("saint-elmo/tree") or {}).get("workspace")
            if meta.get("saint-elmo/check"):
                continue
            uri = (summary.get("project") or {}).get("uri")
            if isinstance(uri, str) and uri.startswith("file:///") and (project := desktop_platform.path_from_uri(uri)):
                folders[Path(project)] = None
            if isinstance(folder, str) and Path(folder).is_absolute():
                folders[Path(folder)] = None
        paths[row["id"]] = list(folders)
    from fire_engine import orca_live

    try:
        states = {home_id: list(home.link.client.states.values()) for home_id, home in connected.items()}
        live = orca_live.hub()
        counts, server_counts = transcript_counts(states, live.state.chats.values() if live else ())
    except Exception as exc:
        # Inventory and settings still work without transcript-based sorting.
        logger.warning("MCP usage counts unavailable (%s)", type(exc).__name__)
        counts, server_counts = None, None
    return [(row, list(dict.fromkeys([*paths.get(row["id"], []), *orca_workspaces])),
             counts[row["id"]] if counts is not None else None,
             environments.get(row["id"], {}), server_counts) for row in home_rows]


def window_declaration(app) -> dict:
    """Fire's window as an app's settings declare it: its launcher, or nothing before Fire has written one."""
    from fire_engine.window_tools import launcher_path

    manager = getattr(app.state, "world_homes", None)
    launcher = launcher_path(manager.root) if manager else None
    return {"command": str(launcher)} if launcher and launcher.is_file() else {}


def declared_servers(app, home, folders, environment, issues, hermes_profile=None, *, projects=None):
    registrations = getattr(app.state, "mcp_registrations", None)
    hermes = mcp_registration.hermes_mcp
    if home == "hermes" and hermes_profile is None:
        hermes_profile = hermes.selected_profile({**os.environ, **environment})
    projects_by_root = {project.path: project for project in (projects or {}).values()} if home == "orca" else {}
    pairs = list(mcp_inventory.declarations(home, folders, issues, environment=environment,
                                            fire_path=registrations.path if registrations else None,
                                            hermes_profile=hermes_profile, projects=projects_by_root))
    copies = {}
    if registrations and home in mcp_registration.NATIVE_APPS:
        try:
            copies = registrations.read()["copies"]
        except ValueError:
            issues.append(mcp_registration.STATE_FILE)
    for row, raw in pairs:
        name = row["name"]
        config = mcp_registration.transferable(name, raw, row["scope"])
        row["copyable"] = row["enabled"] and config is not None
        if config:
            unavailable = [app for app, adapter in mcp_registration.ADAPTERS.items()
                           if adapter.native_config(name, config) is None
                           or (hasattr(adapter, "source_supported") and not adapter.source_supported(raw))]
            if (raw.keys() & {"oauth", "auth", "toolExposure", "exposure"}
                    or mcp_registration.pi_mcp.native_config(name, config) is None):
                unavailable.append("pi")
            if not hermes.source_supported(raw) or hermes.native_config(name, config) is None:
                unavailable.append("hermes")
            orca = mcp_registration.orca_mcp
            if orca.native_config(name, config) is None or not orca.source_supported(raw):
                unavailable.append("orca")
            if unavailable:
                row["copyUnavailableIn"] = unavailable
        project = (projects or {}).get(row.get("registrationProject"))
        key = mcp_registration.copy_key(home, name, project.copy_id() if project else hermes_profile.scope if hermes_profile else None)
        removable_scope = row["scope"] == "user" or (
            project is not None and row["sourceFile"] == mcp_registration.orca_mcp.FILE)
        row["removable"] = home == "fire" or (
            removable_scope and key in copies and copies[key] == mcp_registration.digest(raw))
    if home == "fire":
        raw = window_declaration(app)
        pairs.insert(0, ({"id": window_mcp.NAME, "name": window_mcp.NAME, "title": "Window tools",
                         "scope": "built-in", "origin": "Built in", "transport": "Stdio", "status": "Available",
                         "enabled": True, "copyable": bool(raw), "toolInventory": "listed",
                         **({"identity": mcp_inventory.server_identity(window_mcp.NAME, raw)} if raw else {}),
                         "toolDefinitions": mcp_inventory.tool_rows(window_mcp.tools(use_window=False))}, raw))
    return pairs


async def registration_source(app, home_rows, source, remove, destination, projects=None, project_id=None):
    from fire_engine import orca_world

    if source["home"] == "fire":
        home_rows.append({"id": "fire"})
    if not any(home["id"] == source["home"] for home in home_rows):
        raise ValueError("The source app is no longer connected.")
    folders, _ = await orca_folders(orca_world.rpc_for(app)) if any(
        home["id"] == "orca" for home in home_rows) else ([], False)
    for home, paths, _, environment, _ in app_rows(app, [row for row in home_rows if row["id"] == source["home"]],
                                                 folders, 0):
        pairs = await asyncio.to_thread(declared_servers, app, home["id"], paths, environment, [], projects=projects)
        for row, raw in pairs:
            if row["id"] != source["id"] or row.get("identity") != source.get("identity"):
                continue
            if remove and row.get("removable") and row.get("registrationProject") == project_id:
                return row["name"], raw
            if not remove and destination in row.get("copyUnavailableIn", []):
                raise ValueError(mcp_registration.UNAVAILABLE_REASONS[destination])
            if not remove and row["copyable"]:
                return row["name"], raw if row["scope"] == "built-in" else mcp_registration.transferable(
                    row["name"], raw, row["scope"])
    raise ValueError("The app’s configuration no longer has this server available for the requested change.")


async def project_rows(app, home_rows, workspaces, observed, at, entry):
    from fire_engine import orca_world

    projects, project_error = {}, False
    inspection_projects = []
    if any(home["id"] == "orca" for home in home_rows):
        orca = mcp_registration.orca_mcp
        try:
            repos, worktrees = await orca.workspace_catalog(orca_world.rpc_for(app))
            projects = orca.projects_from(repos, worktrees)
            inspection_projects = orca.inspection_projects(repos, worktrees)
        except ValueError:
            project_error = True
    source = {"via": "engine", "name": "MCP inventory", "at": at}
    rows = []
    for home, folders, usage, environment, server_counts in app_rows(app, home_rows, workspaces, at):
        home_id = home["id"]
        issues = []
        hermes = mcp_registration.hermes_mcp
        profile = await asyncio.to_thread(hermes.selected_profile, {**os.environ, **environment}) if home_id == "hermes" else None
        declarations = await asyncio.to_thread(declared_servers, app, home_id, folders, environment, issues, profile, projects=projects)
        servers = [server for server, _ in declarations]
        add_observed(servers, observed.get(home_id, []), window_declaration(app))
        rows.append(entry("mcpConnector", {"home": home_id, "id": home_id, "source": source,
                    "name": mcp_registration.NATIVE_APPS.get(home_id) or home.get("name") or home_id, **({"agent": home["agent"]} if home.get("agent") else {}),
                    "editable": home_id in WRITABLE,
                    "canRegister": home_id in mcp_registration.APPS and (home_id != "hermes" or profile is not None),
                    **({"registrationProjects": [project.public() for project in projects.values()],
                        "inspectionProjects": inspection_projects} if home_id == "orca" else {}),
                    **({"copyUnavailableReason": mcp_registration.UNAVAILABLE_REASONS[home_id]}
                       if home_id in mcp_registration.UNAVAILABLE_REASONS else {}),
                    **({"registrationNote": mcp_registration.pi_mcp.SCOPE_NOTE,
                        "registrationConfirmation": "This changes Pi's user MCP configuration.",
                        "addedNotice": "Added · reload an open Pi session to use it"} if home_id == "pi" else {}),
                    **({"registrationConfirmation": mcp_registration.ADAPTERS[home_id].CONFIRMATION}
                       if hasattr(mcp_registration.ADAPTERS.get(home_id), "CONFIRMATION") else {}),
                    **({"registrationScope": profile.scope, "registrationConfirmation": hermes.CONFIRMATION,
                        "registrationNote": f"Profile {profile.label}",
                        "addedNotice": "Added · Hermes can load it on its next gateway check"} if profile else {}),
                    "usage": usage if usage is not None else 0, "usageSource": USAGE if usage is not None else "Unavailable",
                    "incomplete": bool(issues or len(folders) > mcp_inventory.MAX_WORKSPACES
                                                                            or (home_id == "orca" and project_error)),
                    # Why, in a line: the files that couldn't be read, or how many project folders were checked.
                    **({"incompleteReason": ", ".join(dict.fromkeys(str(issue) for issue in issues))[:300] + " couldn’t be read"}
                       if issues else {"incompleteReason": f"{mcp_inventory.MAX_WORKSPACES} of {len(folders)} project folders checked"}
                       if len(folders) > mcp_inventory.MAX_WORKSPACES and home_id != "orca"
                       else {"incompleteReason": "some of Orca’s projects couldn’t be read"}
                       if home_id == "orca" and project_error else {})}))
        rows.extend(entry("mcpServer", {**server, "home": home_id, "source": source,
                    **({"usage": server_counts[(home_id, server["name"])]} if server_counts is not None else {})})
                    for server in servers)
    return rows
