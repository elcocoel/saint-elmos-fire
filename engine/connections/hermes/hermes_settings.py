"""Hermes's settings as Fire's rows and back: which of its schema's settings Fire shows and saves, and how each value goes
into Hermes's config. Plain Python: Hermes's own interpreter (desktop_api.py), the bridge and the preview all read it."""
from __future__ import annotations

import hashlib
import json
import math
import re

#: A Hermes schema type and the values Fire passes on for it; anything else (a credentials object under "model") stays.
#: A setting Hermes has no default for is called "string" whatever it holds (`agent.max_turns`), so a number shows too.
SCHEMA_VALUE_TYPES = {"string": (str, int, float), "number": (int, float), "boolean": (bool,),
                      "select": (str, int, float, bool), "list": (list,)}
#: A setting whose own name says it holds a secret: its value never leaves Hermes, and it is set there.
SECRET_SETTING = re.compile(r"(api_key|token|secret|password|passphrase|credentials?)(_hash)?$")

#: Lists Hermes's schema only calls "list": they hold routes or numbers, so a list of words here would break them.
OTHER_LISTS = {"fallback_providers", "gateway.profile_routes", "local_runtime.detect_ports"}


def config_lookup(config, key):
    value = config
    for part in key.split("."):
        if not isinstance(value, dict) or part not in value:
            return None
        value = value[part]
    return value


def secret_setting(key, field):
    return isinstance(field, dict) and field.get("type") == "string" and bool(SECRET_SETTING.search(key.rsplit(".", 1)[-1]))


def schema_values(fields, config):
    """The config's value for each setting in Hermes's own schema (`GET /api/config/schema`), where the value has the
    schema's type: a credentials object where the schema says string never leaves Hermes, and neither does a secret."""
    values = {}
    for key, field in fields.items():
        if secret_setting(key, field):
            continue
        value = config_lookup(config, key)
        kinds = SCHEMA_VALUE_TYPES.get(field.get("type") if isinstance(field, dict) else None, ())
        if value is not None and type(value) in kinds and not (type(value) is bool and bool not in kinds):
            try:
                json.dumps(value)
            except (TypeError, ValueError):
                continue
            values[key] = value
    return values


def settings_revision(values):
    return hashlib.sha256(json.dumps(values, sort_keys=True).encode()).hexdigest()


def settings_rows(profile, name, facts, models=()):
    """One profile's settings: every setting of Hermes's schema with its value, `stored` where the profile's own file
    has it, and the models Hermes offers. A profile Hermes's installer manages can only be read."""
    fields, values, stored = facts.get("fields", {}), facts["values"], set(facts.get("stored", ()))
    managed = bool(facts.get("managed"))
    readings = {}
    for key, field in fields.items():
        value = values.get(key)
        if isinstance(field, dict) and field.get("type") == "string" and type(value) in (int, float):
            value = str(value)
        locked = managed or secret_setting(key, field) or not writable(key, field, facts.get("defaults", {}).get(key)) or (
            isinstance(value, list) and not all(isinstance(item, str) for item in value))
        readings[key] = {"state": "read-only" if locked else "set" if key in stored else "unset",
                         **({"value": value} if value is not None else {}), **({"stored": True} if key in stored else {})}
    if "model" in readings:
        current = values.get("model")
        options = [{"value": model["value"], "label": model["name"]} for model in models]
        if current and current not in {option["value"] for option in options}:
            options.insert(0, {"value": current, "label": facts.get("modelName") or current})
        readings["model"]["options"] = options
    return [{"kind": "settingsScope", "id": f"hermes~settings/{profile}", "fields": {
        "label": name, "access": "read-only" if managed else "editable", "revision": settings_revision(values), "values": readings,
        **({"detail": "Managed by the program that installed Hermes"} if managed else {})}}]


def writable(key, field, default=None):
    """Whether Fire has a control for the setting: every type but a list of objects."""
    kind = field.get("type") if isinstance(field, dict) else None
    if kind == "list":
        return key not in OTHER_LISTS and (not isinstance(default, list) or all(isinstance(item, str) for item in default))
    return kind in SCHEMA_VALUE_TYPES


def setting_value(key, field, value, defaults, current=None):
    """The value to save for one setting as Hermes stores it, or ValueError. None is Hermes's own default. Text for a
    setting Hermes has no default for is a number where it reads as one, as `hermes config set` saves it."""
    default = config_lookup(defaults, key)
    if key.startswith("_") or secret_setting(key, field) or not writable(key, field, default):
        raise ValueError("Hermes keeps this setting to itself.")
    if value is None:
        return default
    kind = field["type"]
    fits = {"boolean": type(value) is bool, "number": type(value) in (int, float), "string": type(value) is str,
            "select": value in field.get("options", ()) and type(value) in (str, int, float, bool),
            "list": type(value) is list and all(type(item) is str for item in value)}[kind]
    if not fits or (kind == "number" and not math.isfinite(value)) or (type(value) is str and "\0" in value):
        raise ValueError("Choose a value Hermes offers.")
    if kind == "string" and default is None and type(current) is not str:
        for read in (int, float):
            try:
                number = read(value)
            except ValueError:
                continue
            if math.isfinite(number):
                return number
    return value


def nested(changes):
    """{"a.b": 1} as Hermes's config holds it: {"a": {"b": 1}}."""
    config = {}
    for key, value in changes.items():
        *parents, last = key.split(".")
        node = config
        for part in parents:
            node = node.setdefault(part, {})
        node[last] = value
    return config
