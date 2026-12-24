"""Expose the sessions of a local vendor ACP process through Fire's AHP host.

One map, not one build per app: every ACP app's primitives land on Fire's existing
ones here, once. An app that keeps several agents of its own (Hermes' profiles: the row's ``groups``) runs one ACP
process per group, and each group is a workspace in the panel, as Orca's worktrees are; Fire's attachments go as ACP
content blocks (an image block when the app takes images, else a resource_link)."""
from __future__ import annotations

import asyncio
import base64
import contextlib
import datetime
import mimetypes
import os
import signal
import subprocess
import time
import uuid
from dataclasses import dataclass, field
from pathlib import Path

from urllib.parse import quote, urlsplit
from urllib.request import url2pathname

from fire_engine import acp_agents, image_shrink, window_mcp
from fire_engine.acp_client import AGENTS, AcpClient, AcpError
from fire_engine.cli_launch import launch
from fire_engine.fire_folder import fire_folder
from saint_elmo_kit import registry
from saint_elmo_kit.host import Host, ROOT, RpcError, INVALID_PARAMS, NOT_FOUND, PERMISSION_DENIED, SESSION_EXISTS
from saint_elmo_kit.retry import retry_part
from saint_elmo_kit.tool_facts import changes_meta, output, text_change


def now():
    return datetime.datetime.now(datetime.UTC).isoformat(timespec="milliseconds")


def _tool_blocks(facts):
    content = facts.get("content")
    return [block for block in content if isinstance(block, dict)] if isinstance(content, list) else []


def _tool_changes(facts):
    """The files an ACP tool call says it changes (its ``diff`` content)."""
    return [text_change(str(block.get("path") or ""), block.get("oldText"), block.get("newText")) for block in _tool_blocks(facts)
            if block.get("type") == "diff" and isinstance(block.get("newText"), str)
            and isinstance(block.get("oldText"), (str, type(None)))]


def _tool_text(facts):
    """What an ACP tool call says it printed: its text content, else its raw output's own text."""
    texts = [block["content"]["text"] for block in _tool_blocks(facts) if block.get("type") == "content"
             and isinstance(block.get("content"), dict) and isinstance(block["content"].get("text"), str)]
    raw = facts.get("rawOutput")
    if isinstance(raw, dict):
        raw = next((raw[key] for key in ("output", "stdout", "content") if isinstance(raw.get(key), str)), None)
    return "\n".join(texts) or (raw if isinstance(raw, str) else "")


def _flat_options(options, id_key="value", *, metadata=()):
    """A config option's values: a flat list of {value, name}, or groups of them."""
    out = []
    for option in options if isinstance(options, list) else []:
        if not isinstance(option, dict):
            continue
        if isinstance(option.get("options"), list):
            out.extend(_flat_options(option["options"], id_key, metadata=metadata))
        elif isinstance(option.get(id_key), str) and option[id_key]:
            key = option[id_key]
            item = {"id": key, "name": str(option.get("name") or key)}
            for field in metadata:
                value = option.get(field)
                if isinstance(value, str) and value.strip():
                    item[field] = value
            out.append(item)
    return out


def read_models(result):
    """The models an agent reports in a session/new or session/load result: ``(models, current, how)``, or None.
    ACP's session config option of category "model" first, else the older ``models`` block."""
    metadata = ("description", "tier")
    for option in result.get("configOptions") or []:
        if isinstance(option, dict) and option.get("category") == "model" and isinstance(option.get("id"), str):
            models = _flat_options(option.get("options"), metadata=metadata)
            if models:
                return models, option.get("currentValue"), ["config", option["id"]]
    legacy = result.get("models")
    if isinstance(legacy, dict) and isinstance(legacy.get("availableModels"), list):
        models = _flat_options(legacy["availableModels"], "modelId", metadata=metadata)
        if models:
            return models, legacy.get("currentModelId"), ["legacy"]
    return None


def read_settings(result):
    """The chat settings an agent reports besides its model, each as ``{key, title, choices, current, how}``: every
    session config option of type select (ACP's "mode" category and any other), else the older ``modes`` block.
    The key is the option's own id, so a write goes back under the id the agent gave it."""
    out = []
    for option in result.get("configOptions") or []:
        if not isinstance(option, dict) or option.get("category") == "model" or not isinstance(option.get("id"), str):
            continue
        if option.get("type") not in (None, "select") or option["id"] in ("model", "effort") or option["id"].startswith("saint-elmo/"):
            continue
        choices = _flat_options(option.get("options"))
        if choices:
            out.append({"key": option["id"], "title": str(option.get("name") or option["id"]).strip() or option["id"],
                        "choices": choices, "current": option.get("currentValue"), "how": ["config", option["id"]]})
    legacy = result.get("modes")
    if not any(s["key"] == "mode" for s in out) and isinstance(legacy, dict) and isinstance(legacy.get("availableModes"), list):
        choices = [{"id": m["id"], "name": str(m.get("name") or m["id"])}
                   for m in legacy["availableModes"] if isinstance(m, dict) and isinstance(m.get("id"), str)]
        if choices:
            out.append({"key": "mode", "title": "Mode", "choices": choices, "current": legacy.get("currentModeId"),
                        "how": ["legacy-mode"]})
    return out


#: A workspace that is one of the app's own groups (Hermes' profiles): ``group/<id>`` (the panel's ``<home>~group/<id>``).
GROUP_PREFIX = "group/"
#: How often each lane's thread list is read again (a thread made or written in the app itself shows here).
LIST_EVERY_S = 120.0  # ACP session/update follows attached sessions, not the app's external inventory.
#: Image types ACP's image block carries (the Anthropic and OpenAI image types every agent here takes), and their size.
IMAGE_TYPES = ("image/png", "image/jpeg", "image/gif", "image/webp")
IMAGE_MAX = 5 * 1024 * 1024
UPLOAD_MAX = 50 * 1024 * 1024
#: Never served by resourceRead, even inside a chat's folder: credentials and Fire's own registry.
BLOCKED = (".ssh", ".aws", ".gnupg", ".config/gh", "Library/Keychains", ".hermes", ".claude", ".codex", ".cursor")


def _uri_path(uri):
    parsed = urlsplit(uri or "")
    if parsed.scheme != "file" or parsed.netloc not in ("", "localhost"):
        return None
    return Path(url2pathname(parsed.path))


def _mime(path, given=None):
    return given if isinstance(given, str) and "/" in given else (mimetypes.guess_type(path.name)[0] or "application/octet-stream")


def window_servers(key: str) -> list[dict]:
    """Fire's window as the chat's own tools (fire_engine/window_mcp.py), the chat named as Fire's list names it."""
    home = os.environ.get("SAINT_ELMO_HOME_ID")
    return window_mcp.acp_servers(chat=f"{home}~{key}" if home else None)


@dataclass
class Chat:
    key: str
    vendor_id: str
    folder: Path
    title: str
    loaded: bool = False
    task: asyncio.Task | None = None
    lock: asyncio.Lock = field(default_factory=asyncio.Lock)
    history: list | None = None
    permissions: dict = field(default_factory=dict)
    tools: set = field(default_factory=set)
    tool_facts: dict = field(default_factory=dict)  # a running call's content and output, as its updates bring them
    #: The model chosen for this chat in Fire (None: the agent's own default). Never written to the agent's config.
    model: str | None = None
    #: The chat's other settings chosen in Fire (mode, …): key -> value; the agent's default for the rest.
    settings: dict = field(default_factory=dict)
    #: The app's group this chat lives in (a Hermes profile's id); "" for an app with one ACP process.
    lane: str = ""
    #: Listed by the app (not started or saved by Fire): it goes when its group goes.
    listed: bool = False
    #: The app's own "last changed" for this thread (session/list ``updatedAt``), as last seen.
    updated: str | None = None
    #: Fire ran a turn since: the app's next change of ``updatedAt`` is that turn, not another program's.
    own_change: bool = False

    @property
    def session(self):
        return f"ahp-session:/{self.key}"

    @property
    def channel(self):
        return f"ahp-chat:/{self.key}"

    def params(self):
        return {"sessionId": self.vendor_id, "cwd": str(self.folder), "mcpServers": window_servers(self.key)}


@dataclass
class Lane:
    """One ACP process of the app: its only one, or one of its groups (``hermes -p <profile> acp``), with the models
    and settings that process reported (a profile has its own model)."""
    key: str
    name: str
    client: AcpClient
    models_file: Path
    models: list = field(default_factory=list)
    model_how: list | None = None
    model_default: str | None = None
    settings: list = field(default_factory=list)
    alive: bool = True

    def read_cache(self):
        known = registry.read_json(self.models_file) or {}
        self.models = [m for m in known.get("models") or [] if isinstance(m, dict) and isinstance(m.get("id"), str)]
        self.model_how = known.get("how") if isinstance(known.get("how"), list) else None
        self.model_default = known.get("current") if isinstance(known.get("current"), str) else None
        self.settings = [s for s in known.get("settings") or [] if isinstance(s, dict) and isinstance(s.get("key"), str)]

    @property
    def can_load(self):
        return bool(self.client.capabilities.get("loadSession", False))

    def offers(self, what):
        return what in (self.client.capabilities.get("sessionCapabilities") or {})

    @property
    def takes_images(self):
        return bool((self.client.capabilities.get("promptCapabilities") or {}).get("image"))


class AcpHost(Host):
    async def _dispatch_request(self, conn, method, params):
        if method == "subscribe" and (chat := self.bridge.chats.get(params.get("channel"))):
            try:
                await self.bridge.load(chat)
            except (AcpError, OSError, TimeoutError) as exc:
                raise RpcError(-32000, str(exc)) from exc
        return await super()._dispatch_request(conn, method, params)


class AcpHome:
    def __init__(self, host, client, agent, state_file, *, group=None, groups_title=None, name=None):
        self.name = name or AGENTS[agent]
        self.host, self.agent, self.state_file = host, agent, state_file
        self.chats = {}
        self.by_vendor = {}
        self.creating = set()
        self.uploads = {}
        self.saved = registry.read_json(state_file) or {}
        #: The app keeps several agents of its own (Hermes' profiles), each its own lane, shown as a workspace.
        self.grouped = group is not None
        self.groups_title = groups_title or "Profiles"
        self.lanes = {}
        self.groups_changed = asyncio.Event()
        self.primary = self.add_lane(client, group)
        self.store = state_file.with_name("attachments")
        host.bridge = self
        host.on_dispatch = self.dispatch
        host.requests["x-saint-elmo/where"] = self.where
        host.requests["createSession"] = self.create_session
        host.requests["x-saint-elmo/queueResume"] = self.resume_queue
        host.requests["x-saint-elmo/attachmentUploadStart"] = self.upload_start
        host.requests["x-saint-elmo/attachmentUploadAppend"] = self.upload_append
        host.requests["x-saint-elmo/attachmentUploadCommit"] = self.upload_commit
        host.requests["x-saint-elmo/attachmentUploadAbort"] = self.upload_abort
        host.requests["resourceRead"] = self.resource_read
        host.add_channel(ROOT, {"agents": self.root_agents(), "activeSessions": 0})

    # ── lanes: one ACP process each (the app's only one, or one per group) ──

    def add_lane(self, client, group=None):
        key = str(group["id"]) if group else ""
        name = str((group or {}).get("name") or key or self.name)
        lane = Lane(key, name, client, self.state_file.with_name(f"models-{key}.json" if key else "models.json"))
        lane.read_cache()
        self.lanes[key] = lane
        if (reader := getattr(client, "reader", None)) is not None:
            reader.add_done_callback(lambda _: self.groups_changed.set())
        client.on_update = lambda params: self.update(lane, params)
        client.on_permission = lambda params: self.permission(lane, params)
        return lane

    def lane_of(self, chat):
        lane = self.lanes.get(chat.lane)
        return lane if lane is not None and lane.alive else None

    def workspace_key(self, lane):
        return GROUP_PREFIX + lane.key

    # The single-process names (one lane), kept for callers that predate groups.
    @property
    def client(self):
        return self.primary.client

    @property
    def models(self):
        return self.primary.models

    @property
    def model_default(self):
        return self.primary.model_default

    @property
    def settings(self):
        return self.primary.settings

    @property
    def can_load(self):
        return self.primary.can_load

    # ── models: reported by the agent, chosen per chat through ACP, never written to the agent's own config ──

    def root_agents(self):
        def models(lane):
            return [{"id": m["id"], "provider": self.agent, "name": m["name"]} for m in lane.models]
        entry = {"provider": self.agent, "displayName": self.name, "models": models(self.primary)}
        meta = {}
        if self.primary.model_default:
            meta["saint-elmo/defaultModel"] = self.primary.model_default
        if acp_agents.rows().get(self.agent, {}).get("modelDefault") == "app":
            # The app saves any model set on it as its own default (Cursor): Fire holds none (app_defaults.py).
            meta["saint-elmo/defaultHeldBy"] = "app"
        if self.grouped:
            # Each group's own models and default, for a new chat started in its workspace.
            meta["saint-elmo/workspaces"] = {self.workspace_key(lane): {"name": lane.name, "models": models(lane),
                                                                        "defaultModel": lane.model_default}
                                            for lane in self.lanes.values() if lane.alive}
            meta["saint-elmo/workspaceProject"] = self.groups_project()
        if meta:
            entry["_meta"] = meta
        return [entry]

    def groups_project(self):
        """The one heading the app's groups sit under in the panel (a project, as an Orca repository)."""
        return {"uri": f"x-fire-groups:{self.agent}", "displayName": self.groups_title}

    def agents_changed(self):
        self.host.emit(ROOT, {"type": "root/agentsChanged", "agents": self.root_agents()})

    def config_for(self, chat):
        """The chat's settings as Fire reads them: the model and every other setting the agent offers (its mode,
        …), each with its choices, its value for this chat, and that this chat can change it."""
        lane = self.lanes.get(chat.lane) or self.primary
        props, values = {}, {}
        if lane.models and lane.model_how:
            ids = [m["id"] for m in lane.models]
            current = chat.model if chat.model in ids else lane.model_default
            props["model"] = {"type": "string", "title": "Model", "enum": ids,
                              "enumLabels": [m["name"] for m in lane.models], "chatMutable": True}
            if current in ids:
                props["model"]["default"] = values["model"] = current
        for setting in lane.settings:
            ids = [c["id"] for c in setting["choices"]]
            current = chat.settings.get(setting["key"])
            current = current if current in ids else setting.get("current")
            props[setting["key"]] = {"type": "string", "title": setting["title"], "enum": ids,
                                     "enumLabels": [c["name"] for c in setting["choices"]], "chatMutable": True}
            if current in ids:
                props[setting["key"]]["default"] = values[setting["key"]] = current
        if not props:
            return None
        return {"schema": {"type": "object", "properties": props}, "values": values}

    def learn(self, result, *, new=True, lane=None):
        """Take the models out of a session/new (``new``: its model is the agent's default) or session/load result;
        publish them when they changed. Returns the session's current model, if the result names one."""
        lane = lane or self.primary
        settings = read_settings(result or {})
        if settings and not new and lane.settings:
            # A loaded session's values are that chat's own; the agent's defaults stay those a new session reported.
            defaults = {s["key"]: s.get("current") for s in lane.settings}
            settings = [{**s, "current": defaults.get(s["key"], s.get("current"))} for s in settings]
        found = read_models(result or {})
        if not found and not settings:
            return None
        models, current, how = found or (lane.models, None, lane.model_how)
        changed = (models, how) != (lane.models, lane.model_how) or (settings and settings != lane.settings)
        lane.models, lane.model_how = models, how
        if settings:
            lane.settings = settings
        if isinstance(current, str) and (new or lane.model_default is None):
            changed = changed or current != lane.model_default
            lane.model_default = current
        try:
            registry.write_private_json(lane.models_file, {"models": models, "how": how, "current": lane.model_default,
                                                           "settings": lane.settings})
        except OSError:
            pass
        if changed:
            self.agents_changed()
            for chat in self.chats.values():
                if chat.lane == lane.key:
                    self.sync_config(chat)
        return current if isinstance(current, str) else None

    def sync_config(self, chat):
        """Give an existing chat the settings the agent has now told us about."""
        config, state = self.config_for(chat), self.host.states.get(chat.channel)
        if config is None or state is None:
            return
        if (state.get("config") or {}).get("schema") != config["schema"]:
            self.host.emit(chat.channel, {"type": "chat/moved", "schema": config["schema"]})
        if config["values"] != (self.host.states[chat.channel].get("config") or {}).get("values"):
            self.host.emit(chat.channel, {"type": "chat/configChanged", "config": config["values"], "replace": True})

    async def set_setting(self, chat, key, value):
        """Change one of this session's other settings (its mode, …) through ACP, the way the agent offered it."""
        lane = self.lanes.get(chat.lane) or self.primary
        setting = next((s for s in lane.settings if s["key"] == key), None)
        how = (setting or {}).get("how") or []
        if how[:1] == ["config"]:
            await lane.client.call("session/set_config_option", {
                "sessionId": chat.vendor_id, "configId": how[1], "value": value}, timeout=30)
        elif how[:1] == ["legacy-mode"]:
            await lane.client.call("session/set_mode", {"sessionId": chat.vendor_id, "modeId": value}, timeout=30)
        else:
            raise AcpError(f"This app doesn't offer {key!r} here.")

    def setting_default(self, key, lane=None):
        return next((s.get("current") for s in (lane or self.primary).settings if s["key"] == key), None)

    async def set_model(self, chat, model):
        """Switch this session's model through ACP. Fire writes nothing of the app's own; an app that keeps the
        last choice as its own default (Cursor, as its own /model does) does that itself."""
        lane = self.lanes.get(chat.lane) or self.primary
        how = lane.model_how or []
        if how[:1] == ["config"]:
            await lane.client.call("session/set_config_option", {
                "sessionId": chat.vendor_id, "configId": how[1], "value": model}, timeout=30)
        elif how[:1] == ["legacy"]:
            await lane.client.call("session/set_model", {"sessionId": chat.vendor_id, "modelId": model}, timeout=30)
        else:
            raise AcpError("This app has not told Fire which models it offers.")

    async def start(self):
        for key, row in self.saved.items():
            chat = Chat(key, row["vendor"], Path(row["cwd"]), row["title"], model=row.get("model"),
                        settings=dict(row.get("settings") or {}), lane=str(row.get("lane") or ""))
            self.add(chat, turns=row.get("turns"))
        for lane in list(self.lanes.values()):
            await self.start_lane(lane)

    async def start_lane(self, lane):
        # No session of Fire's own, not even an empty one to read the models from: most apps keep it as a chat. The first
        # chat the person opens or starts here tells them (``learn``), and they are remembered.
        await self.list_lane(lane)

    async def list_lane(self, lane):
        """Every thread the lane's app lists (no folder filter: all of them, newest first, paged)."""
        if not lane.can_load or not lane.offers("list"):
            return
        cursor = None
        for _ in range(10):
            try:
                result = await lane.client.call("session/list", {"cursor": cursor} if cursor else {}, timeout=3)
            except (AcpError, TimeoutError, OSError):
                return  # Saved and new chats are still usable.
            for row in result.get("sessions") or []:
                self.remember_session(lane, row.get("sessionId"), row.get("cwd"), row.get("title"), row.get("updatedAt"))
            next_cursor = result.get("nextCursor")
            if not next_cursor or next_cursor == cursor:
                break
            cursor = next_cursor

    def remember_session(self, lane, vendor, cwd, title, updated):
        known = self.by_vendor.get((lane.key, vendor))
        if known is not None:
            self.changed_elsewhere(known, updated)
            return
        if not vendor or not cwd or not Path(cwd).is_absolute() or self.creating:
            # A session/new still in flight can't be told apart from another program's yet.
            return
        # A folder can disappear before its session. Keep that session reachable from Fire's folder.
        folder = Path(cwd) if Path(cwd).is_dir() else fire_folder()
        key = "acp-" + (f"{lane.key}." if lane.key else "") + quote(vendor, safe="")
        self.add(Chat(key, vendor, folder, title or "Chat", lane=lane.key, listed=True, updated=updated), modified=updated)

    def changed_elsewhere(self, chat, updated):
        """The app says a thread changed. If another program wrote it (the app's own window, its CLI) while Fire has
        it open, Fire loads it again, so the same chat shows the same turns here (ACP sends no update for writes
        made elsewhere; the app's list is the signal)."""
        if not updated or updated == chat.updated:
            return
        first, chat.updated = chat.updated is None, updated
        if first or chat.own_change:
            chat.own_change = False
            return
        if chat.loaded and chat.task is None and not self.host.states[chat.channel].get("activeTurn"):
            chat.loaded = False
            self.host.spawn(self.load(chat))

    async def follow_lists(self, every: float = LIST_EVERY_S, *, changed: asyncio.Event | None = None):
        """Each lane's thread list, read again: a thread made in the app later shows, a changed one is loaded again."""
        while True:
            if changed is None:
                await asyncio.sleep(every)
            else:
                with contextlib.suppress(TimeoutError):
                    await asyncio.wait_for(changed.wait(), timeout=every)
                changed.clear()
            for lane in list(self.lanes.values()):
                if getattr(lane, "alive", True):
                    with contextlib.suppress(Exception):
                        await self.list_lane(lane)

    def summary_metadata(self, chat, writable):
        return {}

    def add(self, chat, *, turns=None, modified=None):
        self.chats[chat.channel] = chat
        self.by_vendor[(chat.lane, chat.vendor_id)] = chat
        lane = self.lane_of(chat)
        modified = modified or now()
        dirs = [chat.folder.as_uri()]
        summary = {"resource": chat.session, "title": chat.title, "provider": self.agent, "status": 1,
                   "createdAt": modified, "modifiedAt": modified, "workingDirectories": dirs,
                   "project": {"uri": dirs[0], "displayName": chat.folder.name or str(chat.folder)}}
        if self.grouped:
            # The app's groups are the panel's workspaces (Hermes' profiles, as Orca's worktrees), under one heading.
            known = self.lanes.get(chat.lane)
            summary["project"] = self.groups_project()
            summary["_meta"] = {"saint-elmo/tree": {"workspace": GROUP_PREFIX + chat.lane,
                                                   "workspaceName": known.name if known else chat.lane}}
        writable = lane is not None and (chat.loaded or lane.can_load)
        if metadata := self.summary_metadata(chat, writable):
            summary.setdefault("_meta", {}).update(metadata)
        chat_summary = {"resource": chat.channel, "title": chat.title, "status": 1, "modifiedAt": modified,
                        "interactivity": "full" if writable else "read-only",
                        "workingDirectories": dirs}
        config = self.config_for(chat)
        self.host.add_channel(chat.channel, {**chat_summary, "turns": turns or [], **({"config": config} if config else {})})
        self.host.add_channel(chat.session, {**summary, "activeClients": [], "lifecycle": "ready",
                                             "chats": [chat_summary], "defaultChat": chat.channel})
        self.host.add_session(summary)

    def drop(self, chat):
        """A listed thread whose group is gone from the app: it leaves the panel (Fire's own chats stay)."""
        self.chats.pop(chat.channel, None)
        self.by_vendor.pop((chat.lane, chat.vendor_id), None)
        self.host.remove_session(chat.session)
        if hasattr(self.host, "remove_channel"):
            self.host.remove_channel(chat.session)
            self.host.remove_channel(chat.channel)

    def save(self, chat):
        self.saved[chat.key] = {"vendor": chat.vendor_id, "cwd": str(chat.folder), "title": chat.title,
                                "turns": self.host.states[chat.channel]["turns"],
                                **({"lane": chat.lane} if chat.lane else {}),
                                **({"model": chat.model} if chat.model else {}),
                                **({"settings": chat.settings} if chat.settings else {})}
        registry.write_private_json(self.state_file, self.saved)

    # ── groups: the app's own listing, followed (a profile made later appears; a deleted one goes) ──

    async def follow_groups(self, start_lane, list_groups, every):
        """Every ``every`` seconds, the app's own group list: a new group gets its lane (``start_lane(group)`` returns
        its started client, or None), one gone from the list loses it (its listed threads leave the panel, Fire's
        chats in it stay readable), and a lane whose process ended is started again. Fire never touches a group itself."""
        while True:
            with contextlib.suppress(TimeoutError):
                await asyncio.wait_for(self.groups_changed.wait(), timeout=every)
            self.groups_changed.clear()
            groups = await list_groups()
            if groups is None:
                continue  # the listing failed this time: keep what is shown
            wanted = {g["id"]: g for g in groups}
            for key, lane in list(self.lanes.items()):
                if not lane.alive and key not in wanted:
                    continue  # already gone
                if key in wanted and lane.alive and lane.client.reader is not None and not lane.client.reader.done():
                    continue
                if key == self.primary.key and key in wanted:
                    continue  # the primary's end ends the bridge; the supervisor starts it again
                await self.retire(lane, gone=key not in wanted)
            for key, group in wanted.items():
                if key in self.lanes and self.lanes[key].alive:
                    continue
                client = await start_lane(group)
                if client is None:
                    continue
                lane = self.add_lane(client, group)
                self.agents_changed()
                await self.start_lane(lane)

    async def retire(self, lane, *, gone):
        lane.alive = False
        if gone:
            for chat in [c for c in self.chats.values() if c.lane == lane.key and c.listed and c.key not in self.saved]:
                self.drop(chat)
        self.agents_changed()
        with contextlib.suppress(Exception):
            await lane.client.close()

    # ── new chats ──

    async def new_vendor_session(self, lane, folder, key):
        return await lane.client.call("session/new", {"cwd": str(folder), "mcpServers": window_servers(key)})

    async def create_session(self, conn, params):
        channel = params.get("channel")
        if not isinstance(channel, str) or not channel.startswith("ahp-session:/") or not channel[13:]:
            raise RpcError(INVALID_PARAMS, "A session URI is required.")
        if channel in self.host.states or channel in self.creating:
            raise RpcError(SESSION_EXISTS, "Session already exists.")
        lane = self.primary
        workspace = params.get("x-saint-elmo/workspace")
        if self.grouped and isinstance(workspace, str) and workspace.startswith(GROUP_PREFIX):
            lane = self.lanes.get(workspace[len(GROUP_PREFIX):])
            if lane is None or not lane.alive:
                raise RpcError(INVALID_PARAMS, f"That {self.groups_title.lower().rstrip('s')} isn't in "
                                               f"{AGENTS[self.agent]} any more.")
        dirs = params.get("workingDirectories") or []
        folder = fire_folder()
        if dirs:
            uri = urlsplit(dirs[0])
            if uri.scheme != "file" or uri.netloc not in ("", "localhost"):
                raise RpcError(INVALID_PARAMS, "Choose a local working directory.")
            folder = Path(url2pathname(uri.path))
        if not folder.is_absolute() or not folder.is_dir():
            raise RpcError(INVALID_PARAMS, "The working directory does not exist.")
        self.creating.add(channel)
        try:
            result = await self.new_vendor_session(lane, folder, channel.removeprefix("ahp-session:/"))
            vendor = result.get("sessionId")
            if not vendor or (lane.key, vendor) in self.by_vendor:
                raise AcpError("The app did not return a new session.")
            self.learn(result, lane=lane)
            chosen = (params.get("config") or {}).get("model")
            if chosen is not None and chosen != lane.model_default:
                if chosen not in {m["id"] for m in lane.models}:
                    raise AcpError(f"{chosen!r} is not one of this app's models.")
                await self.set_model(Chat("-", vendor, folder, "", lane=lane.key), chosen)
        except (AcpError, OSError, TimeoutError) as exc:
            raise RpcError(-32000, str(exc)) from exc
        finally:
            self.creating.remove(channel)
        chat = Chat(channel.removeprefix("ahp-session:/"), vendor, folder, "New chat", loaded=True,
                    model=chosen if chosen not in (None, lane.model_default) else None, lane=lane.key)
        self.add(chat)
        self.save(chat)
        return {}

    async def load(self, chat):
        lane = self.lane_of(chat)
        async with chat.lock:
            if chat.loaded or lane is None or not lane.can_load:
                return  # a chat whose group is gone shows the turns Fire kept
            chat.history = []
            try:
                result = await lane.client.call("session/load", chat.params())
                current = self.learn(result, new=False, lane=lane)
                if chat.model and current and chat.model != current:
                    await self.set_model(chat, chat.model)  # the agent forgets a session's model between runs
                elif not chat.model and current and current != lane.model_default:
                    chat.model = current
                loaded = {s["key"]: s.get("current") for s in read_settings(result or {})}
                for key, value in chat.settings.items():
                    if key in loaded and loaded[key] != value:
                        await self.set_setting(chat, key, value)  # and its other settings, likewise
                self.sync_config(chat)
                # The app's replay is text only, and a turn stopped before its reply merges into the next one; the turns
                # this bridge saved are the chat as it was seen (tools, errors, stops). The replay wins only when it holds
                # turns the saved record doesn't (a chat listed from the app, or continued in the app itself).
                saved = self.host.states[chat.channel]["turns"]
                if chat.history and len(chat.history) > len(saved):
                    if saved:
                        self.host.emit(chat.channel, {"type": "chat/truncated"})
                    self.host.emit(chat.channel, {"type": "chat/turnsLoaded", "turns": chat.history})
                chat.loaded = True
            finally:
                chat.history = None

    def _replay_chunk(self, chat, kind, text):
        turns = chat.history
        if not turns or (kind == "user_message_chunk" and turns[-1]["responseParts"]):
            turns.append({"id": f"history-{len(turns)}", "startedAt": now(), "duration": 0,
                          "message": {"text": "", "origin": {"kind": "user"}},
                          "responseParts": [], "state": "complete"})
        turn = turns[-1]
        if kind == "user_message_chunk":
            turn["message"]["text"] += text
        elif turn["responseParts"]:
            turn["responseParts"][-1]["content"] += text
        else:
            turn["responseParts"].append({"kind": "markdown", "id": f"{turn['id']}-reply", "content": text})

    @staticmethod
    def retry_in(update, text) -> dict | None:
        """The app tries its request again: the part that says so (saint_elmo_kit/retry.py), else None. ACP has no update
        for it, so each app says it its own way; an app whose bridge knows its way overrides this. Here OpenCode's, which
        apps built on it (Kilo) say too: ``opencode/retry``, null once the next try starts."""
        told = (update.get("_meta") or {}).get("opencode/retry") if update.get("sessionUpdate") == "session_info_update" else None
        if not isinstance(told, dict):
            return None
        error = told.get("error") if isinstance(told.get("error"), dict) else {}
        return retry_part(error.get("message"), attempt=told.get("attempt"), status=error.get("status"))

    def update(self, lane, params):
        chat = self.by_vendor.get((lane.key, params.get("sessionId")))
        update = params.get("update") or {}
        if chat is None:
            return
        kind = update.get("sessionUpdate")
        content = update.get("content")
        text = content.get("text") if isinstance(content, dict) and content.get("type") == "text" else None
        if chat.history is not None and kind in ("user_message_chunk", "agent_message_chunk") and isinstance(text, str):
            self._replay_chunk(chat, kind, text)
            return
        active = self.host.states[chat.channel].get("activeTurn")
        if not active:
            return
        if retry := self.retry_in(update, text):
            self.emit(chat, "responsePart", active["id"], part=retry)
        elif kind == "agent_message_chunk" and isinstance(text, str):
            part_id = active["id"] + "-reply"
            if any(part.get("id") == part_id for part in active["responseParts"]):
                self.emit(chat, "delta", active["id"], partId=part_id, content=text)
            else:
                self.emit(chat, "responsePart", active["id"], part={"kind": "markdown", "id": part_id, "content": text})
        elif kind == "agent_thought_chunk" and isinstance(text, str):  # the app's reasoning, as Claude Code's shows
            parts = active["responseParts"]
            last = parts[-1] if parts else None
            if last and last.get("kind") == "reasoning":
                self.emit(chat, "reasoning", active["id"], partId=last["id"], content=text)
            else:
                part_id = f"{active['id']}-thought-{len(parts)}"
                self.emit(chat, "responsePart", active["id"], part={"kind": "reasoning", "id": part_id, "content": text})
        elif kind in ("tool_call", "tool_call_update"):
            self.tool_update(chat, active["id"], update)
        elif kind == "usage_update" and isinstance(update.get("size"), int) and isinstance(update.get("used"), int):
            # how full the app's context is, in the shared names (homes/chat.py _context_of)
            self.emit(chat, "usage", active["id"],
                      usage={"inputTokens": update["used"], "_meta": {"contextWindow": update["size"]}})

    def emit(self, chat, kind, turn, **data):
        self.host.emit(chat.channel, {"type": f"chat/{kind}", "turnId": turn, **data})
        state = self.host.states[chat.channel]
        changes = {"status": state["status"], "modifiedAt": state["modifiedAt"]}
        self.host.emit(chat.session, {"type": "session/chatUpdated", "chat": chat.channel, "changes": changes})
        self.host.update_session(chat.session, changes)

    def tool_update(self, chat, turn, update):
        tool = update.get("toolCallId")
        if not tool:
            return
        title = update.get("title") or "Agent tool"
        if tool not in chat.tools:
            chat.tools.add(tool)
            self.emit(chat, "toolCallStart", turn, toolCallId=tool, toolName=update.get("kind") or "tool", displayName=title)
        facts = chat.tool_facts.setdefault(tool, {})  # an update carries only what is new
        facts.update({k: update[k] for k in ("title", "content", "rawOutput") if update.get(k) is not None})
        status = update.get("status")
        if status in ("completed", "failed"):
            chat.tool_facts.pop(tool, None)
            title = facts.get("title") or title
            content, cut = output(_tool_text(facts))
            meta = {**(changes_meta(_tool_changes(facts)) if status == "completed" else {}), **cut}
            self.emit(chat, "toolCallReady", turn, toolCallId=tool, invocationMessage=title, confirmed="not-needed")
            self.emit(chat, "toolCallComplete", turn, toolCallId=tool, **({"_meta": meta} if meta else {}),
                      result={"success": status == "completed", "pastTenseMessage": title,
                              **({"content": content} if content else {})})

    async def permission(self, lane, params):
        cancelled = {"outcome": {"outcome": "cancelled"}}
        chat = self.by_vendor.get((lane.key, params.get("sessionId")))
        active = self.host.states[chat.channel].get("activeTurn") if chat else None
        tool = params.get("toolCall") or {}
        tool_id = tool.get("toolCallId")
        choices = [{"id": choice["optionId"], "label": choice["name"],
                    "kind": "approve" if choice["kind"].startswith("allow_") else "deny"}
                   for choice in params.get("options") or []
                   if choice.get("kind") in ("allow_once", "allow_always", "reject_once", "reject_always")]
        if not active or not tool_id or not choices or tool_id in chat.permissions:
            return cancelled
        self.tool_update(chat, active["id"], {**tool, "status": "pending"})
        future = asyncio.get_running_loop().create_future()
        by_id = {choice["id"]: choice for choice in choices}
        chat.permissions[tool_id] = (future, by_id)
        meta = changes_meta(_tool_changes(chat.tool_facts.get(tool_id) or {}))
        self.emit(chat, "toolCallReady", active["id"], toolCallId=tool_id, **({"_meta": meta} if meta else {}),
                  invocationMessage=tool.get("title") or "Agent tool", options=choices)
        try:
            option = await future
            return {"outcome": {"outcome": "selected", "optionId": option}} if option else cancelled
        finally:
            chat.permissions.pop(tool_id, None)

    # ── what a turn sends: the words, and Fire's attachments as ACP content blocks ──

    @staticmethod
    def _sendable(message):
        """A message this bridge can send: words, attachments (AHP resources with a local file URI), or both."""
        text = message.get("text")
        words = isinstance(text, str) and bool(text.strip())
        files = [a for a in message.get("attachments") or [] if isinstance(a, dict) and _uri_path(a.get("uri"))]
        return (words or bool(files)) and len(files) == len(message.get("attachments") or [])

    @staticmethod
    async def prompt_blocks(message, *, images):
        """ACP's prompt for one message: a text block for the words, then each attachment as an image block (when the
        app's ``promptCapabilities.image`` says it takes them: PNG, JPEG, GIF or WebP up to 5 MB, a bigger one as a
        smaller copy: ``image_shrink``) or a resource_link (every ACP agent takes those: the app reads the file
        itself; an image no copy fits goes so)."""
        blocks = []
        text = message.get("text")
        if isinstance(text, str) and text.strip():
            blocks.append({"type": "text", "text": text})
        for item in message.get("attachments") or []:
            path = _uri_path(item.get("uri")) if isinstance(item, dict) else None
            if path is None:
                continue
            name = str(item.get("label") or path.name)
            kind = _mime(path, item.get("contentType"))
            try:
                size = path.stat().st_size
            except OSError:
                size = None
            if images and kind in IMAGE_TYPES and size:
                data = None
                if size <= IMAGE_MAX:
                    try:
                        data = base64.b64encode(path.read_bytes()).decode()
                    except OSError:
                        data = None
                else:
                    copy = (await image_shrink.fit([(path, path.name)], each=IMAGE_MAX))[0]
                    if copy is not None:
                        kind = image_shrink.mime_of(copy[1])
                        data = base64.b64encode(copy[0]).decode()
                if data is not None:
                    blocks.append({"type": "image", "mimeType": kind, "data": data, "uri": item["uri"]})
                    continue
            blocks.append({"type": "resource_link", "uri": item["uri"], "name": name, "mimeType": kind,
                           **({"size": size} if size is not None else {})})
        return blocks

    def _start_prompt(self, chat, turn, message):
        chat.task = self.host.spawn(self.prompt(chat, turn, message))

    def advance_queue(self, chat):
        state = self.host.states[chat.channel]
        pending = state.get("queuedMessages") or []
        if chat.task is not None or not pending:
            return
        first = pending[0]
        turn = "me-" + uuid.uuid4().hex[:12]
        self.host.emit(chat.channel, {"type": "chat/pendingMessageRemoved", "kind": "queued", "id": first["id"]})
        self.emit(chat, "turnStarted", turn, startedAt=now(), message=first["message"], queuedMessageId=first["id"])
        self._start_prompt(chat, turn, first["message"])

    async def where(self, conn, params):
        chat = self._chat_param(params)
        folder = chat.folder

        def git(*args):
            return subprocess.run(["git", "-C", str(folder), *args], stdout=subprocess.PIPE,
                                  stderr=subprocess.DEVNULL, timeout=1, check=False)

        branch = head = None
        with contextlib.suppress(OSError, subprocess.TimeoutExpired):
            ref = await asyncio.to_thread(git, "symbolic-ref", "--quiet", "HEAD")
            if ref.returncode == 0:
                branch = ref.stdout.decode(errors="replace").strip().removeprefix("refs/heads/")
            elif ref.returncode == 1:  # detached HEAD
                commit = await asyncio.to_thread(git, "rev-parse", "--short", "HEAD")
                if commit.returncode == 0:
                    head = commit.stdout.decode("ascii").strip()
        return {"sessionId": chat.key, "path": str(folder), "checkout": folder.name,
                "kind": "git" if branch or head else "folder", "branch": branch, "head": head}

    async def resume_queue(self, conn, params):
        chat = self.chats.get(params.get("channel"))
        if chat is None or not chat.loaded:
            raise RpcError(INVALID_PARAMS, "This chat is unavailable.")
        self.advance_queue(chat)
        return {}

    async def dispatch(self, conn, channel, action, seq):
        chat = self.chats.get(channel)
        if chat is None:
            return self.host.reject(conn, channel, action, seq, "This action needs a chat.")
        lane = self.lane_of(chat)
        kind = action.get("type")
        if lane is None and kind != "chat/isReadChanged":
            known = self.lanes.get(chat.lane)
            return self.host.reject(conn, channel, action, seq,
                                    f"{known.name if known else chat.lane or AGENTS[self.agent]} isn't in "
                                    f"{AGENTS[self.agent]} any more; this chat stays readable.")
        if kind == "chat/turnStarted" and chat.task is None and (chat.loaded or lane.can_load):
            message = action.get("message") or {}
            if not self._sendable(message):
                return self.host.reject(conn, channel, action, seq, "This connection sends words and local files.")
            try:
                await self.load(chat)
            except (AcpError, TimeoutError, OSError) as exc:
                return self.host.reject(conn, channel, action, seq, str(exc))
            if chat.task is not None:
                return self.host.reject(conn, channel, action, seq, "A turn is already running.")
            self.host.accept(conn, channel, action, seq)
            self._start_prompt(chat, action["turnId"], message)
        elif kind in ("chat/pendingMessageSet", "chat/pendingMessageRemoved", "chat/queuedMessagesReordered") and chat.loaded:
            if kind == "chat/pendingMessageSet" and (
                action.get("kind") != "queued" or not self._sendable(action.get("message") or {})
            ):
                return self.host.reject(conn, channel, action, seq, "This connection queues words and local files.")
            self.host.accept(conn, channel, action, seq)
            if kind == "chat/pendingMessageSet":
                self.advance_queue(chat)
        elif kind == "chat/turnCancelled" and chat.task is not None:
            for future, _ in chat.permissions.values():
                if not future.done():
                    future.set_result(None)
            await lane.client.send(method="session/cancel", params={"sessionId": chat.vendor_id})
        elif kind == "chat/toolCallConfirmed" and (pending := chat.permissions.get(action.get("toolCallId"))):
            future, choices = pending
            selected = action.get("selectedOptionId")
            if selected in choices and not future.done():
                self.host.accept(conn, channel, action, seq)
                future.set_result(selected)
            else:
                self.host.reject(conn, channel, action, seq, "That permission choice is unavailable.")
        elif kind == "chat/configChanged":
            config = action.get("config") or {}
            offered = {"model": {m["id"] for m in lane.models}} if lane.models else {}
            offered.update({s["key"]: {c["id"] for c in s["choices"]} for s in lane.settings})
            if not config or any(key not in offered or value not in offered[key] for key, value in config.items()):
                return self.host.reject(conn, channel, action, seq, "This chat can change only the settings its app offers.")
            if chat.task is not None:
                return self.host.reject(conn, channel, action, seq, "Change this when the turn has finished.")
            try:
                await self.load(chat)
                for key, value in config.items():
                    if key == "model":
                        await self.set_model(chat, value)
                        chat.model = value if value != lane.model_default else None
                    else:
                        await self.set_setting(chat, key, value)
                        if value != self.setting_default(key, lane):
                            chat.settings[key] = value
                        else:
                            chat.settings.pop(key, None)
            except (AcpError, TimeoutError, OSError) as exc:
                return self.host.reject(conn, channel, action, seq, str(exc) or "The app did not change the setting.")
            self.host.accept(conn, channel, action, seq)
            if chat.key in self.saved:
                self.save(chat)
        elif kind == "chat/isReadChanged":
            self.host.accept(conn, channel, action, seq)
        else:
            self.host.reject(conn, channel, action, seq, "This action is unavailable for this chat.")

    async def prompt(self, chat, turn, message):
        started = time.monotonic()
        error = None
        lane = self.lane_of(chat) or self.primary
        if isinstance(message, str):
            message = {"text": message}
        chat.own_change = True  # the app's next "changed" is this turn
        try:
            result = await lane.client.call("session/prompt", {
                "sessionId": chat.vendor_id, "prompt": await self.prompt_blocks(message, images=lane.takes_images)}, timeout=900)
            kind = "turnCancelled" if result.get("stopReason") == "cancelled" else "turnComplete"
        except (AcpError, OSError, TimeoutError) as exc:
            kind = "error"
            error = ("Sign in to the app to continue." if isinstance(exc, AcpError) and exc.code == -32000
                     else str(exc) or "The app did not finish the turn.")
        finally:
            for future, _ in chat.permissions.values():
                if not future.done():
                    future.set_result(None)
            chat.tools.clear()
            chat.tool_facts.clear()
            chat.task = None
        fields = {"duration": int((time.monotonic() - started) * 1000)}
        if error:
            fields["part"] = {"kind": "error", "error": {"errorType": "vendor", "message": error[:1000]}}
        self.emit(chat, kind, turn, **fields)
        if chat.key in self.saved:
            self.save(chat)
        if kind == "turnComplete":
            self.advance_queue(chat)

    # ── attachments: the bridge's own store (x-saint-elmo/attachmentUpload*), read back with resourceRead ──

    def _chat_param(self, params):
        chat = self.chats.get(params.get("channel"))
        if chat is None:
            raise RpcError(INVALID_PARAMS, "This chat is unavailable.")
        return chat

    async def upload_start(self, conn, params):
        self._chat_param(params)
        upload = str(uuid.uuid4())
        self.uploads[upload] = (os.path.basename(str(params.get("name") or "file")) or "file", bytearray())
        return {"uploadId": upload}

    async def upload_append(self, conn, params):
        upload = self.uploads.get(params.get("uploadId"))
        if upload is None:
            raise RpcError(NOT_FOUND, "No such upload.")
        if int(params.get("offset") or 0) != len(upload[1]):
            raise RpcError(INVALID_PARAMS, "Out of order.")
        try:
            upload[1].extend(base64.b64decode(params.get("contentBase64") or ""))
        except ValueError as exc:
            raise RpcError(INVALID_PARAMS, "The upload's piece was unreadable.") from exc
        if len(upload[1]) > UPLOAD_MAX:
            self.uploads.pop(params.get("uploadId"), None)
            raise RpcError(INVALID_PARAMS, "Uploads are limited to 50 MB.")
        return {"receivedBytes": len(upload[1])}

    async def upload_commit(self, conn, params):
        upload = self.uploads.pop(params.get("uploadId"), None)
        if upload is None:
            raise RpcError(NOT_FOUND, "No such upload.")
        folder = self.store / params["uploadId"]
        folder.mkdir(parents=True, exist_ok=True, mode=0o700)
        path = folder / upload[0]
        path.write_bytes(bytes(upload[1]))
        os.chmod(path, 0o600)
        return {"path": str(path), "name": upload[0], "byteLength": len(upload[1])}

    async def upload_abort(self, conn, params):
        self.uploads.pop(params.get("uploadId"), None)
        return {"aborted": True}

    def _readable(self, path):
        """A file resourceRead serves: in this bridge's attachment store or a chat's folder (never the home folder as
        a whole, nor credentials)."""
        real = Path(os.path.realpath(path))
        home = Path(os.path.realpath(os.path.expanduser("~")))  # only to keep credentials out, never to start in
        for blocked in BLOCKED:
            stop = home / blocked
            if real == stop or stop in real.parents:
                return False
        roots = {Path(os.path.realpath(self.store))}
        roots |= {Path(os.path.realpath(c.folder)) for c in self.chats.values()}
        roots -= {home, Path("/")}
        return any(real == root or root in real.parents for root in roots)

    async def resource_read(self, conn, params):
        path = _uri_path(params.get("uri"))
        if path is None or not path.is_absolute() or not self._readable(path):
            raise RpcError(PERMISSION_DENIED, "Outside this connection's chats and attachments.")
        if not path.is_file():
            raise RpcError(NOT_FOUND, "No such file.")
        data = path.read_bytes()
        position = int(params.get("position") or 0)
        length = params.get("length")
        chunk = data[position: position + int(length)] if isinstance(length, int) else data[position:]
        encoding = params.get("encoding") or "base64"
        payload = chunk.decode("utf-8", "replace") if encoding == "utf-8" else base64.b64encode(chunk).decode()
        result = {"data": payload, "encoding": encoding, "size": len(data)}
        kind = mimetypes.guess_type(path.name)[0]
        if kind:
            result["contentType"] = kind
        return result


async def list_groups(program, agent, spec):
    """The app's own list of its groups (``hermes profile list``), read by the row's format; None when it fails."""
    try:
        argv, env = launch([program, *[str(a) for a in spec["list"]]])
        proc = await asyncio.create_subprocess_exec(*argv, env=env, cwd=fire_folder(), stdin=asyncio.subprocess.DEVNULL,
                                                    stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.DEVNULL)
        out, _ = await asyncio.wait_for(proc.communicate(), 20)
    except (OSError, ValueError, TimeoutError):
        return None
    if proc.returncode != 0:
        return None
    return acp_agents.read_groups(spec, out.decode(errors="replace")) or None


async def main(*, home_type=AcpHome, profile=None):
    agent = os.environ["SAINT_ELMO_HOME_ID"]
    homes = Path(os.environ["SAINT_ELMO_HOMES"])
    registry.clear_stale_live(homes, agent)
    token = registry.new_token()
    host = AcpHost(token=token, server_info={"name": f"{agent}-fire-bridge", "version": "1.0.0"},
                   profile={"profile": "saint-elmo/1.0", "home": {"id": agent, "name": AGENTS[agent], "agent": agent},
                            "capabilities": ["start", "models", "queuePause", "attachments", "attachmentUpload", "where"],
                            # session/new and session/load carry Fire's window (window_servers)
                            "windowTools": True,
                            "dialect": {"otherWriters": "unknown"}, **(profile or {})})
    program = os.environ[acp_agents.program_env(agent)]
    spec = acp_agents.groups(agent)
    groups = await list_groups(program, agent, spec) if spec else None
    clients = []

    async def start_group(group):
        """One group's ACP process (``hermes -p <id> acp``), or None when it won't start."""
        client = AcpClient()
        try:
            await client.start(program, agent=agent, args=acp_agents.group_launch_args(agent, group["id"]))
        except (AcpError, OSError, TimeoutError, ValueError):
            await client.close()
            return None
        clients.append(client)
        return client

    try:
        if groups:
            # The app's own default group leads (it gets a new chat with no workspace named), then the others as listed.
            ordered = sorted(groups, key=lambda g: not g.get("active"))
            started = []
            for group in ordered:  # one at a time: each is a separate process
                client = await start_group(group)
                if client is not None:
                    started.append((group, client))
            if not started:
                raise AcpError(f"None of {AGENTS[agent]}'s {spec.get('title', 'groups').lower()} would start.")
            (first, client), rest = started[0], started[1:]
            home = home_type(host, client, agent, Path.cwd() / "sessions.json", group=first,
                           groups_title=spec.get("title"))
            for group, other in rest:
                home.add_lane(other, group)
            home.agents_changed()
        else:
            client = AcpClient()
            clients.append(client)
            await client.start(program, agent=agent)
            home = home_type(host, client, agent, Path.cwd() / "sessions.json")
        from fire_engine.desktop_platform import unix_sockets
        url = await host.serve_unix(registry.socket_path_for(homes, agent)) if unix_sockets() else await host.serve_tcp()
        registry.write_live(homes, agent, url=url, token=token, home_version="1.0.0")
        stop = asyncio.Event()
        for sig in (signal.SIGTERM, signal.SIGINT):
            with contextlib.suppress(NotImplementedError):
                asyncio.get_running_loop().add_signal_handler(sig, stop.set)
        discovery = host.spawn(home.start())
        tasks = [discovery]
        tasks.append(host.spawn(home.follow_lists()))
        if groups:
            tasks.append(host.spawn(home.follow_groups(start_group, lambda: list_groups(program, agent, spec),
                                                       float(spec.get("refreshS") or 30))))
        until_stop = asyncio.create_task(stop.wait())
        try:
            await asyncio.wait((until_stop, home.primary.client.reader), return_when=asyncio.FIRST_COMPLETED)
        finally:
            until_stop.cancel()
            for task in tasks:
                task.cancel()
            await asyncio.gather(until_stop, *tasks, return_exceptions=True)
    finally:
        registry.remove_live(homes, agent)
        await host.close()
        for client in clients:
            await client.close()
