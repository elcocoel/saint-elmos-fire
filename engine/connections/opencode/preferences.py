"""OpenCode's settings: its CLI's own preferences (`cli.json`), and the configuration files its server reads.

Both are the user's to edit, as JSON with comments: one value is written where it is, the rest of the file as it was.
What OpenCode says it read (`/api/config`) names the files; a file outside the user's own configuration folder and the
workspace is somebody else's (an administrator's, a package's) and is only shown.
"""
from __future__ import annotations

import os
from pathlib import Path
import re

from fire_engine.desktop_platform import for_system
from fire_engine.settings_files import SettingsFiles, SettingsScope, _fail, declared_fields

FILES = ("opencode.json", "opencode.jsonc")


def config_folder():
    root = Path(os.environ.get("XDG_CONFIG_HOME", Path.home() / ".config")) / "opencode"
    return Path(os.environ.get("OPENCODE_CONFIG_DIR", root))


def _fields(scope):
    """The description's settings one kind of file holds, each with the name the file gives it (`newLocation` is
    `new_location` there)."""
    for field in declared_fields("opencode", reading_options=True):
        if scope in field.get("scopes", ("cli",)):
            yield {**field, "key": re.sub(r"[A-Z]", lambda match: "_" + match[0].lower(), field["id"])}


def cli_files(config=None):
    # The OpenCode V2 CLI stores frontend preferences separately from server configuration.
    fields = [{**field, "default": default} if field["id"] == "terminal.copy"  # OpenCode's own default on Windows
              and (default := for_system(mac=None, windows="manual", linux=None)) else field for field in _fields("cli")]
    return SettingsFiles("opencode", fields, (SettingsScope("cli", "CLI preferences", config or config_folder() / "cli.json"),),
                         jsonc=True, trailing_commas=True)


def cli_preferences(config=None):
    return cli_files(config).rows()


def config_files(sources, workspace, options):
    """The configuration files, the one that counts most first. ``sources``: the files OpenCode read, in its order."""
    home = config_folder()
    scopes, managed = [], []
    for source in reversed(sources):
        # A workspace's file that points out of the workspace is another's file: shown, never written.
        inside = source.is_relative_to(workspace) and source.resolve().is_relative_to(workspace.resolve())
        place = "Configuration" if source.is_relative_to(home) else "Workspace configuration" if inside else None
        if place:
            scopes.append(SettingsScope(f"config:{source}", place, source))
        else:
            scopes.append(SettingsScope(f"config:{source}", "System configuration", source, "read-only"))
            managed.append(SettingsScope("managed", "System configuration", source, "managed"))
    if not any(source.parent == home and source.name in FILES for source in sources):
        scopes.append(SettingsScope(f"config:{home / FILES[0]}", "Configuration", home / FILES[0]))
    # A file's names for its own things (its servers, its providers) are read-only here: they come from what it says.
    fields = [field for field in _fields("config") if field.get("access") != "read-only"]
    return SettingsFiles("opencode", fields, tuple(scopes), jsonc=True, trailing_commas=True, options=options,
                         overlays={scope.id: tuple(managed) for scope in scopes if scope.access == "editable"})


def config_rows(files, read):
    """Each file's row. ``read``: what OpenCode read from it, by path, for what the file writes in another way (an older
    name, a model as an object) and for the names of its own things."""
    for scope, row in zip(files.scopes, files.rows()):
        values = row["fields"]["values"]
        for key, value in read.get(str(scope.path), {}).items():
            reading = values.get(key)
            if reading is None:
                values[key] = {"state": "read-only", "value": value}
            elif reading["state"] == "unavailable":
                values[key] = {**reading, "state": "read-only", "value": value}
            elif reading["state"] == "unset":
                reading["value"] = value
        values["configFile"] = {"state": "read-only", "value": str(scope.path)}
        yield row


def update(files, params):
    found = next((known for known in files if any(f"opencode~{scope.id}" == params.get("target") for scope in known.scopes)), None)
    if found is None:
        raise _fail("Choose an editable settings scope.")
    return found.update(params)
