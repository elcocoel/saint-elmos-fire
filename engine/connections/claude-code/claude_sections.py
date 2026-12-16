"""Read the native data that backs Claude Code's rail descriptions."""
from __future__ import annotations

import asyncio
from contextlib import suppress
import json
import subprocess
from datetime import datetime, time, timezone

from fire_engine.cli_launch import launch
from fire_engine.mcp_inventory import tool_rows


async def cli_json(program: str, folder, *arguments):
    """Use a documented, noninteractive Claude Code inventory command."""
    argv, env = launch([program, *arguments], app="claude-code")
    child = await asyncio.create_subprocess_exec(
        *argv, env=env, cwd=folder, stdin=asyncio.subprocess.DEVNULL,
        stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.DEVNULL,
    )
    try:
        data, _ = await asyncio.wait_for(child.communicate(), 8)
    finally:
        if child.returncode is None:
            with suppress(ProcessLookupError):
                child.kill()
            await child.wait()
    if child.returncode != 0:
        raise ValueError("Claude Code could not read this inventory.")
    return json.loads(data)


def iso_time(value):
    if type(value) in (int, float) and 0 < value < 253402300800000:
        return datetime.fromtimestamp(value / 1000, timezone.utc).isoformat()


def background_agent_groups(sessions):
    """Group the background rows Claude's agents command reports."""
    groups = {"blocked": [], "working": [], "done": []}
    for session in sessions:
        if not isinstance(session, dict) or session.get("kind") != "background":
            continue
        ident = session.get("id")
        state = session.get("state")
        if not isinstance(ident, str) or state not in ("blocked", "working", "done", "failed", "stopped"):
            continue
        group = "blocked" if state == "blocked" or session.get("status") == "waiting" else (
            "working" if state == "working" else "done")
        title = session.get("title") or session.get("name") or session.get("summary")
        row = {"id": ident, "name": title or "Background session", "status": "blocked" if group == "blocked" else state}
        row.update({key: session[key] for key in ("cwd", "waitingFor") if isinstance(session.get(key), str)})
        if started := iso_time(session.get("startedAt")):
            row["startedAt"] = started
        groups[group].append(row)
    titles = {"blocked": "Needs input", "working": "Working", "done": "Completed"}
    for key, items in groups.items():
        if items:
            yield key, {"title": f"{titles[key]} ({len(items)})", "state": "ready", "status": key, "items": items}


def task_view(chat, tasks):
    rows = [
        {"id": key, "name": task.get("title") or "Background task",
         "status": task.get("outcome") or task.get("state") or "unverifiable",
         **{label: task[field] for label, field in (
             ("summary", "lastMessage"), ("kind", "kind"), ("agent", "agentType"),
             ("tokens", "totalTokens"),
         ) if field in task},
         **{key: stamp for key in ("startedAt", "settledAt") if (stamp := iso_time(task.get(key)))}}
        for key, task in tasks.items()
    ]
    return {"chat": chat, "title": "Background tasks", "state": "ready", "tasks": rows}


def git(folder, *args):
    try:
        result = subprocess.run(["git", "-C", str(folder), "--no-optional-locks", "--literal-pathspecs", *args],
                                capture_output=True, timeout=8)
        return result.stdout if result.returncode == 0 else None
    except (OSError, subprocess.TimeoutExpired):
        return None


def changes(root, name=None):
    pathspec = ["--", name] if name else []
    flags = ["--no-ext-diff", "--no-textconv", "--no-renames"]
    names = git(root, "diff", *flags, "--name-status", "-z", "HEAD", *pathspec)
    stats = git(root, "diff", *flags, "--numstat", "-z", "HEAD", *pathspec)
    untracked = git(root, "ls-files", "--others", "--exclude-standard", "-z", *pathspec)
    if names is None or stats is None or untracked is None:
        return None
    counts = {}
    for item in stats.decode("utf-8", "replace").split("\0"):
        columns = item.split("\t", 2)
        if len(columns) == 3 and columns[0].isdigit() and columns[1].isdigit():
            counts[columns[2]] = {"added": int(columns[0]), "removed": int(columns[1])}
    statuses = {"A": "added", "D": "deleted", "M": "modified", "T": "modified", "U": "conflicted"}
    entries = names.decode("utf-8", "replace").split("\0")
    rows = [{"path": path, "area": "unstaged", "status": statuses.get(status, "modified"), **counts.get(path, {})}
            for status, path in zip(entries[::2], entries[1::2])]
    for path in filter(None, untracked.decode("utf-8", "replace").split("\0")):
        row = {"path": path, "area": "untracked", "status": "untracked"}
        content = read_text(root / path, root, limit=500000)
        if content is not None and "\0" not in content:
            row.update(added=len(content.splitlines()), removed=0)
        rows.append(row)
    return rows


def file_diff(root, name):
    from pathlib import PurePosixPath

    unavailable = {"kind": "unavailable", "originalContent": "", "modifiedContent": ""}
    path = root / name
    if PurePosixPath(name).is_absolute() or not path.resolve().is_relative_to(root.resolve()) or path.is_symlink():
        return unavailable
    entries = changes(root, name)
    row = next((item for item in entries or [] if item["path"] == name), None)
    if row is None or "added" not in row or row["status"] == "conflicted":
        return unavailable
    original = git(root, "cat-file", "blob", f"HEAD:{name}") if row["status"] not in ("added", "untracked") else b""
    try:
        if row["status"] == "deleted":
            modified = b""
        elif not path.is_file():
            return unavailable
        else:
            with path.open("rb") as stream:
                modified = stream.read(500001)
        if original is None or max(len(original), len(modified)) > 500000 or b"\0" in original or b"\0" in modified:
            return unavailable
        return {"kind": "text", "originalContent": original.decode(), "modifiedContent": modified.decode()}
    except (OSError, UnicodeError):
        return unavailable


def journal(path):
    try:
        with path.open(encoding="utf-8", errors="replace") as stream:
            for line in stream:
                try:
                    row = json.loads(line)
                except ValueError:
                    continue
                if isinstance(row, dict):
                    yield row
    except OSError:
        return


def checkpoints(records):
    from transcript import text_of

    prompts, backups = {}, {}
    for record in records:
        if record.get("type") == "file-history-snapshot":
            snapshot = record.get("snapshot") or {}
            if isinstance(snapshot.get("messageId"), str) and isinstance(snapshot.get("trackedFileBackups"), dict):
                backups[snapshot["messageId"]] = list(snapshot["trackedFileBackups"])
        if (record.get("type") != "user" or record.get("isSidechain") or record.get("isMeta")
                or record.get("isCompactSummary") or not isinstance(record.get("uuid"), str)):
            continue
        content = (record.get("message") or {}).get("content")
        prompt = text_of(content).strip()
        if prompt and not prompt.startswith(("<local-command-", "<command-name>", "<task-notification>")):
            prompts[record["uuid"]] = record.get("timestamp"), prompt
    for ident, (at, prompt) in list(prompts.items())[-200:]:
        fields = {"name": prompt.splitlines()[0][:180], "group": "Code and conversation" if ident in backups else "No code restore"}
        if isinstance(at, str):
            fields["timestamp"] = at
        if prompt != fields["name"]:
            fields["prompt"] = prompt
        if backups.get(ident):
            fields["files"] = backups[ident]
            fields["fileList"] = "\n".join(backups[ident])
        yield ident, fields


def read_text(path, root=None, limit=512 * 1024):
    try:
        if path.is_symlink() or (root is not None and not path.resolve().is_relative_to(root.resolve())):
            return
        with path.open("rb") as stream:
            data = stream.read(limit + 1)
        if len(data) <= limit:
            return data.decode()
    except (OSError, ValueError, RuntimeError):
        return


def frontmatter(path, root):
    import re
    import yaml

    data = read_text(path, root)
    match = re.match(r"\A---\s*\n(.*?)\n---[ \t]*(?:\n|\Z)", data or "", re.S)
    if not match:
        return {}, ""
    try:
        meta = yaml.safe_load(match[1])
    except yaml.YAMLError:
        return {}, ""
    return (meta if isinstance(meta, dict) else {}), data[match.end():].strip()


def strings(value):
    if isinstance(value, str):
        return value
    if isinstance(value, list):
        return ", ".join(part for part in value if isinstance(part, str))


def native_agents(config, folder):
    groups = [("Project", folder / ".claude/agents")] if folder else []
    return [*groups, ("User", config / "agents")]


def agent_definitions(config, folder, catalog):
    seen = set()
    for origin, root in native_agents(config, folder):
        for path in sorted(root.rglob("*.md")):
            meta, prompt = frontmatter(path, root)
            name, description = meta.get("name"), meta.get("description")
            if not isinstance(name, str) or not name or name in seen or not isinstance(description, str):
                continue
            seen.add(name)
            values = {"name": name, "description": description, "group": origin, "origin": origin,
                      "path": str(path), "prompt": prompt, "defaults": {}}
            if isinstance(meta.get("model"), str):
                values["defaults"]["model"] = meta["model"]
            for native, field in (("tools", "tools"), ("disallowedTools", "disallowedTools"), ("permissionMode", "permissionMode"),
                                  ("skills", "skills"), ("memory", "memory"), ("isolation", "isolation"), ("effort", "effort")):
                if value := strings(meta.get(native)):
                    values[field] = value
            if type(meta.get("background")) is bool:
                values["background"] = str(meta["background"]).lower()
            yield name, values
    for row in catalog.get("agents") or []:
        if row["name"] not in seen:
            yield row["name"], {"name": row["name"], "description": row.get("description") or "",
                                "group": "Session", "origin": "Session", "defaults": {"model": row.get("model")}}


def skill_definitions(config, folder, catalog):
    seen = set()
    sources = [("User", config)]
    if folder:
        sources.append(("Project", folder / ".claude"))
    for origin, root in sources:
        paths = sorted((root / "skills").glob("*/SKILL.md"))
        paths.extend(sorted((root / "commands").rglob("*.md")))
        for path in paths:
            meta, _ = frontmatter(path, root)
            if path.name == "SKILL.md":
                name = meta.get("name") or path.parent.name
            else:
                parts = path.relative_to(root / "commands").with_suffix("").parts
                name = ":".join(parts)
            if not isinstance(name, str) or not name or name in seen or path.is_symlink():
                continue
            seen.add(name)
            yield name, {"name": f"/{name}", "description": strings(meta.get("description")) or "",
                         "origin": origin, "group": origin, "path": str(path), "builtin": False,
                         "argumentHint": strings(meta.get("argument-hint")) or ""}
    commands = {row["name"].lstrip("/"): row for row in catalog.get("commands") or []}
    for name in catalog.get("skills") or []:
        name = name.lstrip("/")
        if name and name not in seen:
            command = commands.get(name, {})
            yield name, {"name": f"/{name}", "description": command.get("description") or "",
                         "origin": "Session", "group": "Session", "path": "", "builtin": command.get("builtin") is True,
                         "argumentHint": command.get("argumentHint") or ""}


def memory_files(config, folder, root):
    import re

    if (config / "CLAUDE.md").is_file() and not (config / "CLAUDE.md").is_symlink():
        yield config / "CLAUDE.md", "User instructions"
    ancestors = [*folder.parents, folder]
    ancestors = sorted(set(ancestors), key=lambda path: len(path.parts))
    for directory in ancestors:
        for name, scope in (("CLAUDE.md", "Project instructions"), (".claude/CLAUDE.md", "Project instructions"),
                            ("CLAUDE.local.md", "Local instructions")):
            path = directory / name
            if path.is_file() and not path.is_symlink() and path.resolve().is_relative_to(directory.resolve()):
                yield path, scope
        rules = directory / ".claude/rules"
        for path in sorted(rules.rglob("*.md")):
            if path.is_file() and not path.is_symlink() and path.resolve().is_relative_to(rules):
                yield path, "Project rules"
    project_key = re.sub(r"[^A-Za-z0-9]", "-", str(root))
    auto = config / "projects" / project_key / "memory"
    for path in sorted(auto.rglob("*.md"), key=lambda path: (path.name != "MEMORY.md", str(path))):
        if path.is_file() and not path.is_symlink() and path.resolve().is_relative_to(auto):
            yield path, "Auto memory"


def read_object(path, root=None):
    try:
        data = json.loads(read_text(path, root) or "{}")
    except ValueError:
        return {}
    return data if isinstance(data, dict) else {}


SETTINGS_FIELDS = (
    "autoCompactEnabled", "idleCompaction", "autoContinueAtUsageLimit", "switchModelsOnFlag",
    "showTips", "prefersReducedMotion", "alwaysThinkingEnabled", "showSessionRecap",
    "fileCheckpointingEnabled", "dynamicWorkflows", "ultracode", "workflowSize",
    "verbose", "terminalProgressBarEnabled", "showTurnDuration", "timeFormat",
    "permissions.defaultMode", "worktree.baseRef", "autoModeInPlan", "respectGitignore",
    "skipCopyPicker", "copyOnSelect", "autoScrollEnabled", "openAgentsViewByDefault", "leftArrowOpensAgents",
    "autoUpdatesChannel", "theme", "preferredNotifChannel", "outputStyle", "language", "editorMode",
    "askUserQuestionTimeout", "showLastResponseInExternalEditor", "showPRStatusFooter", "model", "effortLevel",
    "autoConnectIde", "chromeEnabled", "dialogExpiry", "crossSessionInbound", "autoMemoryEnabled",
    "permissions.allow", "permissions.deny", "permissions.ask", "permissions.additionalDirectories",
)


def settings_sources(config, folder):
    yield "user", "User settings", config / "settings.json", config
    if folder:
        for key, label, name in (("project", "Shared project settings", "settings.json"),
                                 ("local", "Project local settings", "settings.local.json")):
            yield key, label, folder / ".claude" / name, folder


HOOK_SOURCES = {"userSettings": "User", "projectSettings": "Project", "localSettings": "Local"}


def file_hook_rows(settings):
    for key, payload in settings.items():
        hooks = payload.get("hooks")
        for event, matchers in hooks.items() if isinstance(hooks, dict) else ():
            for matcher in matchers if isinstance(matchers, list) else ():
                if not isinstance(matcher, dict) or not isinstance(matcher.get("hooks"), list):
                    continue
                for hook in matcher["hooks"]:
                    if isinstance(hook, dict) and isinstance(hook.get("type"), str):
                        yield {"event": event, "source": f"{key}Settings", "matcher": matcher.get("matcher"),
                               "type": hook["type"], "commandText": hook.get("command")}


def hook_scope(config, folder, runtime=None):
    hooks = (runtime or {}).get("hooks")
    if not isinstance(hooks, list):
        settings = {key: read_object(path, root) for key, _, path, root in settings_sources(config, folder)}
        hooks = file_hook_rows(settings)
    values = {}
    for hook in hooks:
        event = hook.get("event") if isinstance(hook, dict) else None
        if not isinstance(event, str) or not event:
            continue
        kind = hook.get("type")
        origin = hook.get("source")
        source = HOOK_SOURCES.get(origin, hook.get("sourceLabel")) if isinstance(origin, str) else hook.get("sourceLabel")
        if not isinstance(kind, str) or not isinstance(source, str):
            continue
        matcher = hook.get("matcher")
        command = hook.get("commandText") if kind == "command" else None
        records = values.setdefault(f"hooks.{event}", {"state": "read-only", "records": []})["records"]
        records.append({"source": source, "type": kind, "matcher": matcher if isinstance(matcher, str) else "",
                        **({"mark": command} if isinstance(command, str) and command else {})})
    events = len(values)
    count = sum(len(reading["records"]) for reading in values.values())
    label = f"{count} {'hook' if count == 1 else 'hooks'} on {events} {'event' if events == 1 else 'events'}"
    return {**settings_scope(label, values), "values": values}


def settings_values(data):
    values = {}
    for key in SETTINGS_FIELDS:
        value = data
        for part in key.split("."):
            value = value.get(part) if isinstance(value, dict) else None
        if type(value) in (str, bool, int):
            values[key] = value
        elif isinstance(value, list):
            values[key] = [item for item in value if isinstance(item, str)][:100]
    return values


def settings_scope(label, values):
    import hashlib

    revision = hashlib.sha256(json.dumps(values, sort_keys=True).encode()).hexdigest()
    return {"label": label, "access": "read-only", "revision": revision,
            "values": {key: {"state": "read-only", "value": value} for key, value in values.items()}}


# Defaults observed in the 2.1.319 native Config inventory. Platform-dependent rows come from the
# saved file or the running Claude process; the file-only snapshot does not claim managed settings.
LOCAL_DEFAULTS = {
    "autoCompactEnabled": True, "idleCompaction": True, "autoContinueAtUsageLimit": True,
    "switchModelsOnFlag": True, "showTips": True, "prefersReducedMotion": False, "showSessionRecap": True,
    "fileCheckpointingEnabled": True, "verbose": False, "terminalProgressBarEnabled": True,
    "showTurnDuration": True, "timeFormat": "auto", "respectGitignore": True, "skipCopyPicker": False,
    "copyOnSelect": True, "autoScrollEnabled": True, "openAgentsViewByDefault": False,
    "leftArrowOpensAgents": True, "preferredNotifChannel": "auto", "outputStyle": "default",
    "editorMode": "normal", "askUserQuestionTimeout": "never", "showLastResponseInExternalEditor": False,
    "showPRStatusFooter": True, "autoConnectIde": False, "chromeEnabled": False, "autoMemoryEnabled": True,
}


def settings_scopes(config, folder, runtime=None):
    scopes = []
    local = {key: {"state": "set", "value": value} for key, value in LOCAL_DEFAULTS.items()}
    for key, label, path, root in settings_sources(config, folder):
        if not path.is_file() and key != "user":
            continue
        data = read_object(path, root)
        if key == "user":
            data = {**read_object(config / ".claude.json", config), **data}
        values = settings_values(data)
        scopes.append((key, settings_scope(label, {"sourceFile": str(path), **values})))
        local.update({field: {"state": "set", "value": value, "source": label} for field, value in values.items()})

    runtime = runtime or {}
    active = settings_values(runtime.get("effective") or {})
    applied = runtime.get("applied") or {}
    if isinstance(applied, dict):
        for setting, key in (("model", "model"), ("effortLevel", "effort")):
            if isinstance(applied.get(key), str):
                active[setting] = applied[key]
    for field, value in active.items():
        if local.get(field, {}).get("value") != value:
            local[field] = {"state": "set", "value": value, "source": "Running session"}
    snapshot = settings_scope("Local settings", {field: row["value"] for field, row in local.items()})
    yield "local-settings", {**snapshot, "values": local}
    yield from scopes


def mcp_servers(config, folder, observed):
    user = read_object(config / ".claude.json", config)
    projects = user.get("projects")
    local = projects.get(str(folder), {}) if folder and isinstance(projects, dict) else {}
    local = local if isinstance(local, dict) else {}
    sources = [("User", user)]
    if folder:
        sources.extend([("Project", read_object(folder / ".mcp.json", folder)), ("Local", local)])
    rows = {}
    for origin, payload in sources:
        definitions = payload.get("mcpServers")
        for name, server in definitions.items() if isinstance(definitions, dict) else ():
            if not isinstance(server, dict):
                continue
            protocol = server.get("type", "stdio")
            transport = {"stdio": "Stdio", "http": "HTTP", "sse": "SSE"}.get(protocol, "Unknown") if isinstance(protocol, str) else "Unknown"
            status = "Configured"
            if origin == "Project":
                if name in (local.get("disabledMcpjsonServers") or []):
                    status = "Disabled"
                elif name not in (local.get("enabledMcpjsonServers") or []):
                    status = "Pending approval"
            rows[name] = {"name": name, "origin": origin, "transport": transport, "status": status}

    origins = {"user": "User", "local": "Local", "project": "Project", "managed": "Managed",
               "enterprise": "Managed", "plugin": "Plugin", "dynamic": "Session", "sdk": "SDK", "claudeai": "Claude.ai"}
    labels = {"connected": "Connected", "failed": "Failed", "pending": "Pending", "disabled": "Disabled", "needs-auth": "Needs authentication"}
    for server in observed:
        name = server.get("name") if isinstance(server, dict) else None
        if not isinstance(name, str) or not name:
            continue
        row = rows.setdefault(name, {"name": name, "origin": "Session", "transport": "Unknown", "status": "Configured"})
        row["origin"] = origins.get(server.get("source") or server.get("scope"), row["origin"])
        row["status"] = labels.get(server.get("status"), row["status"])
        info = server.get("serverInfo")
        if isinstance(info, dict) and isinstance(info.get("version"), str):
            row["version"] = info["version"]
        tools = server.get("tools")
        if isinstance(tools, list):
            row["tools"] = "\n".join(tool["name"] for tool in tools[:200]
                                     if isinstance(tool, dict) and isinstance(tool.get("name"), str))
            row["toolDefinitions"] = tool_rows(tools[:200], enabled=row["status"] != "Disabled")
            row["toolInventory"] = "listed" if row["status"] == "Connected" and len(tools) <= 200 else "partial"
    yield from rows.items()


def plugin_rows(payload, markets):
    available = {row["pluginId"]: row for row in payload.get("available", [])
                 if isinstance(row, dict) and isinstance(row.get("pluginId"), str)}
    for ident, row in available.items():
        name = row.get("name")
        if isinstance(name, str):
            yield f"discover:{ident}", {"name": name, "group": "Discover", "marketplace": str(row.get("marketplaceName") or ""),
                                       **{key: row[key] for key in ("description", "version") if isinstance(row.get(key), str)},
                                       **({"installCount": row["installCount"]}
                                          if type(row.get("installCount")) is int and row["installCount"] >= 0 else {})}
    for row in payload.get("installed", []):
        if not isinstance(row, dict) or not isinstance(row.get("id"), str):
            continue
        ident = row["id"]
        name, _, marketplace = ident.partition("@")
        scope = row.get("scope")
        description = available.get(ident, {}).get("description")
        enabled = row.get("enabled")
        values = {"name": name, "marketplace": marketplace, "group": "Installed",
                  "status": "Enabled" if enabled is True else "Disabled" if enabled is False else "Installed"}
        if isinstance(scope, str):
            values["installScope"] = scope
        if type(enabled) is bool:
            values["enabled"] = enabled
        if scope == "user" and type(enabled) is bool:
            values["userToggle"] = True
        if isinstance(description, str):
            values["description"] = description
        values.update({key: row[key] for key in ("version", "installedAt", "lastUpdated") if isinstance(row.get(key), str)})
        yield f"installed:{scope}:{ident}", values
    for row in markets if isinstance(markets, list) else []:
        if isinstance(row, dict) and isinstance(row.get("name"), str):
            name = row["name"]
            source = row.get("source")
            yield f"marketplace:{name}", {"name": name, "group": "Marketplaces",
                                         **({"marketSource": source} if isinstance(source, str) else {})}


TOKEN_FIELDS = (
    ("inputTokens", "input_tokens", "Input tokens"),
    ("outputTokens", "output_tokens", "Output tokens"),
    ("cacheReadInputTokens", "cache_read_input_tokens", "Cache read tokens"),
    ("cacheCreationInputTokens", "cache_creation_input_tokens", "Cache creation tokens"),
)


def usage_rows(chat, records, live, windows):
    from math import isfinite

    def metric(key, name, value, **extra):
        if type(value) in (float, int) and isfinite(value) and value >= 0:
            return {"id": key, "name": name, "value": value, **extra}

    def group(title, metrics, category, machine=False):
        return {"chat": chat, "title": title, "state": "ready", "category": category,
                "machineTitle": machine, "metrics": [item for item in metrics if item is not None]}

    messages = {}
    for row in records:
        if row.get("type") != "assistant" or row.get("isSidechain"):
            continue
        message = row.get("message")
        if isinstance(message, dict) and isinstance(message.get("id"), str) and isinstance(message.get("usage"), dict):
            messages[message["id"]] = message
    history = {}
    for message in messages.values():
        model = message.get("model")
        if not isinstance(model, str) or model.startswith("<"):
            continue
        totals = history.setdefault(model, {})
        for key, native, _ in TOKEN_FIELDS:
            value = message["usage"].get(native)
            if type(value) is int and value >= 0:
                totals[key] = totals.get(key, 0) + value

    reported = live.get("model_usage") or live.get("modelUsage") or {}
    models = history if not reported else reported
    totals = {}
    for model in models.values():
        if not isinstance(model, dict):
            continue
        for key, _, _ in TOKEN_FIELDS:
            value = model.get(key)
            if type(value) is int and value >= 0:
                totals[key] = totals.get(key, 0) + value
    cost = live.get("total_cost_usd", live.get("totalCostUsd"))
    summaries = [metric("cost", "Total cost", cost, unit="USD"),
                 metric("apiDuration", "Total duration (API)", live.get("total_api_duration_ms"), unit="ms"),
                 metric("duration", "Total duration (wall)", live.get("total_duration_ms"), unit="ms"),
                 metric("added", "Lines added", live.get("total_lines_added")),
                 metric("removed", "Lines removed", live.get("total_lines_removed"))]
    summaries.extend(metric(key, label, totals.get(key)) for key, _, label in TOKEN_FIELDS)
    if any(summaries):
        yield "session", group("Current session", summaries, "Session usage")
    for name, model in models.items():
        if isinstance(model, dict):
            metrics = [metric(key, label, model.get(key)) for key, _, label in TOKEN_FIELDS]
            if any(metrics):
                yield f"model:{name}", group(name, metrics, "Model usage", True)
    for key, label in (("five_hour", "Current session"), ("seven_day", "Current week (all models)"),
                       ("seven_day_sonnet", "Current week (Sonnet only)"), ("seven_day_opus", "Current week (Opus only)")):
        window = windows.get(key)
        if not isinstance(window, dict):
            continue
        reset = window.get("resets_at") or iso_time(window.get("resetsAt"))
        percentage = metric("used", "Used", window.get("utilization", window.get("usedPercent")), unit="%", resets=reset)
        if percentage:
            yield key, group(label, [percentage], "Plan usage")


def scheduled_tasks(folder):
    store = read_object(folder / ".claude/scheduled_tasks.json", folder)
    tasks = store.get("tasks")
    for task in tasks if isinstance(tasks, list) else ():
        if not isinstance(task, dict):
            continue
        ident, cron, prompt = (task.get(key) for key in ("id", "cron", "prompt"))
        if not all(isinstance(value, str) and value.strip() for value in (ident, cron, prompt)):
            continue
        values = {"name": prompt.splitlines()[0][:180], "schedule": cron, "providerId": ident,
                  "scheduleLabel": "Recurring" if task.get("recurring") is True else "One-shot",
                  "state": "Saved in project"}
        parts = cron.split()
        if len(parts) == 5 and parts[2:] == ["*", "*", "*"] and all(part.isascii() and part.isdigit() for part in parts[:2]):
            minute, hour = map(int, parts[:2])
            if 0 <= minute < 60 and 0 <= hour < 24:
                values["scheduleDescription"] = f"Every day at {time(hour, minute).strftime('%I:%M %p').lstrip('0')}"
        if prompt != values["name"]:
            values["prompt"] = prompt
        if type(task.get("createdAt")) is int:
            values["createdAt"] = task["createdAt"]
        yield ident, values
