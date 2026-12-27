"""Read MCP declarations without expanding credentials or starting a configured server."""
from __future__ import annotations

import hashlib
from importlib import import_module
import json
import os
import stat
import tomllib
from pathlib import Path

import yaml

from connections.opencode import mcp as opencode_mcp
from fire_engine.desktop_platform import for_system
from fire_engine.settings_files import Document

ORCA_FILES = (".mcp.json", ".cursor/mcp.json", ".claude.json", ".claude/mcp.json")
MAX_CONFIG = 4 * 1024 * 1024
MAX_WORKSPACES = 64



def claude_managed_folder() -> Path:
    """Where an administrator's Claude Code policy lives on this system (managed-settings.json, managed-mcp.json,
    managed-settings.d), as Claude Code reads it."""
    return for_system(mac=Path("/Library/Application Support/ClaudeCode"), windows=Path("C:/Program Files/ClaudeCode"),
                      linux=Path("/etc/claude-code"))

def obj(value):
    return value if isinstance(value, dict) else {}


def names(value):
    return [name for name in value if isinstance(name, str) and name and name != "*"] if isinstance(value, list) else []


def configured_path(environment, key: str, otherwise: Path) -> Path:
    configured = environment.get(key)
    return Path(configured).expanduser() if isinstance(configured, str) and configured else otherwise


def read(path: Path, issues: list[str], *, jsonc=False) -> dict:
    """Read one regular file, bounded even if a file changes while it is being read."""
    try:
        if not stat.S_ISREG(path.stat().st_mode):
            raise ValueError("Not a regular file")
        with path.open("rb") as handle:
            raw = handle.read(MAX_CONFIG + 1)
        if len(raw) > MAX_CONFIG:
            raise ValueError("Config too large")
        body = raw.decode("utf-8-sig")
        if path.suffix == ".toml":
            value = tomllib.loads(body)
        elif path.suffix in (".yaml", ".yml"):
            value = yaml.safe_load(body)
        elif jsonc or path.suffix == ".jsonc":
            value = Document(body, True, trailing_commas=True).root.value
        else:
            value = json.loads(body)
        if value is not None and not isinstance(value, dict):
            raise ValueError("Expected an object")
        return obj(value)
    except FileNotFoundError:
        return {}
    except (OSError, ValueError, yaml.YAMLError, RecursionError):
        issues.append(path.name)
        return {}


def registries(app: str, workspaces: list[Path], issues: list[str], environment, hermes_profile=None):
    """Yield (scope, path, workspace label, servers) in configuration order."""
    home = Path.home()
    claude = configured_path(environment, "CLAUDE_CONFIG_DIR", home / ".claude")
    gemini = configured_path(environment, "GEMINI_CLI_HOME", home) / ".gemini"
    copilot = configured_path(environment, "COPILOT_HOME", home / ".copilot")
    if app == "opencode":
        root = opencode_mcp.global_root(environment)
        plain, annotated = (root / name for name in opencode_mcp.FILES)
        plain_servers, annotated_servers = (opencode_servers(path, issues) for path in (plain, annotated))
        yield "user", plain, None, {name: config for name, config in plain_servers.items() if name not in annotated_servers}
        yield "user", annotated, None, annotated_servers
        if environment.get("OPENCODE_CONFIG"):
            path = Path(environment["OPENCODE_CONFIG"])
            if path.is_absolute() and path not in (plain, annotated):
                yield "workspace", path, None, opencode_servers(path, issues)
        if opencode_mcp.reads_project_config(environment):
            for folder in workspaces:
                for path, ancestor in opencode_mcp.project_files([folder]):
                    yield "workspace", path, folder.name, opencode_servers(path, issues, folder=ancestor)
        return
    locations = {
        "codex": [(configured_path(environment, "CODEX_HOME", home / ".codex") / "config.toml", ("mcp_servers",))],
        "copilot": [(copilot / "mcp-config.json", ("mcpServers",))],
        "gemini": [(gemini / "settings.json", ("mcpServers",))],
        "pi": [(configured_path(environment, "PI_CODING_AGENT_DIR", home / ".pi/agent") / "mcp.json", ("mcpServers",))],
        "cursor": [(configured_path(environment, "GROK_HOME", home / ".grok") / "config.toml", ("mcp_servers",)),
                   (home / ".cursor/mcp.json", ("mcpServers",))],
    }
    if app == "goose":
        adapter = import_module("connections.goose.goose_mcp")
        layers = [*(("managed" if at == 0 else "workspace", path) for at, path in enumerate(adapter.shared_files(environment))),
                  ("user", adapter.file(environment))]
        found = [(scope, path, goose_servers(adapter, path, issues)) for scope, path in layers]
        for at, (scope, path, servers) in enumerate(found):  # a later file's entry stands for an earlier one of its name
            yield scope, path, None, {name: server for name, server in servers.items() if server is not None
                                      and not any(name in later for _, _, later in found[at + 1:])}
        return
    if app == "claude-code":
        adapter = import_module("connections.claude-code.claude_mcp")
        path = adapter.profile_file(claude if environment.get("CLAUDE_CONFIG_DIR") else None)
        user = read(path, issues)
        yield "user", path, None, obj(user.get("mcpServers"))
        for folder in workspaces:
            local = obj(obj(user.get("projects")).get(str(folder)))
            project_path = folder / ".mcp.json"
            servers = obj(read_project(project_path, folder, issues).get("mcpServers"))
            disabled = names(local.get("disabledMcpjsonServers"))
            allowed = names(local.get("enabledMcpjsonServers"))
            yield "workspace", project_path, folder.name, {
                name: {**server, "_pending": name not in allowed,
                       "disabled": server.get("disabled") is True or name in disabled}
                for name, server in servers.items() if isinstance(server, dict)}
            yield "local", path, folder.name, obj(local.get("mcpServers"))
        managed = for_system(mac=Path("/Library/Application Support/ClaudeCode"), windows=None,
                             linux=Path("/etc/claude-code"))
        if managed is not None:
            yield "managed", managed / "managed-mcp.json", None, obj(read(managed / "managed-mcp.json", issues).get("mcpServers"))
        return
    if app == "gemini":
        adapter = import_module("connections.gemini-cli.gemini_mcp")
        try:
            for scope, path, label in adapter.other_scopes(gemini, adapter.system_paths(environment)):
                yield scope, path, label, obj(read(path, issues, jsonc=True).get("mcpServers"))
        except (OSError, ValueError):
            issues.append("Gemini extensions")
    if app == "hermes":
        if hermes_profile is None:
            issues.append("Hermes profile")
        else:
            path = hermes_profile.config
            yield "user", path, hermes_profile.label, obj(read(path, issues).get("mcp_servers"))
        return
    for path, keys in locations.get(app, []):
        yield "user", path, None, registry(app, read(path, issues, jsonc=app in ("gemini", "cursor")), keys)
    project_files = {
        "orca": [(name, ("mcpServers",)) for name in ORCA_FILES],
        "codex": [(".codex/config.toml", ("mcp_servers",))],
        "copilot": [(".mcp.json", ("mcpServers",)), (".github/mcp.json", ("mcpServers",))],
        "gemini": [(".gemini/settings.json", ("mcpServers",))],
        "pi": [(".pi/mcp.json", ("mcpServers",))],
        "cursor": [(".grok/config.toml", ("mcp_servers",)), (".cursor/mcp.json", ("mcpServers",))],
    }
    for folder in workspaces:
        for name, keys in project_files.get(app, []):
            path = folder / name
            yield "workspace", path, folder.name, registry(app, read_project(path, folder, issues), keys)


def read_project(path, folder, issues):
    # A workspace config cannot redirect this inspection outside that workspace.
    try:
        if not path.resolve().is_relative_to(folder.resolve()):
            return {}
    except (OSError, RuntimeError):
        issues.append(path.name)
        return {}
    return read(path, issues)


def goose_servers(adapter, path, issues):
    try:
        return adapter.named(read(path, issues), everything=True)
    except ValueError:
        issues.append(path.name)
        return {}


def opencode_servers(path, issues, *, folder=None):
    try:
        if folder is not None and not path.resolve().is_relative_to(folder.resolve()):
            return {}
        return {key[-1]: value for key, value in opencode_mcp.server_paths(read(path, issues, jsonc=True))}
    except (OSError, RuntimeError, ValueError):
        issues.append(path.name)
        return {}


def registry(app: str, payload: dict, keys: tuple[str, ...]) -> dict:
    value = payload
    for key in keys:
        value = obj(value.get(key))
    if app == "copilot" and "mcpServers" not in payload:
        return {name: server for name, server in payload.items()
                if isinstance(server, dict) and {"command", "url", "type"} & server.keys()}
    return value


def tool_rows(definitions, *, disabled=(), enabled=True) -> list[dict]:
    rows = {}
    for definition in definitions:
        tool = obj(definition)
        name = tool.get("name") if tool else definition
        if not isinstance(name, str) or not name or name == "*":
            continue
        schema = tool.get("inputSchema")
        description = tool.get("description")
        title = obj(tool.get("annotations")).get("title") or tool.get("title")
        estimate = None
        if isinstance(schema, dict):
            model_fields = {"name": name, "inputSchema": schema}
            if isinstance(description, str):
                model_fields["description"] = description
            estimate = (len(json.dumps(model_fields, ensure_ascii=False, separators=(",", ":")).encode()) + 3) // 4
        rows[name] = {"name": name, "enabled": enabled and name not in disabled, "estimatedTokens": estimate,
                      **({"title": title[:160]} if isinstance(title, str) and title else {})}
    return sorted(rows.values(), key=lambda row: row["name"].casefold())


def configured_tools(server: dict) -> tuple[list, set]:
    tools, disabled = server.get("tools"), set()
    if isinstance(tools, dict):  # Hermes filters
        disabled.update(names(tools.get("exclude")))
        tools = tools.get("include")
    configured = [*names(tools), *names(server.get("enabled_tools")), *names(server.get("includeTools"))]
    exposures = obj(server.get("toolExposure"))
    configured.extend(exposures)
    disabled.update(name for name, mode in exposures.items() if mode == "off")
    disabled.update(names(server.get("disabled_tools")) + names(server.get("excludeTools")))
    return configured, disabled


def server_identity(name: str, server: dict) -> str | None:
    """Identify a declaration without projecting its command, arguments or URL."""
    endpoint = server.get("url") or server.get("httpUrl")
    command = server.get("command")
    if isinstance(endpoint, str) and endpoint.strip():
        target = ("url", endpoint.strip())
    else:
        argv = [command, *(server.get("args") or [])] if (
            isinstance(command, str) and isinstance(server.get("args") or [], list)) else command
        if not isinstance(argv, list) or not argv or not argv[0] or not all(isinstance(arg, str) for arg in argv):
            return None
        target = ("command", argv)
    return "@" + hashlib.sha256(json.dumps([name, target], separators=(",", ":")).encode()).hexdigest()


def declarations(app, workspaces, issues, *, environment=None, fire_path=None, hermes_profile=None, projects=None):
    """Yield the public row and the private native declaration together."""
    issues = [] if issues is None else issues
    environment = {**os.environ, **(environment or {})}
    gemini = configured_path(environment, "GEMINI_CLI_HOME", Path.home()) / ".gemini"
    gemini_state = read(gemini / "mcp-server-enablement.json", issues) if app == "gemini" else {}
    if app == "hermes" and hermes_profile is None:
        from connections.hermes.hermes_mcp import selected_profile

        hermes_profile = selected_profile(environment)
    folders = workspaces if app == "orca" else workspaces[:MAX_WORKSPACES]
    registries_to_read = registries(app, folders, issues, environment, hermes_profile)
    if app == "fire" and fire_path is not None:
        registries_to_read = [("user", fire_path, None, obj(read(fire_path, issues).get("mcpServers")))]
    for scope, path, label, servers in registries_to_read:
        root = path.parent.parent if path.name == "mcp.json" else path.parent
        project = projects.get(root) if app == "orca" and projects else None
        policy = obj(read(path, issues, jsonc=True).get("mcp")) if app == "gemini" and servers else {}
        allowed = {name.casefold() for name in names(policy.get("allowed"))}
        excluded = {name.casefold() for name in names(policy.get("excluded"))}
        for name, server in servers.items():
            if not isinstance(name, str) or not name or not isinstance(server, dict):
                continue
            disabled = server.get("enabled") is False or server.get("disabled") is True
            if app == "gemini":
                key = name.casefold()
                disabled = disabled or bool(allowed and key not in allowed) or key in excluded or (
                    obj(gemini_state.get(key)).get("enabled") is False)
            pending = not disabled and server.get("_pending") is True
            transport = ("HTTP" if any(server.get(key) for key in ("url", "httpUrl")) else
                         "Stdio" if server.get("command") else "Unknown")
            configured, blocked = configured_tools(server)
            identity = server_identity(name, server)
            scope_id = hashlib.sha256(f"{path}:{label or ''}".encode()).hexdigest()[:16]
            yield {"id": f"{scope}:{scope_id}:{name}", "scope": scope, "origin": scope.capitalize(),
                         "name": name, "transport": transport, "enabled": not (disabled or pending),
                         "status": "Disabled" if disabled else "Pending approval" if pending else "Configured",
                         "sourceFile": path.name, **({"scopeLabel": label} if label else {}),
                         **({"registrationProject": project.id} if project else {}),
                         **({"identity": identity} if identity else {}),
                         "toolDefinitions": tool_rows(configured, disabled=blocked, enabled=not (disabled or pending)),
                         "toolInventory": "partial" if configured else "unavailable"}, server


def inventory(app: str, workspaces: list[Path], issues: list[str] | None = None, *, environment=None) -> list[dict]:
    return [row for row, _ in declarations(app, workspaces, issues, environment=environment)]
