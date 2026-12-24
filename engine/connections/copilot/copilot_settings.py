"""Copilot's settings: what Copilot says each one is, and the user's own `~/.copilot/settings.json`, where they change.

The file is the user's to edit, with comments, and Copilot reads it back as it is. Copilot's own `user.settings.set`
rewrites the file (the comments go, and so do the settings beside the one that changed), so it isn't used: one value is
written where it is, and Copilot is asked what it reads now.
"""
from __future__ import annotations

import json

from fire_engine.settings_files import DESCRIPTIONS, SettingsFiles, SettingsScope, _fail, declared_fields, valid

SECTIONS = {"settings": "settingsScope", "permissions": "permissionScope", "memory": "memoryScope"}
MODELS = ("model", "planModel")


def writes(section):
    return "commit" in json.loads((DESCRIPTIONS / "copilot" / f"{section}.json").read_text(encoding="utf-8"))


def native_value(settings, key, part="value"):
    top, *members = key.split(".")
    value = (settings.get(top) or {}).get(part)
    for member in members:
        value = value.get(member) if isinstance(value, dict) else None
    return value


def scopes(result, profile, models=()):
    """Each settings page's one scope: ``(kind, SettingsFiles)``. A setting nobody set shows Copilot's own default."""
    settings = result.get("settings") or {}
    options = {key: [{"value": model["id"], "label": model.get("name") or model["id"]} for model in models] for key in MODELS}
    for section, kind in SECTIONS.items():
        fields = []
        for field in declared_fields("copilot", section, reading_options=True):
            default = native_value(settings, field["id"], "default")
            fields.append({**field, "default": default} if default is not None and valid(field, default) else field)
        access = "editable" if writes(section) else "read-only"
        yield kind, SettingsFiles("copilot", fields, (SettingsScope("user", "User Settings", profile / "settings.json", access),),
                                  jsonc=True, trailing_commas=True, lock_file=True,
                                  options={key: value for key, value in options.items() if section == "settings"})


def scope_rows(result, profile, models=()):
    return [{**row, "kind": kind} for kind, files in scopes(result, profile, models) for row in files.rows()]


def update(result, profile, models, kind, params):
    files = dict(scopes(result, profile, models)).get(kind)
    if files is None:
        raise _fail("Choose a Copilot setting.")
    return files.update(params)


def confirmed(result, changes):
    """Whether Copilot reads each change as it was made (its organization's policy can say otherwise)."""
    settings = result.get("settings") or {}
    return all(native_value(settings, key) == value for key, value in changes.items() if value is not None)
