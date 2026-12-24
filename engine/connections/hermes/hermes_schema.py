"""Hermes's settings pages, from Hermes's own schema (`GET /api/config/schema`, read in-process by desktop_api.py).

Hermes's schema gives each setting a type, a description, a category and choices; its desktop app names a field the
way `ConfigField` does (`prettyName` of the key's last part) and drops a description that only repeats the key. This
module turns that into entries for Fire's shared translator (fire_engine.settings_schema); pages follow Hermes's own
`category_order`, then the categories it doesn't order, alphabetically, as Hermes's dashboard lists them.
"""
from __future__ import annotations

import re

from fire_engine.settings_schema import acronyms, settings_form
from hermes_settings import secret_setting, writable


def pretty(text: str) -> str:
    """Hermes's `prettyName` (apps/desktop/src/lib/text.ts): underscores to spaces, each word capitalised; acronyms
    stay acronyms ("TTS", "MCP"), where Hermes's own would write "Tts"."""
    return acronyms(re.sub(r"\b\w", lambda match: match.group().upper(), text.replace("_", " ")))


def _plain(text: str) -> str:
    return re.sub(r"[\W_]+", "", text.casefold())


def entries(facts: dict) -> dict:
    fields = facts.get("fields") if isinstance(facts.get("fields"), dict) else {}
    defaults = facts.get("defaults") if isinstance(facts.get("defaults"), dict) else {}
    order = [name for name in facts.get("categoryOrder") or () if isinstance(name, str)]
    # Hermes's dashboard names its categories in its own words ("Text-to-Speech"), where it has them.
    labels = facts.get("categoryLabels") if isinstance(facts.get("categoryLabels"), dict) else {}
    category = lambda name: labels.get(name) if isinstance(labels.get(name), str) else pretty(name)
    seen = list(dict.fromkeys(field.get("category") for field in fields.values() if isinstance(field, dict)))
    # Hermes's dashboard (web/src/pages/ConfigPage.tsx): its ordered categories, then the rest alphabetically.
    rest = sorted(name for name in seen if isinstance(name, str) and name not in order)
    rank = {name: index for index, name in enumerate([*(name for name in order if name in seen), *rest])}
    ordered = sorted((item for item in fields.items() if isinstance(item[1], dict)),
                     key=lambda item: rank.get(item[1].get("category"), len(rank)))
    # Two settings named alike on one page (each TTS provider's `voice`) carry their parent's name too.
    names = {}
    for key, field in ordered:
        names.setdefault((field.get("category"), key.rsplit(".", 1)[-1]), []).append(key)
    out = {}
    for key, field in ordered:
        parts = key.split(".")
        label = pretty(parts[-1])
        if len(names[(field.get("category"), parts[-1])]) > 1 and len(parts) > 1:
            label = f"{pretty(parts[-2])} {label}"
        description = field.get("description") if isinstance(field.get("description"), str) else ""
        if _plain(description) in (_plain(label), _plain(key)):
            description = ""
        entry = {"type": field.get("type"), "label": label, "description": description,
                 "category": category(field["category"]) if isinstance(field.get("category"), str) else None}
        options = field.get("options")
        if isinstance(options, list) and options:
            entry["options"] = [{"value": option, "label": str(option) if option != "" else "None"}
                                for option in options if type(option) in (str, int, float, bool)]
        if key in defaults:
            entry["default"] = defaults[key]
        if key == "model":
            # Hermes's own model page picks it from the models its providers offer; they come with the value.
            entry.update(optionsFromReading=True)
        if field.get("type") == "string":
            entry["allowEmpty"] = True
        if secret_setting(key, field):
            entry["lockReason"] = "Hermes keeps this secret. Set it with hermes config set."
        if field.get("type") == "list":
            entry["items"] = {"type": "string" if writable(key, field, defaults.get(key)) else "object"}
        out[key] = entry
    return out


def hermes_form(facts: dict) -> dict:
    """The settingsForm row for Hermes: pages and groups from its own schema, and its version."""
    form = settings_form(entries(facts))
    return {**form, "origin": "schema", **({"version": facts["version"]} if isinstance(facts.get("version"), str) else {})}


__all__ = ["entries", "hermes_form", "pretty"]
