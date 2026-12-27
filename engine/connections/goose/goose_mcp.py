"""Goose's own MCP servers: the ``extensions`` of its config.yaml that start a command or call an address.

Goose can add one itself (``_goose/unstable/config/extensions/add``, 1.64.0), and then writes the whole file anew: the
user's comments and layout go. So Fire puts its lines in as text, in the form Goose writes, and leaves every other byte."""
from __future__ import annotations

import json
from pathlib import Path

import yaml

from connections.hermes import hermes_mcp
from fire_engine.desktop_platform import for_system

LABEL = "Goose"
CONFIRMATION = "This changes Goose's extensions."
UNSUPPORTED = "Goose needs a server setup without credentials or app-specific settings."
FILE = "config.yaml"


def folder(env) -> Path:
    """Where this Goose keeps its settings (crates/goose/src/config/paths.rs, 1.64.0)."""
    home = Path(env.get("HOME") or env.get("USERPROFILE") or Path.home())
    if Path(env.get("GOOSE_PATH_ROOT") or "").is_absolute():
        return Path(env["GOOSE_PATH_ROOT"]) / "config"
    if roaming := for_system(mac=None, windows=env.get("APPDATA") or str(home / "AppData" / "Roaming"), linux=None):
        return Path(roaming) / "Block" / "goose" / "config"
    base = Path(env.get("XDG_CONFIG_HOME") or "")
    return (base if base.is_absolute() else home / ".config") / "goose"


def file(env) -> Path:
    return folder(env) / FILE


def shared_files(env) -> list[Path]:
    """The files Goose reads before the user's own, each over the one before it."""
    system = for_system(mac=Path("/etc/goose"), windows=Path(env.get("PROGRAMDATA") or r"C:\ProgramData") / "goose",
                        linux=Path("/etc/goose"))
    separator = for_system(mac=":", windows=";", linux=":")
    return [system / FILE, *(Path(part) for part in (env.get("GOOSE_ADDITIONAL_CONFIG_FILES") or "").split(separator) if part)]


def key(name: str) -> str:
    """The key Goose gives an extension of this name (``name_to_key``)."""
    return "".join(name.split()).lower()


def server(entry: dict) -> dict | None:
    """An extension as the inventory reads a server; None for one of Goose's own, which are no servers of the user's."""
    if entry.get("type") == "stdio":
        found = {"command": entry.get("cmd"), **({"args": entry["args"]} if entry.get("args") else {}),
                 **({"env": entry["envs"]} if entry.get("envs") else {}), **({"cwd": entry["cwd"]} if entry.get("cwd") else {})}
    elif entry.get("type") in ("streamable_http", "sse"):
        found = {"url": entry.get("uri"), **({"type": "sse"} if entry["type"] == "sse" else {}),
                 **({"headers": entry["headers"]} if entry.get("headers") else {})}
    else:
        return None
    return {**found, **({"tools": {"include": entry["available_tools"]}} if entry.get("available_tools") else {}),
            **({"env_keys": entry["env_keys"]} if entry.get("env_keys") else {}),
            **({"enabled": False} if entry.get("enabled") is False else {})}


def _settings(text: str) -> dict:
    try:
        value = yaml.safe_load(text)
    except yaml.YAMLError as exc:
        raise ValueError("Goose’s settings are unreadable.") from exc
    if value is not None and not isinstance(value, dict):
        raise ValueError("Goose’s settings are unreadable.")
    return value or {}


def entries(config: dict) -> dict:
    found = config.get("extensions") or {}
    if not isinstance(found, dict):
        raise ValueError("Goose’s extensions are unreadable.")
    return found


def named(config: dict, *, everything=False) -> dict:
    out = {}
    for ident, entry in entries(config).items():
        name = entry.get("name") if isinstance(entry, dict) and isinstance(entry.get("name"), str) else str(ident)
        found = server(entry) if isinstance(entry, dict) else None
        if everything or found is not None:
            out[name] = found
    return out


def servers(text: str, *, everything=False) -> dict:
    return named(_settings(text), everything=everything)


def without(text: str, name: str):
    config = _settings(text)
    return {**config, "extensions": {ident: entry for ident, entry in entries(config).items() if ident != key(name)}}


def source_supported(raw: dict) -> bool:
    return hermes_mcp.source_supported(raw)


def native_config(name, portable) -> dict | None:
    config = hermes_mcp.native_config(name, portable)
    # Goose knows only the tools a server may use, not the ones it may not.
    if config is None or "exclude" in config.get("tools", {}) or config.get("tools") == {"include": []}:
        return None
    return config


# ── the file as text ──


def _lines(name: str, config: dict, indent: int, newline: str) -> str:
    said = lambda value: json.dumps(value, ensure_ascii=False)  # noqa: E731 - a JSON word is a YAML word
    rows = [("enabled", "true")]
    if "url" in config:
        rows += [("type", "streamable_http"), ("name", said(name)), ("description", '""'), ("uri", said(config["url"]))]
    else:
        rows += [("type", "stdio"), ("name", said(name)), ("description", '""'), ("cmd", said(config["command"])),
                 ("args", said(config.get("args", [])))]
    if tools := config.get("tools", {}).get("include"):
        rows.append(("available_tools", said(tools)))
    step = " " * indent
    return "".join(line + newline for line in (f"{step}{key(name)}:", *(f"{step}  {word}: {value}" for word, value in rows)))


def _extensions(text: str):
    """(the whole mapping, the ``extensions`` key, its value), as places in the text."""
    root = yaml.compose(text, Loader=yaml.SafeLoader)
    if root is not None and (not isinstance(root, yaml.MappingNode) or root.flow_style):
        raise ValueError("Goose’s settings are laid out in a way Fire can't add to.")
    found = [pair for pair in root.value if pair[0].value == "extensions"] if root is not None else []
    if len(found) > 1:
        raise ValueError("Goose’s settings name its extensions twice.")
    return root, *(found[0] if found else (None, None))


def _line_start(text: str, at: int) -> int:
    return text.rfind("\n", 0, at) + 1


def _line_end(text: str, at: int) -> int:
    found = text.find("\n", at)
    return len(text) if found < 0 else found + 1


def _end(node) -> int:
    """Where a value's own text ends: a block's mark stands after the blank lines and comments below it."""
    if isinstance(node, yaml.ScalarNode) or node.flow_style or not node.value:
        return node.end_mark.index
    last = node.value[-1]
    return max(_end(part) for part in (last if isinstance(last, tuple) else (last,)))


def added(text: str, name: str, config: dict) -> str:
    newline = "\r\n" if "\r\n" in text else "\n"
    root, word, value = _extensions(text)
    if word is None:
        entry = f"extensions:{newline}" + _lines(name, config, 2, newline)
        at = len(text) if not text or text.endswith("\n") else _line_start(text, root.value[0][0].start_mark.index) if root else None
        if at is None or text.rstrip().endswith("..."):
            raise ValueError("Goose’s settings are laid out in a way Fire can't add to.")
        return text[:at] + entry + text[at:]
    if isinstance(value, yaml.MappingNode) and value.value and not value.flow_style:
        at = _line_end(text, word.end_mark.index)
        return text[:at] + _lines(name, config, value.value[0][0].start_mark.column, newline) + text[at:]
    if isinstance(value, yaml.MappingNode) and not value.value:
        entry = _lines(name, config, 2, newline)
        return text[:value.start_mark.index] + newline + entry.removesuffix(newline) + text[value.end_mark.index:]
    raise ValueError("Goose’s extensions are laid out in a way Fire can't add to.")


def taken(text: str, name: str) -> str:
    _, word, value = _extensions(text)
    if not isinstance(value, yaml.MappingNode) or value.flow_style:
        raise ValueError("Goose’s extensions are laid out in a way Fire can't change.")
    own = next(pair for pair in value.value if pair[0].value == key(name))
    first = word if len(value.value) == 1 else own[0]
    at = max(_end(own[1]) - 1, own[0].end_mark.index)
    return text[:_line_start(text, first.start_mark.index)] + text[_line_end(text, at):]
