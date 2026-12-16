"""Read-only Copilot SDK inventory alongside the existing ACP chat bridge."""
from __future__ import annotations

import asyncio
from contextlib import suppress
from datetime import datetime
import hashlib
import json
from pathlib import Path
from uuid import UUID

import yaml

from fire_engine.cli_launch import launch
from fire_engine.fire_folder import fire_folder
from fire_engine.settings_files import DESCRIPTIONS


class NativeError(RuntimeError):
    pass


TOOLS_DISABLED = ("--disable-builtin-mcps", "--disable-client-telemetry")
MAX_FRAME = 16 * 1024 * 1024


async def native_inventory(program: str, methods: dict[str, dict]) -> dict:
    """Use a short-lived protocol-4 companion, with no session writers attached."""
    command, env = launch([program, "--headless", "--stdio", "--no-auto-login", *TOOLS_DISABLED], app="copilot")
    process = await asyncio.create_subprocess_exec(
        *command, env=env, cwd=fire_folder(),
        stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.DEVNULL,
    )

    async def call(ident, method, params):
        payload = json.dumps({"jsonrpc": "2.0", "id": ident, "method": method, "params": params}).encode()
        process.stdin.write(b"Content-Length: %d\r\n\r\n" % len(payload) + payload)
        await process.stdin.drain()
        while True:
            header = await process.stdout.readuntil(b"\r\n\r\n")
            headers = dict(line.split(b":", 1) for line in header.strip().lower().split(b"\r\n"))
            length = int(headers[b"content-length"])
            if not 0 < length <= MAX_FRAME:
                raise NativeError("Copilot returned an invalid SDK frame size.")
            frame = json.loads(await process.stdout.readexactly(length))
            if "method" in frame and "id" in frame:
                # This inventory client never offers a host tool or an interactive callback.
                reply = json.dumps({"jsonrpc": "2.0", "id": frame["id"], "error": {
                    "code": -32601, "message": "Fire only reads inventory on this connection."
                }}).encode()
                process.stdin.write(b"Content-Length: %d\r\n\r\n" % len(reply) + reply)
                await process.stdin.drain()
            elif "method" not in frame and frame.get("id") == ident:
                if method == "user.settings.set" and "result" in frame and frame["result"] is None:
                    return {}
                if not isinstance(frame.get("result"), dict):
                    raise NativeError(f"Copilot did not supply {method}.")
                return frame["result"]

    try:
        async with asyncio.timeout(8):
            if (await call(0, "connect", {})).get("protocolVersion") != 4:
                raise NativeError("Copilot SDK protocol 4 is required for this inventory.")
            result = {}
            for ident, (method, params) in enumerate(methods.items(), 1):
                try:
                    result[method] = await call(ident, method, params)
                except NativeError as exc:
                    result[method] = exc
            return result
    finally:
        process.stdin.close()
        try:
            await asyncio.wait_for(process.wait(), 1)
        except TimeoutError:
            with suppress(ProcessLookupError):
                process.terminate()
            try:
                await asyncio.wait_for(process.wait(), 1)
            except TimeoutError:
                with suppress(ProcessLookupError):
                    process.kill()
                await process.wait()


def row(kind, ident, /, **fields):
    return {"kind": kind, "id": ident, "fields": fields}


def local_session_metadata(profile: Path, session_id: str) -> dict:
    """Copilot's local index preserves creation time separately from ACP's modification time."""
    try:
        if str(UUID(session_id)) != session_id:
            return {}
        file = profile / "session-state" / session_id / "workspace.yaml"
        if file.resolve() != file or not file.is_file():
            return {}
        with file.open(encoding="utf-8") as source:
            content = source.read(32769)
        if len(content) > 32768:
            return {}
        index = yaml.load(content, Loader=yaml.BaseLoader)
    except (OSError, ValueError, yaml.YAMLError):
        return {}
    if not isinstance(index, dict) or index.get("id") != session_id:
        return {}
    return {key: index[key] for key in ("cwd", "created_at", "updated_at") if isinstance(index.get(key), str)}


def workspace_rows(result):
    projects, workspaces = {}, {}
    for session in result.get("sessions", []):
        if session.get("isRemote") is not False:
            continue
        context = session.get("context") or {}
        cwd, git_root = context.get("cwd"), context.get("gitRoot")
        if not isinstance(cwd, str) or not Path(cwd).is_absolute():
            continue
        is_git = isinstance(git_root, str) and Path(git_root).is_absolute()
        root = git_root if is_git else cwd
        project = f"copilot-project:{root}"
        projects[project] = row("project", project, name=Path(root).name or root,
                                path=root, kind="git" if is_git else "folder")
        workspace = f"copilot~{cwd}"
        workspaces[workspace] = row("workspace", workspace, name=Path(cwd).name or cwd,
                                    path=cwd, kind="cwd", project=project)
    return [*projects.values(), *workspaces.values()]


def account_rows(result):
    active = result.get("isAuthenticated")
    if type(active) is not bool:
        return []
    auth = result.get("authType")
    return [row("account", "active", provider="copilot", active=active,
                authMethod=auth if auth in ("user", "env", "gh-cli", "hmac", "api-key", "token") else None)]


def settings_rows(result):
    settings = result.get("settings") or {}
    values = {}
    for key in ("defaultMode", "defaultPermissionMode", "model", "remoteExport", "theme"):
        value = (settings.get(key) or {}).get("value")
        if type(value) in (str, bool):
            values[key] = value
    return [row("appSettings", "effective", scope="host", values=values)]


def plugin_rows(result):
    rows = []
    for plugin in result.get("plugins", []):
        name = plugin.get("name")
        if isinstance(name, str) and name:
            source = plugin.get("marketplace") or plugin.get("directSourceId") or plugin.get("source") or ""
            fields = {key: plugin[key] for key in ("version", "description") if isinstance(plugin.get(key), str)}
            rows.append(row("plugin", f"{source}:{name}", name=name, group="Installed",
                            status="Enabled" if plugin.get("enabled") else "Disabled",
                            origin=source, **fields))
    return rows


def usage_rows(result):
    windows = []
    for name, quota in (result.get("quotaSnapshots") or {}).items():
        remaining = quota.get("remainingPercentage")
        if quota.get("isUnlimitedEntitlement") or type(remaining) not in (int, float) or not 0 <= remaining <= 100:
            continue
        reset = quota.get("resetDate")
        windows.append({"name": name, "usedPercent": 100 - remaining,
                        "resetsAt": reset if isinstance(reset, str) else None})
    return [row("usagePool", "plan", provider="copilot", account="active", windows=windows)] if windows else []


def usage_metrics(chat, models, quota, *, summary, activity):
    def group(ident, category, *, title="", metrics=(), **fields):
        return row("sessionUsage", f"{chat}:{ident}", chat=chat, title=title, category=category,
                   state="ready", metrics=list(metrics), **fields)

    rows = []
    if activity is not None:
        rows.append(group("activity", "Local CLI activity · this device", activity=activity))
    if quota is not None:
        windows = [window for pool in quota["rows"] for window in pool["fields"]["windows"]]
        if not windows:
            rows.append(group("quota", "Active account (credentials & quota) unavailable"))
        for window in windows:
            rows.append(group(f"quota:{window['name']}", "Active account (credentials & quota)",
                              title=window["name"], machineTitle=True,
                              note=f"Resets {window['resetsAt']}" if window["resetsAt"] else None,
                              metrics=[{"id": "used", "name": "Quota used (%)", "value": window["usedPercent"]}]))

    metrics = []
    if "linesAdded" in summary and "linesRemoved" in summary:
        metrics.append({"id": "changes", "name": "Changes", "display": f"+{summary['linesAdded']:,} −{summary['linesRemoved']:,}"})
    if (duration := summary.get("durationSeconds")) is not None:
        hours, rest = divmod(duration, 3600)
        minutes, seconds = divmod(rest, 60)
        display = " ".join(word for word in (f"{hours}h" if hours else "", f"{minutes}m" if minutes else "", f"{seconds}s") if word)
        metrics.append({"id": "duration", "name": "Duration", "display": display})
    if models:
        def tokens(counts):
            return f"↑ {counts.get('inputTokens', 0):,} · ↓ {counts.get('outputTokens', 0):,}"

        totals = {key: sum(counts.get(key, 0) for counts in models.values()) for key in ("inputTokens", "outputTokens")}
        metrics.append({"id": "tokens", "name": "Tokens", "display": tokens(totals)})
        metrics.extend({"id": f"model:{model}", "name": model, "display": tokens(counts), "machineTitle": True}
                       for model, counts in models.items())
    if metrics:
        rows.append(group("session", "Current session · all accounts used", metrics=metrics))
    return rows


def context_metrics(chat, context):
    if not context:
        return []
    labels = (("currentTokens", "Tokens used"), ("systemTokens", "System Prompt and Custom Instructions"),
              ("toolDefinitionsTokens", "System Tools and MCP Tools"), ("conversationTokens", "Messages"))
    total = context.get("maxPromptTokens")
    metrics = [
        {"id": key, "name": label, "value": context[key],
         **({"total": total} if type(total) is int and total > 0 and key == "currentTokens" else {})}
        for key, label in labels if type(context.get(key)) is int and context[key] >= 0
    ]
    model = context.get("currentModel")
    return [row("sessionContext", chat, chat=chat, category="Last recorded context", state="ready",
                title=model if isinstance(model, str) else "", machineTitle=bool(model), metrics=metrics)]


def origin_label(value):
    return {"builtin": "Built-in", "project": "Project", "user": "User", "personal": "Personal",
            "plugin": "Plugin", "remote": "Remote"}.get(value, value)


def agent_rows(result):
    rows = []
    for agent in result.get("agents", []):
        name = agent.get("name")
        if not isinstance(name, str) or not name or agent.get("userInvocable") is False:
            continue
        source, path = agent.get("source", ""), agent.get("path", "")
        rows.append(row("profile", f"{source}:{path or name}", name=name, label=agent.get("displayName") or name,
                        description=agent.get("description") or "", origin=origin_label(source), path=path))
    return rows


def skill_rows(result):
    rows = []
    for skill in result.get("skills", []):
        name = skill.get("name")
        if not isinstance(name, str) or not name:
            continue
        source, path = skill.get("source", ""), skill.get("path", "")
        rows.append(row("agentSkill", f"{source}:{path or name}", name=name, description=skill.get("description") or "",
                        path=path, origin=origin_label(source), group="Disabled" if skill.get("enabled") is False else "Enabled",
                        builtin=source == "builtin"))
    return rows


def marketplace_rows(result):
    return [
        row("plugin", f"marketplace:{item['name']}", name=item["name"], group="Marketplace",
            origin=item.get("source") or "")
        for item in result.get("marketplaces", []) if isinstance(item.get("name"), str) and item["name"]
    ]


def mcp_rows(result):
    rows = []
    for name, server in (result.get("servers") or {}).items():
        if not isinstance(server, dict) or not name:
            continue
        transport = server.get("type") or ("stdio" if server.get("command") else "remote")
        tools = server.get("tools") or []
        rows.append(row("mcpServer", name, name=name, origin="User",
                        transport={"http": "HTTP", "sse": "SSE", "stdio": "stdio", "local": "stdio"}.get(transport, transport),
                        status="Disabled" if server.get("disabled") is True else "Configured",
                        tools=", ".join(tool for tool in tools if isinstance(tool, str))))
    return rows


def lsp_rows(result):
    rows = []
    for key, origin in (("userServers", "User"), ("pluginServers", "Plugin"), ("projectServers", "Project")):
        for server in result.get(key, []):
            name = server.get("id")
            if not isinstance(name, str) or not name:
                continue
            languages = ", ".join(f"{language} ({suffix})" for suffix, language in (server.get("fileExtensions") or {}).items()
                                  if isinstance(language, str))
            rows.append(row("languageServer", f"{key}:{name}", name=name, origin=origin, languages=languages,
                            status="Disabled" if server.get("disabled") is True else "Enabled"))
    return rows


SETTING_SECTIONS = {"settings": "settingsScope", "permissions": "permissionScope", "memory": "memoryScope"}
THEMES = ("default", "github", "dim", "high-contrast", "colorblind")


def settings_scope(kind, label, values, *, ident="user", access="read-only"):
    revision = hashlib.sha256(json.dumps(values, sort_keys=True).encode()).hexdigest()
    return row(kind, f"copilot~{ident}", label=label, access=access, revision=revision, values=values)


def setting_scopes(result):
    settings = result.get("settings") or {}
    scopes = []
    for section, kind in SETTING_SECTIONS.items():
        spec = json.loads((DESCRIPTIONS / "copilot" / f"{section}.json").read_text(encoding="utf-8"))
        values = {}
        for field in (field for group in spec["groups"] for field in group["fields"]):
            key = field["id"]
            top, *members = key.split(".")
            native = settings.get(top) or {}
            value = native.get("value")
            for member in members:
                value = value.get(member) if isinstance(value, dict) else None
            set_value = value if type(value) in (bool, str, int) else None
            if isinstance(value, list) and all(isinstance(item, str) for item in value):
                set_value = value[:100]
            if set_value is None and "default" in field:
                set_value = field["default"]
            if key == "theme":
                values[key] = {"state": "set", "value": set_value, "stored": native.get("isDefault") is False}
            elif set_value is not None:
                values[key] = {"state": "read-only", "value": set_value}
        scopes.append(settings_scope(kind, "User Settings", values, access="editable" if section == "settings" else "read-only"))
    return scopes


def account_scope_rows(result):
    accounts = account_rows(result)
    if not accounts:
        return []
    current = accounts[0]["fields"]
    values = {"status": {"state": "read-only", "value": "Signed in" if current["active"] else "You are not logged in."}}
    if current["active"] and current["authMethod"]:
        mode = current["authMethod"]
        values["method"] = {"state": "read-only", "value": {
            "user": "GitHub", "env": "Environment", "gh-cli": "GitHub CLI", "api-key": "API key"
        }.get(mode, mode)}
    return [*accounts, settings_scope("authScope", "Active account", values, ident="active")]


def instruction_rows(result):
    scopes = {}
    for item in result.get("sources", []):
        path = item.get("sourcePath")
        if not isinstance(path, str) or not path:
            continue
        path = str(Path(item["projectPath"]) / path) if item.get("projectPath") else path
        location = item.get("location")
        group = location if location in ("user", "repository", "workspace", "plugin") else "other"
        entries = scopes.setdefault(group, [])
        if path not in entries and len(entries) < 100:
            entries.append(path)
    return [settings_scope("instructionScope", "Custom instruction sources",
                           {key: {"state": "read-only", "value": paths} for key, paths in scopes.items()})]


def environment_rows(result):
    return [
        row("executionEnvironment", item["id"], name=item["name"], status=item.get("status") or "",
            type=item.get("kind") or "", group="Remote")
        for item in result.get("environments", [])
        if all(isinstance(item.get(key), str) and item[key] for key in ("id", "name"))
    ]


SOURCES = {
    "session.list": ({"project", "workspace"}, workspace_rows),
    "auth.getStatus": ({"account", "authScope"}, account_scope_rows),
    "account.getQuota": ({"usagePool"}, usage_rows),
    "user.settings.get": ({"appSettings", *SETTING_SECTIONS.values()}, lambda result: [*settings_rows(result), *setting_scopes(result)]),
    "plugins.list": ({"plugin"}, plugin_rows),
    "plugins.marketplaces.list": ({"plugin"}, marketplace_rows),
    "mcp.config.list": ({"mcpServer"}, mcp_rows),
    "lsp.list": ({"languageServer"}, lsp_rows),
    "instructions.discover": ({"instructionScope"}, instruction_rows),
    "environments.list": ({"executionEnvironment"}, environment_rows),
    "agents.discover": ({"profile"}, agent_rows),
    "skills.discover": ({"agentSkill"}, skill_rows),
}


async def inventory(program: str, params: dict, *, workspace: Path | None = None) -> dict:
    kinds = set(params.get("kinds") or [])
    scope = {
        "agents.discover": {"projectPaths": [str(workspace)]} if workspace else {},
        "skills.discover": {"projectPaths": [str(workspace)]} if workspace else {},
        "instructions.discover": {"projectPaths": [str(workspace)]} if workspace else {},
        "plugins.list": {"workingDirectory": str(workspace)} if workspace else {},
        "lsp.list": {"workingDirectory": str(workspace or fire_folder())},
    }
    methods = {method: scope.get(method, {}) for method, (supplies, _) in SOURCES.items() if kinds & supplies}
    try:
        result = await native_inventory(program, methods) if methods else {}
    except (NativeError, OSError, ValueError, KeyError, TimeoutError, asyncio.IncompleteReadError) as exc:
        result = dict.fromkeys(methods, exc)
    rows, unavailable = [], []
    for method, answer in result.items():
        if isinstance(answer, Exception):
            unavailable.append({"source": method, "reason": f"Copilot did not supply {method}."})
        else:
            rows.extend(record for record in SOURCES[method][1](answer) if record["kind"] in kinds)
    return {"rows": rows, "unavailable": unavailable}


CHILD_STATES = {
    "subagent.started": ("working", "live", "startedAt"),
    "subagent.completed": ("done", "settled", "settledAt"),
    "subagent.failed": ("done", "settled", "settledAt"),
}
JOURNAL_TAIL = 1024 * 1024


def child_rows(events):
    children = {}
    for event in events:
        kind = event.get("type")
        if kind not in CHILD_STATES:
            continue
        data = event.get("data") or {}
        child_id = event.get("agentId") or data.get("toolCallId")
        if not isinstance(child_id, str) or not child_id:
            continue
        state, membership, time_key = CHILD_STATES[kind]
        child = children.setdefault(child_id, {"kind": "agent"})
        child.update(state=state, membership=membership)
        for field, value in (("title", data.get("agentDisplayName") or data.get("agentName")), ("model", data.get("model"))):
            if isinstance(value, str) and value:
                child[field] = value
        with suppress(ValueError, TypeError):
            stamp = datetime.fromisoformat(event.get("timestamp", ""))
            child[time_key] = int(stamp.timestamp() * 1000)
        if kind == "subagent.failed":
            child["outcome"] = "failed"
    return children


def journal_children(root: Path, session_id: str, previous_stamp):
    """Read complete child events from the recent, local provider journal."""
    from uuid import UUID

    try:
        if str(UUID(session_id)) != session_id:
            return None, {}
        path = root / "session-state" / session_id / "events.jsonl"
        if path.resolve() != path:
            return None, {}
        with path.open("rb") as handle:
            stat = path.stat()
            stamp = (stat.st_ino, stat.st_size, stat.st_mtime_ns)
            if stamp == previous_stamp:
                return stamp, None
            if stat.st_size > JOURNAL_TAIL:
                handle.seek(stat.st_size - JOURNAL_TAIL)
                handle.readline()
            lines = handle.read(JOURNAL_TAIL).split(b"\n")[:-1]
    except (OSError, ValueError):
        return None, {}
    events = []
    for line in lines:
        with suppress(ValueError):
            event = json.loads(line)
            if isinstance(event, dict) and event.get("type") in CHILD_STATES:
                events.append(event)
    return stamp, child_rows(events)
