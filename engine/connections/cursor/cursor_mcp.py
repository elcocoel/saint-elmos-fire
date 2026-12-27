"""Grok Build's MCP servers in ``~/.cursor/mcp.json``. It reads this file beside the servers in its own config.toml (unless
``[compat.cursor] mcps`` is off), and so does cursor-agent, the program it was before, which has no other: an entry here
serves both. CURSOR_CONFIG_DIR and GROK_HOME don't move it."""
from __future__ import annotations

import json
from pathlib import Path

from connections.hermes import hermes_mcp
from connections.opencode import mcp as opencode_mcp
from fire_engine.settings_files import Document

LABEL = "Grok Build"
CONFIRMATION = "This changes Grok Build's user MCP configuration."
UNSUPPORTED = "Grok Build needs a server setup without credentials or app-specific settings."


def file(env) -> Path:
    return Path(env.get("HOME") or env.get("USERPROFILE") or Path.home()) / ".cursor" / "mcp.json"


def folder(env) -> Path:
    """Where cursor-agent keeps its own settings (cli-config.json); its MCP file stays in the home folder."""
    home = Path(env.get("HOME") or env.get("USERPROFILE") or Path.home())
    if own := (env.get("CURSOR_CONFIG_DIR") or "").strip():
        return Path(own).expanduser()
    return Path(env["XDG_CONFIG_HOME"]) / "cursor" if (env.get("XDG_CONFIG_HOME") or "").strip() else home / ".cursor"


def key(name: str) -> str:
    return name


def _document(text: str) -> Document:
    return Document(text if text.strip() else "{}\n", True, trailing_commas=True)


def servers(text: str, *, everything=False) -> dict:
    found = _document(text).root.value.get("mcpServers", {})
    if not isinstance(found, dict):
        raise ValueError("Grok Build’s server settings are unreadable.")
    return found if everything else {name: server for name, server in found.items() if isinstance(server, dict)}


def without(text: str, name: str):
    value = _document(text).root.value
    return {**value, "mcpServers": {other: server for other, server in servers(text, everything=True).items() if other != name}}


def source_supported(raw: dict) -> bool:
    return hermes_mcp.source_supported(raw) and not raw.get("envFile")


def native_config(name, portable) -> dict | None:
    config = hermes_mcp.native_config(name, portable)
    # This file has no list of a server's tools, and it reads ${...} as a variable.
    if config is None or "tools" in config or "${" in json.dumps(config):
        return None
    return config


def added(text: str, name: str, config: dict) -> str:
    return opencode_mcp.edit(_document(text), ("mcpServers", name), config)


def taken(text: str, name: str) -> str:
    return opencode_mcp.edit(_document(text), ("mcpServers", name), None)
