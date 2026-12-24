"""The Codex Configuration page's fields backed by the published app server."""
from __future__ import annotations

import asyncio
from hashlib import sha256
import json

from fire_engine import mcp_registration
from saint_elmo_kit.host import CONFLICT, INVALID_PARAMS, RpcError
from saint_elmo_kit.plain_error import app_reason


CHOICES = {
    "sandboxSettings": ("sandbox_mode", {"read-only": "Read only", "workspace-write": "Workspace write",
                                         "danger-full-access": "Full access"}),
    "approvalPolicy": ("approval_policy", {"untrusted": "Untrusted", "on-failure": "On failure", "on-request": "On request",
                                           "never": "Never ask for approval"}),
    "webSearch": ("web_search", {"disabled": "Disabled", "cached": "Cached", "live": "Live"}),
    "reasoningSummary": ("model_reasoning_summary", {"auto": "Auto", "concise": "Concise", "detailed": "Detailed", "none": "None"}),
    "outputDetail": ("model_verbosity", {"low": "Low", "medium": "Medium", "high": "High"}),
}
NETWORK, MODEL = "networkAccess", "modelDefault"
KEYS = {**{field: key for field, (key, _) in CHOICES.items()},
        NETWORK: "sandbox_workspace_write.network_access", MODEL: "model"}
#: What the organization's requirements leave to choose from, for each choice they can limit.
LIMITS = {"sandboxSettings": "allowedSandboxModes", "approvalPolicy": "allowedApprovalPolicies",
          "webSearch": "allowedWebSearchModes"}
MANAGED_SOURCES = {"mdm", "enterpriseManaged", "legacyManagedConfigTomlFromFile", "legacyManagedConfigTomlFromMdm"}
SOURCE_NAMES = {"user": "User config", "system": "Global config", "project": "Project config",
                "sessionFlags": "Command line", **dict.fromkeys(MANAGED_SOURCES, "Admin config")}
LOGIN_NAMES = {"chatgpt": "ChatGPT", "apiKey": "API key", "chatgptAuthTokens": "ChatGPT"}


def _own(config, key):
    for part in key.split("."):
        config = config.get(part) if isinstance(config, dict) else None
    return config


def settings_scope(packet, requirements, account, models, mcp=()):
    config = packet["config"]
    origins = packet.get("origins") or {}
    layers = packet.get("layers") or []
    user = next((layer for layer in layers if layer["name"]["type"] == "user"), {})
    version = user.get("version")
    readings = {}
    for field, key in KEYS.items():
        source_kind = ((origins.get(key) or {}).get("name") or {}).get("type")
        value = _own(config, key)
        # Only the user's own file is written here: a value another place sets stays that place's.
        held = source_kind in MANAGED_SOURCES or source_kind == "sessionFlags"
        reading = {"state": "managed" if held else "unset" if value is None else "set", "stored": source_kind == "user",
                   **({"source": SOURCE_NAMES[source_kind]} if source_kind in SOURCE_NAMES else {})}
        if field in CHOICES:
            allowed = requirements.get(LIMITS[field]) if field in LIMITS else None
            reading["options"] = [{"value": choice, "label": name} for choice, name in CHOICES[field][1].items()
                                  if allowed is None or choice in allowed]
        elif field == MODEL:
            reading["options"] = [{"value": row["id"], "label": row["name"]} for row in models]
        if type(value) is (bool if field == NETWORK else str):
            reading["value"] = value
        elif value is not None:
            # An approval policy of the user's own making (`granular`) is a table: one of these choices would erase it.
            reading.update(state="read-only", value="Your own rules")
        readings[field] = reading
    servers = config.get("mcp_servers") or {}
    states = {row["fields"]["name"]: row["fields"]["status"] for row in mcp}
    login = account.get("account") or {}

    def server(name):
        state = "Disabled" if (servers[name] or {}).get("enabled") is False else states.get(name)
        return f"{name} · {state}" if state else name

    fixed = {
        "configFile": user.get("name", {}).get("file"),
        "mcpServers": [server(name) for name in sorted(servers)],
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
            account if isinstance(account, dict) else {}, getattr(self.bridge.app, "models", []),
            getattr(getattr(self.bridge, "world", None), "mcp_seen", ()))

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
                    if name not in KEYS or reading.get("state") not in ("set", "unset") or (value is not None
                            and (type(value) is not bool if name == NETWORK
                                 else not any(option["value"] == value for option in reading["options"]))):
                        raise RpcError(INVALID_PARAMS, "This value is unavailable in Codex configuration.")
                    edits.append({"keyPath": KEYS[name], "mergeStrategy": "replace", "value": value})
                await self.bridge.app.rpc.call("config/batchWrite", {"edits": edits, "expectedVersion": version})
                # "Saved" is said of what Codex reads back, not of what was sent to it.
                after = (await self.read())[0]["values"]
                if any(after[name].get("value") != value for name, value in changes.items() if value is not None):
                    raise RpcError(CONFLICT, "Codex did not take this value. Another configuration sets it.", {"status": 409})
            except RuntimeError as exc:
                raise RpcError(INVALID_PARAMS, app_reason(exc, "Couldn’t update this setting. Check config.toml and try again.")) from exc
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
                    raise KeyError(name)
            except RuntimeError as exc:
                raise RpcError(INVALID_PARAMS, app_reason(exc, "Codex couldn’t verify the change to its MCP configuration.")) from exc
            except (StopIteration, KeyError, TypeError) as exc:
                raise RpcError(INVALID_PARAMS, "Codex couldn’t verify the change to its MCP configuration.") from exc
            self.bridge.world.mcp_seen.clear()
        return {"registered": not remove}
