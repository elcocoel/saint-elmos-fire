"""MCP servers in the settings file of an app that has no command to add one, or whose own way rewrites the whole file.

Each app has an adapter: ``file(env)`` (the user's file), ``servers(text)`` (its servers, in the words the inventory reads),
``native_config`` and ``source_supported`` (what can be copied to it), ``added(text, name, config)`` and ``taken(text, name)``
(the file with one entry more or less). Here is what they share: only that entry changes, checked by reading the file
again before it is written, and a file nobody touched since goes back byte for byte.
"""
from __future__ import annotations

import json
import os
from importlib import import_module
from pathlib import Path

from connections.hermes import hermes_mcp
from saint_elmo_kit.host import CONFLICT, INVALID_PARAMS, RpcError
from saint_elmo_kit.registry import write_private_text

ADAPTERS = {"goose": import_module("connections.goose.goose_mcp"), "cursor": import_module("connections.cursor.cursor_mcp")}
MAX_CONFIG = 4 * 1024 * 1024


class Unreadable(ValueError):
    """The file is in a shape Fire can't change by one entry only, so it leaves it alone."""


def read(path: Path) -> str | None:
    """The file as it stands (its line ends too); None without one."""
    try:
        with path.open("rb") as handle:
            raw = handle.read(MAX_CONFIG + 1)
    except FileNotFoundError:
        return None
    if len(raw) > MAX_CONFIG:
        raise Unreadable(f"{path.name} is too large.")
    return raw.decode("utf-8")


def write(path: Path, before: str | None, after: str) -> None:
    """``after`` in place of ``before``, whole or not at all; a link keeps pointing where it did."""
    from fire_engine.window_tools import _write_bytes

    target = Path(os.path.realpath(path))
    target.parent.mkdir(parents=True, exist_ok=True)
    if read(path) != before:
        raise conflict()
    _write_bytes(target, after.encode("utf-8"))


def conflict() -> RpcError:
    return RpcError(CONFLICT, "The registration changed. Review it again.", {"status": 409})


def add(adapter, path: Path, name: str, config: dict) -> None:
    before = read(path)
    text = before or ""
    if adapter.key(name) in {adapter.key(other) for other in adapter.servers(text, everything=True)}:
        raise conflict()
    after = adapter.added(text, name, config)
    if adapter.servers(after).get(name) != config or adapter.without(after, name) != adapter.without(text, name):
        raise Unreadable(f"{path.name} can't take one more server without other changes.")
    write(path, before, after)


def remove(adapter, path: Path, name: str) -> None:
    before = read(path)
    if before is None or name not in adapter.servers(before):
        raise conflict()
    after = adapter.taken(before, name)
    if name in adapter.servers(after, everything=True) or adapter.without(after, name) != adapter.without(before, name):
        raise Unreadable(f"{path.name} can't lose the server without other changes.")
    write(path, before, after)


def change(app: str, params: dict, *, env=None, undo: Path | None = None, taken_names=()) -> dict:
    """One server added to the app's own file, or the one Fire added taken out. ``undo``: where the bridge keeps how to
    put the file back; ``taken_names``: names the app itself has given away."""
    from fire_engine import window_tools

    adapter = ADAPTERS[app]
    name, config, removing = params.get("name"), params.get("config"), params.get("remove")
    if not hermes_mcp.valid_name(name) or not isinstance(config, dict) or type(removing) is not bool:
        raise RpcError(INVALID_PARAMS, "Choose a configured MCP server.")
    path = adapter.file(os.environ if env is None else env)
    records = json.loads(undo.read_text(encoding="utf-8")) if undo is not None and undo.is_file() else {}
    try:
        if removing:
            if adapter.servers(read(path) or "").get(name) != config:
                raise conflict()
            record = records.pop(name, None)
            if not (record and window_tools.restore(Path(os.path.realpath(path)), record)):
                remove(adapter, path, name)
        else:
            config = adapter.native_config(name, config)
            if config is None:
                raise RpcError(INVALID_PARAMS, adapter.UNSUPPORTED)
            if adapter.key(name) in {adapter.key(other) for other in taken_names}:
                raise conflict()
            before = window_tools._bytes(path)
            add(adapter, path, name, config)
            records[name] = window_tools.undo_record(before, window_tools._bytes(path))
        saved = adapter.servers(read(path) or "").get(name)
    except (OSError, ValueError, RecursionError) as exc:
        raise RpcError(INVALID_PARAMS, str(exc) if isinstance(exc, Unreadable) else "The settings file can't be read.") from None
    if saved != (None if removing else config):
        raise conflict()
    if undo is not None:
        undo.parent.mkdir(parents=True, exist_ok=True)
        write_private_text(undo, json.dumps(records) + "\n")
    return {"registered": not removing}
