"""Read Gemini CLI's native world and retain the shared interactive chat transport."""
import asyncio
import base64
from contextlib import aclosing
from functools import partial
import hashlib
import json
import logging
import os
from pathlib import Path
import re
import subprocess
import sys
import time

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

from fire_engine.acp_client import AcpError
from fire_engine.acp_home import AcpHome, Chat, _uri_path, main, read_models
from fire_engine.acp_agents import program_env
from fire_engine.cli_launch import launch
from fire_engine import acp_dialect, mcp_registration
from fire_engine.connection_setup import open_vendor_terminal
from fire_engine.desktop_platform import opening_allowed
from fire_engine.fire_folder import fire_folder
from fire_engine.homes.supervisor import chat_id
from gemini_sections import advertised_commands, auth_method, checkpoints, hooks, memory_sources, text_file, mcp_servers, model_choices, planned_tasks, readings, recorded_tools, skills
from gemini_inventory import EXTENSION_NAME, HOLDS, agents, answers, extensions, usage_groups
from saint_elmo_kit.attached import named_at
from saint_elmo_kit.chat_files import Disk, NewestFiles
from saint_elmo_kit.chat_list import Row
from saint_elmo_kit.host import INVALID_PARAMS, RpcError
from saint_elmo_kit.plain_error import app_reason
from saint_elmo_kit.retry import retry_part
from saint_elmo_kit.start_reason import start_reason
from saint_elmo_kit.usage_days import UsageDays
from store import Store, picture_at, stamp, uuid
from fire_engine.store_watch import store_changes
from gemini_settings import app_form, config_value, native_workspace_settings, permissions, picked_model, remembered_model, save_model, settings_files, system_paths, workspace_directories
from fire_engine.settings_schema import form_fields

MIRROR = "x-saint-elmo/world"
SECTIONS = json.loads(Path(__file__).with_name("sections.json").read_text(encoding="utf-8"))
PROFILE = {"world": 1, "userWritesOnly": True, "sections": SECTIONS, "dialect": {"otherWriters": "marked"}}


#: What Gemini itself reads of a file it is only pointed to (0.71.1, processSingleFileContent): the same goes in the message.
FILE_MAX, LINES_MAX, LINE_MAX = 20 * 1024 * 1024, 2000, 2000


def embedded(path, link):
    """One attached file with its content, as ACP's embedded resource, in Gemini's own words where there is none to show."""
    kind = link["mimeType"]
    try:
        size = path.stat().st_size
        data = path.read_bytes() if size <= FILE_MAX else b""
    except OSError:
        return link
    resource = {"uri": link["uri"], "mimeType": kind}
    if data and kind != "image/svg+xml" and (kind == "application/pdf" or kind.startswith(("image/", "audio/", "video/"))):
        return {"type": "resource", "resource": {**resource, "blob": base64.b64encode(data).decode()}}
    try:
        lines = data.decode().splitlines()
    except UnicodeDecodeError:
        text = f"Cannot display content of binary file: {path.name}"
    else:
        text = "\n".join(line[:LINE_MAX] for line in lines[:LINES_MAX])
        if len(lines) > LINES_MAX or any(len(line) > LINE_MAX for line in lines):
            text = "[WARNING: This file was truncated]\n\n" + text
        if size > FILE_MAX:
            text = "File size exceeds the 20MB limit."
    return {"type": "resource", "resource": {**resource, "mimeType": kind if kind.startswith("text/") else "text/plain", "text": text}}


def row(kind, identity, /, **fields):
    return {"kind": kind, "id": identity, "fields": fields}


#: What Gemini CLI says as a thought when it tries its request again (handleRetryAttempt in its ACP session).
RETRY_SAID = re.compile(r"\[Retry (?P<attempt>\d+)/(?P<limit>\d+)\] (?P<error>.+)\. Retrying in \d+s\.\.\.", re.DOTALL)


#: What Gemini CLI writes in a call's words for each picture a server's tool gave it.
PICTURED = re.compile(r"^\[Image: (image/[\w.+-]+)\]$", re.M)


class GeminiHome(AcpHome):
    forgets_on_load = True  # seen with 0.74.1: a chat of another model answers session/load with "auto", and runs on it

    def __init__(self, *args, **kwargs):
        self.catalogue = Store(Path(os.environ.get("GEMINI_CLI_HOME") or Path.home()) / ".gemini")
        self.offer_remember = os.environ.get("FIRE_GEMINI_REMEMBER_MODEL") != "off"
        self.saved_model = remembered_model(self.catalogue.config) if self.offer_remember else None
        self.model_cache_expires = 0.0
        self.records = {}
        self.usage_days = UsageDays(self.catalogue.walk, lambda path: answers(self.catalogue.messages(path)), **HOLDS)
        self.native_commands = {}
        self.last_native_commands = {}
        self.config_lock = asyncio.Lock()
        super().__init__(*args, **kwargs)
        self.host.requests[mcp_registration.NATIVE_METHOD] = self.register_mcp
        self.host.requests[MIRROR] = self.world
        self.host.requests["x-saint-elmo/settings"] = self.update_settings
        self.host.requests["x-saint-elmo/extensions"] = self.set_extension
        self.host.requests["x-saint-elmo/auth"] = self.launch_auth
        self.host.requests["x-saint-elmo/memory"] = self.read_memory

    async def register_mcp(self, _connection, params):
        try:
            async with self.config_lock:
                return await asyncio.to_thread(mcp_registration.gemini_mcp.change,
                    os.environ[program_env(self.agent)], self.catalogue.config, system_paths(),
                    params.get("name"), params.get("config"), params.get("remove"))
        except (OSError, ValueError, subprocess.SubprocessError):
            raise RpcError(INVALID_PARAMS, "Gemini CLI could not verify the user registration.", {"status": 409}) from None

    def root_agents(self):
        agents = super().root_agents()
        if self.offer_remember:
            meta = agents[0].setdefault("_meta", {})
            meta["saint-elmo/defaultHeldBy"] = "app"
            if self.saved_model:
                meta["saint-elmo/defaultModel"] = self.saved_model
        return agents

    def config_for(self, chat):
        config = super().config_for(chat)
        if self.offer_remember and chat.listed and not self.primary.models:  # what Gemini offers isn't known yet
            values = {"model": chat.model} if chat.model else {}
            ids = list(dict.fromkeys(value for value in (chat.model, self.saved_model) if value))
            model = {"type": "string", "title": "Model", "enum": ids, "chatMutable": False}
            config = {"schema": {"type": "object", "properties": {"model": model}}, "values": values}
        if not self.offer_remember or not config:
            return config
        properties = config["schema"]["properties"]
        if "model" in properties:
            properties["remember:model"] = {**properties["model"], "title": "Remember model for future sessions"}
            properties["remember:model"].pop("default", None)
            if self.saved_model:
                config["values"]["remember:model"] = self.saved_model
        return config

    def will_say(self, chat):
        return not chat.listed and super().will_say(chat)  # a chat of its files is opened with a message, not for a look

    async def new_vendor_session(self, lane, folder, key):
        result = await super().new_vendor_session(lane, folder, key)
        # 0.71.1 caches loadSettings(cwd) for ten seconds in the ACP process.
        # If we just changed the effective user model, switch the newly created
        # session through ACP before publishing it. Workspace/env overrides win.
        if time.monotonic() < self.model_cache_expires and not os.environ.get("GEMINI_MODEL"):
            layers = native_workspace_settings(self.catalogue.config, folder)
            effective = next((v for path in reversed(layers) if isinstance(v := config_value(path, "model", "name"), str)), None)
            models = result.get("models") or {}
            if (effective and effective == self.saved_model and models.get("currentModelId") != effective
                    and any(m.get("modelId") == effective for m in models.get("availableModels", []))):
                await lane.client.call("session/set_model", {"sessionId": result["sessionId"], "modelId": effective})
                models["currentModelId"] = effective
        return result

    def learn(self, result, *, new=True, lane=None):
        # A new native default belongs to future sessions. Keep the previous
        # model on open chats that were using the old default implicitly.
        lane = lane or self.primary
        found = read_models(result or {}) if self.offer_remember and new else None
        if found and found[1] and lane.model_default and found[1] != lane.model_default:
            for chat in self.chats.values():
                if chat.lane == lane.key and not chat.listed and chat.model is None:
                    chat.model = lane.model_default
                    if chat.key in self.saved:
                        self.save(chat)
        return super().learn(result, new=new, lane=lane)

    def summary_metadata(self, chat, writable):
        interactivity = "full" if writable else "read-only"
        return {
            "saint-elmo/agentRef": {"agent": self.agent, "id": chat.vendor_id, "transport": "gemini-cli",
                                  "accountScope": self.catalogue.scope(chat.folder)},
            "saint-elmo/tree": {"workspace": str(chat.folder)},
            "saint-elmo/interactivity": interactivity,
        }

    def _readable(self, path):
        return not Path(os.path.realpath(path)).is_relative_to(self.catalogue.config) and super()._readable(path)

    async def show(self, chat):
        """A chat from Gemini's files is whole as it is read: Gemini opens it with the user's next message, not for a look."""
        if not chat.listed:
            await super().show(chat)

    async def look(self, chat):
        if not chat.listed:
            await super().look(chat)

    def played_back(self, chat, turns):
        """Gemini plays a chat back with its own notes among the words (``[Function Call: …]``): its file is the chat."""
        record = self.records.get(chat.vendor_id)
        return record.turns(self.pictures) if record else turns

    def call_pictures(self, chat, tool, facts):
        """Gemini says of a tool's pictures only that there are some; its own file of the chat has them, a moment later."""
        told = PICTURED.findall(acp_dialect.tool_text(facts, {}))
        found = [self.pictures.later(f"{chat.vendor_id}:{tool}:{index}", kind, partial(self.picture_of, chat.vendor_id, tool, index))
                 for index, kind in enumerate(told)]
        return found or super().call_pictures(chat, tool, facts)

    def picture_of(self, session, tool, index):
        record = self.records.get(session)
        path = record.path if record else next(path for _, path in self.catalogue.walk() if path.rpartition(".")[0].endswith(session[:8]))
        return picture_at(Path(path), None, index, tool)

    async def dispatch(self, conn, channel, action, seq):
        chat = self.chats.get(channel)
        changes = action.get("config") if action.get("type") == "chat/configChanged" else None
        if isinstance(changes, dict) and "remember:model" in changes:
            model = changes["remember:model"]
            lane = self.lane_of(chat) if chat else None
            if (not self.offer_remember or not lane or not lane.model_how or set(changes) != {"remember:model"}
                    or model not in [entry["id"] for entry in lane.models]):
                return self.host.reject(conn, channel, action, seq, "Choose a model available in this chat.")
            async with self.config_lock:
                if chat.task is not None:
                    self.pick(chat, {"model": model})
                else:
                    try:
                        await self.load(chat)
                        await self.choose(chat, "model", model)
                    except (AcpError, TimeoutError, OSError):
                        return self.host.reject(conn, channel, action, seq, "Gemini CLI could not change the chat’s model.")
                    chat.model = model
                    self.sync_config(chat)
                if chat.key in self.saved:
                    self.save(chat)
                try:
                    await asyncio.to_thread(save_model, self.catalogue.config, model)
                except (RpcError, ValueError, OSError):
                    return self.host.reject(conn, channel, action, seq,
                                            "Changed for this chat only")
                self.model_cache_expires = time.monotonic() + 10
                self.refresh_model_preference()
                return self.host.accept(conn, channel, action, seq)
        return await super().dispatch(conn, channel, action, seq)

    async def prompt_blocks(self, message, *, images, folder=None):
        """Gemini asks the user before it reads a file outside the chat's folder, and it can't be given one more folder
        for one chat. A file the user attached goes in the message itself instead: no folder is opened to it. So does one the user named with ``@``."""
        blocks = await AcpHome.prompt_blocks(message, images=images, folder=folder)
        for at, block in enumerate(blocks):
            path = _uri_path(block["uri"]) if block["type"] == "resource_link" else None
            if path is not None and (Path(os.path.realpath(path)).is_relative_to(os.path.realpath(self.store))
                                     or named_at(message.get("text") or "", block["uri"])):
                blocks[at] = await asyncio.to_thread(embedded, path, block)
        return blocks

    def update(self, lane, params):
        notice = params.get("update") or {}
        identifier = uuid(params.get("sessionId"))
        if identifier and notice.get("sessionUpdate") == "available_commands_update":
            commands = advertised_commands(notice.get("availableCommands"))
            self.native_commands[identifier] = commands
            self.last_native_commands = commands
            # The notification can precede add() after session/new. Keep a
            # bounded set for the sessions the one native connection advertises.
            if len(self.native_commands) > 256:
                self.native_commands.pop(next(iter(self.native_commands)))
        super().update(lane, params)

    @staticmethod
    def retry_in(update, text):
        said = RETRY_SAID.fullmatch(text) if text and update.get("sessionUpdate") == "agent_thought_chunk" else None
        return retry_part(said["error"], attempt=int(said["attempt"]), limit=int(said["limit"])) if said else None

    async def follow_app(self):
        """Gemini's own files: a chat that is written is read again by itself."""
        config = self.catalogue.config

        def relevant(path):
            parts = path.relative_to(config).parts
            return (parts[0] == "tmp" and (len(parts) <= 3 or parts[2] == "chats")
                    or parts in (("projects.json",), ("settings.json",)))

        async with aclosing(store_changes(config, accept=relevant, inside=("tmp",))) as changes:
            async for paths in changes:
                self.refresh_model_preference()
                written = set()
                for path in paths or ():
                    parts = path.relative_to(config).parts
                    if len(parts) == 4 and parts[3].startswith("session-"):
                        written.add(path)
                    elif len(parts) > 4:  # a subagent's: the chat it works for shows it
                        written.update(record.path for record in self.records.values()
                                       if record.id == parts[3] and record.path.parent == config.joinpath(*parts[:3]))
                    elif parts != ("settings.json",) and len(parts) < 4:
                        paths = None
                        break
                if paths is None:
                    self.list_changed(self.primary)
                try:
                    if written:
                        await self.primary.list.came(self.read_files(sorted(written)))
                    await self.drop_gone(None if paths is None else written)
                except OSError as exc:
                    logging.warning("a changed Gemini chat didn't read (%s)", exc)
                    self.list_changed(self.primary)

    def refresh_model_preference(self):
        if not self.offer_remember:
            return
        saved = remembered_model(self.catalogue.config)
        if saved != self.saved_model:
            self.saved_model = saved
            self.agents_changed()
            for chat in self.chats.values():
                self.sync_config(chat)

    def can_list(self, lane):
        return True

    def list_lane(self, lane):
        """Gemini's own files, the last written first: its ACP lists one folder's sessions."""
        files = NewestFiles(self.catalogue.walk)

        async def read(before):
            found, below = await files.page(before)
            return await self.read_files([path for _, path in found]), below

        async def search(words, limit):
            def of(_when, path):
                return next(iter(self.catalogue.sessions([path])), None)
            found = await files.having(words, of, lambda one: one[0].title, limit)
            return [self.file_row(*one) for one in found]

        async def one(key):
            native = key.removeprefix("native-")
            found = uuid(native) and await files.named(lambda name: name.rpartition(".")[0].endswith(native[:8]))
            rows = await self.read_files([found[1]], "one") if found else []
            return next((row for row in rows if row.key == key), None)

        return (self.chat_list(lane, read, self.show_records, search=search, one=one, told=True, answer=120),)

    def list_of(self, channel):
        key = channel.partition(":/")[2]
        return (self.primary.list, key) if self.primary.list and (
            key.startswith("native-") or f"ahp-chat:/{key}" in self.chats) else None

    async def read_files(self, paths, kind="read"):
        return [self.file_row(*one) for one in await self.disk.run(kind, lambda: list(self.catalogue.sessions(paths)))
                if (held := self.records.get(one[0].id)) is None or held.path == one[0].path
                or (one[0].updated or "", one[0].path.suffix) > (held.updated or "", held.path.suffix)]

    def file_row(self, record, children):
        known = self.by_vendor.get((self.primary.key, record.id))
        return Row(known.key if known else f"native-{record.id}", record.written[1], (record, children),
                   said=(record.written, tuple((child.id, child.title) for child in children)), text=record.title,
                   first=record.first_prompt, spoken=record.spoken)

    def show_records(self, found):
        for record, children in found:
            chat = self.by_vendor.get((self.primary.key, record.id))
            old = self.records.get(record.id)
            self.records[record.id] = record
            if chat is None:
                chat = Chat(f"native-{record.id}", record.id, record.folder, record.title, listed=True,
                            model=record.model if self.offer_remember else None)
                self.add(chat, turns=record.turns(self.pictures), modified=record.updated)
            elif not chat.listed or chat.loaded and not self.written_elsewhere(chat, record):
                self.app_title(chat, record.title)
            elif record != old:
                if self.offer_remember:
                    chat.model, chat.said = record.model, {}
                    self.sync_config(chat)
                chat.loaded = False  # Gemini reads its file again before the next message
                self.host.emit(chat.channel, {"type": "chat/truncated"})
                self.host.emit(chat.channel, {"type": "chat/turnsLoaded", "turns": record.turns(self.pictures)})
                self.host.update_session(chat.session, {"title": record.title,
                                                       "modifiedAt": record.updated or self.host.sessions[chat.session]["modifiedAt"]})
            fields = {child.id: {"kind": "agent", "state": "unverifiable", "membership": "settled",
                                 "title": child.title} for child in children}
            if children or (self.host.sessions[chat.session].get("_meta") or {}).get("saint-elmo/childWork"):
                self.host.update_session(chat.session, {"_meta": {"saint-elmo/childWork": fields}})

    def written_elsewhere(self, chat, record):
        """Has Gemini's own window written on in a chat that is open here? Then its file has more turns than the chat."""
        return chat.task is None and len(record.turns(self.pictures)) > len(self.host.states[chat.channel]["turns"])

    async def drop_gone(self, written):
        """A chat whose file is deleted leaves the panel. ``written``: the files that changed, None for any."""
        shown = [record for record in self.records.values() if written is None or record.path in written]
        homes = dict(await self.disk.run("gone", lambda: list(self.catalogue.homes()))) if written is None else {}
        gone = await self.disk.run("gone", lambda: [record for record in shown if not record.path.is_file()
                                                or written is None and homes.get(record.path.parent) != record.folder])
        for record in gone:
            chat = self.by_vendor.get((self.primary.key, record.id))
            if chat is not None:
                self.primary.list.forget(chat.key)
            if chat is not None and chat.listed:
                self.drop(chat)
            else:
                self.records.pop(record.id, None)

    def drop(self, chat):
        super().drop(chat)
        if (record := self.records.pop(chat.vendor_id, None)) is not None:
            self.catalogue.forget(record)

    def settings_folders(self):
        return {*self.catalogue.projects(), *(chat.folder for chat in self.chats.values())}

    def settings_form(self):
        """Gemini's settings, as the installed Gemini lists them (read once per version)."""
        return picked_model(app_form(self.catalogue, self.settings_folders(), os.environ.get(program_env(self.agent))))

    def settings_files(self, form=None):
        return settings_files(self.catalogue, self.settings_folders(), form_fields(form or self.settings_form()),
                              [{"value": model["id"], "label": model.get("name") or model["id"]} for model in self.primary.models])

    async def update_settings(self, _conn, params):
        async with self.config_lock:
            return await asyncio.to_thread(lambda: self.settings_files().update(params))

    def extension_folder(self, workspace):
        fallback = fire_folder().resolve()
        folders = {*self.catalogue.projects(), *(chat.folder for chat in self.chats.values()), fallback}
        return next((folder for folder in folders if f"gemini~{folder}" == workspace), None)

    async def set_extension(self, _conn, params):
        target, arguments = params.get("target"), params.get("arguments")
        name = target.removeprefix("gemini~") if isinstance(target, str) and target.startswith("gemini~") else ""
        if params.get("operation") != "setEnabled" or not EXTENSION_NAME.fullmatch(name):
            raise RpcError(INVALID_PARAMS, "Choose an installed extension.")
        if not isinstance(arguments, dict) or set(arguments) != {"workspace", "enabled"} or type(arguments["enabled"]) is not bool:
            raise RpcError(INVALID_PARAMS, "Choose a Gemini workspace and an activation state.")
        folder = self.extension_folder(arguments["workspace"])
        if folder is None:
            raise RpcError(INVALID_PARAMS, "Choose a Gemini workspace.")
        enabled = arguments["enabled"]
        async with self.config_lock:
            before = dict(extensions(self.catalogue, folder)).get(name)
            if before is None:
                raise RpcError(INVALID_PARAMS, "Gemini CLI does not list this extension.")
            if before["enabled"] is enabled:
                return {"saved": True}
            process = None
            try:
                argv, env = launch([os.environ[program_env(self.agent)], "extensions",
                                    "enable" if enabled else "disable", "--scope", "workspace", name], app="gemini")
                process = await asyncio.create_subprocess_exec(*argv, cwd=folder, env=env,
                    stdin=asyncio.subprocess.DEVNULL, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.STDOUT)
                printed, _ = await asyncio.wait_for(process.communicate(), 15)
            except (OSError, TimeoutError, ValueError):
                raise RpcError(-32000, "Gemini CLI did not confirm the extension change.") from None
            finally:
                if process is not None and process.returncode is None:
                    try:
                        process.kill()
                    except ProcessLookupError:
                        pass
                    await process.wait()
            after = dict(extensions(self.catalogue, folder)).get(name)
            if process.returncode != 0 or not after or after["enabled"] is not enabled:
                said = start_reason(printed.decode("utf-8", "replace")) if process.returncode else ""
                raise RpcError(-32000, app_reason(said, "Gemini CLI did not save the extension change."))
        return {"saved": True}

    async def launch_auth(self, _conn, params):
        if params.get("operation") != "launch" or params.get("target") != "gemini~auth" or params.get("arguments") != {}:
            raise RpcError(INVALID_PARAMS, "Choose Gemini's authentication flow.")
        if not opening_allowed():
            raise RpcError(-32000, "Opening a terminal is unavailable in this Fire session.")
        profile = {key: os.environ[key] for key in (
            "GEMINI_CLI_HOME", "GEMINI_CLI_SYSTEM_SETTINGS_PATH", "GEMINI_CLI_SYSTEM_DEFAULTS_PATH",
        ) if key in os.environ}
        try:
            await open_vendor_terminal([os.environ[program_env(self.agent)]], profile, token=params.get("activationToken"))
        except (OSError, RuntimeError):
            raise RpcError(-32000, "The terminal didn’t open") from None
        return {"opened": True}

    async def read_memory(self, _conn, params):
        arguments = params.get("arguments")
        if params.get("operation") != "read" or not isinstance(arguments, dict) or set(arguments) != {"workspace"}:
            raise RpcError(INVALID_PARAMS, "Choose a workspace memory file.")
        folder = self.extension_folder(arguments["workspace"])
        if folder is None:
            raise RpcError(INVALID_PARAMS, "Choose a Gemini workspace.")

        def read():
            for path, _ in memory_sources(self.catalogue.config, folder):
                if params.get("target") == f"gemini~{path}":
                    return text_file(path, 512 * 1024)
            return None

        text = await asyncio.to_thread(read)
        if text is None:
            raise RpcError(INVALID_PARAMS, "Gemini CLI memory file is unavailable.")
        return {"entries": [{"role": "memory", "text": text}]}

    async def world(self, _conn, params):
        kinds = set(filter(lambda value: isinstance(value, str), params.get("kinds") or []))
        projects = self.catalogue.projects()
        folders = {*projects, *(chat.folder for chat in self.chats.values())}
        workspace = params.get("workspace")
        selected_folder = next((folder for folder in folders if f"gemini~{folder}" == workspace), None)
        rows, unavailable = [], []
        for folder in sorted(folders):
            name = folder.name or str(folder)
            project = f"gemini~{folder.as_uri()}"
            if "project" in kinds:
                rows.append(row("project", project, name=name, path=str(folder), kind="folder"))
            if "workspace" in kinds:
                rows.append(row("workspace", f"gemini~{folder}", name=name, path=str(folder), project=project,
                                parent=None, flags={}, kind="cwd"))
        if "workspaceDirectory" in kinds and selected_folder is not None:
            directories = await asyncio.to_thread(workspace_directories, self.catalogue.config, selected_folder)
            rows.extend(row("workspaceDirectory", str(directory), path=str(directory),
                            parent=None, kind="directory", workspace=workspace) for directory in directories)
        if "agentSkill" in kinds:
            folder = selected_folder or fire_folder().resolve()
            bundle = Path(os.environ[program_env(self.agent)]).resolve().parent
            inventory = await asyncio.to_thread(skills, self.catalogue, folder, bundle, Path.home())
            rows.extend(row("agentSkill", name, **fields) for name, fields in inventory)
        if "memorySource" in kinds and selected_folder is not None:
            inventory = await asyncio.to_thread(lambda: list(memory_sources(self.catalogue.config, selected_folder)))
            rows.extend(row("memorySource", f"gemini~{path}", workspace=workspace, path=str(path),
                            origin=origin, type="memory", parent=None) for path, origin in inventory)
        if "mcpServer" in kinds:
            folder = selected_folder or fire_folder().resolve()
            inventory = await asyncio.to_thread(lambda: list(mcp_servers(self.catalogue, folder)))
            rows.extend(row("mcpServer", name, **fields) for name, fields in inventory)
        if "profile" in kinds:
            definitions = await asyncio.to_thread(lambda: list(agents(self.catalogue.config, selected_folder)))
            rows.extend(row("profile", name, agent="gemini", **fields) for name, fields in definitions)
        identifier = params.get("chat")
        selected_chat = next((chat for chat in self.chats.values() if identifier and chat_id("gemini", chat.session) == identifier), None)
        if "nativeCommand" in kinds and (identifier is None or selected_chat is not None):
            commands = self.native_commands.get(selected_chat.vendor_id, {}) if selected_chat else self.last_native_commands
            rows.extend(row("nativeCommand", name, **fields) for name, fields in commands.items())
        if "sessionCheckpoint" in kinds and (identifier is None or selected_chat is not None):
            record = self.records.get(selected_chat.vendor_id) if selected_chat else None
            folder = selected_chat.folder if selected_chat else selected_folder or fire_folder().resolve()
            slug = projects.get(folder)
            temporary = self.catalogue.config / "tmp" / slug if slug else None
            owner = text_file(temporary / ".project_root", 4096) if temporary is not None else None
            directory = temporary / "checkpoints" if owner is not None and owner.strip() == str(folder) else None
            inventory = await asyncio.to_thread(lambda: list(checkpoints(directory, record.messages if record else ())))
            rows.extend(row("sessionCheckpoint", f"{identifier or 'gemini'}:{key}", **fields) for key, fields in inventory)
        if "modelChoice" in kinds and (identifier is None or selected_chat is not None):
            lane = self.lane_of(selected_chat) if selected_chat else None
            if lane and selected_chat:
                config = self.config_for(selected_chat) or {}
                current = config.get("values", {}).get("model")
                offered = lane.models
            elif selected_chat:
                record = self.records.get(selected_chat.vendor_id)
                current = record.model if record else None
                offered = []
            else:
                current, offered = self.primary.model_default, self.primary.models
            saved = remembered_model(self.catalogue.config) if self.offer_remember else None
            choices = model_choices(offered, current, identifier, bool(lane and lane.model_how), saved)
            rows.extend(row("modelChoice", f"{identifier or 'gemini'}:{model}", **fields) for model, fields in choices)
        if "recordedTool" in kinds and selected_chat:
            record = self.records.get(selected_chat.vendor_id)
            if record:
                rows.extend(row("recordedTool", f"{identifier}:{key}", **fields)
                            for key, fields in recorded_tools(record.messages))
        if "sessionPlan" in kinds and selected_chat:
            record = self.records.get(selected_chat.vendor_id)
            mode = (self.config_for(selected_chat) or {}).get("values", {}).get("mode")
            tasks = planned_tasks(record.messages if record else (), mode)
            rows.append(row("sessionPlan", identifier, chat=identifier, state="ready", title="Plan and Tasks", tasks=tasks))
        if "sessionUsage" in kinds:
            record = self.records.get(selected_chat.vendor_id) if selected_chat else None
            if record is not None:
                for group in usage_groups(record.messages):
                    identity = group.pop("id")
                    rows.append(row("sessionUsage", f"{identifier}:{identity}", chat=identifier, **group))
        if "usageReport" in kinds:
            try:
                rows.extend(row("usageReport", key, **fields) for key, fields in await self.usage_days.reports())
            except TimeoutError:
                unavailable.append({"source": "Usage", "reason": "Still counting…"})
        if "vaultRecord" in kinds:
            for record in self.records.values():
                chat = self.by_vendor.get((self.primary.key, record.id))
                if chat is None:
                    continue
                usage = 0
                model = None
                for message in record.messages:
                    if isinstance(message.get("model"), str):
                        model = message["model"]
                    tokens = message.get("tokens")
                    total = tokens.get("total") if isinstance(tokens, dict) else None
                    if type(total) is int and total >= 0:
                        usage += total
                rows.append(row("vaultRecord", record.id, agent="gemini", nativeId=record.id, title=record.title,
                                cwd=str(record.folder), createdAt=stamp(record.metadata.get("startTime")),
                                lastActiveAt=record.updated, model=model, totalTokens=usage,
                                messageCount=len(record.messages), chat=chat_id("gemini", chat.session)))
        if "plugin" in kinds:
            folder = selected_folder or fire_folder().resolve()
            inventory = await asyncio.to_thread(lambda: list(extensions(self.catalogue, folder)))
            rows.extend(row("plugin", f"gemini~{name}", **fields) for name, fields in inventory)
        if "appSettings" in kinds:
            settings_roots = [("user", self.catalogue.config)]
            settings_roots.extend((f"workspace:{slug}", folder / ".gemini") for folder, slug in sorted(projects.items()))
            for identifier, location in settings_roots:
                values = self.catalogue.settings(location / "settings.json")
                if values:
                    rows.append(row("appSettings", identifier, scope="host", values=values,
                                    label="User settings" if identifier == "user" else location.parent.name))
        if "settingsForm" in kinds or "settingsScope" in kinds:
            form = await asyncio.to_thread(self.settings_form)
            if "settingsForm" in kinds:
                rows.append(row("settingsForm", "gemini~settings", **form))
            if "settingsScope" in kinds:
                rows.extend(await asyncio.to_thread(lambda: self.settings_files(form).rows()))
        if "authScope" in kinds:
            method = await asyncio.to_thread(auth_method, self.catalogue.config, fire_folder().resolve())
            values = readings({"auth.method": method}) if method else {"auth.method": {"state": "unset"}}
            revision = hashlib.sha256(json.dumps(values, sort_keys=True).encode()).hexdigest()
            rows.append(row("authScope", "gemini~auth", label="Gemini CLI", access="read-only",
                            revision=revision, values=values))
        if "hookScope" in kinds:
            for folder in sorted(folders or {fire_folder().resolve()}):
                values = readings(await asyncio.to_thread(hooks, self.catalogue, folder))
                revision = hashlib.sha256(json.dumps(values, sort_keys=True).encode()).hexdigest()
                rows.append(row("hookScope", f"gemini~{folder}", label=folder.name or str(folder),
                                revision=revision, access="read-only", values=values))
        if "permissionScope" in kinds:
            for folder in sorted(folders):
                values = await asyncio.to_thread(permissions, self.catalogue.config, folder)
                revision = hashlib.sha256(json.dumps(values, sort_keys=True).encode()).hexdigest()
                rows.append(row("permissionScope", f"gemini~{folder}", label=folder.name or str(folder),
                                revision=revision, access="read-only", values=values))
        return {"rows": rows, "unavailable": unavailable}


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO)
    asyncio.run(main(home_type=GeminiHome, profile=PROFILE, features=Path(__file__).with_name("features.json")))
