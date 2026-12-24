#!/usr/bin/env python3
"""Copilot's ACP chat bridge with a separate SDK inventory connection."""
import asyncio
from contextlib import aclosing
from datetime import date
import json
import logging
import os
import subprocess
from pathlib import Path
import re
import sys
from uuid import UUID

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

from connections.copilot import mcp
from fire_engine import mcp_registration
from fire_engine.acp_home import AcpHome, main
from fire_engine.homes.supervisor import split_chat_id
from fire_engine.store_watch import store_changes
from saint_elmo_kit.host import INVALID_PARAMS, RpcError
from saint_elmo_kit.retry import retry_part
from diff import changes, file_diff
from timeline import local_activity, read_session_metrics, task_groups, timeline_page, timeline_tool_detail
from world import (NativeError, THEMES, context_metrics, inventory, journal_children, local_session_metadata,
                   native_inventory, row, setting_scopes, usage_metrics)


#: What Copilot puts in its reply, as a chunk of its own, when it tries its request again.
RETRY_SAID = re.compile(r"Info: (?P<error>[^\n]+?)\.? Retrying\.\.\.")


class CopilotHome(AcpHome):
    def __init__(self, host, *args, **kwargs):
        super().__init__(host, *args, **kwargs)
        program = os.environ["FIRE_COPILOT_CLI"]
        self.profile_dir = Path(os.environ.get("COPILOT_HOME") or Path.home() / ".copilot").expanduser().resolve()
        self.journal_stamps = {}
        self.journal_lock = asyncio.Lock()
        self.settings_lock = asyncio.Lock()

        self.program = program
        host.requests["x-saint-elmo/world"] = self.read_inventory
        host.requests["x-saint-elmo/copilotDiff"] = self.diff
        host.requests[mcp_registration.NATIVE_METHOD] = self.register_mcp
        host.requests["x-saint-elmo/copilotSettings"] = self.set_theme
        host.requests["x-saint-elmo/tasks"] = self.task_output
        host.requests["x-saint-elmo/timeline"] = self.timeline
        host.requests["x-saint-elmo/toolDetail"] = self.tool_detail

    @staticmethod
    def retry_in(update, text):
        said = RETRY_SAID.fullmatch(text) if text and update.get("sessionUpdate") == "agent_message_chunk" else None
        return retry_part(said["error"]) if said else None

    async def register_mcp(self, _connection, params):
        try:
            async with self.settings_lock:
                return await asyncio.to_thread(mcp.change, self.program, self.profile_dir, params.get("name"),
                                               params.get("config"), params.get("remove"))
        except (ValueError, OSError, subprocess.SubprocessError):
            raise RpcError(INVALID_PARAMS, "Copilot could not verify the user registration.", {"status": 409}) from None

    def scoped_chat(self, target):
        try:
            split = split_chat_id(target) if isinstance(target, str) else None
        except ValueError:
            return None
        return self.chats.get(split[1].replace("ahp-session:", "ahp-chat:", 1)) if split and split[0] == "copilot" else None

    def workspace(self, address):
        if not isinstance(address, str) or not address.startswith("copilot~"):
            return None
        return next((chat.folder for chat in self.chats.values()
                     if str(chat.folder) == address.removeprefix("copilot~") and self._readable(chat.folder)), None)

    async def diff(self, _connection, params):
        workspace = self.workspace(params.get("target"))
        path = (params.get("arguments") or {}).get("filePath")
        if params.get("operation") == "read" and workspace and isinstance(path, str):
            try:
                if result := await asyncio.to_thread(file_diff, workspace, self._readable, path):
                    return result
            except (OSError, ValueError, subprocess.SubprocessError):
                pass
        raise RpcError(INVALID_PARAMS, "No text diff is available for this file.", {"status": 404})

    async def set_theme(self, _connection, params):
        arguments = params.get("arguments") or {}
        requested = arguments.get("changes") or {}
        theme = requested.get("theme")
        if (params.get("operation") != "theme" or params.get("target") != "copilot~user"
                or set(requested) != {"theme"} or theme not in THEMES):
            raise RpcError(INVALID_PARAMS, "Choose a Copilot theme.")
        try:
            async with self.settings_lock:
                current = (await native_inventory(self.program, {"user.settings.get": {}})).get("user.settings.get")
                if isinstance(current, Exception) or current is None:
                    raise NativeError("Settings unavailable")
                scope = setting_scopes(current)[0]["fields"]
                if scope["revision"] != arguments.get("revision"):
                    raise RpcError(INVALID_PARAMS, "Settings changed in Copilot. Refresh before saving.", {"status": 409})
                result = await native_inventory(self.program, {
                    "user.settings.set": {"settings": {"theme": theme}}, "user.settings.get": {}
                })
                saved = result.get("user.settings.get")
                if (isinstance(result.get("user.settings.set"), Exception) or not isinstance(saved, dict)
                        or (saved.get("settings") or {}).get("theme", {}).get("value") != theme):
                    raise NativeError("Copilot did not confirm the theme")
        except (NativeError, OSError, ValueError, KeyError, TimeoutError, asyncio.IncompleteReadError):
            raise RpcError(INVALID_PARAMS, "Copilot did not confirm the theme.", {"status": 503}) from None
        return {"saved": True}

    async def read_inventory(self, _connection, params):
        kinds = set(params.get("kinds") or [])
        journal_kinds = kinds & {"sessionTasks", "sessionUsage", "sessionContext"}
        if not journal_kinds:
            workspace_id = params.get("workspace")
            workspace = self.workspace(workspace_id)
            result = await inventory(self.program, params, workspace=workspace)
            if "executionEnvironment" in kinds:
                result["rows"].insert(0, row("executionEnvironment", "local", name="Local",
                    group="Local", type="", status="", **({"path": str(workspace)} if workspace else {})))
            if "gitStatus" in kinds and workspace:
                try:
                    info = await asyncio.to_thread(changes, workspace, self._readable)
                    result["rows"].append(row("gitStatus", workspace_id, workspace=workspace_id, **info))
                except (OSError, ValueError, subprocess.SubprocessError):
                    result["unavailable"].append({"source": "git", "reason": "Working-tree changes are unavailable."})
            return result
        target = params.get("chat")
        chat = self.scoped_chat(target)
        if chat is None:
            return {"rows": [], "unavailable": [{"source": "session.tasks.list", "status": 404,
                                                   "reason": "Choose a listed Copilot session."}]}
        rows = []
        try:
            journal = self.journal(chat)
            if "sessionTasks" in kinds:
                groups = await asyncio.to_thread(task_groups, journal) if journal.exists() else ([], [])
                rows.extend(
                    row("sessionTasks", f"{target}:{key}", chat=target, category=label, state="ready", tasks=tasks,
                        target={"home": "copilot", "kind": "chat", "id": target})
                    for (key, label), tasks in zip((("agents", "Subagents"), ("shell", "Shell Commands")), groups)
                )
            if kinds & {"sessionUsage", "sessionContext"}:
                models, context, summary = await asyncio.to_thread(read_session_metrics, journal) if journal.exists() else ({}, {}, {})
                if "sessionUsage" in kinds:
                    quota, activity = None, None
                    if params.get("includeAccount"):
                        quota, activity = await asyncio.gather(
                            inventory(self.program, {"kinds": ["usagePool"]}),
                            asyncio.to_thread(local_activity, self.profile_dir, date.today()),
                        )
                    rows.extend(usage_metrics(target, models, quota, summary=summary, activity=activity))
                if "sessionContext" in kinds:
                    rows.extend(context_metrics(target, context))
        except FileNotFoundError:
            return {"rows": rows}
        except (OSError, ValueError):
            return {"rows": rows, "unavailable": [{"source": "events.jsonl", "reason": "Session records are unavailable."}]}
        return {"rows": rows}

    async def task_output(self, _connection, params):
        chat = self.scoped_chat(params.get("target"))
        task_id = (params.get("arguments") or {}).get("taskId")
        if params.get("operation") != "output" or chat is None or not isinstance(task_id, str) or not 0 < len(task_id) <= 1024:
            raise RpcError(INVALID_PARAMS, "Choose a task in a listed Copilot session.")
        try:
            journal = self.journal(chat)
            groups = await asyncio.to_thread(task_groups, journal)
            task = next((task for group in groups for task in group if task["id"] == task_id), None)
            if task is not None:
                detail = await asyncio.to_thread(timeline_tool_detail, journal, task_id)
                return {"status": task["status"], **({"output": detail["text"]} if detail else {})}
        except (OSError, ValueError):
            pass
        raise RpcError(INVALID_PARAMS, "Task output is unavailable.", {"status": 404})

    def journal(self, chat):
        path = self.profile_dir / "session-state" / str(UUID(chat.vendor_id)) / "events.jsonl"
        if path.resolve() != path:
            raise OSError("Unexpected journal location")
        return path

    async def tool_detail(self, _connection, params):
        session, call = params.get("session"), params.get("toolCallId")
        chat = self.chats.get(session.replace("ahp-session:", "ahp-chat:", 1)) if isinstance(session, str) else None
        if chat is None or not isinstance(call, str) or not 0 < len(call) <= 1024:
            raise RpcError(INVALID_PARAMS, "Choose a tool in a session listed by this connection.")
        try:
            return await asyncio.to_thread(timeline_tool_detail, self.journal(chat), call)
        except (OSError, ValueError):
            raise RpcError(INVALID_PARAMS, "Copilot’s tool detail is unavailable.", {"status": 503}) from None

    async def timeline(self, _connection, params):
        args, target = params.get("arguments"), params.get("target")
        if params.get("operation") != "page" or not isinstance(args, dict) or set(args) - {"before", "limit"}:
            raise RpcError(INVALID_PARAMS, "Choose a timeline page.")
        before, limit = args.get("before"), args.get("limit", 24)
        if (before is not None and (type(before) is not int or before < 1)
                or type(limit) is not int or not 1 <= limit <= 100):
            raise RpcError(INVALID_PARAMS, "Choose a valid timeline cursor and page size.")
        chat = self.scoped_chat(target)
        if chat is None:
            raise RpcError(INVALID_PARAMS, "Choose a session listed by this Copilot connection.", {"status": 404})
        try:
            return await asyncio.to_thread(timeline_page, self.journal(chat), before=before, limit=limit)
        except FileNotFoundError:
            # The native session directory is created by the first turn.
            if not chat.listed:
                return {"items": [], "hasOlder": False, "oldestSequence": None}
            raise RpcError(INVALID_PARAMS, "Copilot's session journal is unavailable.", {"status": 503}) from None
        except (OSError, ValueError):
            raise RpcError(INVALID_PARAMS, "Copilot's session journal is unavailable.", {"status": 503}) from None

    def _readable(self, path):
        return not path.resolve().is_relative_to(self.profile_dir) and super()._readable(path)

    async def read_children(self, chat):
        async with self.journal_lock:
            stamp, children = await asyncio.to_thread(
                journal_children, self.profile_dir, chat.vendor_id, self.journal_stamps.get(chat.key))
            self.journal_stamps[chat.key] = stamp
            if children is not None:
                self.host.update_session(chat.session, {"_meta": {"saint-elmo/childWork": children}})

    async def load(self, chat):
        await super().load(chat)
        await self.read_children(chat)

    async def follow_lists(self):
        async with asyncio.TaskGroup() as tasks:
            tasks.create_task(super().follow_lists())
            tasks.create_task(self.follow_children())

    async def follow_children(self):
        root = self.profile_dir / "session-state"
        def journal(path):
            return path.parent == root or (path.parent.parent == root and path.name == "events.jsonl")

        async with aclosing(store_changes(root, accept=journal)) as changes:
            async for paths in changes:
                if paths is None:
                    chats = [chat for chat in self.chats.values() if chat.loaded or chat.task is not None]
                else:
                    ids = {path.name if path.parent == root else path.parent.name for path in paths}
                    chats = [self.by_vendor[(self.primary.key, ident)] for ident in ids
                             if (self.primary.key, ident) in self.by_vendor]
                for chat in chats:
                    await self.read_children(chat)

    async def prompt(self, chat, turn, message):
        try:
            await super().prompt(chat, turn, message)
        finally:
            await self.read_children(chat)

    def summary_metadata(self, chat, writable):
        return {"saint-elmo/agentRef": {"agent": "copilot", "id": chat.vendor_id, "transport": "acp"},
                "saint-elmo/tree": {"workspace": str(chat.folder), "workspaceKind": "cwd"},
                "saint-elmo/sessionIndex": local_session_metadata(self.profile_dir, chat.vendor_id),
                "saint-elmo/interactivity": "full" if writable else "read-only"}

    def changed_elsewhere(self, chat, updated):
        if updated and updated != chat.updated:
            index = local_session_metadata(self.profile_dir, chat.vendor_id)
            self.host.update_session(chat.session, {"_meta": {"saint-elmo/sessionIndex": {**index, "updated_at": updated}}})
        super().changed_elsewhere(chat, updated)


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO)
    sections = json.loads(Path(__file__).with_name("sections.json").read_text(encoding="utf-8"))
    asyncio.run(main(home_type=CopilotHome, profile={"world": 1, "sections": sections, "toolDetails": 1}))
