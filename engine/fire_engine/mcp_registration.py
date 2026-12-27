"""Owner-controlled MCP registrations. Raw declarations stay between the engine and the target app."""
from __future__ import annotations

import asyncio
import hashlib
from importlib import import_module
import json
import re
import secrets
import time
from pathlib import Path
from urllib.parse import urlsplit

from connections.copilot import mcp as copilot_mcp
from connections.hermes import hermes_mcp
from connections.opencode import mcp as opencode_mcp
from connections.orca import mcp as orca_mcp
from connections.pi import mcp as pi_mcp
from saint_elmo_kit.registry import write_private_text
from fire_engine import mcp_files, mcp_inventory, window_mcp

gemini_mcp = import_module("connections.gemini-cli.gemini_mcp")
claude_mcp = import_module("connections.claude-code.claude_mcp")
ARGV_ADAPTERS = {"copilot": copilot_mcp, "gemini": gemini_mcp, "claude-code": claude_mcp, "opencode": opencode_mcp}
#: Each checks by itself what can be copied to its app: ``native_config``, and ``source_supported`` where it has one.
ADAPTERS = {**ARGV_ADAPTERS, **mcp_files.ADAPTERS}
UNAVAILABLE_REASONS = {
    **dict.fromkeys(ARGV_ADAPTERS, "These settings cannot be safely passed on the app’s command line."),
    "pi": pi_mcp.UNSUPPORTED,
    "orca": orca_mcp.UNSUPPORTED,
    "hermes": hermes_mcp.UNSUPPORTED,
    **{app: adapter.UNSUPPORTED for app, adapter in mcp_files.ADAPTERS.items()},
}
COMMAND = "settings.mcp.register"
NATIVE_APPS = {"codex": "Codex", "pi": "Pi", "hermes": hermes_mcp.LABEL, "orca": orca_mcp.LABEL,
               **{app: adapter.LABEL for app, adapter in ADAPTERS.items()}}
APPS = {"fire", *NATIVE_APPS}
if not claude_mcp.LIVE_READBACK:
    APPS.discard("claude-code")
STATE_FILE = "mcp_servers.json"
NATIVE_METHOD = "x-saint-elmo/mcpRegistration"
NAME = re.compile(r"[A-Za-z0-9_-]{1,160}\Z")


def digest(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, separators=(",", ":")).encode()).hexdigest()


def copy_key(app, name, scope=None):
    # Preserve existing Codex ownership records. Server names cannot contain a colon.
    if app == "orca":
        scope = digest(scope)
    if scope is not None:
        return f"{app}:{scope}:{name}"
    return name if app == "codex" else f"{app}:{name}"


def portable_config(raw: dict) -> dict | None:
    """Translate transport fields without expanding environment variables or copying app-local settings."""
    if raw.get("enabled") is False or raw.get("disabled") is True or raw.get("_pending"):
        return None
    if raw.get("env_keys"):  # its keys are in the app's own store, and a copy would start without them
        return None
    endpoint = raw.get("url") or raw.get("httpUrl")
    kind = raw.get("type")
    if endpoint:
        if not isinstance(endpoint, str) or kind in ("sse", "websocket"):
            return None
        try:
            url = urlsplit(endpoint.strip())
        except ValueError:
            return None
        if url.scheme not in ("http", "https") or not url.hostname:
            return None
        config = {"url": endpoint.strip()}
        maps = {"http_headers": raw.get("http_headers", raw.get("headers")),
                "env_http_headers": raw.get("env_http_headers")}
        if "bearer_token_env_var" in raw:
            if not isinstance(raw["bearer_token_env_var"], str):
                return None
            config["bearer_token_env_var"] = raw["bearer_token_env_var"]
    else:
        command = raw.get("command")
        args = raw.get("args", [])
        if isinstance(command, list) and command and not args:
            command, *args = command
        if not isinstance(command, str) or not command or not isinstance(args, list) or not all(
                isinstance(arg, str) for arg in args):
            return None
        config = {"command": command, **({"args": args} if args else {})}
        maps = {"env": raw.get("env", raw.get("environment"))}
        if "cwd" in raw:
            if not isinstance(raw["cwd"], str) or not Path(raw["cwd"]).is_absolute():
                return None
            config["cwd"] = raw["cwd"]
        if "env_vars" in raw:
            if not isinstance(raw["env_vars"], list) or not all(isinstance(item, str) for item in raw["env_vars"]):
                return None
            config["env_vars"] = raw["env_vars"]
    for field, values in maps.items():
        if values is None:
            continue
        if not isinstance(values, dict) or not all(isinstance(k, str) and isinstance(v, str) for k, v in values.items()):
            return None
        if values:
            config[field] = values

    tools = raw.get("tools")
    allow = raw.get("enabled_tools", raw.get("includeTools", raw.get("allowedTools",
                    tools.get("include") if isinstance(tools, dict) else tools)))
    _, deny = mcp_inventory.configured_tools(raw)
    if isinstance(allow, list) and "*" not in allow:
        config["enabled_tools"] = mcp_inventory.names(allow)
    if deny:
        config["disabled_tools"] = sorted(deny)
    return config


def transferable(name, raw, scope):
    if not NAME.fullmatch(name) or name == window_mcp.NAME:
        return None
    config = portable_config(raw)
    if config and scope in ("local", "workspace"):
        command = config.get("command", "")
        # A relative executable in a project cannot be reproduced in a user-level registration.
        if ("/" in command or "\\" in command) and not Path(command).is_absolute():
            return None
    return config


class Registrations:
    """Fire's user MCP config and its record of the app writes the owner approved."""

    def __init__(self, state_root: Path):
        self.path = state_root / STATE_FILE
        self.lock = asyncio.Lock()
        self.pending: dict[str, tuple[str, str, float]] = {}

    def read(self):
        issues: list[str] = []
        state = mcp_inventory.read(self.path, issues)
        if issues or (state and (state.get("version") != 1 or any(
                not isinstance(state.get(key), dict) for key in ("mcpServers", "copies")) or
                not isinstance(state.get("approved"), list))):
            raise ValueError("Fire couldn’t read its MCP registrations.")
        return state or {"version": 1, "mcpServers": {}, "copies": {}, "approved": []}

    def fire_servers(self):
        return self.read()["mcpServers"]

    def save(self, state):
        self.path.parent.mkdir(parents=True, exist_ok=True)
        write_private_text(self.path, json.dumps(state, indent=2, ensure_ascii=False) + "\n")

    async def change(self, arguments, declaration, native, *, project=None):
        app, remove = arguments["app"], arguments.get("remove", False)
        name, config = declaration
        async with self.lock:
            state = await asyncio.to_thread(self.read)
            servers = state["mcpServers"]
            copies = state["copies"]
            scope = arguments.get("registrationScope")
            project_key, revision, preview = project or (None, None, None)
            key = copy_key(app, name, project_key if project else scope)
            native_config = config
            if app in ADAPTERS and not remove:
                native_config = ADAPTERS[app].native_config(name, config)
                if native_config is None:
                    raise ValueError(f"This configuration cannot be passed safely to {NATIVE_APPS[app]}.")
            if app == "pi" and not remove:
                native_config = pi_mcp.native_config(name, config)
                if native_config is None:
                    raise ValueError(pi_mcp.UNSUPPORTED)
            if app == "hermes" and not remove:
                native_config = hermes_mcp.native_config(name, config)
                if native_config is None:
                    raise ValueError(hermes_mcp.UNSUPPORTED)
            if app == "orca" and not remove:
                native_config = orca_mcp.native_config(name, config)
                if native_config is None:
                    raise ValueError(orca_mcp.UNSUPPORTED)
            if remove:
                if app == "fire" and servers.get(name) != config or app in NATIVE_APPS and copies.get(key) != digest(config):
                    raise ValueError("The app’s registration changed. Only the original copy can be removed here.")
            elif app == "fire" and name in servers:
                raise ValueError("Fire already has a server with this name.")
            if app in NATIVE_APPS and native is None:
                raise ValueError(f"{NATIVE_APPS[app]}’s native configuration is unavailable.")

            if remove or app not in state["approved"] or (project and arguments.get("confirmation") is not None):
                intent = digest([arguments["source"], remove, name, config, scope, arguments.get("project"), project_key, revision, preview])
                ticket = arguments.get("confirmation")
                if ticket is None:
                    ticket = secrets.token_urlsafe(24)
                    self.pending[app] = (ticket, intent, time.monotonic() + 120)
                    return {"confirmation": ticket, **({"preview": preview} if preview else {})}
                previous = self.pending.pop(app, None)
                if previous is None or previous[:2] != (ticket, intent) or previous[2] < time.monotonic():
                    raise ValueError("The server or confirmation changed. Review the action again.")

            if app in NATIVE_APPS:
                result = await native({"name": name, "config": native_config if app == "orca" else config, "remove": remove,
                                       **({"registrationScope": scope} if scope is not None else {})})
                if result.get("registered") is not (not remove):
                    raise ValueError(f"{NATIVE_APPS[app]} couldn’t verify the saved registration.")
                if remove:
                    copies.pop(key)
                else:
                    copies[key] = digest(native_config)
            elif remove:
                servers.pop(name)
            else:
                servers[name] = config

            if app not in state["approved"]:
                state["approved"].append(app)
            await asyncio.to_thread(self.save, state)
            if app == "fire" and (await asyncio.to_thread(self.fire_servers)).get(name) != (None if remove else config):
                raise ValueError("Fire couldn’t verify the saved registration.")
            return {"registered": not remove}
