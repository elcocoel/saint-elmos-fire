"""Read the allowlisted preferences in OpenCode V2’s CLI configuration."""
from __future__ import annotations

import os
from pathlib import Path
import re

from fire_engine.settings_files import SettingsFiles, SettingsScope, declared_fields
from fire_engine.desktop_platform import for_system


def cli_preferences(config=None):
    # The OpenCode V2 CLI stores frontend preferences separately from server configuration.
    if config is None:
        root = Path(os.environ.get("XDG_CONFIG_HOME", Path.home() / ".config")) / "opencode"
        config = Path(os.environ.get("OPENCODE_CONFIG_DIR", root)) / "cli.json"
    native_fields, aliases = [], {}
    for field in declared_fields("opencode"):
        if "default" not in field:
            continue
        key = re.sub(r"[A-Z]", lambda match: "_" + match[0].lower(), field["id"])
        aliases[key] = field["id"]
        # OpenCode's own default for terminal.copy on Windows is manual.
        if key == "terminal.copy" and (default := for_system(mac=None, windows="manual", linux=None)):
            field = {**field, "default": default}
        native_fields.append({**field, "id": key})
    scope = SettingsScope("cli", "CLI preferences", config, "read-only")
    rows = SettingsFiles("opencode", native_fields, [scope], jsonc=True, trailing_commas=True).rows()
    for record in rows:
        values = record["fields"]["values"]
        record["fields"]["values"] = {aliases[key]: value for key, value in values.items()}
    return rows
