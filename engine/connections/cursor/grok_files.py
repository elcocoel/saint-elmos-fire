"""What Grok Build uses in a folder, by its own word (``grok inspect --json``), and the settings in its config.toml.

It reads its rules, skills, subagents, hooks and permissions from many places (.grok, .agents, .claude, .cursor), leaves out
those a folder isn't trusted for or a setting turns off, and lists what is left: so Fire asks it and looks nowhere itself.
Nothing here writes, but ``settings_update``. The program Grok Build was before, cursor-agent, has no such command: its pages
are read by cursor_files.py.
"""
from __future__ import annotations

import json
import os
from pathlib import Path
import tomllib

from cursor_files import GROUPS, applies, front, rule_row, shown, text_of, words
from fire_engine.acp_pages import row
from fire_engine.desktop_platform import for_system
from fire_engine.settings_files import SettingsFiles, SettingsScope, _fail, fields_of
from fire_engine.toml_document import TomlDocument

INSPECT = ("inspect", "--json")
#: Its settings page: all of it is in config.toml.
SETTINGS = GROUPS["grok"]
#: All a project's own config.toml says of these.
RULES = ("permission.allow", "permission.ask", "permission.deny")


def listed(said: dict, name: str) -> list[dict]:
    """One of its lists, without what it found and doesn't use."""
    found = said.get(name)
    return [entry for entry in found if isinstance(entry, dict) and entry.get("compatibilityStatus") in (None, "enabled")] \
        if isinstance(found, list) else []


def origin(entry: dict) -> tuple[str, str]:
    """Where it is from, in the words of the page, and its file."""
    source = entry.get("source") if isinstance(entry.get("source"), dict) else {}
    kind = words(source.get("type"))
    return {"builtin": "Built-in"}.get(kind, kind.capitalize()), words(source.get("path"))


# ── the lists ──


def plugins(said, _folder):
    for entry in listed(said, "plugins"):
        path = Path(words(entry.get("path")))
        texts = (text_of(path / name) for name in (".grok-plugin/plugin.json", ".claude-plugin/plugin.json", "plugin.json"))
        try:
            manifest = json.loads(next((text for text in texts if text is not None), "{}"))
        except (ValueError, RecursionError):
            manifest = {}
        about = {key: value for key in ("version", "description") if isinstance(manifest, dict) and (value := words(manifest.get(key)))}
        off = {} if entry.get("enabled", True) and entry.get("trusted", True) else {
            "error": "Not trusted." if entry.get("enabled", True) else "Turned off."}
        yield row("plugin", str(path), name=words(entry.get("name")), origin=words(entry.get("scope")).capitalize(), **about, **off)


def on_disk(path: Path) -> Path:
    """The path as the folder writes the name: where case doesn't count, it says ``Agents.md`` of an AGENTS.md."""
    try:
        there = os.listdir(path.parent)
    except OSError:
        return path
    return path if path.name in there else path.with_name(next((name for name in there if name.lower() == path.name.lower()), path.name))


def rules(said, folder):
    if folder is None:
        return
    for entry in listed(said, "projectInstructions"):
        path = on_disk(Path(words(entry.get("path"))))
        name = next((path.relative_to(at).as_posix() for at in path.parents if at.name == "rules"), path.name)
        yield rule_row(folder, path, name, applies(front(text_of(path) or "")[0]) if path.suffix == ".mdc" else "Always Apply")


def skills(said, _folder):
    for entry in listed(said, "skills"):
        source, path = origin(entry)
        yield row("agentSkill", path or words(entry.get("name")), name=words(entry.get("name")), path=path,
                  description=words(entry.get("description")), origin=source, group=source, builtin=source in ("Built-in", "Bundled"),
                  content=front(text_of(Path(path)) or "")[1].strip() if path else "")


def subagents(said, _folder):
    for entry in listed(said, "agents"):
        source, path = origin(entry)
        name, fields = words(entry.get("name")), front(text_of(Path(path)) or "")[0] if path else {}
        yield row("profile", path or name, agent="cursor", name=name, label=name, description=words(entry.get("description")),
                  origin=source, group=source, **({"path": path} if path else {}), model=words(fields.get("model")) or "inherit")


# ── hooks and permissions: shown, never written ──


def hooks(said, _folder):
    values = {}

    def add(event, **record):
        values.setdefault(f"hooks.{event}", {"state": "read-only", "records": []})["records"].append(record)

    found = listed(said, "hooks")
    for entry in found:
        mark = words(entry.get("target"))
        add("".join(part.capitalize() for part in words(entry.get("event")).split("_")), source=origin(entry)[0],
            type=words(entry.get("hookType")) or "command", matcher=words(entry.get("matcher")), **({"mark": mark} if mark else {}))
    refused = [text for error in said.get("hookLoadErrors") or () if (text := words(error))]
    count, events = len(found), len(values)
    for text in refused:
        add("notRun", source="", type="", matcher="", mark=text)
    if values:
        label = f"{count} {'hook' if count == 1 else 'hooks'} on {events} {'event' if events == 1 else 'events'}"
        yield shown("hookScope", "hooks", label if found else "No hooks", values)


def permissions(said, folder):
    """Every file it took rules from, by its own list; it adds them all together."""
    sources = (said.get("permissions") or {}).get("sources")
    for source in sources if isinstance(sources, list) else ():
        path = Path(str(source).rpartition(" (")[0])
        try:
            text = text_of(path) or ""
            said_there = tomllib.loads(text).get("permission") if path.suffix == ".toml" else json.loads(text).get("permissions")
        except (ValueError, AttributeError, RecursionError):
            continue
        values = {}
        for key in RULES:
            lines = [rule for rule in (said_there or {}).get(key.split(".")[1]) or () if words(rule)] if isinstance(said_there, dict) else []
            lines += [f"{rule.get('tool', '*')}({rule['pattern']})" if rule.get("pattern") else str(rule.get("tool", "*"))
                      for rule in (said_there or {}).get("rules") or () if isinstance(rule, dict) and rule.get("action") == key.split(".")[1]] \
                if isinstance(said_there, dict) and isinstance(said_there.get("rules"), list) else []
            if lines:
                values[key] = {"state": "read-only", "value": lines[:100]}
        if values:
            near = folder is not None and path.is_relative_to(folder)
            yield shown("permissionScope", f"permissions:{path}", path.relative_to(folder).as_posix() if near else short(path), values)


def short(path: Path) -> str:
    return f"~/{path.relative_to(Path.home()).as_posix()}" if path.is_relative_to(Path.home()) else str(path)


READERS = {"plugin": plugins, "memorySource": rules, "agentSkill": skills, "profile": subagents, "hookScope": hooks,
           "permissionScope": permissions}


def rows(said: dict, kind: str, folder: Path | None) -> list[dict]:
    return list(READERS[kind](said, folder))


# ── its settings ──


def config_folder(home: Path) -> Path:
    return Path(os.environ.get("GROK_HOME") or home / ".grok")


def system_folder() -> Path | None:
    """Where an administrator's files are. Grok Build reads none on Windows."""
    folder = for_system(mac="/etc/grok", windows=None, linux="/etc/grok")
    return Path(folder) if folder else None


def settings_files(home: Path, folder: Path | None) -> list[SettingsFiles]:
    """The user's config.toml, under what an administrator set, and the one of the project looked at, which holds rules only."""
    fields = fields_of(SETTINGS)
    own, system = config_folder(home), system_folder()
    over = [SettingsScope("managed", "Organization", own / "managed_config.toml", "read-only")]
    if system:
        over = [SettingsScope("requirements", "Administrator", system / "requirements.toml", "managed"), *over,
                SettingsScope("system", "Organization", system / "managed_config.toml", "read-only")]
    files = [SettingsFiles("cursor", fields, (SettingsScope("user", "User", own / "config.toml"),), overlays={"user": over}, document=TomlDocument)]
    if folder is not None and folder != home:
        path = folder / ".grok/config.toml"
        # One that points out of the project is another's file: shown, never written.
        access = "editable" if path.resolve().is_relative_to(folder.resolve()) else "read-only"
        files.append(SettingsFiles("cursor", [field for field in fields if field["id"] in RULES],
                                   (SettingsScope(f"project:{folder}", "Project", path, access),), document=TomlDocument))
    return files


def settings_rows(home: Path, folder: Path | None) -> list[dict]:
    return [record for files in settings_files(home, folder) for record in files.rows()]


def settings_update(home: Path, folder: Path | None, params: dict) -> dict:
    files = next((found for found in settings_files(home, folder)
                  if any(params.get("target") == f"cursor~{scope.id}" for scope in found.scopes)), None)
    if files is None:
        raise _fail("Choose an editable settings scope.")
    return files.update(params)
