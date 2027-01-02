"""ChatLane: the one selected Orca chat, its history poller, turns and approvals.

Process singleton and selection lease (one destination at a time). Selection
starts empty and is never persisted or guessed: a person picks the chat.

The poller reads ``agentSession.history`` (tail) and turns differences into
ordered lane events for every subscriber (SSE clients, the voice socket's
TurnSpeaker). Items present when a chat is selected are the *baseline*: they
are shown, never spoken.

Turns are bound by appearance: a ``turn`` item (or ``page.latestTurn``) first
seen after the baseline opens a turn; children name it through
``turnScope.turnItemId``. Claude's ``turn.userItemId`` is not our
``orca:<clientOperationId>``, so nothing here matches turns to sends by id.

User items this lane submitted carry ``origin`` ("voice" | "typed") in their
ItemView, so the client can set Fire's ``Turn.source``. They are matched by the
receipt's ``orca:<clientOperationId>`` item id (what both runtimes record today)
and, failing that, by appearance order after the send.

Live journal (batch 1, only with ``FIRE_ORCA_LIVE``): while Orca's ``agentSession.subscribe`` stream is
open for the selected chat (a page named it on screen, ``fire_engine/orca_live.py``), each journal frame is applied at
once as a page (``on_live``) and the poller stops reading history for that chat; when the stream closes, goes down or
Orca restarts, the poller reads again. Without the live connection nothing here changes.
"""

from __future__ import annotations

import asyncio
import base64
import logging
import os
import time
from dataclasses import dataclass, field
from typing import Literal

from fire_engine.orca_chat import (
    AppAway,
    ChatInfo,
    OrcaCallError,
    OrcaChat,
    SendReceipt,
    item_text,
    normalize_item,
    open_chat_ids,
)
from fire_engine.homes.chat import ASKING_KEYS
from fire_engine.homes.client import HomeWriteRefused, agent_request
from fire_engine.homes.layers import NotOffered
from fire_engine.homes.supervisor import split_chat_id
from fire_engine.orca_rpc import OrcaUnavailable
from fire_engine.handoff import default_agent, default_surfaces, launch_handoff, launchable_agents, read_handoff
from fire_engine.chat_lifecycle import ChatLifecycle, LifecycleRefused
from fire_engine.hidden_chats import HiddenChats
from fire_engine.user_turns import UserTurns
from fire_engine.task_lists import with_list
from fire_engine.orca_bots import BOT_ID
from saint_elmo_kit.approval_words import orca_words
from fire_engine import navigator, orca_connection, orca_live, terminal_agents

logger = logging.getLogger(__name__)

#: How long a new chat may take to reach Orca's tab list (seen: under a second on a scratch Orca).
NEW_CHAT_TAB_WAIT_S = 8.0

POLL_FAST_S = 0.1
POLL_SLOW_S = 0.5
POLL_RETRY_S = 1.0
FAST_AFTER_SUBMIT_S = 5.0
HISTORY_LIMIT = 30
BASELINE_LIMIT = 50
SYNTHETIC_TURN_QUIET_S = 1.5
UNREACHABLE_TEXT = "Orca isn’t answering"
#: What a message without a chat to go to is told, whichever apps this machine has.
NO_CHAT = "No chat selected"
#: What a typed message, or its stop, for a chat that isn't the one in view is told.
ANOTHER_CHAT = "That chat is not the selected chat."
APPROVAL_IS_THE_USERS = "Only the user answers an approval. Ask the user to answer it in Fire."
ASKING_IS_THE_USERS = "Only the user changes what a chat may do without asking. Ask the user to change it in Fire."


class WordsNotSent(Exception):
    """A request was answered; the user's words, sent after it, did not reach the chat."""


def _users_alone(words: str) -> None:
    """Refuses an agent's call (the guard and the agents' door mark it: homes/client.agent_request). Every way to
    answer an approval ends in this lane: the card's two routes, a typed yes, a spoken one, the phone's."""
    if agent_request.get():
        raise HomeWriteRefused(words)


# ── events ──────────────────────────────────────────────────────────────────


@dataclass(frozen=True)
class ApprovalView:
    item_id: str
    revision: int
    title: str
    detail: str | None
    options: tuple[dict, ...]
    turn_item_id: str | None
    sequence: int


@dataclass(frozen=True)
class ChatSelected:
    chat: ChatInfo | None
    items: list


@dataclass(frozen=True)
class ItemChanged:
    session_id: str
    item: dict
    is_new: bool


@dataclass(frozen=True)
class ChatState:
    session_id: str
    working: bool
    actionable: tuple[str, ...]
    turn_item_id: str | None = None


@dataclass(frozen=True)
class TurnStarted:
    session_id: str
    turn_item_id: str


@dataclass(frozen=True)
class AssistantText:
    session_id: str
    turn_item_id: str
    item_id: str
    delta: str
    text: str


@dataclass(frozen=True)
class AssistantItemDone:
    session_id: str
    turn_item_id: str
    item_id: str
    text: str


@dataclass(frozen=True)
class TurnEnded:
    session_id: str
    turn_item_id: str
    state: str | None
    outcome: str | None


@dataclass(frozen=True)
class ApprovalPending:
    session_id: str
    view: ApprovalView


@dataclass(frozen=True)
class ApprovalCleared:
    session_id: str
    item_id: str
    selected_option_id: str | None


@dataclass(frozen=True)
class QueueChanged:
    """Orca's queue for the selected chat changed: the history page's own ``queuedMessages``,
    ``queuePause`` and ``nextQueuedMessageId``, which the page draws as Orca's queued cards."""
    session_id: str
    queue: dict


EMPTY_QUEUE = {"queuedMessages": [], "queuePause": None, "nextQueuedMessageId": None}
#: The tail read that finds a watched chat's parked approval: the watch's own window (watch.py WATCH_LIMIT).
APPROVAL_READ_LIMIT = 50


def queue_of(page: dict) -> dict:
    """The queue fields of one history page, as Orca publishes them."""
    return {
        "queuedMessages": list(page.get("queuedMessages") or []),
        "queuePause": page.get("queuePause"),
        "nextQueuedMessageId": page.get("nextQueuedMessageId"),
    }


@dataclass(frozen=True)
class LaneNotice:
    level: str
    text: str
    code: str = "lane"


class ChatNotAllowed(PermissionError):
    pass


class ChatNotFound(LookupError):
    """No app lists the chat. ``coming``: its app is still connecting, so it can be asked for again."""

    def __init__(self, session_id: str, *, coming: bool = False) -> None:
        super().__init__(f"no Orca chat {session_id}")
        self.coming = coming


# ── per-selection tracking ──────────────────────────────────────────────────


@dataclass
class _Turn:
    turn_item_id: str
    synthetic: bool = False
    ended: bool = False
    open_assistant: list[str] = field(default_factory=list)  # assistant items not yet done
    quiet_since: float | None = None  # synthetic turns only


@dataclass
class _Selection:
    chat: ChatInfo
    seen: dict = field(default_factory=dict)        # itemId -> (revision, text length)
    items: dict = field(default_factory=dict)       # itemId -> latest raw item
    baseline: set = field(default_factory=set)      # itemIds present at selection
    assistant_text: dict = field(default_factory=dict)  # itemId -> text already emitted
    done_text: dict = field(default_factory=dict)   # itemId -> text at AssistantItemDone
    turns: dict = field(default_factory=dict)       # turnItemId -> _Turn (post-baseline only)
    known_turns: set = field(default_factory=set)   # every turn id ever seen (baseline included)
    working: bool = False
    actionable: tuple = ()
    synthetic_counter: int = 0
    synthetic_open: str | None = None
    latest_turn_id: str | None = None               # page.latestTurn.itemId (baseline included)
    latest_turn: dict = field(default_factory=dict)  # page.latestTurn as last read (audio replay R2)
    origins: dict = field(default_factory=dict)     # user itemId -> "voice" | "typed" (this lane's sends)
    unmatched_sends: list = field(default_factory=list)  # receipt item ids not yet seen, in send order
    queue: dict = field(default_factory=lambda: dict(EMPTY_QUEUE))  # Orca's queued cards
    stale_turns: list = field(default_factory=list)  # turn items held as running that ended out of the window
    refreshed: dict = field(default_factory=dict)    # turn itemId -> the revision already read again
    live: bool = False  # the live journal feeds this chat (orca_live); the poller does not read its history
    live_requests: bool = False
    journal_epoch: str | None = None
    telling: int | None = None  # an app's chat: which telling its items are from (homes/chat.py)


LIVE_FIELDS = ("working", "latestTurn", "actionablePromptIds", "queuedMessages", "queuePause", "nextQueuedMessageId")


def live_page(chat: dict, limit: int = HISTORY_LIMIT, *, held: dict | None = None) -> dict:
    """One chat's newest journal items and current operational state."""
    held_items = sorted(chat["items"].values(), key=lambda i: i.get("sequence") or 0)
    items = with_list(held_items[-limit:], held_items, chat.get("told"))
    return _live_overlay({"items": items, **{name: chat[name] for name in LIVE_FIELDS if name in chat}},
                         chat, held=held)


def _live_overlay(page: dict, chat: dict, *, held: dict | None = None) -> dict:
    """Put the authoritative request snapshot and latest turn beside the journal window."""
    items = {i["itemId"]: i for i in page.get("items") or [] if i.get("itemId")}
    latest = chat.get("latestTurn") or {}
    turn_id = latest.get("itemId")
    lifecycle = latest.get("turn") or {}
    turn = items.get(turn_id) or chat["items"].get(turn_id) or (held or {}).get(turn_id)
    if turn and lifecycle and not _turn_running(lifecycle):
        # A terminal latestTurn can arrive after its journal item has left the tail window.
        items[turn_id] = {**turn, "body": {"kind": "turn", **lifecycle}}
    items = {key: {**item, "liveTurn": True}
             if (item.get("body") or {}).get("kind") == "turn" and not _names_a_producer(item) else item
             for key, item in items.items()}
    page = {**page, "items": list(items.values())}
    if chat.get("currentRequests"):
        requests = chat.get("requestItems") or []
        for item in requests:
            # An operational row outside the journal window must never advance the older-history cursor.
            key = item["itemId"]
            items[key] = item if key in items else {**item, "sequence": None}
        page.update(items=list(items.values()), actionablePromptIds=[i["itemId"] for i in requests], liveRequests=True)
    return page


def _active_live_chat(session_id: str) -> dict | None:
    hub = orca_live.hub()
    return hub.state.chats.get(session_id) if hub is not None else None


def view_item(item: dict) -> dict:
    view = normalize_item(item)
    if item.get("liveTurn"):
        view["liveTurn"] = True
    return view


def item_change_key(item: dict, text: str) -> tuple:
    key = (item.get("revision"), len(text))
    return (*key, item["body"]) if item.get("liveTurn") else key


def allowed_chats_from_env() -> set[str] | None:
    raw = os.environ.get("FIRE_ALLOWED_CHATS", "").strip()
    if not raw:
        return None
    return {part.strip() for part in raw.split(",") if part.strip()}


def _turn_completed(body: dict) -> bool:
    return bool(body.get("completedAt"))


#: Orca's producer linkage on an item (stablyai/orca @ ccd4592, agent-session-journal-types.ts
#: AgentJournalProducerLinkage; ``namesAgentJournalProducer``): any member names a subagent or a background task.
#: Its absence "positively identifies the session root".
PRODUCER_LINKAGE = ("agentId", "parentAgentId", "providerParentRef", "producerKind", "attempt")


def _names_a_producer(item: dict) -> bool:
    return any(item.get(field) is not None for field in PRODUCER_LINKAGE)


def _turn_running(body: dict) -> bool:
    """A turn item that still reads as running: no end, no outcome, a running (or no) state."""
    return not _turn_completed(body) and not body.get("outcome") and body.get("state") in (None, "running")


#: Ended turns read again per poll at most (see ``refresh_stale_turns``).
STALE_TURN_REFRESH_MAX = 4


class ChatLane:
    def __init__(self, chat: OrcaChat | None = None, *, allowed: set[str] | None | Literal["env"] = "env",
                 require_owner: bool = False) -> None:
        self._chat = chat or OrcaChat()
        self.orca_follow_up_override = lambda: None
        self.allowed: set[str] | None = allowed_chats_from_env() if allowed == "env" else allowed
        self.lifecycle = ChatLifecycle()  # closed chats remembered until Orca's vault lists them
        # The x hides a chat and leaves it running (fire_engine/hidden_chats.py); the engine shares
        # one set across its doors, and ``door`` (set when the routes mount) says which door's hidden chats the tree folds.
        self.hidden_chats = HiddenChats()
        # HUD v1: the chats the user talks in, from every message sent here (fire_engine/user_turns.py).
        self.user_turns = UserTurns()
        # The user spoke or typed a message here: this window was used (fire_engine/pane_layout.py).
        self.on_user_turn: Callable[[], None] = lambda: None
        # The same, with the chat: its answer may be worth a notification (fire_engine/phone_notify.py).
        self.person_wrote: Callable[[str], None] = lambda session_id: None
        # What goes along with a picture the person took by pointing at a page (fire_engine/browser/pointed.py).
        self.told: Callable[[str, list], str] = lambda text, attachments: text
        self.door = "fire"
        self._sel: _Selection | None = None
        self._epoch = 0
        self._subscribers: list[asyncio.Queue] = []
        self._require_owner = require_owner
        self.on_view_change = lambda: None
        self._poller: asyncio.Task | None = None
        self._wake = asyncio.Event()
        self._last_submit = -1e9
        self.reachable: bool | None = None
        #: Every layer for any app (fire_engine/homes/layers.py): a connected home's capabilities, set by the engine when
        #: homes are on. A route for a home's chat or workspace asks it first; None, or an Orca id, goes to Orca.
        self.layers = None
        orca_live.add_hook(self.on_live)

    # ── public surface ──────────────────────────────────────────────────────

    @property
    def selected(self) -> ChatInfo | None:
        return self._sel.chat if self._sel is not None else None

    @property
    def viewing(self) -> ChatInfo | None:
        return self.selected if self._has_owner() else None

    @property
    def working(self) -> bool:
        return bool(self._sel and self._sel.working)

    @property
    def actionable(self) -> tuple[str, ...]:
        return tuple(self._sel.actionable) if self._sel else ()

    def snapshot_items(self) -> list[dict]:
        if self._sel is None:
            return []
        items = sorted(self._sel.items.values(), key=lambda i: (i.get("sequence") or 0))
        return [self._view(self._sel, i) for i in items]

    def subscribe(self) -> asyncio.Queue:
        queue: asyncio.Queue = asyncio.Queue()
        before = self.viewing
        self._subscribers.append(queue)
        if before != self.viewing:
            self.on_view_change()
        self._wake.set()
        return queue

    def unsubscribe(self, queue: asyncio.Queue) -> None:
        if queue in self._subscribers:
            self._subscribers.remove(queue)
            if not self._subscribers:
                if self._require_owner and self._sel is not None:
                    self._sel.live = False
                    self.on_view_change()
                self._wake.set()

    def _has_owner(self) -> bool:
        return bool(self._subscribers) or not self._require_owner

    def notify(self, level: str, text: str, code: str) -> None:
        """Publish a companion notice (consent answers, send refusals) to every subscriber."""
        self._emit(LaneNotice(level, text, code))

    async def list_chats(self) -> list[ChatInfo]:
        chats = await self._chat.list_chats()
        self.reachable = True
        return chats

    async def list_tree(self) -> dict:
        """Projects › workspaces › chats, read-only."""
        extra = (  # closed folds, hidden marks; this door's hidden chats in their own fold
            {"lifecycle": self.lifecycle, "hidden_chats": self.hidden_chats, "door": self.door, "include_sidebar": True}
            if hasattr(self._chat, "rpc") else {}
        )
        tree = await self._chat.list_tree(allowed=self.allowed, selected=self.selected.session_id if self.selected else None, **extra)
        self.reachable = True
        live = orca_live.hub()
        if orca_connection.available(live) and tree.get("homeState") not in ("off", "absent"):
            tree["live"] = True  # batch 1: the page takes the lights, and names its chats on screen, at /api/orca/live
        return tree

    async def history(self, session_id: str, limit: int) -> dict:
        """One chat's recent history page, read-only (the watched panes' feed)."""
        page = await self._chat.history(session_id, limit)
        live = _active_live_chat(session_id)
        return _live_overlay(page, live) if live is not None else page

    def _require_allowed(self, session_id: str) -> None:
        if self.allowed is not None and session_id not in self.allowed:
            raise ChatNotAllowed(f"{session_id or '<empty>'} is outside FIRE_ALLOWED_CHATS")

    async def chat_options(self, session_id: str, *, summary: bool = False) -> dict:
        """Model, effort, permission and plan mode, and context usage of one chat (agentSession.options)."""
        self._require_allowed(session_id)
        read = getattr(self._chat, "chat_options_summary", None) if summary else None
        return await (read or self._chat.chat_options)(session_id)

    async def set_chat_option(self, session_id: str, key: str, value: str) -> dict:
        """Change one chat's permission mode, model, effort or plan mode (agentSession.setOption, a write).
        HomeWriteRefused for an agent's change to whether its app asks the user first."""
        if key in ASKING_KEYS:
            _users_alone(ASKING_IS_THE_USERS)
        self._require_allowed(session_id)
        return await self._chat.set_chat_option(session_id, key, value)

    async def chat_where(self, session_id: str) -> dict:
        """Where one chat works: machine, checkout, kind and branch (read-only)."""
        self._require_allowed(session_id)
        return await self._chat.chat_where(session_id)

    # ── The chat navigator's reads (fire_engine/navigator.py) ──

    def app_name(self, session_id: str) -> str:
        """The name of the app this chat is in, for a message about it."""
        return self.layers.app_name(session_id) if self.layers is not None and self.layers.names_home(session_id) else "Orca"

    async def chat_outline(self, session_id: str) -> dict:
        """Every user message of the chat, oldest first (agentSession.conversationOutline, read-only)."""
        self._require_allowed(session_id)
        if self.layers is not None:  # another app's own outline, when it offers one (big chats page)
            answer = await self.layers.outline(session_id)
            if answer is not None:
                return answer
        if hasattr(self._chat, "home_outline"):  # another app's chat: from the engine's mirror, never Orca
            answer = await self._chat.home_outline(session_id)
            if answer is not None:
                return answer
        return await navigator.outline(self._chat.rpc, session_id)

    async def older_history(self, session_id: str, before: int, limit: int) -> dict:
        """The chat's items just before a sequence (agentSession.history "before", read-only)."""
        self._require_allowed(session_id)
        if hasattr(self._chat, "home_older"):  # another app's chat: from the engine's mirror, never Orca
            answer = await self._chat.home_older(session_id, before, limit)
            if answer is not None:
                return answer
        return await navigator.older_page(self._chat.rpc, self._chat.history, session_id, before, limit)

    # ── Close, reopen, start, open in Orca (fire_engine/chat_lifecycle.py) ──

    async def close_chat(self, session_id: str, *, stop: bool, pin: str | None = None) -> dict:
        """Orca's close (agentSession.close + session.tabs.close). A working chat needs ``stop``."""
        self._require_allowed(session_id)
        result = await self._layer("close", session_id, stop=stop)
        if result is None:
            result = await self.lifecycle.close(self._chat.rpc, self._chat.history, session_id, stop=stop, allowed=self.allowed, pin=pin)
        self.hidden_chats.forget(session_id)  # Stop and close takes it out of every door's hidden fold
        return result

    async def reopen_chat(self, session_id: str) -> dict:
        """agentSession.reveal: a closed chat's tab comes back, history intact."""
        self._require_allowed(session_id)
        result = await self._layer("reopen", session_id)
        if result is None:
            result = await self.lifecycle.reopen(self._chat.rpc, session_id)
        self.hidden_chats.forget(session_id)  # a reopened chat is an ordinary one again
        return result

    # ── Hide and show (fire_engine/hidden_chats.py); Orca is never told, the chat keeps running ──

    async def hide_chat(self, session_id: str, doors: list[str]) -> dict:
        """Hide an open chat in ``doors``: out of their panes and ordinary list, still running in Orca."""
        self._require_allowed(session_id)
        listed = self.layers.has_chat(session_id) if self.layers is not None else None
        if listed is not None:  # another app's chat: hiding is the engine's alone, so its own list is enough
            if not listed:
                from fire_engine.handoff import HandoffChatMissing

                raise HandoffChatMissing(f"Its app doesn't list the chat {session_id}.")
            return {"ok": True, "sessionId": session_id, "hidden": self.hidden_chats.hide(session_id, doors)}
        tabs = await self._chat.rpc.call("session.tabs.listAll", {})
        from fire_engine.orca_chat import _frame_result

        if session_id not in open_chat_ids(_frame_result(tabs).get("snapshots") or []):
            from fire_engine.handoff import HandoffChatMissing

            raise HandoffChatMissing(f"Orca has no open chat {session_id}.")
        return {"ok": True, "sessionId": session_id, "hidden": self.hidden_chats.hide(session_id, doors)}

    def show_chat(self, session_id: str, doors: list[str]) -> dict:
        """Show a hidden chat again in ``doors``; answers the doors it is still hidden in."""
        self._require_allowed(session_id)
        return {"ok": True, "sessionId": session_id, "hidden": self.hidden_chats.show(session_id, doors)}

    async def workspace_agents(self, worktree: str) -> list[str]:
        """The agents that can start a chat in this workspace (Orca's chat agents installed there; an app's own)."""
        agents = await self._layer("agents", worktree)
        return agents if agents is not None else await launchable_agents(self._chat.rpc, worktree)

    async def default_agent(self, agents: list[str], worktree: str | None = None) -> str | None:
        """Orca's default agent among ``agents`` (the user's setting, read), or None (the page picks Orca's way).
        Another app's workspace has no Orca setting: None, and Orca isn't asked."""
        if self.layers is not None and self.layers.names_home(worktree):
            return None
        return await default_agent(self._chat.rpc, agents)

    async def agent_surfaces(self, agents: list[str], worktree: str | None = None) -> dict[str, str]:
        """Where each of ``agents`` opens from a pane's "+": a chat or its CLI in a terminal, as Orca's settings say
        (handoff.default_surfaces). Another app's workspace starts chats only: {}, and Orca isn't asked."""
        if self.layers is not None and self.layers.names_home(worktree):
            return {}
        return await default_surfaces(self._chat.rpc, agents)

    async def chat_models(self, agent: str, worktree: str, *, handoff: bool = False) -> dict:
        """The models (and their efforts) ``agent`` offers for a new chat in this workspace (read)."""
        models = await self._layer("models", worktree, agent)
        return models if models is not None else await self.lifecycle.models(self._chat.rpc, agent, worktree, handoff=handoff)

    async def pin_default(self, worktree: str, agent: str, key: str, value: str | None) -> dict:
        """Fire's own default model or effort for new chats of this workspace's app.
        Orca's own chats keep Orca's default (Orca's settings hold it): refused here."""
        if key not in ("model", "effort"):
            raise LifecycleRefused("A default is a model or an effort.")
        answer = await self._layer("pin_default", worktree, agent, key, value)
        if answer is None:
            raise LifecycleRefused("Orca keeps its own default model; set it in Orca's settings.")
        return answer

    async def start_chat(self, worktree: str, agent: str, *, model: str | None, effort: str | None,
                         prompt: str | None, writable: list[str] | None = None, terminal: bool = False) -> dict:
        """agent.launch: a new chat in an existing workspace. It is allowed here, so the page can open it.
        ``writable``: the folders another app on this engine names: the chat may write inside them and nowhere else, where the app
        has such a setting (Codex's sandbox); other apps keep their own."""
        result = None if terminal else await self._layer("start", worktree, agent, model=model, effort=effort,
                                                         **({"writable": writable} if writable else {}))
        if result is not None:  # another app's new chat (createSession); its first message goes as any send does
            await self._first_message(result["sessionId"], prompt)
        else:
            result = await self.lifecycle.start(self._chat.rpc, worktree, agent, model=model, effort=effort, prompt=prompt,
                                                **({"terminal": True} if terminal else {}))
            if prompt and not agent_request.get():
                self.person_wrote(result["sessionId"])
            await self._listed(result["sessionId"])
        self._asked_for(result["sessionId"])
        return result

    async def start_bot_chat(self, bot_id: str, *, agent: str | None = None, home: bool = False) -> dict:
        """bots.session.start: a new side chat with an Orca bot, on ``agent`` or the bot's own, as Orca's + menu starts
        one (Orca reuses an empty one already open); ``home``: bots.chat.reset, a fresh Home Chat (Orca's "New Home
        Chat", which the page confirms first). It is allowed here, so the page can open it."""
        if not BOT_ID.match(bot_id):
            raise LifecycleRefused("That is not one of Orca's bots.")
        if agent is not None and not BOT_ID.match(agent):
            raise LifecycleRefused("That is not one of Orca's agents.")
        if home:
            result = await self._chat._result("bots.chat.reset", {"botId": bot_id}, timeout_s=30.0)
        else:
            params = {"botId": bot_id, **({"agent": agent} if agent else {})}
            result = await self._chat._result("bots.session.start", params, timeout_s=30.0)
        session_id = result.get("sessionId")
        if not isinstance(session_id, str) or not session_id:
            raise LifecycleRefused("Orca started no chat with the bot.")
        self._asked_for(session_id)
        await self._listed(session_id)
        return {"ok": True, "sessionId": session_id}

    def _asked_for(self, session_id: str) -> None:
        """A chat just asked for is allowed here, and shown in this door: the app can answer with one it has open and
        empty (Orca does, for a bot's side chat), and the user may have closed that one here, which only hides it."""
        if self.allowed is not None:
            self.allowed.add(session_id)
        if session_id in self.hidden_chats.hidden_in(self.door):
            self.hidden_chats.show(session_id, [self.door])

    async def _listed(self, session_id: str) -> None:
        """Orca can answer before its tab list, as this engine holds it, has the new chat: wait for it, so the page that
        selects it next finds it. A chat that never shows is opened all the same, and says so there."""
        deadline = time.monotonic() + NEW_CHAT_TAB_WAIT_S
        while time.monotonic() < deadline:
            try:
                if any(chat.session_id == session_id for chat in await self._chat.list_chats()):
                    return
            except (OrcaUnavailable, OrcaCallError):
                return  # the chat was started: its answer stands
            await asyncio.sleep(0.1)

    async def bot_page(self, bot_id: str) -> dict | None:
        """A bot's page for the right panel (orca_bot_page.read_page): Home, Connectors and Chats, read from Orca."""
        if not BOT_ID.match(bot_id):
            return None
        from fire_engine.orca_bot_page import read_page
        # The header's line: the row's own line when it says something (the page gets it from the tree), else this.
        return await read_page(lambda method, params: self._chat._result(method, params), bot_id)

    async def bot_item(self, bot_id: str, uid: str) -> dict | None:
        """One of a bot's items as Orca's item view reads it (orca_bot_page.read_item): its fields, question and Activity."""
        if not BOT_ID.match(bot_id) or not BOT_ID.match(uid):
            return None
        from fire_engine.orca_bot_page import read_item
        return await read_item(lambda method, params: self._chat._result(method, params), bot_id, uid)

    async def bot_settings(self, bot_id: str) -> dict | None:
        """A bot's settings as Orca has them (orca_bot_settings.read_settings), for Fire's settings pages."""
        if not BOT_ID.match(bot_id):
            return None
        from fire_engine.orca_bot_settings import read_settings
        return await read_settings(lambda method, params: self._chat._result(method, params), bot_id)

    async def bots_global(self) -> dict:
        """Settings › Bots as Orca has it (orca_bot_settings.read_global)."""
        from fire_engine.orca_bot_settings import read_global
        return await read_global(lambda method, params: self._chat._result(method, params))

    async def new_bot(self) -> dict:
        """What Orca's New bot reads before a bot exists (orca_bot_settings.read_new_bot): agents, projects, the
        permission settings and the host's platform, by which Orca names the host."""
        from fire_engine import desktop_platform
        from fire_engine.orca_bot_settings import read_new_bot
        return await read_new_bot(lambda method, params: self._chat._result(method, params), desktop_platform.node_platform())

    async def new_bot_models(self, agent: str) -> dict:
        """One agent's models for a new bot, as agentSession.modelCatalog lists them (Orca may list them first)."""
        from fire_engine.orca_bot_settings import new_bot_models
        return await new_bot_models(lambda method, params: self._chat._result(method, params, timeout_s=60.0), agent)

    def _timed(self):
        return lambda method, params, timeout_s: self._chat._result(method, params, timeout_s=timeout_s)

    async def chat_history(self, size: bool = True) -> dict:
        """Settings › Agents' chat history row as Orca has it (orca_chat_history.read): its size and three settings."""
        from fire_engine.orca_chat_history import read
        return await read(self._timed(), size)

    async def chat_history_preview(self) -> dict | None:
        """Orca's preview of its chats from deleted workspaces (orca_chat_history.preview)."""
        from fire_engine.orca_chat_history import preview
        return await preview(self._timed())

    async def chat_history_switch(self, on: bool) -> bool:
        """The user's own press of Delete Orca chats when a workspace is deleted (orca_chat_history.set_switch)."""
        from fire_engine.orca_chat_history import set_switch
        return await set_switch(self._timed(), on)

    async def chat_history_delete(self, preview_id: str) -> dict:
        """The user's own press of Free up space (orca_chat_history.delete_old)."""
        from fire_engine.orca_chat_history import PREVIEW_ID, delete_old
        if not PREVIEW_ID.match(preview_id):
            raise ValueError("That is not one of Orca's previews.")
        return await delete_old(self._timed(), preview_id)

    async def bot_home_file(self, bot_id: str, path: str) -> dict | None:
        """One of the bot's soul and memory files, read from Orca (orca_bot_settings.read_home_file); None for a bot
        Orca doesn't list."""
        if not BOT_ID.match(bot_id):
            return None
        from fire_engine.orca_bot_settings import SettingRefused, read_home_file
        listing = await self._chat._result("bots.list", {})
        bot = next((b for b in listing.get("bots") or [] if isinstance(b, dict) and b.get("id") == bot_id), None)
        if bot is None:
            return None
        try:
            return {"path": path, "content": await read_home_file(lambda m, p: self._chat._result(m, p), bot, path)}
        except SettingRefused as exc:
            raise LifecycleRefused(str(exc)) from None

    async def bot_settings_write(self, bot_id: str | None, method: str, params: dict) -> dict:
        """One of the owner's changes to a bot (or to Orca's bot switches, or a new bot): scoped to that bot by
        orca_bot_settings.shape_write, then sent as the person over Orca's pairing; Orca's answer, or its refusal as
        OrcaCallError."""
        from fire_engine.orca_bot_settings import OWNER_METHODS, SettingRefused, shape_write
        from fire_engine.orca_chat import _frame_result
        bot = None
        if OWNER_METHODS.get(method) not in (None, "create", "global", "groups"):
            if not bot_id or not BOT_ID.match(bot_id):
                raise LifecycleRefused("That is not one of Orca's bots.")
            listing = await self._chat._result("bots.list", {})
            bot = next((b for b in listing.get("bots") or [] if isinstance(b, dict) and b.get("id") == bot_id), None)
            if bot is not None and OWNER_METHODS.get(method) == "automation":
                activity = (await self._chat._result("bots.activity", {"botId": bot_id})).get("activity") or {}
                bot["_automations"] = [((row or {}).get("automation") or {}).get("id")
                                       for key in ("automations", "waits") for row in activity.get(key) or []]
            if bot is not None and OWNER_METHODS.get(method) == "chat":
                tree = await self._chat._result("bots.chatTree", {"botId": bot_id})
                bot["_chats"] = [chat.get("chatId") for chat in tree.get("chats") or [] if isinstance(chat, dict)]
        try:
            shaped = shape_write(method, params, bot)
        except SettingRefused as exc:
            raise LifecycleRefused(str(exc)) from None
        live = orca_live.hub()
        if live is None:
            raise OrcaUnavailable("Orca's live connection is off, so Fire can't change Orca's bots.")
        return _frame_result(await live.owner_call(method, shaped))

    async def look_further(self, home: str, words: str | None = None) -> dict:
        """The user goes looking in one app's old chats: the ones with these words, or a batch further down. They come into
        the tree, where Orca's all are. ``more``: there is more below; ``found``: another app's chats with the words."""
        if home == "orca":
            return {"more": False}
        if self.layers is None:
            raise OrcaCallError(f"{home} is not connected.")
        return await self.layers.look_further(home, words)

    async def session_history(self) -> list[dict]:
        """Orca's indexed sessions (aiVault.listSessions, kept as the closed folds keep it) as the Agent Session
        History pop up lists them."""
        from fire_engine.orca_bot_page import history_view
        sessions = await self.lifecycle._vault_sessions(self._chat.rpc)
        snapshots = await self._chat._tab_snapshots()
        open_ids = {str(t.get("sessionId")) for snap in snapshots for t in snap.get("tabs") or []}
        return history_view(sessions, open_ids, self.allowed)

    async def bot_picture(self, bot_id: str) -> bytes | None:
        """A bot's uploaded picture (bots.avatar.read, a PNG); None when it has none."""
        if not BOT_ID.match(bot_id):
            return None
        png = (await self._chat._result("bots.avatar.read", {"botId": bot_id})).get("png")
        try:
            return base64.b64decode(png, validate=True) if isinstance(png, str) and png else None
        except ValueError:
            return None

    async def open_in_orca(self, action: str, *, worktree: str | None, session_id: str | None,
                           bot: str | None = None) -> dict:
        """Select the closest spot over RPC, then bring Orca to the front with a one-line hint. ``bot`` (action
        "bot"): Orca opens on that bot's Home through its deep link, where its setup is."""
        if action == "bot":
            return await self.lifecycle.open_bot_in_orca(bot or "")
        if session_id:
            self._require_allowed(session_id)
        if self.layers is not None:  # another app's chat or workspace: bring that app forward
            answer = await self.layers.reveal(action, workspace_id=worktree, session_id=session_id)
            if answer is not None:
                return answer
        return await self.lifecycle.open_in_orca(self._chat.rpc, action, worktree=worktree, session_id=session_id)

    async def handoff_context(self, session_id: str) -> dict:
        """What a hand-off needs (read-only): Orca's continuation context and the agents that can take over."""
        self._require_allowed(session_id)
        context = await self._layer("handoff_context", session_id)
        return context if context is not None else await read_handoff(self._chat.rpc, self._chat.history, session_id)

    async def launch_handoff(self, session_id: str, agent: str, prompt: str, *, model: str | None = None,
                             effort: str | None = None) -> dict:
        """Hand the chat to ``agent`` in a new Orca chat in the same checkout (agent.launch, a write).
        A chat handed off from an allowed chat is allowed too, so the page can open it."""
        self._require_allowed(session_id)
        result = await self._layer("launch_handoff", session_id, agent, model=model, effort=effort)
        if result is not None:  # another app's chat: a new chat of it in the same folder, the prompt as its first turn
            from fire_engine.handoff import HandoffRefused

            if not isinstance(prompt, str) or not prompt.strip():
                raise HandoffRefused("The hand-off prompt is empty.")
            await self._first_message(result["sessionId"], prompt)
        else:
            result = await launch_handoff(self._chat.rpc, session_id, agent, prompt, self.lifecycle, model=model, effort=effort)
            await self._listed(result["sessionId"])
        self._asked_for(result["sessionId"])
        return result

    async def _layer(self, name: str, *args, **kwargs):
        """A connected home's layer for this id (fire_engine/homes/layers.py), or None: not a home's id, or homes off."""
        if self.layers is None:
            return None
        return await getattr(self.layers, name)(*args, **kwargs)

    async def _first_message(self, session_id: str, prompt: str | None) -> None:
        """A new chat's first message (start, hand-off), sent as any typed turn is: through the chat's own lane."""
        if not prompt or not prompt.strip():
            return
        receipt = await self._chat.send(session_id, prompt)
        if not receipt.ok:
            raise OrcaCallError(receipt.error or "The first message didn't go.")

    async def deselect(self) -> None:
        """No chat (hiding the chat the voice is on, with no chat in view). The lane lets go, and
        the event stream says chat_selected with no chat: every page's lane empties and its turns stop speaking."""
        if self._sel is None:
            return
        left = self._sel.chat.session_id
        self._sel = None
        self._epoch += 1
        self._wake.set()
        self.on_view_change()
        logger.info("lane: let go of %s (no chat in view)", left)
        self._emit(ChatSelected(chat=None, items=[]))

    async def select(self, session_id: str) -> ChatInfo:
        session_id = (session_id or "").strip()
        if self.allowed is not None and session_id not in self.allowed:
            raise ChatNotAllowed(f"{session_id or '<empty>'} is outside FIRE_ALLOWED_CHATS")
        if self._sel is not None and self._sel.chat.session_id == session_id:
            return self._sel.chat
        chats = await self.list_chats()
        chat = next((c for c in chats if c.session_id == session_id), None)
        try:
            if chat is None and self.layers is not None and self.layers.names_home(session_id) and await self.layers.reach(session_id):
                chat = next((c for c in await self.list_chats() if c.session_id == session_id), None)
            if chat is None:
                raise ChatNotFound(session_id)
            page = await self._chat.history(session_id, BASELINE_LIMIT)
        except AppAway as exc:  # that its app isn't connected is said over the chat (watch.py), once
            raise ChatNotFound(session_id, coming=exc.coming) from exc
        live = _active_live_chat(session_id)
        if live is not None:
            page = _live_overlay(page, live)
        self._replace_selection(chat, page, live=live is not None,
                                journal_epoch=(live.get("cursor") or {}).get("epoch") if live else None)
        self._ensure_poller()
        self._wake.set()
        return chat

    def _replace_selection(self, chat: ChatInfo, page: dict, *, live: bool,
                           journal_epoch: str | None) -> None:
        before = self.selected
        self._epoch += 1
        sel = _Selection(chat=chat)
        for item in page.get("items") or []:
            item_id = item.get("itemId")
            if not item_id:
                continue
            sel.items[item_id] = item
            sel.seen[item_id] = item_change_key(item, item_text(item))
            sel.baseline.add(item_id)
            body = item.get("body") or {}
            if body.get("kind") == "turn":
                sel.known_turns.add(item_id)
            scope = item.get("turnScope") or {}
            if scope.get("kind") == "turn" and scope.get("turnItemId"):
                # A baseline child names a baseline turn, even one outside the window.
                sel.known_turns.add(scope["turnItemId"])
                sel.baseline.add(scope["turnItemId"])
            if body.get("kind") == "message" and body.get("role") == "assistant":
                sel.assistant_text[item_id] = item_text(item)
        latest = page.get("latestTurn") or {}
        if latest.get("itemId"):
            sel.known_turns.add(latest["itemId"])
            sel.baseline.add(latest["itemId"])
            sel.latest_turn_id = latest["itemId"]
            sel.latest_turn = latest
        sel.working = bool(page.get("working"))
        sel.actionable = tuple(page.get("actionablePromptIds") or ())
        sel.live_requests = bool(page.get("liveRequests"))
        sel.queue = queue_of(page)
        running = latest.get("itemId")
        if running and sel.working and _turn_running(latest.get("turn") or {}):
            # A reply still being written when its chat is selected is
            # followed like a turn begun after it (its text grows, it ends), so the voice socket that opens on it
            # can speak it. Not a new turn: no TurnStarted; its text so far stays as the baseline read it.
            sel.baseline.discard(running)
            sel.turns[running] = _Turn(running)
        self._sel = sel
        if before != chat:
            self.on_view_change()
        sel.live = live
        sel.journal_epoch = journal_epoch
        sel.telling = page.get("telling")
        logger.info("lane: selected %s (%s), baseline %d items", chat.session_id, chat.agent, len(sel.baseline))
        self._emit(ChatSelected(chat=chat, items=self.snapshot_items()))
        self._emit(ChatState(chat.session_id, sel.working, sel.actionable, self.current_turn_item_id()))
        self._emit(QueueChanged(chat.session_id, sel.queue))
        if (approval := self.pending_approval()) is not None:
            self._emit(ApprovalPending(chat.session_id, approval))

    @property
    def queue(self) -> dict:
        """Orca's queued cards for the selected chat, as the last page had them."""
        return self._sel.queue if self._sel is not None else dict(EMPTY_QUEUE)

    def _is_selected(self, session_id: str) -> bool:
        return self._sel is not None and self._sel.chat.session_id == session_id

    async def chat_queue(self, session_id: str) -> dict:
        """Orca's queued cards for one chat: the selected one's as the lane last read them, any other chat's from one
        history read (A11: a pane that isn't selected acts on its own chat's cards). ChatNotAllowed outside the
        allowlist; OrcaCallError / OrcaUnavailable propagate."""
        self._require_allowed(session_id)
        if self._is_selected(session_id):
            return self._sel.queue
        return queue_of(await self._chat.history(session_id, 1))

    async def _has_card(self, session_id: str, message_id: str) -> bool:
        queue = await self.chat_queue(session_id)
        return any(card.get("messageId") == message_id for card in queue["queuedMessages"])

    def _acted(self, session_id: str) -> None:
        """The selected chat's poller reads the change at once; a watched chat's pane sees it on its next watch read."""
        if self._is_selected(session_id):
            self._last_submit = time.monotonic()
            self._wake.set()

    async def queued_message(self, session_id: str, action: Literal["send", "delete"], message_id: str) -> bool:
        """A queued card's Send/Steer or Delete, through Orca, for any chat a pane shows. False when it
        isn't that chat's card now; ChatNotAllowed outside the allowlist; OrcaCallError / OrcaUnavailable propagate."""
        if not await self._has_card(session_id, message_id):
            return False
        await self._chat.queued_message(session_id, action, message_id)
        self._acted(session_id)
        return True

    async def queued_message_write(self, session_id: str, action: str, message_id: str, fields: dict) -> dict | None:
        """A queued card's Move, Update or edit hold, through Orca, for any chat a pane shows: Orca's
        answer. None when it isn't that chat's card now; OrcaCallError / OrcaUnavailable propagate."""
        if not await self._has_card(session_id, message_id):
            return None
        result = await self._chat.queued_message(session_id, action, message_id, fields)
        if self._is_selected(session_id):
            self._wake.set()
        return result

    async def queue_resume(self, session_id: str) -> bool:
        """Orca's Resume on a paused queue, for any chat a pane shows; Orca answers a queue that is no
        longer paused with ``resumed: false``, which is not an error. ChatNotAllowed outside the allowlist."""
        self._require_allowed(session_id)
        await self._chat.queued_message(session_id, "resume", "")
        if self._is_selected(session_id):
            self._wake.set()
        return True

    async def queues_follow_ups(self) -> bool:
        """Orca's own setting: do words sent while a turn runs wait as its queued card? On if unreadable."""
        try:
            session = self.selected
            if session is None or self.layers is None or not self.layers.names_home(session.session_id):
                override = self.orca_follow_up_override()
                if override is not None:
                    return override
            return await self._chat.queue_follow_ups()
        except Exception:  # noqa: BLE001 - Orca's default
            return True

    async def _carry_on(self, sel, text: str, *, origin: Literal["voice", "typed"], queue: bool,
                        attachments) -> SendReceipt | None:
        """Read-only chats carry on here: a send into a read-only chat of another app that offers
        ``continue`` goes into a live copy with its whole history, the app's own chat untouched. The lane moves to the
        copy (the page's pane, focus and voice follow it), the words go in as an ordinary turn, and one line says so.
        None when this chat isn't one (Orca's, writable, or its app can't: the send's own refusal then says why)."""
        session_id = sel.chat.session_id
        # Zero rules: nothing here decides whether the app can; a chat its app marks
        # read-only always asks it to carry on, and whatever comes back is shown as it is.
        if self.layers is None or not self.layers.names_home(session_id) or not hasattr(self._chat, "read_only_reason"):
            return None
        try:
            if not await self._chat.read_only_reason(session_id):
                return None
        except (OrcaUnavailable, OrcaCallError):  # its app was disconnected: the send's own refusal says so
            return None
        try:
            copy = await self.layers.carry_on(session_id)
            await self.select(copy["sessionId"])
        except NotOffered:
            return None
        except (OrcaUnavailable, OrcaCallError, ChatNotFound) as exc:  # the app couldn't: said in its words, nothing sent
            logger.warning("lane: %s couldn't carry on (%s)", session_id, exc)
            return SendReceipt(ok=False, client_operation_id="", user_item_id="",
                               error=f"This chat is read-only in its app, and it couldn't be carried on here: {exc}", worded=True)
        self._emit(LaneNotice("info", f"Carried on in a live copy, {copy['title']}. {copy['app']}'s own chat is untouched.",
                              "continued"))
        logger.info("lane: %s carried on in %s (%s)", session_id, copy["sessionId"], origin)
        return await self.submit(text, origin=origin, queue=queue, attachments=attachments)

    def _users_turn(self, session_id: str) -> None:
        self.user_turns.mark(session_id)
        if not agent_request.get():
            self.on_user_turn()
            self.person_wrote(session_id)

    async def submit(self, text: str, *, origin: Literal["voice", "typed"], queue: bool = False,
                     attachments: list | None = None) -> SendReceipt:
        """Exactly one agentSession.send. Never retried. ``queue``: Orca's
        ``queue-if-active`` delivery. ``attachments``: Orca store paths, sent as
        Orca's composer sends them (``OrcaChat.send``)."""
        sel = self._sel
        if sel is None:
            return SendReceipt(ok=False, client_operation_id="", user_item_id="", error=NO_CHAT)
        carried = await self._carry_on(sel, text, origin=origin, queue=queue, attachments=attachments)
        if carried is not None:
            return carried
        self._last_submit = time.monotonic()
        if attachments:
            receipt = await self._chat.send(sel.chat.session_id, self.told(text, attachments), queue=queue,
                                            attachments=list(attachments))
        else:
            receipt = await self._chat.send(sel.chat.session_id, text, queue=queue)
        logger.info(
            "lane: submit origin=%s chat=%s ok=%s chars=%d%s%s%s",
            origin, sel.chat.session_id, receipt.ok, len(text),
            f" attachments={len(attachments)}" if attachments else "",
            " queued" if receipt.queued else "",
            f" error={receipt.error}" if receipt.error else "",
        )
        if receipt.ok:
            self._users_turn(sel.chat.session_id)
        if receipt.ok and receipt.user_item_id and self._sel is sel:
            self._record_origin(sel, receipt.user_item_id, origin)
        self._last_submit = time.monotonic()
        self._wake.set()
        return receipt

    async def submit_to(self, session_id: str, text: str, *, origin: Literal["voice", "typed"], queue: bool = False,
                        attachments: list | None = None) -> SendReceipt:
        """One agentSession.send into one named chat: the selected one through ``submit``, any other chat a pane shows
        directly (an utterance that began in a pane finishes there after another pane was clicked; a Not sent row's
        Send here). Never retried; outside the allowlist it is refused, nothing sent."""
        if self._is_selected(session_id):
            return await self.submit(text, origin=origin, queue=queue, attachments=attachments)
        try:
            self._require_allowed(session_id)
        except ChatNotAllowed as exc:
            return SendReceipt(ok=False, client_operation_id="", user_item_id="", error=str(exc))
        if attachments:
            receipt = await self._chat.send(session_id, self.told(text, attachments), queue=queue, attachments=list(attachments))
        else:
            receipt = await self._chat.send(session_id, text, queue=queue)
        if receipt.ok:
            self._users_turn(session_id)
        logger.info(
            "lane: submit origin=%s chat=%s (not selected) ok=%s chars=%d%s%s%s",
            origin, session_id, receipt.ok, len(text),
            f" attachments={len(attachments)}" if attachments else "",
            " queued" if receipt.queued else "",
            f" error={receipt.error}" if receipt.error else "",
        )
        return receipt

    async def pending_approvals_in(self, session_id: str) -> list[ApprovalView]:
        """Every approval one chat has parked, oldest first: the selected chat's as the lane holds them, any other
        chat's from one history read (a voice socket's own chat after another pane was clicked)."""
        if self._is_selected(session_id):
            return self.pending_approvals()
        page = await self.history(session_id, APPROVAL_READ_LIMIT)
        actionable = set(page.get("actionablePromptIds") or ())
        sel = _Selection(chat=ChatInfo(session_id, "", "", "", None, True))
        sel.live_requests = bool(page.get("liveRequests"))
        for item in page.get("items") or []:
            if item.get("itemId") in actionable:
                sel.items[item["itemId"]] = item
        views = [v for v in (self._approval_view(sel, i) for i in sel.items) if v is not None]
        return sorted(views, key=lambda v: v.sequence)

    def latest_finished_turn(self) -> tuple[str, int | None] | None:
        """The selected chat's newest turn, if Orca says it finished: (turn item id, finished at, ms)."""
        sel = self._sel
        latest = sel.latest_turn if sel is not None else {}
        body = latest.get("turn") or {}
        turn_id = latest.get("itemId")
        if not turn_id or not _turn_completed(body):
            return None
        finished = body.get("completedAt")
        return turn_id, finished if isinstance(finished, (int, float)) and not isinstance(finished, bool) else None

    def turn_sequence(self, turn_item_id: str) -> int | None:
        """The Orca ``sequence`` of one of the selected chat's turn items, if the lane has seen it.

        Speech identity is derived from it (``fire_engine.speech_log``); a turn whose item never
        reached the lane (a synthetic turn, or one only named by ``latestTurn``) has none.
        """
        sel = self._sel
        raw = sel.items.get(turn_item_id) if sel is not None else None
        if not raw or (raw.get("body") or {}).get("kind") != "turn":
            return None
        sequence = raw.get("sequence")
        return sequence if isinstance(sequence, int) and not isinstance(sequence, bool) else None

    def current_turn_item_id(self) -> str | None:
        """The open turn's item id (Fire's /api/cancel ``turnId``), or None when idle."""
        sel = self._sel
        if sel is None:
            return None
        open_turns = [t.turn_item_id for t in sel.turns.values() if not t.ended and not t.synthetic]
        if open_turns:
            return open_turns[-1]
        return sel.latest_turn_id if sel.working else None

    def open_turn_texts(self, session_id: str) -> tuple[str, list[tuple[str, str]]] | None:
        """The selected chat's open turn and its assistant items' text so far, in Orca's order.

        For a voice socket opening mid-reply: the text the lane has already
        emitted (or, for a turn running at selection, read), so the turn's later ``AssistantText`` continues it.
        None for another chat, when no turn is open, or for a synthetic turn (no turn item to scope its items).
        """
        sel = self._sel
        if sel is None or sel.chat.session_id != session_id:
            return None
        open_turns = [t for t in sel.turns.values() if not t.ended and not t.synthetic]
        if not open_turns:
            return None
        turn_id = open_turns[-1].turn_item_id
        items = sorted(
            (i for i in sel.items.values()
             if (i.get("turnScope") or {}).get("turnItemId") == turn_id
             and (i.get("body") or {}).get("kind") == "message" and (i.get("body") or {}).get("role") == "assistant"),
            key=lambda i: i.get("sequence") or 0,
        )
        return turn_id, [(i["itemId"], sel.assistant_text.get(i["itemId"], "")) for i in items]

    async def cancel(self) -> dict:
        """Stop the work: agentSession.cancel, only when the chat is working."""
        sel = self._sel
        if sel is None:
            return {"cancelled": False, "reason": "idle"}
        session_id = sel.chat.session_id
        try:
            page = await self._chat.history(session_id, 1)
            if not page.get("working"):
                return {"cancelled": False, "reason": "idle"}
            result = await self._chat.cancel(session_id)
        except (OrcaUnavailable, OrcaCallError) as exc:
            logger.warning("lane: cancel failed: %s", exc)
            return {"cancelled": False, "reason": "error", "detail": str(exc)}
        self._last_submit = time.monotonic()  # watch the interruption land at the fast rate
        self._wake.set()
        value = result.get("value") if isinstance(result.get("value"), dict) else result
        return {"cancelled": bool(value.get("cancelled"))}

    async def barge(self) -> bool:
        """Voice's barge-in on an agent Orca runs in a terminal: Esc into its PTY, its CLI's own interrupt
        (terminal_agents.py). A chat keeps working, as before (only the speech stops). True when Esc went."""
        sel = self._sel
        if sel is None or not terminal_agents.handle_of(sel.chat.session_id):
            return False
        try:
            await self._chat.cancel(sel.chat.session_id)
        except (OrcaUnavailable, OrcaCallError) as exc:
            logger.warning("lane: barge-in Esc failed: %s", exc)
            return False
        logger.info("lane: barge-in sent Esc to %s", sel.chat.session_id)
        self._wake.set()
        return True

    def pending_approvals(self) -> list[ApprovalView]:
        """Every approval the selected chat has parked (page.actionablePromptIds), oldest first."""
        sel = self._sel
        if sel is None:
            return []
        views = [v for v in (self._approval_view(sel, i) for i in sel.actionable) if v is not None]
        return sorted(views, key=lambda v: v.sequence)

    def pending_approval(self) -> ApprovalView | None:
        """The one on the card, and the one a spoken answer is for: the oldest."""
        views = self.pending_approvals()
        return views[0] if views else None

    async def answer_approval(self, item_id: str, option_id: str, words: str = "") -> bool:
        """Answer one parked approval with the item's current revision; ``words`` as ``_answer`` sends them.

        False when the request is no longer actionable here; OrcaCallError /
        OrcaUnavailable propagate so the caller can say what went wrong.
        HomeWriteRefused for an agent's call.
        """
        _users_alone(APPROVAL_IS_THE_USERS)
        sel = self._sel
        if sel is None or item_id not in sel.actionable or item_id not in sel.items:
            return False
        try:
            await self._answer(sel.chat.session_id, sel.items[item_id], item_id, option_id, words)
        finally:
            self._last_submit = time.monotonic()
            self._wake.set()
        return True

    async def _answer(self, session_id: str, item: dict, item_id: str, option_id: str, words: str) -> None:
        """One answer, with the user's own ``words`` when they wrote any (what the agent should do instead). They go in the
        answer of a request that takes them (``declineFeedback``) and as the chat's next message after any other, as Orca's
        own card sends them. ValueError for words with another choice than the one refusing just this request."""
        body = item.get("body") or {}
        if words and not any(o.get("id") == option_id and o.get("intent") == "reject_once" for o in body.get("options") or [] if isinstance(o, dict)):
            raise ValueError("Words go with the choice that says no to this request.")
        inside = words and body.get("declineFeedback") is True
        await self._chat.respond_approval(session_id, item_id, item.get("revision"), option_id, **({"words": words} if inside else {}))
        if words and not inside:
            try:
                receipt = await self.submit_to(session_id, words, origin="typed")
            except (OrcaCallError, OrcaUnavailable) as exc:
                raise WordsNotSent(str(exc)) from exc
            if not receipt.ok:
                raise WordsNotSent(receipt.error or "Not sent")

    async def answer_approval_in(self, session_id: str, item_id: str, option_id: str, words: str = "") -> bool:
        """Answer one chat's parked approval, the selected chat's or one a pane shows beside it, with the
        item's current revision and the user's ``words`` (``_answer``). False when it is no longer waiting; ValueError when
        ``option_id`` is not one of its choices; ChatNotAllowed outside the allowlist; HomeWriteRefused for an agent's call;
        WordsNotSent when the answer went and its words didn't; OrcaCallError / OrcaUnavailable propagate."""
        _users_alone(APPROVAL_IS_THE_USERS)
        self._require_allowed(session_id)
        if self._is_selected(session_id):
            pending = next((v for v in self.pending_approvals() if v.item_id == item_id), None)
            if pending is not None:
                if option_id not in {o["id"] for o in pending.options}:
                    raise ValueError(f"{option_id!r} is not one of this request's options.")
                return await self.answer_approval(item_id, option_id, words)
            if "~" not in session_id:
                return False
            # A home's event stream can see the approval before this door's poller does.
        page = await self.history(session_id, APPROVAL_READ_LIMIT)
        raw = next((i for i in page.get("items") or [] if i.get("itemId") == item_id), None)
        body = (raw or {}).get("body") or {}
        if raw is None or body.get("kind") != "approval" or item_id not in (page.get("actionablePromptIds") or ()):
            return False
        if option_id not in {o.get("id") for o in body.get("options") or [] if isinstance(o, dict)}:
            raise ValueError(f"{option_id!r} is not one of this request's options.")
        await self._answer(session_id, raw, item_id, option_id, words)
        return True

    async def close(self) -> None:
        orca_live.remove_hook(self.on_live)
        if self._poller is not None:
            self._poller.cancel()
            try:
                await self._poller
            except asyncio.CancelledError:
                pass
            self._poller = None

    # ── poller ──────────────────────────────────────────────────────────────

    def on_live(self, hub, frame: dict) -> None:
        """A frame from Orca's live streams (orca_live hook): the selected chat's journal is applied as it arrives."""
        sel = self._sel
        if sel is None or not self._has_owner():
            return
        sid = sel.chat.session_id
        kind = frame.get("type")
        if ((kind == "stream" and frame.get("key") == "chat:" + sid and frame.get("state") != "open")
                or (kind == "runtime" and frame.get("restarted"))):
            sel.live = False
            if sel.live_requests and sel.actionable:
                sel.actionable = ()
                self._emit(ChatState(sid, sel.working, (), self.current_turn_item_id()))
            self._wake.set()  # the poller reads again now
        elif kind == "chat" and (frame.get("sessionId") or (frame.get("chat") or {}).get("sessionId")) == sid:
            chat = hub.state.chats.get(sid)
            if chat is None:
                return
            self.reachable = True
            epoch = (chat.get("cursor") or {}).get("epoch")
            if frame.get("reset") or (sel.journal_epoch is not None and epoch and epoch != sel.journal_epoch):
                self._replace_selection(sel.chat, live_page(chat), live=True, journal_epoch=epoch)
                return
            sel.journal_epoch = epoch
            sel.live = True
            self.apply_page(live_page(chat, held=sel.items))

    def _ensure_poller(self) -> None:
        if self._poller is None or self._poller.done():
            self._poller = asyncio.create_task(self._poll_loop(), name="fire-lane-poller")

    def _emit(self, event) -> None:
        for queue in list(self._subscribers):
            queue.put_nowait(event)

    async def _sleep(self, seconds: float) -> None:
        try:
            await asyncio.wait_for(self._wake.wait(), timeout=seconds)
        except TimeoutError:
            pass

    def _interval(self) -> float:
        fast = self.working or (time.monotonic() - self._last_submit) < FAST_AFTER_SUBMIT_S
        return POLL_FAST_S if fast else POLL_SLOW_S

    async def _poll_loop(self) -> None:
        unreachable = False
        refused: str | None = None
        while True:
            self._wake.clear()
            sel = self._sel
            if sel is None or not self._has_owner():
                await self._wake.wait()
                continue
            epoch = self._epoch
            live_chat = _active_live_chat(sel.chat.session_id)
            if live_chat is None:
                sel.live = False  # the engine closed the live connection, or no page has the chat on screen now
            elif not sel.live:
                self.on_live(orca_live.hub(), {"type": "chat", "sessionId": sel.chat.session_id})
                sel = self._sel
            if sel.live:  # the live journal feeds it (on_live); only the stale-turn reads stay here
                try:
                    await self.refresh_stale_turns()
                except Exception:
                    logger.exception("lane: could not refresh stale turns")
                await self._sleep(POLL_SLOW_S)
                continue
            try:
                page = await self._chat.history(sel.chat.session_id, HISTORY_LIMIT)
                if (retold := page.get("telling") != sel.telling):  # its app started again: the same turns, other ids
                    page = await self._chat.history(sel.chat.session_id, max(BASELINE_LIMIT, len(sel.items)))
            except OrcaUnavailable:
                live = orca_live.hub()
                if orca_connection.available(live) and split_chat_id(sel.chat.session_id) is None:
                    # One failed read is not an outage: the paired status stream says whether Orca is reachable.
                    self.reachable = orca_connection.connected(live)
                    await self._sleep(POLL_RETRY_S)
                    continue
                self.reachable = False
                if not unreachable:
                    unreachable = True
                    logger.warning("lane: %s", UNREACHABLE_TEXT)
                    self._emit(LaneNotice("error", UNREACHABLE_TEXT))
                await self._sleep(POLL_RETRY_S)
                continue
            except OrcaCallError as exc:  # refused in words (its app was disconnected): one line, not one every second
                if refused != str(exc):
                    refused = str(exc)
                    logger.warning("lane: history read refused: %s", exc)
                await self._sleep(POLL_RETRY_S)
                continue
            except Exception:
                logger.exception("lane: history read failed")
                await self._sleep(POLL_RETRY_S)
                continue
            self.reachable = True
            unreachable = False
            refused = None
            if epoch == self._epoch and self._sel is sel and not sel.live and self._has_owner():
                try:
                    if retold:
                        self._replace_selection(sel.chat, page, live=False, journal_epoch=None)
                        continue
                    self.apply_page(page)
                    await self.refresh_stale_turns()
                except Exception:
                    logger.exception("lane: could not apply history page")
            await self._sleep(self._interval())

    async def refresh_stale_turns(self) -> None:
        """Read again, once each, the turn items the last page left held as running though they ended.

        The poller reads a HISTORY_LIMIT tail, so a long turn's own item scrolls out of it while the turn runs and
        its final revision was never seen: the page (and every reload's snapshot) drew it as running for good.
        """
        sel = self._sel
        if sel is None or not sel.stale_turns:
            return
        stale, sel.stale_turns = sel.stale_turns[:STALE_TURN_REFRESH_MAX], sel.stale_turns[STALE_TURN_REFRESH_MAX:]
        for item_id in stale:
            held = sel.items.get(item_id) or {}
            sel.refreshed[item_id] = held.get("revision")
            sequence = held.get("sequence")
            if not isinstance(sequence, int):
                continue
            try:
                fresh = await self._chat.item_at(sel.chat.session_id, sequence)
            except Exception:  # noqa: BLE001 - the next page may carry it; nothing else depends on this read
                continue
            if self._sel is not sel or not fresh or fresh.get("itemId") != item_id:
                continue
            if fresh.get("revision") == held.get("revision") and fresh.get("body") == held.get("body"):
                continue
            sel.items[item_id] = fresh
            sel.seen[item_id] = (fresh.get("revision"), len(item_text(fresh)))
            self._emit(ItemChanged(sel.chat.session_id, self._view(sel, fresh), False))

    # ── diffing (synchronous; one page at a time) ───────────────────────────

    def apply_page(self, page: dict, *, now: float | None = None) -> None:
        sel = self._sel
        if sel is None:
            return
        now = time.monotonic() if now is None else now
        sid = sel.chat.session_id
        live_requests = bool(page.get("liveRequests"))
        previous_approval = self.pending_approval()
        sel.live_requests = live_requests
        items = sorted(
            (i for i in page.get("items") or [] if i.get("itemId")),
            key=lambda i: (i.get("sequence") or 0),
        )

        # Turns announced only by page.latestTurn (its item may have scrolled out of
        # the tail window during a long turn) are tracked like turn items.
        page_ids = {i["itemId"] for i in items}
        latest = page.get("latestTurn") or {}
        latest_id = latest.get("itemId")
        if latest_id:
            sel.latest_turn_id = latest_id
            sel.latest_turn = latest
        if latest_id and not any(i.get("itemId") == latest_id for i in items):
            self._observe_turn(sel, latest_id, latest.get("turn") or {})

        for item in items:
            item_id = item["itemId"]
            body = item.get("body") or {}
            kind = body.get("kind")
            text = item_text(item)
            key = item_change_key(item, text)
            prior = sel.seen.get(item_id)
            is_new = prior is None
            sel.items[item_id] = item
            if kind == "turn":
                self._observe_turn(sel, item_id, body)
            turn_id = self._turn_of(sel, item, now)
            if is_new and turn_id is not None:
                self._close_earlier_assistant(sel, turn_id, item)
            if is_new and kind == "message" and body.get("role") == "user":
                self._match_origin(sel, item_id)
            if prior != key:
                sel.seen[item_id] = key
                self._emit(ItemChanged(sid, self._view(sel, item), is_new))
            if kind == "message" and body.get("role") == "assistant" and turn_id is not None:
                self._assistant_growth(sel, turn_id, item_id, text)

        working = bool(page.get("working"))
        actionable = tuple(page.get("actionablePromptIds") or ())
        queue = queue_of(page)
        if queue != sel.queue:
            sel.queue = queue
            self._emit(QueueChanged(sid, queue))

        # Turn ends: drain open assistant items, then TurnEnded.
        for turn in list(sel.turns.values()):
            if turn.ended:
                continue
            if turn.synthetic:
                if working:
                    turn.quiet_since = None
                    continue
                if turn.quiet_since is None:
                    turn.quiet_since = now
                if now - turn.quiet_since < SYNTHETIC_TURN_QUIET_S:
                    continue
                self._end_turn(sel, turn, "completed", "success")
                continue
            if latest_id == turn.turn_item_id:
                body = latest.get("turn") or {}
            else:
                body = (sel.items.get(turn.turn_item_id) or {}).get("body") or {}
            if _turn_completed(body):
                self._end_turn(sel, turn, body.get("state"), body.get("outcome"))
            elif items and latest_id and turn.turn_item_id != latest_id and turn.turn_item_id not in page_ids:
                # A newer turn is the latest one and this turn's item scrolled out of the
                # tail window: Orca runs one turn at a time, so this one is over.
                self._end_turn(sel, turn, body.get("state"), body.get("outcome"))

        # Against frozen "Working for 0s" bars: a turn item this lane holds as running, outside
        # this tail page and not the turn running now, ended where the poller could not see it. Read it again.
        latest_running = bool(latest_id) and _turn_running(latest.get("turn") or {})
        sel.stale_turns = [
            item_id for item_id, held in sel.items.items()
            if (held.get("body") or {}).get("kind") == "turn" and _turn_running(held.get("body") or {})
            and item_id not in page_ids and not (item_id == latest_id and latest_running)
            and sel.refreshed.get(item_id) != held.get("revision")
        ]

        if working != sel.working or actionable != sel.actionable:
            previous = sel.actionable
            sel.working = working
            sel.actionable = actionable
            self._emit(ChatState(sid, working, actionable, self.current_turn_item_id()))
            for item_id in previous:
                if item_id not in actionable:
                    raw = sel.items.get(item_id) or {}
                    resolution = (raw.get("body") or {}).get("resolution") or {}
                    self._emit(ApprovalCleared(sid, item_id, resolution.get("selectedOptionId")))
        # The card is the one a spoken yes answers; the next one waiting comes when it is answered.
        approval = self.pending_approval()
        if approval is not None and approval != previous_approval:
            self._emit(ApprovalPending(sid, approval))

    # ── origin of this lane's user items ────────────────────────────────────

    def _view(self, sel: _Selection, item: dict) -> dict:
        view = view_item(item)
        if view.get("kind") == "message" and view.get("role") == "user":
            origin = sel.origins.get(item.get("itemId"))
            if origin is not None:
                view["origin"] = origin
        return view

    def _record_origin(self, sel: _Selection, user_item_id: str, origin: str) -> None:
        sel.origins[user_item_id] = origin
        if user_item_id in sel.items:
            # The poller saw the item before the send returned: re-publish it with its origin.
            self._emit(ItemChanged(sel.chat.session_id, self._view(sel, sel.items[user_item_id]), False))
        else:
            sel.unmatched_sends.append(user_item_id)

    def _match_origin(self, sel: _Selection, item_id: str) -> None:
        if item_id in sel.origins:
            if item_id in sel.unmatched_sends:
                sel.unmatched_sends.remove(item_id)
            return
        if item_id in sel.baseline or not sel.unmatched_sends:
            return
        # Orca named the item differently from the receipt: bind by appearance order.
        receipt_id = sel.unmatched_sends.pop(0)
        sel.origins[item_id] = sel.origins.pop(receipt_id)

    def _observe_turn(self, sel: _Selection, turn_item_id: str, body: dict) -> None:
        if turn_item_id in sel.known_turns:
            return
        sel.known_turns.add(turn_item_id)
        if turn_item_id in sel.baseline:
            return
        sel.turns[turn_item_id] = _Turn(turn_item_id)
        self._emit(TurnStarted(sel.chat.session_id, turn_item_id))

    def _turn_of(self, sel: _Selection, item: dict, now: float) -> str | None:
        """The post-baseline turn an item belongs to, or None (baseline / thread items)."""
        scope = item.get("turnScope") or {}
        body = item.get("body") or {}
        if scope.get("kind") == "turn" and scope.get("turnItemId"):
            turn_id = scope["turnItemId"]
            if turn_id not in sel.known_turns:
                # A child whose turn item we never saw: the turn began after the baseline.
                self._observe_turn(sel, turn_id, {})
            return turn_id if turn_id in sel.turns else None
        if (body.get("kind") == "message" and body.get("role") == "assistant" and item["itemId"] not in sel.baseline
                and not _names_a_producer(item) and not self._has_turn_items(sel)):
            # Runtime without turn items: one synthetic turn per burst of work. Never for a subagent's (or a
            # background task's) items, nor in a chat whose runtime has turn items
            # (an Explore subagent's thread items opened a phantom turn every ~2 s, and the real reply's speech
            # went out in a stale generation the page dropped).
            open_id = sel.synthetic_open
            if open_id is None or sel.turns[open_id].ended:
                sel.synthetic_counter += 1
                open_id = f"synthetic:{sel.synthetic_counter}"
                sel.synthetic_open = open_id
                sel.turns[open_id] = _Turn(open_id, synthetic=True)
                sel.known_turns.add(open_id)
                self._emit(TurnStarted(sel.chat.session_id, open_id))
            return open_id
        return None

    @staticmethod
    def _has_turn_items(sel: _Selection) -> bool:
        """Does this chat's runtime write turn items (Orca's ``latestTurn``, or any real turn seen)?"""
        return sel.latest_turn_id is not None or any(not t.synthetic for t in sel.turns.values())

    def _close_earlier_assistant(self, sel: _Selection, turn_id: str, new_item: dict) -> None:
        turn = sel.turns.get(turn_id)
        if turn is None:
            return
        for item_id in list(turn.open_assistant):
            if item_id != new_item["itemId"]:
                self._done(sel, turn, item_id)

    def _assistant_growth(self, sel: _Selection, turn_id: str, item_id: str, text: str) -> None:
        turn = sel.turns.get(turn_id)
        prev = sel.assistant_text.get(item_id, "")
        if text == prev:
            return
        sel.assistant_text[item_id] = text
        if not text.startswith(prev):
            logger.info("lane: assistant item %s rewritten; adopting new text without a delta", item_id[-24:])
            return
        if turn is None or turn.ended:
            return
        if item_id not in turn.open_assistant:
            turn.open_assistant.append(item_id)
        self._emit(AssistantText(sel.chat.session_id, turn_id, item_id, text[len(prev):], text))

    def _done(self, sel: _Selection, turn: _Turn, item_id: str) -> None:
        if item_id in turn.open_assistant:
            turn.open_assistant.remove(item_id)
        text = sel.assistant_text.get(item_id, "")
        sel.done_text[item_id] = text
        self._emit(AssistantItemDone(sel.chat.session_id, turn.turn_item_id, item_id, text))

    def _end_turn(self, sel: _Selection, turn: _Turn, state: str | None, outcome: str | None) -> None:
        for item_id in list(turn.open_assistant):
            self._done(sel, turn, item_id)
        turn.ended = True
        if sel.synthetic_open == turn.turn_item_id:
            sel.synthetic_open = None
        self._emit(TurnEnded(sel.chat.session_id, turn.turn_item_id, state, outcome))

    def _approval_view(self, sel: _Selection, item_id: str) -> ApprovalView | None:
        raw = sel.items.get(item_id)
        if raw is None:
            return None
        body = raw.get("body") or {}
        if body.get("kind") != "approval":
            return None
        if sel.live_requests and (body.get("resolution") or {}).get("state") != "pending":
            return None
        body, scope = orca_words(body), raw.get("turnScope") or {}
        return ApprovalView(
            item_id=item_id,
            revision=raw.get("revision"),
            title=str(body.get("title") or ""),
            detail=body.get("detail"),
            options=tuple(
                {"id": o.get("id"), "label": o.get("label"), **({"acpKind": o["acpKind"]} if o.get("acpKind") else {})}
                for o in body.get("options") or []
                if isinstance(o, dict)
            ),
            turn_item_id=scope.get("turnItemId"),
            sequence=raw.get("sequence") or 0,
        )
