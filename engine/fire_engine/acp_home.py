"""Expose the sessions of a local vendor ACP process through Fire's AHP host.

One map, not one build per app: every ACP app's primitives land on Fire's existing
ones here, once. An app that keeps several agents of its own (Hermes' profiles: the row's ``groups``) runs one ACP
process per group, and each group is a workspace in the panel, as Orca's worktrees are; Fire's attachments go as ACP
content blocks (an image block when the app takes images, else a resource_link).

What an app sends is read in one place (``acp_dialect``), and a replayed chat goes through the same reading as a running
one, so an old chat comes back with its words, reasoning, tools, output and changes in their order."""
from __future__ import annotations

import asyncio
import base64
import contextlib
import datetime
import itertools
import json
import logging
import mimetypes
import os
import re
import signal
import subprocess
import time
import uuid
from dataclasses import dataclass, field
from pathlib import Path

from urllib.parse import quote, unquote, urlsplit
from urllib.request import url2pathname

from fire_engine import acp_agents, acp_dialect, connection_features, image_shrink, key_folders, mcp_files, window_mcp
from fire_engine.acp_client import AGENTS, AcpClient, AcpClosed, AcpError, AcpSilent
from fire_engine.boxes.said import why
from fire_engine.cli_launch import launch
from fire_engine.desktop_platform import git_program, open_link
from fire_engine.fire_folder import fire_folder, project_folders
from fire_engine.homes.supervisor import chat_id
from saint_elmo_kit import find_text, registry
from saint_elmo_kit.attached import attachment, named_files, told_apart
from saint_elmo_kit.chat_files import Disk
from saint_elmo_kit.chat_list import ANSWER_S, ChatList, Lists, Row, first_words
from saint_elmo_kit.cut_off import last_said, lasted
from saint_elmo_kit.host import (CONFLICT, FOR_ROW, NO_ANSWER, OWN_MODELS, Host, ROOT, RpcError, INVALID_PARAMS, NOT_FOUND, PERMISSION_DENIED, SESSION_EXISTS, extension_error,
                                 reduce_any)
from saint_elmo_kit.live_output import LiveOutput
from saint_elmo_kit.notice import say_goal
from saint_elmo_kit.pages import METHOD as PAGE, Pages, address, of_result as page_of_result
from saint_elmo_kit.pictures import LARGEST, Pictures, of_result
from saint_elmo_kit.plain_error import NO_REASON, plain_error
from saint_elmo_kit.retry import retry_part
from saint_elmo_kit.task_list import tasks_part
from saint_elmo_kit.start_reason import say_start_failed, start_reason
from saint_elmo_kit import approval_words
from saint_elmo_kit.tool_facts import ASKED_BECAUSE, ASKS, FOUND, GIVEN as ALL_GIVEN, PLAN, WORDS, asks_meta, changes_meta, steered_id, steered_part


def stamp(at):
    return at.isoformat(timespec="milliseconds")


def now():
    return stamp(datetime.datetime.now(datetime.UTC))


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


def read_settings(result, dialect=None):
    """The chat settings an agent reports besides its model, each as ``{key, title, choices, current, how}``: every
    session config option of type select (ACP's "mode" category and any other), else the older ``modes`` block.
    The key is the option's own id, except for its effort setting and the one that decides whether it asks first, which
    take the names Fire's own controls read (acp_dialect.setting_key); ``how`` keeps the id the agent gave it, and a
    write goes back under that. ``dialect``: the settings the app's row leaves out, and its window's names for choices."""
    out, dialect = [], dialect or {}
    withheld, names = dialect.get("withheldSettings") or (), dialect.get("choiceNames") or {}
    for option in result.get("configOptions") or []:
        if not isinstance(option, dict) or option.get("category") == "model" or not isinstance(option.get("id"), str):
            continue
        key, taken = acp_dialect.setting_key(option), {s["key"] for s in out}
        if key in taken and key != acp_dialect.EFFORT:
            key = option["id"]  # a second one of its category: under its own id
        if (option.get("type") not in (None, "select") or option["id"] == "model" or option["id"].startswith("saint-elmo/")
                or option["id"] in withheld or key in taken):
            continue
        choices = _flat_options(option.get("options"))
        if called := names.get(option["id"]):
            choices = [{**choice, "name": called.get(choice["id"], choice["name"])} for choice in choices]
        if choices and not (key == acp_dialect.EFFORT and len(choices) < 2):  # one level is nothing to choose
            out.append({"key": key, "title": str(option.get("name") or option["id"]).strip() or option["id"],
                        "choices": choices, "current": option.get("currentValue"), "how": ["config", option["id"]]})
    legacy = result.get("modes")
    if not any(s["key"] == "mode" for s in out) and isinstance(legacy, dict) and isinstance(legacy.get("availableModes"), list):
        choices = [{"id": m["id"], "name": str(m.get("name") or m["id"])}
                   for m in legacy["availableModes"] if isinstance(m, dict) and isinstance(m.get("id"), str)]
        if choices:
            out.append({"key": "mode", "title": "Mode", "choices": choices, "current": legacy.get("currentModeId"),
                        "how": ["legacy-mode"]})
    return out


def under_their_names(values, settings):
    """A chat's kept settings under the keys ``read_settings`` gives them: an earlier Fire kept some under the app's id."""
    names = {s["how"][1]: s["key"] for s in settings if (s.get("how") or [])[:1] == ["config"] and s["how"][1] != s["key"]}
    return {**{key: value for key, value in values.items() if key not in names},
            **{names[key]: value for key, value in values.items() if key in names}}


#: A workspace that is one of the app's own groups (Hermes' profiles): ``group/<id>`` (the panel's ``<home>~group/<id>``).
GROUP_PREFIX = "group/"
#: How often each lane's thread list is read again (a thread made or written in the app itself shows here).
#: How many sessions' "/" commands one app process keeps (its chats, and those it opened for a moment).
COMMANDS_KEPT = 256
#: AHP's mark of a closed chat in its status.
ARCHIVED = 64
#: Why nothing can be written in the chat of an agent another chat runs.
READ_ONLY = "Read-only here"
#: How long an app may take over its first chat: just under what the engine waits for it (``layers.START_TIMEOUT_S``), so
#: that a chat that comes too late is this bridge's to report.
START_S = 55.0
#: How long opening a chat waits for its app: just under what the engine waits (``HomeClient``), so that it hears why.
OPEN_S = 8.0
UNTITLED = "New chat"  # a chat's title until its first message, its app or the user names it
#: What an app of which only its ACP is known offers (``connection_features``).
SHARED_FEATURES = Path(__file__).resolve().parents[1] / "connections" / "acp" / "features.json"
logger = logging.getLogger(__name__)
#: Image types ACP's image block carries (the Anthropic and OpenAI image types every agent here takes), and their size.
IMAGE_TYPES = ("image/png", "image/jpeg", "image/gif", "image/webp")
IMAGE_MAX = 5 * 1024 * 1024
UPLOAD_MAX = 50 * 1024 * 1024
HANDOFF_CHARS = 60_000  # of a chat's words, given to the agent it is handed to


#: How the id of a turn begins that only Fire knows of (its question about a new chat's folder): no app plays it back.
OWN_TURN = "folder-"
#: And of one that only holds what the app says of the chat's goal between two turns: the app says its goal again.
GOAL_TURN = "goal-"


def goal_word(change) -> str:
    """What the user does with a goal, as it follows /goal in an app that has the command."""
    if change.get("kind") == "set":
        return change["objective"]
    return "clear" if change.get("kind") == "clear" else "pause" if change.get("status") == "paused" else "resume"


def folder_settled(turn) -> bool:
    """That question answered, with nothing asked of the agent in it: no row says it "worked"."""
    return turn["id"].startswith(OWN_TURN) and turn.get("state") == "complete"


#: How long an app may take to say what became of words added to a turn that is over, and to say them itself.
SETTLES_S = 10.0
#: How long an app has for what a page asks of its tool.
PAGE_S = 280.0
#: The words a running call is shown with (``titleLater``).
SHOWN = "fire/shown"
#: What a question about a folder ends with once the user has said yes for that folder in another chat.
GIVEN = "given"


def _from_user(part):
    return (part.get("_meta") or {}).get("saint-elmo/role") == "user"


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


def going(turns, action):
    """The first of the turns a ``chat/truncated`` takes away: the one after ``turnId``, or the first. None: it isn't one the
    user's own message began."""
    kept = action.get("turnId")
    at = 0 if kept is None else next((n + 1 for n, turn in enumerate(turns) if turn["id"] == kept), None)
    if at is None or at >= len(turns) or turns[at]["id"].startswith(OWN_TURN) or \
            (turns[at]["message"].get("origin") or {}).get("kind") == "systemNotification":
        return None
    return at


def point_of(turns, at, points):
    """Which of the app's messages turn ``at`` began with. ``points``: (words, which) of each message the app has. Both are read
    from the end, and have to say the same: Fire guesses nothing. An app can leave out a turn that was stopped or failed, keep
    a "/" command in other words, and have words added to a turn as a message of their own, or not at all."""
    left, spare = list(points), 0

    def take(words):
        nonlocal spare
        ours = words.strip()
        for skipped in range(min(spare + 1, len(left))):
            theirs, which = left[-1 - skipped]
            if theirs.strip().startswith(ours) if ours else not theirs.strip():
                del left[-1 - skipped:]
                spare -= skipped
                return which
        return None
    for number in range(len(turns) - 1, at - 1, -1):
        turn = turns[number]
        if turn["id"].startswith(OWN_TURN):
            continue
        for part in reversed(turn.get("responseParts") or []):
            if _from_user(part):
                take(str(part.get("content") or ""))
        message = turn["message"]
        which = take(message["text"])
        if which is None and number > at:
            if turn.get("state") == "complete" and not message["text"].startswith("/") and (message.get("origin") or {}).get("kind") != "systemNotification":
                return None
            spare += 1
    return which


def reply_of(turn):
    """The words of a turn's reply, without its spaces."""
    return "".join("".join(str(part.get("content") or "").split()) for part in turn.get("responseParts") or []
                   if part.get("kind") == "markdown" and not _from_user(part))


@dataclass
class Chat:
    key: str
    vendor_id: str
    folder: Path
    title: str
    loaded: bool = False
    task: asyncio.Task | None = None
    lock: asyncio.Lock = field(default_factory=asyncio.Lock)
    #: The app's replay while it loads, as a chat state of its own holding the turn being read (None: not loading), and
    #: the turns read before it.
    history: dict | None = None
    replayed: list = field(default_factory=list)
    #: When the replayed words were said (``acp_dialect.said_at``); None: the app doesn't tell, or no replay is read.
    said_at: datetime.datetime | None = None
    #: The app's own mark of each message in its replay (``rewind``), by turn, while the user goes back to one; and that replay.
    marks: dict | None = None
    played: list = field(default_factory=list)
    permissions: dict = field(default_factory=dict)
    words: dict = field(default_factory=dict)  # by call: what the user wrote beside their answer to it, until it is read
    #: The app's questions the user hasn't answered: AHP request id -> future of the user's dispatch (None: none came).
    questions: dict = field(default_factory=dict)
    pages: dict = field(default_factory=dict)  # a page a server asked for, by the app's id of it -> its AHP request id
    tools: set = field(default_factory=set)
    tool_facts: dict = field(default_factory=dict)  # a running call's content and output, as its updates bring them
    live_output: LiveOutput | None = None  # what the turn's running calls print
    #: An approval the app asks under an id of its own -> the call it is for (``acp_dialect.call_of_approval``).
    approvals: dict = field(default_factory=dict)
    #: The app's message each part of the running turn belongs to (ACP ``messageId``): part id -> message id.
    messages: dict = field(default_factory=dict)
    #: The turn on screen is only there for what the app asks (``turn_to_ask``): it ends with the user's last answer.
    aside: bool = False
    #: The requests on screen the app itself says a helper asks: the chat's own turn doesn't end them.
    helpers_ask: set = field(default_factory=set)
    #: The user named this chat: the app's own title never replaces it.
    named: bool = False
    #: The session of the app's own chat this one carries on (``x-saint-elmo/continue``).
    continues: str | None = None
    #: The effort setting this session reported (its choices depend on its model); None until it reported any setting,
    #: {} when it has none.
    effort: dict | None = None
    #: The model chosen for this chat in Fire (None: the agent's own default). Never written to the agent's config.
    model: str | None = None
    #: The chat's other settings chosen in Fire (mode, …): key -> value; the agent's default for the rest.
    settings: dict = field(default_factory=dict)
    #: What the app itself says this chat runs on, its model and every setting (``hear``): what is shown.
    said: dict = field(default_factory=dict)
    #: The model and settings the user picked while the app replied, until it has taken them (``tell_app``); one at a time.
    picked: dict = field(default_factory=dict)
    telling: asyncio.Lock = field(default_factory=asyncio.Lock)
    #: Another program wrote in it since Fire read it.
    elsewhere: bool = False
    #: The app's group this chat lives in (a Hermes profile's id); "" for an app with one ACP process.
    lane: str = ""
    #: Listed by the app (not started or saved by Fire): it goes when its group goes.
    listed: bool = False
    #: The app's own "last changed" for this thread (session/list ``updatedAt``), as last seen.
    updated: str | None = None
    #: The app's own id of the last message shown, for a connection that reads on from there (OpenCode's server).
    seen: str | None = None
    #: The app's own id of the turn it runs, for an app that wants it back with words added to it (``steerRun``).
    run: str | None = None
    #: Why the running turn failed, from an app that says so as its reply (``failedReply``).
    failed: str | None = None
    #: Words the app took for the running turn and says itself when it reads: its id of them -> Fire's; and those it has read.
    handed: dict = field(default_factory=dict)
    read_in: set = field(default_factory=set)
    #: Words the app didn't read in the turn they were added to, and says itself next (``steerSettled``): Fire's id of them.
    resent: str | None = None
    #: The app runs a turn of its own here (``ownTurns``): what ends it, with the stop reason; and why the queue stood still then.
    own_turn: asyncio.Future | None = None
    #: What the app said of the chat's goal while it was read (``goal_said``).
    goal: tuple | None = None
    held: str | None = None
    #: The app has ended the turn and Fire is still reading what is left of it; the app has begun its next one meanwhile.
    finishing: bool = False
    begins: bool = False
    #: The agents this chat's own agent ran (``acp_dialect``'s ``subagents``): their session -> its row; and the calls only an
    #: approval of theirs named, whose end the app doesn't say.
    agents: dict = field(default_factory=dict)
    theirs: dict = field(default_factory=dict)
    #: The chat whose agent runs this one, which is only read here.
    parent: str | None = None
    #: What was chosen for a new chat, until its app starts it.
    config: dict = field(default_factory=dict)
    #: The app won't open this chat until the user trusts its folder (``acp_dialect``'s ``folderTrust``).
    untrusted: bool = False
    #: The user stopped the running turn themselves.
    stopped: bool = False
    #: The provider it runs on (``providerSetting``), its models when that isn't a new chat's provider, and how many of the
    #: app's failed turns (``Lane.failures``) the provider was read again for.
    provider: str | None = None
    models: list | None = None
    reread: int = 0
    #: Fire ran a turn since: the app's next change of ``updatedAt`` is that turn, not another program's.
    own_change: bool = False
    #: The app's process that has this thread open (its client): one that opens a thread once has to close it to read it again.
    open_in: object | None = None

    @property
    def session(self):
        return f"ahp-session:/{self.key}"

    @property
    def channel(self):
        return f"ahp-chat:/{self.key}"

    def params(self):
        return {"sessionId": self.vendor_id, "cwd": str(self.folder), "mcpServers": [] if self.parent else window_servers(self.key)}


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
    #: What the app says its own way (``acp_dialect``), as it holds for this process's program.
    dialect: dict = field(default_factory=dict)
    #: A model or an effort was set in a chat since the app started: its next new chat would start on that (``modelCarries``).
    carried: bool = False
    #: The folders whose trust is settled for as long as the app runs (``folder_ready``).
    folders: set = field(default_factory=set)
    #: The provider a new chat runs on, whose ``models`` these are (``providerSetting``).
    provider: str | None = None
    #: How many turns the app ended with an error since it started.
    failures: int = 0
    #: Each session's "/" commands as the app listed them, by its own session id (they can come before session/new answers).
    commands: dict = field(default_factory=dict)
    #: The app's threads, read a batch at a time (``AcpHome.start_lane``): its list, and one of archived ones where it has it.
    lists: tuple = ()
    reading: list = field(default_factory=list)

    @property
    def list(self):
        return self.lists[0] if self.lists else None

    def read_cache(self):
        known = registry.read_json(self.models_file) or {}
        self.models = [m for m in known.get("models") or [] if isinstance(m, dict) and isinstance(m.get("id"), str)]
        self.model_how = known.get("how") if isinstance(known.get("how"), list) else None
        self.model_default = known.get("current") if isinstance(known.get("current"), str) else None
        self.provider = known.get("provider") if isinstance(known.get("provider"), str) else None
        self.settings = [{**s, "key": acp_dialect.EFFORT} if s["key"] in acp_dialect.EFFORT_IDS else s
                         for s in known.get("settings") or [] if isinstance(s, dict) and isinstance(s.get("key"), str)]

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
        if self._looks_further(method, params) and method == "subscribe":
            await self.lists.reach(str(params.get("channel")))
        if method == "subscribe" and (chat := self.bridge.chats.get(params.get("channel"))):
            for_row = (params.get("_meta") or {}).get(FOR_ROW) is True
            try:
                await (self.bridge.look(chat) if for_row else self.bridge.show(chat))
            except TimeoutError as exc:
                raise RpcError(-32000, NO_ANSWER) from exc
            except (AcpError, OSError) as exc:
                raise RpcError(-32000, str(exc)) from exc
        return await super()._dispatch_request(conn, method, params)


class AcpHome:
    #: The app opens every chat on its defaults, whatever it ran on: what its own record says of the chat is set in it again.
    forgets_on_load = False

    def __init__(self, host, client, agent, state_file, *, group=None, groups_title=None, name=None):
        self.name = name or AGENTS[agent]
        self.host, self.agent, self.state_file = host, agent, state_file
        #: The app's row and dialect, as they hold for the program new chats start in.
        self.row = getattr(client, "row", None) or acp_agents.rows().get(agent, {})
        self.dialect = self.row.get("dialect") or {}
        #: The agents of chats that are being read: their session -> what they said so far (``helper_started``).
        self.reading = {}
        self.chats = {}
        self.by_vendor = {}
        self.creating = set()
        self.loading = {}
        self.uploads = {}
        self.closed = False
        self.saved = registry.read_json(state_file) or {}
        #: The app keeps several agents of its own (Hermes' profiles), each its own lane, shown as a workspace.
        self.grouped = group is not None
        self.groups_title = groups_title or "Profiles"
        self.lanes = {}
        #: Lanes that aren't running now and are started again: their chats can still be written in (``follow_before``).
        self.expected = set()
        self.begun = False
        self.groups_changed = asyncio.Event()
        self.lists, self.disk = Lists(host, self.list_of), Disk()
        self.primary = self.add_lane(client, group)
        self.store = state_file.with_name("attachments")
        self.pictures = Pictures(self.store)
        self.app_pages = Pages(self.store, self.page_read, self.page_call)
        self.mcp_lock = asyncio.Lock()
        host.bridge = self
        host.on_dispatch = self.dispatch
        host.requests["x-saint-elmo/where"] = self.where
        host.requests["x-saint-elmo/handoffContext"] = self.handoff_context
        host.requests["createSession"] = self.create_session
        host.requests["x-saint-elmo/queueResume"] = self.resume_queue
        host.requests["x-saint-elmo/composerPrompts"] = self.list_prompts
        host.requests["x-saint-elmo/attachmentUploadStart"] = self.upload_start
        host.requests["x-saint-elmo/attachmentUploadAppend"] = self.upload_append
        host.requests["x-saint-elmo/attachmentUploadCommit"] = self.upload_commit
        host.requests["x-saint-elmo/attachmentUploadAbort"] = self.upload_abort
        host.requests["resourceRead"] = self.resource_read
        host.requests["x-saint-elmo/findPaths"] = self.find_paths
        host.requests["x-saint-elmo/search"] = self.search_files
        if agent in mcp_files.ADAPTERS:
            host.requests["x-saint-elmo/mcpRegistration"] = self.register_mcp
        if "close" in (self.dialect.get("methods") or {}):
            for name, handler in (("close", self.close_chat), ("reopen", self.reopen_chat), ("closed", self.closed_chats)):
                host.requests[f"x-saint-elmo/{name}"] = handler
        if self.dialect.get("subagents"):
            host.requests["x-saint-elmo/crew"] = self.crew
        if self.dialect.get("goal"):
            host.requests["x-saint-elmo/goal"] = self.goal
            host.profile["goal"] = 1
        if self.dialect.get("pages"):
            host.requests[PAGE] = self.page
        host.add_channel(ROOT, {"agents": self.root_agents(), "activeSessions": 0})

    # ── lanes: one ACP process each (the app's only one, one per group, or one for the chats of the program it was before) ──

    def add_lane(self, client, group=None):
        key = str(group["id"]) if group else (getattr(client, "row", None) or {}).get("chatsUnder", "")
        name = str((group or {}).get("name") or (key if group else "") or self.name)
        lane = Lane(key, name, client, self.state_file.with_name(f"models-{key}.json" if key else "models.json"))
        lane.dialect = getattr(client, "dialect", None) or self.dialect
        lane.read_cache()
        self.lanes[key] = lane
        if (reader := getattr(client, "reader", None)) is not None:
            reader.add_done_callback(lambda _: self.groups_changed.set())
        client.on_update = lambda params: self.update(lane, params)
        client.on_permission = lambda params: self.permission(lane, params)
        client.on_question = lambda method, params: self.question(lane, method, params)
        client.on_plan = lambda params: self.plan(lane, params)
        client.on_notice = lambda method, params: self.notice(lane, method, params)
        return lane

    def dialect_for(self, chat):
        return (self.lanes.get(chat.lane) or self.primary).dialect

    def begun_before(self):
        """Did this connection run on the program the app was before? Then chats of it may be here: they have no lane's word."""
        return bool(self.primary.key) and not self.grouped and (
            self.state_file.with_name("models.json").exists() or any(not row.get("lane") for row in self.saved.values()))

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
        if self.row.get("modelDefault") == "app":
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
        models = self.models_of(chat, lane)
        if models and lane.model_how:
            ids, names, current = [m["id"] for m in models], [m["name"] for m in models], self.runs_on(chat, "model", lane)
            if current and current not in ids:  # it runs on one the app doesn't offer: under its own id
                ids, names = [*ids, current], [*names, current]
            props["model"] = {"type": "string", "title": "Model", "enum": ids, "enumLabels": names, "chatMutable": True,
                              **({OWN_MODELS: True} if chat.models is not None or not self.grouped and lane is not self.primary else {})}
            if current:
                props["model"]["default"] = values["model"] = current
        for setting in self.settings_of(chat, lane):
            ids = [c["id"] for c in setting["choices"]]
            current = self.runs_on(chat, setting["key"], lane, ids, setting.get("current"))
            props[setting["key"]] = self.setting_field(setting)
            if current in ids:
                props[setting["key"]]["default"] = values[setting["key"]] = current
        if not props:
            return None
        return {"schema": {"type": "object", "properties": props}, "values": values}

    def runs_on(self, chat, key, lane, offered=None, default=None):
        """What the chat has for its model or a setting, to show: what the user picked during the reply and the app is still
        to take, the app's own word, else what was chosen for it here. The
        default a new chat starts on stands only for one that is new, or whose app has opened it and doesn't say."""
        chosen = chat.model if key == "model" else chat.settings.get(key)
        for value in (chat.picked.get(key), chat.said.get(key), chosen, None if chat.vendor_id else chat.config.get(key)):
            if value and (offered is None or value in offered):
                return value
        return None if self.will_say(chat) else lane.model_default if key == "model" else default

    def will_say(self, chat):
        """The app says what this chat runs on as soon as it is opened."""
        return bool(chat.vendor_id) and not chat.loaded

    def hear(self, chat, result):
        """The app's own word on what this chat runs on, from any answer or notice of it that lists its settings."""
        if not isinstance(result, dict):
            return
        found, settings = read_models(result), read_settings(result, self.dialect_for(chat))
        if found and isinstance(found[1], str) and found[1]:
            chat.said["model"] = found[1]
        for setting in settings:
            if setting.get("current") in {c["id"] for c in setting["choices"]}:
                chat.said[setting["key"]] = setting["current"]
        if isinstance(result.get("configOptions"), list) and not any(s["key"] == acp_dialect.EFFORT for s in settings):
            chat.said.pop(acp_dialect.EFFORT, None)  # its model has none

    def keep(self, chat):
        """What the app says is what this chat goes on with after a restart, also where it isn't what was chosen here."""
        lane = self.lanes.get(chat.lane) or self.primary
        for key, value in chat.said.items():
            if key == "model":
                chat.model = value if value != lane.model_default else None
            elif value == self.setting_default(key, lane):
                chat.settings.pop(key, None)
            elif key != acp_dialect.EFFORT or key in chat.settings:  # an effort nobody chose stays the app's own
                chat.settings[key] = value

    async def choose(self, chat, key, value, *, picked=False):
        """Set the chat's model or a setting in the app, and take its answer for what the chat runs on now. ``picked``: by
        the user, for this chat."""
        answer = await (self.set_model(chat, value) if key == "model" else self.set_setting(chat, key, value))
        if picked and key == acp_dialect.EFFORT:
            chat.settings[key] = value
        chat.said[key] = value
        self.hear(chat, answer)

    def pick(self, chat, config):
        """The user changes settings while the app replies: they show at once, and the app is told at once, beside its reply."""
        chat.picked.update(config)
        self.sync_config(chat)
        self.host.spawn(self.tell_app(chat))

    async def tell_app(self, chat, *, over=False):
        """Tell the app what the user picked during its reply. ACP lets a session's settings change at any time; what an app
        refuses while it replies stays picked and is told again once the reply is ``over``, before the next message. Refused
        then too, the chat shows what the app has."""
        async with chat.telling:
            for key, value in list(chat.picked.items()):
                try:
                    await self.choose(chat, key, value, picked=True)
                    taken = chat.said.get(key) == value
                except (AcpError, TimeoutError, OSError) as exc:
                    taken = False
                    logging.info("%s didn't take %s (%s)", self.name, key, exc)
                if chat.picked.get(key) == value and (taken or over or chat.task is None):
                    del chat.picked[key]
            self.keep(chat)
        self.sync_config(chat)
        if chat.key in self.saved:
            self.save(chat)

    async def reply_over(self, chat):
        """The reply has ended and the next message hasn't begun: what the app wouldn't take during it is told now."""
        chat.finishing = True
        while chat.picked:
            await self.tell_app(chat, over=True)

    @staticmethod
    def models_of(chat, lane):
        return lane.models if chat.models is None else chat.models

    @staticmethod
    def setting_field(setting, *, mutable=True):
        return {"type": "string", "title": setting["title"], "enum": [c["id"] for c in setting["choices"]],
                "enumLabels": [c["name"] for c in setting["choices"]], "chatMutable": mutable}

    @staticmethod
    def settings_of(chat, lane):
        """The settings this chat offers: the app's, with the effort choices this session itself reported."""
        if chat.effort is None:
            return lane.settings
        return [*(s for s in lane.settings if s["key"] != acp_dialect.EFFORT), *([chat.effort] if chat.effort else [])]

    def read_effort(self, chat, result):
        """This session's effort setting, from any answer or notice that lists its settings; a model without one has none."""
        if not isinstance(result, dict) or not isinstance(result.get("configOptions"), list):
            return
        found = next((s for s in read_settings(result, self.dialect_for(chat)) if s["key"] == acp_dialect.EFFORT), {})
        if found == (chat.effort or {}) and not (chat.effort is None and any(
                s["key"] == acp_dialect.EFFORT for s in (self.lanes.get(chat.lane) or self.primary).settings)):
            return
        chat.effort = found
        self.keep_effort(chat, chat.settings.get(acp_dialect.EFFORT))
        if chat.channel in self.host.states:
            self.sync_config(chat)

    def keep_effort(self, chat, wanted):
        """The chat's chosen effort, when its model has it; None (and forgotten) when the model it was chosen for is gone."""
        level = self.closest_effort(wanted, [c["id"] for c in (chat.effort or {}).get("choices") or []]) if wanted is not None else None
        if level is None:
            chat.settings.pop(acp_dialect.EFFORT, None)
        else:
            chat.settings[acp_dialect.EFFORT] = level
        return level

    def closest_effort(self, wanted, offered):
        """What a model runs at for an effort chosen elsewhere: that one or none, unless the app has a rule of its own."""
        return wanted if wanted in offered else None

    def learn(self, result, *, new=True, lane=None):
        """Take the models out of a session/new (``new``: its model is the agent's default) or session/load result;
        publish them when they changed. Returns the session's current model, if the result names one."""
        lane = lane or self.primary
        settings = read_settings(result or {}, lane.dialect)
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
                                                           "settings": lane.settings, **({"provider": lane.provider} if lane.provider else {})})
        except OSError:
            pass
        if changed:
            self.agents_changed()
            for chat in self.chats.values():
                if chat.lane == lane.key:
                    self.sync_config(chat)
        return current if isinstance(current, str) else None

    def learn_new(self, chat, result, lane):
        """What a new chat tells: the app's defaults. On another provider than the last new one, the chats that ran on that one
        keep its models."""
        self.read_provider(chat, result)
        if chat.provider and chat.provider != lane.provider:
            for other in self.chats.values():
                if other.lane == lane.key and lane.provider and other.provider == lane.provider:
                    other.models = lane.models
                elif other.lane == lane.key and other.provider == chat.provider:
                    other.models = None
            lane.provider = chat.provider
        self.learn(result, lane=lane)

    def learn_old(self, chat, result, lane):
        """What a chat of before tells. Where models are a provider's, its list is this chat's only once a new chat told its own:
        it can be another provider's, and it has the chat's model in it, offered or not."""
        self.read_provider(chat, result)
        found = read_models(result or {}) if chat.provider else None
        if found and lane.provider:
            chat.models = found[0] if (chat.provider, found[0]) != (lane.provider, lane.models) else None
            return found[1] if isinstance(found[1], str) else None
        if found:  # no new chat told yet: this one's models, and its own as the default
            lane.model_default = None
        return self.learn(result, new=False, lane=lane)

    def read_provider(self, chat, result):
        setting = self.dialect_for(chat).get("providerSetting")
        for option in (result or {}).get("configOptions") or []:
            if setting and isinstance(option, dict) and option.get("id") == setting:
                chat.provider = option.get("currentValue")

    def sync_config(self, chat):
        """Give an existing chat the settings the agent has now told us about."""
        config, state = self.config_for(chat), self.host.states.get(chat.channel)
        if config is not None and state is not None:
            self.host.settings_are(chat.channel, config["values"], config["schema"])

    async def set_setting(self, chat, key, value):
        """Change one of this session's other settings (its mode, …) through ACP, the way the agent offered it. The app's
        answer, where it lists its settings (``choose``)."""
        lane = self.lanes.get(chat.lane) or self.primary
        setting = next((s for s in self.settings_of(chat, lane) if s["key"] == key), None)
        how = (setting or {}).get("how") or []
        if how[:1] == ["config"]:
            answer = await lane.client.call("session/set_config_option", {
                "sessionId": chat.vendor_id, "configId": how[1], "value": value}, timeout=30)
            self.read_effort(chat, answer)
            lane.carried = lane.carried or key == acp_dialect.EFFORT and lane.dialect.get("modelCarries") is True
            return answer
        if how[:1] != ["legacy-mode"]:
            raise AcpError(f"This app doesn't offer {key!r} here.")
        await lane.client.call("session/set_mode", {"sessionId": chat.vendor_id, "modeId": value}, timeout=30)

    async def provider_again(self, chat, lane):
        """An app that keeps a provider's key and server from when it started reads them again after a turn that failed: the
        user may have put them right there. What it says to that is left to the message that follows."""
        if not chat.provider or chat.reread == lane.failures:
            return
        chat.reread = lane.failures
        with contextlib.suppress(AcpError, TimeoutError):
            result = await lane.client.call("session/set_config_option", {
                "sessionId": chat.vendor_id, "configId": lane.dialect["providerSetting"], "value": chat.provider}, timeout=30)
            self.learn_old(chat, result, lane)  # its models too, when the provider couldn't list them before
            self.read_effort(chat, result)

    def changed_by_the_app(self, chat, update):
        """The app changed something itself (Gemini leaves Plan when its plan is approved), or the user did in its own
        window: the chat shows what holds."""
        before = dict(chat.said)
        self.hear(chat, update)
        mode = update.get("currentModeId")
        lane = self.lane_of(chat) or self.primary
        if mode and any(s["key"] == "mode" and mode in {c["id"] for c in s["choices"]} for s in lane.settings):
            chat.said["mode"] = mode
        self.keep(chat)
        self.sync_config(chat)
        if chat.said != before and chat.key in self.saved:
            self.save(chat)

    def setting_default(self, key, lane=None):
        if key == acp_dialect.EFFORT:
            return None  # it goes with the chat's model: what the user picked is kept as picked
        return next((s.get("current") for s in (lane or self.primary).settings if s["key"] == key), None)

    async def set_model(self, chat, model):
        """Switch this session's model through ACP. Fire writes nothing of the app's own; an app that keeps the
        last choice as its own default (Cursor, as its own /model does) does that itself."""
        lane = self.lanes.get(chat.lane) or self.primary
        how = lane.model_how or []
        if how[:1] == ["config"]:
            answer = await lane.client.call("session/set_config_option", {
                "sessionId": chat.vendor_id, "configId": how[1], "value": model}, timeout=30)
            self.read_effort(chat, answer)
            lane.carried = lane.carried or lane.dialect.get("modelCarries") is True
            return answer
        if how[:1] != ["legacy"]:
            raise AcpError("No models listed yet")
        await lane.client.call("session/set_model", {"sessionId": chat.vendor_id, "modelId": model}, timeout=30)

    async def start(self):
        untimed = [row for row in self.saved.values() if not row.get("used")]  # an earlier Fire kept no time
        if untimed:
            written = datetime.datetime.fromtimestamp(self.state_file.stat().st_mtime, datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
            for row in untimed:
                row["used"] = last_said(row.get("turns")) or written
            registry.write_private_json(self.state_file, self.saved)
        for key, row in self.saved.items():
            settings = {acp_dialect.EFFORT if name in acp_dialect.EFFORT_IDS else name: value
                        for name, value in (row.get("settings") or {}).items()}
            if known := self.lanes.get(str(row.get("lane") or "")):
                settings = under_their_names(settings, known.settings)
            chat = Chat(key, row["vendor"], Path(row["cwd"]), row["title"], model=row.get("model"),
                        settings=settings, lane=str(row.get("lane") or ""), named=row.get("named") is True, seen=row.get("seen"),
                        continues=row.get("continues"), said=dict(row.get("said") or {}))
            self.add(chat, turns=[turn for turn in row.get("turns") or [] if not folder_settled(turn)], modified=row["used"])
            if row.get("queue"):  # Fire closed before they went: the user sends them on
                self.host.states[chat.channel]["queuedMessages"] = row["queue"]
                self.publish_queue(chat, "stopped")
            if row.get("turns"):  # one an earlier Fire left without a name
                self.name_by(chat, row["turns"][0].get("message") or {})
        self.begun = True
        for lane in list(self.lanes.values()):
            self.start_lane(lane)

    # ── the app's threads ──

    def start_lane(self, lane):
        """Read the lane's threads, the newest first, beside everything else. No session of Fire's own, not even an empty
        one to read the models from: most apps keep it as a chat. The first chat the person opens or starts here tells them
        (``learn``), and they are remembered."""
        if not lane.lists and self.can_list(lane):
            lane.lists = self.list_lane(lane)
            lane.reading = [self.host.spawn(self.lists.add(chats).follow()) for chats in lane.lists]

    def list_changed(self, lane):
        for chats in lane.lists:
            chats.changed()

    async def follow_app(self):
        """What else an app's own connection follows, for as long as the bridge runs."""

    def can_list(self, lane):
        return lane.can_load and lane.offers("list")

    def list_lane(self, lane):
        """How one lane's threads are read (``ChatList``s): ACP's ``session/list``, every folder, by its cursor. ACP names no order and no
        size of a page, and can't look for one session or for words; the apps seen so far list the newest first. An app that
        looks for words itself (``listSearch``), hands over one chat (``methods``' ``info``) or lists its archived ones among
        the others (``listArchived``) says so in its row; those archived have a list of their own, so they take no open one's place."""
        words_key, mark = lane.dialect.get("listSearch"), lane.dialect.get("listArchived")

        def closed(row):
            return bool(mark and acp_dialect.at(row, ("_meta", mark)))

        def rows_of(sessions):
            return [self.listed_row(lane, row["sessionId"], acp_dialect.changed_at(row, lane.dialect), row.get("title"), row, *([closed(row)] if mark else ()))
                    for row in sessions or [] if isinstance(row, dict) and row.get("sessionId")]

        async def page(params):
            result = await lane.client.call("session/list", params, timeout=ANSWER_S)
            return rows_of(result.get("sessions")), result.get("nextCursor")

        async def read(cursor):
            rows, below = await page({"cursor": cursor} if cursor else {})
            if archived and (gone := [row for row in rows if closed(row.item)]):
                await archived[0].came(gone)
                rows = [row for row in rows if not closed(row.item)]
            return rows, below

        def show(rows):
            later = []
            for row in rows:
                if not self.remember_session(lane, row["sessionId"], row.get("cwd"), row.get("title"), acp_dialect.changed_at(row, lane.dialect)):
                    later.append(row)
                elif mark and (chat := self.by_vendor.get((lane.key, row["sessionId"]))) is not None:
                    self.show_archived(chat, closed(row))
            return later

        async def search(words, limit):
            return (await page({"_meta": {words_key: words}}))[0][:limit]

        async def one(key):
            known = self.chats.get(f"ahp-chat:/{key}")
            vendor = known.vendor_id if known else unquote(key.removeprefix(f"acp-{lane.key}." if lane.key else "acp-"))
            try:
                found = await lane.client.call(own["info"], {"sessionId": vendor})
            except AcpError:
                return None
            return next(iter(rows_of([found.get("session")])), None)

        async def nothing(*_):  # the closed ones come out of the reading of the others, and a search finds both
            return []

        own, archived = getattr(lane.client, "own", {}), []
        chats = self.chat_list(lane, read, show, **({"search": search} if words_key else {}), **({"one": one} if "info" in own else {}))
        if mark:
            async def none(_):
                return [], None
            archived.append(self.chat_list(lane, none, show, search=nothing, after=chats))
        return chats, *archived

    def chat_list(self, lane, read, show, **which):
        return ChatList(lane.name, read, show, drop=self.drop_key, stays=self.stays, **which)

    def listed_row(self, lane, vendor, when, title, item, *said, **more):
        """``more``: what tells the app's helpers from the user's chats (``Row``), where the app says it."""
        return Row(self.key_of(lane, vendor), when, item, said=(title, *said), text=f"{title or ''} {vendor}", **more)

    def key_of(self, lane, vendor):
        """Fire's key for one of the lane's threads: the one it has here, else the one it gets when it is listed."""
        known = self.by_vendor.get((lane.key, vendor))
        return known.key if known is not None else "acp-" + (f"{lane.key}." if lane.key else "") + quote(vendor, safe="")

    def list_of(self, channel):
        """The list a chat's channel is in, and its key there (``saint_elmo_kit.chat_list.Lists``)."""
        key = channel.partition(":/")[2]
        chat = self.chats.get(f"ahp-chat:/{key}")
        if chat is not None:
            lane = self.lanes.get(chat.lane)
        elif not key.startswith("acp-"):
            return None
        else:
            lane = next((lane for lane in self.lanes.values() if lane.key and key.startswith(f"acp-{lane.key}.")),
                        self.lanes.get("") or self.primary)
        return (lane.list, key) if lane is not None and lane.list is not None else None

    def stays(self, key):
        """This chat keeps its row, however many newer ones there are: Fire started it, or somebody uses it."""
        chat = self.chats.get(f"ahp-chat:/{key}")
        return chat is not None and (not chat.listed or key in self.saved or chat.task is not None
                                     or self.host.in_use(chat.session, chat.channel)
                                     or any(self.stays(agent.key) for agent in self.agents_of(chat)))

    def drop_key(self, key):
        if (chat := self.chats.get(f"ahp-chat:/{key}")) is not None:
            self.drop(chat)

    def remember_session(self, lane, vendor, cwd, title, updated):
        """One listed thread: shown, or brought up to date. False: not now, a chat is being started."""
        known = self.by_vendor.get((lane.key, vendor))
        if known is not None:
            self.app_title(known, title)
            self.changed_elsewhere(known, updated)
            return True
        if self.creating:
            # A session/new still in flight can't be told apart from another program's yet.
            return False
        if not vendor or not cwd or not Path(cwd).is_absolute():
            return True
        # A folder can disappear before its session. Keep that session reachable from Fire's folder.
        folder = Path(cwd) if Path(cwd).is_dir() else fire_folder()
        self.add(Chat(self.key_of(lane, vendor), vendor, folder, acp_dialect.title_of(title) or "Chat", lane=lane.key, listed=True, updated=updated),
                 modified=updated)
        return True

    def app_title(self, chat, title):
        """The app's own name for this chat, unless the user gave it one here."""
        title = acp_dialect.title_of(title)
        placeholder = self.dialect_for(chat).get("placeholderTitle")
        if chat.named or not title or title == chat.title or placeholder and re.match(placeholder, title):
            return
        self.set_title(chat, title)

    def name_by(self, chat, message):
        """Until the app or the user names it, a chat is called by its first message; the app is never told that name."""
        own = (message.get("origin") or {}).get("kind") != "systemNotification"
        if own and chat.title == UNTITLED and not chat.named and (title := first_words(message.get("text"))):
            self.set_title(chat, title)

    def set_title(self, chat, title):
        chat.title = title
        self.host.emit(chat.session, {"type": "session/titleChanged", "title": title})
        self.host.emit(chat.session, {"type": "session/chatUpdated", "chat": chat.channel, "changes": {"title": title}})
        self.host.update_session(chat.session, {"title": title})
        if chat.key in self.saved:
            self.save(chat)

    def changed_elsewhere(self, chat, updated):
        """The app says a thread changed. If another program wrote it (the app's own window, its CLI) while Fire has
        it open, Fire loads it again, so the same chat shows the same turns here (ACP sends no update for writes
        made elsewhere; the app's list is the signal)."""
        if not updated or updated == chat.updated:
            return
        first, chat.updated = chat.updated is None, updated
        if first or chat.own_change or chat.task is not None:
            chat.own_change = chat.task is not None  # a running turn can move it more than once
            return
        if chat.loaded and chat.task is None and not self.host.states[chat.channel].get("activeTurn"):
            chat.loaded, chat.elsewhere = False, True
            self.host.spawn(self.load(chat))

    def summary_metadata(self, chat, writable):
        return {}

    def add(self, chat, *, turns=None, modified=None):
        self.chats[chat.channel] = chat
        if chat.vendor_id:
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
        writable = (lane is not None and (chat.loaded or not chat.vendor_id or lane.can_load) or chat.lane in self.expected) and chat.parent is None
        if word := self.status_word(chat, {"status": 1, "turns": turns}):
            summary.setdefault("_meta", {})["saint-elmo/status"] = word
        writable = lane is not None and (chat.loaded or lane.can_load) and chat.parent is None
        if metadata := self.summary_metadata(chat, writable):
            summary.setdefault("_meta", {}).update(metadata)
        if chat.continues:
            summary.setdefault("_meta", {})["saint-elmo/continues"] = chat.continues
        if writable and self.commands_of(chat):
            meta = summary.setdefault("_meta", {})
            meta["saint-elmo/tree"] = {**(meta.get("saint-elmo/tree") or {}), "composerPrompts": True}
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
        for agent in self.agents_of(chat):
            self.drop(agent)
        self.chats.pop(chat.channel, None)
        self.by_vendor.pop((chat.lane, chat.vendor_id), None)
        self.host.remove_session(chat.session)
        if hasattr(self.host, "remove_channel"):
            self.host.remove_channel(chat.session)
            self.host.remove_channel(chat.channel)

    def save(self, chat, *, waiting=None):
        if self.closed:
            return
        self.saved[chat.key] = {"vendor": chat.vendor_id, "cwd": str(chat.folder), "title": chat.title,
                                "turns": self.host.states[chat.channel]["turns"], "used": self.host.states[chat.channel].get("modifiedAt"),
                                **({"lane": chat.lane} if chat.lane else {}),
                                **({"model": chat.model} if chat.model else {}),
                                **({"settings": chat.settings} if chat.settings else {}),
                                **({"said": chat.said} if chat.said else {}),
                                **({"named": True} if chat.named else {}),
                                **({"continues": chat.continues} if chat.continues else {}),
                                **({"seen": chat.seen} if chat.seen else {}),
                                **({"queue": waiting} if waiting else {})}
        registry.write_private_json(self.state_file, self.saved)

    def closing(self):
        """Fire closes, or the app stopped: an answer still coming is kept as far as it got, and its chat says it was
        interrupted. What waits in a queue of Fire's own is kept too."""
        for chat in self.chats.values():
            if chat.key not in self.saved:
                continue
            state = self.host.states[chat.channel]
            if active := state.get("activeTurn"):
                self.emit(chat, "turnCancelled", active["id"], duration=lasted(active))
            waiting = [] if self.app_keeps_queue(chat) else state.get("queuedMessages") or []
            if active or waiting or self.saved[chat.key].get("queue"):
                self.save(chat, waiting=[{**message, "kind": "queued"} for message in waiting])
        self.closed = True  # what its tasks say as they are ended is not kept

    # ── "/": the app's own commands, listed in the composer's "/" menu; the words go to the app as typed ──

    def commands_of(self, chat):
        lane = self.lanes.get(chat.lane)
        return acp_dialect.commands(lane.commands.get(chat.vendor_id), lane.dialect) if lane is not None else []

    def read_commands(self, lane, session, rows):
        lane.commands[session] = rows if isinstance(rows, list) else []
        while len(lane.commands) > COMMANDS_KEPT:
            lane.commands.pop(next(iter(lane.commands)))
        chat = self.by_vendor.get((lane.key, session))
        summary = self.host.sessions.get(chat.session) if chat is not None else None
        if summary is None or self.lane_of(chat) is None:
            return
        tree = (summary.get("_meta") or {}).get("saint-elmo/tree") or {}
        if bool(tree.get("composerPrompts")) != bool(self.commands_of(chat)):
            tree = {**{key: value for key, value in tree.items() if key != "composerPrompts"},
                    **({"composerPrompts": True} if self.commands_of(chat) else {})}
            self.host.update_session(chat.session, {"_meta": {"saint-elmo/tree": tree}})

    async def list_prompts(self, _conn, params):
        target = params.get("target")
        chat = next((chat for chat in self.chats.values() if chat_id(self.agent, chat.session) == target), None)
        if params.get("operation") != "list" or params.get("arguments") != {} or chat is None:
            raise RpcError(INVALID_PARAMS, "Choose a chat to list its commands.", {"status": 404})
        return {"commands": self.commands_of(chat)}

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
                self.start_lane(lane)

    async def follow_before(self, start_lane, tried):
        """The program the app was before, for the chats made in it: a lane of its own, started again when it ends. ``tried``:
        set once it runs, or won't."""
        pause = 30
        while True:
            began, client = time.monotonic(), await start_lane()
            if client is not None:
                lane = self.add_lane(client)
                self.agents_changed()
                if self.begun:
                    self.start_lane(lane)
                tried.set()
                await asyncio.wait({client.reader})
                await self.retire(lane, gone=False)
                for chat in self.chats.values():
                    chat.loaded = chat.loaded and chat.lane != lane.key
            tried.set()
            pause = 30 if time.monotonic() - began > 600 else min(pause * 2, 600)
            await asyncio.sleep(pause)

    async def retire(self, lane, *, gone):
        lane.alive = False
        for chats, reading in zip(lane.lists, lane.reading):
            self.lists.remove(chats)
            reading.cancel()
        if gone:
            for chat in [c for c in self.chats.values() if c.lane == lane.key and c.listed and c.key not in self.saved]:
                self.drop(chat)
        self.agents_changed()
        with contextlib.suppress(Exception):
            await lane.client.close()

    # ── new chats ──

    async def new_vendor_session(self, lane, folder, key):
        return await lane.client.call("session/new", {"cwd": str(folder), "mcpServers": window_servers(key)}, timeout=START_S)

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
            raise RpcError(INVALID_PARAMS, "This folder doesn’t exist")
        self.creating.add(channel)
        chat = Chat(channel.removeprefix("ahp-session:/"), "", folder, UNTITLED, lane=lane.key, config=params.get("config") or {})
        try:
            await self.open_session(chat, lane)
        except (AcpError, OSError, TimeoutError) as exc:
            if not self.wants_trust(chat, exc):
                raise RpcError(-32000, acp_dialect.error_name(str(exc), lane.dialect) or start_reason(str(exc)) or str(exc)) from exc
        finally:
            self.creating.remove(channel)
            self.list_changed(lane)
        self.add(chat)
        if chat.loaded:
            self.save(chat)
        else:
            self.ask_trust(chat)
        return {}

    async def open_session(self, chat, lane):
        """The app's own session for a new chat, with the model and effort chosen for it."""
        await self.folder_ready(chat, lane)
        result = await self.new_vendor_session(lane, chat.folder, chat.key)
        vendor = result.get("sessionId")
        if not vendor or (lane.key, vendor) in self.by_vendor:
            raise AcpError("The app did not return a new session.")
        before, told = lane.model_default, lane.provider
        carried = lane.carried and before is not None  # it begins on what another chat was set to, not on the app's default
        if carried:
            self.learn(result, new=False, lane=lane)
        else:
            self.learn_new(chat, result, lane)
        chat.vendor_id, chat.loaded, chat.open_in, chat.said = vendor, True, lane.client, {}
        self.hear(chat, result)
        self.read_effort(chat, result)
        chosen = chat.config.get("model")
        if chosen == before and (chat.provider and not told or chosen not in {m["id"] for m in lane.models}):
            chosen = None  # the default until now, an old chat's or one the app no longer has (another provider was chosen in it)
        begins = (read_models(result) or (None, None))[1] if carried else lane.model_default
        if chosen is not None and chosen not in {m["id"] for m in lane.models} and chosen != lane.model_default:
            raise AcpError(f"{chosen!r} is not one of this app's models.")
        chat.model = chosen if chosen is not None and chosen != lane.model_default else chat.model
        if (wanted := chosen if chosen is not None else lane.model_default) != begins and wanted in {m["id"] for m in lane.models}:
            await self.choose(chat, "model", wanted)
        if level := self.keep_effort(chat, chat.config.get(acp_dialect.EFFORT)):
            await self.choose(chat, acp_dialect.EFFORT, level)
        elif carried and chat.effort:
            default = next((s.get("current") for s in lane.settings if s["key"] == acp_dialect.EFFORT), None)
            if default != chat.effort.get("current") and default in {c["id"] for c in chat.effort["choices"]}:
                await self.choose(chat, acp_dialect.EFFORT, default)

    # ── a folder the app won't work in until the user trusts it (``acp_dialect``'s ``folderTrust``) ──

    def wants_trust(self, chat, exc):
        """The app refused to open a chat because the user hasn't said yet whether they trust its folder."""
        spec = self.dialect_for(chat).get("folderTrust")
        return bool(spec) and isinstance(exc, AcpError) and spec.get("refusal", spec["title"]) in str(exc)

    async def folder_ready(self, chat, lane):
        """For an app that opens a chat in any folder, but leaves out what an untrusted one brings (its rules, hooks and
        servers) and goes by the answer it had at the folder's first chat: the user is asked before that. Raises then."""
        spec = lane.dialect.get("folderTrust") or {}
        if "check" not in spec or chat.folder in lane.folders:
            return
        if await asyncio.to_thread(self.holds_back, lane, spec, chat.folder):
            raise AcpError(spec["title"])
        lane.folders.add(chat.folder)

    def holds_back(self, lane, spec, folder):
        """Whether the folder, or its repository above it, brings something, and the app doesn't trust it yet."""
        if not any(next(at.glob(name), None) for at in project_folders(folder) for name in spec["holds"]):
            return False
        said = self.program_says(lane, spec["check"], folder)
        return isinstance(said, dict) and said.get(spec["trusted"]) is False

    def program_says(self, lane, args, folder):
        """What the app's own program prints as JSON when it is run in a folder, or None."""
        try:
            argv, env = launch([lane.client.program, *args], app=self.agent)
            said = subprocess.run(argv, env=env, cwd=folder, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=10)
            return json.loads(said.stdout)
        except (OSError, ValueError, subprocess.TimeoutExpired):
            return None

    def ask_trust(self, chat):
        """The chat opens on the app's question; it goes on when the user says yes."""
        if not chat.untrusted:
            chat.untrusted, turn = True, OWN_TURN + uuid.uuid4().hex[:12]
            self.emit(chat, "turnStarted", turn, startedAt=now(), message={"text": "", "origin": {"kind": "systemNotification"}})
            self._start_prompt(chat, turn, None)

    async def open_trusted(self, chat, lane):
        await (self.load_session(chat) if chat.vendor_id else self.open_session(chat, lane))
        chat.untrusted = False
        self.by_vendor[(chat.lane, chat.vendor_id)] = chat
        self.sync_config(chat)

    async def trusted(self, chat, lane, turn):
        """Ask the user whether they trust the chat's folder, on the approval form and in the app's own words. On yes the
        app is told, for this folder alone, and the chat opens. False: they said no, or stopped it."""
        spec = lane.dialect["folderTrust"]
        choices = [{"id": "trust", "label": spec["yes"], "kind": "approve", "_meta": {acp_dialect.ACP_KIND: "allow_always"}},
                   {"id": "leave", "label": spec["no"], "kind": "deny", "_meta": {acp_dialect.ACP_KIND: "reject_once"}}]
        tool = f"{turn}-folder"
        future = asyncio.get_running_loop().create_future()
        chat.permissions[tool] = (future, {choice["id"]: choice for choice in choices})
        self.emit(chat, "toolCallStart", turn, toolCallId=tool, toolName="other", displayName=spec["title"])
        self.emit(chat, "toolCallReady", turn, toolCallId=tool, invocationMessage=spec["title"], options=choices,
                  toolInput=str(chat.folder), _meta={ASKED_BECAUSE: spec["why"]})
        try:
            answer = await future
        finally:
            chat.permissions.pop(tool, None)
        if answer not in ("trust", GIVEN):
            if answer is None or "refused" in spec:
                return False
            lane.folders.add(chat.folder)  # the app works there without what the folder brings
            await self.open_trusted(chat, lane)
            return True
        if answer == "trust":
            said = AcpClient()
            try:
                await said.start(getattr(lane.client, "program", None) or os.environ[acp_agents.program_env(self.agent)], agent=self.agent, args=spec["launch"], folder=chat.folder)
            finally:
                await said.close()
        await self.open_trusted(chat, lane)
        self.emit(chat, "toolCallComplete", turn, toolCallId=tool, result={"success": True, "pastTenseMessage": spec["title"]})
        if answer == "trust":
            self.trust_given(chat.folder.resolve())
        return True

    def trust_given(self, folder):
        """The user has said yes for ``folder`` in one chat: the other chats there that still ask them go on with it."""
        for chat in list(self.chats.values()):
            active = self.host.states[chat.channel].get("activeTurn")
            tool = f"{active['id']}-folder" if active else None
            future, _ = chat.permissions.get(tool) or (None, None)
            if chat.untrusted and future and not future.done() and chat.folder.resolve() == folder:
                self.emit(chat, "toolCallConfirmed", active["id"], toolCallId=tool, approved=True, selectedOptionId="trust",
                          confirmed="user-action")
                future.set_result(GIVEN)

    async def start_untrusted(self, chat, turn, message):
        """A turn of a chat its app hasn't opened: it opens once the user trusts the folder, and then hears ``message``, if any."""
        lane = self.lane_of(chat) or self.primary
        started, error, kind = time.monotonic(), None, "turnComplete"
        try:
            try:
                if message is not None:
                    await self.open_trusted(chat, lane)  # the user may have said yes in the app itself since
            except AcpError as exc:
                if not self.wants_trust(chat, exc):
                    raise
            if chat.untrusted and not await self.trusted(chat, lane, turn):
                kind, error = ("turnCancelled", None) if chat.stopped else ("error", lane.dialect["folderTrust"]["refused"])
        except (AcpError, OSError, TimeoutError) as exc:
            kind, error = "error", start_reason(str(exc)) or plain_error(exc)
        if kind == "turnComplete":
            self.save(chat)
            await self.reply_over(chat)  # picked while the app waited for the user's trust
            chat.finishing = False
            if message is not None:
                return await self.prompt(chat, turn, message)
        chat.task = None
        self.forget_turn(chat)
        self.end_turn(chat, kind, turn, duration=int((time.monotonic() - started) * 1000),
                      **({"part": {"kind": "error", "error": {"errorType": "vendor", "message": error[:1000]}}} if error else {}))

    async def show(self, chat):
        """The user opens the chat: it is loaded before the page draws it. One the app can't open any more shows the turns
        Fire kept, and says why when the user writes in it."""
        try:
            await self.load_or_ask(chat)
        except AcpError as exc:
            if exc.code is None or not self.host.states[chat.channel]["turns"]:
                raise

    async def look(self, chat):
        """A row of the list reads the chat, not the user: nothing is asked for it."""
        await self.load_once(chat)

    async def load_once(self, chat):
        """An app can ask the user something of its own before it opens a chat (Goose, for the keyring's password). Whoever
        opens it meanwhile waits for that same answer, a moment each: asking the app again would ask the user again."""
        async def load():
            try:
                await self.load(chat)
            except (AcpError, OSError, TimeoutError) as exc:
                return exc
            finally:
                self.loading.pop(chat.key, None)
        loading = self.loading.get(chat.key)
        if loading is None:
            loading = self.loading[chat.key] = self.host.spawn(load())
        done, _ = await asyncio.wait({loading}, timeout=OPEN_S)
        if not done:
            raise TimeoutError
        if error := loading.result():
            raise error

    async def load_or_ask(self, chat):
        """Loaded for the user, who is asked first where the app won't open the folder without their trust."""
        try:
            if not chat.untrusted:
                await self.load_once(chat)
        except AcpError as exc:
            if not self.wants_trust(chat, exc):
                raise
            self.ask_trust(chat)

    async def load(self, chat):
        await self.load_session(chat)

    async def load_session(self, chat):
        lane = self.lane_of(chat)
        async with chat.lock:
            if chat.loaded or lane is None or not lane.can_load:
                return  # a chat whose group is gone shows the turns Fire kept
            if chat.untrusted and chat.task is not asyncio.current_task():
                return  # it asks the user about its folder already, and is loaded with their yes
            chat.history, replayed = {"status": 1, "modifiedAt": now(), "turns": []}, chat.replayed
            try:
                if chat.open_in is lane.client and lane.offers("close"):
                    with contextlib.suppress(AcpError, TimeoutError):
                        await lane.client.call("session/close", {"sessionId": chat.vendor_id})
                try:
                    await self.folder_ready(chat, lane)
                    result = await lane.client.call("session/load", chat.params(), timeout=START_S)
                except AcpError as exc:
                    if self.wants_trust(chat, exc) or not self.never_used(chat):
                        raise
                    return await self.start_again(chat, lane)
                chat.open_in = lane.client
                last = chat.history.get("activeTurn")
                if last and not last.get("usage") and (kept := await self.kept_context(chat)):
                    self.update(lane, {"sessionId": chat.vendor_id, "update": {
                        "sessionUpdate": "usage_update", "used": kept[0], "size": kept[1]}})
                self.end_replayed_turn(chat)
                chat.history = None
                chosen = {"model": chat.model, **chat.settings}
                self.learn_old(chat, result, lane)
                self.hear(chat, result)
                self.read_effort(chat, result)
                saved, replayed = self.host.states[chat.channel]["turns"], self.played_back(chat, replayed)
                went_on = len(replayed) > sum(not turn["id"].startswith((OWN_TURN, GOAL_TURN)) for turn in saved)
                if self.forgets_on_load or not (went_on or chat.elsewhere and chat.said.get("model") != lane.model_default):
                    await self.choose_again(chat, lane, under_their_names(chosen, read_settings(result or {}, lane.dialect)))
                chat.elsewhere = False
                self.keep(chat)
                self.helpers_read(chat)
                self.sync_config(chat)
                # An app replays what it kept: no stops or errors, some no file change, and a turn stopped before its reply
                # can merge into the next one. The turns this bridge saved are the chat as it was seen. The replay wins only
                # when it holds turns the saved record doesn't (a chat listed from the app, or continued in the app itself).
                if chat.marks is not None:
                    chat.played = replayed
                if went_on:
                    times = await self.kept_times(chat)
                    if len(times) == len(replayed):
                        replayed = [{**turn, "startedAt": when or turn["startedAt"]} for turn, when in zip(replayed, times)]
                    replayed = self.carried_on(saved, replayed)
                    if saved and not self.host.states[chat.channel].get("activeTurn"):
                        self.host.emit(chat.channel, {"type": "chat/truncated"})
                    self.host.emit(chat.channel, {"type": "chat/turnsLoaded", "turns": replayed})
                chat.loaded = True
            finally:
                chat.history, chat.replayed, chat.said_at = None, [], None
                self.forget_turn(chat)
            self.agents_done(chat)
            if chat.goal:
                self.goal_said(chat, *chat.goal)

    async def choose_again(self, chat, lane, chosen):
        """An app can forget between its runs what was chosen for a chat here: it is told again. Not for a chat that went on
        in the app itself: there it runs on what the app says."""
        for key, value in chosen.items():
            offered = self.models_of(chat, lane) if key == "model" else next(
                (s["choices"] for s in self.settings_of(chat, lane) if s["key"] == key), [])
            if key == acp_dialect.EFFORT:
                value = self.closest_effort(value, [c["id"] for c in offered])
            if value and key in chat.said and chat.said[key] != value and value in {c["id"] for c in offered}:
                await self.choose(chat, key, value, picked=True)

    @staticmethod
    def carried_on(saved, replayed):
        """A chat of this bridge that went on in the app itself: the turns seen here as they were (their files, their times,
        a change the app doesn't play back), and after them the app's own. Not the same turns: the app's replay, whole."""
        seen = [turn for turn in saved if not turn["id"].startswith((OWN_TURN, GOAL_TURN))]
        same = all(theirs["message"]["text"].strip().startswith(ours["message"]["text"].strip()) for ours, theirs in zip(seen, replayed))
        return [*saved, *replayed[len(seen):]] if same else replayed

    def never_used(self, chat):
        """A chat started here that no message was sent in yet, or none the app ever finished a turn for."""
        return chat.key in self.saved and all(turn["id"].startswith((OWN_TURN, GOAL_TURN)) or turn.get("state") == "error"
                                              for turn in self.host.states[chat.channel]["turns"])

    async def start_again(self, chat, lane):
        """The app kept nothing of a chat without a message, as some do: the chat gets a new session, with what was chosen for it."""
        self.by_vendor.pop((chat.lane, chat.vendor_id), None)
        chat.config = {"model": chat.model, acp_dialect.EFFORT: chat.settings.get(acp_dialect.EFFORT)}
        chosen = dict(chat.settings)
        await self.open_session(chat, lane)
        self.by_vendor[(chat.lane, chat.vendor_id)] = chat
        offered = {s["key"]: {c["id"] for c in s["choices"]} for s in self.settings_of(chat, lane)}
        for key, value in chosen.items():
            if key != acp_dialect.EFFORT and value in offered.get(key, ()):
                await self.choose(chat, key, value)
        self.sync_config(chat)
        self.save(chat)

    def played_back(self, chat, turns):
        """An old chat's turns, from the app's replay. An app whose own files hold more than it plays back reads those."""
        return turns

    async def kept_times(self, chat):
        """When the user sent each message of an old chat, for an app that keeps it but doesn't say it as it plays the chat
        back (``acp_dialect.said_at``). []: it keeps no such thing."""
        return []

    async def kept_context(self, chat):
        """How full a chat's context is, ``(used, size)``, from what the app keeps of it: asked when the app played the chat
        back without saying so, and after a turn where only this tells (``context``). None: it keeps no such thing."""
        lane, spec = self.lane_of(chat), self.dialect_for(chat).get("context")
        method = getattr(lane.client, "own", {}).get("context") if lane is not None and spec else None
        if method is None:
            return None
        try:
            said = acp_dialect.at(await lane.client.call(method, {"sessionId": chat.vendor_id}, timeout=5), spec["at"])
        except (AcpError, OSError, TimeoutError):
            return None
        used, size = (said.get(spec[name]) if isinstance(said, dict) else None for name in ("used", "size"))
        return (used, size) if isinstance(used, int) and isinstance(size, int) and size > 0 else None

    # ── what the app sends: the running turn, or a replayed one, read the same way ──

    def state_of(self, chat):
        """Where the app's updates land: its replay while the chat loads, else the chat itself."""
        return chat.history if chat.history is not None else self.host.states[chat.channel]

    def replayed_user(self, chat, text, message, said_at=None):
        """The user's words in a replay open a turn; a further piece of the same message joins them."""
        if text.lstrip().startswith(tuple(self.dialect_for(chat).get("replaySkips") or ())):
            return
        text, files = told_apart(text)
        active = chat.history.get("activeTurn")
        if not (active and not active["responseParts"] and (message is None or chat.messages.get("") in (None, message))):
            self.end_replayed_turn(chat)
            chat.said_at = said_at
            self.start_replayed_turn(chat)
            active = chat.history["activeTurn"]
        said = active["message"]
        said = {**said, "text": said["text"] + text, **({"attachments": [*said.get("attachments", []), *files]} if files else {})}
        chat.history = {**chat.history, "activeTurn": {**active, "message": said}}
        chat.messages[""] = message

    @staticmethod
    def mark(chat, lane, update):
        """What the app calls this message when it is asked to go back to it."""
        if chat.marks is not None and (active := chat.history.get("activeTurn")):
            chat.marks.setdefault(active["id"], acp_dialect.at(update.get("_meta"), lane.dialect["rewind"]["at"]))

    def replayed_picture(self, chat, content):
        """A picture the user sent, as the app kept it: a file in this bridge's store, where the pictures sent here are."""
        if (path := self.picture_of(chat, len(chat.replayed), content.get("data"), content.get("uri"))) is None:
            return
        active = chat.history["activeTurn"]
        said = active["message"]
        said = {**said, "attachments": [*said.get("attachments", []), attachment(path.as_uri())]}
        chat.history = {**chat.history, "activeTurn": {**active, "message": said}}

    def start_replayed_turn(self, chat, text=""):
        self.emit(chat, "turnStarted", f"history-{len(chat.replayed)}", startedAt=self.replayed_at(chat),
                  message={"text": text, "origin": {"kind": "user"}})

    def replayed_at(self, chat):
        """When the replayed turn began; of an app that doesn't tell, when the chat was last used: an old chat is not today's."""
        if chat.said_at:
            return stamp(chat.said_at)
        for used in (chat.updated, (self.host.states.get(chat.channel) or {}).get("modifiedAt")):  # the app's own time first: Fire may just have asked something in it
            with contextlib.suppress(TypeError, ValueError):  # an app writes there what it likes
                datetime.datetime.fromisoformat(used)
                return used
        return now()

    def end_replayed_turn(self, chat):
        if active := chat.history.get("activeTurn"):
            began = datetime.datetime.fromisoformat(active["startedAt"]).astimezone(datetime.UTC)
            took = chat.said_at - began if chat.said_at else datetime.timedelta()
            self.emit(chat, "turnComplete" if active["responseParts"] else "turnCancelled",  # no answer to it: it was stopped before one came
                      active["id"], duration=max(0, round(took.total_seconds() * 1000)))
            chat.replayed += chat.history["turns"]  # kept beside it: a long chat costs its turns once, not per word
            chat.history = {**chat.history, "turns": []}
            self.forget_turn(chat)

    @staticmethod
    def forget_turn(chat):
        for kept in (chat.tools, chat.tool_facts, chat.approvals, chat.messages, chat.theirs):
            kept.clear()
        if chat.live_output is not None:
            chat.live_output.close()
            chat.live_output = None

    @staticmethod
    def said_elsewhere(update, text) -> bool:
        """Is it the app's own notice of something the chat already shows, put among the model's words?"""
        return False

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
        session, update = params.get("sessionId"), params.get("update") or {}
        chat = self.by_vendor.get((lane.key, session)) or self.reading.get((lane.key, session))
        kind = update.get("sessionUpdate")
        if kind == "available_commands_update" and isinstance(session, str):
            return self.read_commands(lane, session, update.get("availableCommands"))
        if chat is None:
            return
        if kind == "session_info_update":
            run = acp_dialect.at(update.get("_meta"), (lane.dialect.get("steerRun") or {}).get("at") or ("",))
            chat.run = run if isinstance(run, str) else chat.run
            goals = lane.dialect.get("goal") or {}
            if goals.get("update") in (update.get("_meta") or {}):
                self.goal_said(chat, update["_meta"][goals["update"]], goals)
            self.app_title(chat, update.get("title"))
        if kind in ("config_option_update", "current_mode_update"):
            self.read_effort(chat, update)
            if chat.history is None:  # while a chat loads, what the user chose here goes back to the app instead
                self.changed_by_the_app(chat, update)
            return
        content = update.get("content")
        text = content.get("text") if isinstance(content, dict) and content.get("type") == "text" else None
        message = update.get("messageId") or acp_dialect.at(update.get("_meta"), lane.dialect.get("messageAt") or ("",))
        message = message if isinstance(message, str) else None
        if chat.history is not None:
            said_at = acp_dialect.said_at(update, lane.dialect, params.get("_meta"))
            if kind == "user_message_chunk" and isinstance(text, str):
                self.replayed_user(chat, text, message, said_at)
                return self.mark(chat, lane, update)
            if kind == "user_message_chunk" and isinstance(content, dict) and content.get("type") == "image":
                self.replayed_user(chat, "", message, said_at)  # it can be all of the message, or its first piece
                self.mark(chat, lane, update)
                return self.replayed_picture(chat, content)
            chat.said_at = said_at or chat.said_at
            if not chat.history.get("activeTurn") and kind in ("agent_message_chunk", "agent_thought_chunk", "tool_call"):
                self.start_replayed_turn(chat)
        elif kind == "user_message_chunk" and message is not None:
            return self.words_read(chat, message)
        active = self.state_of(chat).get("activeTurn")
        if not active:
            return
        if retry := self.retry_in(update, text):
            return self.emit(chat, "responsePart", active["id"], part=retry)
        if self.said_elsewhere(update, text):
            return
        if kind in ("agent_message_chunk", "agent_thought_chunk"):
            self.agents_done(chat)
        if kind == "agent_message_chunk" and chat.history is None and (failed := acp_dialect.failed_reply(text, lane.dialect)):
            chat.failed = acp_dialect.with_way_out(plain_error(failed), failed, lane.dialect)  # why the turn failed, not the agent's words: the row for that says it
        elif kind == "agent_message_chunk" and isinstance(text, str):
            receipt = (lane.dialect.get("steerCommand") or {}).get("receipt")
            if not (receipt and message is None and text.startswith(receipt)):  # its own "taken", not the model's words
                self.say(chat, active, "markdown", text, message)
        elif kind == "agent_thought_chunk" and isinstance(text, str):  # the app's reasoning, as Claude Code's shows
            self.say(chat, active, "reasoning", text, message)
        elif kind in ("tool_call", "tool_call_update"):
            self.tool_update(chat, active["id"], update)
        elif kind == "plan":  # its to-do list, whole each time
            turns = [*(chat.replayed if chat.history is not None else ()), *(self.state_of(chat).get("turns") or ()), active]
            if tasks := tasks_part(update.get("entries"), turns=turns):
                self.emit(chat, "responsePart", active["id"], part=tasks)
        elif kind == "usage_update" and isinstance(update.get("size"), int) and isinstance(update.get("used"), int):
            # how full the app's context is, in the shared names (homes/chat.py _context_of)
            self.emit(chat, "usage", active["id"],
                      usage={"inputTokens": update["used"], "_meta": {"contextWindow": update["size"]}})

    # ── what the app says in notifications of its own (``acp_dialect``) ──

    def notice(self, lane, method, params):
        dialect = lane.dialect
        if method in (dialect.get("ownUpdates") or ()):
            return self.own_update(lane, params)
        if method == dialect.get("listNotice"):
            return self.list_changed(lane)
        if method in (acp_dialect.PAGE_FINISHED, dialect.get("pageFinished")):
            return self.page_finished(lane, params.get("elicitationId"))
        if (chat := self.by_vendor.get((lane.key, params.get("sessionId")))) is None:
            return
        settled, turns, goals = dialect.get("steerSettled") or {}, dialect.get("ownTurns") or {}, dialect.get("goal") or {}
        if method == goals.get("notice"):
            over = params.get(goals["ended"])
            self.goal_said(chat, params.get(goals["goal"]) or (over and {**over, "status": over.get(goals["end"])}), goals)
        elif method == settled.get("method"):
            self.steer_settled(chat, params.get(settled["id"]), params.get(settled["state"]), settled)
        elif method == turns.get("method") and params.get(turns["running"]):
            self.app_begins(chat)

    # ── the chat's goal: the app keeps it, and goes on with it from one turn to the next ──

    def goal_said(self, chat, goal, spec):
        """The chat's goal as the app says it now, None without one. One that is reached is over, and no goal of the chat any
        more. While a chat is read the app says it too: that waits until its turns are there."""
        if chat.history is not None:
            chat.goal = (goal, spec)
            return
        chat.goal = None
        status = goal.get("status") if goal else None
        words = "\n".join(filter(None, (spec["words"].get(status, "") + str(goal["objective"]), goal.get("reason")))) if goal else ""
        if say_goal(self.host, chat.channel, goal if status != "complete" else None, words, GOAL_TURN + uuid.uuid4().hex[:12]):
            self.publish_status(chat)
            if chat.key in self.saved and not self.host.states[chat.channel].get("activeTurn"):
                self.save(chat)

    async def goal(self, _conn, params):
        chat, change = self.chats.get(params.get("channel")), params.get("change") or {}
        lane = self.lane_of(chat) if chat is not None else None
        if lane is None or chat.parent:
            raise RpcError(INVALID_PARAMS, "This chat isn’t available")
        try:
            await self.load_or_ask(chat)
            await self.change_goal(chat, lane, change)
        except (AcpError, OSError, TimeoutError) as exc:
            raise RpcError(-32000, why(exc, "Goal not changed")) from exc
        return {}

    async def change_goal(self, chat, lane, change):
        """What the user does with the goal: the app's own call for it, else its own command, sent as the user's message."""
        word = goal_word(change)
        if method := getattr(lane.client, "own", {}).get({"pause": "goalPause", "resume": "goalResume"}.get(word)):
            await lane.client.call(method, {"sessionId": chat.vendor_id})
            return
        self.host.emit(chat.channel, {"type": "chat/pendingMessageSet", "kind": "queued", "id": "goal-" + uuid.uuid4().hex[:12],
                                      "message": {"text": f"/goal {word}", "origin": {"kind": "user"}}})
        self.advance_queue(chat)
        self.hold_queue(chat, self.queue_held(chat))

    def page_finished(self, lane, page):
        """The user is through with a page a server asked for, also after the turn that asked: its request says so."""
        for chat in self.chats.values():
            if chat.lane == lane.key and isinstance(page, str) and (ident := chat.pages.pop(page, None)):
                self.host.emit(chat.channel, {"type": "x-saint-elmo/pageFinished", "requestId": ident, "completedAt": int(time.time() * 1000)})
                if chat.key in self.saved and not self.host.states[chat.channel].get("activeTurn"):
                    self.save(chat)

    def own_update(self, lane, params):
        update, dialect = params.get("update") or {}, lane.dialect
        chat, kind = self.by_vendor.get((lane.key, params.get("sessionId"))), update.get("sessionUpdate")
        if chat is None or kind is None:
            return
        agents, turns, retries = dialect.get("subagents") or {}, dialect.get("ownTurns") or {}, dialect.get("retries") or {}
        if kind == agents.get("started"):
            self.helper_started(chat, update.get(agents["id"]), update.get(agents["title"]))
        elif kind == agents.get("ended"):
            self.helper_ended(chat, update.get(agents["id"]), update.get(agents["outcome"]))
        elif kind == turns.get("ended"):
            if chat.history is None and chat.own_turn is not None and not chat.own_turn.done():
                chat.own_turn.set_result(update.get(turns["reason"]))
        elif kind == retries.get("update") and (active := self.state_of(chat).get("activeTurn")) and update.get(retries["attempt"]):
            self.emit(chat, "responsePart", active["id"], part=retry_part(
                update.get(retries["words"]), attempt=update[retries["attempt"]], limit=update.get(retries["limit"])))

    def app_begins(self, chat):
        """The app runs a turn nobody sent it here: words of the user's it kept for after a stop, or work of its own."""
        if chat.history is not None or chat.parent is not None:
            return
        ident = chat.resent
        if chat.aside:
            chat.aside = False  # it goes on in the turn that was there for a question, and ends it
        elif chat.task is not None:  # Fire's own turn, as a rule; the app's next one when it has ended that
            if chat.finishing:
                chat.begins = True
            elif ident is not None:
                chat.resent = None
                self.taken_in(chat, self.turn_of(chat), ident)
        if chat.task is not None:
            return
        chat.resent, chat.held = None, self.queue_held(chat)
        chat.own_turn = asyncio.get_running_loop().create_future()
        card = next((m for m in self.host.states[chat.channel].get("queuedMessages") or [] if m["id"] == ident), None)
        self.begin_turn(chat, card["message"] if card else {"text": "", "origin": {"kind": "systemNotification"}}, card, asked=False)

    async def app_ends(self, chat, lane):
        """The end of a turn the app runs by itself: its stop reason."""
        await asyncio.wait({chat.own_turn, lane.client.reader}, return_when=asyncio.FIRST_COMPLETED)
        if not chat.own_turn.done():
            raise AcpClosed("The app stopped")
        if chat.own_turn.result() in ("error", "rate_limit"):
            raise AcpError(f"{self.name} didn’t finish")
        return chat.own_turn.result()

    def say(self, chat, turn, kind, text, message):
        """The app's words or reasoning, where they came: they go on with the part before them when it is the same kind
        of the same message. Words the user added meanwhile don't break the message being written."""
        parts = turn["responseParts"]
        last = next((part for part in reversed(parts) if message is None or not _from_user(part)), None)
        same = (last is not None and last.get("kind") == kind and not _from_user(last)
                and (message is None or chat.messages.get(last["id"]) in (None, message)))
        if same:
            self.emit(chat, "delta" if kind == "markdown" else "reasoning", turn["id"], partId=last["id"], content=text)
            return
        name = "reply" if kind == "markdown" else "thought"
        number = sum(part.get("kind") == kind for part in parts)
        part_id = f"{turn['id']}-{name}" + (f"-{number}" if number else "")
        if message is not None:
            chat.messages[part_id] = message
        self.emit(chat, "responsePart", turn["id"], part={"kind": kind, "id": part_id, "content": text})

    def emit(self, chat, kind, turn, **data):
        action = {"type": f"chat/{kind}", "turnId": turn, **data}
        if chat.history is not None:
            chat.history = reduce_any(chat.channel, chat.history, action)
            return
        self.host.emit(chat.channel, action)
        self.publish_status(chat)

    def status_word(self, chat, state):
        """The chat's state in the panel's words. AHP's bits say idle for a chat that finished and for one nobody wrote in:
        only the first is done, which the "finished" notice and the fold of older chats go by. None for a helper's chat."""
        if chat.parent is not None:
            return None
        turns = [turn for turn in state.get("turns") or [] if not turn["id"].startswith((OWN_TURN, GOAL_TURN))]
        return {24: "blocked", 8: "working", 2: "failed"}.get(state["status"] & 31) or (
            "failed" if turns and turns[-1].get("state") == "error" else "done" if turns or chat.listed else "idle")

    def publish_status(self, chat):
        state = self.host.states[chat.channel]
        changes = {"status": state["status"], "modifiedAt": state["modifiedAt"]}
        self.host.emit(chat.session, {"type": "session/chatUpdated", "chat": chat.channel, "changes": changes})
        word = self.status_word(chat, state)
        self.host.update_session(chat.session, {**changes, **({"_meta": {"saint-elmo/status": word}} if word else {})})

    def tool_update(self, chat, turn, update):
        tool = update.get("toolCallId")
        if not tool or tool in chat.approvals:
            return  # an approval's own id: the call it was for says how it went
        dialect = self.dialect_for(chat)
        update = acp_dialect.with_kind(update, dialect)
        facts = acp_dialect.merge_facts(chat.tool_facts.setdefault(tool, {}), update)
        if named := acp_dialect.call_title(update.get("title"), dialect, facts if update.get("title") else None):
            facts["title"] = named
        title = named or "Agent tool"
        if tool not in chat.tools:
            chat.tools.add(tool)
            self.emit(chat, "toolCallStart", turn, toolCallId=tool, toolName=update.get("kind") or "tool", displayName=title)
        elif dialect.get("titleLater") and named and named != facts.get(SHOWN) and update.get("status") not in ("completed", "failed") \
                and tool not in chat.permissions:
            self.emit(chat, "toolCallReady", turn, toolCallId=tool, invocationMessage=named, confirmed="not-needed")
        facts[SHOWN] = facts.get("title")
        status = update.get("status")
        asks = asks_meta(facts.get("rawInput"))
        if asks and facts.get(ASKS) != asks[ASKS] and status not in ("completed", "failed"):
            facts.update(asks)
            self.emit(chat, "toolCallReady", turn, toolCallId=tool, invocationMessage=facts.get("title") or title, _meta=asks,
                      confirmed="not-needed")
        if found := (update.get("_meta") or {}).get(FOUND):
            facts[FOUND] = found
        if status not in ("completed", "failed"):
            if chat.history is None and (printed := acp_dialect.printed_so_far(facts, update, dialect)):
                self.prints(chat, turn, tool, facts.get("title") or title, printed)
        else:
            if chat.live_output is not None:
                chat.live_output.done(tool)
            chat.tool_facts.pop(tool, None)
            chat.theirs.pop(tool, None)
            self.agent_started(chat, update, facts)
            title = facts.get("title") or title
            if status == "failed" and (words := (update.get("_meta") or {}).get(WORDS)):  # the user's no, in a chat read again
                self.emit(chat, "toolCallReady", turn, toolCallId=tool, invocationMessage=title,
                          options=[{"id": "reject", "label": approval_words.DENY, "kind": "deny", "_meta": {WORDS: "optional"}}])
                self.emit(chat, "toolCallConfirmed", turn, toolCallId=tool, approved=False, reason="denied",
                          selectedOptionId="reject", reasonMessage=words)
                return
            meta, content = acp_dialect.tool_end(facts, status == "completed", dialect)
            content = [*content, *of_result(self.call_pictures(chat, tool, facts) if status == "completed" else [])]
            if status == "completed":
                content += page_of_result(self.call_page(chat, facts, update))
            meta = {**asks, **meta}
            self.emit(chat, "toolCallReady", turn, toolCallId=tool, invocationMessage=title, confirmed="not-needed")
            self.emit(chat, "toolCallComplete", turn, toolCallId=tool, **({"_meta": meta} if meta else {}),
                      result={"success": status == "completed", "pastTenseMessage": title,
                              **({"content": content} if content else {})})

    def prints(self, chat, turn, tool, title, printed):
        """What a call printed so far, while it runs."""
        if chat.live_output is None:
            chat.live_output = LiveOutput(lambda action: self.emit(chat, action.pop("type").removeprefix("chat/"), turn, **action))
        call = next((part["toolCall"] for part in (self.host.states[chat.channel].get("activeTurn") or {}).get("responseParts") or []
                     if part.get("kind") == "toolCall" and part["toolCall"]["toolCallId"] == tool), None)
        if call is not None and call.get("status") == "streaming":  # it runs, and nobody has to say yes first
            self.emit(chat, "toolCallReady", turn, toolCallId=tool, invocationMessage=title, confirmed="not-needed")
        chat.live_output.so_far(tool, printed)

    def call_pictures(self, chat, tool, facts):
        """The pictures a finished call gave its agent, as files of the store."""
        if given := acp_dialect.tool_pictures(facts):
            return [self.picture_of(chat, tool, data, name) for data, name in given]
        path = acp_dialect.looked_at(facts)
        return [self.picture_of(chat, tool, None, Path(path).as_uri())] if path and Path(path).is_absolute() else []

    def picture_of(self, chat, place, data, address):
        """One picture of a chat as a file of the store: its bytes, or the file the app says it is. ``place``: where in the chat."""
        if data:
            return self.pictures.keep(data, address)
        path = _uri_path(address)
        if path is None or not path.is_absolute() or self.keeps_closed(path) or not path.is_file():
            return None
        # Of an old chat only its place: nobody may ever look at it.
        kept = self.pictures.later(f"{chat.key}:{place}:{path}", mimetypes.guess_type(path.name)[0], lambda: picture_file(path), path.name)
        if kept is not None and chat.history is None:
            self.pictures.fetch(kept)
        return kept

    def call_page(self, chat, facts, update):
        """The chart or small page a finished call brought, as a file of the store."""
        spec = self.dialect_for(chat).get("pages")
        shown = acp_dialect.at(update.get("_meta"), spec["at"]) if spec else None
        if not isinstance(shown, dict) or address(shown.get(spec["uri"])) is None:
            return None
        gave = {"content": [block.get("content") for block in facts.get("content") or [] if isinstance(block, dict) and block.get("type") == "content"],
                "structuredContent": facts.get("rawOutput"), "_meta": acp_dialect.at(update.get("_meta"), spec["resultMeta"])}
        return self.app_pages.keep(chat.vendor_id, shown.get(spec["server"]), shown.get(spec["tool"]), shown[spec["uri"]],
                               facts.get("rawInput"), gave, shown.get(spec["page"]))

    async def page(self, _conn, params):
        return await self.app_pages.answer(self._chat_param(params).vendor_id, _uri_path(params.get("uri")), params)

    async def page_asks(self, record, own, /, **params):
        """What a page asks of its app's server, by the app's own method; the app says no to what it doesn't allow."""
        chat = next((one for one in self.chats.values() if one.vendor_id == record["chat"]), None)
        if chat is None:
            raise RpcError(NOT_FOUND, "No such chat.")
        chat, lane, method = self.with_method({"channel": chat.channel}, own)
        try:
            return await lane.client.call(method, {"sessionId": chat.vendor_id, self.dialect_for(chat)["pages"]["server"]: record["server"], **params}, timeout=PAGE_S)
        except (AcpError, OSError, TimeoutError) as exc:
            raise RpcError(INVALID_PARAMS, why(exc, "That didn’t work")) from None

    async def page_read(self, record, uri):
        return (await self.page_asks(record, "pageRead", uri=uri) or {}).get("result")

    async def page_call(self, record, tool, arguments, _confirmed):
        return await self.page_asks(record, "pageCall", name=f"{record['server']}__{tool}", arguments=arguments)

    def keeps_closed(self, path):
        """A file that is never shown, whoever names it."""
        return key_folders.closed(str(path))

    # ── the agents a chat's own agent runs: rows with where they stand, and each one's chat to read once it is done ──

    def agents_of(self, chat):
        """The chats of the agents this chat's own agent ran, as far as they are here."""
        return [agent for ident in chat.agents if (agent := self.by_vendor.get((chat.lane, ident))) is not None and agent.parent == chat.key]

    def agent_started(self, chat, update, facts):
        """A call started an agent with a session of its own, which the app names on the call."""
        spec = self.dialect_for(chat).get("subagents") or {}
        ident = acp_dialect.at(update.get("_meta"), spec["at"]) if "at" in spec else None
        if not isinstance(ident, str) or ident in chat.agents:
            return
        arguments = facts.get("rawInput")
        self.new_agent(chat, ident, arguments.get(spec["task"]) if isinstance(arguments, dict) else None)

    def new_agent(self, chat, ident, asked):
        chat.agents[ident] = {"kind": "agent", "state": "working", "membership": "live", "title": acp_dialect.title_of(asked) or "Sub-agent",
                              **({"startedAt": int(time.time() * 1000)} if chat.history is None else {})}
        self.publish_agents(chat)

    # An app that says itself when an agent of a chat's starts and ends (``subagents``, ``started``). What such an agent says comes
    # under its own session and is told once, live or as its chat is played back, so Fire keeps it as it comes: a chat of its own
    # that is read like a replay, and shown when it is whole.

    def helper_started(self, chat, ident, asked):
        if not isinstance(ident, str) or ident in chat.agents:
            return
        if (chat.lane, ident) not in self.by_vendor:
            self.reading[(chat.lane, ident)] = Chat(
                f"{chat.key}.{ident}", ident, chat.folder, acp_dialect.title_of(asked) or "Sub-agent", lane=chat.lane, listed=True,
                parent=chat.key, loaded=True, history={"status": 1, "modifiedAt": now(), "turns": []})
        self.new_agent(chat, ident, asked)

    def helper_ended(self, chat, ident, how=None):
        if (row := chat.agents.get(ident)) is None or row["state"] != "working":
            return
        outcome = {"completed": None, "cancelled": "interrupted", "interrupted": "interrupted"}.get(how, "failure")
        self.settled(row, outcome)
        if chat.history is None:  # in a replay what it said comes after this
            self.helper_read(chat, ident)
            if not any(other["state"] == "working" for other in chat.agents.values()):
                self.their_calls_done(chat)
            self.publish_agents(chat)

    def helper_read(self, chat, ident):
        """All of what an agent said is here: its chat can be opened."""
        if (helper := self.reading.pop((chat.lane, ident), None)) is None:
            return
        self.end_replayed_turn(helper)
        turns, helper.history, helper.replayed, helper.said_at = helper.replayed, None, [], None
        self.add(helper, turns=turns, modified=turns[-1].get("startedAt") if turns else self.host.states[chat.session].get("modifiedAt"))
        chat.agents[ident]["chat"] = helper.session

    def helpers_read(self, chat):
        """The chat was played back whole, with its agents' words after it."""
        found = [ident for lane, ident in list(self.reading) if lane == chat.lane and self.reading[(lane, ident)].parent == chat.key]
        for ident in found:
            if chat.agents[ident]["state"] == "working":
                self.settled(chat.agents[ident], "interrupted")
            self.helper_read(chat, ident)
        if found:
            self.publish_agents(chat)

    @staticmethod
    def settled(row, outcome=None):
        row.update(state="done", membership="settled", **({"outcome": outcome} if outcome else {}),
                   **({"settledAt": int(time.time() * 1000)} if row.get("startedAt") else {}))

    def their_calls_done(self, chat):
        """The calls only an approval of an agent's named are over with it."""
        for tool, title in list(chat.theirs.items()):
            if active := self.host.states[chat.channel].get("activeTurn"):
                self.emit(chat, "toolCallComplete", active["id"], toolCallId=tool, result={"success": True, "pastTenseMessage": title})
        chat.theirs.clear()

    def agents_done(self, chat, outcome=None):
        """The chat's own agent goes on, or its turn is over: the agents it waited for are done."""
        if "started" in (self.dialect_for(chat).get("subagents") or {}):  # the app says when; but a stop stops them too
            for ident in list(chat.agents) if outcome else ():
                self.helper_ended(chat, ident, outcome)
            return
        working = [ident for ident, row in chat.agents.items() if row["state"] == "working"]
        if not working or chat.history is not None:
            return
        self.their_calls_done(chat)
        for ident in working:
            row = chat.agents[ident]
            self.settled(row, outcome)
            if (chat.lane, ident) not in self.by_vendor:
                self.add(Chat(f"{chat.key}.{ident}", ident, chat.folder, row["title"], lane=chat.lane, listed=True, parent=chat.key),
                         modified=None if row.get("startedAt") else self.host.states[chat.session].get("modifiedAt"))  # read in an old chat: as old as that
            row["chat"] = self.by_vendor[(chat.lane, ident)].session
        self.publish_agents(chat)

    def publish_agents(self, chat):
        if chat.history is None:
            self.host.update_session(chat.session, {"_meta": {"saint-elmo/childWork": {ident: dict(row) for ident, row in chat.agents.items()}}})

    async def crew(self, _conn, params):
        chat = self._chat_param(params)
        sections = {"managedBy": [], "managing": [], "talkingWith": []}

        def party(other, role, status):
            return {"partyKey": other.session, "role": role, "label": other.title, "agentKind": self.agent, "hostLabel": self.name,
                    "status": status, "openTarget": {"kind": "chat", "sessionId": other.session}}
        if (parent := self.chats.get(f"ahp-chat:/{chat.parent}")) is not None:
            sections["managedBy"].append(party(parent, "manager", "working" if parent.task is not None else "unknown"))
        sections["managing"] += [party(agent, "worker", chat.agents[agent.vendor_id]["state"]) for agent in self.agents_of(chat)]
        return {"status": "ok", "sections": sections}

    def turn_to_ask(self, chat, helper=False):
        """The turn the app's request shows in. A helper can ask when the turn that started it is over: then one opens for
        the request alone. None: nobody is there to ask, or the user has just stopped the chat (``helper``: the app itself
        says this comes from a helper, which a stop leaves alone)."""
        if chat is None:
            return None
        if chat.task is None and chat.loaded and chat.history is None and (helper or not chat.stopped):
            chat.aside, chat.held = True, self.queue_held(chat)
            chat.own_turn = asyncio.get_running_loop().create_future()
            self.begin_turn(chat, {"text": "", "origin": {"kind": "systemNotification"}}, asked=False)
        return self.host.states[chat.channel].get("activeTurn")

    def asked_all(self, chat):
        """The user has answered. A turn that was there for the request alone is over with the last one."""
        if chat.aside and not chat.permissions and not chat.questions and chat.own_turn and not chat.own_turn.done():
            chat.own_turn.set_result("cancelled" if chat.stopped else "end_turn")

    async def permission(self, lane, params):
        """The app asks before it acts: the approval form."""
        option, words = await self.approval(lane, params)
        return {"outcome": {"outcome": "selected", "optionId": option, **({"_meta": {WORDS: words}} if words else {})} if option
                else {"outcome": "cancelled"}}

    async def approval(self, lane, params, *, title=None, plan=None):
        """What the user answered on the approval form, the choice (None: nobody there to ask, or a stop) and the words they
        wrote beside it. ``title``, ``plan``: what stands on it instead of the call's own; a plan's no wants words."""
        chat = self.by_vendor.get((lane.key, params.get("sessionId")))
        tool = params.get("toolCall") or {}
        tool_id = tool.get("toolCallId")
        choices = acp_dialect.approval_choices(params.get("options"))
        if not chat or not tool_id or not choices or tool_id in chat.permissions:
            return None, ""
        if not (active := self.turn_to_ask(chat, params.get("fireHelper"))):
            return None, ""
        if plan:
            choices = [{**choice, "_meta": {**choice["_meta"], WORDS: "wanted"}} if choice["id"] == "change" else choice
                       for choice in choices]
        if call := acp_dialect.call_of_approval(tool, chat.tool_facts, lane.dialect):
            chat.approvals[tool_id] = call
            tool, tool_id = {"toolCallId": call, "title": tool.get("title"), "content": tool.get("content")}, call
            acp_dialect.merge_facts(chat.tool_facts[call], {"content": tool["content"]})
        else:
            theirs = tool_id not in chat.tools and (chat.aside or any(row["state"] == "working" for row in chat.agents.values()))
            self.tool_update(chat, active["id"], {**tool, "status": "pending"})
            if theirs:
                chat.theirs[tool_id] = tool.get("title") or "Agent tool"
        if params.get("fireHelper"):
            chat.helpers_ask.add(tool_id)
        future = asyncio.get_running_loop().create_future()
        by_id = {choice["id"]: choice for choice in choices}
        chat.permissions[tool_id] = (future, by_id)
        facts = chat.tool_facts.get(tool_id) or {}
        meta, given = {**changes_meta(acp_dialect.tool_changes(facts)), **({PLAN: True} if plan else {})}, facts.get("rawInput")
        if not meta and isinstance(given, dict):
            meta[ALL_GIVEN] = given
        title = title or acp_dialect.call_title(tool.get("title"), lane.dialect, facts) or "Agent tool"
        self.emit(chat, "toolCallReady", active["id"], toolCallId=tool_id, **({"_meta": meta} if meta else {}),
                  invocationMessage=title, options=choices, **({"toolInput": plan} if plan else {}))
        try:
            option = await future
            if not option or by_id[option]["kind"] != "approve":
                chat.theirs.pop(tool_id, None)
            return option, chat.words.get(tool_id, "")
        finally:
            chat.permissions.pop(tool_id, None)
            chat.words.pop(tool_id, None)
            chat.helpers_ask.discard(tool_id)
            self.asked_all(chat)

    async def plan(self, lane, params):
        """The app has a plan ready and waits for the user (``planApproval``): the approval form with the plan on it. A no takes
        the user's own words on the same form, and they go with the answer. Without a plan (it only wants to leave
        its plan mode) it is a yes or a no. Nobody there to ask, or a stop: not approved."""
        spec, tool = lane.dialect["planApproval"], params.get("toolCallId")
        plan = acp_dialect.plan_text(params.get(spec["plan"]))
        names = {"approve": spec["approve"]["name"], "change": spec["change"]["name"], "quit": spec["quit"]["name"]} if plan else \
            {"approve": spec["approve"]["name"], "change": approval_words.DENY}
        kinds = {"approve": "allow_once", "change": "reject_once", "quit": "reject_always"}
        chat = self.by_vendor.get((lane.key, params.get("sessionId")))
        facts = chat.tool_facts.get(tool) or {} if chat else {}
        way, words = await self.approval(lane, {"sessionId": params.get("sessionId"), "toolCall": {"toolCallId": tool, "title": facts.get("title") or spec["title"]},
                                                "options": [{"optionId": way, "name": name, "kind": kinds[way]} for way, name in names.items()]},
                                         title=spec["title"] if plan else approval_words.LEAVE_PLANNING, plan=plan)
        return {**spec[way or "change"]["answer"], **({spec["words"]: words} if way == "change" and words else {})}

    async def question(self, lane, method, params):
        """The app asks the user: Fire's question card, answered by the user alone. The app's answer is "cancel" when the
        user dismisses it, the turn stops or ends, or no running chat is there to show it."""
        session = params.get("sessionId")
        running = [chat for chat in self.chats.values() if chat.lane == lane.key and chat.task is not None]
        # Cursor leaves the session out: then it's the chat whose call asks, else the one that is running.
        chat = self.by_vendor.get((lane.key, session)) if session else next(
            (chat for chat in running if params.get("toolCallId") in chat.tools), running[0] if len(running) == 1 else None)
        asked = acp_dialect.question_reader(method, lane.dialect)(params, lane.dialect)
        if asked is None:
            return None
        if not (active := self.turn_to_ask(chat, params.get("fireHelper"))):
            return asked.cancel
        ident = params.get("fireId")
        if params.get("fireHelper"):
            chat.helpers_ask.add(ident)
        try:
            return await self.ask(chat, active["id"], asked, ident)
        finally:
            chat.helpers_ask.discard(ident)
            self.asked_all(chat)

    async def ask(self, chat, turn, asked, ident=None):
        """Show the question and wait for the user: the app's own reply (``acp_dialect.Question``). ``ident``: the app's
        own id for it, when the app can say later that it was answered elsewhere."""
        ident = ident or f"question-{uuid.uuid4().hex[:12]}"
        if asked.page:
            chat.pages[asked.page] = ident
        answered = chat.questions[ident] = asyncio.get_running_loop().create_future()
        self.emit(chat, "inputRequested", turn, request={"id": ident, **asked.request})
        try:
            action = await answered
        finally:
            self.close_question(chat, ident)
        return await asked.reply(action, open_link)

    def close_question(self, chat, ident):
        """No answer is coming any more: the card says so. Nothing when the user answered it."""
        answered = chat.questions.pop(ident, None)
        if answered is not None and not answered.done():
            answered.cancel()
        active = self.host.states[chat.channel].get("activeTurn") or {}
        if any(part.get("kind") == "inputRequest" and not part.get("response") and part["request"].get("id") == ident
               for part in active.get("responseParts") or []):
            self.host.emit(chat.channel, {"type": "chat/inputCompleted", "requestId": ident, "response": "cancel"})
            self.publish_status(chat)

    def leave_unanswered(self, chat, helpers=True):
        """The turn is over or being stopped: what still waits for the user is answered "cancelled". Not ``helpers``: what a
        helper asks goes on waiting."""
        for ident, (future, _) in chat.permissions.items():
            if not future.done() and (helpers or ident not in chat.helpers_ask):
                future.set_result(None)
        for ident, future in list(chat.questions.items()):
            if not helpers and ident in chat.helpers_ask:
                continue
            if not future.done():
                future.set_result(None)
            self.close_question(chat, ident)

    # ── steering: words added to the running turn, the way the app takes them ──

    def announced(self):
        """What the app said when it connected of the behaviours it has a word for (connection_features.py)."""
        clients = [lane.client for lane in self.lanes.values()]

        def own(*names):
            return any(all(name in getattr(client, "own", {}) for name in names) for client in clients)
        dialects = [spec.get("dialect") or {} for spec in acp_agents.programs_of(self.agent)]
        live = [lane.dialect for lane in self.lanes.values()]

        def told(word):
            """Only an app one of whose programs has the word says anything: has the program that is here got it?"""
            return any(word in dialect for dialect in dialects), any(word in dialect for dialect in live)
        methods = {name for dialect in dialects for name in dialect.get("methods") or ()}
        crew, helpers = told("subagents")
        window, context = told("context")
        return {"resume": any(client.capabilities.get("loadSession") is True for client in clients),
                # an app with a command for it announces nothing: its chats list the command (steer_way)
                **({} if self.dialect.get("steerCommand") else {"steer": any(client.steers for client in clients) or own("steer")}),
                **({"rename": own("rename")} if "rename" in methods else {}),
                **({"rewind": own("rewind")} if "rewind" in methods else {}),
                **({"closeReopen": own("close", "reopen")} if "close" in methods else {}),
                **({"usage": context} if window else {}),
                **(dict.fromkeys(("subagents", "subagentChats", "crew"), helpers) if crew else {})}

    def steer_way(self, chat, lane, message):
        """How this chat's app takes these words into its running turn: ``session`` (it says so when it connects), ``own`` (a
        method of its own), ``command`` (it lists one, and it carries words only); None: they wait their turn."""
        if getattr(lane.client, "steers", False):
            return "session"
        words_only = str(message.get("text") or "").strip() and not message.get("attachments")
        if "steer" in getattr(lane.client, "own", {}):
            return "own" if words_only or not lane.dialect.get("steerSettled") else None
        name = (lane.dialect.get("steerCommand") or {}).get("name")
        listed = acp_dialect.command_names(lane.commands.get(chat.vendor_id))
        return "command" if name in listed and words_only else None

    async def steer(self, chat, lane, way, turn, action):
        if way == "own" and (spec := lane.dialect.get("steerSettled")):
            return await self.steer_told_later(chat, lane, spec, action)
        try:
            taken = await self.hand_over(chat, lane, way, turn, action["message"])
        except (AcpError, OSError, TimeoutError):
            taken = False
        if isinstance(taken, str):  # the app reads them when it gets there, and says so under this id of its own
            if taken in chat.read_in:
                return self.taken_in(chat, turn, action["id"])
            if self.turn_of(chat) == turn and chat.task is not None:
                chat.handed[taken] = action["id"]
                return
            taken = False
        if taken:
            self.taken_in(chat, turn, action["id"])
        elif taken is False and self.keep_steered(chat, action["id"]) and chat.task is None:
            turns = self.host.states[chat.channel]["turns"]
            if turns and turns[-1]["state"] == "complete":  # the turn was over: they are sent next, as every waiting message
                self.advance_queue(chat)

    async def steer_told_later(self, chat, lane, spec, action):
        """Words for an app that takes them under Fire's id, and says later what became of them (``steer_settled``)."""
        ident = action["id"]
        chat.handed[ident] = ident  # before the call: they can be settled before it is answered
        try:
            await lane.client.call(lane.client.own["steer"], {
                "sessionId": chat.vendor_id, spec["words"]: action["message"]["text"].strip(), spec["id"]: ident}, timeout=30)
        except (AcpError, OSError, TimeoutError):
            self.not_taken(chat, ident)
        else:
            if chat.task is None and ident in chat.handed:  # the turn ended meanwhile: the app says them next, or says nothing
                asyncio.get_running_loop().call_later(SETTLES_S, self.not_taken, chat, ident)

    def steer_settled(self, chat, ident, state, spec):
        if ident not in chat.handed:
            return
        if state == spec["read"]:
            del chat.handed[ident]
            if turn := self.turn_of(chat):
                self.taken_in(chat, turn, ident)
        elif state == spec["next"]:
            del chat.handed[ident]
            chat.resent = ident
            asyncio.get_running_loop().call_later(SETTLES_S, self.not_taken, chat, ident)
        else:
            self.not_taken(chat, ident)

    def not_taken(self, chat, ident):
        """The app neither read these words nor says them itself: they wait their turn, as every message does."""
        if chat.handed.pop(ident, None) is None and chat.resent != ident or self.closed:
            return
        chat.resent = None if chat.resent == ident else chat.resent
        if self.keep_steered(chat, ident) and chat.task is None and not self.queue_held(chat):
            turns = self.host.states[chat.channel]["turns"]
            if turns and turns[-1]["state"] == "complete":
                return self.advance_queue(chat)
        if chat.task is None:
            self.hold_queue(chat, self.queue_held(chat) or "stopped")

    async def hand_over(self, chat, lane, way, turn, message):
        """Give the app the words: True, it took them; False, it didn't; None, it says itself when it takes them in; the app's
        own id of them, when it says so by playing them back (``words_read``)."""
        if way == "own":
            blocks, run = await self.prompt_blocks(message, images=lane.takes_images, folder=chat.folder), lane.dialect.get("steerRun") or {}
            if run and chat.run is None:
                return False
            result = await lane.client.call(lane.client.own["steer"], {
                "sessionId": chat.vendor_id, "prompt": blocks, **({run["as"]: chat.run} if run else {})}, timeout=30)
            return result.get("messageId") if isinstance(result.get("messageId"), str) else True
        if way == "session":
            blocks = await self.prompt_blocks(message, images=lane.takes_images, folder=chat.folder)
            result = await lane.client.call("_session/steering", {"sessionId": chat.vendor_id, "prompt": blocks}, timeout=30)
            return result.get("outcome") == "injected"
        words = f"/{lane.dialect['steerCommand']['name']} {message['text'].strip()}"
        # Answered without an error, the app has the words: a turn that just ended leaves them for its next one.
        await lane.client.call("session/prompt", {"sessionId": chat.vendor_id, "prompt": [{"type": "text", "text": words}]})
        return True

    def words_read(self, chat, message):
        """The app's running turn reads words the user added: they show there, here."""
        chat.read_in.add(message)
        if (ident := chat.handed.pop(message, None)) is not None and (turn := self.turn_of(chat)):
            self.taken_in(chat, turn, ident)

    def turn_of(self, chat):
        return (self.host.states[chat.channel].get("activeTurn") or {}).get("id")

    def steering(self, chat):
        """The messages on their way into the running turn, in order."""
        return [m for m in self.host.states[chat.channel].get("queuedMessages") or [] if m.get("kind") == "steering"]

    def taken_in(self, chat, turn, ident):
        """The app has these words: the user's line shows in the turn, here. Nothing when the user took them back."""
        entry = next((m for m in self.steering(chat) if m["id"] == ident), None)
        if entry is None:
            return
        self.host.emit(chat.channel, {"type": "chat/pendingMessageRemoved", "kind": "steering", "id": ident})
        if self.turn_of(chat) == turn:
            self.emit(chat, "responsePart", turn, part=steered_part(steered_id(ident), str(entry["message"].get("text") or ""),
                                                                        entry["message"].get("attachments")))

    def keep_steered(self, chat, ident=None):
        """Words the turn didn't take in wait as queued messages, so none are lost. ``ident``: this one only."""
        kept = [m for m in self.steering(chat) if ident in (None, m["id"])]
        for entry in kept:
            self.host.emit(chat.channel, {"type": "chat/pendingMessageSet", "kind": "queued", "id": entry["id"], "message": entry["message"]})
        return bool(kept)

    # ── what a turn sends: the words, and Fire's attachments as ACP content blocks ──

    @staticmethod
    def _sendable(message):
        """A message this bridge can send: words, attachments (AHP resources with a local file URI), or both."""
        text = message.get("text")
        words = isinstance(text, str) and bool(text.strip())
        files = [a for a in message.get("attachments") or [] if isinstance(a, dict) and _uri_path(a.get("uri"))]
        return (words or bool(files)) and len(files) == len(message.get("attachments") or [])

    @staticmethod
    async def prompt_blocks(message, *, images, folder=None):
        """ACP's prompt for one message: a text block for the words, then each attachment as an image block (when the
        app's ``promptCapabilities.image`` says it takes them: PNG, JPEG, GIF or WebP up to 5 MB, a bigger one as a
        smaller copy: ``image_shrink``) or a resource_link (every ACP agent takes those: the app reads the file
        itself; an image no copy fits goes so). A file of the chat's ``folder`` named with ``@`` goes along the same way, its
        name staying in the words."""
        blocks = []
        text = message.get("text")
        if isinstance(text, str) and text.strip():
            blocks.append({"type": "text", "text": text})
        named = []
        if folder is not None and isinstance(text, str) and "@" in text:
            named = [{"uri": Path(path).as_uri()} for path in await asyncio.to_thread(named_files, text, folder)]
        for item in [*(message.get("attachments") or []), *named]:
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
        chat.stopped = False
        self.hold_queue(chat, None)  # a turn runs: what waits goes on after it
        chat.task = self.host.spawn((self.start_untrusted if chat.untrusted else self.prompt)(chat, turn, message))

    def begin_turn(self, chat, message, card=None, prompt=None, asked=True):
        """A turn begins with a message that waited (its ``card``), or with one the app itself began. ``prompt``: what the
        app is asked, when that isn't the message's words; not ``asked``: nothing, it runs already."""
        turn = "me-" + uuid.uuid4().hex[:12]
        if card:
            self.host.emit(chat.channel, {"type": "chat/pendingMessageRemoved", "kind": card.get("kind", "queued"), "id": card["id"]})
        self.emit(chat, "turnStarted", turn, startedAt=now(), message=message, **({"queuedMessageId": card["id"]} if card else {}))
        self.name_by(chat, message)
        self._start_prompt(chat, turn, (prompt or message) if asked else None)

    def queued(self, chat):
        """The messages that wait for a turn of their own, in order."""
        return [m for m in self.host.states[chat.channel].get("queuedMessages") or [] if m.get("kind", "queued") == "queued"]

    def advance_queue(self, chat):
        if chat.task is None and (waiting := self.queued(chat)):
            self.begin_turn(chat, waiting[0]["message"], waiting[0])

    async def send_now(self, chat, card):
        """The user sends a waiting message while nothing runs: it is the next turn, wherever it stood."""
        self.begin_turn(chat, card["message"], card)

    def end_turn(self, chat, kind, turn, held=None, **fields):
        """The turn is over. What waits goes on after one that finished; after a stop or a failure it stays until the user
        sends or resumes it, and says so. ``held``: it stood still already, for this reason, and stays so."""
        if kind != "turnComplete":
            held = "stopped" if kind == "turnCancelled" else "failed"
        if held:
            self.hold_queue(chat, held)
        self.emit(chat, kind, turn, **fields)
        if folder_settled({"id": turn, "state": "complete" if kind == "turnComplete" else kind}):
            before = [turn["id"] for turn in self.host.states[chat.channel]["turns"]][:-1]
            self.host.emit(chat.channel, {"type": "chat/truncated", **({"turnId": before[-1]} if before else {})})
        if chat.key in self.saved:
            self.save(chat)
        if not held:
            self.advance_queue(chat)

    def queue_held(self, chat):
        """Why the chat's queue doesn't go on by itself, as the page has it; None: it does."""
        shown = (self.host.states[chat.channel].get("_meta") or {}).get("saint-elmo/queue") or {}
        return (shown.get("queuePause") or {}).get("reason")

    def app_keeps_queue(self, chat):
        """The app itself holds what waits in this chat, and says when it goes on."""
        return False

    def hold_queue(self, chat, held):
        if not self.app_keeps_queue(chat):
            self.publish_queue(chat, held)

    def publish_queue(self, chat, held=None):
        """The state of the chat's queue, Fire's or the app's own, for the page. ``held``: why it doesn't go on by itself."""
        waiting = [message["id"] for message in self.queued(chat)]
        held = held if waiting else None
        queue = {"queuePause": {"reason": held} if held else None, "nextQueuedMessageId": waiting[0] if waiting and not held else None,
                 "cards": {ident: {"state": "waiting", "position": at, **({"paused": True, "pausedReason": held} if held else {})}
                           for at, ident in enumerate(waiting)}}
        shown = (self.host.states[chat.channel].get("_meta") or {}).get("saint-elmo/queue")
        if queue != (shown or {"queuePause": None, "nextQueuedMessageId": None, "cards": {}}):
            self.host.emit(chat.channel, {"type": "x-saint-elmo/queue", "queue": queue})

    async def where(self, conn, params):
        chat = self._chat_param(params)
        folder = chat.folder

        def git(*args):
            return subprocess.run([git_program(), "-C", str(folder), *args], stdout=subprocess.PIPE,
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

    async def handoff_context(self, _conn, params):
        """What another agent needs to go on from this chat: its words, the newest when they are many."""
        chat = self._chat_param(params)
        if not chat.loaded:
            try:
                await self.load_or_ask(chat)
            except (AcpError, OSError, TimeoutError) as exc:
                raise RpcError(-32000, start_reason(str(exc)) or str(exc) or f"{self.name} didn’t answer") from exc
        state = self.host.states[chat.channel]
        lines = []
        for turn in [*state["turns"], *filter(None, [state.get("activeTurn")])]:
            if words := str(turn["message"].get("text") or "").strip():
                lines.append(f"[user] {words}")
            if reply := "".join(part.get("content") or "" for part in turn.get("responseParts") or []
                                if part.get("kind") == "markdown").strip():
                lines.append(f"[{self.agent}] {reply}")
        text = "\n".join(lines) or "(an empty chat)"
        return {"sessionId": chat.key, "agent": self.agent, "agents": [self.agent], "title": chat.title, "status": "current",
                "capturedText": text if len(text) <= HANDOFF_CHARS else "…" + text[-HANDOFF_CHARS:], "transcriptPath": None,
                "workingDirectory": str(chat.folder), "error": None}

    async def resume_queue(self, conn, params):
        chat = self.chats.get(params.get("channel"))
        if chat is None or not (chat.loaded or chat.untrusted):
            raise RpcError(INVALID_PARAMS, "This chat isn’t available")
        self.advance_queue(chat)
        return {}

    # ── names, and closing and opening again, for an app with methods of its own for them ──

    def with_method(self, params, name):
        """The chat a request is about, and its app's own method for it."""
        chat = self.chats.get(str(params.get("channel") or "").replace("ahp-session:/", "ahp-chat:/", 1))
        lane = self.lane_of(chat) if chat is not None else None
        method = getattr(lane.client, "own", {}).get(name) if lane is not None else None
        if method is None:
            raise RpcError(NOT_FOUND if chat is None else INVALID_PARAMS, "No such chat." if chat is None else f"This {self.name} doesn't do that.")
        if chat.parent:
            raise RpcError(PERMISSION_DENIED, READ_ONLY)
        return chat, lane, method

    async def rename_chat(self, conn, channel, action, seq):
        title = " ".join(str(action.get("title") or "").split())
        if not title:
            return self.host.reject(conn, channel, action, seq, "A chat needs a name.")
        try:
            chat, lane, method = self.with_method({"channel": channel}, "rename")
            await lane.client.call(method, {"sessionId": chat.vendor_id, "title": title})
        except (AcpError, RpcError, OSError, TimeoutError) as exc:
            return self.host.reject(conn, channel, action, seq, why(exc, "Couldn’t rename the chat"))
        self.host.accept(conn, channel, {**action, "title": title}, seq)
        self.set_title(chat, title)

    # ── back to an earlier message ──

    def rewinds(self, lane):
        return "rewind" in getattr(lane.client, "own", {})

    async def rewind_chat(self, conn, chat, lane, action, seq):
        """Back to before a message, by the app's own call; then the chat is read from the app again."""
        def no(words):
            return self.host.reject(conn, chat.channel, action, seq, words)
        if chat.task is not None:
            return no("A turn is already running.")
        try:
            await self.load_or_ask(chat)
            if chat.untrusted:
                return no("Not available here")
            at = going(self.host.states[chat.channel]["turns"], action)
            stays = await self.app_rewinds(chat, lane, at) if at is not None else None
            if stays is None:
                return no("The app doesn’t go back to that message.")
        except (AcpError, TimeoutError, OSError) as exc:
            return no(why(exc, "Didn’t go back"))
        chat.own_change = True
        self.host.accept(conn, chat.channel, action, seq)
        if chat.key in self.saved:
            self.save(chat)
        self.publish_status(chat)
        await self.show_rewound(chat, stays)

    async def play(self, chat):
        """The chat as the app has it now: the turns it plays back, with its own mark of each message."""
        chat.marks, chat.loaded = {}, False
        try:
            await self.load(chat)
            return [(turn, chat.marks.get(turn["id"])) for turn in chat.played]
        finally:
            chat.marks, chat.played = None, []

    async def app_rewinds(self, chat, lane, at):
        """The app's own call for it (``rewind`` in its row): the app's turns before that message, which stay. None: it has no
        such message, or says no."""
        spec, before = lane.dialect["rewind"], self.host.states[chat.channel]["turns"]
        played = await self.play(chat)
        turns = self.host.states[chat.channel]["turns"]
        if [turn["id"] for turn in turns] != [turn["id"] for turn in before]:  # it went on in the app meanwhile, and shows so now
            return None
        which = point_of(turns, at, [(turn["message"]["text"], n) for n, (turn, mark) in enumerate(played) if mark is not None])
        if which is None or any(mark == played[which][1] for _, mark in played[:which]):  # it would take that one away too
            return None
        said = await lane.client.call(lane.client.own["rewind"], {"sessionId": chat.vendor_id, spec["as"]: played[which][1], **spec.get("with", {})})
        return [turn for turn, _ in played[:which]] if "done" not in spec or (said or {}).get(spec["done"]) is True else None

    async def show_rewound(self, chat, stays):
        """What stays is what the app says stays: where that isn't ``stays`` any more, its own turns are shown (Goose goes
        back to a second, and a reply that ended in it goes too)."""
        try:
            played = [turn for turn, _ in await self.play(chat)]
        except (AcpError, TimeoutError, OSError) as exc:  # it is loaded with the next message
            logger.info("%s didn't play a chat back after going back in it: %s", self.agent, exc)
            return
        if [(turn["message"]["text"], reply_of(turn)) for turn in played] != [(turn["message"]["text"], reply_of(turn)) for turn in stays]:
            self.host.emit(chat.channel, {"type": "chat/truncated"})
            self.host.emit(chat.channel, {"type": "chat/turnsLoaded", "turns": played})
            if chat.key in self.saved:
                self.save(chat)
            self.publish_status(chat)

    def show_archived(self, chat, archived):
        if bool(self.host.states[chat.channel]["status"] & ARCHIVED) != archived:
            self.host.emit(chat.channel, {"type": "chat/isArchivedChanged", "isArchived": archived})
            self.publish_status(chat)

    async def archive(self, chat, lane, method, archived):
        try:
            await lane.client.call(method, {"sessionId": chat.vendor_id})
        except (AcpError, OSError, TimeoutError) as exc:
            raise RpcError(-32000, str(exc) or f"{self.name} did not answer.") from exc
        chat.loaded, chat.open_in = False, None  # the app put it away: it is opened anew
        self.show_archived(chat, archived)

    async def close_chat(self, _conn, params):
        chat, lane, method = self.with_method(params, "close")
        stopped = chat.task is not None
        if stopped:
            if not params.get("stop"):
                raise extension_error(CONFLICT, f"The chat is working; closing it stops {self.name}.", "saint-elmo/needsConfirm")
            task = chat.task
            self.leave_unanswered(chat)
            await self.stop(chat, lane)
            with contextlib.suppress(TimeoutError):
                await asyncio.wait_for(asyncio.shield(task), 10)
        await self.archive(chat, lane, method, True)
        return {"ok": True, "sessionId": chat.key, "stopped": stopped}

    async def reopen_chat(self, _conn, params):
        chat, lane, method = self.with_method(params, "reopen")
        await self.archive(chat, lane, method, False)
        return {"ok": True, "sessionId": chat.key}

    async def closed_chats(self, _conn, _params):
        found = {}
        for chat in self.chats.values():
            if self.host.states[chat.channel]["status"] & ARCHIVED:
                found.setdefault(GROUP_PREFIX + chat.lane if self.grouped else str(chat.folder), []).append(
                    {"sessionId": chat.key, "title": chat.title, "agent": self.agent, "lastActiveAt": self.host.states[chat.channel].get("modifiedAt")})
        return {"closed": found}

    async def dispatch(self, conn, channel, action, seq):
        chat = self.chats.get(channel)
        if action.get("type") == "session/titleChanged" and "rename" in (self.dialect.get("methods") or {}):
            return await self.rename_chat(conn, channel, action, seq)
        if chat is None:
            return self.host.reject(conn, channel, action, seq, "This action needs a chat.")
        lane = self.lane_of(chat)
        kind = action.get("type")
        if chat.parent and kind != "chat/isReadChanged":
            return self.host.reject(conn, channel, action, seq, READ_ONLY)
        if lane is None and kind != "chat/isReadChanged":
            known = self.lanes.get(chat.lane)
            return self.host.reject(conn, channel, action, seq,
                                    f"{known.name if known else chat.lane or AGENTS[self.agent]} isn't in "
                                    f"{AGENTS[self.agent]} any more; this chat stays readable." if self.grouped else
                                    "Read-only: its app isn’t answering")
        if kind == "chat/turnStarted" and chat.task is None and (chat.loaded or chat.untrusted or lane.can_load):
            message = action.get("message") or {}
            if not self._sendable(message):
                return self.host.reject(conn, channel, action, seq, "This connection sends words and local files.")
            try:
                await self.load_or_ask(chat)
            except (AcpError, TimeoutError, OSError) as exc:
                return self.host.reject(conn, channel, action, seq, why(exc, "Couldn’t open this chat"))
            if chat.task is not None:
                return self.host.reject(conn, channel, action, seq, "A turn is already running.")
            self.host.accept(conn, channel, action, seq)
            self.publish_status(chat)  # it works from here on, however long the app says nothing
            self.name_by(chat, message)
            self._start_prompt(chat, action["turnId"], message)
        elif kind in ("chat/pendingMessageSet", "chat/pendingMessageRemoved", "chat/queuedMessagesReordered") and (chat.loaded or chat.untrusted):
            if kind == "chat/pendingMessageSet" and (
                action.get("kind") not in ("queued", "steering") or not self._sendable(action.get("message") or {})
            ):
                return self.host.reject(conn, channel, action, seq, "This connection queues words and local files.")
            if action.get("kind") == "steering" and kind == "chat/pendingMessageSet":
                active = self.host.states[channel].get("activeTurn")
                way = self.steer_way(chat, lane, action["message"]) if active and chat.task is not None else None
                if way is not None:
                    receipt = f"{active['id']}:{steered_id(action['id'])}"
                    self.host.accept(conn, channel, {**action, "_meta": {"saint-elmo/userItemId": receipt}}, seq)
                    self.host.spawn(self.steer(chat, lane, way, active["id"], action))
                    return
                action = {**action, "kind": "queued"}  # nothing to add them to: they wait their turn, or start one
                card = next((m for m in self.queued(chat) if m["id"] == action["id"]), None)
                if card and chat.task is None:  # this one now, wherever it stood
                    self.host.accept(conn, channel, action, seq)
                    return await self.send_now(chat, card)
            known = {m["id"] for m in self.queued(chat)}
            self.host.accept(conn, channel, action, seq)
            if kind == "chat/pendingMessageSet" and action["id"] not in known:  # a new one; an edited one keeps waiting
                self.advance_queue(chat)
            self.hold_queue(chat, self.queue_held(chat))
        elif kind == "chat/turnCancelled" and chat.task is not None:
            chat.stopped = True
            self.leave_unanswered(chat)
            if not chat.untrusted and not chat.aside:  # there, only the request waited
                await self.stop(chat, lane)
        elif kind == "chat/toolCallConfirmed" and (pending := chat.permissions.get(action.get("toolCallId"))):
            future, choices = pending
            selected = action.get("selectedOptionId")
            if selected in choices and not future.done():
                self.host.accept(conn, channel, action, seq)
                if (choices[selected].get("_meta") or {}).get(WORDS) and isinstance(action.get("reasonMessage"), str):
                    chat.words[action["toolCallId"]] = action["reasonMessage"].strip()
                future.set_result(selected)
            else:
                self.host.reject(conn, channel, action, seq, "Not available here")
        elif kind == "chat/inputCompleted" and (answered := chat.questions.get(action.get("requestId"))) and not answered.done():
            self.host.accept(conn, channel, action, seq)
            self.publish_status(chat)
            answered.set_result(action)
        elif kind == "chat/configChanged":
            config = action.get("config") or {}
            offered = {"model": {m["id"] for m in models}} if (models := self.models_of(chat, lane)) else {}
            offered.update({s["key"]: {c["id"] for c in s["choices"]} for s in self.settings_of(chat, lane)})
            if not config or any(key not in offered or value not in offered[key] for key, value in config.items()):
                return self.host.reject(conn, channel, action, seq, "This chat can change only the settings its app offers.")
            if chat.task is not None:
                self.host.accept(conn, channel, action, seq)
                return self.pick(chat, config)
            try:
                await self.load_or_ask(chat)
                for key, value in config.items():
                    await self.choose(chat, key, value, picked=True)
                self.keep(chat)
            except (AcpError, TimeoutError, OSError) as exc:
                return self.host.reject(conn, channel, action, seq, why(exc, "Setting not changed"))
            self.host.accept(conn, channel, action, seq)
            self.sync_config(chat)  # the app may have made something else of it
            if chat.key in self.saved:
                self.save(chat)
        elif kind == "chat/isReadChanged":
            self.host.accept(conn, channel, action, seq)
        elif kind == "chat/truncated" and self.rewinds(lane):
            await self.rewind_chat(conn, chat, lane, action, seq)
        else:
            self.host.reject(conn, channel, action, seq, "Not available here")

    async def stop(self, chat, lane):
        await lane.client.send(method="session/cancel", params={"sessionId": chat.vendor_id})

    async def prompt(self, chat, turn, message):
        """One turn, to its end. ``message`` None: one the app runs by itself (``app_begins``)."""
        started = time.monotonic()
        error, kind = None, "turnCancelled"
        lane = self.lane_of(chat) or self.primary
        if isinstance(message, str):
            message = {"text": message}
        chat.own_change = True  # the app's next "changed" is this turn
        chat.run = chat.failed = None
        chat.read_in.clear()
        try:
            if message is None:
                ended = await self.app_ends(chat, lane)
            else:
                await self.provider_again(chat, lane)
                ended = (await lane.client.call("session/prompt", {
                    "sessionId": chat.vendor_id, "prompt": await self.prompt_blocks(message, images=lane.takes_images, folder=chat.folder)})).get("stopReason")
            while ended != "cancelled" and chat.helpers_ask:  # the turn stays, for the requests alone, until the user has answered
                self.leave_unanswered(chat, helpers=False)
                self.agents_done(chat)
                chat.aside, chat.own_turn = True, asyncio.get_running_loop().create_future()
                ended = await self.app_ends(chat, lane)
            kind = "turnCancelled" if ended == "cancelled" else "turnComplete"
            if kind == "turnComplete" and (error := await self.refusal(chat)):
                kind = "error"
            if kind == "turnComplete" and lane.dialect.get("context"):
                chat.finishing = True
                if kept := await self.kept_context(chat):
                    self.update(lane, {"sessionId": chat.vendor_id, "update": {"sessionUpdate": "usage_update", "used": kept[0], "size": kept[1]}})
        except (AcpError, OSError, TimeoutError) as exc:
            kind = "error"
            error = plain_error(exc)
            lane.failures += 1
            if named := acp_dialect.error_name(str(exc), lane.dialect):
                error = named
            elif isinstance(exc, AcpError) and exc.code == -32000 and error in (NO_REASON, "Authentication required"):
                error = "Sign in to the app"  # ACP's own words for it; an app that says more is heard
            error = acp_dialect.with_way_out(error, exc, lane.dialect)
            if isinstance(exc, AcpClosed):
                error = f"{self.name} stopped"
            elif isinstance(exc, AcpSilent):
                error = f"{self.name} stopped answering"
        finally:
            await self.reply_over(chat)
            self.leave_unanswered(chat)
            self.their_calls_done(chat)
            if not chat.aside:  # there the helper goes on, beside the chat
                self.agents_done(chat, "interrupted" if kind == "turnCancelled" else None)
            self.forget_turn(chat)
            chat.task, chat.own_turn, chat.finishing, chat.aside = None, None, False, False
            if lane.dialect.get("steerSettled"):  # the app still says what became of them, or never does
                for ident in chat.handed:
                    asyncio.get_running_loop().call_later(SETTLES_S, self.not_taken, chat, ident)
            else:
                for ident in chat.handed.values():  # the turn ended before the app read them: they wait their turn
                    self.keep_steered(chat, ident)
                chat.handed.clear()
        fields = {"duration": int((time.monotonic() - started) * 1000)}
        if error:
            said = (self.host.states[chat.channel].get("activeTurn") or {}).get("responseParts") or [{}]
            if said[-1].get("kind") == "markdown" and said[-1]["content"].strip() == error.strip():
                error = f"{self.name} didn’t finish"  # its own words are the reply's last already
            fields["part"] = {"kind": "error", "error": {"errorType": "vendor", "message": error[:1000]}}
        if message is None and kind == "turnComplete" and chat.held:  # the user stopped the turn before it: what waits still waits for them
            fields["held"] = chat.held
        self.end_turn(chat, kind, turn, **fields)
        if chat.begins:
            chat.begins = False
            self.app_begins(chat)

    async def refusal(self, chat):
        """Why the turn the app calls finished did fail, for an app that says so somewhere else; None: it did finish."""
        return chat.failed

    # ── attachments: the bridge's own store (x-saint-elmo/attachmentUpload*), read back with resourceRead ──

    def _chat_param(self, params):
        chat = self.chats.get(params.get("channel"))
        if chat is None:
            raise RpcError(INVALID_PARAMS, "This chat isn’t available")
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
            raise RpcError(INVALID_PARAMS, "50 MB at most")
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
        if key_folders.closed(path):
            return False
        real = Path(os.path.realpath(path))
        home = Path(os.path.realpath(os.path.expanduser("~")))  # only to leave it out, never to start in
        roots = {Path(os.path.realpath(self.store))}
        roots |= {Path(os.path.realpath(c.folder)) for c in self.chats.values()}
        roots -= {home, Path("/")}
        return any(real == root or root in real.parents for root in roots)

    # ── the files of a chat's folder: Go to File, Search contents, @file ──

    def files_of(self, chat, words=""):
        """The chat's own files with ``words`` in their path. As ``_readable``: never the home folder as a whole, nor credentials."""
        folder = str(chat.folder)
        if os.path.realpath(folder) in (os.path.realpath(os.path.expanduser("~")), os.path.realpath("/")):
            return
        for path in find_text.walk(folder):
            if words in os.path.relpath(path, folder).lower() and find_text.inside(folder, path) and not key_folders.closed(path):
                yield path

    async def find_paths(self, _conn, params):
        chat, limit = self._chat_param(params), int(params.get("limit") or 100)
        files = self.files_of(chat, str(params.get("query") or "").lower())
        found = await asyncio.to_thread(lambda: list(itertools.islice(files, limit + 1)))
        return {"paths": [{"uri": Path(path).as_uri(), "relativePath": os.path.relpath(path, chat.folder)} for path in found[:limit]],
                "truncated": len(found) > limit}

    async def search_files(self, _conn, params):
        chat = self._chat_param(params)
        if not params.get("query"):
            raise RpcError(INVALID_PARAMS, "Say what to search for.")
        files = await asyncio.to_thread(lambda: list(self.files_of(chat)))
        try:
            return await find_text.search(chat.folder, files, params, lambda path: Path(path).as_uri())
        except find_text.SearchFailed as exc:
            raise RpcError(INVALID_PARAMS, str(exc)) from None

    async def mcp_names(self):
        """The names the app itself has given to servers and tools of its own, beside its settings file."""
        return []

    async def register_mcp(self, _conn, params):
        """One MCP server into the app's own settings file, or the one Fire added out of it, at the user's press."""
        names = [] if params.get("remove") else await self.mcp_names()
        async with self.mcp_lock:
            return await asyncio.to_thread(mcp_files.change, self.agent, params, taken_names=names,
                                           undo=self.state_file.with_name("mcp-undo.json"))

    async def resource_read(self, conn, params):
        path = _uri_path(params.get("uri"))
        if path is None or not path.is_absolute() or not self._readable(path):
            raise RpcError(PERMISSION_DENIED, "Outside this connection's chats and attachments.")
        await asyncio.to_thread(self.pictures.fetch, path)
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


def picture_file(path):
    return path.read_bytes() if path.stat().st_size <= LARGEST else None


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


async def started(client, program, *, agent, args=None):
    """The client, connected to its app; one that can't connect is closed. ``args``: one of the app's own groups."""
    try:
        await client.start(program, agent=agent, args=args)
    except BaseException as exc:
        if isinstance(exc, Exception):
            say_start_failed(await client.startup_error())
        await client.close()
        raise
    return client


async def over_acp(program, **which):
    client = await started(AcpClient(), program, **which)
    await client.learn_own(Path.cwd() / "methods.json")
    return client


async def main(*, home_type=AcpHome, connect=over_acp, profile=None, features=None):
    """``connect(program, agent=, args=None)``: what speaks to the app, started, with ``AcpClient``'s interface. An app with a
    fuller way of its own brings its own, and falls back to its ACP there.
    ``features``: the connection's own features.json; without one, the shared answers for an app known by its ACP only."""
    agent = os.environ["SAINT_ELMO_HOME_ID"]
    program = os.environ[acp_agents.program_env(agent)]
    features = connection_features.load(features or SHARED_FEATURES, app=await asyncio.to_thread(acp_agents.answers_as, agent, program))
    homes = Path(os.environ["SAINT_ELMO_HOMES"])
    registry.clear_stale_live(homes, agent)
    token = registry.new_token()
    host = AcpHost(token=token, server_info={"name": f"{agent}-fire-bridge", "version": "1.0.0"},
                   profile={"profile": "saint-elmo/1.0", "home": {"id": agent, "name": AGENTS[agent], "agent": agent},
                            **connection_features.offers(features),
                            # session/new and session/load carry Fire's window (window_servers)
                            "windowTools": True,
                            "dialect": {"otherWriters": "unknown"}, **(profile or {})})
    spec = acp_agents.groups(agent)
    groups = await list_groups(program, agent, spec) if spec else None
    clients, before = [], None

    async def start_before():
        try:
            client = await connect(before, agent=agent)
        except (AcpError, OSError, TimeoutError, ValueError) as exc:
            logger.warning("%s's earlier program did not start: %s", agent, exc)
            return None
        clients.append(client)
        return client

    async def begin():
        if before:  # its chats belong in the first list, unless it is slow
            with contextlib.suppress(TimeoutError):
                await asyncio.wait_for(tried.wait(), 5)
        await home.start()

    async def start_group(group):
        """One group's ACP process (``hermes -p <id> acp``), or None when it won't start."""
        try:
            client = await connect(program, agent=agent, args=acp_agents.group_launch_args(agent, group["id"]))
        except (AcpError, OSError, TimeoutError, ValueError):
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
            client = await connect(program, agent=agent)
            clients.append(client)
            home = home_type(host, client, agent, Path.cwd() / "sessions.json")
            if home.begun_before():
                from fire_engine.connections import other_program
                before = await asyncio.to_thread(other_program, agent, program)
                home.expected.update({""} if before else ())
        announced = home.announced()  # what the app says of itself wins over the file
        host.profile.update(connection_features.offers(features, announced))
        if announced.get("rewind"):
            host.profile["rewind"] = 1
        for words in connection_features.mismatches(features, announced):
            logger.warning("%s's features.json is out of date: %s", agent, words)
        from fire_engine.desktop_platform import unix_sockets
        url = await host.serve_unix(registry.socket_path_for(homes, agent)) if unix_sockets() else await host.serve_tcp()
        registry.write_live(homes, agent, url=url, token=token, home_version="1.0.0")
        stop = asyncio.Event()
        for sig in (signal.SIGTERM, signal.SIGINT):
            with contextlib.suppress(NotImplementedError):
                asyncio.get_running_loop().add_signal_handler(sig, stop.set)
        tried = asyncio.Event()
        discovery = host.spawn(begin())
        tasks = [discovery, host.spawn(home.follow_app())]
        if before:
            tasks.append(host.spawn(home.follow_before(start_before, tried)))
        if groups:
            tasks.append(host.spawn(home.follow_groups(start_group, lambda: list_groups(program, agent, spec),
                                                       float(spec.get("refreshS") or 30))))
        until_stop = asyncio.create_task(stop.wait())
        try:
            await asyncio.wait((until_stop, home.primary.client.reader), return_when=asyncio.FIRST_COMPLETED)
        finally:
            if not stop.is_set() and (turns := [chat.task for chat in home.chats.values() if chat.task]):
                await asyncio.wait(turns, timeout=2)  # the app stopped: each of its turns says so
            home.closing()
            until_stop.cancel()
            for task in tasks:
                task.cancel()
            await asyncio.gather(until_stop, *tasks, return_exceptions=True)
    finally:
        registry.remove_live(homes, agent)
        await host.close()
        for client in clients:
            await client.close()
