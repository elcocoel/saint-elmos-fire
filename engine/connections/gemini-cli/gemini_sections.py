"""Read metadata from Gemini CLI's published config and journal formats."""
from pathlib import Path
import re
import stat

import yaml

from gemini_inventory import extensions
from gemini_settings import config_value, native_workspace_settings
from store import read_object


def text_file(path, limit=1024 * 1024):
    try:
        if not stat.S_ISREG(path.lstat().st_mode):
            return None
        with path.open("rb") as file:
            raw = file.read(limit + 1)
        return raw.decode("utf-8") if len(raw) <= limit else None
    except (OSError, ValueError):
        return None


def _skill_metadata(path):
    raw = text_file(path)
    frontmatter = re.match(r"\A\ufeff?---[ \t]*\r?\n(.*?)\r?\n---[ \t]*(?:\r?\n|\Z)", raw or "", re.S)
    if not frontmatter:
        return None
    try:
        fields = yaml.safe_load(frontmatter[1])
    except (yaml.YAMLError, RecursionError):
        return None
    if not isinstance(fields, dict):
        return None
    name, description = fields.get("name"), fields.get("description")
    if isinstance(name, str) and name.strip() and isinstance(description, str):
        return name, description


def skills(store, folder, bundle, user_home):
    layers = native_workspace_settings(store.config, folder)
    disabled = set()
    for path in layers:
        values = config_value(path, "skills", "disabled")
        if isinstance(values, list):
            disabled.update(value for value in values if isinstance(value, str))
    active = {name for name, metadata in extensions(store, folder) if metadata["enabled"]}
    roots = [("Built-in", bundle / "builtin")]
    for manifest in sorted((store.config / "extensions").glob("*/gemini-extension.json")):
        name = read_object(manifest).get("name")
        if isinstance(name, str) and name in active:
            roots.append((name, manifest.parent / "skills"))
    roots.extend((("User", store.config / "skills"), ("User", user_home / ".agents/skills")))
    if folder / ".gemini/settings.json" in layers:
        roots.extend((("Workspace", folder / ".gemini/skills"), ("Workspace", folder / ".agents/skills")))
    found = {}
    for origin, directory in roots:
        for skill in (directory / "SKILL.md", *sorted(directory.glob("*/SKILL.md"))):
            if metadata := _skill_metadata(skill):
                name, description = metadata
                found[name] = {"name": name, "description": description, "origin": origin, "path": str(skill),
                               "group": "Disabled Skills" if name in disabled else "Available Agent Skills",
                               "builtin": origin == "Built-in"}
    return sorted(found.items(), key=lambda entry: (entry[1]["builtin"], entry[0].casefold()))


def model_choices(offered, current, chat, editable, remembered=None):
    options = {}
    for option in offered:
        options.setdefault(option["id"], option)
    ordered = list(options)
    if len(ordered) >= 3:
        pro, flash, lite = ordered[-3:]
        # ModelDialog puts the legacy GA Flash Lite before Flash. Dynamic models carry
        # their tier and already share the TUI order through getAvailableModelOptions.
        if (pro == "gemini-2.5-pro" and re.fullmatch(r"gemini-\d+(?:\.\d+)?-flash", flash)
                and re.fullmatch(r"gemini-\d+(?:\.\d+)?-flash-lite", lite)
                and not any("tier" in options[key] for key in (pro, flash, lite))):
            ordered[-2:] = lite, flash
    if isinstance(current, str) and current:
        if current not in options:
            options[current] = {"name": current}
            ordered.append(current)
    if remembered and remembered not in options:
        options[remembered] = {"name": remembered}
        ordered.append(remembered)
    offered_ids = {option["id"] for option in offered}
    for key in ordered:
        option = options[key]
        auto = key == "auto" or option.get("tier") == "auto"
        fields = {"model": key, "name": option["name"], "group": "Auto" if auto else "Manual",
                  "current": key == current, "editable": editable and key in offered_ids and key != current}
        if remembered:
            fields["remembered"] = key == remembered
        if auto and (description := option.get("description")):
            fields["description"] = description
        if chat:
            fields["chat"] = chat
        yield key, fields


def labelled_settings(config, folder):
    for path in native_workspace_settings(config, folder):
        if path is None:
            continue
        if path == config / "settings.json":
            origin = "User"
        elif path == folder / ".gemini/settings.json":
            origin = "Workspace"
        else:
            origin = "System"
        yield origin, path


def mcp_servers(store, folder):
    servers = {}
    sources = list(labelled_settings(store.config, folder))
    disabled_file = store.config / "mcp-server-enablement.json"
    enablement = config_value(disabled_file)
    allow, exclude = set(), set()
    for origin, path in sources:
        merged = config_value(path, "mcpServers")
        if isinstance(merged, dict):
            servers.update({name: (origin, value) for name, value in merged.items() if isinstance(value, dict)})
        for names, key in ((allow, "allowed"), (exclude, "excluded")):
            source = config_value(path, "mcp", key)
            if isinstance(source, list):
                names.update(name.strip().casefold() for name in source if isinstance(name, str))
    active = {name for name, metadata in extensions(store, folder) if metadata["enabled"]}
    for manifest in sorted((store.config / "extensions").glob("*/gemini-extension.json")):
        payload = read_object(manifest)
        extension, supplied = payload.get("name"), payload.get("mcpServers")
        if not isinstance(extension, str) or extension not in active or not isinstance(supplied, dict):
            continue
        for name, definition in supplied.items():
            if isinstance(definition, dict):
                servers.setdefault(name, (extension, definition))
    for name, (origin, definition) in servers.items():
        key = name.strip().casefold()
        state = enablement.get(key) if isinstance(enablement, dict) else None
        disabled = (allow and key not in allow) or key in exclude or (isinstance(state, dict) and state.get("enabled") is False)
        transport = next((label for field, label in (("httpUrl", "HTTP"), ("url", "SSE"), ("command", "Stdio"))
                          if isinstance(definition.get(field), str) and definition[field]), "Unavailable")
        status = "Disabled" if disabled else "Configured" if isinstance(enablement, dict) else "Activation unavailable"
        yield name, {"name": name, "origin": origin, "transport": transport, "status": status}


HOOK_EVENTS = (
    "BeforeTool", "AfterTool", "BeforeAgent", "Notification", "AfterAgent",
    "SessionStart", "SessionEnd", "PreCompress", "BeforeModel", "AfterModel", "BeforeToolSelection",
)


def hooks(store, folder):
    sources = list(labelled_settings(store.config, folder))
    disabled = set()
    enabled = True
    configurations = []
    for origin, path in sources:
        config = config_value(path, "hooks")
        if not isinstance(config, dict):
            continue
        configurations.append((origin, config))
        if isinstance(config.get("enabled"), bool):
            enabled = config["enabled"]
        if isinstance(config.get("disabled"), list):
            disabled.update(value for value in config["disabled"] if isinstance(value, str))
    active = {name for name, metadata in extensions(store, folder) if metadata["enabled"]}
    for manifest in sorted((store.config / "extensions").glob("*/gemini-extension.json")):
        name = read_object(manifest).get("name")
        if isinstance(name, str) and name in active:
            configuration = read_object(manifest.parent / "hooks/hooks.json")
            configurations.append((name, configuration.get("hooks", configuration)))
    values = {}
    for event in HOOK_EVENTS:
        lines = []
        for origin, config in configurations:
            definitions = config.get(event) if isinstance(config, dict) else None
            for definition in definitions if isinstance(definitions, list) else ():
                entries = definition.get("hooks") if isinstance(definition, dict) else None
                for index, entry in enumerate(entries if isinstance(entries, list) else (), 1):
                    if not isinstance(entry, dict) or entry.get("type") != "command":
                        continue
                    name = entry.get("name")
                    title = name if isinstance(name, str) and name else f"Command {index}"
                    inactive = not enabled or title in disabled or (isinstance(entry.get("command"), str) and entry["command"] in disabled)
                    lines.append(f"{title} · {origin} · {'Disabled' if inactive else 'Enabled'}")
        if lines:
            values[f"hooks.{event}"] = lines[:100]
    return values


def readings(values):
    return {key: {"state": "read-only", "value": value} for key, value in values.items()}


def auth_method(config, folder):
    methods = {"oauth-personal", "gemini-api-key", "vertex-ai", "compute-default-credentials", "gateway"}
    for file in reversed(native_workspace_settings(config, folder)):
        value = config_value(file, "security", "auth", "selectedType")
        if isinstance(value, str):
            return value if value in methods else None


def memory_sources(config, folder):
    layers = list(labelled_settings(config, folder))
    filenames, markers = ["GEMINI.md"], [".git"]
    for _, path in layers:
        names = config_value(path, "context", "fileName")
        if isinstance(names, str):
            names = [names]
        if isinstance(names, list):
            filenames = list(dict.fromkeys(name for name in names if isinstance(name, str)
                                           and name not in ("", ".", "..") and Path(name).name == name))
        boundaries = config_value(path, "context", "memoryBoundaryMarkers")
        if isinstance(boundaries, list):
            markers = [name for name in boundaries if isinstance(name, str)
                       and name not in ("", ".", "..") and Path(name).name == name]
    ancestry = []
    for parent in (folder, *folder.parents):
        if parent == Path.home().parent or parent == Path(folder.anchor):
            break
        ancestry.append(parent)
        if parent in (Path.home(), config.parent) or any((parent / mark).exists() for mark in markers):
            break
    roots = [(config, "User"), *((directory, "Workspace" if directory == folder else "Parent")
                                  for directory in reversed(ancestry))]
    seen = set()
    for directory, origin in roots:
        for name in filenames:
            file = directory / name
            if file in seen or text_file(file, 512 * 1024) is None:
                continue
            seen.add(file)
            yield file, origin


def checkpoints(directory, messages):
    from store import message_text

    for message in messages:
        if message.get("type") != "user" or not isinstance(message.get("id"), str):
            continue
        prompt = message_text(message).strip()
        if prompt:
            yield "turn:" + message["id"], {"name": prompt.splitlines()[0][:160],
                                            "prompt": prompt[:12000], "group": "Rewind"}
    if directory is not None and directory.resolve() == directory:
        for path in sorted(directory.glob("*.json")):
            if path.is_file() and not path.is_symlink():
                yield "file:" + path.stem, {"name": path.stem, "checkpoint": path.stem,
                                           "group": "Available tool calls to restore"}


def tool_calls(messages):
    for message in messages:
        entries = message.get("toolCalls") if message.get("type") == "gemini" else None
        for call in entries if isinstance(entries, list) else ():
            if isinstance(call, dict):
                yield call


def planned_tasks(messages, mode):
    rows = [{"id": "mode", "name": "Plan Mode", "status": "plan"}] if mode == "plan" else []
    for tool in reversed(list(tool_calls(messages))):
        if tool.get("name") != "write_todos" or tool.get("status") != "success":
            continue
        args = tool.get("args")
        todos = args.get("todos") if isinstance(args, dict) else None
        if not isinstance(todos, list):
            continue
        for index, todo in enumerate(todos):
            if not isinstance(todo, dict):
                continue
            name, status = todo.get("description"), todo.get("status")
            if isinstance(name, str) and name.strip() and status in ("pending", "in_progress", "completed", "cancelled", "blocked"):
                rows.append({"id": f"todo:{index}", "name": name, "status": status})
        break
    return rows


def recorded_tools(messages):
    calls = {}
    for tool in tool_calls(messages):
        identity, name = tool.get("id"), tool.get("name")
        if isinstance(identity, str) and identity and isinstance(name, str) and name:
            calls[identity] = name
    totals = {}
    for name in calls.values():
        totals[name] = totals.get(name, 0) + 1
    return [(name, {"name": name, "calls": count}) for name, count in totals.items()]


def advertised_commands(commands):
    rows = {}
    for entry in commands if isinstance(commands, list) else ():
        if not isinstance(entry, dict):
            continue
        name, description = entry.get("name"), entry.get("description")
        if isinstance(name, str) and re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9_-]*(?: [a-zA-Z0-9_-]+)*", name):
            rows.setdefault(name, {"name": "/" + name,
                                   "description": description[:1000] if isinstance(description, str) else ""})
    return rows
