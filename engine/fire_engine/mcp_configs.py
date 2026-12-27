"""Inspect known project MCP settings through the workspace's file provider."""
from __future__ import annotations

import asyncio
from dataclasses import dataclass
import json
import tomllib

from fastapi import Request
from fastapi.responses import JSONResponse

from fire_engine import mcp_inventory, orca_world, world_files
from fire_engine.settings_files import Document

MAX_BYTES = 256 * 1024
MAX_SERVERS = 256
MAX_NAME_BYTES = 4096


@dataclass(frozen=True)
class Config:
    path: str
    label: str
    apps: frozenset[str]
    key: str = "mcpServers"


CATALOG = (
    Config(".mcp.json", "Workspace", frozenset({"orca", "claude-code", "copilot"})),
    Config(".cursor/mcp.json", "Cursor", frozenset({"orca", "cursor"})),
    Config(".grok/config.toml", "Grok Build", frozenset({"cursor"}), "mcp_servers"),
    Config(".claude.json", "Claude", frozenset({"orca", "claude-code"})),
    Config(".claude/mcp.json", "Claude workspace", frozenset({"orca", "claude-code"})),
    Config(".codex/config.toml", "Codex", frozenset({"codex"}), "mcp_servers"),
    Config(".github/mcp.json", "GitHub Copilot", frozenset({"copilot"})),
    Config(".gemini/settings.json", "Gemini", frozenset({"gemini"})),
    Config(".pi/mcp.json", "Pi", frozenset({"pi"})),
    *(Config(path, "OpenCode", frozenset({"opencode"}), "mcp")
      for path in ("opencode.json", "opencode.jsonc", ".opencode/opencode.json", ".opencode/opencode.jsonc")),
)


def files(apps: set[str]) -> list[Config]:
    return [file for file in CATALOG if file.apps & apps]


def summary(name: str, raw) -> dict:
    row = {"name": name, "transport": "unknown", "status": "invalid"}
    if not isinstance(raw, dict):
        return {**row, "issue": "Server entry must be an object."}
    command = raw.get("command")
    if isinstance(command, list):
        command = command[0] if command else None
    url = raw.get("url") or raw.get("httpUrl")
    has_command = isinstance(command, str) and bool(command.strip())
    has_url = isinstance(url, str) and bool(url.strip())
    kind = raw.get("type")
    if kind in ("http", "sse", "remote", "streamable-http") or has_url:
        row["transport"] = "http"
        if not has_url:
            return {**row, "issue": "Missing URL."}
    elif kind in ("local", "stdio") or has_command:
        row["transport"] = "stdio"
        if not has_command:
            return {**row, "issue": "Missing command."}
    else:
        return {**row, "issue": "Missing command or URL."}
    row["status"] = "disabled" if raw.get("enabled") is False or raw.get("disabled") is True else "enabled"
    return row


def inspect(file: Config, content: str, *, truncated: bool = False) -> dict:
    details = {"path": file.path, "label": file.label, "status": "invalid", "servers": []}
    if truncated or len(content.encode("utf-8", errors="replace")) > MAX_BYTES:
        return {**details, "error": "MCP config exceeds the inspection size limit."}
    try:
        if file.path.endswith(".toml"):
            value = tomllib.loads(content)
        elif file.path.endswith(".jsonc"):
            value = Document(content, True, trailing_commas=True).root.value
        else:
            value = json.loads(content)
    except json.JSONDecodeError as error:
        return {**details, "error": "Invalid JSON.", "line": error.lineno, "column": error.colno}
    except (ValueError, RecursionError):
        return {**details, "error": "Invalid TOML." if file.path.endswith(".toml") else "Invalid JSON."}
    if not isinstance(value, dict):
        return {**details, "error": "Config root must be an object."}
    if file.key == "mcp":
        try:
            servers = {key[-1]: entry for key, entry in mcp_inventory.opencode_mcp.server_paths(value)}
        except ValueError:
            return {**details, "error": "Server collection must be an object."}
    else:
        servers = value.get(file.key, {})
        if file.path == ".github/mcp.json" and file.key not in value:
            servers = mcp_inventory.registry("copilot", value, (file.key,))
    if not isinstance(servers, dict):
        return {**details, "error": "Server collection must be an object."}
    if len(servers) > MAX_SERVERS or any(len(name.encode("utf-8", errors="replace")) > MAX_NAME_BYTES for name in servers):
        return {**details, "error": "MCP server collection exceeds the inspection limits."}
    return {**details, "status": "valid", "servers": [summary(name, entry) for name, entry in servers.items()]}


async def project_configs(rpc, workspace: str, apps: set[str]) -> dict:
    candidates = files(apps)
    if not candidates:
        return {"configs": []}
    selector = world_files._selector(workspace)
    (selected, _), (exists, _) = await asyncio.gather(
        orca_world.call(rpc, "worktree.show", {"worktree": selector, "matchFolderWorkspaces": True}),
        orca_world.call(rpc, "files.pathsExist", {"worktree": selector, "relativePaths": [file.path for file in candidates]}),
    )
    worktree = selected.get("worktree") or {}
    host = (worktree.get("identity") or {}).get("executionHostId") or worktree.get("hostId")
    if not isinstance(exists, list) or len(exists) != len(candidates):
        raise orca_world.CallFailed("MCP config inspection is unavailable.", code="not_supported", status=503)

    async def inspect_path(file, availability):
        state = {"path": file.path, "label": file.label, "status": "unreadable", "servers": [], "canReveal": False}
        if not isinstance(availability, dict) or type(availability.get("exists")) is not bool:
            return state
        if availability["exists"] is False:
            return {**state, "status": "missing"}
        state["canReveal"] = host == "local"
        try:
            native, _ = await orca_world.call(rpc, "files.read", {"worktree": selector, "relativePath": file.path})
        except orca_world.CallFailed:
            return state
        if not isinstance(native, dict) or not isinstance(native.get("content"), str):
            return state
        return {**state, **inspect(file, native["content"], truncated=native.get("truncated") is True)}

    return {"configs": await asyncio.gather(*(inspect_path(file, availability) for file, availability in zip(candidates, exists)))}


def mount(app) -> None:
    @app.get("/api/mcp/project-configs")
    async def list_configs(request: Request, workspace: str, apps: str = ""):
        if "authorization" in request.headers:
            return JSONResponse({"error": "MCP configs require the owner's session."}, status_code=403)
        lane = request.app.state.lane
        if not workspace.strip() or len(workspace) > 4096 or not await world_files._permitted(lane, workspace):
            return JSONResponse({"error": "Choose a workspace."}, status_code=404)
        rpc = orca_world.rpc_for(request.app)
        try:
            return await project_configs(rpc, workspace, set(apps.split(",")) if apps else {"orca"})
        except orca_world.CallFailed as exc:
            return JSONResponse({"error": "MCP config inspection is unavailable."}, status_code=exc.status)
