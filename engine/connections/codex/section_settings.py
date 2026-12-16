"""The Codex Configuration page's fields backed by the published app server."""
from __future__ import annotations

import asyncio
from hashlib import sha256
import json

from fire_engine import mcp_registration
from saint_elmo_kit.host import CONFLICT, INVALID_PARAMS, RpcError


CHOICES = {
    "webSearch": ("web_search", {"disabled": "Disabled", "cached": "Cached", "live": "Live"}),
    "reasoningSummary": ("model_reasoning_summary", {"auto": "Auto", "concise": "Concise", "detailed": "Detailed", "none": "None"}),
    "outputDetail": ("model_verbosity", {"low": "Low", "medium": "Medium", "high": "High"}),
}
MANAGED_SOURCES = {"mdm", "enterpriseManaged", "legacyManagedConfigTomlFromFile", "legacyManagedConfigTomlFromMdm"}
SOURCE_NAMES = {"user": "User config", "system": "Global config", "project": "Project config",
                **dict.fromkeys(MANAGED_SOURCES, "Admin config")}
SANDBOX_NAMES = {"read-only": "Read only", "workspace-write": "Workspace write", "danger-full-access": "Full access"}
APPROVAL_NAMES = {"untrusted": "Untrusted", "on-failure": "On failure", "on-request": "On request",
                  "never": "Never ask for approval"}
LOGIN_NAMES = {"chatgpt": "ChatGPT", "apiKey": "API key", "chatgptAuthTokens": "ChatGPT"}


def settings_scope(packet, requirements, account, models):
    config = packet["config"]
    origins = packet.get("origins") or {}
    layers = packet.get("layers") or []
    user = next((layer for layer in layers if layer["name"]["type"] == "user"), {})
    version = user.get("version")
    readings = {}
    for field, (key, options) in CHOICES.items():
        source_kind = ((origins.get(key) or {}).get("name") or {}).get("type")
        allowed = requirements.get("allowedWebSearchModes") if field == "webSearch" else None
        value = config.get(key)
        managed = source_kind in MANAGED_SOURCES
        readings[field] = {
            "state": "managed" if managed else "unset" if value is None else "set",
            "stored": source_kind == "user",
            "options": [{"value": choice, "label": name} for choice, name in options.items()
                        if allowed is None or choice in allowed],
            **({"value": value} if isinstance(value, str) else {}),
            **({"source": SOURCE_NAMES[source_kind]} if source_kind in SOURCE_NAMES else {}),
        }
    model = config.get("model")
    model_label = next((row["name"] for row in models if row["id"] == model), model)
    sandbox = config.get("sandbox_mode")
    approval = config.get("approval_policy")
    servers = config.get("mcp_servers") or {}
    login = account.get("account") or {}
    fixed = {
        "configFile": user.get("name", {}).get("file"), "modelDefault": model_label,
        "sandboxSettings": SANDBOX_NAMES.get(sandbox) if isinstance(sandbox, str) else None,
        "approvalPolicy": APPROVAL_NAMES.get(approval) if isinstance(approval, str) else None,
        "networkAccess": (config.get("sandbox_workspace_write") or {}).get("network_access"),
        "mcpServers": sorted(servers),
        "signIn": LOGIN_NAMES.get(login.get("type"), "Signed in") if login else "Signed out" if account else None,
    }
    readings.update({key: {"state": "read-only", **({"value": value} if value is not None else {})}
                     for key, value in fixed.items()})
    tui = config.get("tui") or {}
    for key in ("notifications", "notification_method", "notification_condition"):
        value = tui.get(key)
        if isinstance(value, (bool, str)) or isinstance(value, list) and all(isinstance(item, str) for item in value):
            readings[f"tui.{key}"] = {"state": "read-only", "value": value}
    if isinstance(config.get("notify"), list):
        readings["notify"] = {"state": "read-only", "stored": bool(config["notify"])}
    revision = sha256(json.dumps([version, readings], sort_keys=True).encode()).hexdigest()
    return {"label": "User config", "access": "editable", "revision": revision, "values": readings}, version


class SectionSettings:
    def __init__(self, bridge):
        self.bridge = bridge
        self.target = f"{bridge.home_id}~config"
        self.writes = asyncio.Lock()
        bridge.host.requests["x-saint-elmo/codexSettings"] = self.update
        bridge.host.requests[mcp_registration.NATIVE_METHOD] = self.register_mcp

    async def read(self):
        native = self.bridge.app.rpc
        config, requirements, account = await asyncio.gather(
            native.call("config/read", {"includeLayers": True}),
            native.call("configRequirements/read", {}),
            native.call("account/read", {"refreshToken": False}), return_exceptions=True)
        if isinstance(config, Exception):
            raise RuntimeError("Unable to read Codex configuration.") from config
        return settings_scope(
            config, (requirements.get("requirements") or {}) if isinstance(requirements, dict) else {},
            account if isinstance(account, dict) else {}, getattr(self.bridge.app, "models", []))

    async def update(self, conn, params):
        args = params.get("arguments") or {}
        changes = args.get("changes")
        if params.get("operation") != "update" or params.get("target") != self.target or not isinstance(changes, dict) or not changes:
            raise RpcError(INVALID_PARAMS, "Choose a Codex setting to save.")
        async with self.writes:
            try:
                scope, version = await self.read()
                if args.get("revision") != scope["revision"]:
                    raise RpcError(CONFLICT, "Codex configuration changed. Review the current values before saving.",
                                   {"status": 409})
                edits = []
                for name, value in changes.items():
                    reading = scope["values"].get(name) or {}
                    if name not in CHOICES or reading.get("state") == "managed" or (value is not None
                            and not any(option["value"] == value for option in reading["options"])):
                        raise RpcError(INVALID_PARAMS, "This value is unavailable in Codex configuration.")
                    edits.append({"keyPath": CHOICES[name][0], "mergeStrategy": "replace", "value": value})
                await self.bridge.app.rpc.call("config/batchWrite", {"edits": edits, "expectedVersion": version})
            except RuntimeError as exc:
                raise RpcError(INVALID_PARAMS, "Couldn’t update this setting. Check config.toml and try again.") from exc
        return {"saved": True}


    async def register_mcp(self, conn, params):
        name, config, remove = params.get("name"), params.get("config"), params.get("remove")
        if (not isinstance(name, str) or not mcp_registration.NAME.fullmatch(name)
                or not isinstance(config, dict) or type(remove) is not bool):
            raise RpcError(INVALID_PARAMS, "Choose a configured MCP server.")
        async with self.writes:
            try:
                rpc = self.bridge.app.rpc
                before = await rpc.call("config/read", {"includeLayers": True})
                layer = next(row for row in before["layers"] if row["name"]["type"] == "user")
                servers = layer["config"].get("mcp_servers", {})
                effective = before["config"].get("mcp_servers", {})
                if remove and servers.get(name) != config:
                    raise RpcError(CONFLICT, "The Codex registration changed. Review the current settings.",
                                   {"status": 409})
                if not remove and (name in servers or name in effective):
                    raise RpcError(CONFLICT, "Codex already has a server with this name.", {"status": 409})
                await rpc.call("config/batchWrite", {"expectedVersion": layer["version"], "edits": [
                    {"keyPath": f"mcp_servers.{name}", "mergeStrategy": "replace",
                     "value": None if remove else config},
                ]})
                after = await rpc.call("config/read", {"includeLayers": True})
                saved = next(row for row in after["layers"] if row["name"]["type"] == "user")
                found = saved["config"].get("mcp_servers", {}).get(name)
                if found != (None if remove else config):
                    raise RuntimeError("Native config readback differed")
            except (RuntimeError, StopIteration, KeyError, TypeError) as exc:
                raise RpcError(INVALID_PARAMS, "Codex couldn’t verify the change to its MCP configuration.") from exc
            self.bridge.world.mcp_seen.clear()
        return {"registered": not remove}
