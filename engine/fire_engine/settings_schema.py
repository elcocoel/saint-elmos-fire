"""An app's own settings schema, as Fire's settings-form fields and pages.

One translator for every app that publishes a list of its settings: Gemini CLI's ``getSettingsSchema()``, a JSON Schema
file (Pi), or a schema served by the app (Hermes). Each app's reader loads its schema and hands the entries here; this
module never knows where they came from.

An entry is a mapping with any of: ``type`` (boolean, string, number, integer, enum, select, array, list, object, or a
JSON Schema list of types), ``label`` or ``title``, ``description``, ``category``, ``default``, ``options`` (values, or
``{value, label}``) or ``enum``, ``minimum``, ``maximum``, ``unit``, ``requiresRestart``, ``showInDialog``,
``properties`` (nested entries) and ``items``; ``optionsFromReading`` (its choices come with its value), ``allowCustom``,
``allowEmpty``, ``unsetLabel`` and ``lockReason`` go to the field as they are. A nested object becomes its leaves, each id the dotted path. A value the
form can't edit with its own controls (a map, a list of objects, a union of types) is shown read-only as JSON, so every
setting the app lists has a row.
"""
from __future__ import annotations

from collections.abc import Mapping
import json
import re

KEY = re.compile(r"^[A-Za-z_][A-Za-z0-9_-]*$")
#: A schema may name a setting by its whole dotted path (Hermes's `display.show_reasoning`) instead of nesting it.
PATH = re.compile(r"^[A-Za-z_][A-Za-z0-9_-]*(\.[A-Za-z_][A-Za-z0-9_-]*)*$")
PRIMITIVE = {"boolean", "string", "number", "integer"}
UNBOUNDED = 2**53 - 1


def _types(entry):
    kind = entry.get("type")
    kinds = [kind] if isinstance(kind, str) else [k for k in kind if isinstance(k, str)] if isinstance(kind, list) else []
    kinds = [k for k in kinds if k != "null"]
    return kinds


def _options(entry):
    raw = entry.get("options")
    if not isinstance(raw, list):
        raw = entry.get("enum") if isinstance(entry.get("enum"), list) else []
    options = []
    for option in raw:
        if isinstance(option, Mapping) and "value" in option:
            value, label = option["value"], option.get("label")
        else:
            value, label = option, None
        if type(value) in (str, int, float, bool) and value not in [item["value"] for item in options]:
            options.append({"value": value, "label": label if isinstance(label, str) and label else str(value)})
    return options


#: Words a name made from a key keeps as the app writes them, never "Tts" or "Mcp".
ACRONYMS = {word.lower(): word for word in (
    "AI", "API", "ACP", "CLI", "CPU", "CSS", "DB", "DNS", "GPU", "HTML", "HTTP", "HTTPS", "ID", "IDE", "IP", "JSON", "JWT",
    "LLM", "MCP", "MoA", "OAuth", "OS", "PR", "RPC", "SDK", "SQL", "SSH", "SSL", "STT", "TLS", "TTL", "TTS", "UI", "URL",
    "URLs", "UUID", "VAD", "YAML", "TUI", "WAL", "PTY", "CIDR", "CIDRs", "SSO", "OTP", "ACL", "SMTP", "IMAP", "LSP", "VM",
    "WSL", "ASR", "GPT", "SSRF", "XML", "CSV", "PDF", "MIME", "ANSI", "KB", "MB", "GB")}


def acronyms(text: str) -> str:
    """A name with its acronyms as acronyms: "Tts Voice" → "TTS Voice", "Moa" → "MoA", "Mcp Timeout" → "MCP Timeout"."""
    return re.sub(r"[A-Za-z]+", lambda match: ACRONYMS.get(match.group().lower(), match.group()), text)


def words(key: str) -> str:
    """A setting's path in plain words: `defaultThinkingLevel` → "Default thinking level", `compaction.enabled` →
    "Compaction enabled" (an all-caps run such as `HTTP` stays), as an app's own settings screen would name it where the app gives no name."""
    parts = re.findall(r"[A-Z]{2,}(?=[A-Z][a-z]|\b|$)|[A-Z]?[a-z0-9]+|[A-Z]+", key.replace(".", " "))
    text = " ".join(part if part.isupper() and len(part) > 1 else part.lower() for part in parts) or key
    return text[:1].upper() + text[1:]


def _string_or_strings(entry) -> bool:
    """A setting that takes one string or a list of strings (Gemini's StringOrStringArray): drawn as a list."""
    if entry.get("ref") == "StringOrStringArray":
        return True
    options = entry.get("anyOf") or entry.get("oneOf")
    if not isinstance(options, list) or not options:
        return False
    shapes = {"string" if _types(option) == ["string"] else "strings" if _types(option) == ["array"] and isinstance(
        option.get("items"), Mapping) and _types(option["items"]) == ["string"] else "other" for option in options
              if isinstance(option, Mapping)}
    return shapes == {"string", "strings"}


def field_kind(entry) -> str:
    """The form control for one entry: toggle, choice, number, text, list, or json (shown read-only)."""
    kinds = _types(entry)
    if _string_or_strings(entry):
        return "list"
    if any(key in entry for key in ("anyOf", "oneOf")) or len(kinds) > 1:
        return "json"
    kind = kinds[0] if kinds else None
    # A primitive type that names an outside definition (Gemini's StringOrStringArray) may hold more than that type.
    if kind in PRIMITIVE and entry.get("ref"):
        return "json"
    if (_options(entry) or entry.get("optionsFromReading")) and kind in (None, "enum", "select", *PRIMITIVE):
        return "choice"
    if kind == "boolean":
        return "toggle"
    if kind in ("number", "integer"):
        return "number"
    if kind in ("string", "enum", "select"):
        return "text"
    if kind in ("array", "list"):
        items = entry.get("items")
        item_types = _types(items) if isinstance(items, Mapping) else []
        plain = (items is None and kind == "list") or (item_types == ["string"] and not items.get("ref"))
        return "list" if plain else "json"
    return "json"


def _default_fits(kind, value):
    if value is None:
        return False
    if kind == "toggle":
        return type(value) is bool
    if kind == "number":
        return type(value) in (int, float)
    if kind == "text":
        return type(value) is str and bool(value.strip())
    if kind == "list":
        return type(value) is list and all(type(item) is str and item.strip() for item in value)
    if kind == "choice":
        return type(value) in (str, int, float, bool)
    try:
        json.dumps(value)
    except (TypeError, ValueError):
        return False
    return True


def form_field(key: str, entry: Mapping) -> dict:
    """One Fire settings-form field for the setting at dotted path ``key``."""
    kind = field_kind(entry)
    label = entry.get("label") or entry.get("title")
    field = {"id": key, "kind": kind, "label": label if isinstance(label, str) and label.strip() else key.rsplit(".", 1)[-1],
             "help": entry.get("description") if isinstance(entry.get("description"), str) else ""}
    if kind == "choice":
        if entry.get("optionsFromReading"):
            field["optionsFromReading"] = True
        else:
            field["options"] = _options(entry)
        if entry.get("allowCustom"):
            field["allowCustom"] = True
    if kind == "text" and entry.get("allowEmpty"):
        field["allowEmpty"] = True
    if isinstance(entry.get("unsetLabel"), str):
        field["unsetLabel"] = entry["unsetLabel"]
    if kind == "number":
        for bound in ("minimum", "maximum"):
            # A bound at JavaScript's largest safe integer (Pi's token counts) only says "a number": no range to show.
            if type(entry.get(bound)) in (int, float) and abs(entry[bound]) < UNBOUNDED:
                field[bound] = entry[bound]
        if "integer" in _types(entry):
            field["integer"] = True
    unit = entry.get("unit")
    if unit == "%" and kind == "number":
        # `%` on a number marks a fraction: Gemini stores 0.5 and shows it as 50%. The form shows it as a percent of
        # the whole, 0 to 100%, and stores the fraction.
        field.update(percent=True, minimum=field.get("minimum", 0), maximum=field.get("maximum", 1))
    elif isinstance(unit, str) and unit:
        field["unit"] = unit
    if "default" in entry and _default_fits(kind, entry["default"]):
        field["default"] = entry["default"]
    if entry.get("requiresRestart") is True:
        field["restart"] = True
    if kind == "json" or entry.get("lockReason"):
        field["access"] = "read-only"
    if isinstance(entry.get("lockReason"), str) and entry["lockReason"]:
        field["lockReason"] = entry["lockReason"]
    return field


def leaf_entries(schema: Mapping, prefix: str = "", category: str | None = None):
    """Each setting in the schema's own order, as (dotted id, entry, category): an object with ``properties`` gives its
    leaves; a key Fire can't address as one dotted path segment is skipped."""
    for key, entry in schema.items():
        if not isinstance(entry, Mapping) or not PATH.match(str(key)):
            continue
        own = entry.get("category") if isinstance(entry.get("category"), str) and entry["category"] else category
        properties = entry.get("properties")
        if isinstance(properties, Mapping) and properties and "object" in (_types(entry) or ["object"]):
            yield from leaf_entries(properties, f"{prefix}{key}.", own)
        else:
            yield f"{prefix}{key}", entry, own


def json_schema_entries(schema: Mapping) -> dict:
    """A JSON Schema's `properties` as translator entries: local `$ref`s resolved against `$defs`/`definitions`,
    `anyOf`/`oneOf` of constants as choices, a nullable type as that type, `title` as the label, a map
    (`patternProperties`, `additionalProperties`) as an object shown as written. JSON Schema's own keys (`$schema`)
    are not settings."""
    definitions = {**(schema.get("definitions") or {}), **(schema.get("$defs") or {})}

    def resolve(node, depth=0):
        if not isinstance(node, Mapping) or depth > 20:
            return {}
        ref = node.get("$ref")
        if isinstance(ref, str) and ref.startswith("#/"):
            target = definitions.get(ref.rsplit("/", 1)[-1])
            node = {**resolve(target, depth + 1), **{k: v for k, v in node.items() if k != "$ref"}}
        options = node.get("anyOf") or node.get("oneOf")
        if isinstance(options, list):
            choices = [resolve(option, depth + 1) for option in options]
            consts = [choice["const"] for choice in choices if "const" in choice]
            enums = [value for choice in choices for value in choice.get("enum", ())]
            others = [choice for choice in choices if "const" not in choice and "enum" not in choice and choice.get("type") != "null"]
            rest = {k: v for k, v in node.items() if k not in ("anyOf", "oneOf")}
            if (consts or enums) and not others:
                values = list(dict.fromkeys([*consts, *enums]))
                kinds = {type(value).__name__ for value in values}
                return {**rest, "type": "boolean" if kinds == {"bool"} else "string" if kinds == {"str"} else "number"
                        if kinds <= {"int", "float"} else None, "enum": values}
            if (consts or enums) and others and all(other.get("type") == "boolean" for other in others):
                # true, false or a named mode (Pi's quietStartup: true, false or "header") is one choice.
                values = list(dict.fromkeys([True, False, *consts, *enums]))
                return {**rest, "type": None, "enum": values}
            if len(others) == 1 and not (consts or enums):
                return {**others[0], **rest}
            return {**rest, "anyOf": others}
        kinds = node.get("type")
        if isinstance(kinds, list) and len([kind for kind in kinds if kind != "null"]) == 1:
            node = {**node, "type": next(kind for kind in kinds if kind != "null")}
        if node.get("type") == "object" and isinstance(node.get("properties"), Mapping):
            node = {**node, "properties": {key: resolve(value, depth + 1) for key, value in node["properties"].items()
                                           if not str(key).startswith("$")}}
        if isinstance(node.get("items"), Mapping):
            node = {**node, "items": resolve(node["items"], depth + 1)}
        return node

    return {key: resolve(value) for key, value in (schema.get("properties") or {}).items() if not str(key).startswith("$")}


def slug(text: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", text.lower()).strip("-") or "settings"


def option_name(option: Mapping, name) -> str:
    """A choice the app gives only as a value, in words: "one-at-a-time" → "One at a time", true → "On". A name with a
    digit, a slash or a dot in it (a model, a path) stays as the app writes it."""
    value, label = option["value"], option["label"]
    if label != str(value):
        return label
    if type(value) is bool:
        return "On" if value else "Off"
    if type(value) is not str or not re.fullmatch(r"[A-Za-z]+([-_ ][A-Za-z]+)*", value):
        return label
    return {"xhigh": "Extra high"}.get(value, acronyms(name(value)))


def settings_form(schema: Mapping, *, title: str = "Settings", more_label: str = "More settings", name=None,
                  locked: Mapping[str, str] | None = None) -> dict:
    """The app's settings as ``{"pages", "groups"}`` for a settings-form description.

    Each category is a page, in the order the app's own settings screen first shows it (settings it shows in its dialog
    first, then the rest). A page lists its settings in the schema's order; settings the app keeps out of its own
    dialog (``showInDialog: false``) follow in a folded group on the same page (open when the page has nothing else),
    so every setting has a row. ``locked`` maps a dotted prefix to the app's reason its settings can't be set from its
    files: those fields are read-only with that reason, and a page of nothing else carries it as its description.
    """
    leaves = [(key, entry, category or title) for key, entry, category in leaf_entries(schema)]
    hidden = [entry.get("showInDialog") is False for _key, entry, _name in leaves]
    names = [name for (_key, _entry, name), out in zip(leaves, hidden) if not out]
    names += [name for (_key, _entry, name), out in zip(leaves, hidden) if out]
    pages: dict[str, dict] = {page: {"shown": [], "more": []} for page in dict.fromkeys(names)}
    for (key, entry, page), out in zip(leaves, hidden):
        field = form_field(key, entry)
        if name and not (entry.get("label") or entry.get("title")):
            field["label"] = acronyms(name(key))
        if name:
            for option in field.get("options", ()):
                option["label"] = option_name(option, name)
        reason = next((why for prefix, why in (locked or {}).items() if key == prefix or key.startswith(prefix + ".")), None)
        if reason:
            field.update(access="read-only", lockReason=reason)
        pages[page]["more" if out else "shown"].append(field)
    out_pages, groups = [], []
    for label, page in pages.items():
        ident = slug(label)
        ids = []
        for part, fields in (("", page["shown"]), ("-more", page["more"])):
            if not fields:
                continue
            group = {"id": ident + part, "fields": fields}
            # Folded only beside the settings the app's dialog shows; a page of nothing else shows them open.
            if part and page["shown"]:
                group.update(label=more_label, collapsed=True)
            groups.append(group)
            ids.append(group["id"])
        fields = page["shown"] + page["more"]
        reasons = {field.get("lockReason") for field in fields}
        out_pages.append({"id": ident, "label": label, "groups": ids,
                          # A page the app sets elsewhere says so once, in the app's words.
                          **({"description": next(iter(reasons))} if len(reasons) == 1 and None not in reasons else {})})
    return {"pages": out_pages, "groups": groups}


def value_kind(value) -> str:
    if type(value) is bool:
        return "toggle"
    if type(value) in (int, float):
        return "number"
    if type(value) is str:
        return "text"
    if type(value) is list and all(type(item) is str and item.strip() for item in value):
        return "list"
    return "json"


def present_settings(documents, *, title: str = "Settings") -> dict:
    """With no schema to read, the settings present in the app's files as plain rows: each key and its value, read-only,
    in the order the files list them."""
    fields: dict[str, dict] = {}

    def walk(value, prefix=""):
        for key, item in value.items():
            if not isinstance(key, str) or not KEY.match(key):
                continue
            path = prefix + key
            if isinstance(item, dict) and item:
                walk(item, path + ".")
            elif path not in fields:
                fields[path] = {"id": path, "kind": value_kind(item), "label": acronyms(words(path)), "help": "", "access": "read-only"}

    for document in documents:
        if isinstance(document, dict):
            walk(document)
    if not fields:
        return {"pages": [], "groups": []}
    return {"pages": [{"id": "settings", "label": title, "groups": ["settings"]}],
            "groups": [{"id": "settings", "fields": list(fields.values())}]}


def form_fields(form: Mapping) -> list[dict]:
    return [field for group in form.get("groups", ()) for field in group["fields"]]


__all__ = ["acronyms", "field_kind", "form_field", "form_fields", "json_schema_entries", "leaf_entries", "present_settings", "settings_form",
           "value_kind", "words"]
