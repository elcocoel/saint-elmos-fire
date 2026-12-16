"""OpenCode world reads beside Fire's proven ACP chat and permission path."""
import asyncio
from collections import defaultdict
from contextlib import aclosing
from datetime import datetime, timezone
import json
import logging
import os
import re
from pathlib import Path
import sys
from urllib.parse import quote

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

from saint_elmo_kit import registry
from saint_elmo_kit.host import CONFLICT, INVALID_PARAMS, NOT_FOUND, RpcError

from fire_engine.acp_home import AcpHome, LIST_EVERY_S, main
from connections.opencode import mcp
from fire_engine.mcp_registration import NATIVE_METHOD
from fire_engine.fire_folder import fire_folder
from fire_engine.homes.supervisor import chat_id
from preferences import cli_preferences
from native import NativeError, NativeHttpError, companion, records
from world import (TERMINAL_ID, child_rows, command_rows, config_scopes, file_rows, integration_rows, iso, mcp_rows, model_ref, model_scopes, permission_scopes, relative_path, plugin_rows, profile_rows, settings_rows,
                   skill_details, skills_rows, task_rows, terminal_rows, usage_rows, vault_rows, workspace_rows)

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


class OpenCodeHome(AcpHome):
    def __init__(self, host, *args, **kwargs):
        super().__init__(host, *args, **kwargs)
        self.native = None
        self.census_lock = asyncio.Lock()
        self.removing = set()
        self.workspace_paths = set()
        host.requests["x-saint-elmo/world"] = self.world
        host.requests["x-saint-elmo/opencodeFiles"] = self.read_file
        host.requests["x-saint-elmo/opencodeWorktrees"] = self.create_worktree
        host.requests["x-saint-elmo/opencodeSession"] = self.edit_session
        host.requests["x-saint-elmo/opencodeTerminal"] = self.terminal
        host.requests[NATIVE_METHOD] = self.register_mcp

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

    async def follow_lists(self, every=LIST_EVERY_S):
        changed = asyncio.Event()

        async def inventory(client):
            while True:
                try:
                    async with aclosing(client.inventory_events()) as stream:
                        async for _ in stream:
                            changed.set()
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
                        self.native = client
                        watcher = asyncio.create_task(inventory(client))
                        try:
                            changed.set()
                            await process.wait()
                        finally:
                            watcher.cancel()
                            await asyncio.gather(watcher, return_exceptions=True)
                except READ_ERRORS:
                    # ACP continues to work with an older CLI, or while the HTTP listener is unavailable.
                    pass
                finally:
                    self.native = None
                await asyncio.sleep(30)

        async with asyncio.TaskGroup() as tasks:
            tasks.create_task(native_reader())
            tasks.create_task(super().follow_lists(every, changed=changed))

    async def list_lane(self, lane):
        async with self.census_lock:
            client = self.native
            if client is not None:
                try:
                    sessions, partial = await client.sessions()
                except READ_ERRORS:
                    pass
                else:
                    self.remember_census(lane, sessions, partial)
                    return
            await super().list_lane(lane)

    def remember_census(self, lane, sessions, partial):
        groups = defaultdict(list)
        for session in sessions:
            sid = session.get("id")
            directory = (session.get("location") or {}).get("directory")
            updated = iso((session.get("time") or {}).get("updated"))
            self.remember_session(lane, sid, directory, session.get("title"), updated)
            if parent := session.get("parentID"):
                groups[parent].append(session)
        hosted = {chat.vendor_id: chat.session for chat in self.chats.values()}
        for native_id, session in hosted.items():
            self.set_children(native_id, session, groups.get(native_id, ()), hosted, partial)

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
            raise RpcError(CONFLICT, "OpenCode did not confirm the terminal action.", {"status": 502}) from exc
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
        client = self.native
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
                    await client.rename_session(route, title.strip())
                    new_title = (await client.get(route))["data"]["title"]
                    chat.title = new_title
                    self.host.emit(chat.session, {"type": "session/titleChanged", "title": new_title})
                    self.host.emit(chat.session, {"type": "session/chatUpdated", "chat": chat.channel, "changes": {"title": new_title}})
                    self.host.update_session(chat.session, {"title": new_title})
                    if chat.key in self.saved:
                        self.save(chat)
                    return {"title": new_title}
                sessions, partial = await client.sessions()
                if partial:
                    raise RpcError(CONFLICT, "OpenCode could not confirm this session's family.", {"status": 503})
                children = defaultdict(list)
                for item in sessions:
                    if item.get("parentID") and isinstance(item.get("id"), str):
                        children[item["parentID"]].append(item["id"])
                deleted = {chat.vendor_id}
                pending = [chat.vendor_id]
                while pending:
                    descendants = set(children[pending.pop()]) - deleted
                    pending.extend(descendants)
                    deleted.update(descendants)
                hosted = [item for item in self.chats.values() if item.vendor_id in deleted]
                if any(item.task is not None or item.lock.locked() for item in hosted):
                    raise RpcError(CONFLICT, "Wait for the session and its subagents to finish.", {"status": 409})
                channels = {item.channel for item in hosted}
                self.removing.update(channels)
                try:
                    await client.delete_session(route)
                    saved = any(item.key in self.saved for item in hosted)
                    for item in hosted:
                        self.saved.pop(item.key, None)
                        self.drop(item)
                    if saved:
                        registry.write_private_json(self.state_file, self.saved)
                finally:
                    self.removing.difference_update(channels)
                return {"deleted": True}
            except NativeHttpError as exc:
                status = 404 if exc.status == 404 else 502
                raise RpcError(NOT_FOUND if status == 404 else CONFLICT, str(exc), {"status": status}) from exc
            except (*READ_ERRORS, KeyError, TypeError) as exc:
                raise RpcError(CONFLICT, "OpenCode did not confirm the session change.", {"status": 502}) from exc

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
                raise NativeError("Choose a Git project")
            created = await client.post("/api/worktree", {"projectID": project, "name": name})
            directory = created.get("directory")
            entries = records(await client.get("/api/worktree", projectID=project))
            if not directory or not any(entry.get("directory") == directory for entry in entries):
                raise NativeError("Worktree unavailable")
        except READ_ERRORS + (KeyError,):
            raise RpcError(-32000, "OpenCode could not confirm the worktree.") from None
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
            result = [*(await asyncio.to_thread(cli_preferences)), *config_scopes(entries, context)] if "settingsScope" in kinds else []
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
            calls.append(read("/api/session", client.sessions()))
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
    asyncio.run(main(home_type=OpenCodeHome, profile=PROFILE))
