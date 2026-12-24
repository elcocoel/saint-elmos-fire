#!/usr/bin/env python3
"""Pi JSONL RPC in Fire's existing AHP host, queue, attachment and transcript paths."""
from __future__ import annotations

import asyncio
from contextlib import aclosing, suppress
from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import shutil
import signal
import sys
import tempfile
import time
from types import SimpleNamespace
from uuid import uuid4

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

from fire_engine import mcp_registration
from fire_engine.acp_client import AcpError
from fire_engine.acp_home import AcpHome, AcpHost, Chat, _uri_path
from fire_engine.fire_folder import fire_folder
from fire_engine.settings_files import SettingsFiles, SettingsScope, _read, declared_fields
from fire_engine.settings_schema import form_fields
from pi_schema import app_form
from fire_engine.homes.supervisor import chat_id, split_chat_id
from fire_engine.store_watch import store_changes
from saint_elmo_kit import registry
from saint_elmo_kit.kit_platform import unix_sockets
from saint_elmo_kit.host import INVALID_PARAMS, RpcError
from saint_elmo_kit.retry import retry_part
from saint_elmo_kit.tool_facts import output

from connections.pi import mcp as pi_mcp
from pi_rpc import PiRpc
from pi_native import composer_prompts, read_inventory
from pi_world import (default_model_reading, dialog_options, last_compaction, model_catalog_reading, model_preference_changes,
                      records, session_branch, session_catalog,
                      session_measurements, session_replay, session_tree, session_turns, subagent_details, subagent_rows,
                      usage_cost_breakdown, user_settings, workspace_rows)


def model_id(model):
    return f"{model['provider']}/{model['id']}" if model else None


def model_options(state, models):
    return {"models": {"currentModelId": model_id(state.get("model")), "availableModels": [
        {"modelId": model_id(model), "name": model["name"]} for model in models
    ]}}


def user_agent_dir():
    return Path(os.environ.get("PI_CODING_AGENT_DIR") or Path.home() / ".pi" / "agent").expanduser().resolve()


class PiHome(AcpHome):
    def __init__(self, host, program, state_file):
        # The reusable AHP host uses these capabilities for transcript loading and image packing.
        native = SimpleNamespace(capabilities={"loadSession": True, "promptCapabilities": {"image": True}})
        super().__init__(host, native, "pi", state_file, name="Pi")
        self.program = program
        self.profile_dir = user_agent_dir()
        self.session_store = Path(os.environ.get("PI_CODING_AGENT_SESSION_DIR") or
                                  self.profile_dir / "sessions").expanduser().resolve()
        self.account_scope = hashlib.sha256(os.fsencode(self.session_store)).hexdigest()
        self.native_store = state_file.parent / "native"
        self.usage = {}
        self.children = {}
        self.child_details = {}
        self.external = {}
        self.external_versions = {}
        self.session_index = {}
        self.catalogue_lock = asyncio.Lock()
        self.running = {}
        self.cancelled = set()
        host.requests[mcp_registration.NATIVE_METHOD] = self.register_mcp
        host.requests["x-saint-elmo/world"] = self.inventory
        host.requests["x-saint-elmo/composerPrompts"] = self.list_prompts
        host.requests["x-saint-elmo/sessionTree"] = self.tree_command
        host.requests["x-saint-elmo/settings"] = self.update_settings
        host.requests["x-saint-elmo/piSubagents"] = self.subagent_command

    async def register_mcp(self, conn, params):
        return await pi_mcp.change(self.program, self.profile_dir, params)

    def _runtime(self, folder, native_id=None):
        if native_id is None:
            return PiRpc.open(self.program, folder, "--no-session")
        directory = self.native_store / native_id
        registry.ensure_private_dir(directory)
        return PiRpc.open(self.program, folder, "--session-dir", str(directory), "--session-id", native_id)

    async def start_lane(self, lane):
        await self.list_lane(lane)
        with suppress(AcpError, OSError, TimeoutError):
            async with self._runtime(fire_folder()) as rpc:
                state = await rpc.call("get_state")
                models = (await rpc.call("get_available_models"))["models"]
                self.learn(model_options(state, models), lane=lane)

    async def new_vendor_session(self, lane, folder, key):
        # Allocate a Pi ID even for an empty chat, where Pi intentionally has no journal yet.
        native_id = str(uuid4())
        async with self._runtime(folder, native_id) as rpc:
            state = await rpc.call("get_state")
            if state["sessionId"] != native_id:
                raise AcpError("Pi opened a different session.")
            models = (await rpc.call("get_available_models"))["models"]
        return {"sessionId": native_id, **model_options(state, models)}

    async def set_model(self, chat, model):
        # Fire's per-chat override is applied at native turn startup, before any input.
        if model not in {entry["id"] for entry in self.primary.models}:
            raise AcpError("Pi does not offer that model.")

    def lane_of(self, chat):
        return None if chat.listed else super().lane_of(chat)

    def config_for(self, chat):
        if not chat.listed:
            return super().config_for(chat)
        model = {"type": "string", "title": "Model", "chatMutable": False}
        return {"schema": {"type": "object", "properties": {"model": model}},
                "values": {"model": chat.model} if chat.model else {}}

    async def follow_lists(self):
        root = self.session_store
        def relevant(path):
            return path.suffix == ".jsonl" or path.parent == root

        async with aclosing(store_changes(root, accept=relevant)) as changes:
            async for paths in changes:
                changed = paths if paths and all(path.suffix == ".jsonl" for path in paths) else None
                await self.list_lane(self.primary, changed=changed)

    async def list_lane(self, lane, *, changed=None):
        async with self.catalogue_lock:
            await self._list_recordings(lane, changed)

    async def _list_recordings(self, lane, changed):
        records = await asyncio.to_thread(session_catalog, self.session_store, cache=self.session_index, changed=changed)
        found = {record.id: record for record in records if (lane.key, record.id) not in self.by_vendor
                 or self.by_vendor[(lane.key, record.id)].listed}
        previous = self.external
        removed = previous.keys() - found.keys()
        self.external = found
        for ident in removed:
            self.external_versions.pop(ident, None)
            if chat := self.by_vendor.get((lane.key, ident)):
                self.children.pop(chat.key, None)
                self.child_details.pop(chat.key, None)
                self.drop(chat)
        for record in found.values():
            if previous.get(record.id) == record and changed is not None:
                # A model switch can keep the same summary (message count, title and last activity).
                # Only a loaded chat with a changed recording needs to replay that journal.
                known = self.by_vendor.get((lane.key, record.id))
                if record.path in changed and known is not None and known.loaded:
                    await self.load(known)
                continue
            if (lane.key, record.id) not in self.by_vendor:
                self.add(Chat(f"native-{record.id}", record.id, record.cwd, record.title, listed=True),
                         modified=record.modified)
            else:
                chat = self.by_vendor[(lane.key, record.id)]
                if chat.title != record.title:
                    chat.title = record.title
                self.host.update_session(chat.session, {"title": record.title, "modifiedAt": record.modified,
                    "_meta": {"saint-elmo/sessionIndex": self.session_index_metadata(record)}})
                if chat.loaded:
                    with suppress(OSError):
                        await self.load(chat)

    @staticmethod
    def session_index_metadata(record):
        return {"name": record.name, "messageCount": record.message_count,
                **({"parentChat": chat_id("pi", f"native-{record.parent_id}")} if record.parent_id else {})}

    def summary_metadata(self, chat, writable):
        record = self.external.get(chat.vendor_id)
        return {"saint-elmo/agentRef": {"agent": "pi", "id": chat.vendor_id, "transport": "pi-rpc",
                                             "accountScope": self.account_scope},
                "saint-elmo/tree": {"workspace": str(chat.folder), "workspaceKind": "cwd",
                                   **({"composerPrompts": True} if writable and not chat.listed else {})},
                "saint-elmo/sessionIndex": self.session_index_metadata(record) if record else {},
                "saint-elmo/interactivity": "full" if writable and not chat.listed else "read-only"}

    async def load(self, chat):
        if not chat.listed:
            async with chat.lock:
                if not chat.loaded:
                    sessions = await asyncio.to_thread(session_catalog, self.native_store / chat.vendor_id)
                    if sessions:
                        with suppress(OSError):
                            turns = await asyncio.to_thread(session_turns, sessions[0].path)
                            state = self.host.states[chat.channel]
                            if len(turns) > len(state["turns"]):
                                self.host.emit(chat.channel, {"type": "chat/turnsLoaded", "turns": turns[len(state["turns"]):]})
                        await self.restore_children(chat, sessions[0].path)
                    chat.loaded = True
            return
        async with chat.lock:
            record = self.external.get(chat.vendor_id)
            if record is None:
                return
            try:
                stamp = record.path.stat().st_mtime_ns
                if self.external_versions.get(record.id) == (record.path, stamp):
                    return
                turns, model = await asyncio.to_thread(session_replay, record.path)
            except OSError:
                return
            state = self.host.states.get(chat.channel)
            if state is None:
                return
            chat.model = model
            self.sync_config(chat)
            if state["turns"] != turns:
                if state["turns"]:
                    self.host.emit(chat.channel, {"type": "chat/truncated", "turnId": None})
                if turns:
                    self.host.emit(chat.channel, {"type": "chat/turnsLoaded", "turns": turns})
            await self.restore_children(chat, record.path)
            self.external_versions[record.id] = (record.path, stamp)
            chat.loaded = True

    async def dispatch(self, conn, channel, action, seq):
        chat = self.chats.get(channel)
        kind = action.get("type")
        if chat is not None and chat.listed and kind != "chat/isReadChanged":
            return self.host.reject(conn, channel, action, seq, "This session belongs to another Pi runtime.")
        if chat is not None and kind == "chat/turnCancelled" and chat.task is not None:
            self.cancelled.add(chat.key)
            if rpc := self.running.get(chat.key):
                # Respond to any open dialog independently of the abort acknowledgement.
                for future, _ in chat.permissions.values():
                    if not future.done():
                        future.set_result(None)
                with suppress(AcpError, OSError, TimeoutError):
                    await rpc.call("abort")
                # A slash handler may be waiting on its own promise outside a model run.
                if self.running.get(chat.key) is rpc and chat.task is not None:
                    chat.task.cancel()
            return
        await super().dispatch(conn, channel, action, seq)

    def _readable(self, path):
        return not any(path.resolve().is_relative_to(root) for root in (self.profile_dir, self.session_store, self.native_store)) \
            and super()._readable(path)

    def chat_for(self, address):
        try:
            split = split_chat_id(address) if isinstance(address, str) else None
        except (ValueError, UnicodeError):
            split = None
        if chat := next((chat for chat in self.chats.values() if split == ("pi", chat.session)), None):
            return chat
        raise RpcError(INVALID_PARAMS, "Choose a session listed by this Pi connection.", {"status": 404})

    async def journal_for(self, chat):
        if chat.listed:
            return self.external.get(chat.vendor_id)
        journals = await asyncio.to_thread(session_catalog, self.native_store / chat.vendor_id)
        return next((record for record in journals if record.id == chat.vendor_id), None)

    async def list_prompts(self, _connection, params):
        if params.get("operation") != "list" or params.get("arguments") != {}:
            raise RpcError(INVALID_PARAMS, "Choose a Pi chat to list its prompts.")
        chat = self.chat_for(params.get("target"))
        if chat.listed:
            raise RpcError(INVALID_PARAMS, "This session belongs to another Pi runtime.", {"status": 403})
        try:
            if rpc := self.running.get(chat.key):
                data = await rpc.call("get_commands")
            else:
                # Session-start hooks can inspect the current branch or append entries. Give discovery
                # its own journal and keep the selected chat's native identity and working directory.
                with tempfile.TemporaryDirectory(prefix="pi-prompts-") as directory:
                    flags = ["--session-dir", directory, "--session-id", chat.vendor_id]
                    if record := await self.journal_for(chat):
                        await asyncio.to_thread(shutil.copyfile, record.path, Path(directory) / record.path.name)
                    async with PiRpc.open(self.program, chat.folder, *flags) as rpc:
                        data = await rpc.call("get_commands")
        except (AcpError, OSError, TimeoutError) as exc:
            raise RpcError(INVALID_PARAMS, "Pi could not list prompts for this chat.", {"status": 503}) from exc
        return {"commands": composer_prompts(data["commands"])}

    async def tree_nodes(self, address):
        record = await self.journal_for(self.chat_for(address))
        return await asyncio.to_thread(session_tree, record.path) if record else []

    async def measurements(self, address):
        chat = self.chat_for(address)
        record = await self.journal_for(chat)
        if record is None:
            return [], None
        # Pi may migrate a journal while opening it. Native stats run against a
        # private copy without loading workspace code or connecting MCP servers.
        with tempfile.TemporaryDirectory(prefix="pi-inspect-") as directory:
            copy = Path(directory) / record.path.name
            await asyncio.to_thread(shutil.copyfile, record.path, copy)
            compaction, costs = await asyncio.gather(asyncio.to_thread(last_compaction, copy),
                                                     asyncio.to_thread(usage_cost_breakdown, copy))
            async with PiRpc.open(self.program, chat.folder, "--session", str(copy), "--no-extensions",
                                  "--no-mcp", "--no-skills", "--no-context-files", "--no-prompt-templates") as rpc:
                stats, state = await asyncio.gather(rpc.call("get_session_stats"), rpc.call("get_state"))
        if stats["sessionId"] != chat.vendor_id:
            raise AcpError("Pi opened a different session.")
        stats["sessionFile"] = str(record.path)
        settings = await asyncio.to_thread(user_settings, self.profile_dir / "settings.json")
        warming = settings.get("cacheWarming")
        return session_measurements(address, stats, state, compaction, warming if isinstance(warming, str) else "idle", costs)

    async def tree_command(self, _connection, params):
        args = params.get("arguments")
        if (params.get("operation") != "preview" or not isinstance(args, dict) or set(args) != {"entry"}
                or not isinstance(entry := args["entry"], str) or not entry):
            raise RpcError(INVALID_PARAMS, "Choose a session entry to preview.")
        try:
            rows = await self.tree_nodes(params.get("target"))
        except OSError as exc:
            raise RpcError(INVALID_PARAMS, "Pi could not read this session.", {"status": 503}) from exc
        branch = session_branch(rows, entry)
        if branch is None:
            raise RpcError(INVALID_PARAMS, "Pi does not list this session entry.", {"status": 404})
        return {"entries": branch}

    def settings_form(self):
        """Pi's settings, as the installed Pi lists them (its package's settings.schema.json)."""
        return app_form(self.program, self.profile_dir / "settings.json", lambda path: _read(path, False))

    def settings_files(self, form=None):
        # The Models and Thinking section keeps its own fields (model choices come from Pi's live catalogue).
        fields = {field["id"]: field for field in form_fields(form or self.settings_form())}
        fields.update({field["id"]: field for field in declared_fields("pi", "models")})
        fields.setdefault("defaultProvider", {"id": "defaultProvider", "kind": "text"})
        fields.setdefault("defaultModel", {"id": "defaultModel", "kind": "text"})
        return SettingsFiles("pi", list(fields.values()), (
            SettingsScope("user", "User Settings", self.profile_dir / "settings.json"),
        ))

    async def update_settings(self, _connection, params):
        arguments = params.get("arguments")
        if isinstance(arguments, dict) and isinstance(changes := arguments.get("changes"), dict) and "defaultModelRef" in changes:
            try:
                native = model_preference_changes(changes, self.primary.models)
            except ValueError as exc:
                raise RpcError(INVALID_PARAMS, str(exc)) from exc
            params = {**params, "arguments": {**arguments, "changes": native}}
        return await asyncio.to_thread(lambda: self.settings_files().update(params))

    async def inventory(self, _connection, params):
        kinds = set(params.get("kinds", []))
        chats = tuple(self.chats.values())
        rows = []
        unavailable = []
        if "sessionTasks" in kinds:
            try:
                rows.extend(await self.session_tasks(params.get("chat")))
            except (OSError, RpcError):
                unavailable.append({"source": "x-saint-elmo/world", "reason": "Pi could not read subagent results."})
        native_kinds = kinds & {"plugin", "agentSkill", "mcpServer", "authScope", "nativeCommand"}
        if native_kinds:
            workspace = params.get("workspace")
            folder = next((chat.folder for chat in chats if workspace == f"pi~{chat.folder}"), fire_folder())
            for kind in sorted(native_kinds):
                try:
                    rows.extend(await read_inventory(self.program, folder, kind))
                except (AcpError, OSError, TimeoutError, ValueError):
                    unavailable.append({"source": "x-saint-elmo/world", "reason": f"Pi could not read {kind}."})
        if kinds & {"sessionUsage", "sessionContext"}:
            try:
                usage, context = await self.measurements(params.get("chat"))
                rows.extend(usage)
                if context is not None:
                    rows.append(context)
            except (AcpError, OSError, RpcError, TimeoutError):
                unavailable.append({"source": "x-saint-elmo/world", "reason": "Pi could not inspect this session."})
        if "sessionTreeNode" in kinds:
            address = params.get("chat")
            try:
                nodes = await self.tree_nodes(address)
            except (OSError, RpcError):
                unavailable.append({"source": "x-saint-elmo/world", "reason": "Pi could not read this session."})
            else:
                rows.extend({"kind": "sessionTreeNode", "id": f"{address}:{node['entryId']}",
                             "fields": {**node, "chat": address}} for node in nodes)
        if kinds & {"project", "workspace"}:
            rows.extend(await asyncio.to_thread(workspace_rows, [chat.folder for chat in chats]))
        if "vaultRecord" in kinds:
            for chat in chats:
                native = chat.vendor_id
                external = self.external.get(native)
                stats = self.usage.get(native)
                if external is None and stats is None:
                    continue
                summary = self.host.sessions.get(chat.session)
                if summary is None:
                    continue
                fields = {"agent": "pi", "nativeId": native, "title": chat.title, "cwd": str(chat.folder),
                          "chat": chat_id("pi", chat.session), "lastActiveAt": summary["modifiedAt"]}
                if stats:
                    fields.update(totalTokens=stats["tokens"]["total"], messageCount=stats["totalMessages"])
                if external:
                    fields["createdAt"] = external.timestamp
                rows.append({"kind": "vaultRecord", "id": native, "fields": fields})
        if "settingsForm" in kinds or "settingsScope" in kinds:
            form = await asyncio.to_thread(self.settings_form)
            if "settingsForm" in kinds:
                rows.append({"kind": "settingsForm", "id": "pi~settings", "fields": form})
        if "settingsScope" in kinds:
            [settings] = await asyncio.to_thread(lambda: self.settings_files(form).rows())
            values = settings["fields"]["values"]
            values["modelCatalog"] = model_catalog_reading(self.primary.models)
            values["defaultModelRef"] = default_model_reading(values, self.primary.models)
            rows.append(settings)
        if "appSettings" in kinds:
            values = await asyncio.to_thread(user_settings, self.profile_dir / "settings.json")
            if values:
                rows.append({"kind": "appSettings", "id": "user", "fields": {
                    "scope": "host", "values": values}})
        return {"rows": [row for row in rows if row["kind"] in kinds], **({"unavailable": unavailable} if unavailable else {})}

    def observe_children(self, chat, call, details, at):
        children = self.children.setdefault(chat.key, {})
        call_id = f"{chat.vendor_id}:{call}"
        updates = subagent_rows(call_id, details, at, children)
        if updates:
            task_details = self.child_details.setdefault(chat.key, {})
            task_details.update(subagent_details(call_id, details))
            children.update(updates)
            while len(children) > 100:
                oldest = next(iter(children))
                children.pop(oldest)
                task_details.pop(oldest, None)
            self.host.update_session(chat.session, {"_meta": {"saint-elmo/childWork": dict(children)}})

    async def session_tasks(self, address):
        chat = self.chat_for(address)
        if (record := await self.journal_for(chat)) and chat.key not in self.running:
            await self.restore_children(chat, record.path)
        details = self.child_details.get(chat.key, {})
        groups = {}
        for ident, item in self.children.get(chat.key, {}).items():
            if detail := details.get(ident):
                task = {"id": ident, "name": item["title"], "status": detail["status"],
                        **{key: detail[key] for key in ("model", "source", "signal") if key in detail}}
                for native, field in (("startedAt", "started"), ("settledAt", "finished")):
                    if native in item:
                        task[field] = datetime.fromtimestamp(item[native] / 1000, tz=timezone.utc).isoformat()
                groups.setdefault((ident.rpartition(":")[0], detail["mode"]), []).append(task)
        return [{"kind": "sessionTasks", "id": call, "fields": {
            "chat": address, "target": {"home": "pi", "kind": "chat", "id": address},
            "state": "ready", "category": mode.capitalize(), "tasks": tasks,
        }} for (call, mode), tasks in groups.items()]

    async def subagent_command(self, _connection, params):
        args = params.get("arguments")
        if params.get("operation") != "output" or not isinstance(args, dict) or set(args) != {"taskId"}:
            raise RpcError(INVALID_PARAMS, "Choose a Pi subagent result.")
        chat = self.chat_for(params.get("target"))
        await self.session_tasks(params["target"])
        if detail := self.child_details.get(chat.key, {}).get(args["taskId"]):
            return {key: value for key, value in detail.items() if key != "mode"}
        raise RpcError(INVALID_PARAMS, "Pi does not list this subagent result.", {"status": 404})

    async def restore_children(self, chat, path):
        def read():
            return [message for row in records(path) if row.get("type") == "message"
                    and isinstance(message := row.get("message"), dict) and message.get("role") == "toolResult"
                    and message.get("toolName") == "subagent" and isinstance(message.get("toolCallId"), str)]

        try:
            messages = await asyncio.to_thread(read)
        except OSError:
            return
        for message in messages[-100:]:
            if isinstance(at := message.get("timestamp"), int):
                self.observe_children(chat, message["toolCallId"], message.get("details"), at)

    def display_message(self, chat, turn, event, message_number):
        delta = event.get("assistantMessageEvent") or {}
        kind = {"text_delta": "markdown", "thinking_delta": "reasoning"}.get(delta.get("type"))
        if kind is None or not delta.get("delta"):
            return
        active = self.host.states[chat.channel].get("activeTurn") or {}
        parts = active.get("responseParts") or []
        ident = f"{turn}-pi-{message_number}-{delta['contentIndex']}"
        if any(part["id"] == ident for part in parts if "id" in part):
            self.emit(chat, "delta" if kind == "markdown" else "reasoning", turn, partId=ident, content=delta["delta"])
        else:
            self.emit(chat, "responsePart", turn, part={"id": ident, "kind": kind, "content": delta["delta"]})

    async def dialog(self, chat, turn, rpc, event):
        options, responses = dialog_options(event)
        cancelled = {"type": "extension_ui_response", "id": event["id"], "cancelled": True}
        if not options:
            if event["method"] in ("select", "input", "editor"):
                await rpc.send(cancelled)
            return
        tool = f"pi-dialog:{event['id']}"
        future = asyncio.get_running_loop().create_future()
        chat.permissions[tool] = (future, responses)
        title = event["title"]
        self.emit(chat, "toolCallStart", turn, toolCallId=tool, toolName="pi_dialog", displayName=title)
        self.emit(chat, "toolCallReady", turn, toolCallId=tool, invocationMessage=event.get("message") or title, options=options)
        response = cancelled
        try:
            timeout = event.get("timeout")
            async with asyncio.timeout(timeout / 1000 if isinstance(timeout, (int, float)) and timeout > 0 else None):
                response = responses.get(await future, cancelled)
            await rpc.send(response)
        except TimeoutError:
            pass  # Pi owns the timeout and has already defaulted the dialog.
        finally:
            chat.permissions.pop(tool, None)
            self.emit(chat, "toolCallComplete", turn, toolCallId=tool,
                      result={"success": response is not cancelled, "pastTenseMessage": title})

    async def turn_events(self, chat, turn, rpc, *, slash=False):
        dialogs = set()
        error = None
        message_number = 0
        acknowledged = False
        settled = None
        try:
            while (event := await rpc.events.get()) is not None:
                kind = event.get("type")
                if kind == "fire/promptReply":
                    acknowledged = True
                    if settled is not None or not event["running"]:
                        return bool(settled), error
                elif kind == "agent_start":
                    settled = None
                elif slash and kind == "extension_error" and event.get("event") == "command":
                    error = str(event.get("error") or "The extension could not complete the command.")
                elif slash and kind == "extension_ui_request" and event.get("method") == "notify":
                    self.emit(chat, "responsePart", turn, part={"id": f"pi-notice:{event['id']}", "kind": "markdown",
                                                               "content": event.get("message", "")})
                elif kind == "message_start":
                    message_number += 1
                elif kind == "message_update":
                    self.display_message(chat, turn, event, message_number)
                elif kind == "message_end":
                    message = event.get("message") or {}
                    if message.get("role") == "assistant":
                        error = (message.get("errorMessage") or "Pi could not finish the turn.") \
                            if message.get("stopReason") == "error" else None
                elif kind == "auto_retry_start":
                    self.emit(chat, "responsePart", turn, part=retry_part(
                        event.get("errorMessage"), attempt=event.get("attempt"), limit=event.get("maxAttempts")))
                elif kind == "tool_execution_start":
                    name = event["toolName"]
                    tool = f"pi-tool:{event['toolCallId']}"
                    self.emit(chat, "toolCallStart", turn, toolCallId=tool, toolName=name, displayName=name)
                    self.emit(chat, "toolCallReady", turn, toolCallId=tool, invocationMessage=name, confirmed="not-needed")
                elif kind == "tool_execution_end":
                    name = event["toolName"]
                    blocks = (event.get("result") or {}).get("content") if isinstance(event.get("result"), dict) else None
                    content, cut = output("\n".join(block["text"] for block in blocks or [] if isinstance(block, dict)
                                                    and isinstance(block.get("text"), str)))
                    self.emit(chat, "toolCallComplete", turn, toolCallId=f"pi-tool:{event['toolCallId']}",
                              **({"_meta": cut} if cut else {}),
                              result={"success": not event["isError"], "pastTenseMessage": name,
                                      **({"content": content} if content else {})})
                if kind in ("tool_execution_update", "tool_execution_end") and event.get("toolName") == "subagent":
                    result = event.get("result") or event.get("partialResult") or {}
                    self.observe_children(chat, event["toolCallId"], result.get("details"), time.time_ns() // 1_000_000)
                if kind == "extension_ui_request" and event.get("method") in ("confirm", "select", "input", "editor"):
                    task = asyncio.create_task(self.dialog(chat, turn, rpc, event))
                    dialogs.add(task)
                elif kind == "agent_settled":
                    settled = bool(event["aborted"])
                    if acknowledged:
                        return settled, error
            raise AcpError("Pi closed before the turn settled.")
        finally:
            for task in dialogs:
                if not task.done():
                    task.cancel()
            await asyncio.gather(*dialogs, return_exceptions=True)

    async def prompt(self, chat, turn, message):
        started = time.monotonic()
        kind, error = "turnComplete", None
        try:
            async with self._runtime(chat.folder, chat.vendor_id) as rpc:
                state = await rpc.call("get_state")
                if state["sessionId"] != chat.vendor_id:
                    raise AcpError("Pi opened a different session.")
                model = state.get("model") or {}
                wanted = chat.model or self.primary.model_default
                if wanted and wanted != model_id(model):
                    provider, _, name = wanted.partition("/")
                    model = await rpc.call("set_model", provider=provider, modelId=name)
                blocks = await self.prompt_blocks(message, images="image" in model.get("input", []))
                text = "\n\n".join(block["text"] if block["type"] == "text" else
                                    f"Attached local file: {_uri_path(block['uri'])}" for block in blocks if block["type"] != "image")
                images = [{key: block[key] for key in ("type", "data", "mimeType")}
                          for block in blocks if block["type"] == "image"]
                self.running[chat.key] = rpc
                if chat.key in self.cancelled:
                    kind = "turnCancelled"
                else:
                    # A registered command can wait for a dialog before Pi acknowledges the prompt.
                    # Consume UI requests while preflight runs, then drain the handler's output in order.
                    slash = text.startswith("/")
                    events = asyncio.create_task(self.turn_events(chat, turn, rpc, slash=slash))
                    try:
                        result = await rpc.call("prompt", message=text, timeout=None if slash else 30,
                                                **({"images": images} if images else {}))
                        if result["disposition"] == "handled":
                            # sendUserMessage can start a model run from a handled slash command.
                            running = bool((await rpc.call("get_state")).get("isStreaming"))
                        elif result["disposition"] == "started":
                            running = True
                        else:
                            raise AcpError("Pi queued input without starting a Fire turn.")
                        rpc.events.put_nowait({"type": "fire/promptReply", "running": running})
                        aborted, error = await events
                        kind = "turnCancelled" if aborted or chat.key in self.cancelled else "error" if error else "turnComplete"
                        if result["disposition"] == "started":
                            with suppress(AcpError, OSError, TimeoutError):
                                self.usage[chat.vendor_id] = await rpc.call("get_session_stats")
                    finally:
                        events.cancel()
                        await asyncio.gather(events, return_exceptions=True)
        except asyncio.CancelledError:
            if chat.key not in self.cancelled:
                raise
            kind = "turnCancelled"
        except (AcpError, OSError, TimeoutError) as exc:
            kind, error = "error", str(exc)
        finally:
            self.running.pop(chat.key, None)
            self.cancelled.discard(chat.key)
            chat.task = None
        fields = {"duration": int((time.monotonic() - started) * 1000)}
        if kind == "error":
            fields["part"] = {"kind": "error", "error": {"errorType": "vendor", "message": error[:1000]}}
        self.emit(chat, kind, turn, **fields)
        self.save(chat)
        if kind == "turnComplete":
            self.advance_queue(chat)


async def main():
    homes = Path(os.environ["SAINT_ELMO_HOMES"])
    registry.clear_stale_live(homes, "pi")
    token = registry.new_token()
    sections = json.loads(Path(__file__).with_name("sections.json").read_text(encoding="utf-8"))
    host = AcpHost(token=token, server_info={"name": "pi-fire-bridge", "version": "1.0.0"},
                   profile={"profile": "saint-elmo/1.0", "home": {"id": "pi", "name": "Pi", "agent": "pi"},
                            "capabilities": ["start", "models", "queuePause", "attachments", "attachmentUpload", "where"],
                            # Pi takes MCP servers from its own settings only: Fire puts its window there when
                            # Pi is connected (fire_engine/window_tools.py), so every Pi chat has it
                            "windowTools": True,
                            "dialect": {"otherWriters": "marked"}, "world": 1, "userWritesOnly": True, "sections": sections})
    home = PiHome(host, os.environ["FIRE_PI_CLI"], Path.cwd() / "sessions.json")
    url = await host.serve_unix(registry.socket_path_for(homes, "pi")) if unix_sockets() else await host.serve_tcp()
    registry.write_live(homes, "pi", url=url, token=token, home_version="1.0.0")
    stop = asyncio.Event()
    for sig in (signal.SIGTERM, signal.SIGINT):
        with suppress(NotImplementedError):
            asyncio.get_running_loop().add_signal_handler(sig, stop.set)
    host.spawn(home.start())
    host.spawn(home.follow_lists())
    try:
        await stop.wait()
    finally:
        registry.remove_live(homes, "pi")
        await host.close()


if __name__ == "__main__":
    asyncio.run(main())
