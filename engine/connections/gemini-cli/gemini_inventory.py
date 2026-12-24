"""Safe metadata from Gemini CLI's native registries and journals."""
import hashlib
import re

import yaml

from gemini_settings import config_value, native_workspace_settings, native_system_file, system_paths
from saint_elmo_kit import usage as shape
from saint_elmo_kit.usage_days import day_of
from store import read_object


# The stable local entries from core/src/agents/registry.ts. Browser registration
# also depends on runtime and sandbox state, so it is not inferred from settings.
BUILTIN_AGENTS = (
    ("codebase_investigator", "Codebase Investigator Agent", "Investigates questions about a codebase."),
    ("cli_help", "CLI Help Agent", "Answers questions about Gemini CLI."),
    ("generalist", "Generalist Agent", "Handles delegated tasks and general questions."),
)


def markdown_agents(directory):
    for file in sorted(directory.glob("*.md")):
        try:
            if file.name.startswith("_") or file.is_symlink() or not file.is_file() or file.stat().st_size > 1024 * 1024:
                continue
            content = file.read_bytes()
            parts = re.split(r"(?m)^---[ \t]*\r?$", content.decode("utf-8"), maxsplit=2)
            if len(parts) != 3 or parts[0].strip():
                continue
            definition = yaml.safe_load(parts[1])
        except (OSError, ValueError, RecursionError, yaml.YAMLError):
            continue
        if not isinstance(definition, dict):
            continue
        name, description = definition.get("name"), definition.get("description")
        if not isinstance(name, str) or not re.fullmatch(r"[a-zA-Z0-9_-]+", name):
            continue
        if not isinstance(description, str) or not description.strip():
            continue
        kind = definition.get("kind") or ("remote" if {"agent_card_url", "agent_card_json"} & definition.keys() else "local")
        if kind not in ("local", "remote") or (kind == "local" and not parts[2].strip()):
            continue
        if kind == "remote" and not (definition.get("agent_card_url") or definition.get("agent_card_json")):
            continue
        display = definition.get("display_name")
        label = display if isinstance(display, str) and display.strip() else name
        yield name, label, description, kind, hashlib.sha256(content).hexdigest()


def agents(config, folder):
    system, defaults = map(native_system_file, system_paths())
    base = (defaults, config / "settings.json", system)
    layers = native_workspace_settings(config, folder) if folder is not None else base

    def boolean(keys, default):
        return next((value for layer in reversed(layers) if isinstance(value := config_value(layer, *keys), bool)), default)

    if not boolean(("experimental", "enableAgents"), True):
        return
    definitions = {name: (label, description, "local", "Built-in") for name, label, description in BUILTIN_AGENTS}
    project_settings = folder / ".gemini/settings.json" if folder is not None else None
    if project_settings is not None and project_settings in layers:
        acknowledgments = config / "acknowledgments/agents.json"
        for name, label, description, kind, digest in markdown_agents(project_settings.parent / "agents"):
            if config_value(acknowledgments, str(folder), name) == digest:
                definitions.setdefault(name, (label, description, kind, "Workspace"))
    for name, label, description, kind, _ in markdown_agents(config / "agents"):
        definitions.setdefault(name, (label, description, kind, "User"))
    for name, (label, description, kind, origin) in definitions.items():
        yield name, {"name": name, "label": label, "description": description, "origin": origin,
                     "group": "Local Agents" if kind == "local" else "Remote Agents",
                     "enabled": boolean(("agents", "overrides", name, "enabled"), True)}


#: Its own name for a count -> the kit's. Its input holds what was read from the cache; its output leaves the thoughts out.
TOKENS = {"input": "input", "cached": "cache_read", "output": "output", "thoughts": "reasoning", "total": "total"}


#: What Gemini's counts hold
HOLDS = {"cache_in_input": True, "reasoning_in_output": False}


def answers(messages):
    """Each answer Gemini counted: its day, its model and its tokens."""
    for message in messages:
        model, tokens = message.get("model"), message.get("tokens")
        if message.get("type") == "gemini" and isinstance(model, str) and model and isinstance(tokens, dict):
            yield day_of(message.get("timestamp")), model, {kit: tokens[own] for own, kit in TOKENS.items()
                                                            if type(tokens.get(own)) is int and tokens[own] >= 0}


def usage_groups(messages):
    models = {}
    calls = {}
    for message in messages:
        if message.get("type") != "gemini":
            continue
        model, tokens = message.get("model"), message.get("tokens")
        if isinstance(model, str) and model and isinstance(tokens, dict):
            values = models.setdefault(model, {"replies": 0})
            values["replies"] += 1
            for key in (*TOKENS, "tool"):
                token = tokens.get(key)
                if type(token) is int and token >= 0:
                    values[key] = values.get(key, 0) + token
        tools = message.get("toolCalls")
        for call in tools if isinstance(tools, list) else ():
            if isinstance(call, dict) and all(isinstance(call.get(key), str) and call[key] for key in ("id", "name")):
                calls[call["id"]] = call

    def counted(values):
        return [*shape.tokens(**{kit: values.get(own) for own, kit in TOKENS.items()}, **HOLDS),
                *shape.metrics(toolTokens=values.get("tool"), replies=values.get("replies"))]

    def tools(records):
        return shape.metrics(toolCalls=len(records), toolsSucceeded=sum(call.get("status") == "success" for call in records),
                             toolsFailed=sum(call.get("status") == "error" for call in records)) if records else []

    chat = {}
    for values in models.values():
        for key, value in values.items():
            chat[key] = chat.get(key, 0) + value
    reports = [("session", shape.report("This chat", [*counted(chat), *tools(list(calls.values()))]))]
    reports.extend((f"model:{model}", shape.report(model, counted(values), category="Models", machineTitle=True)) for model, values in models.items())
    by_tool = {}
    for call in calls.values():
        by_tool.setdefault(call["name"], []).append(call)
    reports.extend((f"tool:{name}", shape.report(name, tools(records), category="Tools", machineTitle=True)) for name, records in by_tool.items())
    yield from ({"id": ident, **found} for ident, found in reports if found)


EXTENSION_NAME = re.compile(r"[a-zA-Z0-9][a-zA-Z0-9_-]*\Z")


def extensions(store, folder):
    overrides = read_object(store.config / "extensions/extension-enablement.json")
    path = "/" + folder.resolve().as_posix().strip("/") + "/"
    for key, fields in store.plugins():
        enabled = True
        config = overrides.get(key)
        rules = config.get("overrides") if isinstance(config, dict) else None
        for rule in rules if isinstance(rules, list) else ():
            if not isinstance(rule, str):
                continue
            disabled = rule.startswith("!")
            pattern = rule[1:] if disabled else rule
            # Native enablement uses the last matching rule. A slash immediately
            # before * is part of the optional suffix (extensionEnablement.ts).
            expression = re.sub(r"(/?)\\\*", r"(?:\1.*)?", re.escape(pattern))
            if re.fullmatch(expression, path):
                enabled = not disabled
        yield key, {**fields, "enabled": enabled, "activation": "active" if enabled else "disabled",
                    **({"workspace": f"gemini~{folder}"} if EXTENSION_NAME.fullmatch(key) else {})}
