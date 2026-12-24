"""OpenCode in Fire: its chats over its own server (``server_client``, ``server_chats``; over ACP for a version whose server
doesn't carry one), and what stands beside them: its lists, folders, terminals and settings."""
import asyncio
from collections import OrderedDict, defaultdict
from contextlib import aclosing, suppress
from datetime import datetime, timezone
import json
import logging
import os
import re
from pathlib import Path
import sys
from urllib.parse import quote, unquote

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

from saint_elmo_kit import helper_chats, registry
from saint_elmo_kit import usage as usage_shape
from saint_elmo_kit.chat_list import BATCH, ROOM
from saint_elmo_kit.host import CONFLICT, INVALID_PARAMS, NOT_FOUND, RpcError
from saint_elmo_kit.plain_error import app_reason

from fire_engine.acp_client import AcpError
from fire_engine.acp_home import main
from connections.opencode import mcp
from fire_engine.mcp_registration import NATIVE_METHOD
from fire_engine.fire_folder import fire_folder
from fire_engine.homes.supervisor import chat_id
import preferences
from native import NativeError, NativeHttpError, companion, records
from server_chats import ServerChats
from server_client import connect
from world import (TERMINAL_ID, child_rows, command_rows, config_readings, file_rows, integration_rows, iso, mcp_rows, model_choices, model_ref, model_scopes, permission_scopes, plan_limits, relative_path, plugin_rows, profile_rows, settings_rows,
                   settings_scope, skill_details, skills_rows, task_rows, terminal_rows, usage_rows, vault_rows, workspace_rows)

SECTIONS = json.loads(Path(__file__).with_name("sections.json").read_text(encoding="utf-8"))
PROFILE = {"world": 1, "userWritesOnly": True, "sections": SECTIONS}
CATALOG = {
    "mcpServer": ("/api/mcp", mcp_rows),
    "serviceIntegration": ("/api/integration", integration_rows),
    "agentSkill": ("/api/skill", skill_details),
    "nativeCommand": ("/api/command", command_rows),
    "profile": ("/api/agent", profile_rows),
    "plugin": ("/api/plugin", plugin_rows),
    "skillCatalog": ("/api/skill", skills_rows),
    "appSettings": ("/api/config", settings_rows),
}
READ_ERRORS = (NativeError, OSError, TimeoutError, ValueError)


class OpenCodeHome(ServerChats):
    def __init__(self, host, *args, **kwargs):
        super().__init__(host, *args, **kwargs)
        self.reader = None
        self.removing = set()
        self.orphans = OrderedDict()  # sessions of a parent no batch had yet
        self.workspace_paths = set()
        host.requests["x-saint-elmo/world"] = self.world
        host.requests["x-saint-elmo/opencodeFiles"] = self.read_file
        host.requests["x-saint-elmo/opencodeWorktrees"] = self.create_worktree
        host.requests["x-saint-elmo/opencodeSession"] = self.edit_session
        host.requests["x-saint-elmo/opencodeTerminal"] = self.terminal
        host.requests["x-saint-elmo/settings"] = self.update_settings
        host.requests["x-saint-elmo/accountUsage"] = self.account_usage
        host.requests[NATIVE_METHOD] = self.register_mcp
        self.settings_lock = asyncio.Lock()

    async def configuration_files(self, client, entries, workspace):
        """The configuration files OpenCode reads for a workspace, with what it offers for their choices."""
        location = {"location[directory]": str(workspace)}

        async def offered(route, rows):
            with suppress(*READ_ERRORS):
                return rows(records(await client.get(route, **location), envelope=True))
            return []

        models, agents = await asyncio.gather(
            offered("/api/model", model_choices),
            offered("/api/agent", lambda found: [{"value": item["id"], "label": item.get("name") or item["id"]} for item in found
                                                 if isinstance(item.get("id"), str) and item.get("mode") in ("primary", "all")
                                                 and not item.get("hidden")]))
        readings = list(config_readings(entries))
        sources = list(dict.fromkeys(source for source, _ in readings if source))
        return await asyncio.to_thread(preferences.config_files, sources, workspace,
                                       {"model": models, "defaultAgent": agents}), readings

    async def update_settings(self, _connection, params):
        """The user's own change to a setting. An agent never reaches this (settings.opencode.update is `userOnly`)."""
        if params.get("operation") != "update":
            raise RpcError(INVALID_PARAMS, "Choose an editable settings scope.")
        async with self.settings_lock:
            files = [await asyncio.to_thread(preferences.cli_files)]
            if str(params.get("target")).startswith("opencode~config:"):
                source = Path(str(params["target"]).removeprefix("opencode~config:"))
                # The workspace whose configuration this is; the user's own file is the same from every one.
                folders = [self.workspace_folder(None), *sorted(self.workspace_paths)]
                folder = next((folder for folder in folders if folder and source.is_relative_to(folder)), folders[0])
                client = self.native
                try:
                    if client is None:
                        raise NativeError("OpenCode's configuration service is unavailable.")
                    entries = records(await client.get("/api/config", **{"location[directory]": str(folder)}))
                except READ_ERRORS as exc:
                    raise RpcError(INVALID_PARAMS, app_reason(getattr(exc, "said", None), "OpenCode did not say which files it reads."),
                                   {"status": 503}) from None
                files.append((await self.configuration_files(client, entries, folder))[0])
            return await asyncio.to_thread(preferences.update, files, params)

    @property
    def native(self):
        """Fire's own OpenCode server, which the lists are read from: the chats' too, or one beside their ACP."""
        return self.server.own if self.server else self.reader

    async def register_mcp(self, _conn, params):
        workspaces = params.get("workspaces", [])
        if not isinstance(workspaces, list) or not all(isinstance(path, str) and Path(path).is_absolute()
                                                        for path in workspaces):
            raise RpcError(INVALID_PARAMS, "Choose valid OpenCode workspace folders.")
        folders = {fire_folder(), *self.workspace_paths, *(chat.folder for chat in self.chats.values()),
                   *(Path(path) for path in workspaces)}
        return await mcp.change(os.environ.get("OPENCODE_CLI"), folders, params)

    async def dispatch(self, conn, channel, action, seq):
        if channel in self.removing:
            return self.host.reject(conn, channel, action, seq, "This session is being deleted.")
        return await super().dispatch(conn, channel, action, seq)

    async def load(self, chat):
        if chat.channel not in self.removing:
            await super().load(chat)

    def summary_metadata(self, chat, writable):
        return {"saint-elmo/agentRef": {"agent": "opencode", "id": chat.vendor_id, "transport": "opencode"},
                "saint-elmo/tree": {"workspace": str(chat.folder), "workspaceKind": "cwd"},
                "saint-elmo/interactivity": "full" if writable else "read-only"}

    async def follow_app(self):
        """Without its own server for the chats: one beside their ACP, for the lists and what stands beside the chats."""
        if self.server:  # its events move the lists
            return

        async def inventory(client):
            while True:
                try:
                    async with aclosing(client.inventory_events()) as stream:
                        async for _ in stream:
                            self.lists_changed()
                except NativeHttpError as exc:
                    if exc.status in (404, 405):
                        return
                except READ_ERRORS:
                    pass
                await asyncio.sleep(30)

        async def native_reader():
            while True:
                try:
                    async with companion(os.environ["OPENCODE_CLI"]) as (client, process):
                        self.reader = client
                        watcher = asyncio.create_task(inventory(client))
                        try:
                            self.lists_read_anew()
                            await process.wait()
                        finally:
                            watcher.cancel()
                            await asyncio.gather(watcher, return_exceptions=True)
                except READ_ERRORS:
                    # ACP continues to work with an older CLI, or while the HTTP listener is unavailable.
                    pass
                finally:
                    self.reader = None
                await asyncio.sleep(30)

        await native_reader()

    def can_list(self, lane):
        return True  # over its server, or its ACP

    def list_lane(self, lane):
        """The sessions, last changed first: a page of ``/api/session`` at a time, the archived ones after the others; over
        ACP's ``session/list`` while there is no server to ask."""
        acp = super().list_lane(lane)[0] if super().can_list(lane) else None

        async def page(archived, cursor=None, **filters):
            edits = self.edits
            sessions, below = await self.native.session_page(cursor, limit=BATCH, archived=str(archived).lower(), **filters)
            # A server that doesn't know the filter answers with all of them.
            return [self.session_row(lane, session, edits) for session in sessions if isinstance(session.get("id"), str)
                    and ((session.get("time") or {}).get("archived") is not None) == archived], below

        async def read(cursor):
            if cursor is not None and cursor[0] != (self.native is not None):
                raise AcpError("OpenCode's list is read another way now.")
            if self.native is not None:
                rows, below = await page(False, cursor and cursor[1])
            else:
                rows, below = await acp.read(cursor and cursor[1]) if acp else ([], None)
            return rows, below and (self.native is not None, below)

        async def read_archived(cursor):
            return await page(True, cursor) if self.native is not None else ([], None)

        async def show(items):
            listed = [item for item in items if isinstance(item, dict)]
            later = acp.show(listed) if listed else []
            sessions = [item for item in items if not isinstance(item, dict)]
            later += [item for item in sessions if item[0] != self.edits]
            for item in (item for item in sessions if item[0] == self.edits):
                session = item[1]
                directory, updated = (session.get("location") or {}).get("directory"), (session.get("time") or {}).get("updated")
                if not self.remember_session(lane, session["id"], directory, session.get("title"), iso(updated)):
                    later.append(item)
            self.remember_children([session for edits, session in sessions if edits == self.edits])
            if self.server:
                await self.follow_running()
            if any(not isinstance(item, dict) and item[0] != self.edits for item in later):
                self.lists_changed()
            return later

        async def search(words, limit):
            if self.native is None:
                return await lane.list.through(words, limit)
            return [row for archived in (False, True) for row in (await page(archived, search=words))[0]][:limit]

        async def nothing(*_):  # the first list looks among the archived ones too
            return []

        async def one(key):
            sid = next((chat.vendor_id for chat in self.chats.values() if chat.key == key), key.removeprefix("acp-"))
            client = self.native
            if client is None:
                return await lane.list.passing(key)
            try:
                return self.session_row(lane, (await client.get(f"/api/session/{quote(unquote(sid), safe='')}"))["data"], self.edits)
            except NativeHttpError as exc:
                if exc.status == 404:
                    return None
                raise

        marks = helper_chats.marks(Path(__file__).with_name("features.json"))
        chats = self.chat_list(lane, read, show, search=search, one=one, marks=marks)
        return chats, self.chat_list(lane, read_archived, show, search=nothing, after=chats, marks=marks)

    def lists_read_anew(self):
        for chats in self.primary.lists:
            chats.again()

    def session_row(self, lane, session, edits):
        times = session.get("time") or {}
        updated, parent = times.get("updated"), session.get("parentID")
        return self.listed_row(lane, session["id"], updated if type(updated) in (int, float) else 0, session.get("title"),
                               (edits, session), marks={"parentID": parent}, parent=self.key_of(lane, parent) if parent else None)

    def remember_children(self, sessions):
        """The sessions a batch says belong to another: they stand under it. A batch never says that one is gone."""
        for session in sessions:
            if parent := session.get("parentID"):
                self.orphans[session["id"]] = session
                self.orphans.move_to_end(session["id"])
                if self.server:
                    self.server.knows_child(session["id"], parent, session.get("title"))
        groups, hosted = defaultdict(list), {chat.vendor_id: chat.session for chat in self.chats.values()} if self.orphans else {}
        for sid, session in list(self.orphans.items()):
            if session["parentID"] in hosted:
                groups[session["parentID"]].append(self.orphans.pop(sid))
        for native_id, children in groups.items():
            self.set_children(native_id, hosted[native_id], children, hosted, True)
        while len(self.orphans) > ROOM:
            self.orphans.popitem(last=False)

    def drop(self, chat):
        super().drop(chat)
        if self.server:
            self.server.forget(chat.vendor_id)

    def set_children(self, native_id, resource, sessions, hosted, partial):
        summary = self.host.sessions.get(resource)
        if summary is None:
            return
        rows = child_rows(native_id, sessions, hosted)
        previous = (summary.get("_meta") or {}).get("saint-elmo/childWork") or {}
        if partial:
            rows = {**previous, **rows}
        if rows != previous:
            self.host.update_session(resource, {"_meta": {"saint-elmo/childWork": rows}})

    def workspace_folder(self, workspace, *, default=True):
        prefix = "opencode~"
        if isinstance(workspace, str) and workspace.startswith(prefix):
            folder = Path(workspace[len(prefix):])
            if folder.is_absolute() and (folder == fire_folder() or folder in self.workspace_paths or any(chat.folder == folder for chat in self.chats.values())):
                return folder
        return fire_folder() if default else None

    def hosted_chat(self, target):
        return next((chat for chat in self.chats.values() if chat_id("opencode", chat.session) == target), None)

    async def terminal(self, _conn, params):
        operation, target = params.get("operation"), params.get("target")
        arguments = params.get("arguments")
        if not isinstance(target, str) or not isinstance(arguments, dict):
            raise RpcError(INVALID_PARAMS, "Choose an OpenCode session or terminal.")
        if operation == "read":
            limit = arguments.get("limit", 140)
            valid = (set(arguments) <= {"screen", "limit"} and arguments.get("screen", True) is True
                     and type(limit) is int and 1 <= limit <= 140)
        elif operation == "send":
            content, enter = arguments.get("text"), arguments.get("enter", False)
            valid = (set(arguments) <= {"text", "enter"} and isinstance(content, str)
                     and 0 < len(content) <= 8192 and type(enter) is bool)
        else:
            valid = operation in ("create", "open", "close", "attach") and not arguments
        if not valid:
            raise RpcError(INVALID_PARAMS, "Choose a valid terminal action.")

        client = self.native
        if client is None:
            raise RpcError(CONFLICT, "OpenCode's terminal service is unavailable.", {"status": 503})
        try:
            if operation == "create":
                chat = self.hosted_chat(target)
                if not chat or not chat.vendor_id:
                    raise RpcError(NOT_FOUND, "Open a saved OpenCode session first.", {"status": 404})
                route = f"/api/experimental/session/{quote(chat.vendor_id, safe='')}/terminal"
                info = (await client.post(route, {"args": [], "cwd": str(chat.folder), "title": "Terminal", "env": {}}))["data"]
                terminal = next(terminal_rows([info], chat.vendor_id, target, client.terminal_lease), None)
                if terminal is None:
                    raise NativeError("OpenCode did not return the created terminal.")
                return {"terminal": {"handle": terminal["id"], "title": terminal["fields"]["title"]}}

            prefix = f"opencode~{client.terminal_lease}:"
            native_id = target.removeprefix(prefix)
            if not target.startswith(prefix) or not TERMINAL_ID.fullmatch(native_id):
                raise RpcError(NOT_FOUND, "This terminal is no longer available. Reopen it from the list.", {"status": 404})
            route = f"/api/experimental/persistent-pty/{native_id}"
            if operation == "attach":
                snapshot = (await client.get(route + "/snapshot"))["data"]
                info = snapshot["info"]
                if info["status"] != "running":
                    raise RpcError(CONFLICT, "This terminal has stopped.", {"status": 409})
                return {"port": client.port, "id": native_id, "size": info["size"], "tail": info["output"]["tail"],
                        "checkpoint": snapshot["checkpoint"], "ticket": await client.terminal_ticket(route)}
            if operation == "read":
                snapshot = (await client.get(route + "/snapshot"))["data"]
                return {"terminal": {"status": snapshot["info"]["status"],
                                     "tail": snapshot["text"].rstrip("\n").splitlines()[-limit:]}}
            if operation == "close":
                await client.remove_terminal(route)
                try:
                    await client.get(route)
                except NativeHttpError as exc:
                    if exc.status == 404:
                        return {"close": {"ptyKilled": True}}
                    raise
                raise NativeError("OpenCode still lists this terminal.")
            info = (await client.get(route))["data"]
            if operation == "open":
                return {"terminal": {"handle": target, "title": info["title"]}}
            if info["status"] != "running":
                raise RpcError(CONFLICT, "This terminal has stopped.", {"status": 409})
            await client.send_terminal(route, content + ("\r" if enter else ""), info["output"]["tail"])
            return {"send": {"accepted": True}}
        except NativeHttpError as exc:
            if exc.status == 404:
                raise RpcError(NOT_FOUND, "OpenCode no longer lists this session or terminal.", {"status": 404}) from exc
            raise RpcError(CONFLICT, app_reason(exc.said, "OpenCode did not confirm the terminal action."), {"status": 502}) from exc
        except (*READ_ERRORS, KeyError, TypeError, AttributeError) as exc:
            raise RpcError(CONFLICT, "OpenCode did not confirm the terminal action.", {"status": 502}) from exc

    async def edit_session(self, _conn, params):
        operation, target = params.get("operation"), params.get("target")
        arguments = params.get("arguments") or {}
        title = arguments.get("title")
        if (operation not in ("rename", "delete") or
                (operation == "rename" and (set(arguments) != {"title"} or not isinstance(title, str)
                                            or not title.strip() or len(title) > 300)) or
                (operation == "delete" and arguments)):
            raise RpcError(INVALID_PARAMS, "Choose a session and a valid operation.")
        client = self.server.server if self.server else self.native  # where the chat is open, so its windows see it
        if client is None:
            raise RpcError(CONFLICT, "OpenCode's session API is unavailable.", {"status": 503})
        async with self.census_lock:
            chat = self.hosted_chat(target)
            if chat is None:
                raise RpcError(NOT_FOUND, "OpenCode does not list this session.", {"status": 404})
            route = f"/api/session/{quote(chat.vendor_id, safe='')}"
            try:
                info = (await client.get(route))["data"]
                if info.get("parentID") or (info.get("time") or {}).get("archived") is not None:
                    raise RpcError(CONFLICT, "Open an active root session to manage it.", {"status": 409})
                if operation == "rename":
                    new_title = await self.name_in_app(chat, title.strip())
                    self.edits += 1
                    self.set_title(chat, new_title)
                    return {"title": new_title}
                deleted = {chat.vendor_id}
                pending = [chat.vendor_id]
                while pending:
                    parent = pending.pop()
                    sessions, partial = await client.sessions(parentID=parent)
                    if partial:
                        raise RpcError(CONFLICT, "OpenCode could not confirm this session's family.", {"status": 503})
                    descendants = {item["id"] for item in sessions if item.get("parentID") == parent
                                   and isinstance(item.get("id"), str)} - deleted
                    pending.extend(descendants)
                    deleted.update(descendants)
                hosted = [item for item in self.chats.values() if item.vendor_id in deleted]
                if any(item.task is not None or item.lock.locked() for item in hosted):
                    raise RpcError(CONFLICT, "Wait for the session and its subagents to finish.", {"status": 409})
                channels = {item.channel for item in hosted}
                self.removing.update(channels)
                try:
                    await client.delete_session(route)
                    self.edits += 1
                    saved = any(item.key in self.saved for item in hosted)
                    for item in hosted:
                        self.saved.pop(item.key, None)
                        for chats in self.primary.lists:
                            chats.forget(item.key)
                        self.drop(item)
                    if saved:
                        registry.write_private_json(self.state_file, self.saved)
                finally:
                    self.removing.difference_update(channels)
                return {"deleted": True}
            except NativeHttpError as exc:
                if exc.status == 404:
                    raise RpcError(NOT_FOUND, app_reason(exc.said, "OpenCode no longer lists this session."), {"status": 404}) from exc
                raise RpcError(CONFLICT, app_reason(exc.said, "OpenCode did not confirm the session change."), {"status": 502}) from exc
            except (*READ_ERRORS, KeyError, TypeError) as exc:
                raise RpcError(CONFLICT, "OpenCode did not confirm the session change.", {"status": 502}) from exc

    async def name_in_app(self, chat, title):
        client = self.server.server if self.server else self.native
        if client is None:
            raise NativeError("OpenCode's session API is unavailable.")
        route = f"/api/session/{quote(chat.vendor_id, safe='')}"
        await client.rename_session(route, title)
        chat.named = True
        return (await client.get(route))["data"]["title"]

    async def create_worktree(self, _conn, params):
        folder = self.workspace_folder(params.get("target"), default=False)
        name = (params.get("arguments") or {}).get("name")
        if (params.get("operation") != "create" or not folder or not isinstance(name, str)
                or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_-]{0,63}", name)):
            raise RpcError(INVALID_PARAMS, "Use a worktree name with letters, numbers, hyphens or underscores.")
        client = self.native
        if client is None:
            raise RpcError(-32000, "The OpenCode worktree service is unavailable.")
        try:
            location = await client.get("/api/location", **{"location[directory]": str(folder)})
            project = location["project"]["id"]
            if project == "global":
                raise RpcError(INVALID_PARAMS, "OpenCode makes worktrees in Git projects only. Choose one.")
            created = await client.post("/api/worktree", {"projectID": project, "name": name})
            directory = created.get("directory")
            entries = records(await client.get("/api/worktree", projectID=project))
            if not directory or not any(entry.get("directory") == directory for entry in entries):
                raise NativeError("Worktree unavailable")
        except READ_ERRORS + (KeyError,) as exc:
            raise RpcError(-32000, app_reason(getattr(exc, "said", None), "OpenCode could not confirm the worktree.")) from None
        return {"directory": directory}

    async def read_file(self, _conn, params):
        folder = self.workspace_folder(params.get("target"), default=False)
        candidate = relative_path((params.get("arguments") or {}).get("path"))
        if params.get("operation") != "read" or not folder or not candidate:
            raise RpcError(INVALID_PARAMS, "Choose an OpenCode workspace file.")
        client = self.native
        if client is None:
            raise RpcError(-32000, "The OpenCode filesystem is unavailable.")
        try:
            resolved = (folder / candidate).resolve(strict=True)
            if not resolved.is_relative_to(folder.resolve()) or not resolved.is_file() or resolved.stat().st_size > 512 * 1024:
                raise ValueError("File unavailable")
            body = await client.get_bytes("/api/fs/read/" + quote(str(candidate)), **{"location[directory]": str(folder)})
            if len(body) > 512 * 1024 or b"\0" in body:
                raise ValueError("Unsupported file")
            content = body.decode("utf-8")
        except READ_ERRORS:
            raise RpcError(INVALID_PARAMS, "OpenCode could not preview this file as UTF-8 text.") from None
        return {"entries": [{"role": "file", "text": content}]}

    async def account_usage(self, _conn, _params):
        """The limits of the workspace's Go plan. An OpenCode without this route, or nobody signed in: none."""
        if (client := self.native) is None:
            return usage_shape.account(refused="OpenCode's own server isn't running yet.")
        try:
            said = await client.get("/api/experimental/usage/limits", **{"location[directory]": str(fire_folder())})
        except NativeHttpError as exc:
            return usage_shape.account(refused=f"OpenCode gave no limits: {exc}")
        return usage_shape.account(plan_limits(said.get("data")))

    async def world(self, _conn, params):
        rows, unavailable = [], []
        client = self.native
        kinds = set(filter(lambda value: isinstance(value, str), params.get("kinds") or []))
        if client is None:
            return {"rows": [], "unavailable": [{"source": "OpenCode HTTP", "reason": "OpenCode V2 inventory is unavailable."}]}

        async def read(source, call):
            try:
                return await call
            except READ_ERRORS:
                unavailable.append({"source": source, "reason": f"OpenCode did not supply {source}."})
                return None

        async def projects():
            return records(await client.get("/api/project"))

        async def worktrees(project_data):
            semaphore = asyncio.Semaphore(8)
            result = {}

            async def check(project_id):
                async with semaphore:
                    try:
                        result[project_id] = records(await client.get("/api/worktree", projectID=project_id))
                    except READ_ERRORS:
                        unavailable.append({"source": "/api/worktree", "reason": "OpenCode did not supply a worktree list."})

            async def branch(entry):
                async with semaphore:
                    try:
                        vcs = await client.get("/api/vcs", **{"location[directory]": entry["directory"]})
                    except READ_ERRORS:
                        return
                    current = ((vcs.get("data") or {}).get("branch") or {}).get("current")
                    if isinstance(current, str):
                        entry["branch"] = current

            try:
                async with asyncio.timeout(4):
                    await asyncio.gather(*(check(p["id"]) for p in project_data
                                           if p.get("vcs") == "git" and isinstance(p.get("id"), str)))
                    await asyncio.gather(*(branch(entry) for entries in result.values() for entry in entries
                                           if isinstance(entry.get("directory"), str)))
            except TimeoutError:
                unavailable.append({"source": "/api/worktree", "reason": "OpenCode's worktree census was partial."})
            return result

        context = self.workspace_folder(params.get("workspace"))

        async def catalog(kind, route, project):
            value = await read(route, client.get(route, **{"location[directory]": str(context)}))
            if value is None:
                return []
            try:
                return list(project(records(value, envelope=kind != "appSettings")))
            except READ_ERRORS:
                unavailable.append({"source": route, "reason": f"OpenCode returned an unreadable {route} catalogue."})
                return []

        async def tasks():
            selected = params.get("chat")
            hosted = {chat.vendor_id: chat_id("opencode", chat.session) for chat in self.chats.values()}
            native_id = next((ident for ident, hosted_chat in hosted.items() if hosted_chat == selected), None)
            if not native_id:
                return []
            children, partial = await client.sessions(parentID=native_id)
            if partial:
                unavailable.append({"source": "/api/session", "reason": "OpenCode returned a partial subagent census."})
            return list(task_rows(native_id, selected, children, hosted))

        async def terminals():
            target = params.get("chat")
            chat = self.hosted_chat(target)
            if not chat:
                return []
            route = f"/api/experimental/session/{quote(chat.vendor_id, safe='')}/terminal"
            data = records(await client.get(route), envelope=True)
            return list(terminal_rows(data, chat.vendor_id, target, client.terminal_lease))

        async def usage():
            now = datetime.now(timezone.utc)
            since = datetime(now.year, 1, 1, tzinfo=timezone.utc)
            options = {"from": int(since.timestamp() * 1000), "timezone": "UTC", "tools": "detail"}
            stats = (await client.get("/api/experimental/session/stats", **options)).get("data")
            if not isinstance(stats, dict):
                raise NativeError("OpenCode stats unavailable")
            return list(usage_rows(stats))

        async def files():
            workspace = params.get("workspace")
            folder = self.workspace_folder(workspace, default=False)
            if folder is None:
                raise NativeError("OpenCode workspace unavailable")
            listing = records(await client.get("/api/fs/find", query="", limit=500,
                                               **{"location[directory]": str(folder)}), envelope=True)
            try:
                statuses = records(await client.get("/api/vcs/status", **{"location[directory]": str(folder)}), envelope=True)
            except READ_ERRORS:
                statuses = []
            return list(file_rows(listing, workspace, statuses))

        async def models():
            location = {"location[directory]": str(context)}
            model_data, providers, selected = await asyncio.gather(*(client.get(route, **location)
                for route in ("/api/model", "/api/provider", "/api/model/default")))
            return list(model_scopes(records(model_data, envelope=True), records(providers, envelope=True),
                                     model_ref(selected.get("data"))))

        async def configuration():
            value = await read("/api/config", client.get("/api/config", **{"location[directory]": str(context)}))
            if value is None:
                return []
            entries = records(value)
            result = []
            if "settingsScope" in kinds:
                files, readings = await self.configuration_files(client, entries, context)
                result = await asyncio.to_thread(lambda: [
                    *preferences.cli_preferences(),
                    *preferences.config_rows(files, {str(source): values for source, values in readings if source}),
                    *(settings_scope("settingsScope", f"opencode~default:{index}", "OpenCode defaults", values)
                      for index, (source, values) in enumerate(readings) if not source and values)])
            if "permissionScope" in kinds:
                location = await read("/api/location", client.get("/api/location", **{"location[directory]": str(context)}))
                project = (location or {}).get("project") or {}
                project_id = project.get("id")
                saved = await read("/api/permission/saved", client.get("/api/permission/saved", projectID=project_id)) if project_id else None
                result.extend(permission_scopes(entries, records(saved, envelope=True) if saved is not None else None))
            return result

        wants_workspace = bool(kinds & {"project", "workspace"})
        calls = [catalog(kind, *CATALOG[kind]) for kind in sorted(kinds & CATALOG.keys())]
        if "modelScope" in kinds:
            calls.append(read("/api/model", models()))
        if "sessionTasks" in kinds:
            calls.append(read("/api/session", tasks()))
        if "terminal" in kinds:
            calls.append(read("OpenCode terminals", terminals()))
        if "usageReport" in kinds:
            calls.append(read("/api/experimental/session/stats", usage()))
        if "file" in kinds:
            calls.append(read("/api/fs/find", files()))
        if kinds & {"settingsScope", "permissionScope"}:
            calls.append(read("OpenCode configuration", configuration()))
        if wants_workspace or "vaultRecord" in kinds:
            words = str(params.get("query") or "").strip()[:512]
            calls.append(read("/api/session", client.sessions(**({"search": words} if words and not wants_workspace else {}))))
        if wants_workspace:
            calls.append(read("/api/project", projects()))
        answers = list(await asyncio.gather(*calls))
        project_data = (answers.pop() or []) if wants_workspace else []
        if wants_workspace or "vaultRecord" in kinds:
            sessions, partial = answers.pop() or ([], False)
            if partial:
                unavailable.append({"source": "/api/session", "reason": "OpenCode returned a partial session census."})
            if wants_workspace:
                known_worktrees = await worktrees(project_data) if "workspace" in kinds else {}
                locations = workspace_rows(project_data, sessions, known_worktrees)
                if "workspace" in kinds:
                    self.workspace_paths = {Path(record["fields"]["path"]) for record in locations if record["kind"] == "workspace"}
                rows.extend(locations)
            if "vaultRecord" in kinds:
                hosted = {chat.vendor_id: chat_id("opencode", chat.session) for chat in self.chats.values()}
                rows.extend(vault_rows(sessions, hosted))
        rows.extend(record for result in answers for record in (result or []))
        return {"rows": [record for record in rows if record["kind"] in kinds], "unavailable": unavailable}


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO)
    asyncio.run(main(home_type=OpenCodeHome, profile=PROFILE, features=Path(__file__).with_name("features.json"),
                     connect=connect))
