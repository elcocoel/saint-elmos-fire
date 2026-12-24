"""Project OpenCode V2 HTTP records onto Fire's existing world families."""
from __future__ import annotations

from datetime import datetime, timezone
from hashlib import sha256
import json
from pathlib import Path, PurePosixPath
import re
from time import time_ns

from saint_elmo_kit import usage as shape


def row(kind, ident, /, **fields):
    return {"kind": kind, "id": ident, "fields": fields}


TERMINAL_ID = re.compile(r"pty_persistent_[1-9][0-9]{0,15}")


def terminal_rows(terminals, session, chat, lease):
    for terminal in terminals:
        native_id, state = terminal.get("id"), terminal.get("status")
        if (terminal.get("sessionID") != session or not isinstance(native_id, str)
                or not TERMINAL_ID.fullmatch(native_id) or state not in ("running", "exited")):
            continue
        handle = f"opencode~{lease}:{native_id}"
        yield row("terminal", handle, handle=handle, ptyId=native_id, incarnation=lease,
                  title=terminal["title"], chat=chat, nativeSessionId=session, state=state,
                  connected=state == "running", writable=state == "running",
                  cwd=terminal["cwd"], command=terminal["command"], args=terminal["args"],
                  pid=terminal["pid"], size=terminal["size"],
                  **({"exitCode": terminal["exitCode"]} if "exitCode" in terminal else {}))


def path(value):
    return Path(value) if isinstance(value, str) and Path(value).is_absolute() else None


def iso(value):
    if type(value) is int:
        return datetime.fromtimestamp(value / 1000, timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")
    return None


def model_ref(value):
    if isinstance(value, dict) and isinstance(value.get("providerID"), str):
        model = value.get("modelID") or value.get("model") or value.get("id")
        if isinstance(model, str):
            return f"{value['providerID']}/{model}"
    return None


def workspace_rows(projects, sessions, worktrees):
    project_rows, workspace_rows, by_native_id = {}, {}, {}

    def project(folder, record=None):
        ident = f"opencode~{folder.as_uri()}"
        if ident in project_rows:
            return ident
        attrs = {"name": folder.name or str(folder), "path": str(folder), "kind": "folder"}
        if record:
            attrs["name"] = record.get("name") or attrs["name"]
            attrs["kind"] = "git" if record.get("vcs") == "git" else "folder"
            attrs["raw"] = {"projectId": record["id"]}
        project_rows[ident] = row("project", ident, **attrs)
        return ident

    def workspace(folder, project_id, kind, **fields):
        if fields.get("branch") is None:
            fields.pop("branch", None)
        ident = f"opencode~{folder}"
        workspace_rows.setdefault(ident, row("workspace", ident, name=folder.name or str(folder), path=str(folder),
                                             kind=kind, project=project_id, parent=None, flags={}, **fields))

    for item in projects:
        folder = path(item.get("canonical"))
        ident = item.get("id")
        if folder is None or not isinstance(ident, str) or ident == "global":
            continue
        project_id = by_native_id[ident] = project(folder, item)
        entries = worktrees.get(ident, ())
        root = next((entry for entry in entries if entry.get("directory") == str(folder)), {})
        workspace(folder, project_id, "cwd", checkoutKind="base", branch=root.get("branch"))
        for entry in entries:
            checkout = path(entry.get("directory"))
            if checkout and checkout != folder:
                workspace(checkout, project_id, "worktree", checkoutKind="worktree", branch=entry.get("branch"))
    for session in sessions:
        folder = path((session.get("location") or {}).get("directory"))
        if folder is not None:
            project_id = by_native_id.get(session.get("projectID")) or project(folder)
            workspace(folder, project_id, "cwd")
    return [*project_rows.values(), *workspace_rows.values()]


def child_rows(parent_id, sessions, hosted):
    children = {}
    for session in sessions:
        sid = session.get("id")
        if not isinstance(sid, str) or session.get("parentID") != parent_id:
            continue
        times = session.get("time") or {}
        busy, idle = times.get("busy"), times.get("idle")
        outcome = session.get("outcome")
        if type(busy) in (int, float) and (idle is None or busy > idle):
            child = {"kind": "agent", "state": "working", "membership": "live", "startedAt": busy}
        elif outcome in {"succeeded", "failed", "interrupted"}:
            child = {"kind": "agent", "state": "done", "membership": "settled", "outcome": outcome}
            if type(idle) in (int, float):
                child["settledAt"] = idle
        else:
            child = {"kind": "agent", "state": "unverifiable"}
        if sid in hosted:
            child["chat"] = hosted[sid]
        if isinstance(session.get("title"), str):
            child["title"] = session["title"]
        if model := model_ref(session.get("model")):
            child["model"] = model
        children[sid] = child
    return children


_FALLBACK_TITLE = re.compile(r"(New session|Child session) - \d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z")


def vault_rows(sessions, hosted):
    def updated(session):
        stamp = (session.get("time") or {}).get("updated")
        return stamp if type(stamp) is int else 0

    for session in sorted(sessions, key=updated, reverse=True):
        sid = session.get("id")
        if not isinstance(sid, str):
            continue
        times = session.get("time") or {}
        created, updated = times.get("created"), times.get("updated")
        folder = path((session.get("location") or {}).get("directory"))
        tokens = session.get("tokens") or {}
        counts = [tokens.get(key) for key in ("input", "output", "reasoning")]
        title = session.get("title")
        fallback = _FALLBACK_TITLE.fullmatch(title) if isinstance(title, str) else None
        if fallback:
            title = fallback[1]
        elif not title:
            title = "Child session" if session.get("parentID") else "New session"
        yield row("vaultRecord", sid, agent="opencode", nativeId=sid, title=title,
                  titleKind="fallback" if fallback or not session.get("title") else "named",
                  cwd=str(folder) if folder else None, workspace=f"opencode~{folder}" if folder else None,
                  sessionType="child" if session.get("parentID") else "archived" if times.get("archived") is not None else "session",
                  model=model_ref(session.get("model")),
                  createdAt=iso(created),
                  lastActiveAt=updated if type(updated) is int else None,
                  totalTokens=sum(counts) if all(type(n) is int for n in counts) else None, chat=hosted.get(sid),
                  raw={"projectId": session.get("projectID"), "parentId": session.get("parentID"),
                       "archivedAt": times.get("archived"), "tokens": tokens, "cost": session.get("cost")})


def profile_rows(agents):
    for agent in agents:
        if not isinstance(agent.get("id"), str) or agent.get("hidden") is True:
            continue
        defaults = {"mode": agent["mode"]} if isinstance(agent.get("mode"), str) else {}
        model = model_ref(agent.get("model"))
        if model:
            defaults["model"] = model
        name = agent["id"]
        details = {key: agent[key] for key in ("description", "steps") if key in agent}
        group = {"primary": "Primary", "subagent": "Subagents", "all": "All"}.get(defaults.get("mode"), "")
        yield row("profile", name, label=name, name=agent.get("name") or name, agent="opencode",
                  defaults=defaults, group=group, **({"model": model} if model else {}), **details)


def plugin_rows(plugins):
    for plugin in sorted(plugins, key=lambda item: str(item.get("id", "")).casefold()):
        ident = plugin.get("id")
        if not isinstance(ident, str):
            continue
        source = plugin.get("source") or {}
        state = plugin.get("state") or {}
        kind = source.get("type") or ""
        if kind == "builtin":
            continue  # OpenCode's own parts, not plugins the user added
        version = source.get("version") or ("local" if kind == "local" else None)
        origin = source.get("target") or source.get("path") or kind
        yield row("plugin", ident, pluginKey=ident, name=ident, origin=origin, bundled=False, group="Installed",
                  status={"active": "Active", "failed": "Failed"}.get(state.get("status"), "Unknown"),
                  types=[key for key in ("server", "tui", "rpc", "gui") if (plugin.get("features") or {}).get(key)],
                  **({"version": version} if version else {}), **({"error": state["error"]} if state.get("error") else {}))


def skills_rows(skills):
    entries = [{"name": skill["name"], "installed": True} for skill in skills if isinstance(skill.get("name"), str)]
    if entries:
        yield row("skillCatalog", "effective", skills=entries, sources=[], scannedAt=time_ns() // 1_000_000)


def settings_rows(entries):
    # Config layers may include provider keys, arbitrary environment values and plugin options.
    for i, entry in enumerate(entries):
        info = entry.get("info") or {}
        values = {key: info[key] for key in ("update", "default_agent") if isinstance(info.get(key), str)}
        if model := model_ref(info.get("model")):
            values["model"] = model
        if values:
            yield row("appSettings", f"layer-{i}", scope="host", values=values)


def settings_scope(kind, ident, label, values):
    readings = {key: {"state": "read-only", "value": value} for key, value in values.items()}
    rev = sha256(json.dumps(readings, sort_keys=True).encode()).hexdigest()
    return row(kind, ident, label=label, access="read-only", revision=rev, values=readings)


CONFIG_FIELDS = {
    "shell": "shell", "default_agent": "defaultAgent", "update": "update", "share": "share",
    "timezone": "timezone", "username": "username", "instructions": "instructions",
    "snapshots": "snapshots",
}


def config_readings(entries):
    """What OpenCode read, a layer at a time in its order: ``(file or None, {setting: value})``, only the named settings."""
    for entry in entries:
        if entry.get("type") != "document":
            continue
        info = entry.get("info") or {}
        values = {}
        for key, field in CONFIG_FIELDS.items():
            value = info.get(key)
            if isinstance(value, (bool, str)) or key == "instructions" and isinstance(value, list) and all(
                    isinstance(item, str) for item in value):
                values[field] = value[:100] if isinstance(value, list) else value
        if model := model_ref(info.get("model")):
            values["model"] = model
        for key in ("skills", "commands", "mcp", "providers"):
            registry = info.get(key)
            if key == "mcp" and isinstance(registry, dict):
                registry = registry.get("servers")
            if isinstance(registry, dict):
                values[key] = list(registry)[:100]
        yield path(entry.get("path")), values


def permission_scopes(entries, saved):
    def rule(item, with_effect=False):
        if not isinstance(item, dict):
            return None
        action, resource = item.get("action"), item.get("resource")
        if not isinstance(action, str) or not isinstance(resource, str):
            return None
        effect = item.get("effect")
        if with_effect and effect not in ("ask", "allow", "deny"):
            return None
        return f"{action} {resource}" + (f" → {effect}" if with_effect else "")

    values = {"rules": [text for entry in entries for item in (entry.get("info") or {}).get("permissions", [])
                        if (text := rule(item, True))][:100]}
    if saved is not None:
        values["saved"] = [text for item in saved if (text := rule(item))][:100]
    yield settings_scope("permissionScope", "opencode:permissions", "Permissions", values)


def skill_details(skills):
    for item in skills:
        ident, name = item.get("id"), item.get("name")
        if not isinstance(ident, str) or not isinstance(name, str):
            continue
        source = item.get("path") or ""
        bundled = source.startswith("skill://")
        origin = "Built-in" if bundled else "Discovered"
        yield row("agentSkill", ident, name=name, path=source, builtin=bundled, origin=origin, group=origin,
                  description=item.get("description") or "", content=item.get("content") or "",
                  **({"autoinvoke": item["autoinvoke"]} if type(item.get("autoinvoke")) is bool else {}))


# Default palette labels and bindings from OpenCode V2's TUI. Session visibility,
# remapped keys and plugin-contributed palette entries belong to the native UI.
PALETTE = (
    ("Suggested", "Switch session", "ctrl+x l"),
    ("Suggested", "New session", "ctrl+x n"),
    ("Suggested", "Switch model", "ctrl+x m"),
    ("Suggested", "Connect an integration", None),
    ("Suggested", "Open settings", None),
    ("Prompt", "Queue prompt", "ctrl+x enter"),
    ("Prompt", "Skills", None),
    ("Session", "Open editor", "ctrl+x e"),
    ("Session", "Manage workspaces", None),
    ("Session", "Ask a side question", None),
    ("Session", "Rename session", "ctrl+r"),
    ("Session", "Jump to message", "ctrl+x g"),
    ("Session", "Fork session", None),
    ("Session", "Compact session", "ctrl+x c"),
    ("Session", "Undo previous message", "ctrl+x u"),
)


def command_rows(commands):
    for group, label, shortcut in PALETTE:
        yield row("nativeCommand", f"palette:{label}", name=label, description="", group=group,
                  **({"shortcut": shortcut} if shortcut else {}))
    for command in commands:
        if name := command.get("name"):
            yield row("nativeCommand", name, name="/" + name, description=command.get("description") or "",
                      group="Slash commands")


def mcp_rows(servers):
    statuses = {"connected": "Connected", "pending": "Connecting…", "disabled": "Disabled",
                "failed": "Failed", "needs_auth": "Sign in required"}
    for server in sorted(servers, key=lambda item: str(item.get("name", "")).casefold()):
        name = server.get("name")
        if not isinstance(name, str):
            continue
        status = server.get("status") or {}
        details = {field: value for field, value in (("error", status.get("error")),
                   ("title", server.get("title")), ("integration", server.get("integrationID")))
                   if isinstance(value, str)}
        yield row("mcpServer", name, name=name, origin="", transport="",
                  status=statuses.get(status.get("status"), "Unknown"), **details)


INTEGRATION_PRIORITY = {key: index for index, key in enumerate(
    ("opencode", "opencode-go", "openai", "github-copilot", "anthropic", "google"))}
METHODS = {"key": "API key", "oauth": "OAuth", "external": "External", "command": "Command", "env": "Environment"}


def integration_rows(integrations):
    entries = (item for item in integrations if isinstance(item.get("id"), str)
               and isinstance(item.get("name"), str) and (item.get("metadata") or {}).get("source") != "mcp")
    for item in sorted(entries, key=lambda item: (INTEGRATION_PRIORITY.get(item["id"], 99), item["name"].casefold(), item["id"])):
        ident = item["id"]
        connections = item.get("connections") or []
        auth = any((connection.get("status") or {}).get("status") == "needs_auth" for connection in connections)
        method_types = [method.get("type") for method in item.get("methods") or []]
        status = "Sign in required" if auth else "Connected" if connections else "Available"
        group = "Popular" if ident in INTEGRATION_PRIORITY else "Services"
        yield row("serviceIntegration", ident, name=item["name"], group=group, status=status,
                  methods=", ".join(dict.fromkeys(METHODS[method] for method in method_types if method in METHODS)),
                  connectionCount=len(connections),
                  description="Environment only" if method_types and set(method_types) == {"env"} else "")


def relative_path(value):
    if not isinstance(value, str) or not value or chr(0) in value or "\\" in value:
        return None
    candidate = PurePosixPath(value)
    return candidate if not candidate.is_absolute() and candidate.parts and ".." not in candidate.parts else None


def file_rows(entries, workspace, statuses=()):
    changes = {}
    for item in statuses:
        candidate = relative_path(item.get("file"))
        status = item.get("status")
        plus, minus = item.get("additions"), item.get("deletions")
        if candidate and status in ("added", "deleted", "modified") and type(plus) is int and type(minus) is int:
            changes[candidate] = f"{status.title()} · +{plus} −{minus}"
    paths = {}
    for item in entries:
        candidate = relative_path(item.get("path"))
        kind = item.get("type")
        if candidate is None or kind not in ("file", "directory"):
            continue
        paths[candidate] = kind
        for parent in candidate.parents:
            if parent.parts:
                paths.setdefault(parent, "directory")
    for candidate, kind in sorted(paths.items(), key=lambda pair: (pair[1] != "directory", str(pair[0]).casefold())):
        yield row("file", str(candidate), basename=candidate.name, relativePath=str(candidate), workspace=workspace,
                  parent=str(candidate.parent) if candidate.parent.parts else None, entryType=kind,
                  **({"change": changes[candidate]} if candidate in changes else {}))


def tokens(item):
    """OpenCode counts the cache beside the input and the reasoning beside the output."""
    cache = item.get("cache") or {}
    return shape.tokens(input=item.get("input"), output=item.get("output"), reasoning=item.get("reasoning"),
                        cache_read=cache.get("read"), cache_write=cache.get("write"), reasoning_in_output=False)


def usage_rows(stats):
    domain = stats.get("range") or {}
    start, end = domain.get("from"), domain.get("to")
    dates = {}
    if type(start) is int and type(end) is int and start < end:
        first, last = iso(start), iso(end - 1)
        if first and last:
            dates = {"startDate": first[:10], "endDate": last[:10]}
    activity = [{"date": day["date"], "count": day["steps"]} for day in stats.get("activity", [])[-366:]
                if isinstance(day.get("date"), str) and type(day.get("steps")) is int and day["steps"] >= 0]
    counted = tokens(stats.get("tokens") or {})
    parts = [metric for metric in counted if metric["id"] != "tokens"]
    reports = [("overview", shape.report("Overview", [
        *(metric for metric in counted if metric["id"] == "tokens"),
        *shape.metrics(streak=stats.get("streak"), activeDays=stats.get("activeDays"), sessions=stats.get("sessions"))],
        activity=activity, activityUnit="steps", **dates))]
    for detail in stats.get("models", []):
        if ident := model_ref(detail.get("model")):
            reports.append((f"model:{ident}", shape.report(ident, [
                *tokens(detail.get("tokens") or {}), *shape.metrics(steps=detail.get("steps"), cost=detail.get("cost"))],
                category="Models", machineTitle=True)))
    reports.append(("totals", shape.report("Totals", [*parts, *shape.metrics(
        **{key: stats.get(key) for key in ("subagents", "prompts", "steps", "cost")})])))
    for tool in (stats.get("tools") or {}).get("usage", []):
        if ident := tool.get("name"):
            reports.append((f"tool:{ident}", shape.report(ident, shape.metrics(
                toolCalls=tool.get("calls"), toolsSucceeded=tool.get("succeeded"), toolsFailed=tool.get("failed"),
                toolsUnfinished=tool.get("unfinished"), medianTime=tool.get("durationP50")),
                category="Tools", machineTitle=True)))
    for ident, found in reports:
        if found:
            yield row("usageReport", ident, **found)


def plan_limits(data):
    """The windows of its Go plan; None without one. Its budgets have no window, and no place in the strip."""
    plan = (data or {}).get("go") or {}
    windows = {place: shape.window(meter.get("percent"), minutes, meter.get("resetsAt")) for native, place, minutes in (
        ("rolling", "session", shape.SESSION_MINUTES), ("weekly", "weekly", shape.WEEK_MINUTES),
        ("monthly", "monthly", shape.MONTH_MINUTES)) if isinstance(meter := plan.get(native), dict)}
    return shape.limits("opencode-go", **windows)


def task_rows(parent, hosted_parent, children, hosted):
    tasks = []
    records = {item.get("id"): item for item in children}
    for ident, child in child_rows(parent, children, hosted).items():
        item = records[ident]
        task = {"id": ident, "name": child.get("title") or "Subagent",
                "status": child.get("outcome", child["state"])}
        times = item.get("time") or {}
        for key, value in (("agentType", item.get("agent")), ("model", child.get("model")),
                           ("started", iso(times.get("busy"))), ("finished", iso(child.get("settledAt"))),
                           ("chat", child.get("chat"))):
            if isinstance(value, str):
                task[key] = value
        tasks.append(task)
    yield row("sessionTasks", hosted_parent, chat=hosted_parent, category="Subagents", state="ready", tasks=tasks)


def offered_models(models):
    return [item for item in models if isinstance(item.get("providerID"), str) and isinstance(item.get("id"), str)
            and item.get("enabled") is not False and item.get("status") != "deprecated" and item.get("type") in (None, "chat")]


def model_choices(models):
    """The models a setting can name, as the file names them."""
    return [{"value": f"{item['providerID']}/{item['id']}", "label": f"{item['providerID']}/{item.get('name') or item['id']}"}
            for item in offered_models(models)]


def model_scopes(models, providers, default):
    names = {item["id"]: item.get("name") or item["id"] for item in providers if isinstance(item.get("id"), str)}
    groups = {}
    for item in offered_models(models):
        provider = item["providerID"]
        prices = item.get("cost") or []
        free = bool(prices) and all(price.get("input") == 0 for price in prices)
        group = "Free" if provider == "opencode" and free else names.get(provider, provider)
        groups.setdefault(group, []).append(item)

    for group in sorted(groups, key=lambda key: (key != "Free", key.casefold())):
        records = groups[group][:100]
        values = {
            "models": [item.get("name") or item["id"] for item in records],
            "identifiers": [f"{item['providerID']}/{item['id']}" for item in records],
        }
        if default in values["identifiers"]:
            current = records[values["identifiers"].index(default)]
            values["model"] = current.get("name") or current["id"]
            limit = current.get("limit") or {}
            inputs = (current.get("capabilities") or {}).get("input")
            if isinstance(inputs, list) and all(isinstance(value, str) for value in inputs):
                values["inputs"] = inputs
            prices = current.get("cost") or []
            if prices:
                cost = prices[0]
                if type(cost.get("input")) in (int, float) and type(cost.get("output")) in (int, float):
                    values["price"] = "Free" if all(price.get("input") == 0 for price in prices) else f"${cost['input']:g}/${cost['output']:g}"
            if type(limit.get("context")) is int:
                values["context"] = limit["context"]
            if type(limit.get("output")) is int:
                values["output"] = limit["output"]
            if variants := [v["id"] for v in current.get("variants", []) if isinstance(v.get("id"), str)]:
                values["variants"] = variants[:100]
        yield settings_scope("modelScope", f"opencode:models:{group}", group, values)
