"""Agents Orca runs in a terminal, as Fire's chats.

When Orca's "Open agents as" is Terminal, Orca's agent.launch starts the agent's own CLI in a terminal tab. That tab is
one session with two views in Orca: the terminal, and a chat view drawn from the CLI's own transcript
(terminal.toggleNativeChat flips the tab's viewMode). Fire lists such a tab as a chat whose id is ``agent:orca:<handle>``
(the terminal's handle): its terminal view attaches that PTY (terminal_routes.py), its chat view reads the transcript
through Orca's nativeChat.readSession, served on the chat's watch stream as Fire's own items, so Fire's transcript draws
it. Nothing is forked or copied: the same terminal, the same transcript.

Orca's session tabs say everything needed: ``launchAgent`` (the agent Orca started there), ``terminal`` (the handle),
``viewMode``, and ``agentStatus`` (state, the provider session and its transcript path, which the CLI's hooks report).
"""
from __future__ import annotations

import asyncio
import hashlib
import math
import re
import time
from typing import Any, AsyncIterator

from fire_engine.boxes.said import why
from fire_engine import platform_data

PREFIX = "agent:orca:"
#: How often an open chat view reads the transcript again while the stream is open.
POLL_S = 1.0
#: The newest messages a chat view reads (Orca's own cap is 2000).
LIMIT = 400
TREE_STATES = ("working", "waiting", "blocked", "done", "idle")
#: Fire's composer and voice type into the agent's PTY as one bracketed paste, then Enter, as a paste and a key would.
PASTE_START, PASTE_END, ENTER, ESC = "\x1b[200~", "\x1b[201~", "\r", "\x1b"
#: What Orca puts for an ESC in pasted words, so they can't end the paste themselves (sanitizeBracketedPasteText).
SHOWN_ESC = "\u241b"
#: Agents whose terminal takes a while over each pasted line (``submitLineSettleMsPerLine``, tui-agent-config.ts).
LINE_SETTLE_MS = {"antigravity": 45}
#: Agents that read a paste as single keys on Windows (``windowsInputRecordPasteNewline``): an Enter that comes before the
#: last key is a line break in the message.
KEY_READERS = frozenset({"codex", "muse"})
#: The longest Enter waits for such an agent (MAX_KEY_EVENT_BURST_SUBMIT_DELAY_MS, runtime-terminal-writer.ts).
KEY_READER_MAX_MS = 20_000
#: With no status from the agent's hooks, it is ready once its terminal has printed nothing for this long.
QUIET_S = 1.5
READY_POLL_S = 0.25
#: How long a send waits for the agent to finish its turn before it gives up.
READY_TIMEOUT_S = 600.0


class AgentGone(RuntimeError):
    """The terminal agent's tab is no longer open in its app."""


class SendRefused(RuntimeError):
    """Orca would not put the text into the agent's terminal; the message says why."""


#: Orca's reasons for refusing a guarded terminal.send (runtime-terminal-send-contract.ts ``refusedReason``), in words.
REFUSED = {"no-agent": "The agent has stopped", "permission": "The agent is asking for permission",
           "approval-unseen": "The agent may be asking for permission"}
REFUSED_OTHER = "The agent's terminal is not taking messages now"


def chat_id(handle: str) -> str:
    return PREFIX + handle


def handle_of(chat: str) -> str | None:
    """The terminal handle of a terminal agent's chat id, or None for any other chat."""
    return chat[len(PREFIX):] or None if isinstance(chat, str) and chat.startswith(PREFIX) else None


#: Orca 1.4.309's NATIVE_CHAT_SUPPORTED_AGENT_LIST (shared/native-chat/native-chat-agent-support.ts): the agents whose
#: transcript its chat view reads. An agent the user typed by hand in a terminal offers "Continue in chat" only for these.
NATIVE_CHAT_AGENTS = frozenset({"claude", "openclaude", "codex", "grok", "omp", "opencode", "opencode2", "zcode"})


def detected_agent(tab: dict) -> str | None:
    """The agent Orca's hooks report running in this terminal (agentStatus.agentType), launched or typed by hand."""
    agent = (tab.get("agentStatus") or {}).get("agentType")
    return agent if isinstance(agent, str) and agent else None


def agent_of(tab: dict) -> str:
    """The tab's agent in Orca's order (nativeChatAvailabilityAgent): the detected one, else the one Orca launched."""
    return detected_agent(tab) or str(tab.get("launchAgent"))


def is_agent_tab(tab: dict) -> bool:
    """A terminal tab with its live handle and an agent: one Orca launched there, or one its hooks detected that the
    user typed by hand (Orca offers "Continue in chat" on it when its chat view reads that agent)."""
    if tab.get("type") != "terminal" or not isinstance(tab.get("terminal"), str) or not tab["terminal"]:
        return False
    return bool(tab.get("launchAgent")) or detected_agent(tab) in NATIVE_CHAT_AGENTS


def title_of(tab: dict) -> str:
    status = tab.get("agentStatus") or {}
    for value in (tab.get("customTitle"), status.get("terminalTitle"), tab.get("title"), status.get("prompt")):
        if isinstance(value, str) and value.strip() and value.strip() != "Terminal":
            return value.strip()[:200]
    return agent_of(tab)


def chat_view(tab: dict, allowed: set[str] | None) -> dict:
    """The tree's chat row for a terminal agent's tab (orca_chat.build_tree)."""
    status = tab.get("agentStatus") or {}
    main = status.get("mainAgent") or {}
    ident = chat_id(tab["terminal"])
    state = status.get("state")
    session = status.get("providerSession") or {}
    return {
        "sessionId": ident,
        "title": title_of(tab),
        "agent": agent_of(tab),
        "state": state if state in TREE_STATES else "idle",
        "background": False,
        "outcome": main.get("outcome"),
        "lastActiveAt": status.get("updatedAt") or main.get("stateStartedAt"),
        "selectable": allowed is None or ident in allowed,
        "terminalAgent": {
            "home": "orca",
            "handle": tab["terminal"],
            "viewMode": tab.get("viewMode") if tab.get("viewMode") in ("chat", "terminal") else "terminal",
            "transcript": bool(session.get("id")),
            "sessionId": session.get("id") if isinstance(session.get("id"), str) else None,
        },
    }


#: Orca's words for an agent's access (its launch defaults' permission labels).
ACCESS_LABELS = {"ask": "Ask", "accept-edits": "Accept edits", "auto": "Auto", "full-access": "Full access",
                 "own": "Agent settings"}
#: A running CLI keeps the settings it started with: Fire shows them and changes none.
KEPT = "A terminal agent keeps the settings it started with."


def access_of(launch: dict, agent: str) -> str | None:
    """The access Orca starts this agent's terminals with (settings.getAgentLaunch: its own choice, else the default);
    None from an Orca that keeps permissions as text."""
    permission = launch.get("agentPermission") if isinstance(launch.get("agentPermission"), dict) else {}
    overrides = permission.get("overrides") if isinstance(permission.get("overrides"), dict) else {}
    choice = overrides.get(agent) if overrides.get(agent) not in (None, "default") else permission.get("default")
    return choice if isinstance(choice, str) and choice in ACCESS_LABELS else None


def options_view(tab: dict, access: str | None, modes: tuple[str, ...]) -> dict:
    """A terminal agent's settings for the strip below its terminal, read-only: the model its hooks report and the
    access Orca starts it with. Its effort is the CLI's own and unreported, so it is left out."""
    status = tab.get("agentStatus") or {}
    model = status.get("model") if isinstance(status.get("model"), str) and status.get("model") else None
    choices = [mode for mode in modes if mode in ACCESS_LABELS] or ([access] if access else [])
    if access and access not in choices:
        choices.append(access)
    return {
        "sessionId": chat_id(tab["terminal"]),
        "agent": agent_of(tab),
        "model": model,
        "effort": None,
        "fastMode": False,
        "permissionMode": None,
        "reportedPermissionMode": None,
        "permissionModes": [],
        "interactionMode": None,
        "planSupported": False,
        "modelEditable": False,
        "models": [{"id": model, "label": model, "isDefault": False, "efforts": [], "effortOptions": [],
                    "defaultEffort": None, "description": None, "supportsFastMode": False}] if model else [],
        "permission": {"key": "permissionMode", "title": KEPT, "value": access, "editable": False,
                       "choices": [{"value": mode, "label": ACCESS_LABELS[mode]} for mode in choices]} if access else None,
        "context": None,
        "contextUsage": None,
        "acceptsImages": False,
    }


def find_tab(snapshots: list[dict], handle: str) -> dict | None:
    for snapshot in snapshots:
        for tab in snapshot.get("tabs") or []:
            if is_agent_tab(tab) and tab["terminal"] == handle:
                return tab
    return None


def _item_id(message: dict, index: int) -> str:
    raw = message.get("id")
    key = raw if isinstance(raw, str) and raw else f"index:{index}"
    return "native:" + hashlib.sha1(key.encode()).hexdigest()[:20]


def _text(blocks: list) -> str:
    return "\n\n".join(block["text"] for block in blocks if isinstance(block, dict) and block.get("type") == "text"
                       and isinstance(block.get("text"), str) and block["text"])


def items_of(messages: list[dict], working: bool) -> list[dict]:
    """Orca's NativeChatMessages as Fire's ItemViews: each user message opens a turn; what follows it is that turn's."""
    items: list[dict] = []
    turn: dict | None = None
    for index, message in enumerate(messages):
        if not isinstance(message, dict):
            continue
        role = message.get("role")
        blocks = [block for block in message.get("blocks") or [] if isinstance(block, dict)]
        at = message.get("timestamp") if isinstance(message.get("timestamp"), (int, float)) else None
        ident = _item_id(message, index)
        if role == "user":
            text = _text(blocks)
            if not text:
                continue
            items.append({"itemId": ident, "revision": 0, "sequence": len(items), "kind": "message", "turnItemId": None,
                          "observedAt": at, "role": "user", "text": text,
                          "orca": {"body": {"kind": "message", "role": "user", "blocks": [{"type": "text", "text": text}]},
                                   "turnScope": {"kind": "thread"}, "observedAt": at}})
            turn = {"itemId": ident + ":turn", "revision": 0, "sequence": len(items), "kind": "turn", "turnItemId": None,
                    "observedAt": at, "turn": {"state": "completed", "outcome": "success"},
                    "orca": {"body": {"kind": "turn", "state": "completed", "outcome": "success", "userItemId": ident,
                                      "startedAt": at, "completedAt": at}, "turnScope": {"kind": "thread"},
                             "observedAt": at}}
            items.append(turn)
            continue
        scope = {"kind": "turn", "turnItemId": turn["itemId"]} if turn else {"kind": "thread"}
        within = turn["itemId"] if turn else None
        if turn is not None and at is not None:
            turn["orca"]["body"]["completedAt"] = at  # the turn ends with its last answer
        if role in ("assistant", "reasoning", "system"):
            text = _text(blocks)
            if text:
                items.append({"itemId": ident, "revision": 0, "sequence": len(items), "kind": "message",
                              "turnItemId": within, "observedAt": at, "role": "assistant", "text": text,
                              "orca": {"body": {"kind": "message", "role": "assistant",
                                                "blocks": [{"type": "text", "text": text}]},
                                       "turnScope": scope, "observedAt": at}})
            for number, block in enumerate(blocks):
                if block.get("type") == "tool-call":
                    name = str(block.get("name") or "tool")
                    items.append({"itemId": f"{ident}:tool:{number}", "revision": 0, "sequence": len(items),
                                  "kind": "tool-call", "turnItemId": within, "observedAt": at,
                                  "tool": {"name": name, "state": "completed", "exitCode": None, "summary": None},
                                  "orca": {"body": {"kind": "tool-call", "name": name, "state": "completed"},
                                           "turnScope": scope, "observedAt": at}})
    if working and turn is not None:
        turn["turn"] = {"state": "running", "outcome": None}
        turn["orca"]["body"].update(state="running", outcome=None)
        turn["orca"]["body"].pop("completedAt", None)
    return items


async def read(rpc_call, tab: dict) -> tuple[list[dict], bool]:
    """The agent's transcript as Fire's items, and whether it is at work now. No transcript yet: none."""
    status = tab.get("agentStatus") or {}
    session = status.get("providerSession") or {}
    working = status.get("state") == "working"
    if not session.get("id"):
        return [], working
    params: dict[str, Any] = {"agent": agent_of(tab), "sessionId": session["id"], "limit": LIMIT}
    if isinstance(session.get("transcriptPath"), str):
        params["transcriptPath"] = session["transcriptPath"]
    result = await rpc_call("nativeChat.readSession", params)
    return items_of(result.get("messages") or [], working), working


def raw_items(items: list[dict]) -> list[dict]:
    """The items of ``items_of`` as Orca's own journal items (the lane follows those: chat_lifecycle, lane.py). A turn's
    revision goes up when it ends, as Orca's does."""
    return [{"itemId": item["itemId"], "sequence": item["sequence"], "observedAt": item["observedAt"],
             "revision": 1 if item["kind"] == "turn" and item["turn"]["state"] == "completed" else 0,
             "body": item["orca"]["body"], "turnScope": item["orca"]["turnScope"]} for item in items]


async def history_page(rpc_call, tab: dict, limit: int) -> dict:
    """A terminal agent's page as agentSession.history answers for a chat: its transcript's tail, and whether it works."""
    items, working = await read(rpc_call, tab)
    return {"items": raw_items(items)[-max(1, limit):], "working": working, "actionablePromptIds": [],
            "queuedMessages": [], "queuePause": None, "nextQueuedMessageId": None, "epoch": "native:" + tab["terminal"]}


def chat_fields(tab: dict) -> dict:
    """What the lane knows of a chat (orca_chat.ChatInfo), for a terminal agent's tab."""
    status = tab.get("agentStatus") or {}
    return {"session_id": chat_id(tab["terminal"]), "title": title_of(tab), "agent": agent_of(tab),
            "state": status.get("state"), "is_active": bool(tab.get("isActive"))}


async def wait_ready(rpc_call, snapshots, handle: str, *, timeout_s: float = READY_TIMEOUT_S) -> dict:
    """The agent's tab, once it can take a message: its hooks say it is not working (Claude Code's and Codex's status, as Orca
    reads them), or, with no status, its terminal has been quiet for QUIET_S. AgentGone when its tab closed; TimeoutError
    after ``timeout_s``."""
    deadline = time.monotonic() + timeout_s
    while True:
        tab = find_tab(await snapshots(), handle)
        if tab is None:
            raise AgentGone("This terminal agent has ended.")
        state = (tab.get("agentStatus") or {}).get("state")
        if state:
            if state != "working":
                return tab
        else:
            shown = (await rpc_call("terminal.show", {"terminal": handle})).get("terminal") or {}
            last = shown.get("lastOutputAt")
            if not isinstance(last, (int, float)) or time.time() * 1000 - last >= QUIET_S * 1000:
                return tab
        if time.monotonic() >= deadline:
            raise TimeoutError("The agent is still working.")
        await asyncio.sleep(READY_POLL_S)


async def _type(rpc_call, handle: str, text: str, refused: str) -> None:
    """Text into the agent's PTY, only while an agent runs there and asks no permission: Orca checks both as it writes
    (``requireAgentStatus``), so nothing lands on a bare shell or answers a prompt. An Orca too old for the check ignores
    the field. SendRefused, ending in ``refused``, when Orca did not take it."""
    result = await rpc_call("terminal.send", {"terminal": handle, "text": text, "requireAgentStatus": "sendable"})
    sent = result.get("send") or {}
    if sent.get("accepted") is False:
        raise SendRefused(f"{REFUSED.get(sent.get('refusedReason'), REFUSED_OTHER)}, so your message {refused}.")


def paste_and_wait(text: str, agent: str, system: str | None) -> tuple[str, float]:
    """The words as one bracketed paste, and the seconds Enter waits after it, on ``system`` (where Orca runs). An Enter
    that comes while the terminal still takes the paste in becomes part of it, and the message stays typed and unsent:
    Windows' console takes longer than a Mac's or Linux's, and longer for a longer message. The numbers are Orca's
    (agent-prompt-injection.ts, runtime-terminal-writer.ts): platform_data.json, ``terminalPaste``."""
    rules = platform_data.terminal_paste(system)
    lines = len(re.split(r"\r\n|\r|\n", text))
    if rules["returnsForNewlines"]:  # as a real paste brings them: its console can read a bare LF as Enter
        text = re.sub(r"\r?\n", "\r", text)
    paste = PASTE_START + text.replace(ESC, SHOWN_ESC) + PASTE_END
    wait = rules["settleMs"] + math.ceil(len(paste.encode("utf-8", "replace")) / rules["bytesPerMs"])
    wait += lines * LINE_SETTLE_MS.get(agent, 0)
    if agent in KEY_READERS:
        wait = max(wait, min(wait + len(text) * rules["keyReaderMsPerCharacter"], KEY_READER_MAX_MS))
    return paste, wait / 1000


async def send(rpc_call, snapshots, handle: str, text: str, *, system=None) -> None:
    """Fire's composer or voice into the agent's PTY: once it is ready, the words as one bracketed paste, then Enter.
    ``system``: asks which system Orca runs on, as Node names it. Two writes, not one that holds Enter too: Orca checks
    the agent (``requireAgentStatus``) at each, and refuses that check on a write with both."""
    tab = await wait_ready(rpc_call, snapshots, handle)
    paste, wait = paste_and_wait(text, agent_of(tab), await system() if system else None)
    await _type(rpc_call, handle, paste, "was not sent")
    await asyncio.sleep(wait)
    await _type(rpc_call, handle, ENTER, "is typed in its terminal but not sent")


async def interrupt(rpc_call, handle: str) -> None:
    """Esc into the agent's PTY: what stops a turn in Claude Code and Codex (voice's barge-in, Stop)."""
    await rpc_call("terminal.send", {"terminal": handle, "text": ESC})


async def watch_frames(chat: str, snapshots, rpc_call, *, poll_s: float = POLL_S) -> AsyncIterator[dict | None]:
    """The chat's watch stream (/api/chats/<id>/watch): a snapshot, then each new or changed item and the working state,
    read again every ``poll_s`` while the stream is open; None after each read, for the caller to see its client is still
    there. ``snapshots``: the session tabs as they are now."""
    handle = handle_of(chat)
    seen: dict[str, dict] = {}
    working = None
    first = True
    while True:
        tab = find_tab(await snapshots(), handle) if handle else None
        if tab is None:
            yield {"event": "watch_error", "sessionId": chat, "error": "This terminal agent has ended."}
            return
        try:
            items, now_working = await read(rpc_call, tab)
            error = None
        except Exception as exc:  # noqa: BLE001 - Orca's refusal is shown in the pane, the stream stays open
            items, now_working, error = list(seen.values()), working, why(exc, "Orca didn’t answer")
        if first:
            yield {"event": "watch_snapshot", "sessionId": chat, "items": items, "working": bool(now_working),
                   "actionablePromptIds": [], "queue": {"queuedMessages": [], "queuePause": None,
                                                        "nextQueuedMessageId": None}, "error": error}
            first = False
        else:
            for item in items:
                if seen.get(item["itemId"]) != item:
                    yield {"event": "watch_item", "sessionId": chat, "item": item}
            gone = [ident for ident in seen if ident not in {item["itemId"] for item in items}]
            if gone and error is None:
                yield {"event": "watch_removed", "sessionId": chat, "itemIds": gone}
            if now_working != working:
                yield {"event": "watch_state", "sessionId": chat, "working": bool(now_working), "actionablePromptIds": []}
            if error:
                yield {"event": "watch_error", "sessionId": chat, "error": error}
        if error is None:
            seen = {item["itemId"]: item for item in items}
        working = now_working
        yield None  # a pause: the caller checks its client is still there
        await asyncio.sleep(poll_s)
