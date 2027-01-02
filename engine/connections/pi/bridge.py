#!/usr/bin/env python3
"""Pi JSONL RPC in Fire's existing AHP host, queue, attachment and transcript paths."""
from __future__ import annotations

import asyncio
from contextlib import aclosing, suppress
from datetime import datetime, timezone
import hashlib
from itertools import chain
import json
import logging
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

from fire_engine import connection_features, mcp_registration, window_mcp
from fire_engine.acp_client import AcpError
from fire_engine.acp_dialect import EFFORT, Question, given
from fire_engine.acp_home import AcpHome, AcpHost, Chat, _uri_path, read_settings
from fire_engine.fire_folder import fire_folder
from fire_engine.settings_files import SettingsFiles, SettingsScope, _read, declared_fields
from fire_engine.settings_schema import form_fields
from pi_schema import app_form
from fire_engine.homes.supervisor import chat_id, split_chat_id
from fire_engine.store_watch import store_changes
from saint_elmo_kit import registry
from saint_elmo_kit.attached import with_paths
from saint_elmo_kit.chat_files import Disk, NewestFiles
from saint_elmo_kit.chat_list import Row
from saint_elmo_kit.kit_platform import unix_sockets
from saint_elmo_kit.live_output import LiveOutput
from saint_elmo_kit.host import INVALID_PARAMS, RpcError
from saint_elmo_kit.plain_error import app_reason
from saint_elmo_kit.retry import retry_part
from saint_elmo_kit.tool_facts import asks_meta
from saint_elmo_kit.usage_days import UsageDays

from connections.pi import mcp as pi_mcp
from pi_rpc import PiRpc
from pi_native import composer_prompts, read_inventory
from pi_world import (LEVEL_LABELS, LEVELS, answers, context_usage, default_model_reading, dialog_options, last_compaction,
                      message_text, model_catalog_reading, model_patterns, model_preference_changes, nearest_level, records, session_branch,
                      session_catalog, session_files, session_measurements, session_record, session_replay, session_tree,
                      shortened, subagent_details, subagent_rows, thinking_levels, tool_result, tool_words, turns_missing,
                      usage_by_model, user_settings, workspace_rows)

logger = logging.getLogger("pi-bridge")

CHAT_SERVERS = Path(__file__).with_name("chat_servers.mjs")
#: Pi opened only to write to one of its sessions: none of the user's extensions, servers or context files run.
BARE = ("--no-extensions", "--no-mcp", "--no-skills", "--no-context-files", "--no-prompt-templates")


def model_id(model):
    return f"{model['provider']}/{model['id']}" if model else None


def user_agent_dir():
    return Path(os.environ.get("PI_CODING_AGENT_DIR") or Path.home() / ".pi" / "agent").expanduser().resolve()


class PiHome(AcpHome):
    def __init__(self, host, program, state_file):
        # The reusable AHP host uses these capabilities for transcript loading and image packing.
        native = SimpleNamespace(capabilities={"loadSession": True, "promptCapabilities": {"image": True}})
        self.levels = {}   # a model's id -> the thinking levels Pi offers for it
        self.windows = {}  # a model's id -> its context window
        self.level_default = None
        super().__init__(host, native, "pi", state_file, name="Pi")
        self.program = program
        self.profile_dir = user_agent_dir()
        self.session_store = Path(os.environ.get("PI_CODING_AGENT_SESSION_DIR") or
                                  self.profile_dir / "sessions").expanduser().resolve()
        self.account_scope = hashlib.sha256(os.fsencode(self.session_store)).hexdigest()
        self.native_store = state_file.parent / "native"
        self.usage = {}
        self.usage_days = UsageDays(lambda: chain(session_files(self.session_store), session_files(self.native_store)), answers)
        self.children = {}
        self.child_details = {}
        self.external = {}
        self.external_versions = {}
        self.session_index = {}
        self.running = {}
        self.cancelled = set()
        host.requests[mcp_registration.NATIVE_METHOD] = self.register_mcp
        host.requests["x-saint-elmo/world"] = self.inventory
        host.requests["x-saint-elmo/continue"] = self.carry_on
        host.requests["x-saint-elmo/composerPrompts"] = self.list_prompts
        host.requests["x-saint-elmo/sessionTree"] = self.tree_command
        host.requests["x-saint-elmo/settings"] = self.update_settings
        host.requests["x-saint-elmo/piSubagents"] = self.subagent_command

    async def register_mcp(self, conn, params):
        return await pi_mcp.change(self.program, self.profile_dir, params)

    def chat_servers(self, chat):
        """The environment of a run of this chat, with the tools Fire gives it (chat_servers.mjs)."""
        given = window_mcp.servers(chat=chat_id(os.environ["SAINT_ELMO_HOME_ID"], chat.key)) if os.environ.get("SAINT_ELMO_HOME_ID") else []
        return {**os.environ, "FIRE_CHAT_SERVERS": json.dumps(given)}

    def _runtime(self, folder, native_id=None, *flags, env=None):
        if native_id is None:
            return PiRpc.open(self.program, folder, "--no-session")
        directory = self.native_store / native_id
        registry.ensure_private_dir(directory)
        return PiRpc.open(self.program, folder, "--session-dir", str(directory), "--session-id", native_id, *flags, env=env)

    async def follow_models(self):
        lane = self.primary
        with suppress(AcpError, OSError, TimeoutError):
            async with self._runtime(fire_folder()) as rpc:
                state = await rpc.call("get_state")
                models = (await rpc.call("get_available_models"))["models"]
                self.learn(self.options(state, models), lane=lane)
                self.agents_changed()  # with the levels a new chat can start at
                for chat in self.chats.values():
                    self.read_effort(chat, self.effort_options(self.model_of(chat)))

    def options(self, state, models):
        """What Pi offers a chat, in the form apps list it in (ACP): its models, and the thinking levels as the effort."""
        self.levels, self.level_default = {model_id(model): thinking_levels(model) for model in models}, state.get("thinkingLevel")
        self.windows = {model_id(model): model["contextWindow"] for model in models
                        if type(model.get("contextWindow")) is int}
        current = model_id(state.get("model"))
        return {"models": {"currentModelId": current, "availableModels": [
            {"modelId": model_id(model), "name": model["name"]} for model in models]}, **self.effort_options(current)}

    def effort_options(self, model):
        """Pi's thinking levels for a model that has a choice of them."""
        levels = self.levels.get(model) or []
        return {"configOptions": [] if len(levels) < 2 else [{
            "id": EFFORT, "name": "Effort", "type": "select", "currentValue": nearest_level(self.level_default, levels),
            "options": [{"value": level, "name": LEVEL_LABELS[level]} for level in levels]}]}

    def closest_effort(self, wanted, offered):
        return nearest_level(wanted, offered)

    def root_agents(self):
        [entry] = super().root_agents()
        # Before the first chat, a new one's effort list comes from here.
        for setting in read_settings(self.effort_options(self.primary.model_default)):
            entry["_meta"] = {**entry.get("_meta", {}), "saint-elmo/chatSettings": {"type": "object", "properties": {
                EFFORT: {**self.setting_field(setting), "default": setting["current"]}}}}
        return [entry]

    def model_of(self, chat):
        return chat.model if chat.listed else self.runs_on(chat, "model", self.primary)

    async def new_vendor_session(self, lane, folder, key):
        # Allocate a Pi ID even for an empty chat, where Pi intentionally has no journal yet.
        native_id = str(uuid4())
        async with self._runtime(folder, native_id) as rpc:
            state = await rpc.call("get_state")
            if state["sessionId"] != native_id:
                raise AcpError("Pi opened a different session.")
            models = (await rpc.call("get_available_models"))["models"]
        return {"sessionId": native_id, **self.options(state, models)}

    # Pi takes the chat's own model and thinking level when its next turn starts, before any input (``prompt``); a turn that
    # runs takes them at once.

    async def at_work(self, chat):
        """The Pi that runs this chat's turn, also one that is only starting; None: no turn runs."""
        while chat.task is not None and not chat.finishing and chat.key not in self.running:
            await asyncio.sleep(0.02)
        return self.running.get(chat.key)

    async def set_model(self, chat, model):
        if rpc := await self.at_work(chat):
            provider, _, name = model.partition("/")
            await rpc.call("set_model", provider=provider, modelId=name)
        chat.said.pop(EFFORT, None)  # Pi says at the next turn what it made of it
        self.read_effort(chat, self.effort_options(model))  # another model can have other levels

    async def set_setting(self, chat, key, value):
        if rpc := await self.at_work(chat):
            await rpc.call("set_thinking_level", level=value)

    def lane_of(self, chat):
        return None if chat.listed else super().lane_of(chat)

    def config_for(self, chat):
        if not chat.listed:
            return super().config_for(chat)
        # A chat of Pi's own window: what it ran with, to read.
        props, values = {"model": {"type": "string", "title": "Model", "chatMutable": False}}, {}
        if chat.model:
            values["model"] = chat.model
        if chat.effort:
            props[EFFORT] = self.setting_field(chat.effort, mutable=False)
            if level := self.closest_effort(chat.settings.get(EFFORT), props[EFFORT]["enum"]):
                values[EFFORT] = level
        return {"schema": {"type": "object", "properties": props}, "values": values}

    async def follow_app(self):
        """Pi's own files: a session that is written is read again by itself."""
        self.host.spawn(self.follow_models())
        root = self.session_store
        def relevant(path):
            return path.suffix == ".jsonl" or path.parent == root

        async with aclosing(store_changes(root, accept=relevant)) as changes:
            async for paths in changes:
                written = paths if paths and all(path.suffix == ".jsonl" for path in paths) else None
                if written is None:
                    self.list_changed(self.primary)
                else:
                    await self.primary.list.came(self.read_files(sorted(written)))
                await self.drop_gone(written)

    def can_list(self, lane):
        return True

    def list_lane(self, lane):
        """Pi's own files, the last written first: its RPC and its command line have no list of sessions to ask for."""
        files = NewestFiles(lambda: session_files(self.session_store))

        async def read(before):
            found, below = await files.page(before)
            return await self.read_files([path for _, path in found]), below

        async def search(words, limit):
            found = await files.having(words, lambda _, path: session_record(path, self.session_store),
                                       lambda record: record.title, limit)
            return await self.read_files([record.path for record in found], "search")

        async def one(key):
            native = key.removeprefix("native-")
            found = await files.named(lambda name: native in name)  # Pi names a file after its session
            rows = await self.read_files([found[1]], "one") if found else []
            return next((row for row in rows if row.key == key), None) or await lane.list.passing(key)

        return (self.chat_list(lane, read, self.show_records, search=search, one=one, told=True, answer=120),)

    def list_of(self, channel):
        key = channel.partition(":/")[2]
        return (self.primary.list, key) if self.primary.list and (
            key.startswith("native-") or f"ahp-chat:/{key}" in self.chats) else None

    async def read_files(self, paths, kind="read"):
        """The files' sessions, those of chats begun here left out: they have their own record."""
        def read():
            rows = []
            for path in paths:
                try:
                    stat = path.stat()
                except OSError:
                    continue
                signature = stat.st_ino, stat.st_size, stat.st_mtime_ns
                cached = self.session_index.get(path)
                record = cached[1] if cached and cached[0] == signature else session_record(path, self.session_store)
                if record is not None:
                    rows.append((signature, record))
            return rows
        rows = []
        for signature, record in await self.disk.run(kind, read):
            held = self.external.get(record.id)
            chat = self.by_vendor.get((self.primary.key, record.id))
            if chat is not None and not chat.listed or held is not None and held.path != record.path and held.modified >= record.modified:
                continue
            rows.append(Row(f"native-{record.id}", signature[2], (signature, record), said=signature, text=record.title,
                            first=record.first, spoken=record.spoken))
        return rows

    async def show_records(self, found):
        lane = self.primary
        for signature, record in found:
            previous = self.external.get(record.id)
            self.external[record.id] = record
            self.session_index[record.path] = signature, record
            chat = self.by_vendor.get((lane.key, record.id))
            if chat is None:
                self.add(Chat(f"native-{record.id}", record.id, record.cwd, record.title, listed=True),
                         modified=record.modified)
                continue
            if previous != record:
                chat.title = record.title
                self.host.update_session(chat.session, {"title": record.title, "modifiedAt": record.modified,
                    "_meta": {"saint-elmo/sessionIndex": self.session_index_metadata(record)}})
            if chat.loaded:  # a model switch can keep the same summary: message count, title and last activity
                with suppress(OSError):
                    await self.load(chat)

    async def drop_gone(self, written):
        """A session whose file is deleted leaves the panel. ``written``: the files that changed, None for any."""
        shown = [record for record in self.external.values() if written is None or record.path in written]
        for record in await self.disk.run("gone", lambda: [record for record in shown if not record.path.is_file()]):
            self.primary.list.forget(f"native-{record.id}")
            if chat := self.by_vendor.get((self.primary.key, record.id)):
                self.drop(chat)

    def drop(self, chat):
        super().drop(chat)
        if (record := self.external.pop(chat.vendor_id, None)) is not None:
            self.session_index.pop(record.path, None)
        self.external_versions.pop(chat.vendor_id, None)
        self.children.pop(chat.key, None)
        self.child_details.pop(chat.key, None)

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
                            replay = await asyncio.to_thread(session_replay, sessions[0].path, self.windows, self.pictures)
                            saved = self.host.states[chat.channel]["turns"]
                            if missing := turns_missing(saved, replay.turns):
                                self.show_turns(chat, [*saved, *missing])
                            if missing or not chat.said:
                                self.pi_says(chat, replay.model, replay.level)
                        self.read_effort(chat, self.effort_options(self.model_of(chat)))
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
                replay = await asyncio.to_thread(session_replay, record.path, self.windows, self.pictures)
            except OSError:
                return
            state = self.host.states.get(chat.channel)
            if state is None:
                return
            chat.model = replay.model
            if replay.level:
                chat.settings[EFFORT] = replay.level
            self.read_effort(chat, self.effort_options(chat.model))
            self.sync_config(chat)
            if state["turns"] != replay.turns:
                self.show_turns(chat, replay.turns)
            await self.restore_children(chat, record.path)
            self.external_versions[record.id] = (record.path, stamp)
            chat.loaded = True

    def show_turns(self, chat, turns):
        """Replace the chat's finished turns. Loaded turns go before the ones shown, so those leave first."""
        if self.host.states[chat.channel]["turns"]:
            self.host.emit(chat.channel, {"type": "chat/truncated"})
        if turns:
            self.host.emit(chat.channel, {"type": "chat/turnsLoaded", "turns": turns})

    async def dispatch(self, conn, channel, action, seq):
        chat = self.chats.get(channel)
        kind = action.get("type")
        if kind == "session/titleChanged" and (named := next((c for c in self.chats.values() if c.session == channel), None)):
            return await self.rename(conn, named, action, seq)
        if chat is not None and chat.listed and kind != "chat/isReadChanged":
            return self.host.reject(conn, channel, action, seq, "It is one of Pi's own chats: write in it to carry it on here.")
        await super().dispatch(conn, channel, action, seq)

    async def stop(self, chat, lane):
        self.cancelled.add(chat.key)
        if rpc := self.running.get(chat.key):
            with suppress(AcpError, OSError, TimeoutError):
                await rpc.call("abort")
            # A slash handler may be waiting on its own promise outside a model run.
            if self.running.get(chat.key) is rpc and chat.task is not None:
                chat.task.cancel()

    # ── a chat of Pi's own, carried on here ──

    async def carry_on(self, _conn, params):
        """Pi's own fork of the session, run from here: a session has one writer, so its file stays Pi's."""
        source = self.chats.get(params.get("channel"))
        record = self.external.get(source.vendor_id) if source is not None and source.listed else None
        if record is None:
            raise RpcError(INVALID_PARAMS, "Pi doesn't have this chat any more.")
        await self.load(source)
        native_id, folder = str(uuid4()), record.cwd if record.cwd.is_dir() else fire_folder()
        try:
            async with self._runtime(folder, native_id, *BARE, "--fork", str(record.path)) as rpc:
                if (await rpc.call("get_state"))["sessionId"] != native_id:
                    raise AcpError("Pi opened a different session.")
        except (AcpError, OSError, TimeoutError) as exc:
            raise RpcError(-32000, str(exc) or "Pi didn't answer.") from exc
        chat = Chat(str(uuid4()), native_id, folder, source.title, loaded=True, settings=dict(source.settings),
                    model=source.model if source.model in self.levels else None, continues=source.session)
        self.add(chat, turns=self.host.states[source.channel]["turns"])
        self.read_effort(chat, self.effort_options(self.model_of(chat)))
        self.sync_config(chat)
        self.save(chat)
        return {"session": chat.session, "title": chat.title}

    # ── the title, in Fire and in Pi's own session ──

    async def rename(self, conn, chat, action, seq):
        title = " ".join(action["title"].split()) if isinstance(action.get("title"), str) else ""
        refuse = lambda reason: self.host.reject(conn, chat.session, action, seq, reason)  # noqa: E731
        if chat.listed:
            return refuse("It is one of Pi's own chats. Write in it to carry it on here, then name that one.")
        if not title:
            return refuse("A chat needs a title.")
        try:
            if rpc := self.running.get(chat.key):
                await rpc.call("set_session_name", name=title)
            elif chat.task is None:
                async with chat.lock:
                    # An empty chat has no recording yet: its first turn gives Pi the name (``prompt``).
                    if await self.journal_for(chat):
                        async with self._runtime(chat.folder, chat.vendor_id, *BARE) as rpc:
                            await rpc.call("set_session_name", name=title)
        except (AcpError, OSError, TimeoutError) as exc:
            return refuse(str(exc) or "Pi did not take the title.")
        self.host.accept(conn, chat.session, {**action, "title": title}, seq)
        chat.named = True
        self.set_title(chat, title)

    # ── words sent into a running turn ──

    async def pi_input(self, chat, message, *, images):
        """A message as Pi's RPC takes it: its words with the attached files named, and its images. A file named with ``@`` is
        its path in the words, as Pi's own editor writes it."""
        if "@" in (words := message.get("text") or ""):
            message = {**message, "text": await asyncio.to_thread(with_paths, words, chat.folder)}
        blocks = await self.prompt_blocks(message, images=images)
        text = "\n\n".join(block["text"] if block["type"] == "text" else
                            f"Attached local file: {_uri_path(block['uri'])}" for block in blocks if block["type"] != "image")
        pictures = [{key: block[key] for key in ("type", "data", "mimeType")} for block in blocks if block["type"] == "image"]
        return text, {"images": pictures} if pictures else {}

    def steer_way(self, chat, lane, message):
        return "rpc"

    async def hand_over(self, chat, lane, way, turn, message):
        """Pi takes the words in after the step it is on, and says so then: ``turn_events`` shows them there."""
        while chat.key not in self.running and self.turn_of(chat) == turn:
            await asyncio.sleep(0.02)
        rpc = self.running.get(chat.key)
        if rpc is None or self.turn_of(chat) != turn:
            return False
        text, images = await self.pi_input(chat, message, images=rpc.takes_images)
        # An extension can take the words itself: then no message of the user's follows.
        return True if (await rpc.call("steer", message=text, **images) or {}).get("disposition") == "handled" else None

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
            raise RpcError(INVALID_PARAMS, app_reason(exc if isinstance(exc, AcpError) else None, "Pi could not list prompts for this chat."), {"status": 503}) from exc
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
            compaction, models = await asyncio.gather(asyncio.to_thread(last_compaction, copy),
                                                     asyncio.to_thread(usage_by_model, copy))
            async with PiRpc.open(self.program, chat.folder, "--session", str(copy), "--no-extensions",
                                  "--no-mcp", "--no-skills", "--no-context-files", "--no-prompt-templates") as rpc:
                stats, state = await asyncio.gather(rpc.call("get_session_stats"), rpc.call("get_state"))
        if stats["sessionId"] != chat.vendor_id:
            raise AcpError("Pi opened a different session.")
        stats["sessionFile"] = str(record.path)
        settings = await asyncio.to_thread(user_settings, self.profile_dir / "settings.json")
        warming = settings.get("cacheWarming")
        return session_measurements(address, stats, state, compaction, warming if isinstance(warming, str) else "idle", models)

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
        return model_patterns(app_form(self.program, self.profile_dir / "settings.json", lambda path: _read(path, False)))

    def settings_files(self, form=None):
        # The Models and Thinking section keeps its own fields (model choices come from Pi's live catalogue).
        fields = {field["id"]: field for field in form_fields(form or self.settings_form())}
        fields.update({field["id"]: field for field in declared_fields("pi", "models", reading_options=True)})
        fields.pop("defaultModelRef", None)
        # Written only together, for the default model the user picks.
        fields.update({key: {"id": key, "kind": "text"} for key in ("defaultProvider", "defaultModel")})
        return SettingsFiles("pi", list(fields.values()), (
            SettingsScope("user", "User Settings", self.profile_dir / "settings.json"),
        ))

    async def update_settings(self, _connection, params):
        arguments = params.get("arguments")
        if isinstance(arguments, dict) and isinstance(changes := arguments.get("changes"), dict):
            if changes.keys() & {"defaultProvider", "defaultModel"}:
                raise RpcError(INVALID_PARAMS, "Choose the default model.")
            try:
                document = await asyncio.to_thread(_read, self.profile_dir / "settings.json", False)
                kept = document.lookup(["enabledModels"])[1] if document else ()
                native = model_preference_changes(changes, self.primary.models, kept if isinstance(kept, list) else ())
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
        if "usageReport" in kinds:
            try:
                rows.extend({"kind": "usageReport", "id": key, "fields": fields} for key, fields in await self.usage_days.reports())
            except TimeoutError:
                unavailable.append({"source": "Usage", "reason": "Pi's chats are still being counted."})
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
            values["defaultProvider"] = {**values["defaultProvider"], "state": "read-only"}
            values["enabledModels"]["options"] = values["defaultModelRef"].get("options", [])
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

    async def typed(self, chat, turn, rpc, event):
        """An extension's one line of text (``input``), or its editor of several, on the card every app's questions use."""
        editor = event["method"] == "editor"
        extra = {"multiline": editor, "placeholder": event.get("placeholder"), "defaultValue": event.get("prefill")}
        asked = Question(
            {"questions": [{"id": "answer", "kind": "text", "message": str(event.get("title") or "Question"), "required": False,
                            **{key: value for key, value in extra.items() if value}}]},
            lambda answers: {"value": given(answers.get("answer"))[1] or ""}, {"cancelled": True}, {"cancelled": True})
        with suppress(TimeoutError):  # Pi owns the timeout and has already gone on without an answer.
            async with self.pis_time(event):
                reply = await self.ask(chat, turn, asked)
            await rpc.send({"type": "extension_ui_response", "id": event["id"], **reply})

    @staticmethod
    def pis_time(event):
        timeout = event.get("timeout")
        return asyncio.timeout(timeout / 1000 if isinstance(timeout, (int, float)) and timeout > 0 else None)

    async def dialog(self, chat, turn, rpc, event):
        cancelled = {"type": "extension_ui_response", "id": event["id"], "cancelled": True}
        if chat.key in self.cancelled:  # The user stopped this turn: an extension that goes on asking holds it open.
            return await rpc.send(cancelled)
        if event["method"] in ("input", "editor"):
            return await self.typed(chat, turn, rpc, event)
        options, responses = dialog_options(event)
        if not options:
            if event["method"] == "select":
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
            async with self.pis_time(event):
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
        printed = LiveOutput(lambda action: self.host.emit(chat.channel, {**action, "turnId": turn}))
        tools = {}  # a running call's id -> its arguments: Pi sends them only when it starts
        prompted = False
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
                    if (event.get("message") or {}).get("role") == "user":
                        # The first is the turn's own message; the next ones are those steered in, in their order.
                        if prompted and (waiting := self.steering(chat)):
                            self.taken_in(chat, turn, waiting[0]["id"])
                        prompted = True
                elif kind == "session_info_changed":
                    if (name := event.get("name")) and isinstance(name, str) and name != chat.title:
                        self.set_title(chat, name)
                elif kind == "message_update":
                    self.display_message(chat, turn, event, message_number)
                elif kind == "message_end":
                    message = event.get("message") or {}
                    if message.get("role") == "assistant":
                        error = (message.get("errorMessage") or "Pi could not finish the turn.") \
                            if message.get("stopReason") == "error" else None
                        window = self.windows.get(f"{message.get('provider')}/{message.get('model')}")
                        if message.get("stopReason") not in ("aborted", "error") \
                                and (usage := context_usage(message.get("usage"), window)):
                            self.emit(chat, "usage", turn, usage=usage)
                elif kind == "auto_retry_start":
                    self.emit(chat, "responsePart", turn, part=retry_part(
                        event.get("errorMessage"), attempt=event.get("attempt"), limit=event.get("maxAttempts")))
                elif kind == "compaction_end":
                    if part := shortened(event.get("result") or {}):
                        self.emit(chat, "responsePart", turn, part=part)
                elif kind == "tool_execution_start":
                    name = event["toolName"]
                    tool = f"pi-tool:{event['toolCallId']}"
                    self.emit(chat, "toolCallStart", turn, toolCallId=tool, toolName=name, displayName=name)
                    tools[event["toolCallId"]] = args = event.get("args")
                    words = tool_words(name, args)
                    self.emit(chat, "toolCallReady", turn, toolCallId=tool, invocationMessage=words or name,
                              **({"toolInput": words} if words else {}), **({"_meta": asks} if (asks := asks_meta(args)) else {}),
                              confirmed="not-needed")
                elif kind == "tool_execution_update":
                    printed.so_far(f"pi-tool:{event['toolCallId']}", message_text(event.get("partialResult") or {}))
                elif kind == "tool_execution_end":
                    printed.done(f"pi-tool:{event['toolCallId']}")
                    result, meta = tool_result(event["toolName"], tools.pop(event["toolCallId"], None), event.get("result"),
                                               event["isError"], lambda _, block: self.pictures.keep(block.get("data")))
                    self.emit(chat, "toolCallComplete", turn, toolCallId=f"pi-tool:{event['toolCallId']}",
                              **({"_meta": meta} if meta else {}), result=result)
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
            raise AcpError("Pi stopped before it finished this turn.")
        finally:
            printed.close()
            for task in dialogs:
                if not task.done():
                    task.cancel()
            await asyncio.gather(*dialogs, return_exceptions=True)

    def pi_says(self, chat, model, level):
        """What this chat runs on, by Pi's own state or its journal: the chat shows it."""
        if model:
            chat.said["model"] = model
        chat.said.pop(EFFORT, None)
        if level in (self.levels.get(model) or []):
            chat.said[EFFORT] = level
        self.keep(chat)
        self.read_effort(chat, self.effort_options(model))
        self.sync_config(chat)

    async def apply_effort(self, chat, rpc, state, model):
        """Run at the chat's thinking level. One never chosen is Pi's own, and stays the chat's as it does in Pi."""
        level, levels = state.get("thinkingLevel"), self.levels.get(model) or []
        wanted = nearest_level(chat.settings.get(EFFORT), levels)
        if wanted and wanted != level:
            await rpc.call("set_thinking_level", level=wanted)
            level = wanted
        elif not wanted and level in levels:
            chat.settings[EFFORT] = level
        self.pi_says(chat, model, level)

    def show_context(self, chat, turn, context):
        """What fills the window now, by Pi's own count; it has none between a compaction and the next reply."""
        if isinstance(context, dict) and type(window := context.get("contextWindow")) is int:
            used = context.get("tokens")
            usage = (self.host.states[chat.channel].get("activeTurn") or {}).get("usage") or {}
            self.emit(chat, "usage", turn, usage={
                "inputTokens": 0, "outputTokens": 0, **usage,
                "_meta": {"contextWindow": window, "contextTokens": used if type(used) is int else None}})

    async def prompt(self, chat, turn, message):
        started = time.monotonic()
        kind, error = "turnComplete", None
        try:
            async with self._runtime(chat.folder, chat.vendor_id, "--extension", str(CHAT_SERVERS), env=self.chat_servers(chat)) as rpc:
                state = await rpc.call("get_state")
                if state["sessionId"] != chat.vendor_id:
                    raise AcpError("Pi opened a different session.")
                model = state.get("model") or {}
                wanted = self.model_of(chat)
                if wanted and wanted != model_id(model):
                    provider, _, name = wanted.partition("/")
                    model = await rpc.call("set_model", provider=provider, modelId=name)
                    state = await rpc.call("get_state")
                await self.apply_effort(chat, rpc, state, model_id(model))
                rpc.takes_images = "image" in model.get("input", [])
                text, images = await self.pi_input(chat, message, images=rpc.takes_images)
                self.running[chat.key] = rpc
                if chat.named and state.get("sessionName") != chat.title:
                    await rpc.call("set_session_name", name=chat.title)  # named before Pi had a recording to name
                if chat.key in self.cancelled:
                    kind = "turnCancelled"
                else:
                    # A registered command can wait for a dialog before Pi acknowledges the prompt.
                    # Consume UI requests while preflight runs, then drain the handler's output in order.
                    slash = text.startswith("/")
                    events = asyncio.create_task(self.turn_events(chat, turn, rpc, slash=slash))
                    try:
                        result = await rpc.call("prompt", message=text, timeout=None if slash else 30,
                                                **images)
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
                                self.usage[chat.vendor_id] = stats = await rpc.call("get_session_stats")
                                self.show_context(chat, turn, stats.get("contextUsage"))
                        with suppress(AcpError, OSError, TimeoutError):  # a command or an extension can have changed it
                            state = await rpc.call("get_state")
                            self.pi_says(chat, model_id(state.get("model")), state.get("thinkingLevel"))
                    finally:
                        events.cancel()
                        await asyncio.gather(events, return_exceptions=True)
        except asyncio.CancelledError:
            if chat.key not in self.cancelled:
                raise
            kind = "turnCancelled"
        except (AcpError, OSError, TimeoutError) as exc:
            kind, error = "error", str(exc)
        except Exception as exc:  # noqa: BLE001 - a turn that failed here still ends, and says so
            logger.exception("the turn failed")
            kind, error = "error", str(exc) or "Pi could not finish the turn."
        finally:
            self.running.pop(chat.key, None)
            await self.reply_over(chat)
            self.cancelled.discard(chat.key)
            chat.task, chat.finishing = None, False
        fields = {"duration": int((time.monotonic() - started) * 1000)}
        if kind == "error":
            if "\n\nUse /login" in error:  # which only Pi's own screen has; the rest is where its guides are on the disk
                error = error.partition("\n\n")[0] + " Open Pi in a terminal and use /login."
            fields["part"] = {"kind": "error", "error": {"errorType": "vendor", "message": error[:1000]}}
        self.keep_steered(chat)
        self.end_turn(chat, kind, turn, **fields)
        self.save(chat)  # also one of Pi's own chats, from its first message here


async def main():
    program = os.environ["FIRE_PI_CLI"]
    if not os.access(program, os.X_OK):  # nothing here starts Pi before a message is sent
        raise SystemExit(f"Pi isn't on this computer: {program}")
    homes = Path(os.environ["SAINT_ELMO_HOMES"])
    registry.clear_stale_live(homes, "pi")
    token = registry.new_token()
    sections = json.loads(Path(__file__).with_name("sections.json").read_text(encoding="utf-8"))
    host = AcpHost(token=token, server_info={"name": "pi-fire-bridge", "version": "1.0.0"},
                   profile={"profile": "saint-elmo/1.0", "home": {"id": "pi", "name": "Pi", "agent": "pi"},
                            **connection_features.offers(connection_features.load(Path(__file__).with_name("features.json"))),
                            # Pi takes MCP servers from its own settings only: Fire puts its window there when
                            # Pi is connected (fire_engine/window_tools.py), so every Pi chat has it
                            "windowTools": True,
                            "dialect": {"otherWriters": "marked", "steer": "inject"}, "world": 1, "userWritesOnly": True, "sections": sections})
    home = PiHome(host, program, Path.cwd() / "sessions.json")
    url = await host.serve_unix(registry.socket_path_for(homes, "pi")) if unix_sockets() else await host.serve_tcp()
    registry.write_live(homes, "pi", url=url, token=token, home_version="1.0.0")
    stop = asyncio.Event()
    for sig in (signal.SIGTERM, signal.SIGINT):
        with suppress(NotImplementedError):
            asyncio.get_running_loop().add_signal_handler(sig, stop.set)
    host.spawn(home.start())
    host.spawn(home.follow_app())
    try:
        await stop.wait()
    finally:
        home.closing()
        registry.remove_live(homes, "pi")
        await host.close()


if __name__ == "__main__":
    asyncio.run(main())
