"""Claude Code → Fire: a bridge on Fire's host kit (engine/saint_elmo_kit), shipped with Fire.

Claude Code's documented local surface for another program is its stream-json protocol, the one its Agent SDK speaks to
the user's own `claude` CLI; claude_cli.py speaks it directly, with the SDK's names. So this bridge **hosts** the
chats it drives: each one is a Claude Code session the bridge started (the check chat, and chats Fire starts).
Chats the user runs in the Claude app or a terminal are not listed: another program writes them, and Claude Code has
no documented way to tell when one is free. See MAPPING.md.

One Claude Code process per hosted chat, started on the chat's first turn and stopped after a quiet spell; it resumes
the same session next time. The bridge's parts:

- the app (Claude Code): the SDK client per chat, its permission callback and hook, and the map from its stream
  (partial messages, assistant and user messages, task and result messages) to AHP actions;
- the bridge: the tree, Fire's actions, the queue (held here, Orca's way), and the x-fire requests.
"""

from __future__ import annotations

import asyncio
import base64
import contextlib
import fnmatch
import hashlib
import json
import logging
import mimetypes
import os
import re
import shutil
import signal
import socket
import subprocess
import sys
import time
import uuid
from dataclasses import dataclass, field
from pathlib import Path


def _find_kit() -> None:
    import importlib.util

    if importlib.util.find_spec("saint_elmo_kit") is not None:
        return
    here = Path(__file__).resolve()
    path = here.parents[2]  # shipped in engine/connections/claude-code/: the kit is engine/saint_elmo_kit
    if (path / "saint_elmo_kit" / "host.py").is_file():
        sys.path.insert(0, str(path))
        return
    raise SystemExit(f"Fire's kit is not found beside this bridge (looked in {path})")


_find_kit()

from claude_cli import (  # noqa: E402
    AssistantMessage, CLIError, ClaudeAgentOptions, ClaudeSDKClient, HookMatcher, PermissionResultAllow, PermissionResultDeny,
    PermissionRuleValue, PermissionUpdate, RateLimitEvent, ResultMessage, StreamEvent, SystemMessage,
    TaskNotificationMessage, TaskStartedMessage, TaskUpdatedMessage, TextBlock, ToolResultBlock, ToolUseBlock,
    UserMessage,
)
from claude_cli import __version__ as SDK_VERSION  # noqa: E402
import claude_usage  # noqa: E402
import quiet_chats  # noqa: E402
from claude_world import SECTIONS, observe_catalog, observe_task, task_source_closed  # noqa: E402
from claude_settings import ClaudeSettings  # noqa: E402
from claude_sections import (  # noqa: E402
    agent_definitions, background_agent_groups, changes, checkpoints, cli_json, file_diff, journal, memory_files,
    hook_scope, mcp_servers, plugin_rows, read_text, scheduled_tasks, skill_definitions, task_view,
)

from saint_elmo_kit import approval_words, find_text, helper_chats, pictures, registry  # noqa: E402
from saint_elmo_kit import usage as usage_shape  # noqa: E402
from saint_elmo_kit.chat_files import Disk, NewestFiles, listing  # noqa: E402
from saint_elmo_kit.chat_list import BATCH, ROOM, ChatList, Lists, Row, first_words  # noqa: E402
from saint_elmo_kit.kit_platform import unix_sockets  # noqa: E402
from saint_elmo_kit.plain_error import app_reason  # noqa: E402
from saint_elmo_kit.extension import reduce_any  # noqa: E402
from saint_elmo_kit.retry import retry_part  # noqa: E402
from saint_elmo_kit.usage_days import UsageDays  # noqa: E402
from saint_elmo_kit.opened_pull_requests import opened_meta  # noqa: E402
from saint_elmo_kit.tool_facts import GIVEN, PLAN, REFUSED, WORDS, changes_meta, found_meta, output, steered_id, steered_part  # noqa: E402
from file_changes import done_changes, found_pages, planned_changes  # noqa: E402
from todo_list import list_after  # noqa: E402
from transcript import TranscriptReader, epoch, iso, shortened, text_of  # noqa: E402
from saint_elmo_kit.host import (  # noqa: E402
    ALREADY_EXISTS, CONFLICT, INVALID_PARAMS, NOT_FOUND, PERMISSION_DENIED, ROOT, SESSION_EXISTS, Conn, Host, RpcError,
    extension_error,
)

logger = logging.getLogger("claude-code-bridge")

BRIDGE_VERSION = "0.1.0"
AGENT = "claude"  # Orca's name for Claude Code's agent
IDLE, ERROR, IN_PROGRESS, INPUT_NEEDED = 1, 2, 8, 24
ACTIVITY = 31
START_AFRESH = ""  # no effort of Claude Code's: its process for the chat is replaced before the next turn
IDLE_DISCONNECT_S = 15 * 60  # a chat's Claude Code process stops after this long without a turn
DRAIN_TIMEOUT_S = 20.0
TERMINAL_TASKS = {"completed", "failed", "stopped", "killed"}
WORD = re.compile(r"\s*\S+\s*|\s+")
HERE = Path(__file__).resolve().parent
# Fire's folder (the engine names its homes/ folder when it starts the bridge); the bridge's own state lives in it,
# never beside the shipped code.
FIRE = Path(os.environ["SAINT_ELMO_HOMES"]).parent if os.environ.get("SAINT_ELMO_HOMES") \
    else Path.home() / ".fire"
STATE_FILE = FIRE / "state" / "claude-code" / "hosted.json"
#: Each model's context window, as Claude Code last said it: its transcripts don't, so a chat read back needs it here.
WINDOWS_FILE = STATE_FILE.with_name("context-windows.json")
ATTACHMENTS = FIRE / "attachments" / "claude-code"
PICTURES = pictures.Pictures(ATTACHMENTS)
# Fire's guides (the agency and themes guides: engine/fire_engine/homes/connect.py installs them here). Every
# chat the user starts may read them without a prompt (Claude Code's --add-dir), so the first chat isn't a row of
# permission questions about Fire's own files (found on a clean install). Nothing secret lives there.
GUIDES = FIRE / "connect"
# Never served as files, even inside a chat's folder: credentials and Fire's own registry (Codex's bridge keeps
# the same list).
CONFIG_DIR = Path(os.environ.get("CLAUDE_CONFIG_DIR") or Path.home() / ".claude").expanduser().resolve()
BLOCKED = [CONFIG_DIR, FIRE / "homes"]  # and every app's own key folders (``key_folders``)
# The Claude desktop app's Code tab keeps one plain JSON file per chat here (title, folder, Claude Code session id,
# settings, archived). The bridge only reads them; the app is their only writer.
from fire_engine import desktop_platform  # noqa: E402
from fire_engine.desktop_platform import app_data, git_program, open_link
from fire_engine import acp_dialect, connection_features, image_shrink, key_folders, mcp_registration, window_mcp
from fire_engine.acp_home import going, point_of
from fire_engine.attachments import IMAGE_LIMITS
from fire_engine.mcp_inventory import claude_managed_folder
from fire_engine.store_watch import store_changes
DESKTOP_SESSIONS = app_data("Claude") / "claude-code-sessions"
IMAGE_TYPES = ("image/png", "image/jpeg", "image/gif", "image/webp")  # what Claude takes as an image
LIMITS_EVERY_S = 15 * 60  # the plan's limits, asked again after a turn at most this often
DATES_EVERY_S = 24 * 3600  # the quiet chats' files are dated again before a chat starts, at most this often (quiet_chats.py)
APP_CHECK_S = 15.0  # how often the Claude app's presence is looked at (a process check; its chats' files are watched)
READ_ONLY_TURNS = 60  # turns kept from a window chat's transcript (newer ones keep arriving live)
#: The chat earlier versions made by themselves when they connected: kept only where the person used it.
TALK_CHAT, TALK_TITLE = "talk", "Talk to Claude"
HOME_ID = os.environ.get("SAINT_ELMO_HOME_ID") or HERE.name  # this app's id in Fire's list (its chats: <id>~<sid>)


def now_iso() -> str:
    t = time.time()
    return time.strftime("%Y-%m-%dT%H:%M:%S", time.gmtime(t)) + f".{int(t * 1000) % 1000:03d}Z"


def now_ms() -> int:
    return int(time.time() * 1000)


def file_uri(path: Path | str) -> str:
    return desktop_platform.file_uri(path)


def uri_path(uri: str) -> Path:
    resolved = desktop_platform.path_from_uri(uri)
    if resolved is None:
        raise RpcError(INVALID_PARAMS, desktop_platform.for_system(
            mac=f"Not a local file URI: {uri}", windows="Expected an absolute file URI.",
            linux=f"Not a local file URI: {uri}"))
    return Path(resolved)


def is_uuid(value: str) -> bool:
    try:
        return str(uuid.UUID(value)) == value.lower()
    except (ValueError, AttributeError):
        return False


# ═══ the app: Claude Code ═══════════════════════════════════════════════════════════════════════════════════════════

def find_cli() -> str | None:
    """The user's own `claude` CLI: CLAUDE_CODE_CLI (the recipe sets it), else the usual places. None: not on this Mac."""
    wanted = os.environ.get("CLAUDE_CODE_CLI")
    candidates = [wanted] if wanted else []
    candidates += [str(Path.home() / ".local/bin/claude"), str(Path.home() / ".claude/local/claude"),
                   "/opt/homebrew/bin/claude", "/usr/local/bin/claude", shutil.which("claude") or ""]
    for path in candidates:
        if path and os.access(path, os.X_OK):
            return path
    return None


def cli_version(cli: str | None) -> str:
    if not cli:
        return "not found"
    try:
        from fire_engine.cli_launch import launch

        argv, env = launch([cli, "--version"], app="claude-code")
        out = subprocess.run(argv, env=env, capture_output=True, text=True, timeout=20).stdout.strip()
        return out.split()[0] if out else "unknown"
    except (OSError, ValueError, subprocess.SubprocessError):
        return "unknown"


# Claude Code's own model aliases, used when its model list can't be read.
FALLBACK_MODELS = [{"value": "default", "displayName": "Default (recommended)"}, {"value": "opus", "displayName": "Opus"},
                   {"value": "sonnet", "displayName": "Sonnet"}, {"value": "haiku", "displayName": "Haiku"}]
CHEAPEST_MODEL = "haiku"
EFFORTS = ["default", "low", "medium", "high", "xhigh", "max"]
EFFORT_LABELS = ["Default", "Low", "Medium", "High", "Extra high", "Max"]
# Claude Code's permission modes (its own names), and "ask": its default mode with every shell command asked first.
PERMISSIONS = ["ask", "default", "acceptEdits", "plan", "auto"]
PERMISSION_LABELS = ["Ask before every command", "Ask permissions", "Accept edits", "Plan mode", "Auto mode"]
#: Where Claude Code's settings set a permission default, highest precedence first (its managed policy, the project's
#: local and shared settings, the user's own), as Claude Code itself resolves it.
MANAGED_SETTINGS = claude_managed_folder() / "managed-settings.json"


def users_defaults(folder: Path) -> dict:
    """What a chat in ``folder`` starts with where nobody chose, from the user's own Claude Code settings, as Claude Code
    resolves them: only what they set."""
    out: dict = {}
    for path in (MANAGED_SETTINGS, folder / ".claude" / "settings.local.json", folder / ".claude" / "settings.json",
                 CONFIG_DIR / "settings.json"):
        try:
            own = json.loads(path.read_text())
            found = {"model": own.get("model"), "effort": own.get("effortLevel"),
                     "permissions": (own.get("permissions") or {}).get("defaultMode")}
        except (OSError, ValueError, AttributeError):
            continue
        out = {**{key: value for key, value in found.items() if isinstance(value, str) and value}, **out}
    return out


def users_permission_default(folder: Path) -> str:
    """The user's own permission default for a chat in ``folder``; "default" when none is set, or when it names a mode this
    bridge doesn't offer (bypassPermissions, dontAsk: left out on purpose)."""
    mode = users_defaults(folder).get("permissions")
    return mode if mode in PERMISSIONS else "default"


TOOL_LABELS = {
    "Bash": ("Run command", "Ran"), "BashOutput": ("Read command output", "Read output of"),
    "KillShell": ("Stop command", "Stopped"), "Read": ("Read file", "Read"), "Write": ("Write file", "Wrote"),
    "Edit": ("Edit file", "Edited"), "MultiEdit": ("Edit file", "Edited"), "NotebookEdit": ("Edit notebook", "Edited"),
    "Glob": ("Find files", "Found files for"), "Grep": ("Search", "Searched for"), "LS": ("List files", "Listed"),
    "WebFetch": ("Fetch page", "Fetched"), "WebSearch": ("Search the web", "Searched the web for"),
    "Task": ("Run subagent", "Ran subagent"), "Agent": ("Run subagent", "Ran subagent"),
    "TodoWrite": ("Update to-dos", "Updated to-dos"), "ExitPlanMode": ("Finish planning", "Finished planning"),
    "Skill": ("Use skill", "Used skill"),
}


def describe_tool(name: str, tool_input: dict | None) -> tuple[str, str, str]:
    """(display name, invocation message, past tense) for a Claude Code tool call."""
    tool_input = tool_input or {}
    display, past = TOOL_LABELS.get(name, (name, "Used " + name))
    what = (tool_input.get("command") or tool_input.get("file_path") or tool_input.get("notebook_path")
            or tool_input.get("pattern") or tool_input.get("url") or tool_input.get("query")
            or tool_input.get("description") or tool_input.get("skill") or tool_input.get("plan") or "")
    if not what and tool_input:
        what = json.dumps(tool_input, ensure_ascii=False)
    what = str(what)
    short = what if len(what) <= 300 else what[:297] + "…"
    return display, short or display, f"{past} {short}".strip() if short else past


def refused_by_rule(meta, call: str) -> bool:
    """Did a rule of the user's own settings turn this call away? Claude Code says so beside its result."""
    return any(isinstance(one, dict) and one.get("id") == call and one.get("refused_by") == "rule"
               for one in (meta if isinstance(meta, list) else []))


def retry_of(data: dict) -> dict:
    """Claude Code tries its request again (system/api_retry): its count, and the codes it gives for what failed, worded
    as Orca words them. With no network it says neither code (``error_status`` null, ``error`` unknown): the count alone."""
    error, status = data.get("error"), data.get("error_status")
    named = error.replace("_", " ") if isinstance(error, str) and error != "unknown" else ""
    codes = " ".join(filter(None, (f"HTTP {status}" if status else "", named)))
    return retry_part(attempt=data.get("attempt"), limit=data.get("max_retries"), status=status,
                      cause=f"Last error: {codes}" if codes else None)


@dataclass(eq=False)
class ToolCall:
    id: str
    name: str
    input: dict = field(default_factory=dict)
    started: bool = False
    ready: bool = False
    done: bool = False
    denied: bool = False
    changes: list = field(default_factory=list)  # the files it writes, as shown for the user's yes
    hidden: bool = False  # AskUserQuestion: shown as a question, not a tool call


@dataclass(eq=False)
class Turn:
    id: str
    started: float
    uuids: set = field(default_factory=set)  # Claude Code user-message uuids this turn carries (send, steers)
    taken: set = field(default_factory=set)
    steered: dict = field(default_factory=dict)  # the uuid of steered words on their way -> (their id, the message)
    tools: dict = field(default_factory=dict)  # tool_use_id -> ToolCall
    parts: dict = field(default_factory=dict)  # (api message id, block index) -> part id
    streamed: str = ""  # all text streamed in the turn, to tell a message's text was already shown
    api_message: str = ""
    context_tokens: int | None = None
    model: str | None = None  # the main agent's, as its last response named it
    cost_usd: float | None = None
    unsolicited: bool = False
    watchdog: asyncio.TimerHandle | None = None


@dataclass(eq=False)
class Chat:
    sid: str
    title: str
    folder: Path
    cli_session: str
    settings: dict  # what Fire starts Claude Code with
    said: dict = field(default_factory=dict)  # what Claude Code says it runs on: shown over ``settings``
    ran: dict = field(default_factory=dict)  # the same of the process that runs now, to see a change made in the chat itself
    check: bool = False  # only the process that reads the models at start: bare, never a chat in any list
    created_at: str = field(default_factory=now_iso)
    has_history: bool = False
    closed: bool = False
    #: the Claude app's or a terminal's own session, continued here: the same session, written by both
    shared: bool = False
    follower: "TranscriptReader | None" = None  # its transcript, for the turns the other program writes
    foreign_seen: bool = False  # the other program wrote since Fire's process last read the session
    # live
    client: ClaudeSDKClient | None = None
    client_effort: str | None = None
    runner: asyncio.Task | None = None
    ready: asyncio.Future | None = None
    stop_event: asyncio.Event | None = None
    send_lock: asyncio.Lock = field(default_factory=asyncio.Lock)
    turn: Turn | None = None
    outstanding: set = field(default_factory=set)
    draining: bool = False
    drained: asyncio.Event = field(default_factory=asyncio.Event)
    waiters: dict = field(default_factory=dict)  # toolCallId / requestId -> Future
    pages: dict = field(default_factory=dict)  # (server, its id of a page it asked for) -> requestId
    background: dict = field(default_factory=dict)  # task id -> work id
    todo: dict = field(default_factory=dict)  # its to-do list (todo_list.py); one with its transcript's reader
    paused: str | None = None
    status_word: str = "idle"
    status_bits: int = IDLE
    outcome: str | None = None
    last_active: int = field(default_factory=now_ms)
    idle_timer: asyncio.TimerHandle | None = None
    read_lock: asyncio.Lock = field(default_factory=asyncio.Lock)

    @property
    def session(self) -> str:
        return f"ahp-session:/{self.sid}"

    @property
    def chat(self) -> str:
        return f"ahp-chat:/{self.sid}"


@dataclass(eq=False)
class WindowChat:
    """A chat of the Claude desktop app's Code tab: shown read-only from its plain files, never written."""
    sid: str  # the app's own id (local_…)
    title: str
    folder: Path
    cli_session: str
    settings: dict
    meta_file: Path
    reader: TranscriptReader
    created_at: str
    runs: dict = field(default_factory=dict)  # what its transcript said it runs on when that was last shown
    archived: bool = False
    app_idle: bool | None = None
    last_active: int = field(default_factory=now_ms)
    status_word: str = "idle"
    status_bits: int = IDLE
    check: bool = False
    closed: bool = False
    read_only: bool = True

    @property
    def session(self) -> str:
        return f"ahp-session:/{self.sid}"

    @property
    def chat(self) -> str:
        return f"ahp-chat:/{self.sid}"


#: The transcripts that aren't in the folder named after their chat's: session -> where one was found.
ELSEWHERE: dict[str, Path] = {}


def journals():
    """Every session's transcript, in every project folder, and when it was written."""
    with contextlib.suppress(OSError), os.scandir(CONFIG_DIR / "projects") as folders:
        for folder in [entry.path for entry in folders if entry.is_dir()]:
            yield from listing(folder, lambda name: name.endswith(".jsonl"))


def transcript_path(folder: Path, session: str, look: bool = True) -> Path:
    """Where Claude Code keeps a session's transcript (its own record; the bridge only reads it). ``look``: in every project
    folder there is, which takes a disk's time: never on the bridge's loop, where what was found before does."""
    path = CONFIG_DIR / "projects" / re.sub(r"[^A-Za-z0-9]", "-", str(folder)) / f"{session}.jsonl"
    if path.exists():
        return path
    if look and session not in ELSEWHERE:
        with contextlib.suppress(OSError), os.scandir(CONFIG_DIR / "projects") as folders:
            for entry in folders:  # asked for by name in each: a folder can have any number of others
                if (found := Path(entry.path) / f"{session}.jsonl").is_file():
                    ELSEWHERE[session] = found
                    break
    return ELSEWHERE.get(session, path)


def git_root(folder: Path) -> Path | None:
    for path in [folder, *folder.parents]:
        if (path / ".git").exists():
            return path
    return None


def git_branch(root: Path | None) -> str | None:
    if root is None:
        return None
    try:
        dotgit = root / ".git"
        if dotgit.is_file():
            line = dotgit.read_text().strip()
            if line.startswith("gitdir:"):
                dotgit = (root / line.split(":", 1)[1].strip()).resolve()
        head = (dotgit / "HEAD").read_text().strip()
        return head.split("refs/heads/", 1)[1] if head.startswith("ref:") else head[:12]
    except OSError:
        return None


class ClaudeCodeHome:
    def __init__(self, host: Host, home_id: str, check_folder: Path, cli: str | None,
                 version: str) -> None:
        self.host = host
        self.home_id = home_id
        self.check_folder = check_folder.resolve()
        self.cli = cli
        self.version = version
        self.models: list[dict] = FALLBACK_MODELS
        self.output_styles: list[str] = []
        self.goes_back = False  # whether it knows how to go back to an earlier message
        self.settings_lock = asyncio.Lock()
        self.usage_days = UsageDays(journals, claude_usage.answers)
        self.commands: list[dict] = []  # its "/" commands as Claude Code listed them when it started
        self.kept_queues: dict[str, list] = {}  # chat -> what waited in its queue when Fire closed, until it is added
        self.windows: dict | None = None  # model -> its context window (WINDOWS_FILE), read once
        self.chats: dict[str, Chat] = {}  # chat URI -> Chat (the chats this bridge hosts and writes)
        self.window: dict[str, WindowChat] = {}  # chat URI -> the Claude app's and terminals' own chats, followed
        self._quiet_deadlines: dict[str, asyncio.TimerHandle] = {}
        self.uploads: dict[str, tuple[str, bytearray]] = {}
        self._external: asyncio.Task | None = None
        self.plugin_lock = asyncio.Lock()
        self.rate_limits: dict[str, dict] = {}  # Claude Code's rate-limit windows, as its stream last reported them
        self.rate_read_at: int | None = None
        self.plan: str | None = None
        self.limits_asked: float | None = None
        self.dated_at: float | None = None  # when the quiet chats' files were last looked at
        self.app_reachable: bool | None = None  # whether the Claude app (the window's chats' writer) is running
        self.lists, self.disk = Lists(host, self._list_of), Disk()
        self.terminals, self.desktop, self.archived = self._read_lists()
        host.on_dispatch = self.on_dispatch
        host.on_connected = self._on_connected
        host.snapshot_view = self.snapshot_view
        for name, fn in {
            "createSession": self.create_session, "disposeSession": self.dispose_session, "fetchTurns": self.fetch_turns,
            "resourceRead": self.resource_read, "resourceList": self.resource_list, "resourceResolve": self.resource_resolve,
            "resourceWrite": self.resource_write, "resourceMkdir": self.resource_mkdir, "resourceMove": self.resource_move,
            "resourceCopy": self.resource_copy, "resourceDelete": self.resource_delete,
            "x-saint-elmo/workspaces": self.x_workspaces, "x-saint-elmo/where": self.x_where,
            "x-saint-elmo/outline": self.x_outline, "x-saint-elmo/handoffContext": self.x_handoff,
            "x-saint-elmo/closed": self.x_closed, "x-saint-elmo/close": self.x_close, "x-saint-elmo/reopen": self.x_reopen,
            "x-saint-elmo/queueResume": self.x_queue_resume, "x-saint-elmo/findPaths": self.x_find_paths,
            "x-saint-elmo/search": self.x_search, "x-saint-elmo/gitStatus": self.x_git_status,
            "x-saint-elmo/gitDiff": self.x_git_diff,
            "x-saint-elmo/attachmentUploadStart": self.x_upload_start,
            "x-saint-elmo/attachmentUploadAppend": self.x_upload_append,
            "x-saint-elmo/attachmentUploadCommit": self.x_upload_commit,
            "x-saint-elmo/attachmentUploadAbort": self.x_upload_abort,
            "x-saint-elmo/accountUsage": self.x_account_usage, "x-saint-elmo/crew": self.x_crew,
            "x-saint-elmo/reveal": self.x_reveal, "x-saint-elmo/world": self.x_world,
            "x-saint-elmo/composerPrompts": self.x_composer_prompts,
            "x-saint-elmo/diff": self.x_section_diff, "x-saint-elmo/memory": self.x_section_memory,
            "x-saint-elmo/plugin": self.x_section_plugin, "x-saint-elmo/settings": self.x_section_settings, mcp_registration.NATIVE_METHOD: self.register_mcp,
        }.items():
            host.requests[name] = fn

    # ── the profile ──────────────────────────────────────────────────────────

    async def register_mcp(self, _conn, params):
        folders = {chat.folder for chat in self._listed()}
        folders.update(Path(folder) for folder in params.get("workspaces", []))
        profile = CONFIG_DIR if os.environ.get("CLAUDE_CONFIG_DIR") else None
        try:
            return await asyncio.to_thread(mcp_registration.claude_mcp.change, self.cli, profile,
                MANAGED_SETTINGS.parent, folders, params.get("name"), params.get("config"), params.get("remove"))
        except (OSError, ValueError, subprocess.SubprocessError):
            raise RpcError(INVALID_PARAMS, "Claude Code could not verify the user registration.", {"status": 409}) from None

    def profile(self) -> dict:
        return {"profile": "saint-elmo/1.0",
                "home": {"id": self.home_id, "name": "Claude Code", "agent": AGENT, "version": self.version},
                **connection_features.offers(connection_features.load(Path(__file__).with_name("features.json"))),
                # every chat it starts or resumes gets --mcp-config with Fire's window (window_mcp.claude_args)
                "windowTools": True, **({"rewind": 1} if self.goes_back else {}),
                "sections": SECTIONS, "world": 1, "userWritesOnly": True,
                # the bridge writes only the chats it hosts; the Claude app's own chats are listed read-only
                "dialect": {"steer": "inject", "queue": "bridge", "otherWriters": "marked"}}

    async def x_world(self, conn: Conn, params: dict) -> dict:
        kinds = set(params.get("kinds") or ())
        rows, unavailable = [], []
        if "backgroundAgentGroup" in kinds:
            try:
                sessions = await cli_json(self.cli, self.check_folder, "agents", "--json", "--all")
                rows.extend({"kind": "backgroundAgentGroup", "id": key, "fields": fields}
                            for key, fields in background_agent_groups(sessions))
            except (ValueError, OSError, TimeoutError, TypeError):
                unavailable.append({"source": "claude agents --json --all", "reason": "Background agents didn’t load"})
        chat_id = params.get("chat") or ""
        prefix = f"{self.home_id}~"
        if kinds & {"sessionCheckpoint", "sessionPlan", "sessionUsage"} and chat_id.startswith(prefix):
            chat = self._chat({"channel": f"ahp-chat:/{chat_id.removeprefix(prefix)}"}, read=True)
            if "sessionPlan" in kinds:
                tasks = (self.host.states[chat.session].get("_meta") or {}).get("saint-elmo/childWork") or {}
                rows.append({"kind": "sessionPlan", "id": chat_id, "fields": task_view(chat_id, tasks)})
            if "sessionCheckpoint" in kinds:
                records = await asyncio.to_thread(lambda: list(checkpoints(journal(transcript_path(chat.folder, chat.cli_session)))))
                rows.extend({"kind": "sessionCheckpoint", "id": f"{chat_id}:{key}", "fields": fields}
                            for key, fields in records)
            if "sessionUsage" in kinds:
                live = {}
                current = getattr(chat, "client", None)
                if current:
                    with contextlib.suppress(CLIError, TimeoutError):
                        live = await self._ask_limits(current)
                found = await asyncio.to_thread(lambda: list(claude_usage.usage_rows(
                    chat_id, journal(transcript_path(chat.folder, chat.cli_session)), live.get("session") or {})))
                rows.extend({"kind": "sessionUsage", "id": f"{chat_id}:{key}", "fields": fields} for key, fields in found)
        if "usageReport" in kinds:
            try:
                rows.extend({"kind": "usageReport", "id": key, "fields": fields} for key, fields in await self.usage_days.reports())
            except TimeoutError:
                unavailable.append({"source": "Usage", "reason": "Still counting…"})
        workspace = params.get("workspace")
        folder = self.section_folder(workspace) if workspace else None
        if kinds & {"profile", "agentSkill"}:
            catalog = self.section_catalog(folder)
            for kind, reader in (("profile", agent_definitions), ("agentSkill", skill_definitions)):
                if kind in kinds:
                    found = await asyncio.to_thread(lambda: list(reader(CONFIG_DIR, folder, catalog)))
                    rows.extend({"kind": kind, "id": f"{self.home_id}~{key}", "fields": fields} for key, fields in found)
        for kind in kinds & {"settingsScope", "hookScope"}:
            hooks = kind == "hookScope"
            runtime = {}
            current = self.section_client(folder)
            if current:
                with contextlib.suppress(CLIError, TimeoutError):
                    runtime = await (current.hooks_listing() if hooks else current.effective_settings())
            if hooks:
                rows.append({"kind": kind, "id": f"{self.home_id}~hooks",
                             "fields": await asyncio.to_thread(hook_scope, CONFIG_DIR, folder, runtime)})
            else:
                rows.extend(await asyncio.to_thread(lambda: [row for row, _ in self.section_settings(folder, runtime).rows()]))
        if "mcpServer" in kinds:
            observed = self.section_catalog(folder).get("mcp_servers", [])
            current = self.section_client(folder)
            if current:
                with contextlib.suppress(CLIError, TimeoutError):
                    observed = (await current.mcp_status()).get("mcpServers", observed)
            found = await asyncio.to_thread(lambda: list(mcp_servers(CONFIG_DIR, folder, observed or [])))
            rows.extend({"kind": "mcpServer", "id": key, "fields": fields} for key, fields in found)
        if "plugin" in kinds and self.cli:
            try:
                async with self.plugin_lock:
                    inventory, markets = await asyncio.gather(
                        cli_json(self.cli, folder or self.check_folder, "plugin", "list", "--json", "--available"),
                        cli_json(self.cli, folder or self.check_folder, "plugin", "marketplace", "list", "--json"),
                    )
                if isinstance(inventory, list):
                    inventory = {"installed": inventory}
                rows.extend({"kind": "plugin", "id": f"{self.home_id}~{key}", "fields": fields}
                            for key, fields in plugin_rows(inventory, markets))
            except (ValueError, OSError, TimeoutError, TypeError):
                unavailable.append({"source": "claude plugin list", "reason": "Plugins didn’t load"})
        if "automation" in kinds and folder is not None:
            found = await asyncio.to_thread(lambda: list(scheduled_tasks(folder)))
            rows.extend({"kind": "automation", "id": f"{workspace}:{key}",
                         "fields": {"workspace": workspace, **fields}} for key, fields in found)
        if "memorySource" in kinds and folder is not None:
            found = await asyncio.to_thread(lambda: list(memory_files(CONFIG_DIR, folder, self._project(folder))))
            rows.extend({"kind": "memorySource", "id": f"{self.home_id}~{path}", "fields": {
                "workspace": workspace, "path": str(path), "fileName": path.name,
                "origin": origin, "type": "memory", "parent": None}} for path, origin in found)
        if "gitStatus" in kinds and workspace:
            root = git_root(folder) if folder else None
            if root:
                entries = await asyncio.to_thread(changes, root)
                if entries is not None:
                    rows.append({"kind": "gitStatus", "id": workspace, "fields": {
                        "workspace": workspace, "branch": git_branch(root), "entries": entries}})
        return {"rows": rows, "unavailable": unavailable}

    def section_folder(self, workspace: str) -> Path | None:
        return next((chat.folder for chat in self._listed()
                     if not chat.check and f"{self.home_id}~{chat.folder}" == workspace), None)

    def section_catalog(self, folder: Path | None) -> dict:
        for chat in sorted(self._listed(), key=lambda item: item.last_active, reverse=True):
            if not chat.check and (folder is None or chat.folder == folder):
                catalog = ((self.host.states.get(chat.session) or {}).get("_meta") or {}).get("saint-elmo/catalog")
                if catalog:
                    return catalog
        return {}

    def section_client(self, folder: Path | None) -> ClaudeSDKClient | None:
        candidates = [chat for chat in self.chats.values()
                      if not chat.check and chat.client and (folder is None or chat.folder == folder)]
        latest = max(candidates, key=lambda chat: chat.last_active, default=None)
        return latest.client if latest else None

    def section_settings(self, folder: Path | None, runtime: dict | None = None) -> ClaudeSettings:
        # "Default" isn't a model to keep: a setting taken back to its default says the same.
        options = {"model": [{"value": model["value"], "label": model.get("displayName") or model["value"]}
                             for model in self.models if model["value"] != "default"],
                   "outputStyle": [{"value": style, "label": style[:1].upper() + style[1:]} for style in self.output_styles]}
        return ClaudeSettings(CONFIG_DIR, folder, MANAGED_SETTINGS, runtime=runtime, options=options)

    async def x_section_settings(self, conn: Conn, params: dict) -> dict:
        """The user's own change to a setting. An agent never reaches this (settings.claude.update is `userOnly`)."""
        place = (params.get("target") or "").removeprefix(f"{self.home_id}~").partition(":")[2]
        folder = self.section_folder(f"{self.home_id}~{place}") if place else None
        if place and folder is None:
            raise RpcError(INVALID_PARAMS, "Choose settings of a workspace that is open here.")
        runtime = {}
        current = self.section_client(folder)
        if current:
            with contextlib.suppress(CLIError, TimeoutError):
                runtime = await current.effective_settings()
        async with self.settings_lock:
            try:
                settings = await asyncio.to_thread(self.section_settings, folder, runtime)
                return await settings.update(params, self.cli, self.check_folder)
            except (ValueError, OSError, TimeoutError) as exc:
                raise RpcError(CONFLICT, app_reason(getattr(exc, "said", None), "Claude Code did not confirm the change."), {"status": 409}) from exc

    async def x_section_plugin(self, conn: Conn, params: dict) -> dict:
        args = params.get("arguments") or {}
        ident = (params.get("target") or "").removeprefix(f"{self.home_id}~installed:user:")
        enabled = args.get("enabled")
        if (not self.cli or params.get("operation") != "toggle" or set(args) != {"enabled"}
                or type(enabled) is not bool or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]*@[A-Za-z0-9][A-Za-z0-9._-]*", ident)
                or params.get("target") != f"{self.home_id}~installed:user:{ident}"):
            raise RpcError(INVALID_PARAMS, "Choose an installed user plugin.")
        said = None
        try:
            async with self.plugin_lock:
                async def installed():
                    rows = await cli_json(self.cli, self.check_folder, "plugin", "list", "--json")
                    return next((row for row in rows if row.get("id") == ident and row.get("scope") == "user"), None)

                before = await installed()
                if before is None:
                    raise RpcError(INVALID_PARAMS, "Claude Code does not list this installed user plugin.")
                if before.get("enabled") is not enabled:
                    await cli_json(self.cli, self.check_folder, "plugin", "enable" if enabled else "disable",
                                   "--scope", "user", "--json", ident)
                after = await installed()
                if after is not None and after.get("enabled") is enabled:
                    return {"saved": True, "enabled": enabled}
        except (ValueError, OSError, TimeoutError) as exc:
            said = getattr(exc, "said", None)
        raise RpcError(CONFLICT, app_reason(said, "Claude Code did not confirm the plugin state."))

    async def x_section_memory(self, conn: Conn, params: dict) -> dict:
        args = params.get("arguments") or {}
        folder = self.section_folder(args.get("workspace"))
        if params.get("operation") != "read" or folder is None or set(args) != {"workspace"}:
            raise RpcError(INVALID_PARAMS, "Choose a memory file in this workspace.")

        def read():
            for path, _ in memory_files(CONFIG_DIR, folder, self._project(folder)):
                if params.get("target") == f"{self.home_id}~{path}":
                    return read_text(path)
            return None

        text = await asyncio.to_thread(read)
        if text is None:
            raise RpcError(INVALID_PARAMS, "Claude Code could not read this memory file.")
        return {"entries": [{"role": "memory", "text": text}]}

    async def x_section_diff(self, conn: Conn, params: dict) -> dict:
        args = params.get("arguments") or {}
        name = args.get("filePath")
        folder = self.section_folder(params.get("target"))
        root = git_root(folder) if folder else None
        if params.get("operation") != "read" or not root or not isinstance(name, str) or not name or "\0" in name:
            raise RpcError(INVALID_PARAMS, "Choose a changed file in this workspace.")
        return await asyncio.to_thread(file_diff, root, name)

    def config_schema(self, shown: dict | None = None) -> dict:
        """``shown``: a chat's own values. One Claude Code doesn't list (an older model) is there under its own name."""
        def choices(key, values, labels):
            own = [value for value in [(shown or {}).get(key)] if value and value not in values]
            return {"enum": [*values, *own], "enumLabels": [*labels, *own], "chatMutable": True, "default": "default"}

        models = choices("model", [m["value"] for m in self.models], [m.get("displayName") or m["value"] for m in self.models])
        return {"type": "object", "properties": {
            "model": {"type": "string", "title": "Model", **models},
            "effort": {"type": "string", "title": "Effort", **choices("effort", EFFORTS, EFFORT_LABELS)},
            "permissions": {"type": "string", "title": "Permissions", "enum": PERMISSIONS,
                            "enumLabels": PERMISSION_LABELS, "chatMutable": True, "default": "default"},
        }}

    def model_value(self, model: str | None, chosen: str | None = None) -> str | None:
        """The row of Claude Code's own list a model is: Claude Code names the model it runs in full, its list by a short
        name. ``chosen``: the row the user took, where more than one is this model."""
        def bare(name):
            return (name or "").removesuffix("[1m]")

        if not model or any(m["value"] == model for m in self.models):
            return model
        rows = sorted((m for m in self.models if m["value"] != "default"), key=lambda m: m["value"] != chosen)
        for same in (lambda m: m.get("resolvedModel") == model,
                     lambda m: bare(model) in (bare(m.get("resolvedModel")), bare(m["value"]))):
            if row := next(filter(same, rows), None):
                return row["value"]
        return model

    @staticmethod
    def _shown(chat: Chat) -> dict:
        return {**chat.settings, **chat.said}

    def _show_settings(self, chat: Chat) -> None:
        if chat.chat in self.host.states:
            shown = self._shown(chat)
            self.host.settings_are(chat.chat, shown, self.config_schema(shown))

    def _claude_says(self, chat: Chat, model=None, effort=None, permissions=None) -> None:
        """What this chat runs on, in Claude Code's own words: the chat shows it. Something changed in the chat itself
        (``/model``, a plan the user said yes to) is also what its next process starts with."""
        if chat.check:
            return
        before = (dict(chat.settings), dict(chat.said))
        found = {"model": self.model_value(model, chat.settings.get("model"))}
        if chat.client_effort == chat.settings.get("effort"):  # else the process that says it is about to be replaced
            found["effort"] = effort
        for key, value in found.items():
            if not isinstance(value, str) or not value:
                continue
            if chat.ran.get(key, value) != value:
                chat.settings[key] = value
                if key == "effort":
                    chat.client_effort = value
            chat.ran[key] = chat.said[key] = value
        # "ask" is Fire's own, over Claude Code's default mode
        if permissions in PERMISSIONS and permissions != self._sdk_mode(chat.settings.get("permissions")):
            chat.settings["permissions"] = permissions
        if (chat.settings, chat.said) != before:
            self.save_hosted()
        self._show_settings(chat)

    async def _ask_settings(self, chat: Chat) -> None:
        """Ask the running Claude Code what the chat runs on. It answers by itself, without the model."""
        client, chosen = chat.client, dict(chat.settings)
        if client is None or chat.check:
            return
        with contextlib.suppress(CLIError, TimeoutError):
            applied = (await client.effective_settings() or {}).get("applied")
            if isinstance(applied, dict) and chat.client is client:  # a choice made meanwhile is newer than this answer
                self._claude_says(chat, **{key: applied.get(key) for key in ("model", "effort")
                                           if chosen.get(key) == chat.settings.get(key)})

    def root_state(self) -> dict:
        models = [{"id": m["value"], "provider": AGENT, "name": m.get("displayName") or m["value"]} for m in self.models]
        return {"agents": [{"provider": AGENT, "displayName": "Claude Code",
                            "description": "Anthropic's Claude Code, run by this bridge over its stream-json protocol",
                            "models": models, "_meta": {"saint-elmo/chatSettings": self.config_schema()}}],
                "activeSessions": 0}

    # ── startup ──────────────────────────────────────────────────────────────

    async def start(self) -> None:
        probe = Chat("models", "", self.check_folder, str(uuid.uuid4()),
                     {"model": CHEAPEST_MODEL, "effort": "low", "permissions": "ask"}, check=True)
        self.check_folder.mkdir(parents=True, exist_ok=True)
        with contextlib.suppress(Exception):  # what is wrong with the list, load_hosted meets too
            await self._keep_quiet_chats(await asyncio.to_thread(self._open_sessions))
        try:  # Claude Code's own model list, from a process of its own: no message, so no session, and it ends here
            client = await asyncio.wait_for(self.ensure_client(probe), 60)
            info = await client.get_server_info() or {}
            models = [m for m in info.get("models") or [] if m.get("value")]
            if models:
                self.models = models
            self.commands = info.get("commands") or []
            self.goes_back = await client.knows_rewind()
            self.output_styles = [style for style in info.get("available_output_styles") or [] if isinstance(style, str) and style]
            self.version = info.get("claude_code_version") or self.version
        except Exception as exc:
            raise RuntimeError("Claude Code could not initialize its local connection.") from exc
        finally:
            self._stop_client(probe)
        self.host.add_channel(ROOT, self.root_state())
        for chat in self.load_hosted():
            if not await self._made_unused(chat):
                self.add_chat(chat, later=True)
        self.save_hosted()
        self.host.spawn(self._read_own())
        self._external = self.host.spawn(self._follow_external())

    @staticmethod
    def _open_sessions() -> set[str]:
        """The sessions of the chats Fire has open, from its own list, before it is loaded. A chat saved without the time it
        was last used has it from its file's date: that is written down first, as the date may change now."""
        rows = json.loads(STATE_FILE.read_text())
        sessions, learned = set(), False
        for row in rows:
            folder = Path(row.get("folder") or "")
            if row.get("closed") or not row.get("sid") or not folder.is_dir():
                continue
            session = row.get("cliSession") or row["sid"]
            sessions.add(session)
            if not row.get("lastActive"):
                with contextlib.suppress(FileNotFoundError):
                    row["lastActive"] = int(transcript_path(folder, session, look=False).stat().st_mtime * 1000)
                    learned = True
        if learned:
            registry.write_private_json(STATE_FILE, rows)
        return sessions

    async def _keep_quiet_chats(self, sessions: set[str]) -> None:
        """Before Claude Code starts, which deletes what was quiet for a month. Whatever goes wrong here, it starts."""
        try:
            await asyncio.wait_for(self.disk.run("dates", quiet_chats.keep, CONFIG_DIR, MANAGED_SETTINGS, sessions), 5)
        except Exception as exc:  # noqa: BLE001
            logger.warning("the quiet chats' files keep their dates: %s", str(exc) or type(exc).__name__)
        self.dated_at = time.time()

    async def _read_own(self) -> None:
        """What was said in the chats Fire has here, from Claude Code's own transcripts: the last written first."""
        def written(chat):
            with contextlib.suppress(OSError):
                return transcript_path(chat.folder, chat.cli_session).stat().st_mtime
            return 0
        chats = [chat for chat in self.chats.values() if chat.chat in self.lists.unread]
        for _, chat in sorted(await asyncio.to_thread(lambda: [(-written(chat), chat) for chat in chats]), key=lambda one: one[0]):
            with contextlib.suppress(Exception):  # it is read again when it is opened
                await self._read_words(chat)

    async def _made_unused(self, chat: Chat) -> bool:
        """The chat an earlier version of Fire made by itself, and nobody used: no message, no name, not closed."""
        if chat.sid != TALK_CHAT or chat.title != TALK_TITLE or chat.has_history or chat.closed or chat.shared:
            return False
        looked = self.disk.run("transcript", lambda: transcript_path(chat.folder, chat.cli_session).exists())
        with contextlib.suppress(TimeoutError):
            return not await asyncio.wait_for(looked, 5)
        return False  # it can't tell: the chat stays

    # ── persistence of hosted chats (the bridge's own record; the transcripts are Claude Code's) ──────────────────

    def load_hosted(self) -> list[Chat]:
        try:
            rows = json.loads(STATE_FILE.read_text())
        except (OSError, json.JSONDecodeError):
            return []
        out = []
        # Once: chats saved while every chat was started on "default" whatever the user's settings said take the
        # user's own default instead (a choice made in the chat since is kept: it isn't "default")
        mark = STATE_FILE.parent / "permissions-own-settings"
        migrate = not mark.exists()
        if migrate:
            mark.write_text("chats saved with a forced 'default' took the user's own permission default\n")
        for row in rows:
            folder = Path(row.get("folder") or "")
            if not row.get("sid") or not folder.is_dir():
                continue
            if row.get("queue"):
                self.kept_queues[row["sid"]] = row["queue"]
            settings = {**{"model": "default", "effort": "default", "permissions": "default"}, **(row.get("settings") or {})}
            if migrate and settings["permissions"] == "default":
                settings["permissions"] = users_permission_default(folder)
            session = row.get("cliSession") or row["sid"]
            # its first answer may have been cut off as Fire closed: Claude Code's own file has the message
            said = transcript_path(folder, session, look=False)
            told = bool(row.get("hasHistory")) or said.exists()
            used = row.get("lastActive") or (told and said.exists() and int(said.stat().st_mtime * 1000))
            out.append(Chat(row["sid"], row.get("title") or "Claude Code chat", folder, session,
                            settings, dict(row.get("said") or {}), created_at=row.get("createdAt") or now_iso(), has_history=told,
                            closed=bool(row.get("closed")), shared=bool(row.get("shared")), last_active=used or now_ms()))
        return out

    def context_window(self, model: str | None) -> int | None:
        if self.windows is None:
            self.windows = registry.read_json(WINDOWS_FILE) or {}
        return self.windows.get(model)

    def _learn_window(self, model: str | None, size) -> None:
        if model and isinstance(size, int) and size > 0 and self.context_window(model) != size:
            self.windows[model] = size
            WINDOWS_FILE.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
            registry.write_private_json(WINDOWS_FILE, self.windows)

    def save_hosted(self, *, closing: bool = False) -> None:
        """``closing``: Fire closes, so what still waits in each chat's queue is kept too."""
        def waiting(chat):
            items = self.state(chat).get("queuedMessages") if closing and chat.chat in self.host.states else None
            return {"queue": [{**item, "kind": "queued"} for item in items]} if items else {}

        rows = [{"sid": c.sid, "title": c.title, "folder": str(c.folder), "cliSession": c.cli_session,
                 "settings": c.settings, "said": c.said, "createdAt": c.created_at, "lastActive": c.last_active, "hasHistory": c.has_history, "closed": c.closed,
                 **({"shared": True} if c.shared else {}), **waiting(c)}
                for c in self.chats.values() if not c.check]
        STATE_FILE.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
        registry.write_private_json(STATE_FILE, rows)  # type: ignore[arg-type]

    # ── the tree ─────────────────────────────────────────────────────────────

    def _project(self, folder: Path) -> Path:
        return git_root(folder) or folder

    def _resume_meta(self, chat: Chat | WindowChat) -> dict:
        fields = {}
        if branch := git_branch(git_root(chat.folder)):
            fields["sessionBranch"] = branch
        path = chat.reader.path if isinstance(chat, WindowChat) else transcript_path(chat.folder, chat.cli_session, look=False)
        with contextlib.suppress(OSError):
            size = path.stat().st_size
            fields["transcriptSize"] = (f"{size / (1024 ** 2):.1f}MB" if size >= 1024 ** 2
                                        else f"{size / 1024:.1f}KB" if size >= 1024 else f"{size}B")
        return fields

    def _commands(self, chat: Chat | WindowChat) -> list[dict]:
        """Claude Code's "/" commands in this chat: its own list once it ran here, before that the one Claude Code started with."""
        meta = (self.host.states.get(chat.session) or {}).get("_meta") or {}
        return (meta.get("saint-elmo/catalog") or {}).get("commands") or self.commands

    def _has_commands(self, chat: Chat | WindowChat) -> dict:
        return {"composerPrompts": True} if self._commands(chat) else {}

    def _observe_catalog(self, chat: Chat, payload: dict) -> None:
        observe_catalog(self.host, chat.session, payload)
        if chat.session in self.host.sessions:
            self.host.update_session(chat.session, {"_meta": {"saint-elmo/tree": self._summary(chat)["_meta"]["saint-elmo/tree"]}})

    def _summary(self, chat: Chat) -> dict:
        project = self._project(chat.folder)
        meta = {"saint-elmo/tree": {"workspace": str(chat.folder), "workspaceKind": "cwd", "background": False, "outcome": chat.outcome,
                                   "lastActiveAt": chat.last_active, "selectable": True, **self._has_commands(chat)},
                "saint-elmo/status": chat.status_word,
                "saint-elmo/resume": self._resume_meta(chat),
                "saint-elmo/agentRef": {"agent": AGENT, "id": chat.cli_session, "key": "session_id", "transport": "stream-json"}}
        return {"resource": chat.session, "provider": AGENT, "title": chat.title, "status": chat.status_bits,
                "createdAt": chat.created_at, "modifiedAt": iso(chat.last_active / 1000), "workingDirectories": [file_uri(chat.folder)],
                "project": {"uri": file_uri(project), "displayName": project.name}, "_meta": meta}

    def add_chat(self, chat: Chat, *, lifecycle: str = "ready", later: bool = False) -> None:
        """``later``: what was said in it is still to be read (``_read_words``)."""
        self.chats[chat.chat] = chat
        stamp = iso(chat.last_active / 1000)
        project = self._project(chat.folder)
        summary = {"resource": chat.chat, "title": chat.title, "status": chat.status_bits, "modifiedAt": stamp,
                   "interactivity": "full", "workingDirectories": [file_uri(chat.folder)]}
        state = {**summary, "turns": [], "config": {"schema": self.config_schema(self._shown(chat)), "values": self._shown(chat)},
                 "_meta": {"saint-elmo/queue": self._queue_meta(chat, [])}}
        if waiting := self.kept_queues.pop(chat.sid, None):  # Fire closed before they went: the user sends them on
            chat.paused = "cancelled"
            state.update(queuedMessages=waiting, _meta={"saint-elmo/queue": self._queue_meta(chat, waiting)})
        if later and chat.has_history and not chat.check:
            for channel in (chat.chat, chat.session):
                self.lists.unread[channel] = lambda: self._read_words(chat)
        self.host.add_channel(chat.chat, state)
        self.host.add_channel(chat.session, {
            "provider": AGENT, "title": chat.title, "status": chat.status_bits, "lifecycle": lifecycle,
            "activeClients": [], "chats": [summary], "defaultChat": chat.chat,
            "workingDirectories": [file_uri(chat.folder)],
            "project": {"uri": file_uri(project), "displayName": project.name}})
        self.host.add_session(self._summary(chat))
        if chat.closed:
            self.host.emit(chat.chat, {"type": "chat/isArchivedChanged", "isArchived": True})

    async def _read_words(self, chat: Chat) -> None:
        """A chat's history after a restart: from Claude Code's own transcript, through AHP's reducers."""
        async with chat.read_lock:
            if chat.chat not in self.lists.unread:
                return
            state = self.state(chat)

            def read():
                reader = TranscriptReader(transcript_path(chat.folder, chat.cli_session), describe_tool, self.context_window, PICTURES)
                actions = reader.read_new()
                if reader.turn is not None:  # the last turn: Claude Code ended it, or the bridge's own stop cut it off
                    actions += reader._end("complete" if reader.turn["pendingEnd"] else "cancelled")
                return reader, self._built(chat.chat, state, actions)
            reader, built = await asyncio.to_thread(read)
            if self.chats.get(chat.chat) is not chat:
                return
            chat.todo = reader.todo
            if chat.shared:
                reader.skip_own, chat.follower = True, reader
                if not reader.runs_own:
                    self._goes_on_as(chat, reader)
            if not chat.said:
                chat.said = self._runs(reader)
            self._show_settings(chat)
            shown = self.state(chat)
            self.host.states[chat.chat] = {**{key: value for key, value in built.items() if key != "queuedMessages"}, **{
                key: shown[key] for key in ("title", "config", "_meta", "queuedMessages") if key in shown}}
            if built["turns"]:
                chat.outcome = {"complete": "success", "cancelled": "cancelled", "error": "failure"}.get(built["turns"][-1].get("state"))
            for channel in (chat.chat, chat.session):
                self.lists.unread.pop(channel, None)
            self._sync_status(chat, used=False)
            self.host.update_session(chat.session, {"_meta": self._summary(chat)["_meta"]})

    @staticmethod
    def _without_cut(actions: list[dict]) -> list[dict]:
        """A transcript's actions without the turns the user went back from."""
        out, begins = [], {}
        for action in actions:
            if action["type"] == "chat/truncated":
                del out[begins.get(action["before"], len(out)):]
                continue
            if action["type"] == "chat/turnStarted":
                begins[action["turnId"]] = len(out)
            out.append(action)
        return out

    def _told(self, channel: str, action: dict) -> None:
        """One action of a followed transcript. Going back in Fire is in the chat already when the transcript says it."""
        if action["type"] == "chat/truncated":
            state = self.host.states[channel]
            turns = [*state["turns"], *([state["activeTurn"]] if state.get("activeTurn") else [])]
            at = next((n for n, turn in enumerate(turns) if turn["id"] == action["before"]), None)
            if at is None:
                return
            action = {"type": "chat/truncated", **({"turnId": turns[at - 1]["id"]} if at else {})}
        self.host.emit(channel, action)

    @staticmethod
    def _built(channel: str, state: dict, actions: list[dict], keep: int | None = None) -> dict:
        """A chat's state from a transcript: its actions through AHP's own reducers, the oldest turns left out (before
        reducing: a long session's whole history through the reducers takes seconds)."""
        actions = ClaudeCodeHome._without_cut(actions)
        if keep is not None:
            starts = [i for i, a in enumerate(actions) if a.get("type") == "chat/turnStarted"]
            if len(starts) > keep:
                actions = actions[starts[-keep]:]
        for action in actions:
            try:
                state = reduce_any(channel, state, action)
            except Exception:  # noqa: BLE001 - a line the reducers refuse is left out, not the chat
                logger.debug("a transcript action was refused by the reducers: %s", action.get("type"))
        if keep is not None and len(state.get("turns") or []) > keep:
            state = {**state, "turns": state["turns"][-keep:]}
        return state

    # ── the Claude app's own chats (its window), read-only ──────────────────

    def _read_lists(self) -> tuple[ChatList, ChatList, ChatList]:
        """The Claude app's and the terminals' own chats, from their plain files, the last written first and the archived ones
        after the others: neither has a list of them to ask for."""
        def metas():
            for folder in DESKTOP_SESSIONS.glob("*/*"):
                yield from listing(folder, lambda name: name.startswith("local_") and name.endswith(".json"))

        def pages(files, read):
            async def page(before):
                rows: list[Row] = []
                for _ in range(400):  # most files can be other programs' sessions: theirs to show
                    found, before = await files.page(before)
                    rows += await files.disk.run("read", lambda: [row for one in found if (row := read(*one)) is not None])
                    if before is None or len(rows) >= BATCH:
                        break
                return rows, before
            return page

        def chats(name, files, read, ending, **which) -> ChatList:
            async def one(key):
                found = await files.named(lambda name: name == key + ending)
                return await files.disk.run("one", read, *found) if found else None

            async def search(words, limit):
                return await files.having(words, read, lambda row: row.text, limit)

            return self.lists.add(ChatList(name, pages(files, read), self._show_windows, drop=self._drop_window, stays=self._stays,
                                           search=search, one=one, told=True, answer=120, **which))

        records = NewestFiles(metas)
        terminals = chats("Claude Code", NewestFiles(journals), self._terminal_row, ".jsonl")
        desktop = chats("the Claude app", records, lambda when, path: self._desktop_row(when, path, False), ".json")
        return terminals, desktop, chats("the Claude app's archive", records, lambda when, path: self._desktop_row(when, path, True),
                                         ".json", after=desktop)

    def _list_of(self, channel: str):
        key = channel.partition(":/")[2]
        return (self.desktop if key.startswith("local_") else self.terminals), key

    def _stays(self, key: str) -> bool:
        window = self.window.get(f"ahp-chat:/{key}")
        return window is None or window.status_word in ("working", "blocked") or self.host.in_use(window.chat, window.session)

    def _terminal_row(self, when: int, path: Path) -> Row | None:
        """Claude Code's terminal sessions (``claude`` run in a terminal: entrypoint ``cli`` in its transcript), shaped
        as the Claude app's records are. Other programs' SDK sessions (Orca's, scripts') are theirs to show."""
        meta = self._terminal_record(path, when / 1e9)
        if meta is None:
            return None
        first, spoken = meta.pop("first"), meta.pop("spoken")
        return self._window_row(when, path, {**meta, "lastActivityAt": when // 1_000_000})._replace(first=first, spoken=spoken)

    def _desktop_row(self, when: int, path: Path, archived: bool) -> Row | None:
        try:
            meta = json.loads(path.read_text())
        except (OSError, ValueError):
            return None
        if not isinstance(meta, dict) or bool(meta.get("isArchived")) != archived or not meta.get("sessionId") or not (
                meta.get("cliSessionId") or meta.get("lastAssistantCliSessionId")):
            return None
        return self._window_row(when, path, meta)

    @staticmethod
    def _window_row(when: int, path: Path, meta: dict) -> Row:
        return Row(meta["sessionId"], when, (path, meta), said=bool(meta.get("isArchived")), text=str(meta.get("title") or ""))

    @staticmethod
    def _terminal_record(path: Path, mtime: float) -> dict | None:
        try:
            with open(path, encoding="utf-8", errors="replace") as fh:
                for _, raw in zip(range(400), fh):
                    try:
                        entry = json.loads(raw)
                    except ValueError:
                        continue
                    if not isinstance(entry, dict) or entry.get("type") != "user" or entry.get("isSidechain"):
                        continue
                    if entry.get("entrypoint") != "cli" or not entry.get("cwd"):
                        return None
                    session = entry.get("sessionId") or path.stem
                    if not re.fullmatch(r"[A-Za-z0-9_.-]{1,160}", session):
                        return None
                    text = text_of((entry.get("message") or {}).get("content"))
                    while re.match(r"\s*<([\w-]+)[^>]*>.*?</\1>", text, flags=re.S):
                        text = re.sub(r"^\s*<([\w-]+)[^>]*>.*?</\1>", "", text, count=1, flags=re.S)
                    # its title: Claude Code's own (the last ai-title or custom-title line), else the first prompt
                    title, may_be_a_run, said = None, helper_chats.may_be_a_run(text), ["user"]
                    for line in fh:
                        if may_be_a_run and len(said) <= helper_chats.RUN_MESSAGES:
                            with contextlib.suppress(ValueError, AttributeError):
                                row = json.loads(line)
                                if row.get("type") in ("user", "assistant") and not row.get("isMeta") and text_of(
                                        (row.get("message") or {}).get("content")).strip():
                                    said.append(row["type"])
                        if '"ai-title"' in line or '"custom-title"' in line:
                            with contextlib.suppress(ValueError, AttributeError):
                                row = json.loads(line)
                                title = row.get("customTitle") or row.get("aiTitle") or title
                    first = next((ln.strip() for ln in text.splitlines() if ln.strip()), "")
                    return {"sessionId": session, "cliSessionId": session, "cwd": entry["cwd"], "terminal": True,
                            "title": (title or first or "Claude Code in a terminal")[:80],
                            "createdAt": int(epoch(entry.get("timestamp")) * 1000), "first": text.strip()[:60],
                            "spoken": (said.count("user"), len(said))}
        except OSError:
            return None
        return None

    @staticmethod
    def _app_idle(meta: dict) -> bool | None:
        edge, frame = meta.get("lastTurnEdgeAt"), meta.get("latestUserFrameAt")
        if isinstance(edge, (int, float)) and isinstance(frame, (int, float)):
            return edge >= frame
        return None

    @staticmethod
    def _idle_hint(w: WindowChat) -> bool | None:
        """Whether the Claude app says the chat is idle; for a chat it keeps no turn marks for, a transcript quiet for an
        hour is taken as idle."""
        if w.app_idle is not None:
            return w.app_idle
        return bool(w.reader.last_entry_at) and time.time() - w.reader.last_entry_at > 3600

    @staticmethod
    def _waiting_input(meta_file: Path, w: WindowChat) -> bool:
        folder = meta_file.parent / "waiting-input"
        try:
            names = [p.name for p in folder.iterdir()]
        except OSError:
            return False
        return any(w.sid in n or w.cli_session in n for n in names)

    def _window_settings(self, meta: dict) -> dict:
        return {k: v for k, v in {"model": meta.get("model"), "effort": meta.get("effort"),
                                  "permissions": meta.get("permissionMode")}.items() if isinstance(v, str)}

    @staticmethod
    def _window_schema() -> dict:
        return {"type": "object", "properties": {
            "model": {"type": "string", "title": "Model", "chatMutable": False},
            "effort": {"type": "string", "title": "Effort", "chatMutable": False},
            "permissions": {"type": "string", "title": "Permissions", "chatMutable": False}}}

    async def _show_windows(self, found: list[tuple[Path, dict]]) -> None:
        """Some of the Claude app's or the terminals' chats: new ones shown, renames and archiving followed. A long session's
        history takes seconds to read: off the bridge's loop, each shown as it is ready."""
        hosted = {c.cli_session for c in self.chats.values()}
        for path, meta in found:
            sid, cli = meta["sessionId"], meta.get("cliSessionId") or meta.get("lastAssistantCliSessionId")
            window = self.window.get(f"ahp-chat:/{sid}")
            if cli in hosted:
                self._drop_window(sid)  # it goes on here now: that is its row
                continue
            if window is not None:
                self._update_window(window, meta)
                continue
            try:
                built = await asyncio.to_thread(self._prepare_window, path, meta)
                if built[0].chat not in self.window and built[0].chat not in self.chats:
                    self._install_window(*built)
            except Exception:  # noqa: BLE001
                logger.exception("could not show the session %s", sid)

    def _update_window(self, w: WindowChat, meta: dict) -> None:
        w.app_idle = self._app_idle(meta)
        title = meta.get("title") or w.title
        if title != w.title:
            w.title = title
            self.host.emit(w.session, {"type": "session/titleChanged", "title": title})
            self.host.emit(w.session, {"type": "session/chatUpdated", "chat": w.chat, "changes": {"title": title}})
            self.host.update_session(w.session, {"title": title})
        archived = bool(meta.get("isArchived"))
        if archived != w.archived:
            w.archived = archived
            self.host.emit(w.chat, {"type": "chat/isArchivedChanged", "isArchived": archived})
            self._sync_window(w, force=True)
        settings = self._window_settings(meta)
        if settings and settings != w.settings:
            w.settings = settings
            self._show_window_settings(w)

    def _drop_window(self, sid: str) -> None:
        w = self.window.pop(f"ahp-chat:/{sid}", None)
        if w is None:
            return
        self._arm_quiet(w.chat)
        self.host.remove_channel(w.chat)
        self.host.remove_channel(w.session)
        self.host.remove_session(w.session)

    def _prepare_window(self, path: Path, meta: dict):
        sid = meta["sessionId"]
        cli = meta.get("cliSessionId") or meta.get("lastAssistantCliSessionId")
        folder = Path(meta.get("cwd") or meta.get("originCwd") or str(Path.home()))
        created = (meta.get("createdAt") or now_ms()) / 1000
        w = WindowChat(sid, meta.get("title") or "Claude chat", folder, cli, self._window_settings(meta), path,
                       TranscriptReader(path if path.suffix == ".jsonl" else transcript_path(folder, cli), describe_tool, self.context_window, PICTURES),
                       iso(created),
                       archived=bool(meta.get("isArchived")), app_idle=self._app_idle(meta),
                       last_active=int(meta.get("lastActivityAt") or now_ms()))
        project = self._project(folder)
        modified = iso((meta.get("lastActivityAt") or now_ms()) / 1000)
        # the same chat here: followed from Claude Code's transcript, and the first write continues that session
        summary = {"resource": w.chat, "title": w.title, "status": IDLE, "modifiedAt": modified,
                   "interactivity": "full", "workingDirectories": [file_uri(folder)]}
        actions = w.reader.read_new()
        settings, w.runs = self._adopted_settings(w), dict(w.reader.runs)
        state = {**summary, "turns": [], "config": {"schema": self.config_schema(settings), "values": settings}}
        actions += w.reader.settle(app_idle=self._idle_hint(w), quiet_s=0)
        state = self._built(w.chat, state, actions, READ_ONLY_TURNS)
        if archived := w.archived:
            state = reduce_any(w.chat, state, {"type": "chat/isArchivedChanged", "isArchived": archived})
        return w, state, summary

    def _install_window(self, w: WindowChat, state: dict, summary: dict) -> None:
        folder, project = w.folder, self._project(w.folder)
        self.window[w.chat] = w
        self.host.add_channel(w.chat, state)
        w.status_word, w.status_bits = self._window_status(w)
        summary["status"] = w.status_bits
        self.host.add_channel(w.session, {
            "provider": AGENT, "title": w.title, "status": w.status_bits, "lifecycle": "ready", "activeClients": [],
            "chats": [summary], "defaultChat": w.chat, "workingDirectories": [file_uri(folder)],
            "project": {"uri": file_uri(project), "displayName": project.name}})
        self.host.add_session(self._window_summary(w))
        self._follow_window(w)

    def _adopted_settings(self, w: WindowChat) -> dict:
        """A followed chat's settings as this bridge runs them: the session's own, from the Claude app's record of it or
        else its transcript, and the user's own defaults for what neither says. A permission mode this bridge doesn't
        offer isn't taken over."""
        own = {**w.reader.runs, **w.settings}
        users = users_defaults(w.folder)
        mode = next((said for said in (own.get("permissions"), users.get("permissions")) if said in PERMISSIONS), "default")
        return {"model": self.model_value(own.get("model") or users.get("model")) or "default",
                "effort": own.get("effort") or users.get("effort") or "default", "permissions": mode}

    def _show_window_settings(self, w: WindowChat) -> None:
        w.runs, shown = dict(w.reader.runs), self._adopted_settings(w)
        self.host.settings_are(w.chat, shown, self.config_schema(shown))

    def _runs(self, reader: TranscriptReader) -> dict:
        """The model and effort of a transcript's last answer."""
        found = {"model": self.model_value(reader.runs.get("model")), "effort": reader.runs.get("effort")}
        return {key: value for key, value in found.items() if value}

    def _goes_on_as(self, chat: Chat, reader: TranscriptReader) -> None:
        """The other program went on with a shared chat: it runs on what that chose. Its permissions stay what they are here."""
        if found := {key: value for key, value in self._runs(reader).items() if self._shown(chat).get(key) != value}:
            chat.settings.update(found)
            for key in found:
                chat.said.pop(key, None)
            self.save_hosted()
            self._show_settings(chat)

    def _adopt(self, w: WindowChat) -> Chat:
        """The other program's session, continued here: the same session (``--resume``), its channel
        and turns as they are, its transcript still followed for what the other program writes."""
        chat = Chat(w.sid, w.title, w.folder, w.cli_session, self._adopted_settings(w), created_at=w.created_at,
                    has_history=True, closed=w.archived, shared=True)
        w.reader.skip_own, chat.follower, chat.todo = True, w.reader, w.reader.todo
        chat.last_active, chat.status_word, chat.status_bits = w.last_active, w.status_word, w.status_bits
        self.window.pop(w.chat, None)
        self.chats[chat.chat] = chat
        state = self.host.states[w.chat]
        state["config"] = {"schema": self.config_schema(chat.settings), "values": dict(chat.settings)}
        state["_meta"] = {**(state.get("_meta") or {}), "saint-elmo/queue": self._queue_meta(chat, [])}
        self.host.update_session(chat.session, self._summary(chat))
        self.save_hosted()
        logger.info("continuing the other program's session %s here", w.cli_session)
        return chat

    def _follow_shared(self, chat: Chat) -> None:
        """What the other program wrote in a shared session, live; held while Fire's own turn runs."""
        if chat.follower is None or chat.turn is not None or chat.outstanding:
            return
        actions = chat.follower.read_new() + chat.follower.settle()
        for action in actions:
            try:
                self._told(chat.chat, action)
            except Exception:  # noqa: BLE001
                logger.debug("a live transcript action was refused: %s", action.get("type"))
        if actions:
            self._goes_on_as(chat, chat.follower)
            chat.foreign_seen = True
            chat.last_active = now_ms()
            self._sync_status(chat)
            if not chat.follower.working:
                self._consume_queue(chat)
        self._arm_quiet(chat.chat, chat.follower.settle_at(), lambda: self._follow_shared(chat))

    def _window_status(self, w: WindowChat) -> tuple[str, int]:
        state = self.host.states[w.chat]
        if w.reader.working or state.get("activeTurn"):
            if self._waiting_input(w.meta_file, w):
                return "blocked", INPUT_NEEDED
            return "working", IN_PROGRESS
        turns = state.get("turns") or []
        if not turns:
            return "idle", IDLE
        last = turns[-1].get("state")
        return ("failed", ERROR) if last == "error" else ("done", IDLE)

    def _window_summary(self, w: WindowChat) -> dict:
        project = self._project(w.folder)
        state = self.host.states[w.chat]
        turns = state.get("turns") or []
        outcome = {"complete": "success", "cancelled": "cancelled", "error": "failure"}.get(
            turns[-1].get("state") if turns else None)
        bits = w.status_bits | (64 if w.archived else 0)
        return {"resource": w.session, "provider": AGENT, "title": w.title, "status": bits, "createdAt": w.created_at,
                "modifiedAt": iso(w.last_active / 1000), "workingDirectories": [file_uri(w.folder)],
                "project": {"uri": file_uri(project), "displayName": project.name},
                "_meta": {"saint-elmo/tree": {"workspace": str(w.folder), "workspaceKind": "cwd", "background": False, "outcome": outcome,
                                             "lastActiveAt": w.last_active, "selectable": True, **self._has_commands(w)},
                          "saint-elmo/status": w.status_word,
                          "saint-elmo/resume": self._resume_meta(w),
                          "saint-elmo/agentRef": {"agent": AGENT, "id": w.cli_session, "key": "session_id", "transport": "stream-json"}}}

    def _sync_window(self, w: WindowChat, *, force: bool = False, touched: bool = False) -> None:
        word, bits = self._window_status(w)
        changed = word != w.status_word or bits != w.status_bits
        stale = touched and time.monotonic() - getattr(w, "_pushed", 0.0) > 5.0
        if not (force or changed or stale):
            return
        w._pushed = time.monotonic()  # type: ignore[attr-defined]
        if changed:
            w.status_word, w.status_bits = word, bits
            self.host.emit(w.session, {"type": "session/chatUpdated", "chat": w.chat, "changes": {"status": bits}})
        summary = self._window_summary(w)
        self.host.update_session(w.session, {"status": summary["status"], "modifiedAt": summary["modifiedAt"],
                                             "_meta": summary["_meta"]})

    def _arm_quiet(self, channel, deadline=None, callback=None) -> None:
        if old := self._quiet_deadlines.pop(channel, None):
            old.cancel()
        if deadline is not None:
            self._quiet_deadlines[channel] = asyncio.get_running_loop().call_later(
                max(0.01, deadline - time.time()), callback)

    def _follow_window(self, window: WindowChat) -> None:
        if self.window.get(window.chat) is not window:
            return
        reader = window.reader
        actions = reader.read_new() + reader.settle(app_idle=self._idle_hint(window))
        for action in actions:
            try:
                self._told(window.chat, action)
            except Exception:  # noqa: BLE001
                logger.debug("a live transcript action was refused: %s", action.get("type"))
        if actions:
            window.last_active = now_ms()
        if reader.runs != window.runs:
            self._show_window_settings(window)
        self._sync_window(window, touched=bool(actions))
        idle_at = time.time() if window.app_idle else (
            reader.last_entry_at + 3600 if window.app_idle is None and reader.last_entry_at else None)
        self._arm_quiet(window.chat, reader.settle_at(idle_at), lambda: self._follow_window(window))

    def _publish_app(self, reachable: bool) -> None:
        if reachable == self.app_reachable:
            return
        was, self.app_reachable = self.app_reachable, reachable
        if was is not None or not reachable:
            self.host.notify("x-saint-elmo/homeState", self._app_state(reachable))

    @staticmethod
    def _app_state(reachable):
        return {"channel": ROOT, "reachable": reachable, "text": (
            "The Claude app is running again: its chats are followed live." if reachable else
            "The Claude app isn't running: its own chats are shown as they were, and follow again when it opens. "
            "The chats Fire runs through Claude Code keep working.")}

    def _on_connected(self, conn):
        if self.app_reachable is False:
            conn.send({"jsonrpc": "2.0", "method": "x-saint-elmo/homeState", "params": self._app_state(False)})

    async def _follow_app(self) -> None:
        """Whether the Claude app (its own chats' writer) runs, looked at every APP_CHECK_S."""
        from fire_engine.machine_readings import app_running
        while True:
            with contextlib.suppress(Exception):
                self._publish_app(await app_running("Claude", {"claude-desktop", "claude.exe", "claude-desktop.exe"}))
            await asyncio.sleep(APP_CHECK_S)

    async def _follow_external(self) -> None:
        async with asyncio.TaskGroup() as tasks:
            tasks.create_task(self._follow_app())
            tasks.create_task(self._follow_files(terminal=True))
            tasks.create_task(self._follow_files(terminal=False))
            for chats in (self.terminals, self.desktop, self.archived):
                tasks.create_task(chats.follow())

    async def _follow_files(self, *, terminal: bool) -> None:
        root = CONFIG_DIR / "projects" if terminal else DESKTOP_SESSIONS

        def relevant(path):
            parts = path.relative_to(root).parts
            if terminal:
                return len(parts) == 1 or (len(parts) == 2 and path.suffix == ".jsonl")
            return len(parts) <= 2 or (path.match("local_*.json") or "waiting-input" in parts)

        async with contextlib.aclosing(store_changes(root, accept=relevant)) as changes:
            async for paths in changes:
                try:
                    await self._refresh_external(root, paths, terminal)
                except Exception:  # noqa: BLE001 - the next changed file or a new snapshot can repair it
                    logger.exception("following the Claude app's chats failed once")

    async def _refresh_external(self, root, paths, terminal):
        # A group folder can be renamed atomically, without individual file events.
        if paths is not None and any(len(path.relative_to(root).parts) <= (1 if terminal else 2)
                                     and path.suffix not in (".json", ".jsonl") for path in paths):
            paths = None
        if paths is not None and len(paths) > ROOM:
            paths = None  # so many at once: the newest are read again, not each of them
        if paths is None:
            for chats in (self.terminals,) if terminal else (self.desktop, self.archived):
                chats.changed()
        else:
            written = [path for path in sorted(paths) if terminal or path.match("local_*.json")]

            def read(row):
                found = []
                for path in written:
                    with contextlib.suppress(OSError):
                        found.append(row(path.stat().st_mtime_ns, path))
                return [one for one in found if one is not None]
            if terminal:
                await self.terminals.came(self.disk.run("changed", read, self._terminal_row))
            else:
                await self.desktop.came(self.disk.run("changed", read, lambda when, path: self._desktop_row(when, path, False)))
                await self.archived.came(self.disk.run("changed", read, lambda when, path: self._desktop_row(when, path, True)))
        shown = [w for w in self.window.values() if (w.meta_file.suffix == ".jsonl") == terminal and (paths is None or w.meta_file in paths)]
        for window in await self.disk.run("gone", lambda: [w for w in shown if not w.meta_file.is_file()]):
            for chats in (self.terminals, self.desktop, self.archived):
                chats.forget(window.sid)
            self._drop_window(window.sid)
        for window in list(self.window.values()):
            if paths is None or window.reader.path in paths or window.meta_file in paths or any(
                    path.is_relative_to(window.meta_file.parent / "waiting-input") for path in paths):
                self._follow_window(window)
        if terminal:
            for chat in self.chats.values():
                if chat.follower is not None and (paths is None or chat.follower.path in paths):
                    self._follow_shared(chat)

    def remove_chat(self, chat: Chat) -> None:
        self._arm_quiet(chat.chat)
        self._stop_client(chat)
        self.chats.pop(chat.chat, None)
        self.host.remove_channel(chat.chat)
        self.host.remove_channel(chat.session)
        self.host.remove_session(chat.session)

    def snapshot_view(self, conn: Conn, channel: str, state: dict, params: dict) -> dict:
        view = params.get("view") if isinstance(params.get("view"), dict) else {}
        keep = view.get("turns")
        if channel.startswith("ahp-chat:") and isinstance(keep, int) and len(state.get("turns") or []) > keep:
            turns = state["turns"]
            return {**state, "turns": turns[len(turns) - keep:] if keep else [],
                    "turnsNextCursor": f"before:{len(turns) - keep}"}
        return state

    def state(self, chat: Chat) -> dict:
        return self.host.states[chat.chat]

    def _sync_status(self, chat: Chat, *, used: bool = True) -> None:
        """``used``: something happened in the chat; not when an old one is only read again."""
        state = self.state(chat)
        bits = state["status"]
        word = {INPUT_NEEDED: "blocked", IN_PROGRESS: "working", ERROR: "failed"}.get(bits & ACTIVITY)
        if word is None:
            word = "waiting" if state.get("backgroundWork") else ("done" if state.get("turns") else "idle")
        if bits == chat.status_bits and word == chat.status_word:
            return
        chat.status_bits, chat.status_word = bits, word
        if used:
            chat.last_active = now_ms()
        self.host.emit(chat.session, {"type": "session/chatUpdated", "chat": chat.chat, "changes": {"status": bits}})
        self.host.update_session(chat.session, {
            "status": bits, "modifiedAt": state["modifiedAt"],
            "_meta": {"saint-elmo/status": word, "saint-elmo/tree": self._summary(chat)["_meta"]["saint-elmo/tree"]}})

    def _retitle(self, chat: Chat, text: str) -> None:
        title = first_words(text) or "Claude Code chat"
        chat.title = title
        self.host.emit(chat.session, {"type": "session/titleChanged", "title": title})
        self.host.emit(chat.session, {"type": "session/chatUpdated", "chat": chat.chat, "changes": {"title": title}})
        self.host.update_session(chat.session, {"title": title})
        self.save_hosted()

    # ── Fire's actions ──────────────────────────────────────────────────

    async def on_dispatch(self, conn: Conn, channel: str, action: dict, client_seq) -> None:
        chat = self.chats.get(channel)
        kind = action.get("type")
        window = self.window.get(channel.replace("ahp-session:/", "ahp-chat:/", 1))
        if window is not None:  # the Claude app's or a terminal's own chat: the same chat; a write continues it here
            if kind == "chat/isReadChanged" and channel == window.chat:
                return self.host.accept(conn, channel, action, client_seq)
            self._adopt(window)
            return await self.on_dispatch(conn, channel, action, client_seq)
        if channel.startswith("ahp-session:/"):
            hosted = self.chats.get(channel.replace("ahp-session:/", "ahp-chat:/", 1))
            if hosted is not None and kind == "session/titleChanged" and isinstance(action.get("title"), str):
                title = action["title"]
                if not title.strip():
                    return self.host.reject(conn, channel, action, client_seq, "A chat needs a title.")
                self.host.accept(conn, channel, action, client_seq)
                hosted.title = title
                self.host.emit(hosted.session, {"type": "session/chatUpdated", "chat": hosted.chat,
                                                "changes": {"title": title}})
                self.host.update_session(hosted.session, {"title": title})
                if not hosted.check:
                    self.save_hosted()
                return
            return self.host.reject(conn, channel, action, client_seq, f"{kind} is not taken on a session channel.")
        if chat is None:
            return self.host.reject(conn, channel, action, client_seq, f"{kind} is not taken on this channel.")
        state = self.state(chat)
        active = state.get("activeTurn")
        reject = lambda reason: self.host.reject(conn, channel, action, client_seq, reason)  # noqa: E731
        if chat.closed and kind not in ("chat/isReadChanged", "chat/isArchivedChanged"):
            return reject("This chat is closed; reopen it first.")
        if kind == "chat/turnStarted":
            if active:
                return reject("A turn is already running; queue the message instead.")
            if not isinstance(action.get("message"), dict):
                return reject("A turn needs a message.")
            self.host.accept(conn, channel, action, client_seq)
            chat.paused = None
            self._publish_queue(chat)
            self._start_turn(chat, action["turnId"], action["message"])
        elif kind == "chat/turnCancelled":
            if not active or active["id"] != action.get("turnId"):
                return reject("No running turn.")
            self.host.accept(conn, channel, action, client_seq)
            self._cancelled(chat)
            if self.state(chat).get("queuedMessages"):
                chat.paused = "cancelled"
            self._publish_queue(chat)
            self._sync_status(chat)
        elif kind == "chat/truncated":
            async with chat.send_lock:
                if reason := await self._go_back(chat, action):
                    return reject(reason)
                self.host.accept(conn, channel, action, client_seq)
            self._sync_status(chat)
        elif kind == "chat/pendingMessageSet":
            if action.get("kind") not in ("queued", "steering") or not isinstance(action.get("message"), dict):
                return reject("A pending message is queued or steering, with a message.")
            steers = action["kind"] == "steering" and active and chat.turn is not None
            card = next((m for m in state.get("queuedMessages") or [] if m["id"] == action["id"]), None)
            if active and chat.turn is not None and action["id"] in [ident for ident, _ in chat.turn.steered.values()]:
                return reject("No such waiting message.")  # Claude Code has it already
            if steers:
                action = {**action, "_meta": {"saint-elmo/userItemId": f"{active['id']}:{steered_id(action['id'])}"}}
            self.host.accept(conn, channel, action, client_seq)
            if steers:
                if card is not None:  # its card stays in sight until Claude Code has read it
                    self._emit(chat, {**card, "type": "chat/pendingMessageSet", "kind": "queued"})
                self._steer(chat, action["id"], action["message"])
            self._publish_queue(chat)
            if not self.state(chat).get("activeTurn"):
                self._consume_queue(chat)
        elif kind == "chat/pendingMessageRemoved":
            items = state.get("queuedMessages") or []
            if not any(m["id"] == action.get("id") and m.get("kind", "queued") == action.get("kind") for m in items):
                return reject("No such waiting message.")
            self.host.accept(conn, channel, action, client_seq)
            self._publish_queue(chat)
        elif kind == "chat/queuedMessagesReordered":
            self.host.accept(conn, channel, action, client_seq)
            self._publish_queue(chat)
        elif kind == "chat/toolCallConfirmed":
            waiter = chat.waiters.get(action.get("toolCallId"))
            if waiter is None or waiter.done():
                return reject("That tool call isn't waiting for an answer.")
            self.host.accept(conn, channel, action, client_seq)
            waiter.set_result(action)
            self._sync_status(chat)
        elif kind in ("chat/inputAnswerChanged", "chat/inputCompleted"):
            waiter = chat.waiters.get(action.get("requestId"))
            if waiter is None or waiter.done():
                return reject("No question with that id is waiting.")
            self.host.accept(conn, channel, action, client_seq)
            if kind == "chat/inputCompleted":
                waiter.set_result(action)
                self._sync_status(chat)
        elif kind == "chat/configChanged":
            props = self.config_schema(self._shown(chat))["properties"]
            config = action.get("config") or {}
            for key, value in config.items():
                prop = props.get(key)
                if prop is None or not prop.get("chatMutable"):
                    return reject(f"{key} is not a setting this chat can change.")
                if value not in prop["enum"]:
                    return reject(f"{value!r} is not one of Claude Code's {key} values.")
            self.host.accept(conn, channel, action, client_seq)
            await self._apply_settings(chat, config)
        elif kind in ("chat/isReadChanged", "chat/isArchivedChanged"):
            self.host.accept(conn, channel, action, client_seq)
        else:
            reject(f"{kind} is not taken by the Claude Code bridge.")

    async def _apply_settings(self, chat: Chat, config: dict) -> None:
        changed = {k: v for k, v in config.items() if self._shown(chat).get(k) != v or chat.settings.get(k) != v}
        chat.settings.update(config)
        if not changed:
            return
        for key in changed:  # the user's word now, until Claude Code says what it made of it
            chat.said.pop(key, None)
            chat.ran.pop(key, None)
        if not chat.check:
            self.save_hosted()
        client = chat.client
        if client is None:
            return  # the next start uses the new settings
        telling = self._tell_client(chat, client, changed)
        if chat.turn is None and not chat.outstanding:
            await telling
        else:  # Claude Code looks a model up first; what the reply asks meanwhile is answered
            self.host.spawn(telling)

    async def _tell_client(self, chat: Chat, client: ClaudeSDKClient, changed: dict) -> None:
        try:
            if "model" in changed:
                await client.set_model(None if changed["model"] == "default" else changed["model"])
            if "permissions" in changed:
                await client.set_permission_mode(self._sdk_mode(changed["permissions"]))
            if "model" in changed:
                await self._ask_settings(chat)
        except Exception:  # noqa: BLE001
            logger.exception("changing a setting in Claude Code failed; it applies at the next start")
            if chat.turn is None and not chat.outstanding:
                self._stop_client(chat)
            else:  # the reply goes on; the fresh start comes before the next message (ensure_client)
                chat.client_effort = START_AFRESH
        # effort takes a fresh start of the chat's process; it happens before the next turn (ensure_client)

    def _mode_is(self, chat: Chat, mode: str) -> None:
        """Claude Code says its permission mode, also when it changed it itself: an approved plan ends its plan mode."""
        if mode == self._sdk_mode(chat.settings.get("permissions") or "default") or \
                mode not in self.config_schema()["properties"]["permissions"]["enum"]:
            return
        chat.settings["permissions"] = mode
        self.host.emit(chat.chat, {"type": "chat/configChanged", "config": {"permissions": mode}})
        if not chat.check:
            self.save_hosted()

    @staticmethod
    def _sdk_mode(value: str) -> str:
        return "default" if value == "ask" else value

    # ── Claude Code's process for a chat ─────────────────────────────────────

    def _options(self, chat: Chat) -> ClaudeAgentOptions:
        settings = chat.settings

        async def can_use_tool(name, tool_input, ctx):
            return await self._permission(chat, name, tool_input, ctx)

        async def on_elicitation(request):
            return await self._server_asks(chat, request)

        async def ask_every_command(input_data, tool_use_id, context):
            if chat.settings.get("permissions") == "ask":
                return {"hookSpecificOutput": {"hookEventName": "PreToolUse", "permissionDecision": "ask",
                                               "permissionDecisionReason": "This chat asks before every command."}}
            return {}

        effort = settings.get("effort")
        model = settings.get("model")
        resume = chat.has_history or transcript_path(chat.folder, chat.cli_session, look=False).exists()
        options = ClaudeAgentOptions(
            cwd=str(chat.folder), cli_path=self.cli, model=None if model in (None, "default") else model,
            permission_mode=self._sdk_mode(settings.get("permissions") or "default"),
            resume=chat.cli_session if resume else None, session_id=None if resume else chat.cli_session,
            include_partial_messages=True, can_use_tool=can_use_tool, on_elicitation=on_elicitation,
            hooks={"PreToolUse": [HookMatcher(matcher="Bash", hooks=[ask_every_command])]},
            # the process that only reads the models runs bare; chats your user starts load their own Claude Code settings, like any chat
            setting_sources=[] if chat.check else ["user", "project", "local"],
            effort=None if effort in (None, "default") else effort,
            stderr=lambda line: logger.debug("claude[%s]: %s", chat.sid[:8], line[:300]),
            client_app=f"fire-bridge/{BRIDGE_VERSION}",
            add_dirs=[str(GUIDES)] if not chat.check and GUIDES.is_dir() else [],
            # Fire's window as this chat's own tools, allowed without a prompt (fire_engine/window_mcp.py); this session
            # only, the user's own Claude Code settings untouched.
            extra_args=[] if chat.check else window_mcp.claude_args(chat=f"{HOME_ID}~{chat.sid}"),
        )
        return options

    async def ensure_client(self, chat: Chat) -> ClaudeSDKClient:
        if chat.client is not None and chat.client_effort != chat.settings.get("effort") and not chat.outstanding:
            await self._restart_client(chat)
        if chat.runner is not None and not chat.runner.done() and chat.stop_event is not None and chat.stop_event.is_set():
            await asyncio.wait({chat.runner}, timeout=15)
        if chat.runner is not None and not chat.runner.done() and chat.ready is not None:
            return await asyncio.shield(chat.ready)
        loop = asyncio.get_running_loop()
        chat.ready = loop.create_future()
        chat.stop_event = asyncio.Event()
        chat.client_effort, chat.ran = chat.settings.get("effort"), {}
        chat.runner = self.host.spawn(self._runner(chat, self._options(chat), chat.ready, chat.stop_event))
        return await asyncio.shield(chat.ready)

    async def _restart_client(self, chat: Chat) -> None:
        runner = chat.runner
        self._stop_client(chat)
        if runner is not None:
            with contextlib.suppress(BaseException):
                await asyncio.wait_for(asyncio.shield(runner), 15)

    def _stop_client(self, chat: Chat) -> None:
        if chat.idle_timer is not None:
            chat.idle_timer.cancel()
            chat.idle_timer = None
        if chat.stop_event is not None:
            chat.stop_event.set()

    async def _runner(self, chat: Chat, options: ClaudeAgentOptions, ready: asyncio.Future,
                      stop: asyncio.Event) -> None:
        client = ClaudeSDKClient(options)
        reader = None
        try:
            if self.dated_at is None or abs(time.time() - self.dated_at) > DATES_EVERY_S:
                await self._keep_quiet_chats({c.cli_session for c in self.chats.values() if not c.closed and not c.check})
            await client.connect()
            chat.client = client
            self._observe_catalog(chat, await client.get_server_info() or {})
            ready.set_result(client)
            logger.info("Claude Code started for chat %s", chat.sid)
            self.host.spawn(self._ask_settings(chat))

            async def read():
                async for message in client.receive_messages():
                    try:
                        self._on_message(chat, message)
                    except Exception:  # noqa: BLE001 - one odd message never takes the chat down
                        logger.exception("could not map a Claude Code message")

            reader = asyncio.ensure_future(read())
            stopper = asyncio.ensure_future(stop.wait())
            await asyncio.wait({reader, stopper}, return_when=asyncio.FIRST_COMPLETED)
            stopper.cancel()
            if reader.done() and not stop.is_set():
                exc = reader.exception() if not reader.cancelled() else None
                logger.warning("Claude Code for chat %s ended: %s", chat.sid, exc)
        except Exception as exc:  # noqa: BLE001
            logger.exception("Claude Code for chat %s failed", chat.sid)
            if not ready.done():
                ready.set_exception(exc)
        finally:
            if reader is not None:
                reader.cancel()
            if chat.client is client:
                chat.client = None
            with contextlib.suppress(BaseException):
                await asyncio.wait_for(client.disconnect(), 10)
            if chat.runner is asyncio.current_task():
                chat.runner = None
            self._process_gone(chat)

    def _process_gone(self, chat: Chat) -> None:
        """Claude Code's process for the chat stopped: end what it was doing (a planned stop has nothing running)."""
        if chat.chat not in self.host.states:
            return
        if chat.draining:
            self._drained(chat)
        task_source_closed(self.host, chat.session)
        if chat.outstanding and chat.turn is not None and self.state(chat).get("activeTurn"):
            self._fail_turn(chat, "Claude Code's process for this chat stopped.")
        for waiter in list(chat.waiters.values()):
            if not waiter.done():
                waiter.set_result(None)
        chat.outstanding.clear()
        for task_id in list(chat.background):
            self._background_done(chat, task_id)

    def _arm_idle(self, chat: Chat) -> None:
        if chat.idle_timer is not None:
            chat.idle_timer.cancel()

        def idle():
            chat.idle_timer = None
            if chat.turn is None and not chat.outstanding and not chat.background and not chat.waiters:
                logger.info("stopping Claude Code for quiet chat %s", chat.sid)
                self._stop_client(chat)
            else:
                self._arm_idle(chat)

        chat.idle_timer = asyncio.get_running_loop().call_later(IDLE_DISCONNECT_S, idle)

    # ── sending ──────────────────────────────────────────────────────────────

    async def _prompt(self, message: dict, payload_uuid: str) -> dict:
        """Claude Code's user message: the words and a note naming each attachment, then each PNG, JPEG, GIF or WebP
        as an image. An image over Claude's limits (5 MB each, 20 MB a message: ``IMAGE_LIMITS``) goes as a smaller
        copy (``image_shrink``); one no copy fits stays in the note alone, as before."""
        text = message.get("text") or ""
        notes, images = [], []
        for att in message.get("attachments") or []:
            uri = att.get("uri") if isinstance(att, dict) else None
            if not uri:
                continue
            try:
                path = uri_path(uri)
                size = path.stat().st_size
            except (OSError, RpcError):
                notes.append(f"- {att.get('label') or uri} (could not be read)")
                continue
            kind = att.get("contentType") or mimetypes.guess_type(path.name)[0] or "application/octet-stream"
            notes.append(f"- {att.get('label') or path.name}: {path} ({size} bytes, {kind})")
            if kind in IMAGE_TYPES:
                images.append((path, kind, size))
        limits = IMAGE_LIMITS["claude"]
        copies = await image_shrink.fit([(path, path.name) for path, _, _ in images], each=limits.each, total=limits.total)
        blocks = []
        sent_bytes = 0
        for (path, kind, size), copy in zip(images, copies):
            if copy is not None:
                data, name = copy
                kind = image_shrink.mime_of(name)
            elif size <= limits.each:
                try:
                    data = path.read_bytes()
                except OSError:
                    continue
            else:
                continue
            if not data or len(data) > limits.each or sent_bytes + len(data) > limits.total:
                continue  # no copy helped: the original remains in the attachment note
            sent_bytes += len(data)
            blocks.append({"type": "image", "source": {"type": "base64", "media_type": kind,
                                                       "data": base64.b64encode(data).decode()}})
        if notes:
            text = (text + "\n\n" if text else "") + "Attached files:\n" + "\n".join(notes)
        content: str | list = [{"type": "text", "text": text}, *blocks] if blocks else text
        return {"type": "user", "message": {"role": "user", "content": content}, "parent_tool_use_id": None,
                "uuid": payload_uuid}

    def _send(self, chat: Chat, turn: Turn, message: dict, steers: str | None = None) -> None:
        payload_uuid = str(uuid.uuid4())
        turn.uuids.add(payload_uuid)
        if steers is not None:
            turn.steered[payload_uuid] = (steers, message)

        async def go():
            async with chat.send_lock:
                try:
                    payload = await self._prompt(message, payload_uuid)
                    if chat.draining:
                        with contextlib.suppress(asyncio.TimeoutError):
                            await asyncio.wait_for(chat.drained.wait(), DRAIN_TIMEOUT_S + 5)
                        if chat.draining:
                            self._drained(chat)
                    client = await self.ensure_client(chat)
                    if chat.turn is not turn:
                        return  # stopped before it reached Claude Code
                    if chat.idle_timer is not None:
                        chat.idle_timer.cancel()
                        chat.idle_timer = None

                    async def one():
                        yield payload

                    chat.outstanding.add(payload_uuid)
                    await client.query(one(), session_id=chat.cli_session)
                except Exception as exc:  # noqa: BLE001
                    logger.exception("sending to Claude Code failed")
                    if chat.turn is turn:
                        self._fail_turn(chat, f"Could not reach Claude Code: {exc}")
        self.host.spawn(go())

    def _start_turn(self, chat: Chat, turn_id: str, message: dict) -> None:
        if chat.shared and chat.foreign_seen:  # the other program wrote since: resume afresh, so Claude reads it too
            chat.foreign_seen = False
            self._stop_client(chat)
        turn = Turn(turn_id, time.monotonic())
        chat.turn = turn
        chat.last_active = now_ms()
        if not chat.check and not chat.has_history and chat.title in ("New chat", "Claude Code chat"):
            self._retitle(chat, message.get("text") or "")
        self._sync_status(chat)
        self._send(chat, turn, message)

    async def _go_back(self, chat: Chat, action: dict) -> str | None:
        """Claude Code takes a message and what came after it out of the conversation; files stay. The reason when it doesn't."""
        turns = self.state(chat)["turns"]
        at = going(turns, action)
        if at is None or chat.turn is not None or chat.outstanding or chat.draining:
            return "Claude Code can't go back to that message now."

        def read():
            reader = TranscriptReader(transcript_path(chat.folder, chat.cli_session), describe_tool)
            reader.read_new()
            return reader.begun
        said = await asyncio.to_thread(read)
        which = point_of(turns, at, [(words, uuid) for words, uuid, _ in said])
        if which is None:
            return "Claude Code has this chat otherwise."
        try:
            if chat.shared and chat.foreign_seen:
                chat.foreign_seen = False
                await self._restart_client(chat)
            told = await (await self.ensure_client(chat)).rewind(which, said[-1][1])
        except (CLIError, TimeoutError) as exc:
            return str(exc)
        self._arm_idle(chat)
        return None if told.get("rewound") else f"Claude Code: {told.get('error')}"

    def _steer(self, chat: Chat, pending_id: str, message: dict) -> None:
        """Steering words go into the running turn: Claude Code takes them in at its next step, or answers them
        right after, inside the same turn. They wait where they were sent until it says it has them (``_taken_in``)."""
        self._send(chat, chat.turn, message, steers=pending_id)

    def _taken_in(self, chat: Chat, uuids) -> None:
        """Claude Code names the messages it works on: steered words among them show in the turn, here."""
        turn = chat.turn
        for one in uuids if turn is not None and turn.steered else ():
            if one not in turn.steered:
                continue
            ident, message = turn.steered.pop(one)
            entry = next((m for m in self.state(chat).get("queuedMessages") or [] if m["id"] == ident), None)
            if entry is not None:
                self._emit(chat, {"type": "chat/pendingMessageRemoved", "kind": entry.get("kind", "queued"), "id": ident})
                self._publish_queue(chat)
            self._emit(chat, {"type": "chat/responsePart", "turnId": turn.id, "part": steered_part(
                steered_id(ident), message.get("text") or "", message.get("attachments"))})

    def _keep_steered(self, chat: Chat) -> None:
        """Words the ended turn never took in wait as queued messages, so none are lost."""
        for entry in [m for m in self.state(chat).get("queuedMessages") or [] if m.get("kind") == "steering"]:
            self._emit(chat, {"type": "chat/pendingMessageSet", "kind": "queued", "id": entry["id"], "message": entry["message"]})

    def _cancelled(self, chat: Chat) -> None:
        """Fire's Stop (already applied to the state): interrupt Claude Code and drop what it still sends."""
        turn = chat.turn
        chat.turn = None
        self._keep_steered(chat)
        if turn is not None and turn.watchdog is not None:
            turn.watchdog.cancel()
        for waiter in list(chat.waiters.values()):
            if not waiter.done():
                waiter.set_result(None)
        chat.outcome = "cancelled"
        if chat.outstanding and chat.client is not None:
            chat.draining = True
            chat.drained.clear()
            client = chat.client

            async def interrupt():
                with contextlib.suppress(Exception):
                    await asyncio.wait_for(client.interrupt(), 10)
                await asyncio.sleep(DRAIN_TIMEOUT_S)
                if chat.draining:
                    logger.warning("Claude Code did not end the stopped turn; going on")
                    self._drained(chat)
            self.host.spawn(interrupt())

    def _drained(self, chat: Chat) -> None:
        chat.draining = False
        chat.outstanding.clear()
        chat.drained.set()
        self._arm_idle(chat)

    # ── Claude Code's stream, as AHP actions ─────────────────────────────────

    def _emit(self, chat: Chat, action: dict) -> None:
        self.host.emit(chat.chat, action)

    def _active(self, chat: Chat) -> Turn:
        """The AHP turn Claude Code's activity belongs to. Claude Code can also start a turn by itself (a background
        task finished): that becomes a turn of its own here."""
        if chat.turn is not None and self.state(chat).get("activeTurn"):
            return chat.turn
        turn = Turn(f"cc-{uuid.uuid4().hex[:12]}", time.monotonic(), unsolicited=True)
        chat.turn = turn
        self._emit(chat, {"type": "chat/turnStarted", "turnId": turn.id, "startedAt": now_iso(), "message": {
            "text": "Claude Code continued on its own (a background task reported back).",
            "origin": {"kind": "systemNotification"}}})
        self._sync_status(chat)
        return turn

    def _on_message(self, chat: Chat, msg) -> None:
        if isinstance(msg, SystemMessage) and msg.subtype in (
            "task_started", "task_updated", "task_progress", "task_notification",
        ):
            observe_task(self.host, chat.session, msg.data, now_ms())
        if isinstance(msg, SystemMessage) and msg.subtype == "elicitation_complete":  # also after the turn that asked
            return self._page_finished(chat, msg.data)
        if chat.draining:
            if isinstance(msg, ResultMessage):
                self._drained(chat)
            return
        self._taken_in(chat, (msg.data.get("user_message_uuids") if isinstance(msg, SystemMessage)
                              else getattr(msg, "user_message_uuids", None)) or ())
        if isinstance(msg, (TaskStartedMessage, TaskNotificationMessage, TaskUpdatedMessage)):
            return self._on_task(chat, msg)
        if isinstance(msg, RateLimitEvent):
            return self._on_rate_limit(msg)
        if isinstance(msg, SystemMessage):
            if msg.subtype in ("init", "status"):
                self._claude_says(chat, model=msg.data.get("model"), permissions=msg.data.get("permissionMode"))
            if msg.subtype in ("init", "commands_changed"):
                self._observe_catalog(chat, msg.data)
            elif msg.subtype == "status" and msg.data.get("permissionMode"):
                self._mode_is(chat, msg.data["permissionMode"])
            elif (msg.subtype in ("api_retry", "compact_boundary") and not msg.data.get("parent_tool_use_id")
                  and chat.turn is not None and self.state(chat).get("activeTurn")):
                part = retry_of(msg.data) if msg.subtype == "api_retry" else shortened(msg.data)
                self._emit(chat, {"type": "chat/responsePart", "turnId": chat.turn.id, "part": part})
            return
        if isinstance(msg, ResultMessage):
            return self._on_result(chat, msg)
        if isinstance(msg, StreamEvent):
            if msg.parent_tool_use_id:
                return
            self._on_stream(chat, self._active(chat), msg.event)
        elif isinstance(msg, AssistantMessage):
            if msg.parent_tool_use_id:
                return
            turn = self._active(chat)
            if msg.usage:
                u = msg.usage
                turn.model = msg.model or turn.model
                turn.context_tokens = (u.get("input_tokens") or 0) + (u.get("cache_creation_input_tokens") or 0) + (
                    u.get("cache_read_input_tokens") or 0)
            for block in msg.content:
                if isinstance(block, ToolUseBlock):
                    tc = self._tool(chat, turn, block.id, block.name)
                    tc.input = block.input or {}
                elif isinstance(block, TextBlock) and block.text:
                    if block.text.strip() not in turn.streamed:  # not streamed (no partial events for it): show it whole
                        self._text(chat, turn, (msg.message_id or uuid.uuid4().hex, 9999), block.text)
        elif isinstance(msg, UserMessage):
            if not isinstance(msg.content, list):
                return
            for block in msg.content:
                if isinstance(block, ToolResultBlock):
                    turn = chat.turn
                    tc = turn.tools.get(block.tool_use_id) if turn else None
                    if tc is not None:
                        self._tool_done(chat, turn, tc, block, msg.tool_use_result, refused_by_rule(msg.tool_result_meta, block.tool_use_id))

    def _on_stream(self, chat: Chat, turn: Turn, ev: dict) -> None:
        kind = ev.get("type")
        if kind == "message_start":
            turn.api_message = (ev.get("message") or {}).get("id") or uuid.uuid4().hex
        elif kind == "content_block_start":
            block = ev.get("content_block") or {}
            if block.get("type") == "tool_use":
                self._tool(chat, turn, block.get("id"), block.get("name") or "tool")
        elif kind == "content_block_delta":
            delta = ev.get("delta") or {}
            key = (turn.api_message, ev.get("index", 0))
            if delta.get("type") == "text_delta" and delta.get("text"):
                self._text(chat, turn, key, delta["text"])
                turn.streamed += delta["text"]
            elif delta.get("type") == "thinking_delta" and delta.get("thinking"):
                part = turn.parts.get(key)
                if part is None:
                    part = turn.parts[key] = f"{turn.id}-r{len(turn.parts)}"
                    self._emit(chat, {"type": "chat/responsePart", "turnId": turn.id,
                                      "part": {"kind": "reasoning", "id": part, "content": delta["thinking"],
                                               "startedAt": now_iso()}})
                else:
                    self._emit(chat, {"type": "chat/reasoning", "turnId": turn.id, "partId": part,
                                      "content": delta["thinking"]})

    def _text(self, chat: Chat, turn: Turn, key: tuple, text: str) -> None:
        """Pass text on the moment it arrives, cut into words (never held back, never invented)."""
        pieces = WORD.findall(text) or [text]
        part = turn.parts.get(key)
        for piece in pieces:
            if part is None:
                part = turn.parts[key] = f"{turn.id}-p{len(turn.parts)}"
                self._emit(chat, {"type": "chat/responsePart", "turnId": turn.id,
                                  "part": {"kind": "markdown", "id": part, "content": piece}})
            else:
                self._emit(chat, {"type": "chat/delta", "turnId": turn.id, "partId": part, "content": piece})

    def _tool(self, chat: Chat, turn: Turn, tool_id: str, name: str) -> ToolCall:
        tc = turn.tools.get(tool_id)
        if tc is None:
            tc = turn.tools[tool_id] = ToolCall(tool_id, name)
        if not tc.started:
            tc.started = True
            tc.hidden = name == "AskUserQuestion"
            if not tc.hidden:
                display, _, _ = describe_tool(name, tc.input)
                self._emit(chat, {"type": "chat/toolCallStart", "turnId": turn.id, "toolCallId": tool_id,
                                  "toolName": name, "displayName": display})
        return tc

    def _tool_ready(self, chat: Chat, turn: Turn, tc: ToolCall) -> None:
        if tc.ready or tc.hidden:
            return
        tc.ready = True
        _, invocation, _ = describe_tool(tc.name, tc.input)
        self._emit(chat, {"type": "chat/toolCallReady", "turnId": turn.id, "toolCallId": tc.id,
                          "invocationMessage": invocation, "toolInput": invocation, "confirmed": "not-needed"})

    def _tool_done(self, chat: Chat, turn: Turn, tc: ToolCall, block: ToolResultBlock, detail=None, refused=False) -> None:
        if tc.done or tc.hidden:
            tc.done = True
            return
        tc.done = True
        if tc.denied:
            return  # Fire's "no" already ended it as cancelled
        self._tool_ready(chat, turn, tc)
        seen, left = [], []
        for part in block.content if isinstance(block.content, list) else []:
            source = part.get("source") if isinstance(part, dict) and part.get("type") == "image" else None
            path = PICTURES.keep(source.get("data")) if isinstance(source, dict) else None
            seen.append(path) if path else left.append(part)
        text = text_of(left if seen else block.content)
        _, _, past = describe_tool(tc.name, tc.input)
        ok = not block.is_error
        content, cut = output(text)
        result = {"success": ok, "pastTenseMessage": past if ok else f"Failed: {past}",
                  "content": [*content, *pictures.of_result(seen)]}
        if not ok:
            result["error"] = {"message": text[:2000] or "The tool failed."}
        # Claude Code's own record of the edit, else what the user was shown for their yes, else the call's own words.
        changes = (done_changes(tc.name, tc.input, detail) or tc.changes) if ok else []
        meta = {**changes_meta(changes), **found_meta(found_pages(tc.name, detail)), **opened_meta(tc.input.get("command"), text),
                **({REFUSED: True} if refused and not ok else {}), **cut}
        self._emit(chat, {"type": "chat/toolCallComplete", "turnId": turn.id, "toolCallId": tc.id, "result": result,
                          **({"_meta": meta} if meta else {})})
        if ok and (steps := list_after(chat.todo, tc.name, tc.input, detail)):
            self._emit(chat, {"type": "chat/responsePart", "turnId": turn.id, "part": steps})

    def _on_result(self, chat: Chat, msg: ResultMessage) -> None:
        taken = set(msg.user_message_uuids or ([msg.user_message_uuid] if msg.user_message_uuid else []))
        if not taken:
            taken = set(chat.outstanding)
        self._taken_in(chat, taken)
        chat.outstanding -= taken
        chat.has_history = True
        turn = chat.turn
        if turn is None or not self.state(chat).get("activeTurn"):
            chat.turn = None
            self._arm_idle(chat)
            return
        if isinstance(msg.model_usage_since_last_result, dict):
            # Claude's total includes earlier turns, including ones loaded on resume.
            turn.cost_usd = (turn.cost_usd or 0) + sum(
                usage.get("costUSD") or 0 for usage in msg.model_usage_since_last_result.values())
        turn.taken |= taken
        if turn.uuids - turn.taken:
            # steering words Claude Code answers right after: still the same turn. A watchdog ends it if they never come.
            if turn.watchdog is not None:
                turn.watchdog.cancel()
            turn.watchdog = asyncio.get_running_loop().call_later(30, lambda: self._finish(chat, turn, None))
            return
        self._finish(chat, turn, msg)

    def _finish(self, chat: Chat, turn: Turn, msg: ResultMessage | None) -> None:
        if chat.turn is not turn or not self.state(chat).get("activeTurn"):
            return
        if turn.watchdog is not None:
            turn.watchdog.cancel()
        for tc in turn.tools.values():  # a tool call Claude Code never reported back on
            if tc.started and not tc.done and not tc.hidden and not tc.denied:
                self._tool_ready(chat, turn, tc)
        duration = int((time.monotonic() - turn.started) * 1000)
        if msg is not None:
            used = msg.model_usage or {}  # the turn's own model; the others are its helpers'
            model = next((m for m in used if turn.model and m.startswith(turn.model)), None) or next(iter(used), None) or \
                chat.settings.get("model")
            usage = msg.usage or {}
            info = {"inputTokens": turn.context_tokens if turn.context_tokens is not None else (
                        (usage.get("input_tokens") or 0) + (usage.get("cache_read_input_tokens") or 0)
                        + (usage.get("cache_creation_input_tokens") or 0)),
                    "outputTokens": usage.get("output_tokens") or 0, "model": model,
                    "cacheReadTokens": usage.get("cache_read_input_tokens") or 0}
            window = (used.get(model) or {}).get("contextWindow") if model else None
            self._learn_window(turn.model or model, window)
            cost = turn.cost_usd if turn.cost_usd is not None else msg.total_cost_usd
            meta = {k: v for k, v in {"contextWindow": window, "costUSD": cost,
                                      "turnInputTokens": usage.get("input_tokens")}.items() if v is not None}
            if meta:
                info["_meta"] = meta
            self._emit(chat, {"type": "chat/usage", "turnId": turn.id, "usage": info})
        chat.turn = None
        self._keep_steered(chat)
        aborted = msg is not None and str(msg.terminal_reason or "").startswith("aborted")
        if msg is not None and msg.is_error and not aborted:
            text = msg.result or "; ".join(msg.errors or []) or msg.subtype
            self._emit(chat, {"type": "chat/error", "turnId": turn.id, "duration": duration, "part": {
                "kind": "error", "error": {"errorType": str(msg.api_error_status or msg.subtype or "error"), "message": str(text)[:2000]}}})
            chat.outcome = "failure"
            chat.paused = "failed" if self.state(chat).get("queuedMessages") else None
        elif aborted:
            self._emit(chat, {"type": "chat/turnCancelled", "turnId": turn.id, "duration": duration})
            chat.outcome = "cancelled"
        else:
            self._emit(chat, {"type": "chat/turnComplete", "turnId": turn.id, "duration": duration})
            chat.outcome = "success"
            chat.paused = None
        if not chat.check:
            self.save_hosted()
        self._publish_queue(chat)
        self._sync_status(chat)
        self._arm_idle(chat)
        self._follow_shared(chat)
        self._consume_queue(chat)
        if msg is not None and chat.client is not None and not chat.check:
            self.host.spawn(self._after_turn(chat, turn.id))

    def _fail_turn(self, chat: Chat, text: str) -> None:
        turn = chat.turn
        chat.turn = None
        active = self.state(chat).get("activeTurn")
        if turn is None or not active or active["id"] != turn.id:
            return
        self._keep_steered(chat)
        duration = int((time.monotonic() - turn.started) * 1000)
        self._emit(chat, {"type": "chat/error", "turnId": turn.id, "duration": duration,
                          "part": {"kind": "error", "error": {"errorType": "home", "message": text}}})
        chat.outcome = "failure"
        self._sync_status(chat)

    def _on_task(self, chat: Chat, msg) -> None:
        if isinstance(msg, TaskStartedMessage):
            kind = (msg.task_type or "").lower()
            if "bash" not in kind and "shell" not in kind:
                return  # subagents run inside the turn; only shells outlive their tool call
            command = msg.description
            turn = chat.turn
            if turn and msg.tool_use_id and msg.tool_use_id in turn.tools:
                command = turn.tools[msg.tool_use_id].input.get("command") or command
            work_id = f"shell-{msg.task_id}"
            chat.background[msg.task_id] = work_id
            self._emit(chat, {"type": "chat/backgroundWorkSet", "work": {
                "id": work_id, "label": msg.description or command or "Background command", "startedAt": now_iso(),
                "kind": "shell", "command": command or msg.description or ""}})
            self._sync_status(chat)
            return
        status = msg.status if isinstance(msg, TaskNotificationMessage) else (
            msg.status or (msg.patch or {}).get("status"))
        if status in TERMINAL_TASKS:
            self._background_done(chat, msg.task_id)

    def _background_done(self, chat: Chat, task_id: str) -> None:
        work_id = chat.background.pop(task_id, None)
        if work_id is not None and chat.chat in self.host.states:
            self._emit(chat, {"type": "chat/backgroundWorkRemoved", "id": work_id})
            self._sync_status(chat)

    # ── approvals and questions (Claude Code's permission callback) ─────────

    async def _permission(self, chat: Chat, name: str, tool_input: dict, ctx):
        if chat.draining or chat.closed:
            return PermissionResultDeny(message="The turn was stopped.")
        turn = self._active(chat)
        call_id = ctx.tool_use_id or f"perm-{uuid.uuid4().hex[:10]}"
        if name == "AskUserQuestion":
            return await self._question(chat, turn, call_id, tool_input)
        tc = self._tool(chat, turn, call_id, name)
        tc.input = tool_input or tc.input
        _, invocation, _ = describe_tool(name, tc.input)
        rules = [s for s in (ctx.suggestions or []) if getattr(s, "type", None) == "addRules"]
        # what Claude Code offers to keep in its own settings, and writes there itself
        lasting = [s for s in rules if s.destination not in (None, "session", "cliArg") and s.behavior == "allow" and s.rules]
        plan = str(tc.input.get("plan") or "").strip() if name == "ExitPlanMode" else ""
        options = [{"id": "allow", "label": approval_words.ALLOW, "kind": "approve", "group": 0},
                   {"id": "allowSession", "label": approval_words.SESSION, "kind": "approve", "group": 1},
                   *([{"id": "allowAlways", "label": approval_words.ALWAYS, "kind": "approve", "group": 1}] if lasting else []),
                   # the card's line takes the words (WORDS), so the no says only that
                   {"id": "deny", "label": approval_words.KEEP_PLANNING if plan else approval_words.DENY, "_meta": {WORDS: "optional"}, "kind": "deny", "group": 0},
                   {"id": "denyStop", "label": approval_words.STOP, "kind": "deny", "group": 1}]
        tc.changes = await asyncio.to_thread(planned_changes, name, tc.input, chat.folder)
        if chat.turn is not turn or chat.draining:  # stopped while the file was read
            return PermissionResultDeny(message="The turn was stopped.", interrupt=True)
        tc.ready = True
        meta = {**changes_meta(tc.changes), **({PLAN: True} if plan else {})}
        if not meta:
            meta[GIVEN] = tc.input  # the row's words are cut; the user sees all of it before they say yes
        if lasting:  # a button says only that it lasts: what for stands on the card
            meta[GIVEN] = {**tc.input, approval_words.ALWAYS: "\n".join(
                rule.rule_content or rule.tool_name for s in lasting for rule in s.rules)}
        self._emit(chat, {"type": "chat/toolCallReady", "turnId": turn.id, "toolCallId": call_id,
                          "invocationMessage": invocation, "toolInput": plan or invocation, **({"_meta": meta} if meta else {}),
                          "confirmationTitle": approval_words.title(name, ctx.title or name, tc.changes), "options": options})
        self._sync_status(chat)
        answer = await self._wait(chat, call_id)
        if answer is None:
            tc.denied = True
            return PermissionResultDeny(message="The user stopped the turn.", interrupt=True)
        choice = answer.get("selectedOptionId") or ("allow" if answer.get("approved") else "deny")
        if answer.get("approved") and choice in ("allow", "allowSession", "allowAlways"):
            if choice == "allowAlways" and lasting:
                return PermissionResultAllow(updated_permissions=lasting)
            if choice == "allowSession":
                updates = [PermissionUpdate(type="addRules", rules=s.rules, behavior="allow", destination="session")
                           for s in rules] or [PermissionUpdate(type="addRules", rules=[PermissionRuleValue(tool_name=name)],
                                                                behavior="allow", destination="session")]
                return PermissionResultAllow(updated_permissions=updates)
            return PermissionResultAllow()
        tc.denied = True
        reason = answer.get("reasonMessage") or answer.get("userSuggestion")
        if plan and choice == "deny":
            return PermissionResultDeny(message="The user asked you to keep planning" + (f" and said: {reason}" if reason else "."))
        return PermissionResultDeny(message=f"The user said no{': ' + reason if reason else '.'}",
                                    interrupt=choice == "denyStop")

    async def _question(self, chat: Chat, turn: Turn, call_id: str, tool_input: dict):
        tc = self._tool(chat, turn, call_id, "AskUserQuestion")
        tc.hidden = True
        asked = tool_input.get("questions") or []
        questions = []
        for i, q in enumerate(asked):
            options = [{"id": o.get("label") or f"o{j}", "label": o.get("label") or f"Option {j + 1}",
                        **({"description": o["description"]} if o.get("description") else {})}
                       for j, o in enumerate(q.get("options") or [])]
            questions.append({"id": f"q{i}", "kind": "multi-select" if q.get("multiSelect") else "single-select",
                              "title": q.get("header") or "Question", "message": q.get("question") or "",
                              "required": True, "options": options, "allowFreeformInput": True})
        self._emit(chat, {"type": "chat/inputRequested", "request": {
            "id": call_id, "message": asked[0].get("question") if asked else "Claude has a question", "questions": questions}})
        self._sync_status(chat)
        answer = await self._wait(chat, call_id)
        if answer is None or answer.get("response") != "accept":
            return PermissionResultDeny(message="The user did not answer the question.", interrupt=answer is None)
        given = self._given(chat, call_id, answer)
        answers = {}
        for i, q in enumerate(asked):
            a = given.get(f"q{i}") or {}
            value = a.get("value") or {}
            if value.get("kind") == "selected-many":
                text = ", ".join([*(value.get("value") or []), *(value.get("freeformValues") or [])])
            elif value.get("kind") in ("selected", "text", "number", "boolean"):
                text = str(value.get("value"))
                if value.get("freeformValues"):
                    text = ", ".join([text, *value["freeformValues"]])
            else:
                text = ", ".join(a.get("freeformValues") or []) or "(skipped)"
            answers[q.get("question") or f"q{i}"] = text
        return PermissionResultAllow(updated_input={**tool_input, "answers": answers})

    def _asked_part(self, chat: Chat, key: str) -> dict:
        """The question ``key`` in the running turn; {} when it isn't there."""
        return next((part for part in (self.state(chat).get("activeTurn") or {}).get("responseParts") or []
                     if part.get("kind") == "inputRequest" and part["request"].get("id") == key), {})

    def _given(self, chat: Chat, key: str, answer: dict) -> dict:
        """The user's answers: those that came with the last one, and those given before it."""
        return {**((self._asked_part(chat, key).get("request") or {}).get("answers") or {}), **(answer.get("answers") or {})}

    async def _server_asks(self, chat: Chat, request: dict) -> dict:
        """A connected server asks the user something, or wants them on a page: the shared cards (acp_dialect), and what MCP
        calls the answer. "cancel" when nobody saw it: the turn stopped, or the card can't show what the server wants."""
        server, page = request.get("mcp_server_name"), request.get("elicitation_id")
        asked = acp_dialect.form_question({"mode": request.get("mode") or "form", "message": request.get("message"),
                                           "requestedSchema": request.get("requested_schema"), "url": request.get("url"),
                                           "elicitationId": page}, {})
        if asked is None:
            logger.warning("a question of the server %s can't be shown: %s", server, json.dumps(request)[:2000])
            return {"action": "cancel"}
        if chat.draining or chat.closed or chat.check:
            return asked.cancel
        turn, key = self._active(chat), f"question-{uuid.uuid4().hex[:12]}"
        if asked.page:
            chat.pages[(server, page)] = key
        self._emit(chat, {"type": "chat/inputRequested", "turnId": turn.id, "request": {"id": key, **asked.request}})
        self._sync_status(chat)
        try:
            action = await self._wait(chat, key)
            if action is not None:
                action = {**action, "answers": self._given(chat, key, action)}
        finally:
            part = self._asked_part(chat, key)
            if part and not part.get("response"):  # taken back by the server, or stopped: the card says so
                self._emit(chat, {"type": "chat/inputCompleted", "requestId": key, "response": "cancel"})
                self._sync_status(chat)
            if turn.unsolicited and not turn.tools and not turn.parts and not chat.waiters:
                self._finish(chat, turn, None)  # nothing else happens in it: the question was all of it
        return await asked.reply(action, open_link)

    def _page_finished(self, chat: Chat, told: dict) -> None:
        """The user is through with a page a server asked for: its request says so."""
        key = chat.pages.pop((told.get("mcp_server_name"), told.get("elicitation_id")), None)
        if key is not None and chat.chat in self.host.states:
            self._emit(chat, {"type": "x-saint-elmo/pageFinished", "requestId": key, "completedAt": now_ms()})

    async def _wait(self, chat: Chat, key: str):
        future = asyncio.get_running_loop().create_future()
        chat.waiters[key] = future
        try:
            return await future
        finally:
            chat.waiters.pop(key, None)

    # ── the queue (held by the bridge, Orca's way) ───────────────────────────

    def _consume_queue(self, chat: Chat) -> None:
        state = self.state(chat)
        if state.get("activeTurn") or chat.paused or chat.closed:
            return
        waiting = next((m for m in state.get("queuedMessages") or [] if m.get("kind", "queued") in ("queued", "steering")),
                       None)
        if waiting is None:
            return
        turn_id = f"t-{uuid.uuid4().hex[:12]}"
        self._emit(chat, {"type": "chat/turnStarted", "turnId": turn_id, "startedAt": now_iso(),
                          "message": waiting["message"], "queuedMessageId": waiting["id"]})
        self._publish_queue(chat)
        self._start_turn(chat, turn_id, waiting["message"])

    def _queue_meta(self, chat: Chat, items: list) -> dict:
        waiting = [m for m in items if m.get("kind", "queued") == "queued"]
        return {"queuePause": {"reason": chat.paused} if chat.paused else None,
                "nextQueuedMessageId": waiting[0]["id"] if waiting and not chat.paused else None,
                "cards": {m["id"]: {"state": "waiting", "position": i,
                                    **({"paused": True, "pausedReason": chat.paused} if chat.paused else {})}
                          for i, m in enumerate(waiting)}}

    def _publish_queue(self, chat: Chat) -> None:
        meta = self._queue_meta(chat, self.state(chat).get("queuedMessages") or [])
        if (self.state(chat).get("_meta") or {}).get("saint-elmo/queue") != meta:
            self._emit(chat, {"type": "x-saint-elmo/queue", "queue": meta})

    async def x_queue_resume(self, conn: Conn, params: dict) -> dict:
        chat = self._chat(params)
        resumed = chat.paused is not None
        chat.paused = None
        self._publish_queue(chat)
        self._consume_queue(chat)
        return {"ok": True, "resumed": resumed}

    # ── sessions ─────────────────────────────────────────────────────────────

    async def create_session(self, conn: Conn, params: dict) -> dict:
        channel = params.get("channel") or ""
        if not channel.startswith("ahp-session:/"):
            raise RpcError(INVALID_PARAMS, "createSession needs a session URI (ahp-session:/<id>).")
        sid = channel[len("ahp-session:/"):]
        if not sid or "/" in sid or channel in self.host.states:
            raise RpcError(SESSION_EXISTS, "Session already exists") if channel in self.host.states else RpcError(
                INVALID_PARAMS, "A session id is one path segment.")
        if params.get("provider") not in (None, AGENT):
            raise RpcError(INVALID_PARAMS, f"This home's agent is {AGENT}.")
        dirs = params.get("workingDirectories") or []
        if not dirs:
            raise RpcError(INVALID_PARAMS, "Say which folder the chat works in (workingDirectories).")
        folder = uri_path(dirs[0]).resolve()
        if not folder.is_dir():
            raise RpcError(INVALID_PARAMS, f"The folder {folder} doesn't exist.")
        props = self.config_schema()["properties"]
        # the user's own permission default (Claude Code's settings), unless the new-chat dialog chose one
        settings = {"model": "default", "effort": "default", "permissions": users_permission_default(folder)}
        for key, value in (params.get("config") or {}).items():
            if key in props and value in props[key]["enum"]:
                settings[key] = value
        users = users_defaults(folder)
        users["model"] = self.model_value(users.get("model"))
        said = {key: users[key] for key in ("model", "effort") if settings[key] == "default" and users.get(key)}
        chat = Chat(sid, "New chat", folder, sid if is_uuid(sid) else str(uuid.uuid4()), settings, said)
        self.add_chat(chat, lifecycle="creating")
        self.host.emit(chat.session, {"type": "session/ready"})
        self.save_hosted()
        return {}

    async def dispose_session(self, conn: Conn, params: dict) -> dict:
        chat = self.chats.get(str(params.get("channel") or "").replace("ahp-session:/", "ahp-chat:/", 1))
        if chat is None:
            raise RpcError(NOT_FOUND, "No such session.")
        self.remove_chat(chat)
        self.save_hosted()
        return {}

    async def fetch_turns(self, conn: Conn, params: dict) -> dict:
        chat = self._chat(params, read=True)
        cursor = str(params.get("cursor") or "")
        if not cursor.startswith("before:"):
            raise RpcError(INVALID_PARAMS, "Unknown cursor.")
        turns = self.state(chat)["turns"]
        end = min(int(cursor.split(":", 1)[1]), len(turns))
        start = max(0, end - int(params.get("limit") or 20))
        action = {"type": "chat/turnsLoaded", "turns": turns[start:end]}
        if start > 0:
            action["turnsNextCursor"] = f"before:{start}"
        self.host.emit(chat.chat, action)
        return {}

    def _chat(self, params: dict, *, read: bool = False):
        """A chat this bridge hosts; with read, also a followed one as it is; a write continues a followed one here."""
        channel = str(params.get("channel") or "").replace("ahp-session:/", "ahp-chat:/", 1)
        chat = self.chats.get(channel)
        if chat is not None:
            return chat
        window = self.window.get(channel)
        if window is not None:
            return window if read else self._adopt(window)
        raise RpcError(NOT_FOUND, f"No such chat: {params.get('channel')}")

    def _listed(self) -> list:
        return [*self.chats.values(), *self.window.values()]

    # ── files (AHP resource*), only inside the listed chats' folders and the attachments store ──────────────────

    def _roots(self) -> list[Path]:
        return sorted({c.folder.resolve() for c in self._listed()} | {ATTACHMENTS.resolve()})

    def _inside(self, path: Path) -> Path:
        resolved = Path(os.path.abspath(path))
        try:
            real = resolved.resolve()
        except OSError:
            real = resolved
        held = [blocked.resolve() if blocked.exists() else blocked for blocked in BLOCKED]
        if any(real == blocked or blocked in real.parents for blocked in held) or key_folders.closed(real):
            raise RpcError(PERMISSION_DENIED, "That file holds credentials or Fire's registry; it isn't served.",
                           {"uri": file_uri(resolved)})
        for root in self._roots():
            if real == root or root in real.parents:
                return resolved
        raise RpcError(PERMISSION_DENIED, "Outside the folders of the chats this bridge lists.",
                       {"uri": file_uri(resolved)})

    def _path(self, params: dict, key: str = "uri") -> Path:
        return self._inside(uri_path(params.get(key) or ""))

    @staticmethod
    def _etag(path: Path) -> str:
        info = path.stat()
        return hashlib.sha256(f"{info.st_size}:{info.st_mtime_ns}".encode()).hexdigest()[:16]

    async def resource_read(self, conn: Conn, params: dict) -> dict:
        path = self._path(params)
        await asyncio.to_thread(PICTURES.fetch, path)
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

    async def resource_list(self, conn: Conn, params: dict) -> dict:
        path = self._path(params)
        if not path.is_dir():
            raise RpcError(NOT_FOUND, "No such folder.")
        return {"entries": [{"name": p.name, "type": "directory" if p.is_dir() else "file"} for p in sorted(path.iterdir())]}

    async def resource_resolve(self, conn: Conn, params: dict) -> dict:
        path = self._path(params)
        if not path.exists():
            raise RpcError(NOT_FOUND, "No such file.")
        info = path.stat()
        result = {"uri": file_uri(path.resolve()), "type": "directory" if path.is_dir() else "file", "size": info.st_size,
                  "mtime": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(info.st_mtime))}
        if path.is_file():
            result["etag"] = self._etag(path)
        return result

    async def resource_write(self, conn: Conn, params: dict) -> dict:
        path = self._path(params)
        if params.get("createOnly") and path.exists():
            raise RpcError(ALREADY_EXISTS, "The file exists.")
        if params.get("ifMatch") is not None and (not path.exists() or self._etag(path) != params["ifMatch"]):
            raise RpcError(CONFLICT, "Conflict: the file changed since it was read.")
        raw = params.get("data") or ""
        data = raw.encode() if params.get("encoding") == "utf-8" else base64.b64decode(raw)
        mode = params.get("mode") or "truncate"
        if mode == "append" and path.exists():
            data = path.read_bytes() + data
        elif mode == "insert" and path.exists():
            old = path.read_bytes()
            at = int(params.get("position") or 0)
            data = old[:at] + data + old[at:]
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(data)
        return {}

    async def resource_mkdir(self, conn: Conn, params: dict) -> dict:
        self._path(params).mkdir(parents=True, exist_ok=True)
        return {}

    async def resource_move(self, conn: Conn, params: dict) -> dict:
        source, target = self._path(params, "source"), self._path(params, "destination")
        if params.get("failIfExists") and target.exists():
            raise RpcError(ALREADY_EXISTS, "The destination exists.")
        if not source.exists():
            raise RpcError(NOT_FOUND, "No such file.")
        shutil.move(str(source), str(target))
        return {}

    async def resource_copy(self, conn: Conn, params: dict) -> dict:
        source, target = self._path(params, "source"), self._path(params, "destination")
        if params.get("failIfExists") and target.exists():
            raise RpcError(ALREADY_EXISTS, "The destination exists.")
        if source.is_dir():
            shutil.copytree(source, target, dirs_exist_ok=True)
        elif source.exists():
            shutil.copy2(source, target)
        else:
            raise RpcError(NOT_FOUND, "No such file.")
        return {}

    async def resource_delete(self, conn: Conn, params: dict) -> dict:
        path = self._path(params)
        if path.resolve() in self._roots():
            raise RpcError(PERMISSION_DENIED, "A chat's own folder stays.")
        if path.is_dir():
            if not params.get("recursive") and any(path.iterdir()):
                raise RpcError(INVALID_PARAMS, "The folder is not empty.")
            shutil.rmtree(path)
        elif path.exists():
            path.unlink()
        else:
            raise RpcError(NOT_FOUND, "No such file.")
        return {}

    # ── the extension ────────────────────────────────────────────────────────

    async def x_workspaces(self, conn: Conn, params: dict) -> dict:
        projects: dict[str, dict] = {}
        workspaces: dict[str, dict] = {}
        for chat in self._listed():
            project = self._project(chat.folder)
            projects[str(project)] = {"id": str(project), "name": project.name, "path": str(project)}
            ws = workspaces.setdefault(str(chat.folder), {
                "id": str(chat.folder), "name": chat.folder.name, "path": str(chat.folder),
                "parent": None if chat.folder == project else (str(project) if str(project) in {
                    str(c.folder) for c in self._listed()} else None),
                "project": str(project), "branch": git_branch(git_root(chat.folder)),
                "flags": {"pinned": False, "unread": False, "status": None, "lastActivityAt": chat.last_active,
                          "archived": False}})
            ws["flags"]["lastActivityAt"] = max(ws["flags"]["lastActivityAt"] or 0, chat.last_active)
        return {"projects": list(projects.values()), "workspaces": list(workspaces.values())}

    async def x_where(self, conn: Conn, params: dict) -> dict:
        chat = self._chat(params, read=True)
        root = git_root(chat.folder)
        head = None
        if root is not None:
            with contextlib.suppress(OSError, subprocess.SubprocessError):
                head = subprocess.run([git_program(), "-C", str(chat.folder), "rev-parse", "--short", "HEAD"], capture_output=True,
                                      text=True, timeout=5).stdout.strip() or None
        return {"sessionId": chat.sid, "machine": socket.gethostname().split(".")[0],
                "checkout": (root or chat.folder).name, "kind": "git" if root else "folder",
                "branch": git_branch(root), "head": head, "path": str(chat.folder), "worktreeId": str(chat.folder)}

    async def x_outline(self, conn: Conn, params: dict) -> dict:
        chat = self._chat(params, read=True)
        entries = []
        for i, turn in enumerate(self.state(chat)["turns"]):
            reply = " ".join(p.get("content", "") for p in turn.get("responseParts") or [] if p.get("kind") == "markdown")
            entries.append({"itemId": turn["id"], "sequence": i, "preview": (turn["message"].get("text") or "")[:200],
                            "imageCount": sum(1 for a in turn["message"].get("attachments") or []
                                              if a.get("displayKind") == "image"),
                            "reply": reply[:200], "turnKey": turn["id"]})
        return {"sessionId": chat.sid, "entries": entries, "omittedEntries": 0}

    async def x_composer_prompts(self, conn: Conn, params: dict) -> dict:
        target, prefix = str(params.get("target") or ""), f"{self.home_id}~"
        if params.get("operation") != "list" or params.get("arguments") != {} or not target.startswith(prefix):
            raise RpcError(INVALID_PARAMS, "Choose a chat to list its commands.", {"status": 404})
        chat = self._chat({"channel": f"ahp-chat:/{target.removeprefix(prefix)}"}, read=True)
        return {"commands": acp_dialect.commands(self._commands(chat), {})}

    async def x_handoff(self, conn: Conn, params: dict) -> dict:
        chat = self._chat(params, read=True)
        lines = []
        for turn in self.state(chat)["turns"]:
            lines.append(f"[user] {turn['message'].get('text') or ''}")
            reply = "".join(p.get("content", "") for p in turn.get("responseParts") or [] if p.get("kind") == "markdown")
            if reply:
                lines.append(f"[claude] {reply}")
        text = "\n".join(lines)
        if len(text) > 60000:
            text = "…" + text[-60000:]
        transcript = await asyncio.to_thread(transcript_path, chat.folder, chat.cli_session)
        return {"sessionId": chat.sid, "agent": AGENT, "agents": [AGENT], "title": chat.title,
                "status": "current", "capturedText": text or "(an empty chat)",
                "transcriptPath": str(transcript) if transcript.exists() else None,
                "workingDirectory": str(chat.folder), "worktreeId": str(chat.folder), "error": None}

    async def x_closed(self, conn: Conn, params: dict) -> dict:
        closed: dict = {}
        for chat in self.chats.values():
            if chat.closed:
                closed.setdefault(str(chat.folder), []).append({
                    "sessionId": chat.sid, "title": chat.title, "agent": AGENT, "lastActiveAt": chat.last_active,
                    "messageCount": len(self.state(chat)["turns"]), "model": self._shown(chat).get("model"),
                    "selectable": True})
        for w in self.window.values():
            if w.archived:  # archived in the Claude app: shown with the closed ones, read-only
                closed.setdefault(str(w.folder), []).append({
                    "sessionId": w.sid, "title": w.title, "agent": AGENT, "lastActiveAt": w.last_active,
                    "messageCount": len(self.host.states[w.chat]["turns"]), "model": self._adopted_settings(w)["model"],
                    "selectable": True})
        if params.get("workspace"):
            closed = {k: v for k, v in closed.items() if k == params["workspace"]}
        return {"closed": closed}

    async def x_close(self, conn: Conn, params: dict) -> dict:
        chat = self._chat(params)
        stopped = False
        active = self.state(chat).get("activeTurn")
        if active:
            if not params.get("stop"):
                raise extension_error(CONFLICT, "The chat is working; closing it stops Claude.", "saint-elmo/needsConfirm")
            self._emit(chat, {"type": "chat/turnCancelled", "turnId": active["id"],
                              "duration": int((time.monotonic() - chat.turn.started) * 1000) if chat.turn else 0})
            self._cancelled(chat)
            stopped = True
        chat.closed = True
        self._stop_client(chat)
        self._emit(chat, {"type": "chat/isArchivedChanged", "isArchived": True})
        self._sync_status(chat)
        self.save_hosted()
        return {"ok": True, "sessionId": chat.sid, "stopped": stopped}

    async def x_reopen(self, conn: Conn, params: dict) -> dict:
        chat = self._chat(params)
        chat.closed = False
        self._emit(chat, {"type": "chat/isArchivedChanged", "isArchived": False})
        self._sync_status(chat)
        self.save_hosted()
        return {"ok": True, "sessionId": chat.sid}

    SKIP_DIRS = {".git", "node_modules", ".venv", "venv", "__pycache__", ".next", "dist", "build", ".build",
                 "DerivedData", ".cache", "Pods"}

    def _walk(self, folder: Path, budget: int = 20000):
        seen = 0
        for root, dirs, files in os.walk(folder):
            dirs[:] = [d for d in dirs if d not in self.SKIP_DIRS and not d.startswith(".")]
            for name in files:
                seen += 1
                if seen > budget:
                    return
                yield Path(root) / name

    def _files(self, folder: Path):
        """A chat's own files: those in its folder whose real place is there too, never a held one (``BLOCKED``)."""
        for path in self._walk(folder):
            with contextlib.suppress(RpcError):
                if find_text.inside(folder, self._inside(path)):
                    yield path

    async def x_find_paths(self, conn: Conn, params: dict) -> dict:
        chat = self._chat(params, read=True)
        query = str(params.get("query") or "").lower()
        limit = int(params.get("limit") or 100)

        def find():
            found = []
            for p in self._files(chat.folder):
                rel = str(p.relative_to(chat.folder))
                if query in rel.lower():
                    found.append({"uri": file_uri(p), "relativePath": rel})
                    if len(found) > limit:
                        break
            return found
        found = await asyncio.to_thread(find)
        return {"paths": found[:limit], "truncated": len(found) > limit}

    async def x_search(self, conn: Conn, params: dict) -> dict:
        chat = self._chat(params, read=True)
        if not params.get("query"):
            raise RpcError(INVALID_PARAMS, "Say what to search for.")
        files = await asyncio.to_thread(lambda: list(self._files(chat.folder)))
        try:
            return await find_text.search(chat.folder, files, params, lambda path: file_uri(Path(path)))
        except find_text.SearchFailed as exc:
            raise RpcError(INVALID_PARAMS, str(exc)) from None

    async def _git(self, folder: Path, *args: str) -> str:
        try:
            git = await asyncio.to_thread(git_program)
            proc = await asyncio.create_subprocess_exec(git, "-C", str(folder), *args, stdout=asyncio.subprocess.PIPE,
                                                        stderr=asyncio.subprocess.DEVNULL)
        except FileNotFoundError:
            return ""  # no git here: as a folder that is no repository
        out, _ = await asyncio.wait_for(proc.communicate(), 20)
        return out.decode("utf-8", "replace")

    async def x_git_status(self, conn: Conn, params: dict) -> dict:
        chat = self._chat(params, read=True)
        root = git_root(chat.folder)
        if root is None:
            return {"branch": None, "files": []}
        out = await self._git(chat.folder, "status", "--porcelain=v1", "-z")
        files = []
        entries = out.split("\0")
        i = 0
        while i < len(entries):
            entry = entries[i]
            i += 1
            if len(entry) < 4:
                continue
            x, y, name = entry[0], entry[1], entry[3:]
            if x in "RC":
                i += 1  # the rename's source follows
            status = {"M": "modified", "A": "added", "D": "deleted", "R": "renamed", "C": "copied", "?": "untracked",
                      "U": "conflicted"}.get(y if y != " " else x, "modified")
            files.append({"uri": file_uri(root / name), "status": status, "staged": x not in (" ", "?")})
        return {"branch": git_branch(root), "files": files}

    async def x_git_diff(self, conn: Conn, params: dict) -> dict:
        chat = self._chat(params, read=True)
        if git_root(chat.folder) is None:
            return {"diff": "", "truncated": False}
        args = ["diff", "--no-color"] + (["--cached"] if params.get("staged") else [])
        if params.get("uri"):
            args += ["--", str(self._path(params))]
        diff = await self._git(chat.folder, *args)
        return {"diff": diff[:500000], "truncated": len(diff) > 500000}

    # ── its plan's limits, and what fills a chat's context ───────────────────

    def _on_rate_limit(self, msg) -> None:
        info = msg.rate_limit_info
        kind = info.rate_limit_type or "five_hour"
        used = info.utilization * 100 if info.utilization is not None else 100 if info.status == "rejected" else None
        # Without a number Claude Code said only that the chat is within its limits.
        found = claude_usage.told({kind: {"utilization": used, "resets_at": info.resets_at}})
        if found:
            self._limits_read({**self.rate_limits, **found})

    def _limits_read(self, windows: dict, plan: str | None = None) -> None:
        self.plan, self.rate_read_at = plan or self.plan, now_ms()
        if windows != self.rate_limits:
            self.rate_limits = windows
            self.host.notify("x-saint-elmo/usageChanged", {"channel": "ahp-root://", "usage": self._account()})

    def _account(self) -> dict:
        return usage_shape.account(claude_usage.limits(self.rate_limits, self.plan, self.rate_read_at))

    async def x_account_usage(self, conn: Conn, params: dict) -> dict:
        """Asked through a chat that Claude Code runs now; none is started for it. Its last word stands meanwhile."""
        chat = next((c for c in self.chats.values() if c.client is not None and not c.check), None)
        if chat is not None and params.get("refresh") != "none":
            with contextlib.suppress(CLIError, TimeoutError):
                await self._ask_limits(chat.client)
        return self._account()

    async def _ask_limits(self, client) -> dict:
        self.limits_asked = time.monotonic()
        said = await client.session_usage()
        found = claude_usage.told(said.get("rate_limits"))
        if found or said.get("rate_limits_available") is False:  # none at all with an API key; no answer changes nothing
            self._limits_read(found, said.get("subscription_type"))
        return said

    async def _after_turn(self, chat: Chat, turn_id: str) -> None:
        """What the turn left: the context part by part, for the ring; the limits, once in a while. The turn is over."""
        client = chat.client
        await self._ask_settings(chat)
        with contextlib.suppress(CLIError, TimeoutError):
            if (report := claude_usage.context(await client.context_usage())) and chat.turn is None:
                self.host.update_session(chat.session, {"_meta": {"saint-elmo/context": {"turn": turn_id, **report}}})
        if self.limits_asked is None or time.monotonic() - self.limits_asked > LIMITS_EVERY_S:
            with contextlib.suppress(CLIError, TimeoutError):
                await self._ask_limits(client)

    # ── the crew: the subagents a chat runs, and the sessions that message it ─

    AGENT_FROM = re.compile(r'<agent-message from="([^"]+)"')
    AGENT_ID = re.compile(r"agentId:\s*([A-Za-z0-9]+)")

    async def x_crew(self, conn: Conn, params: dict) -> dict:
        chat = self._chat(params, read=True)
        state = self.state(chat)
        turns = list(state.get("turns") or []) + ([state["activeTurn"]] if state.get("activeTurn") else [])
        reports: dict[str, tuple[str, str]] = {}  # agent id -> (report preview, when)
        for turn in turns:
            text = (turn.get("message") or {}).get("text") or ""
            found = self.AGENT_FROM.search(text)
            if found:
                body = text[found.end():].split(">", 1)[-1]
                reports[found.group(1)] = (" ".join(body.split())[:200], turn.get("startedAt") or "")
        managing, ours = [], set()
        for turn in turns:
            for part in turn.get("responseParts") or []:
                tc = part.get("toolCall") if part.get("kind") == "toolCall" else None
                if not tc or tc.get("toolName") not in ("Agent", "Task"):
                    continue
                label = tc.get("invocationMessage") or "Subagent"
                result_text = " ".join(c.get("text") or "" for c in tc.get("content") or [] if isinstance(c, dict))
                agent_id = (self.AGENT_ID.search(result_text) or [None, None])[1]
                if agent_id:
                    ours.add(agent_id)
                status = tc.get("status")
                if status == "completed" and agent_id and "launched" in result_text.lower():
                    word = "done" if agent_id in reports else "working"  # a background subagent: done when it reports
                elif status == "completed":
                    word = "failed" if tc.get("success") is False else "done"
                elif status == "cancelled":
                    word = "failed"
                else:
                    word = "working"
                row = {"partyKey": f"{chat.session}#subagent-{tc.get('toolCallId')}", "role": "worker",
                       "label": label, "agentKind": AGENT, "hostLabel": "subagent", "status": word,
                       "task": {"title": label, "state": word}}
                if agent_id and agent_id in reports:
                    row["latest"] = {"direction": "from", "preview": reports[agent_id][0], "at": reports[agent_id][1]}
                managing.append(row)
        talking = [{"partyKey": f"claude-session:{sender}", "role": "peer", "label": f"Claude session {sender[:8]}",
                    "agentKind": AGENT, "status": "idle", "latest": {"direction": "from", "preview": preview, "at": at}}
                   for sender, (preview, at) in reports.items() if sender not in ours]
        return {"status": "ok", "sections": {"managedBy": [], "managing": managing, "talkingWith": talking}}

    # ── open in the Claude app ───────────────────────────────────────────────

    async def x_reveal(self, conn: Conn, params: dict) -> dict:
        action = params.get("action") or "show"
        channel = str(params.get("channel") or ROOT)
        if params.get("path"):
            raise extension_error(INVALID_PARAMS, "The Claude app has no way for another program to open a file in it.",
                                  "saint-elmo/refused")
        if action in ("archive", "delete"):
            raise extension_error(PERMISSION_DENIED, "Archiving and deleting are the Claude app's own, in its window.",
                                  "saint-elmo/refused")
        target = None
        if channel != ROOT:
            target = self._chat(params, read=True)
            if not isinstance(target, WindowChat):
                return {"ok": True, "action": action, "selected": None,
                        "hint": f"“{target.title}” runs in Fire's own Claude Code bridge, not in the Claude "
                                "app's window: it is here in Fire."}
        if not desktop_platform.opening_allowed():  # a scratch world or a test never opens the real Claude app
            raise extension_error(NOT_FOUND, "Opening an app is unavailable in this Fire session.", "saint-elmo/unavailable")
        try:
            await desktop_platform.open_link("claude://", bundle="com.anthropic.claudefordesktop",
                                             token=params.get("activationToken"))
        except OSError:
            raise extension_error(NOT_FOUND, "The Claude app didn’t open", "saint-elmo/unavailable") from None
        hints = {"settings": "See Claude › Settings",
                 "sign-in": "Sign in there",
                 "add-project": "Start a Code chat there"}
        hint = hints.get(action) or (f"Pick “{target.title}” in the Code tab" if target is not None else
                                     "Claude is open")
        return {"ok": True, "action": action, "selected": None, "hint": hint}

    async def x_upload_start(self, conn: Conn, params: dict) -> dict:
        self._chat(params)
        upload_id = str(uuid.uuid4())
        self.uploads[upload_id] = (os.path.basename(str(params.get("name") or "file")) or "file", bytearray())
        return {"uploadId": upload_id}

    async def x_upload_append(self, conn: Conn, params: dict) -> dict:
        upload = self.uploads.get(params.get("uploadId"))
        if upload is None:
            raise RpcError(NOT_FOUND, "No such upload.")
        if int(params.get("offset") or 0) != len(upload[1]):
            raise RpcError(INVALID_PARAMS, "Out of order.")
        upload[1].extend(base64.b64decode(params.get("contentBase64") or ""))
        if len(upload[1]) > 50 * 1024 * 1024:
            self.uploads.pop(params.get("uploadId"), None)
            raise RpcError(INVALID_PARAMS, "Uploads are limited to 50 MB.")
        return {"receivedBytes": len(upload[1])}

    async def x_upload_commit(self, conn: Conn, params: dict) -> dict:
        upload = self.uploads.pop(params.get("uploadId"), None)
        if upload is None:
            raise RpcError(NOT_FOUND, "No such upload.")
        folder = ATTACHMENTS / params["uploadId"]
        folder.mkdir(parents=True, exist_ok=True, mode=0o700)
        path = folder / upload[0]
        path.write_bytes(bytes(upload[1]))
        os.chmod(path, 0o600)
        return {"path": str(path), "name": upload[0], "byteLength": len(upload[1])}

    async def x_upload_abort(self, conn: Conn, params: dict) -> dict:
        self.uploads.pop(params.get("uploadId"), None)
        return {"aborted": True}

    async def close(self) -> None:
        self.save_hosted(closing=True)
        for timer in self._quiet_deadlines.values():
            timer.cancel()
        self._quiet_deadlines.clear()
        if self._external is not None:
            self._external.cancel()
            await asyncio.gather(self._external, return_exceptions=True)
        runners = [c.runner for c in self.chats.values() if c.runner is not None]
        for chat in self.chats.values():
            self._stop_client(chat)
        if runners:
            await asyncio.wait(runners, timeout=15)


# ═══ start and stop ═════════════════════════════════════════════════════════════════════════════════════════════════

async def main() -> None:
    home_id = os.environ.get("SAINT_ELMO_HOME_ID") or HERE.name
    homes = FIRE / "homes"
    entry = registry.read_json(registry.entry_path(homes, home_id)) or {}
    check = entry.get("check") or {}
    # The chats this bridge runs are the user's own, not children of whatever Claude Code session started the bridge:
    # Leave out parent session IDs and sockets. Keep explicit CLI and profile configuration, including OAuth.
    profile_env = {"CLAUDE_CODE_CLI", "CLAUDE_CONFIG_DIR", "CLAUDE_CODE_OAUTH_TOKEN",
                   "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC", "CLAUDE_CODE_ENABLE_TODO_TOOLS"}
    for name in [n for n in os.environ if n == "CLAUDECODE" or n.startswith(("CLAUDE_CODE_", "CLAUDE_AGENT_SDK_"))
                 or n in ("CLAUDE_PID", "CLAUDE_EFFORT", "AI_AGENT", "__CFBundleIdentifier")]:
        if name not in profile_env:
            os.environ.pop(name, None)
    cli = find_cli()
    version = cli_version(cli)
    logger.info("Claude Code %s at %s; stream-json at SDK level %s", version, cli or "(no claude CLI found)", SDK_VERSION)

    registry.ensure_private_dir(homes)
    registry.clear_stale_live(homes, home_id)
    token = registry.new_token()  # fresh at every start; only in the live file, never in the log
    host = Host(token=token, server_info={"name": f"{home_id}-fire-bridge", "version": BRIDGE_VERSION})
    home = ClaudeCodeHome(host, home_id, Path(check.get("folder") or homes.parent / "scratch" / home_id),
                          cli, version)
    await home.start()
    host.profile = home.profile()
    url = await host.serve_unix(registry.socket_path_for(homes, home_id)) if unix_sockets() else await host.serve_tcp()
    registry.write_live(homes, home_id, url=url, token=token, home_version=home.version, bridge_version=BRIDGE_VERSION)
    del token
    logger.info("bridge for Claude Code serving")
    stop = asyncio.Event()
    loop = asyncio.get_running_loop()
    for sig in (signal.SIGTERM, signal.SIGINT):
        with contextlib.suppress(NotImplementedError):
            loop.add_signal_handler(sig, stop.set)
    try:
        await stop.wait()
    finally:
        registry.remove_live(homes, home_id)
        await home.close()
        await host.close()


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
    logging.getLogger("websockets").setLevel(logging.WARNING)
    asyncio.run(main())
