"""Codex app-server fields that do not already travel in the AHP chat mirror."""
from __future__ import annotations

import asyncio
import logging
from base64 import b64encode
from contextlib import suppress
from pathlib import Path
import time
from urllib.parse import urlsplit
from uuid import uuid4

import codex_usage
from asks import FOR_THE_USER, RESOLVED, file_changes
from fire_engine.mcp_inventory import tool_rows
from saint_elmo_kit.helper_chats import is_helper
from saint_elmo_kit.host import INVALID_PARAMS, RpcError
from saint_elmo_kit.plain_error import app_reason

PROJECT_SCHEME = "codex-project:/"
ARTWORK_TYPES = {".png": "png", ".jpg": "jpeg", ".jpeg": "jpeg", ".webp": "webp", ".gif": "gif", ".svg": "svg+xml"}
MAX_ARTWORK_BYTES = 128 * 1024
#: How long a list of the projects waits for Codex's first answer.
PROJECTS_S = 5.0
#: How long Codex may take to add a project; the command's own limit (timeoutSeconds) is longer, so Codex's words arrive.
PROJECT_ADD_S = 20.0
HOME_FAILED = -32000

logger = logging.getLogger(__name__)

SECTIONS = [
    {"id": "projects", "label": "Projects", "icon": "folders", "view": "workspace-tree"},
    {"id": "search", "label": "Search", "icon": "search", "view": "workspace-tree", "filter": True},
    {"id": "scheduled-tasks", "label": "Scheduled tasks", "icon": "calendar", "view": "automations",
     "unavailable": "Codex desktop manages scheduled tasks and their runs."},
    {"id": "plugins", "placement": "settings", "label": "Plugins", "icon": "plug", "view": "plugins"},
    {"id": "settings", "placement": "settings", "label": "Codex Settings", "icon": "settings", "view": "settings"},
]


class World:
    def __init__(self, bridge):
        self.bridge = bridge
        self.children: dict[str, dict] = {}
        self.started_by: dict[str, str] = {}  # a helper's thread -> the thread that started it
        self.helper_edits: dict[str, list] = {}  # a helper's running edit -> what it changes
        self.helper_calls: dict[str, dict] = {}  # a helper's thread -> its running calls to servers
        self.persisted: dict[str, dict] = {}
        self.plugin_updates = asyncio.Lock()
        self.project_adds = asyncio.Lock()
        self.mcp_probe_lock = asyncio.Lock()
        self.mcp_seen: list[dict] = []
        self.refresh_children()
        bridge.host.requests["x-saint-elmo/world"] = self.inventory
        bridge.host.requests["x-saint-elmo/codexProjects"] = self.project_command
        bridge.host.requests["x-saint-elmo/codexPlugins"] = self.plugin_command

    async def project_command(self, conn, params):
        folder = (params.get("arguments") or {}).get("folder")
        if params.get("operation") != "add" or not isinstance(folder, str):
            raise RpcError(INVALID_PARAMS, "Choose a project folder.")
        path = Path(folder).expanduser()
        if not path.is_absolute() or not path.is_dir():
            raise RpcError(INVALID_PARAMS, "Enter the absolute path of an existing folder.")
        path = path.resolve()
        app = self.bridge.app
        with suppress(TimeoutError):  # the projects Codex has, before one of them is made a second time
            await asyncio.wait_for(self.bridge.projects_read.wait(), PROJECTS_S)
        async with self.project_adds:
            project = next((known for known in app.projects.values()
                            if any(Path(root["path"]).resolve() == path for root in known.get("roots") or [])), None)
            if project is None:
                try:
                    result = await app.rpc.call("project/create", {
                        "idempotencyKey": str(uuid4()), "name": path.name or str(path),
                        "roots": [{"path": str(path)}],
                    }, wait=PROJECT_ADD_S)
                except TimeoutError:
                    raise RpcError(HOME_FAILED, "Codex didn’t answer. It may still appear",
                                   {"status": 504}) from None
                except RuntimeError as exc:
                    if "unknown variant" in str(exc):  # a Codex from before projects: a chat starts in the folder
                        raise RpcError(HOME_FAILED, "Update Codex to add projects",
                                       {"status": 501}) from None
                    logger.warning("project/create: %s", exc)
                    raise RpcError(HOME_FAILED, app_reason(exc, "Codex couldn’t add it")) from None
                project = result["project"]
                app.projects[project["id"]] = project
        return {"id": f"{self.bridge.home_id}~{PROJECT_SCHEME}{project['id']}", "path": str(path)}

    def observe_child(self, parent: str, item: dict) -> None:
        """Both started and completed item frames carry the operation's kind.

        A completed spawn item still describes a running child. A separate
        child-completed activity settles it.
        """
        if self.observed(parent, item):
            self.publish_children(parent)

    def read_children(self, parent: str, items: list[dict], *, earlier: bool) -> None:
        """The same from a chat's file. ``earlier``: the file is read from its start, so a helper that began and never
        ended there may be long gone: only Codex knows, and doesn't say."""
        before = {child: detail.get("state") for child, detail in self.children.get(parent, {}).items()}
        if not [item for item in items if self.observed(parent, item)]:
            return
        for child, detail in self.children[parent].items():
            if earlier and detail.get("state") == "working" and before.get(child) != "working":
                detail["state"] = "unverifiable"
                detail.pop("membership", None)
        self.publish_children(parent)

    def observed(self, parent: str, item: dict) -> bool:
        """What one item changes of what is known of a helper; False: nothing."""
        child = item["agentThreadId"]
        observed = self.children.setdefault(parent, {})
        detail = observed.get(child, {"kind": "agent"})
        if item["kind"] == "started":
            if detail.get("membership") == "settled":
                return False
            detail = {**detail, "state": "working", "membership": "live"}
            if item.get("startedAtMs") is not None:
                detail["startedAt"] = item["startedAtMs"]
        elif item["kind"] == "completed":
            detail = {**detail, "state": "done", "membership": "settled"}
            if item.get("startedAtMs") is not None:
                detail["settledAt"] = item["startedAtMs"]
        else:
            return False
        if item.get("model"):
            detail["model"] = item["model"]
        if item.get("agentPath"):
            detail["title"] = item["agentPath"].rsplit("/", 1)[-1]
        if detail == observed.get(child):
            return False
        observed[child] = detail
        return True

    def note_helper(self, thread: str, item: dict, *, over: bool) -> None:
        """Which thread a helper came from, by either item Codex tells it with, and what a helper is doing that it can ask
        about: read before it can ask anything."""
        kind = item.get("type")
        named = {"collabAgentToolCall": item.get("receiverThreadIds"), "subAgentActivity": [item.get("agentThreadId")]}
        for helper in named.get(kind) or []:
            if helper and helper != thread:
                self.started_by.setdefault(helper, thread)
        if thread not in self.started_by or kind not in ("fileChange", "mcpToolCall"):
            return
        if over:
            self.helper_edits.pop(item["id"], None)
            self.helper_calls.get(thread, {}).pop(item["id"], None)
        elif kind == "fileChange" and item.get("changes"):
            self.helper_edits[item["id"]] = file_changes(item)
        elif kind == "mcpToolCall":
            self.helper_calls.setdefault(thread, {})[item["id"]] = item.get("server")

    def forget_helpers(self, chat: str) -> None:
        gone = {helper for helper, thread in self.started_by.items() if chat in (helper, thread)}
        for helper in gone:
            self.started_by.pop(helper)
            self.helper_calls.pop(helper, None)

    def chat_of(self, thread: str):
        """The chat a request shows in: the thread's own while it works, else the one its helpers were started from."""
        app = self.bridge.app
        chats = {app.native.get(live.chat.id): live for live in self.bridge.live.values() if not live.chat.read_only}
        found, seen = None, set()
        while thread is not None and thread not in seen:
            seen.add(thread)
            if (live := chats.get(thread)) is not None:
                found = live
                if live.chat.id in app.reading:
                    break
            thread = self.started_by.get(thread)
        return found

    def hand_in(self, thread: str, message: dict) -> bool:
        """Gives a request to the chat it shows in, and what ends a helper's request. False: not one of these."""
        method, params = message.get("method"), message.get("params") or {}
        asks = "id" in message
        ends = method == RESOLVED or thread in self.started_by and (method == "turn/completed" or method == "item/completed" and (
            params.get("item") or {}).get("type") == "mcpToolCall" and
            params["item"].get("server") not in self.helper_calls.get(thread, {}).values())
        if asks and method not in FOR_THE_USER or not asks and not ends or (live := self.chat_of(thread)) is None:
            return False
        if (queue := self.bridge.app.reading.get(live.chat.id)) is not None:
            queue.put_nowait(message)
        elif asks:
            self.bridge.asked(live, message)
        return True

    def children_of(self, parent: str) -> dict:
        app = self.bridge.app
        native_parent = app.native.get(parent, parent)
        native_children = {child: dict(fields) for child, fields in self.persisted.get(native_parent, {}).items()}
        for child, detail in self.children.get(parent, {}).items():
            native_children[child] = {**native_children.get(child, {}), **detail}
        for child, fields in native_children.items():
            session = "ahp-session:/" + child
            if session in self.bridge.host.sessions:
                fields["chat"] = session
        return native_children

    def refresh_children(self) -> None:
        app = self.bridge.app
        # A child whose own row went again stays named under a chat that is here.
        aliases = {thread: alias for alias, thread in app.native.items()}
        sessions = self.bridge.host.sessions
        persisted = {parent: dict(children) for parent, children in self.persisted.items()
                     if len(self.persisted) < 1000 or "ahp-session:/" + aliases.get(parent, parent) in sessions}
        for child, thread in app.metadata.items():
            if parent := self.bridge.navigation.parent(thread):
                persisted.setdefault(parent, {})[child] = {
                    "kind": "agent", "state": "unverifiable",
                    "title": thread.get("agentNickname") or thread.get("name") or child}
        parents = self.persisted.keys() | persisted.keys()
        self.persisted = persisted
        for parent in {aliases.get(thread, thread) for thread in parents} | self.children.keys():
            self.publish_children(parent)

    def publish_children(self, parent: str) -> None:
        self.bridge.host.update_session("ahp-session:/" + parent,
                                       {"_meta": {"saint-elmo/childWork": self.children_of(parent)}})

    async def inventory(self, conn, params):
        kinds = set(params.get("kinds") or [])
        rows, unavailable = [], []
        home = self.bridge.home_id
        if "project" in kinds:  # "no projects" is said only once Codex has named them, or took too long, once
            with suppress(TimeoutError):
                await asyncio.wait_for(self.bridge.projects_read.wait(), PROJECTS_S)
            self.bridge.projects_read.set()
        if kinds & {"project", "workspace"}:
            places = await self.bridge.navigation.workspaces(conn, {})
            projects = self.bridge.app.projects

            def project_id(ident):
                uri = PROJECT_SCHEME + ident if ident in projects else Path(ident).as_uri()
                return f"{home}~{uri}"

            if "project" in kinds:
                for project in places["projects"]:
                    fields = {"name": project["name"]}
                    ident = project["id"]
                    if project.get("path"):
                        fields["path"] = project["path"]
                    if ident in projects:
                        fields["native"] = True
                        if project.get("path"):
                            fields["primaryWorkspace"] = f"{home}~{project['path']}"
                        fields["raw"] = {"projectId": ident, "roots": [r["path"] for r in projects[ident]["roots"]]}
                    rows.append({"kind": "project", "id": project_id(ident), "fields": fields})
            if "workspace" in kinds:
                for workspace in places["workspaces"]:
                    rows.append({"kind": "workspace", "id": f"{home}~{workspace['id']}", "fields": {
                        "kind": "cwd", "name": workspace["name"], "path": workspace["path"],
                        "project": project_id(workspace["project"]), "parent": None}})
        reads = {
            "account": ("account/read", {"refreshToken": False}, self.account),
            "usagePool": ("account/rateLimits/read", {}, self.usage),
            "appSettings": ("config/read", {"includeLayers": False}, self.config),
            "usageReport": ("account/usage/read", {}, codex_usage.reports),
        }
        requested = [(kind, *reads[kind]) for kind in sorted(kinds & reads.keys())]
        results = await asyncio.gather(*(self.bridge.app.rpc.call(method, args) for _, method, args, _ in requested),
                                       return_exceptions=True)
        for (kind, method, _, project), result in zip(requested, results):
            if isinstance(result, Exception):
                if kind == "usageReport" and codex_usage.SIGNED_OUT.search(str(result)):
                    continue  # nobody is signed in: there is no report, and nothing is wrong
                unavailable.append({"source": method, "reason": str(result)[:300]})
            else:
                rows.extend({"kind": kind, "id": ident, "fields": fields} for ident, fields in project(result))
        if "vaultRecord" in kinds:
            try:
                matches = await self.search_chats((params.get("query") or "").strip())
                rows.extend({"kind": "vaultRecord", "id": ident, "fields": fields} for ident, fields in matches)
            except RuntimeError as exc:
                unavailable.append({"source": "thread/search", "reason": str(exc)[:300]})
        if "plugin" in kinds:
            try:
                plugins = await self.plugin_catalogue()
                rows.extend({"kind": "plugin", "id": ident, "fields": self.plugin_summary(market, plugin, rank)}
                            for ident, (market, plugin, rank) in plugins.items())
            except RuntimeError:
                unavailable.append({"source": "plugin/list", "reason": "Plugins didn’t load"})
        if "settingsScope" in kinds:
            try:
                settings = self.bridge.section_settings
                fields, _ = await settings.read()
                rows.append({"kind": "settingsScope", "id": settings.target, "fields": fields})
            except RuntimeError:
                unavailable.append({"source": "config/read", "reason": "Settings didn’t load"})
        if "mcpServer" in kinds:
            if params.get("probeMcp") is True:
                try:
                    async with self.mcp_probe_lock:
                        self.mcp_seen = await asyncio.wait_for(self.mcp_status(), timeout=8)
                except (RuntimeError, TimeoutError, ValueError):
                    unavailable.append({"source": "mcpServerStatus/list", "reason": "Tools didn’t load"})
            rows.extend(self.mcp_seen)
        return {"rows": rows, "unavailable": unavailable}

    async def mcp_status(self):
        """A user-requested probe of Codex's baseline, independent of any thread's tool selection."""
        rows, cursor = [], None
        states = {"connected": "Connected", "disabled": "Disabled", "failed": "Unavailable",
                  "connecting": "Connecting", "needsAuth": "Sign in required"}
        for _ in range(10):
            result = await self.bridge.app.rpc.call("mcpServerStatus/list", {"cursor": cursor, "limit": 50})
            for server in result.get("data", []):
                name = server.get("name")
                if not isinstance(name, str) or not name:
                    continue
                runtime = server.get("runtimeStatus")
                tools = server.get("tools")
                rows.append({"kind": "mcpServer", "id": f"codex-runtime:{name}",
                             "fields": {"name": name, "origin": "Plugin" if server.get("pluginId") else "",
                                        "transport": "HTTP" if server.get("httpOrigin") else "",
                                        "status": states.get(runtime, "Connected" if tools else "Configured"),
                                        "toolDefinitions": tool_rows(tools.values()) if isinstance(tools, dict) else [],
                                        "toolInventory": "listed" if tools or runtime == "connected" else "unavailable"}})
            cursor = result.get("nextCursor")
            if not cursor:
                return rows
        raise ValueError("Codex MCP inventory is too large")

    async def search_chats(self, query):
        app = self.bridge.app
        sessions = self.bridge.host.sessions
        aliases = {native: alias for alias, native in app.native.items()}
        if query:
            response = await app.rpc.call("thread/search", {
                "searchTerm": query, "archived": False, "sortKey": "recency_at", "limit": 50,
            })
            matches = response["data"]
            # What Codex found is here from now on, however old it is.
            if older := [match["thread"] for match in matches
                         if "ahp-session:/" + aliases.get(match["thread"]["id"], match["thread"]["id"]) not in sessions]:
                chats = self.bridge.chat_lists[0]
                await chats.hold(await chats.only_chats(await self.bridge.thread_rows(older, False)))
        else:
            matches = []
            for channel, summary in sorted(sessions.items(), key=lambda item: item[1].get("modifiedAt") or "", reverse=True):
                ident = (summary.get("_meta", {}).get("saint-elmo/agentRef") or {}).get("id")
                if ident:
                    matches.append({"thread": {"id": ident, **app.metadata.get(ident, {})}})
        rows = []
        for match in matches:
            thread = match["thread"]
            native = thread["id"]
            alias = aliases.get(native, native)
            summary = sessions.get(f"ahp-session:/{alias}")
            if not summary or (summary.get("status") or 0) & 64:
                continue
            meta = summary.get("_meta") or {}
            if meta.get("saint-elmo/check") or is_helper(summary) or (meta.get("saint-elmo/tree") or {}).get("parentThreadId"):
                continue
            fields = {"agent": "codex", "nativeId": native, "chat": f"{self.bridge.home_id}~{alias}",
                      "title": thread.get("name") or summary["title"]}
            project_ref = summary.get("project") or {}
            project_id = thread.get("projectId")
            if not project_id and (uri := project_ref.get("uri", "")).startswith(PROJECT_SCHEME):
                project_id = uri.removeprefix(PROJECT_SCHEME)
            if project := app.projects.get(project_id):
                fields["sessionGroup"] = project["name"]
            if cwd := thread.get("cwd"):
                fields["cwd"] = cwd
            if stamp := thread.get("recencyAt") or thread.get("updatedAt"):
                fields["lastActiveAt"] = stamp * 1000
            if snippet := match.get("snippet"):
                fields["searchSnippet"] = snippet.strip()
            rows.append((native, fields))
            if not query and len(rows) == 30:
                break
        return rows

    @staticmethod
    def account(result):
        account = result.get("account")
        if isinstance(account, dict):
            yield "active", {"provider": "codex", "active": True, "authMethod": account.get("type")}

    @staticmethod
    def usage(result):
        default = result.get("rateLimits") or {}
        limits = {**(result.get("rateLimitsByLimitId") or {})}
        if default:
            limits.setdefault(default.get("limitId") or "codex", default)
        for ident, limit in limits.items():
            windows = []
            for name in ("primary", "secondary"):
                window = limit.get(name)
                if window:
                    entry = {"name": name, "usedPercent": window["usedPercent"], "resetsAt": window.get("resetsAt")}
                    if window.get("windowDurationMins") is not None:
                        entry["windowMinutes"] = window["windowDurationMins"]
                    windows.append(entry)
            yield ident, {"provider": "codex", "windows": windows, "readAt": time.time_ns() // 1_000_000}

    @staticmethod
    def config(result):
        keys = {"model", "model_reasoning_effort", "approval_policy", "approvals_reviewer", "sandbox_mode", "service_tier"}
        yield "config", {"scope": "host", "values": {k: v for k, v in (result.get("config") or {}).items() if k in keys}}

    async def plugin_catalogue(self):
        rpc = self.bridge.app.rpc
        available, installed = await asyncio.gather(
            rpc.call("plugin/list", {}), rpc.call("plugin/installed", {}), return_exceptions=True)
        if isinstance(available, Exception) and isinstance(installed, Exception):
            raise RuntimeError("Plugins didn’t load")
        ranks = {}
        if isinstance(available, dict):
            for index, ident in enumerate(available.get("featuredPluginIds") or [], 1):
                ranks.setdefault(ident, index)
        catalog = {}
        for result in (available, installed):
            if isinstance(result, Exception):
                continue
            for marketplace in result.get("marketplaces") or []:
                for plugin in marketplace["plugins"]:
                    key = f"{self.bridge.home_id}~{plugin['id']}"
                    if key not in catalog or plugin.get("installed"):
                        catalog[key] = marketplace, plugin, ranks.get(plugin["id"])
        return catalog

    @staticmethod
    def plugin_artwork(interface, source):
        for value in (interface.get("logoUrl"), interface.get("composerIconUrl")):
            if isinstance(value, str):
                try:
                    url = urlsplit(value)
                    if url.scheme == "https" and url.hostname and url.username is None and url.password is None:
                        return value
                except ValueError:
                    continue
        if source.get("type") != "local" or not source.get("path"):
            return None
        for value in (interface.get("logo"), interface.get("composerIcon")):
            if not isinstance(value, str) or not Path(value).is_absolute():
                continue
            try:
                icon = Path(value).resolve(strict=True)
                media_type = ARTWORK_TYPES.get(icon.suffix.lower())
                if not media_type or not icon.is_relative_to(Path(source["path"]).resolve(strict=True)) or not icon.is_file():
                    continue
                with icon.open("rb") as stream:
                    image = stream.read(MAX_ARTWORK_BYTES + 1)
                if image and len(image) <= MAX_ARTWORK_BYTES:
                    return f"data:image/{media_type};base64," + b64encode(image).decode("ascii")
            except (OSError, RuntimeError, ValueError):
                continue
        return None

    @staticmethod
    def plugin_summary(market, plugin, featured_rank=None):
        interface = plugin.get("interface") or {}
        installed = bool(plugin.get("installed"))
        available = plugin.get("availability", "AVAILABLE") == "AVAILABLE"
        fields = {
            "pluginKey": plugin["id"], "name": interface.get("displayName") or plugin["name"],
            "marketplace": (market.get("interface") or {}).get("displayName") or market["name"],
            "status": "Installed" if installed else "Available" if available else "Unavailable",
            "installed": installed, "enabled": bool(plugin.get("enabled")),
            "installable": (not installed and available and bool(market.get("path"))
                            and plugin.get("installPolicy") == "AVAILABLE" and plugin.get("authPolicy") == "ON_USE"
                            and (plugin.get("source") or {}).get("type") == "local"
                            and not plugin.get("mustShowInstallationInterstitial")),
            "types": interface.get("capabilities") or [],
        }
        for key, value in {
            "publisher": interface.get("developerName"), "group": interface.get("category"),
            "description": interface.get("shortDescription") or interface.get("longDescription"),
            "version": plugin.get("localVersion") or plugin.get("version"),
            "artwork": World.plugin_artwork(interface, plugin.get("source") or {}),
        }.items():
            if isinstance(value, str) and value:
                fields[key] = value
        if featured_rank is not None:
            fields["featuredRank"] = featured_rank
        return fields

    async def plugin_command(self, conn, params):
        operation, target = params.get("operation"), params.get("target")
        if operation not in ("detail", "install", "uninstall") or not isinstance(target, str):
            raise RpcError(INVALID_PARAMS, "Choose a plugin.")
        if operation == "detail":
            return await self.run_plugin(operation, target)
        async with self.plugin_updates:
            return await self.run_plugin(operation, target)

    async def run_plugin(self, operation, target):
        rpc = self.bridge.app.rpc
        try:
            entry = (await self.plugin_catalogue()).get(target)
            if not entry:
                raise RpcError(INVALID_PARAMS, "This plugin is gone")
            market, plugin, _ = entry
            args = {"pluginName": plugin["name"]}
            if path := market.get("path"):
                args["marketplacePath"] = path
            else:
                args["remoteMarketplaceName"] = market["name"]
            if operation == "detail":
                detail = (await rpc.call("plugin/read", args))["plugin"]
                fields = {"description": detail.get("description") or
                          (plugin.get("interface") or {}).get("longDescription") or ""}
                for key in ("skills", "apps", "mcpServers", "hooks", "scheduledTasks"):
                    fields[key] = [item if isinstance(item, str) else item.get("name") or item.get("eventName")
                                   for item in detail.get(key) or []]
                    fields[key] = [value for value in fields[key] if value]
                return fields
            if operation == "install" and self.plugin_summary(market, plugin)["installable"]:
                await rpc.call("plugin/install", {**args, "installAttemptId": str(uuid4())})
                return {"installed": True}
            if operation == "uninstall" and plugin.get("installed"):
                await rpc.call("plugin/uninstall", {"pluginId": plugin["id"]})
                return {"installed": False}
            raise RpcError(INVALID_PARAMS, "This action is unavailable for the plugin.")
        except RuntimeError as exc:
            raise RpcError(INVALID_PARAMS, app_reason(exc, "Codex couldn’t do it")) from exc
