"""What cursor-agent, the program Grok Build was before, keeps in files, read for its pages: plugins, rules, skills,
subagents, hooks and permissions, and its two settings files.

Its ACP has methods for chats only, and its program no command that lists these (Grok Build's has: grok_files.py). Where each kind of file is, is in
pages.json; the documents that say so are named in each page's description (world/homes/cursor/). Links are not followed:
a file that points elsewhere is somebody else's. Nothing here writes, but ``settings_update``.
"""
from __future__ import annotations

import hashlib
import json
import os
from pathlib import Path
import re

import yaml

from fire_engine.acp_pages import row
from fire_engine.desktop_platform import for_system
from fire_engine.settings_files import Document, SettingsFiles, SettingsScope, _fail, fields_of

LIMIT = 512 * 1024
FRONT = re.compile(r"\A\ufeff?---[ \t]*\r?\n(.*?)\r?\n---[ \t]*(?:\r?\n|\Z)", re.S)
#: Folders no skill is kept in, and that can hold very much.
NOT_LOOKED_IN = {"node_modules", ".git"}
PERMISSIONS = ("mcpAllowlist", "terminalAllowlist", "autoRun.allow_instructions", "autoRun.block_instructions")
#: The two lists of permissions a project's own cli.json holds, and nothing else.
RULES = ("permissions.allow", "permissions.deny")
#: The settings page of each program (settings.json); this one's are in its two files.
GROUPS = json.loads(Path(__file__).with_name("settings.json").read_text(encoding="utf-8"))
SETTINGS = GROUPS["cursor-agent"]


def text_of(path: Path) -> str | None:
    try:
        if path.is_symlink() or not path.is_file():
            return None
        with path.open("rb") as file:
            raw = file.read(LIMIT + 1)
        return raw.decode("utf-8") if len(raw) <= LIMIT else None
    except (OSError, ValueError):
        return None


def front(text: str) -> tuple[dict, str]:
    """The fields at the head of a file, and the text under them."""
    found = FRONT.match(text)
    if not found:
        return {}, text
    try:
        fields = yaml.safe_load(found[1])
    except (yaml.YAMLError, RecursionError, ValueError):
        fields = None
    return fields if isinstance(fields, dict) else {}, text[found.end():]


def words(value) -> str:
    return value.strip() if isinstance(value, str) else ""


def under(folder: Path):
    """Every file under a folder, by name; no link is followed, and a folder that is one is not entered."""
    if folder.is_symlink():
        return
    for at, folders, files in os.walk(folder):
        folders[:] = sorted(name for name in folders if name not in NOT_LOOKED_IN)
        for name in sorted(files):
            yield Path(at) / name


def places(spec: dict, home: Path, folder: Path | None):
    """The folders of one kind, the ones that win first: the project's, then the user's."""
    if folder is not None and folder != home:
        yield from (("Project", folder / path) for path in spec.get("project") or ())
    yield from (("User", home / path) for path in spec.get("user") or ())


# ── the lists ──


def plugins(spec, home, folder):
    for origin, root in places(spec, home, folder):
        for entry in sorted(root.iterdir()) if root.is_dir() else ():
            # Cursor follows a link here only to a folder inside this one.
            if not entry.is_dir() or not entry.resolve().is_relative_to(root.resolve()):
                continue
            said = next((text for name in (".cursor-plugin/plugin.json", "plugin.json") if (text := text_of(entry / name))), None)
            fields = {"name": entry.name, "origin": origin}
            try:
                manifest = json.loads(said) if said is not None else None
            except (ValueError, RecursionError):
                manifest = None
            if isinstance(manifest, dict):
                fields.update({key: value for key in ("name", "version", "description") if (value := words(manifest.get(key)))})
            else:
                fields["error"] = "No plugin.json could be read."
            yield row("plugin", str(entry), **fields)


def applies(fields: dict) -> str:
    """How Cursor applies a rule, in the names of its own menu."""
    if fields.get("alwaysApply") is True:
        return "Always Apply"
    if fields.get("globs"):
        return "Apply to Specific Files"
    return "Apply Intelligently" if words(fields.get("description")) else "Apply Manually"


def rules(spec, _home, folder):
    if folder is None:
        return
    for name in spec.get("beside") or ():
        if text_of(folder / name) is not None:
            yield rule_row(folder, folder / name, name, "Always Apply")
    for root in (folder / path for path in spec["project"]):
        for path in under(root):
            if path.suffix == ".mdc" and (text := text_of(path)) is not None:
                yield rule_row(folder, path, path.relative_to(root).as_posix(), applies(front(text)[0]))


def rule_row(folder, path, name, how):
    return row("memorySource", str(path), workspace=f"cursor~{folder}", path=str(path), fileName=name, origin=how, type="memory",
               parent=None)


def skills(spec, home, folder):
    for origin, root in places(spec, home, folder):
        for path in under(root):
            if path.name != "SKILL.md" or (text := text_of(path)) is None:
                continue
            fields, body = front(text)
            yield row("agentSkill", str(path), name=words(fields.get("name")) or path.parent.name,
                      description=words(fields.get("description")), origin=origin, group=origin, path=str(path), builtin=False,
                      content=body.strip())


def subagents(spec, home, folder):
    seen = set()
    for origin, root in places(spec, home, folder):
        for path in sorted(root.glob("*.md")):
            if (text := text_of(path)) is None:
                continue
            fields, _ = front(text)
            name = words(fields.get("name")) or path.stem
            if name not in seen:  # one name, one subagent: the first place wins
                seen.add(name)
                yield row("profile", str(path), agent="cursor", name=name, label=name, description=words(fields.get("description")),
                          origin=origin, group=origin, path=str(path), model=words(fields.get("model")) or "inherit")


READERS = {"plugin": plugins, "memorySource": rules, "agentSkill": skills, "profile": subagents}


def listed(files: dict, kind: str, home: Path, folder: Path | None) -> list[dict]:
    return list(READERS[kind](files[kind], home, folder))


# ── hooks and permissions: shown, never written ──


def config_folder(home: Path) -> Path:
    """Where the command-line agent keeps cli-config.json and permissions.json."""
    if own := os.environ.get("CURSOR_CONFIG_DIR"):
        return Path(own)
    root = os.environ.get("XDG_CONFIG_HOME")
    return Path(root) / "cursor" if root else home / ".cursor"


def shown(kind: str, ident: str, label: str, values: dict) -> dict:
    revision = hashlib.sha256(json.dumps(values, sort_keys=True).encode()).hexdigest()
    return row(kind, ident, label=label, access="read-only", revision=revision, values=values)


def enterprise_hooks() -> Path:
    return Path(for_system(mac="/Library/Application Support/Cursor/hooks.json", windows=r"C:\ProgramData\Cursor\hooks.json",
                           linux="/etc/cursor/hooks.json"))


def hook_rows(home: Path, folder: Path | None) -> list[dict]:
    sources = [("Enterprise", enterprise_hooks())]
    if folder is not None and folder != home:
        sources.append(("Project", folder / ".cursor/hooks.json"))
    sources.append(("User", home / ".cursor/hooks.json"))
    values = {}
    for source, path in sources:
        try:
            events = json.loads(text_of(path) or "{}")["hooks"]
        except (ValueError, KeyError, TypeError, RecursionError):
            continue
        for event, hooks in events.items() if isinstance(events, dict) else ():
            for hook in hooks if isinstance(hooks, list) else ():
                if not isinstance(hook, dict):
                    continue
                kind, command = words(hook.get("type")) or "command", hook.get("command")
                values.setdefault(f"hooks.{event}", {"state": "read-only", "records": []})["records"].append({
                    "source": source, "type": kind, "matcher": words(hook.get("matcher")),
                    **({"mark": command} if kind == "command" and words(command) else {})})
    if not values:
        return []
    count, events = sum(len(reading["records"]) for reading in values.values()), len(values)
    label = f"{count} {'hook' if count == 1 else 'hooks'} on {events} {'event' if events == 1 else 'events'}"
    return [shown("hookScope", "hooks", label, values)]


def permission_rows(home: Path, folder: Path | None) -> list[dict]:
    """permissions.json, the user's and the project's: Cursor adds the lists of the two together."""
    sources = [("user", "User", config_folder(home) / "permissions.json")]
    if folder is not None and folder != home:
        sources.append((f"project:{folder}", "Project", folder / ".cursor/permissions.json"))
    rows = []
    for ident, label, path in sources:
        try:
            document = Document(text_of(path) or "{}", True, trailing_commas=True)
        except (ValueError, RecursionError):
            continue
        values = {}
        for key in PERMISSIONS:
            value = document.lookup(key.split("."))[1]
            if isinstance(value, list) and (said := [item for item in value if words(item)]):
                values[key] = {"state": "read-only", "value": said}
        if values:
            rows.append(shown("permissionScope", f"permissions:{ident}", label, values))
    return rows


# ── the settings of its command-line agent ──


def settings_files(home: Path, folder: Path | None) -> list[SettingsFiles]:
    """The user's cli-config.json, and the cli.json of the project looked at, which holds permissions only."""
    fields = fields_of(SETTINGS)
    files = [SettingsFiles("cursor", fields, (SettingsScope("user", "User", config_folder(home) / "cli-config.json"),))]
    if folder is not None and folder != home:
        path = folder / ".cursor/cli.json"
        # One that points out of the project is another's file: shown, never written.
        access = "editable" if path.resolve().is_relative_to(folder.resolve()) else "read-only"
        files.append(SettingsFiles("cursor", [field for field in fields if field["id"] in RULES],
                                   (SettingsScope(f"project:{folder}", "Project", path, access),)))
    return files


def settings_rows(home: Path, folder: Path | None) -> list[dict]:
    rows = [record for files in settings_files(home, folder) for record in files.rows()]
    for record in rows:
        values = record["fields"]["values"]
        for key in [key for key, reading in values.items() if reading["state"] == "read-only" and "value" not in reading]:
            del values[key]  # one Fire only shows, and Cursor hasn't written
    return rows


def settings_update(home: Path, folder: Path | None, params: dict) -> dict:
    target = params.get("target")
    files = next((found for found in settings_files(home, folder) if any(target == f"cursor~{scope.id}" for scope in found.scopes)), None)
    if files is None:
        raise _fail("Choose an editable settings scope.")
    if target != "cursor~user":
        params = both_lists(files, params)
    return files.update(params)


def both_lists(files: SettingsFiles, params: dict) -> dict:
    """Cursor refuses a project's cli.json that has one of the two lists without the other, and then won't start there. So the
    list that isn't there is written empty beside the one that changes, and one taken away is left empty."""
    arguments = params.get("arguments")
    changes = arguments.get("changes") if isinstance(arguments, dict) else None
    if not isinstance(changes, dict) or not changes or not set(changes) <= set(RULES):
        return params
    stored = files.rows()[0]["fields"]["values"]
    whole = {key: [] if value is None else value for key, value in changes.items()}
    whole.update({key: [] for key in RULES if key not in whole and stored[key]["state"] == "unset"})
    return {**params, "arguments": {**arguments, "changes": whole}}
