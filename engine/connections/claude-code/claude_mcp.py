"""Owner-approved Claude Code user registrations, using the installed CLI's config commands."""
from __future__ import annotations

import json
from pathlib import Path
import shutil
import subprocess
import tempfile

from fire_engine.cli_launch import launch
from fire_engine.desktop_platform import for_system
from fire_engine.mcp_argv import NAME, launch_fields
from fire_engine.mcp_inventory import read

LABEL = "Claude Code"
#: The Mac's sandbox-exec lets the CLI read its registration back with no network or child process; other systems have
#: no such sandbox, so they never read back.
SANDBOX = for_system(mac=Path("/usr/bin/sandbox-exec"), windows=None, linux=None)
LIVE_READBACK = SANDBOX is not None and SANDBOX.is_file()
# get performs a health check. Let the native binary read the selected profile, but never
# connect to the endpoint or run the configured command while inspecting its registration.
GET_SANDBOX = ('(version 1)(allow default)(deny network*)(deny process-fork)(deny process-exec)'
               '(allow process-exec (literal (param "CLI")))')
RESERVED = {"__proto__", "prototype", "constructor", "toString", "toLocaleString", "valueOf",
            "hasOwnProperty", "isPrototypeOf", "propertyIsEnumerable", "__defineGetter__",
            "__defineSetter__", "__lookupGetter__", "__lookupSetter__"}


def source_supported(raw):
    # Test the original declaration. Projection alone could drop an OAuth secret or a tool filter.
    credential_maps = {"env", "environment", "headers", "http_headers"}
    if any(raw[key] != {} for key in credential_maps & raw.keys()):
        return False
    if raw.keys() - credential_maps - {"type", "command", "args", "url", "httpUrl", "tools", "enabled", "disabled", "_pending"}:
        return False
    if "tools" in raw and raw["tools"] != ["*"]:
        return False
    endpoints = {"url", "httpUrl"} & raw.keys()
    if endpoints:
        return (len(endpoints) == 1 and "command" not in raw and "args" not in raw
                and raw.get("type") in (None, "http", "streamable-http", "remote"))
    return raw.get("type") in (None, "local", "stdio")


def valid_name(name):
    return isinstance(name, str) and NAME.fullmatch(name) and name not in RESERVED


def native_config(name, portable):
    fields = launch_fields(portable) if valid_name(name) and isinstance(portable, dict) else None
    if fields is None:
        return None
    coordinates = [fields["url"]] if "url" in fields else [fields["command"], *fields["args"]]
    if not all(text.isprintable() for text in coordinates):
        return None
    return {"type": "http" if "url" in fields else "stdio", **fields}


def profile_file(profile):
    legacy = (profile or Path.home() / ".claude") / ".config.json"
    return legacy if legacy.exists() else (profile or Path.home()) / ".claude.json"


def mapping(document, field):
    value = document.get(field, {})
    if not isinstance(value, dict):
        raise ValueError("Claude Code’s configuration could not be identified.")
    return value


def saved(path, managed, folders, name):
    issues = []
    user = read(path, issues)
    projects = mapping(user, "projects")
    roots = set(folders)
    for folder, project in projects.items():
        if not isinstance(project, dict):
            raise ValueError("Claude Code’s local configuration could not be identified.")
        if name in mapping(project, "mcpServers"):
            raise ValueError("A local Claude Code configuration already declares this name.")
        if Path(folder).is_absolute():
            roots.add(Path(folder))
    # Claude also discovers .mcp.json in ancestors of a project.
    parents = {parent for root in roots for parent in (root, *root.parents)}
    for folder in parents:
        if name in mapping(read(folder / ".mcp.json", issues), "mcpServers"):
            raise ValueError("A Claude Code project already declares this name.")
    if (managed / "managed-mcp.json").exists():
        raise ValueError("Claude Code’s administrator controls these registrations.")
    settings = [managed / "managed-settings.json", *sorted((managed / "managed-settings.d").glob("*.json"))]
    if any(name in mapping(read(file, issues), "managedMcpServers") for file in settings):
        raise ValueError("Claude Code’s administrator declares this name.")
    servers = mapping(user, "mcpServers")
    if issues or (name in servers and not isinstance(servers[name], dict)):
        raise ValueError("Claude Code’s configuration could not be read.")
    return servers.get(name)


def matches(result, name, expected):
    if expected is None:
        return result.returncode == 1 and result.stderr.startswith(f'No MCP server named "{name}". '.encode())
    lines = result.stdout.decode().splitlines()
    if result.returncode or lines[:2] != [f"{name}:", "  Scope: User config (available in all your projects)"]:
        return False
    statuses = {"  Status: ✘ Failed to connect", "  Status: ✘ Connection error"}
    if len(lines) < 3 or lines[2] not in statuses:
        return False
    fields = [line for line in lines if line.startswith(("  Type:", "  URL:", "  Command:", "  Args:"))]
    if expected.get("type") == "http" and isinstance(expected.get("url"), str):
        return fields == ["  Type: http", "  URL: " + expected["url"]]
    args = expected.get("args")
    if (expected.get("type") != "stdio" or not isinstance(expected.get("command"), str)
            or not isinstance(args, list) or not all(isinstance(arg, str) for arg in args)):
        return False
    return fields == ["  Type: stdio", "  Command: " + expected["command"], "  Args: " + " ".join(args)]


def change(program, profile, managed, folders, name, config, remove):
    if not program or not valid_name(name) or type(remove) is not bool or not isinstance(config, dict):
        raise ValueError("Choose a configured MCP server.")
    # The ownership digest covers the full native declaration. Removal passes only the
    # name to Claude, including when the owner has already uninstalled the executable.
    expected = config if remove else native_config(name, config)
    if expected is None:
        raise ValueError("These settings cannot be safely passed on Claude Code’s command line.")
    if not LIVE_READBACK:
        raise ValueError("Claude Code’s user configuration cannot be verified without starting the server on this system.")
    with tempfile.TemporaryDirectory(prefix="fire-claude-mcp-") as tmp:
        cwd = Path(tmp).resolve()

        def run(args, *, reading=False):
            argv, env = launch([program, "mcp", *args], app="claude-code")
            env.update(DISABLE_AUTOUPDATER="1", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC="1",
                       NO_COLOR="1", FORCE_COLOR="0", npm_config_update_notifier="false")
            env.pop("MCP_CLIENT_SECRET", None)
            if profile is not None:
                env["CLAUDE_CONFIG_DIR"] = str(profile)
            if reading:
                binary = Path(shutil.which(argv[0]) or argv[0]).resolve()
                argv = ["/usr/bin/sandbox-exec", "-D", f"CLI={binary}", "-p", GET_SANDBOX, *argv]
            return subprocess.run(argv, env=env, cwd=cwd, stdin=subprocess.DEVNULL, capture_output=True,
                                  timeout=7, check=False)

        def verify(wanted):
            entry = saved(profile_file(profile), managed, folders, name)
            if entry != wanted or not matches(run(["get", name], reading=True), name, wanted):
                raise ValueError("Claude Code’s effective user registration changed.")
            if saved(profile_file(profile), managed, folders, name) != wanted:
                raise ValueError("Claude Code’s saved registration changed.")

        verify(expected if remove else None)
        args = ["remove", "--scope", "user", name] if remove else [
            "add-json", "--scope", "user", name, json.dumps(expected)]
        if run(args).returncode:
            raise ValueError("Claude Code declined the registration change.")
        verify(None if remove else expected)
    return {"registered": not remove}
