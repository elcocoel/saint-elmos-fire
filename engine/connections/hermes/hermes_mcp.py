"""Hermes's selected local profile and portable MCP declarations."""
from dataclasses import dataclass
import hashlib
import os
from pathlib import Path
import re
from urllib.parse import urlsplit


LABEL = "Hermes"
CONFIRMATION = "This changes Hermes's MCP configuration for this profile."
UNSUPPORTED = "Hermes needs a server setup without credentials or app-specific settings."
PROFILE_ID = re.compile(r"[A-Za-z0-9][A-Za-z0-9_.-]{0,63}\Z")
NAME = re.compile(r"[A-Za-z0-9_-]{1,160}\Z")


@dataclass(frozen=True)
class Profile:
    name: str
    config: Path

    @property
    def scope(self):
        return hashlib.sha256(os.fsencode(self.config)).hexdigest()

    @property
    def label(self):
        return "Default" if self.name == "default" else self.name


def selected_profile(environment):
    """Follow Hermes's sticky selection unless the connection pins a named profile."""
    suffix = environment.get("HERMES_DATA_DIR_SUFFIX", "")
    from fire_engine.desktop_platform import for_system
    windows = Path(environment.get("LOCALAPPDATA") or Path.home() / "AppData" / "Local") / f"hermes{suffix}"
    default = for_system(mac=Path.home() / f".hermes{suffix}", windows=windows, linux=Path.home() / f".hermes{suffix}")
    raw = environment.get("HERMES_HOME") or str(default)
    try:
        pinned = Path(raw).expanduser()
        if pinned.parent.name == "profiles":
            root, name = pinned.parent.parent.resolve(), pinned.name
        else:
            root = pinned.resolve()
            selector = root / "active_profile"
            if selector.is_symlink():
                return None
            try:
                with selector.open("rb") as handle:
                    name = handle.read(257).decode("utf-8-sig").strip() or "default"
            except FileNotFoundError:
                name = "default"
        if not PROFILE_ID.fullmatch(name):
            return None
        folder = root if name == "default" else root / "profiles" / name
        config = folder / "config.yaml"
        if folder.is_dir() and config.resolve() == config:
            return Profile(name, config)
    except (OSError, ValueError, RuntimeError):
        pass
    return None


def valid_name(name):
    return isinstance(name, str) and NAME.fullmatch(name)


def source_supported(raw):
    credentials = {"env", "environment", "headers", "http_headers", "env_http_headers"}
    if any(raw[key] != {} for key in credentials & raw.keys()):
        return False
    fields = {"type", "command", "args", "url", "httpUrl", "enabled", "disabled", "_pending",
              "tools", "enabled_tools", "disabled_tools", "includeTools", "excludeTools", "allowedTools"}
    if raw.keys() - fields - credentials:
        return False
    filters = [raw[key] for key in ("enabled_tools", "disabled_tools", "includeTools",
                                    "excludeTools", "allowedTools") if key in raw]
    tools = raw.get("tools", [])
    if isinstance(tools, dict):
        if tools.keys() - {"include", "exclude"}:
            return False
        filters.extend(tools.values())
    else:
        filters.append(tools)
    if any(not isinstance(items, list) or any(not isinstance(item, str) or not item for item in items)
           for items in filters):
        return False
    # The portable inventory drops wildcard sentinels. Hermes treats exclude globs as tool filters.
    if any("*" in items for items in (raw.get("disabled_tools", []), raw.get("excludeTools", []),
                                      tools.get("exclude", []) if isinstance(tools, dict) else [])):
        return False
    endpoints = {"url", "httpUrl"} & raw.keys()
    if endpoints:
        return (len(endpoints) == 1 and not raw.keys() & {"command", "args"}
                and raw.get("type") in (None, "remote", "http", "streamable-http"))
    return raw.get("type") in (None, "local", "stdio")


def native_config(name, portable):
    if not valid_name(name) or not isinstance(portable, dict):
        return None
    filters = {"enabled_tools": "include", "disabled_tools": "exclude"}
    if "url" in portable and portable.keys() <= {"url", *filters}:
        url = portable["url"]
        if not isinstance(url, str) or not url.isprintable():
            return None
        try:
            target = urlsplit(url)
            if (target.scheme not in {"http", "https"} or not target.hostname
                    or target.username is not None or target.query or target.fragment):
                return None
        except ValueError:
            return None
        native = {"url": url}
    elif portable.keys() <= {"command", "args", *filters}:
        command, args = portable.get("command"), portable.get("args", [])
        if (not isinstance(command, str) or not command.isprintable() or not isinstance(args, list)
                or any(not isinstance(arg, str) or (arg and not arg.isprintable()) for arg in args)):
            return None
        native = {"command": command, **({"args": args} if args else {})}
    else:
        return None
    tools = {}
    for key, field in filters.items():
        if key in portable:
            values = portable[key]
            if not isinstance(values, list) or not all(
                    isinstance(value, str) and value.isprintable() and not any(mark in value for mark in "*?[]")
                    for value in values):
                return None
            tools[field] = values
    if "include" in tools and "exclude" in tools:
        # Hermes ignores exclude when include exists. Apply Fire's exclusions to the allowlist.
        excluded = set(tools["exclude"])
        tools["include"] = [tool for tool in tools["include"] if tool not in excluded]
    if tools:
        native["tools"] = tools
    return native
