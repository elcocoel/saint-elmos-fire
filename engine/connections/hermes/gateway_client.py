"""Hermes' own gateway (``hermes-gateway-v1``) behind the calls the shared bridge makes of an ACP app.

One client per profile. ``hermes gateway attach --json`` says whether the installed Hermes has a gateway Fire can use; when
it does, the chats run on its socket, else on ``hermes acp`` as before (``AcpClient``). What the app says decides that,
never its version. What arrives is handed on in ACP's form, so everything after it (turns, tools, questions, approvals) is
the shared bridge's; what ACP has no word for (the queue, a turn begun elsewhere, a title, the archive) has its own call.

Fire opening starts nothing: a gateway that isn't running is started by the first chat opened or begun. A lost connection is
taken up again where it stopped: Hermes numbers what it sends, and sends what was missed."""
from __future__ import annotations

import asyncio
import collections
import contextlib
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
from urllib.parse import unquote, urlsplit

import websockets

from fire_engine.acp_client import AcpClient, AcpError
from fire_engine.cli_launch import launch
from fire_engine.desktop_platform import path_from_uri
from fire_engine.fire_folder import fire_folder
from saint_elmo_kit import approval_words
from saint_elmo_kit.tool_facts import FOUND

logger = logging.getLogger(__name__)

PROTOCOL = "hermes-gateway-v1"
#: What the gateway must say it does; without one of these Fire uses Hermes' ACP.
NEEDED = {"acp-editor-policy-v1", "durable-admission-v1", "event-replay-v1"}
#: A gateway that isn't running now, or not yet: it can be started.
NOT_RUNNING = ("absent", "starting", "draining")
#: One that is just going away, or can't be reached now: asked again for a moment.
NOT_NOW, NOT_NOW_S = ("inaccessible", "conflict"), 6
ATTACH_S, START_S, CALL_S = 10, 60, 30
#: The waits between tries to take up a lost connection; after the last one Hermes is left alone until it is needed.
AGAIN_S = (0.2, 0.5, 1, 2, 4, 8, 15)
MODELS_KEPT_S = 600
#: The question's own id in the form the card reads, and the words typed beside its choices.
ANSWER, TYPED = "answer", "answer_custom"
#: What Hermes' status line says, in an update's ``_meta``.
STATUS_LINE = "hermes/statusLine"
#: Where Hermes names a picture it kept, in the words of a tool's answer; and the fields of an answer that name one.
MEDIA = re.compile(r"MEDIA:([^\n\"]+?\.(?:png|jpe?g|gif|webp))(?![\w.])", re.I)
#: The lines of a stored message that name the images sent with it, as Hermes writes them for one model or another.
SENT = re.compile(r"@image:(.+)$|\[Image attached at: (.+)\]$")
RESULT_PICTURES = ("image_path", "screenshot_path")
#: JSON-RPC's own word for a request nobody here answers. Hermes then asks no longer, unless its own window can answer.
NO_SUCH_METHOD = -32601
IMAGES = ("image/png", "image/jpeg", "image/gif", "image/webp")

KINDS = {name: kind for kind, names in {
    "read": ("read_file", "skill_view", "skills_list", "browser_snapshot", "browser_vision", "browser_get_images", "vision_analyze"),
    "edit": ("write_file", "patch", "skill_manage"),
    "search": ("search_files",),
    "execute": ("terminal", "process", "execute_code", "browser_click", "browser_type", "browser_scroll", "browser_press",
                "browser_back", "delegate_task", "image_generate", "text_to_speech"),
    "fetch": ("web_search", "web_extract", "browser_navigate"),
}.items() for name in names}
#: The argument that says what a call is about, for a call read back from an old chat.
ABOUT = ("command", "path", "pattern", "query", "url", "goal", "name", "question", "action", "code", "text")
#: Where a tool's answer keeps the words the user reads.
WORDS = ("output", "content", "text", "summary", "message", "diff")

#: The "/" commands Hermes offers an editor over ACP, in its words.
COMMANDS = {
    "help": "List available commands", "model": "Show current model and provider, or switch models",
    "tools": "List available tools", "context": "Show conversation context usage", "reset": "Clear conversation history",
    "compress": "Compress conversation context", "steer": "Inject guidance into the currently running agent turn",
    "queue": "Queue a prompt to run after the current turn finishes", "usage": "Show token usage and rate limits",
    "status": "Show session, model, token, and context info", "version": "Show Hermes version",
    "title": "Show or set the session title", "undo": "Remove the last N user turns and their replies",
    "retry": "Resend the last user message",
}
EDITS = [("ask", "Default"), ("workspace_session", "Accept Edits"), ("session", "Don't Ask")]
RUNS_ON = ("model", "provider", "reasoning_effort", "edit_approval_policy", "service_tier")  # what a chat has, of Hermes' facts about it
#: The same choice under ACP's older name for it, which a chat's saved settings can hold.
MODES = {"ask": "default", "workspace_session": "accept_edits", "session": "dont_ask"}
EFFORTS = ("default", "none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra")
APPROVALS = {"once": ("allow_once", "allow_once"), "session": ("allow_session", "allow_always"),
             "always": ("allow_always", "allow_always"), "deny": ("deny", "reject_once")}
#: Hermes' short words for a refusal, as the user reads them; any other is shown as Hermes gives it.
REFUSALS = {
    "session_busy": "Hermes is still working in this chat.", "admission_started": "Hermes has already started this message.",
    "queue_full": "Hermes' queue for this chat is full.", "not_found": "Hermes no longer has this chat.",
    "gateway_draining": "Hermes is closing down. Try again in a moment.",
    "unknown_execution": "Hermes stopped during the last turn of this chat.",
}
#: How the id of a message begins that is sent as a turn of its own, not queued.
OWN = "fire-"
LOST = "Hermes stopped before this turn ended."


class GatewayError(AcpError):
    """Hermes refused: ``reason`` is its own word for it."""

    def __init__(self, reason, message=None):
        super().__init__(message or REFUSALS.get(reason) or str(reason))
        self.reason = reason


class ConnectionLost(AcpError):
    def __init__(self):
        super().__init__("The connection to Hermes was lost.")


class NotOffered(Exception):
    """This Hermes has no gateway Fire can use."""


# ── what Hermes sends, in ACP's form ──

def about(args):
    text = next((args[key] for key in ABOUT if isinstance(args.get(key), str) and args[key].strip()), "")
    text = " ".join(text.split())
    return text if len(text) <= 80 else text[:77] + "..."


def title_of(name, args, context=None):
    said = context if isinstance(context, str) and context.strip() else about(args)
    return f"{name}: {said}" if said else name


def said(result, diff=None):
    """The words a tool answered with, out of Hermes' record of it."""
    if isinstance(result, str):
        try:
            data = json.loads(result)
        except ValueError:
            return result
    else:
        data = result
    if isinstance(data, dict) and data.get("_multimodal"):
        parts = data["content"] if isinstance(data.get("content"), list) else []
        return "\n".join(part["text"] for part in parts if isinstance(part, dict) and isinstance(part.get("text"), str))
    if not isinstance(data, dict):
        return result if isinstance(result, str) else "" if data is None else json.dumps(data, ensure_ascii=False, indent=2)
    words = next((data[key] for key in WORDS if isinstance(data.get(key), str) and data[key].strip()), "")
    if not words and "exit_code" not in data and not data.get("error"):
        words = diff if isinstance(diff, str) and diff.strip() else json.dumps(data, ensure_ascii=False, indent=2)
    if data.get("error"):
        words = "\n".join(filter(None, (words, str(data["error"]))))
    if data.get("exit_code"):
        words = "\n".join(filter(None, (words, f"Exit code: {data['exit_code']}")))
    return words


def tool_start(tool, name, args, context=None):
    return {"sessionUpdate": "tool_call", "toolCallId": tool, "title": title_of(name, args, context),
            "kind": KINDS.get(name, "other"), "status": "pending", "rawInput": args}


def picture(address):
    """A picture as ACP's block: the bytes Hermes sends (a ``data:`` address), or the file it names."""
    if address.startswith("data:"):
        return {"type": "image", "data": address, "mimeType": address[5:].partition(";")[0]}
    with contextlib.suppress(ValueError):  # not a whole path
        if not address.startswith(("http:", "https:")):
            return {"type": "image", "uri": Path(path_from_uri(address) or address).as_uri(), "mimeType": mimetypes.guess_type(address)[0]}
    return None


def pictures(name, args, result):
    """What a tool gave its agent to see: in the answer itself while it is new; in a stored chat the files Hermes kept them in
    (``MEDIA:`` lines), or the one the tool is about (as its own window reads it, agent/terminal_image.py)."""
    data = result
    if isinstance(result, str):
        with contextlib.suppress(ValueError):
            data = json.loads(result)
    data = data if isinstance(data, dict) else {}
    parts = data["content"] if data.get("_multimodal") and isinstance(data.get("content"), list) else []
    found = [part["image_url"].get("url") for part in parts if isinstance(part, dict) and isinstance(part.get("image_url"), dict)]
    found = found or [path.replace("\\\\", "\\") for path in MEDIA.findall(result if isinstance(result, str) else "")]
    if not found:
        meta = data["meta"] if isinstance(data.get("meta"), dict) else {}
        named = [args.get("image_url")] if name == "vision_analyze" else [data.get("image")] if name == "image_generate" else []
        named += [source.get(key) for key in RESULT_PICTURES for source in (data, meta)]
        found = [path for path in named if isinstance(path, str) and path][:1]
    return [block for address in found if isinstance(address, str) and (block := picture(address))]


def found(name, result):
    """The pages its search found."""
    if name != "web_search" or not isinstance(result, (str, dict)):
        return []
    with contextlib.suppress(ValueError, AttributeError):
        data = (json.loads(result) if isinstance(result, str) else result).get("data")
        return data.get("web") or []
    return []


def tool_end(tool, name, args, result, *, failed=False, diff=None):
    edit = KINDS.get(name) == "edit"
    words = said(result, diff)
    if edit and not failed and any(isinstance(args.get(key), str) for key in ("content", "new_string")):
        words = ""  # the change itself is shown
    content = [{"type": "text", "text": words}] if words else []
    content += [] if failed else pictures(name, args, result)
    pages = found(name, result)
    return {"sessionUpdate": "tool_call_update", "toolCallId": tool, "status": "failed" if failed else "completed",
            **({"_meta": {FOUND: pages}} if pages else {}),
            **({"content": [{"type": "content", "content": block} for block in content]} if content else {})}


#: Its to-do tool, and what it was called before.
TODO_TOOLS = ("todo_list", "todo")


def is_todo(name, args):
    """Is it a call of its to-do tool, also through ``tool_call``, which runs the tools Hermes shows its model later?"""
    if name == "tool_call":
        calls = args.get("calls") if isinstance(args.get("calls"), list) else [args]
        name = calls[0].get("name") if len(calls) == 1 and isinstance(calls[0], dict) else None
    return name in TODO_TOOLS


def todo_list(said):
    """Hermes' to-do list as ACP's plan."""
    return {"sessionUpdate": "plan", "entries": said.get("todos")}


def text_update(kind, text, message=None):
    return {"sessionUpdate": kind, "content": {"type": "text", "text": text}, **({"messageId": message} if message else {})}


def words_of(content):
    """A stored message's words, without the lines Hermes adds to name the images that came with it."""
    if isinstance(content, list):
        content = "\n".join(part["text"] for part in content if isinstance(part, dict) and isinstance(part.get("text"), str))
    if not isinstance(content, str):
        return ""
    lines = [line for line in content.split("\n") if not SENT.match(line)]
    if len(lines) < content.count("\n") + 1:  # and what stands for the picture itself, which the words end with
        while lines and lines[-1] == "[screenshot]":
            lines.pop()
    return "\n".join(lines).strip()


def sent_with(content):
    """The images that came with a stored message, from the lines ``words_of`` leaves out."""
    if isinstance(content, list):
        content = "\n".join(part["text"] for part in content if isinstance(part, dict) and isinstance(part.get("text"), str))
    lines = content.split("\n") if isinstance(content, str) else []
    named = [(found[1] or found[2]).strip() for line in lines if (found := SENT.match(line))]
    return [block for path in named if (block := picture(path[1:-1] if path[:1] in ("`", '"', "'") else path))]


def failed(result):
    with contextlib.suppress(ValueError, TypeError):
        data = json.loads(result)
        return isinstance(data, dict) and (bool(data.get("error")) or data.get("success") is False)
    return False


def history(messages):
    """A stored chat as the updates of a replay: ``(update, is it a note of Hermes' own, when it was said)``."""
    calls = {}
    for number, message in enumerate(messages):
        role, said = message.get("role"), message.get("timestamp")
        text = words_of(message.get("content", message.get("text")))
        ident = str(message.get("row_id") or number)
        if role == "user":
            kind = message.get("display_kind")
            if kind and isinstance(shown := (message.get("display_metadata") or {}).get("display_text"), str):
                text = shown  # a line for the user; the rest is for the model
            if text and kind != "hidden":
                yield text_update("user_message_chunk", text, ident), bool(kind), said
            for block in sent_with(message.get("content", message.get("text"))) if kind != "hidden" else ():
                yield {"sessionUpdate": "user_message_chunk", "content": block, "messageId": ident}, bool(kind), said
        elif role == "assistant":
            if thought := message.get("reasoning") or message.get("reasoning_content"):
                yield text_update("agent_thought_chunk", str(thought), ident), False, said
            if text:
                yield text_update("agent_message_chunk", text, ident), False, said
            for call in message.get("tool_calls") or []:
                function = call.get("function") or {}
                tool, name = call.get("id") or call.get("call_id"), function.get("name") or "tool"
                args = function.get("arguments")
                with contextlib.suppress(ValueError, TypeError):
                    args = json.loads(args)
                if tool:
                    calls[tool] = name, args if isinstance(args, dict) else {}
                    yield tool_start(tool, *calls[tool]), False, said
        elif role == "tool" and (tool := message.get("tool_call_id")):
            raw = message.get("content", message.get("text"))
            if tool not in calls:
                calls[tool] = message.get("tool_name") or "tool", {}
                yield tool_start(tool, *calls[tool]), False, said
            yield tool_end(tool, *calls[tool], raw, failed=failed(raw)), False, said
            if is_todo(*calls[tool]) and not failed(raw):
                with contextlib.suppress(ValueError, TypeError, AttributeError):
                    yield todo_list(json.loads(raw)), False, said


def question_form(asked):
    """Hermes' question as ACP's form: the shared card draws it and gives the answer back under the same keys."""
    choices = [choice for choice in asked.get("choices") or [] if isinstance(choice, str)]
    words = str(asked.get("question") or "").strip() or "Question"
    if not choices:
        return {"requestedSchema": {"type": "object", "required": [ANSWER],
                                    "properties": {ANSWER: {"type": "string", "description": words}}}}
    field = ({"type": "array", "items": {"type": "string", "enum": choices}} if asked.get("multi_select")
             else {"type": "string", "enum": choices})
    return {"requestedSchema": {"type": "object", "properties": {ANSWER: {**field, "description": words}, TYPED: {"type": "string"}}}}


def answer_of(asked, reply):
    """The user's answer in Hermes' form; "" is Hermes' own word for a skipped question."""
    content = (reply or {}).get("content") or {} if (reply or {}).get("action") == "accept" else {}
    picked, typed = content.get(ANSWER), content.get(TYPED)
    if isinstance(picked, list):
        picked = [*picked, *([typed] if typed else [])]
        return json.dumps(picked, ensure_ascii=False) if picked else ""
    if asked.get("multi_select") and typed:
        return json.dumps([typed], ensure_ascii=False)
    return str(typed or picked or "")


@dataclass
class Attached:
    """One chat this connection follows."""
    id: str
    epoch: str = ""
    seq: int = 0
    generation: int = 0
    revision: int = 0
    pending: list = field(default_factory=list)
    held: bool = False
    info: dict = field(default_factory=dict)
    #: The tools Fire gives the chat, as Hermes starts them.
    servers: list = field(default_factory=list)
    #: The bridge has the chat's history: what comes next can be shown. Until then it is kept in ``waiting``.
    followed: bool = False
    waiting: list = field(default_factory=list)
    #: The bridge is writing the end of a turn: the next one waits for that.
    paused: bool = False
    #: The turns the bridge waits for the end of.
    awaited: set = field(default_factory=set)
    #: The running turn, by the number Hermes gave the message it answers.
    running: str | None = None
    #: How far each piece of the running reply was read: (turn, segment) -> characters.
    read: dict = field(default_factory=dict)
    opens: dict = field(default_factory=dict)  # the same keys -> where its first word stood
    done: set = field(default_factory=set)
    calls: dict = field(default_factory=dict)
    #: message number -> how its turn ended (a future), and Hermes' open questions -> the task that asks the user.
    outcomes: dict = field(default_factory=dict)
    asking: dict = field(default_factory=dict)
    #: The other messages the running turn answers: Hermes runs those that wait together as one turn, under the first's number.
    together: set = field(default_factory=set)


class HermesClient:
    """The interface of ``AcpClient``, on the gateway when Hermes has one."""

    #: Which gateway this Fire started, by its address: only that one is ever ended, and only when nobody else uses it.
    started: dict = {}
    #: How many connections this Fire has to each: every profile has its own.
    connections: collections.Counter = collections.Counter()

    def __init__(self):
        self.acp = None
        self.program = self.agent = self.env = self.args = None
        self.profile = None
        self.capabilities, self.steers = {}, False
        self.on_update = lambda params: None
        self.on_permission = self.on_question = None
        #: (chat, its waiting rows, are they held) / (chat, the message a turn begins with) / () the app's list changed /
        #: (chat) read it again, words were missed / (chat, kind, facts) a helper of this chat's agent.
        self.on_queue = lambda session, rows, held: None
        self.on_turn = lambda session, row: False
        self.on_list = lambda: None
        self.on_stale = lambda session: None
        self.on_helper = lambda session, kind, facts: None
        self.on_connection = lambda: None
        self.reader = None
        self.over = asyncio.Event()
        self.closing = False
        self.socket = self.socket_task = None
        self.endpoint = {}
        self.opening = asyncio.Lock()
        self.sequence = 0
        self.calls = {}
        self.attached = {}
        self.tasks = set()
        self.models = {}
        self.toolsets = {}
        #: Chats that are only read: id -> (the chat to ask for, the helper's name in it or None).
        self.only_read = {}

    # ── which way: the gateway, or ACP ──

    @property
    def gateway(self):
        """This profile's chats run on the gateway (running now, or started when it is needed)."""
        return self.acp is None

    @property
    def connected(self):
        return self.socket is not None

    async def start(self, program, env=None, agent=None, args=None):
        self.program, self.env, self.agent, self.args = program, env, agent, args
        self.profile = args[1] if args and args[0] == "-p" else None
        self.reader = asyncio.create_task(self.over.wait())
        self.capabilities = {"loadSession": True, "promptCapabilities": {"image": True}, "sessionCapabilities": {"list": {}}}
        self.steers = True
        try:
            await self.open(start=False)
        except NotOffered:
            await self.use_acp()
        except (AcpError, OSError):
            pass  # offered, and not to be had this moment: asked again when it is needed
        return {"agentCapabilities": self.capabilities}

    async def startup_error(self):
        return await self.acp.startup_error() if self.acp is not None else ""

    async def use_acp(self):
        logger.info("Hermes %s: no gateway to use; its ACP instead", self.profile or "")
        self.acp = AcpClient()
        self.acp.on_update = lambda params: self.on_update(params)
        self.acp.on_permission = lambda params: self.on_permission(params)
        self.acp.on_question = lambda method, params: self.on_question(method, params)
        await self.acp.start(self.program, self.env, self.agent, self.args)
        self.capabilities, self.steers = self.acp.capabilities, self.acp.steers
        self.acp.reader.add_done_callback(lambda _: self.over.set())

    async def attach(self, *flags, timeout):
        """What ``hermes gateway attach --json`` answers; the ticket in it opens one connection."""
        profile = ["-p", self.profile] if self.profile else []
        argv, env = launch([self.program, *profile, "gateway", "attach", "--json", *flags], self.env, app=self.agent)
        process = await asyncio.create_subprocess_exec(
            *argv, env=env, cwd=fire_folder(), stdin=asyncio.subprocess.DEVNULL, stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.DEVNULL)
        try:
            out, _ = await asyncio.wait_for(process.communicate(), timeout)
        except TimeoutError:
            raise AcpError("Hermes' gateway did not answer.") from None
        finally:
            if process.returncode is None:
                with contextlib.suppress(ProcessLookupError):
                    process.kill()
                await process.wait()
        try:
            verdict = json.loads(out.decode(errors="replace").strip().splitlines()[-1])
        except (ValueError, IndexError):
            raise NotOffered from None  # a Hermes without the command prints its help
        if not isinstance(verdict, dict) or not isinstance(verdict.get("state"), str) or verdict.get("reason_code") == "invalid_invocation":
            raise NotOffered
        return verdict

    async def open(self, *, start, recover=False):
        """A connection, if there is none. ``start``: Hermes may start its gateway for it. True when there is one."""
        async with self.opening:
            if self.socket is not None or self.closing:
                return self.socket is not None
            verdict, asked = await self.attach(timeout=ATTACH_S), time.monotonic()
            absent = verdict["state"] == "absent"
            if "url" not in verdict and (start or recover):
                while verdict["state"] in (*NOT_RUNNING, *NOT_NOW) and "url" not in verdict:
                    verdict = await self.attach("--recover" if recover else "--start", timeout=START_S)
                    if verdict["state"] not in NOT_NOW or time.monotonic() - asked > NOT_NOW_S:
                        break
                    await asyncio.sleep(0.5)
                if absent and verdict["state"] == "ready":
                    endpoint = verdict.get("endpoint") or {}
                    self.started[endpoint.get("api_origin")] = endpoint.get("instance_id")
            if "url" not in verdict and verdict["state"] in (NOT_RUNNING if start else (*NOT_RUNNING, *NOT_NOW)):
                if start:
                    raise AcpError("Hermes' gateway did not start.")
                return False
            if "url" not in verdict or PROTOCOL not in (verdict.get("protocol"), *(verdict.get("protocols") or [])):
                raise NotOffered
            try:
                socket = await websockets.connect(verdict["url"], subprotocols=verdict["protocols"], max_size=64 << 20,
                                                  ping_interval=None, open_timeout=ATTACH_S, proxy=None)
            except (OSError, TimeoutError, websockets.WebSocketException, KeyError) as exc:
                raise AcpError("Hermes' gateway did not take the connection.") from exc
            self.socket, self.endpoint = socket, verdict.get("endpoint") or {}
            self.connections[self.endpoint.get("api_origin")] += 1
            self.socket_task = self.spawn(self.read(socket))
            try:
                await self.rpc("client.capabilities", server_requests=True)
                offered = await self.rpc("runtime.describe")
                if not (NEEDED <= set(offered.get("capabilities") or [])
                        and "acp" in ((offered.get("session_create") or {}).get("sources") or [])):
                    raise NotOffered
            except (NotOffered, AcpError) as exc:
                self.socket = None
                await socket.close()
                if isinstance(exc, (NotOffered, GatewayError)):
                    raise NotOffered from exc
                raise
        self.on_connection()
        return True

    async def need(self):
        """The gateway, started if it must be; False when this Hermes turns out to have none (then it is ACP)."""
        if self.acp is None and self.socket is None:
            try:
                await self.open(start=True)
                await self.rejoin_all()
            except NotOffered:
                await self.use_acp()
        return self.acp is None

    async def look(self):
        """Connect if the user's own Hermes has a gateway running now; never start one."""
        if self.acp is None and self.socket is None and not self.closing:
            with contextlib.suppress(AcpError, OSError, NotOffered):
                if await self.open(start=False):
                    await self.rejoin_all()

    # ── the socket ──

    def spawn(self, work):
        task = asyncio.create_task(work)
        self.tasks.add(task)
        task.add_done_callback(self.tasks.discard)
        return task

    async def rpc(self, method, *, timeout=CALL_S, **params):
        socket = self.socket
        if socket is None:
            raise ConnectionLost
        self.sequence += 1
        ident = str(self.sequence)
        answer = self.calls[ident] = asyncio.get_running_loop().create_future()
        try:
            await socket.send(json.dumps({"jsonrpc": "2.0", "id": ident, "method": method, "params": params}))
            return await asyncio.wait_for(answer, timeout)
        except websockets.ConnectionClosed:
            raise ConnectionLost from None
        except TimeoutError:
            raise AcpError("Hermes did not answer.") from None
        finally:
            self.calls.pop(ident, None)

    async def read(self, socket):
        origin = self.endpoint.get("api_origin")
        try:
            async for raw in socket:
                # not ``splitlines``: Hermes sends U+2028, U+2029 and U+0085 as they are, inside a string of its JSON
                for line in (raw if isinstance(raw, str) else raw.decode(errors="replace")).split("\n"):
                    try:
                        message = json.loads(line)
                    except ValueError:
                        continue
                    if not isinstance(message, dict):
                        continue
                    if message.get("method") == "event":
                        try:
                            self.event(message.get("params") or {})
                        except Exception:  # one odd event never ends the connection
                            logger.exception("Hermes sent an event Fire could not read")
                    elif "method" in message:  # what Fire can't ask the user (a password, a secret): Hermes hears so at once
                        if "id" in message:
                            await socket.send(json.dumps({"jsonrpc": "2.0", "id": message["id"], "error": {
                                "code": NO_SUCH_METHOD, "message": f"Fire can't answer {message['method']}."}}))
                    elif (answer := self.calls.get(message.get("id"))) and not answer.done():
                        if error := message.get("error"):
                            data = error.get("data") if isinstance(error.get("data"), dict) else {}
                            reason = data.get("reason") or error.get("message") or "Hermes refused."
                            # ``detail`` is its sentence for the user, beside the code
                            answer.set_exception(GatewayError(reason, REFUSALS.get(reason) or data.get("detail")))
                        else:
                            answer.set_result(message.get("result") or {})
                        await asyncio.sleep(0)  # who asked goes on first
        except websockets.WebSocketException:
            pass
        finally:
            self.connections[origin] -= 1
            if self.socket is socket:
                self.socket = None
            for answer in self.calls.values():
                if not answer.done():
                    answer.set_exception(ConnectionLost())
            for chat in self.attached.values():
                for task in chat.asking.values():
                    task.cancel()  # asked again when the connection is back
            if not self.closing and self.acp is None:
                self.on_connection()
                self.spawn(self.reconnect())

    async def reconnect(self):
        """Take up a lost connection. A gateway that closed because nobody used it stays closed, until it is needed."""
        for number, wait in enumerate(AGAIN_S):
            await asyncio.sleep(wait)
            if self.closing or self.socket is not None:
                return
            owed = any(not end.done() for chat in self.attached.values() for end in chat.outcomes.values())
            try:
                if await self.open(start=False, recover=owed and number in (2, 4, 6)):
                    return await self.rejoin_all()
            except NotOffered:
                break
            except (AcpError, OSError):
                continue
            if not owed:
                break  # not running, and nothing of ours was
        for chat in self.attached.values():
            self.fail(chat, AcpError(LOST))
            chat.running = None

    async def rejoin_all(self):
        for chat in list(self.attached.values()):
            if chat.epoch:
                with contextlib.suppress(AcpError):
                    await self.rejoin(chat)

    async def rejoin(self, chat):
        """A chat followed before the connection was lost: what it missed, once, and on from there."""
        chat.followed, waiting = False, list(chat.waiting)
        try:
            try:
                # in this order: what Hermes says between the two comes both ways, and ``take`` reads each event once
                snapshot = await self.resume(chat, omit_messages=True)
                missed = await self.missed(chat)
            except ConnectionLost:
                chat.waiting = waiting  # what came since has a gap before it: the next time asks for all of it
                raise
            known = missed and not missed.get("snapshot_required") and not missed.get("truncated")
            if known:
                chat.waiting[:0] = missed.get("events") or []
            before = runs_on(chat)
            self.adopt(chat, snapshot, seq=not known)
            if runs_on(chat) != before:
                self.spawn(self.tell_settings(chat))
            await self.show_reasoning(chat)
            if not known:
                await self.catch_up(chat, snapshot)
            for prompt in snapshot.get("prompts") or []:
                self.ask(chat, prompt)
        finally:
            self.go_on(chat)
        self.on_queue(chat.id, chat.pending, chat.held)

    async def missed(self, chat):
        with contextlib.suppress(GatewayError):
            return await self.rpc("session.events.since", session_id=chat.id, last_sequence=chat.seq, replay_epoch=chat.epoch)
        return {}

    async def catch_up(self, chat, snapshot):
        """Hermes no longer has every missed event (it started again): the ends of our turns come from its records."""
        rows = {row["admission_id"]: row for row in snapshot.get("pending") or []}
        owed = [number for number, end in chat.outcomes.items() if not end.done()]
        for number in owed:
            status = (rows.get(number) or {}).get("status")
            if status in ("queued", "started"):
                if status == "started":
                    await self.replay_turn(chat, snapshot)
                continue
            if status == "unknown":
                await self.let_go(chat, rows[number])
                self.finish(chat, number, error=LOST)
                continue
            try:
                receipt = await self.rpc("prompt.receipt", session_id=chat.id, admission_id=number, include_result=True)
            except GatewayError:
                self.finish(chat, number, error=LOST)
                continue
            result = receipt.get("result") if isinstance(receipt.get("result"), dict) else {}
            words = result.get("text") or result.get("content")
            if isinstance(words, str):
                self.rest_of(chat, words)
            self.finish(chat, number, outcome=receipt.get("outcome") or "completed")
        if not owed:
            self.on_stale(chat.id)

    async def let_go(self, chat, row):
        """A turn that was lost with the gateway holds the chat's queue until somebody says so."""
        with contextlib.suppress(AcpError):
            await self.rpc("prompt.resolve_unknown", session_id=chat.id, admission_id=row["admission_id"],
                           execution_generation=row.get("execution_generation"))

    async def replay_turn(self, chat, snapshot):
        """The running turn from its beginning, of which only what wasn't read yet is handed on."""
        missed = await self.rpc("session.events.since", session_id=chat.id, last_sequence=0, replay_epoch=snapshot["replay_epoch"])
        events = [event for event in missed.get("events") or [] if event.get("seq", 0) <= chat.seq]
        number = next((row["admission_id"] for row in chat.pending if row.get("status") == "started" and not row.get("steering")), None)
        begin = next((at for at, event in reversed(list(enumerate(events)))
                      if event.get("type") == "message.start" and event.get("admission_id") == number), 0)
        for event in events[begin:]:
            self.take(chat, event, again=True)

    def go_on(self, chat):
        """What came while the chat was being read, then everything as it comes."""
        chat.followed = True
        while chat.waiting and not chat.paused:
            self.take(chat, chat.waiting.pop(0))

    def turn_over(self, ident):
        """The bridge has written the turn's end: on with what came after it."""
        chat = self.attached.get(ident)
        if chat is not None and chat.paused:
            chat.paused = False
            if chat.followed:
                self.go_on(chat)

    def adopt(self, chat, snapshot, *, seq=True):
        if seq:
            chat.epoch, chat.seq = snapshot.get("replay_epoch") or "", snapshot.get("last_sequence") or 0
        chat.generation = snapshot.get("execution_generation") or 0
        chat.revision = snapshot.get("revision") or 0
        chat.pending, chat.held = snapshot.get("pending") or [], bool(snapshot.get("queue_held"))
        chat.info = {**chat.info, **(snapshot.get("info") or {})}
        return chat

    # ── what Hermes sends ──

    def event(self, event):
        kind = event.get("type")
        if kind == "sessions.changed":
            return self.on_list()
        chat = self.attached.get(event.get("session_id"))
        if chat is None:
            return
        if kind == "session.replay_gap":
            self.spawn(self.rejoin(chat))
        elif chat.followed and not chat.paused:
            self.take(chat, event)
        else:
            chat.waiting.append(event)

    def take(self, chat, event, *, again=False):
        if not again and "seq" in event:
            if event.get("replay_epoch") == chat.epoch and event["seq"] <= chat.seq:
                return
            chat.epoch, chat.seq = event.get("replay_epoch") or chat.epoch, event["seq"]
        kind, said, number = event.get("type"), event.get("payload") or {}, event.get("admission_id")
        if isinstance(event.get("execution_generation"), int):
            chat.generation = event["execution_generation"]

        def update(what):
            self.on_update({"sessionId": chat.id, "update": what})

        if kind == "session.info":
            self.facts(chat, said, update)
        elif kind == "message.start":
            if chat.running != number:
                chat.running, chat.read, chat.opens, chat.done, chat.calls = number, {}, {}, set(), {}
            row = next((row for row in chat.pending if row.get("admission_id") == number), {"admission_id": number})
            if self.on_turn(chat.id, {**row, **({"note": said.get("display_text")} if said.get("display_kind") else {}),
                                       "pictures": sent_with(said.get("user_attachment_refs") and "\n".join(said["user_attachment_refs"]))}):
                chat.awaited.add(number)
        elif kind in ("message.delta", "message.interim"):
            if kind == "message.interim" and said.get("already_streamed"):
                return
            self.words(chat, said.get("text"), said.get("turn_id"), said.get("segment") or 0, said.get("offset"), again)
        elif kind == "thinking.delta":  # its status line, not its reasoning; it says here that it tries its request again
            if not again:
                update({"sessionUpdate": "session_info_update", "_meta": {STATUS_LINE: said.get("text")}})
        elif kind == "reasoning.delta":
            if not again and isinstance(said.get("text"), str):
                update(text_update("agent_thought_chunk", said["text"]))
        elif kind == "tool.start":
            tool, args = said.get("tool_id"), said.get("args") if isinstance(said.get("args"), dict) else {}
            if tool and tool not in chat.calls:
                chat.calls[tool] = said.get("name") or "tool", args
                update(tool_start(tool, *chat.calls[tool], said.get("context")))
        elif kind == "tool.complete":
            tool = said.get("tool_id")
            if tool and tool not in chat.done:
                chat.done.add(tool)
                name, args = chat.calls.get(tool) or (said.get("name") or "tool", said.get("args") or {})
                update(tool_end(tool, name, args, said.get("result"), failed=bool(said.get("is_error")) or failed(said.get("result")),
                                diff=said.get("inline_diff")))
        elif kind == "todo.updated":
            update(todo_list(said))
        elif kind == "preview.open":
            self.open_page(chat, said.get("url"), update)
        elif kind in ("approval.request", "clarify.request"):
            if not again:
                self.ask(chat, {**said, "kind": kind.partition(".")[0]})
        elif kind in ("approval.settled", "clarify.settled"):
            if task := chat.asking.get(said.get("prompt_id")):
                task.cancel()  # answered elsewhere, or Hermes waited long enough: the card closes
        elif kind == "session.usage":
            self.usage(update, said.get("context_tokens"), said.get("context_length"))
        elif kind and kind.startswith("subagent."):
            self.on_helper(chat.id, kind.partition(".")[2], said)
        elif kind == "message.complete" and number != chat.running:  # a waiting message was taken back, or edited
            self.finish(chat, number, outcome=said.get("outcome"), error=said.get("error"))
        elif kind == "message.complete":
            usage = said.get("usage") or {}
            self.usage(update, usage.get("context_used"), usage.get("context_max"))
            words = said.get("text")
            if isinstance(words, str) and said.get("outcome") != "failed" and not said.get("error"):
                self.rest_of(chat, words)
            for task in chat.asking.values():
                task.cancel()
            chat.running = None
            error = said.get("error")
            if not error and said.get("outcome") == "failed":  # its sentence is the text; the reason is a code ("billing")
                error = said.get("failure_reason") if chat.read else words or said.get("failure_reason")
            ended, chat.together = {number, *chat.together}, set()
            for one in ended:
                self.finish(chat, one, outcome=said.get("outcome"), error=error)
            if ended & chat.awaited:
                chat.awaited -= ended
                chat.paused = True

    @staticmethod
    def open_page(chat, url, update):
        """Hermes opens a page beside the chat (only in a chat made in its own desktop app: it gives no other its
        ``desktop_preview``). The one place for it: here the browser beside the chat opens it, once Fire has one, and
        ``preview.close`` closes it. Until then its address is a link in the chat. A file's path isn't one."""
        if isinstance(url, str) and re.match(r"https?://[^\s<>]+$", url) and url not in chat.done:  # once a turn
            chat.done.add(url)
            update(text_update("agent_message_chunk", f"<{url}>", f"page:{uuid.uuid4().hex}"))

    @staticmethod
    def usage(update, used, size):
        if isinstance(used, int) and isinstance(size, int) and used and size:
            update({"sessionUpdate": "usage_update", "used": used, "size": size})

    def words(self, chat, text, turn, segment, offset, again):
        if not isinstance(text, str) or not text:
            return
        key = turn, segment
        end = chat.read.get(key, 0)
        if again and isinstance(offset, int):
            text = text[max(0, end - offset):]  # the part before was shown already
            offset = max(offset, end)
        if not end:  # the empty lines a reply opens with aren't shown, and Hermes' whole reply leaves them out
            bare = text.lstrip("\n")
            offset, text = (offset if isinstance(offset, int) else 0) + len(text) - len(bare), bare
        if not text:
            return
        if not end:
            chat.opens[key] = offset
        chat.read[key] = (offset if isinstance(offset, int) else end) + len(text)
        self.on_update({"sessionId": chat.id, "update": text_update("agent_message_chunk", text, f"{turn}:{segment}")})

    def rest_of(self, chat, words):
        """The end of the reply, when its last words came with the end of the turn and not before (or were missed)."""
        shown = max(chat.read.items(), key=lambda item: item[0][1], default=None)
        if shown is None:
            if words.strip():
                self.words(chat, words, "whole", 0, 0, False)
        else:
            (turn, segment), end = shown
            before = chat.opens[turn, segment]  # what came before its first word
            if end - before < len(words.rstrip()):
                self.words(chat, words, turn, segment, before, True)

    def facts(self, chat, said, update):
        chat.revision = said.get("revision", chat.revision)
        chat.generation = said.get("execution_generation", chat.generation)
        if said.get("title"):
            update({"sessionUpdate": "session_info_update", "title": said["title"]})
        before = runs_on(chat)
        chat.info.update({key: said[key] for key in ("title", "archived", *RUNS_ON) if key in said})
        if runs_on(chat) != before:
            self.spawn(self.tell_settings(chat))
        if "pending" in said:
            chat.pending, chat.held = said["pending"] or [], bool(said.get("queue_held"))
            if chat.running is not None:
                chat.together |= {row["admission_id"] for row in chat.pending if row.get("status") == "started"
                                  and not row.get("steering") and row["admission_id"] != chat.running}
            self.on_queue(chat.id, chat.pending, chat.held)

    # ── a turn's end ──

    def end_of(self, chat, number):
        if number not in chat.outcomes:
            while len(chat.outcomes) > 32:  # the ends nobody waits for any more
                chat.outcomes.pop(next(iter(chat.outcomes)))
            chat.outcomes[number] = asyncio.get_running_loop().create_future()
        return chat.outcomes[number]

    def finish(self, chat, number, *, outcome="completed", error=None):
        end = self.end_of(chat, number)
        if not end.done():
            end.set_result({"error": str(error)} if error else
                           {"stopReason": "cancelled" if outcome in ("cancelled", "interrupted") else "end_turn"})

    def fail(self, chat, error):
        for end in chat.outcomes.values():
            if not end.done():
                end.set_result({"error": str(error)})

    async def outcome(self, chat, number):
        end = await asyncio.shield(self.end_of(chat, number))
        chat.outcomes.pop(number, None)
        if end.get("error"):
            raise AcpError(end["error"])
        return end

    # ── Hermes asks the user ──

    def ask(self, chat, asked):
        prompt = asked.get("prompt_id")
        if not prompt or prompt in chat.asking and not chat.asking[prompt].done() or chat.running is None:
            return
        task = chat.asking[prompt] = self.spawn(self.approval(chat, asked) if asked.get("kind") == "approval" else self.clarify(chat, asked))
        task.add_done_callback(lambda _: chat.asking.pop(prompt, None) if chat.asking.get(prompt) is task else None)

    async def approval(self, chat, asked):
        edit = asked.get("edit") if isinstance(asked.get("edit"), dict) else None
        tool = self.call_of(chat, asked, edit)
        own = tool is None  # a helper's own command: its call isn't one of this chat's
        tool = tool or f"approval-{asked['prompt_id']}"
        command = str(asked.get("command") or "")
        title = f"Approve edit: {edit.get('path')}" if edit else ": ".join(filter(None, (asked.get("description"), command)))
        content = [{"type": "diff", "path": edit.get("path"), "oldText": edit.get("old_text"), "newText": edit.get("new_text") or ""}] if edit else None
        # a yes that lasts keeps to what Hermes says is risky here ("recursive delete", under the title), not to this one command
        names = {"once": approval_words.ALLOW, "session": approval_words.SESSION, "always": approval_words.ALWAYS, "deny": approval_words.DENY}
        options = [(*APPROVALS[choice], name) for choice, name in names.items() if choice in (asked.get("choices") or ("once", "deny"))]
        chosen = None
        try:
            reply = await self.on_permission({"sessionId": chat.id, "options": [
                {"optionId": option, "kind": kind, "name": name} for option, kind, name in options],
                "toolCall": {"toolCallId": tool, "title": title, "kind": "edit" if edit else "execute",
                             **({"content": content} if content else {}), **({"rawInput": {"command": command}} if command else {})}})
            option = (reply.get("outcome") or {}).get("optionId")
            chosen = next((choice for choice, (ident, _) in APPROVALS.items() if ident == option), None)
        finally:
            if own:
                self.on_update({"sessionId": chat.id, "update": {"sessionUpdate": "tool_call_update", "toolCallId": tool, "title": title,
                                                                 "status": "completed" if chosen in ("once", "session", "always") else "failed"}})
        if chosen:  # nothing chosen: the turn is being stopped, and Hermes takes its own request back
            await self.reply("approval.respond", chat, asked, choice=chosen)

    @staticmethod
    def call_of(chat, asked, edit):
        running = [(tool, args) for tool, (_, args) in chat.calls.items() if tool not in chat.done]
        if edit:
            paths = {str(edit.get("path")), *map(str, edit.get("paths") or [])}
            same = [tool for tool, args in running if any(str(path).endswith(str(args.get("path") or "\0")) for path in paths)]
            return same[-1] if same else next((tool for tool, _ in reversed(running) if KINDS.get(chat.calls[tool][0]) == "edit"), None)
        return next((tool for tool, args in reversed(running) if asked.get("command") and args.get("command") == asked["command"]),
                    running[0][0] if len(running) == 1 else None)

    async def clarify(self, chat, asked):
        reply = await self.on_question("elicitation/create", {"sessionId": chat.id, **question_form(asked)})
        if chat.running is not None:
            await self.reply("clarify.respond", chat, asked, answer=answer_of(asked, reply))

    async def reply(self, method, chat, asked, **answer):
        try:
            await self.rpc(method, session_id=chat.id, prompt_id=asked["prompt_id"], execution_generation=asked["execution_generation"], **answer)
        except AcpError as exc:  # answered elsewhere meanwhile, or the turn is over
            logger.info("Hermes no longer waits for this answer (%s)", exc)

    # ── the calls the shared bridge makes ──

    async def send(self, *, method, params):
        if self.acp is not None:
            return await self.acp.send(method=method, params=params)
        if method == "session/cancel":
            await self.stop(self.attached.get(params["sessionId"]))

    async def call(self, method, params, *, timeout=12):
        if self.acp is None and method != "session/list":
            await self.need()
        if self.acp is not None:
            return await self.acp.call(method, params, timeout=timeout)
        return await {"session/new": self.new, "session/load": self.load, "session/prompt": self.prompt,
                      "session/set_config_option": self.set_option, "session/set_mode": self.set_mode, "_session/steering": self.steer,
                      "session/list": self.nothing}[method](params)

    async def nothing(self, _params):
        return {"sessions": []}  # the chats are read from Hermes' own store (world.chats)

    async def new(self, params):
        """A chat that asks before it changes a file, and can ask the user a question: Hermes gives an editor's chat the
        first and not the second, so its own list of tools is named with the question tool added."""
        folder, servers = params["cwd"], params.get("mcpServers") or []
        config = {"source": "acp", "cwd": folder, "editor": {"mcp_servers": servers, "edit_approval_policy": "ask"}}
        if (tools := self.toolsets.get(folder)) is None:
            # Asked without servers: Hermes names a server's tools in this list and refuses that name when it is given back.
            plain = await self.create({**config, "editor": {**config["editor"], "mcp_servers": []}})
            own = (plain.get("info") or {}).get("enabled_toolsets") or []
            tools = self.toolsets[folder] = [*own, "clarify"] if own and "clarify" not in own else []
        snapshot = None
        if tools:
            try:
                snapshot = await self.create({**config, "toolsets": tools})
            except GatewayError as exc:
                logger.info("Hermes gives this chat no questions (%s)", exc.reason)
                self.toolsets[folder] = []
        snapshot = snapshot or await self.create(config)
        chat = self.attached[snapshot["session_id"]] = Attached(snapshot["session_id"], servers=servers)
        self.adopt(chat, snapshot)
        await self.show_reasoning(chat)
        chat.followed = True
        self.read_commands(chat.id)
        return {"sessionId": chat.id, **await self.options(chat)}

    async def create(self, config):
        return await self.rpc("session.create", timeout=60, request_id=uuid.uuid4().hex, **config)

    async def show_reasoning(self, chat):
        with contextlib.suppress(GatewayError):
            await self.rpc("config.set", session_id=chat.id, key="show_reasoning", value="1")

    async def resume(self, chat, **more):
        """Attached to the chat, with the servers this run of Fire has for it (its window). Hermes keeps only a print of the
        ones a chat was made with: others are put in their place, as Hermes' own ACP does it. A chat at work, or one begun in
        Hermes' own terminal, takes none and opens as it is."""
        editor = {"mcp_servers": chat.servers}
        for again in (False, True) if chat.servers else ():
            try:
                return await self.rpc("session.resume", session_id=chat.id, source="acp", editor=editor, timeout=60, **more)
            except GatewayError as exc:
                if again or exc.reason != "acp_mcp_policy_conflict":
                    break
            try:
                await self.mutate(chat, "editor_mcp", editor)
            except GatewayError as exc:
                logger.info("Hermes keeps this chat's servers (%s)", exc.reason)
                break
        return await self.rpc("session.resume", session_id=chat.id, timeout=60, **more)

    async def load(self, params):
        """The chat as Hermes keeps it. A turn still running isn't part of that yet: ``follow`` shows it as it runs."""
        ident = params["sessionId"]
        if ident in self.only_read:
            self.replay(ident, await self.transcript(*self.only_read[ident]), commands=False)
            return {}
        chat = self.attached[ident] = Attached(ident, servers=params.get("mcpServers") or [])
        try:
            snapshot = await self.resume(chat)
        except AcpError:
            self.attached.pop(ident, None)
            raise
        if snapshot.get("session_id") not in (None, ident):
            self.attached[snapshot["session_id"]] = chat
        self.adopt(chat, snapshot)
        await self.show_reasoning(chat)
        started = {row["admission_id"] for row in chat.pending if row.get("status") != "queued"}
        messages = snapshot.get("messages") or []
        begun = next((at for at, message in enumerate(messages) if message.get("message_id") in started), len(messages))
        self.replay(ident, messages[:begun])
        with contextlib.suppress(AcpError):  # the chat played back doesn't say how full its context is
            said = await self.context(ident)
            self.usage(lambda what: self.on_update({"sessionId": ident, "update": what}), said.get("context_used"), said.get("context_max"))
        return await self.options(chat)

    async def context(self, ident):
        return await self.rpc("session.context_breakdown", session_id=self.attached[ident].id)

    def replay(self, ident, messages, *, commands=True):
        for update, note, said in history(messages):
            meta = {**({"note": True} if note else {}), **({"saidAt": said * 1000} if isinstance(said, int | float) else {})}
            self.on_update({"sessionId": ident, "update": {**update, **({"_meta": meta} if meta else {})}})
        if commands:
            self.read_commands(ident)

    def read_commands(self, ident):
        self.on_update({"sessionId": ident, "update": {"sessionUpdate": "available_commands_update", "availableCommands": [
            {"name": name, "description": words} for name, words in COMMANDS.items()]}})

    async def follow(self, ident):
        """The bridge has the chat now: the turn that runs in it from its beginning, and then everything as it comes."""
        chat = self.attached.get(ident)
        if chat is None or chat.followed:
            return
        try:
            running = [row for row in chat.pending if row.get("status") == "started" and not row.get("steering")]
            if running:
                await self.replay_turn(chat, {"replay_epoch": chat.epoch})
                snapshot = await self.rpc("session.resume", session_id=ident, omit_messages=True)
                for prompt in snapshot.get("prompts") or []:
                    self.ask(chat, prompt)
            for row in chat.pending:
                if row.get("status") == "unknown":
                    await self.let_go(chat, row)
        finally:
            self.go_on(chat)
        self.on_queue(ident, chat.pending, chat.held)

    async def transcript(self, session, helper=None):
        """A chat only read, never taken up: one Hermes has with Telegram and the like, or a helper's (``helper``) own."""
        rows, cursor = [], None
        for _ in range(40):
            page = await self.rpc("session.transcript", session_id=session, **({"subagent_id": helper} if helper else {}),
                                  **({"cursor": cursor} if cursor else {}))
            found = page.get("rows") or []
            rows += found
            if not found or page.get("next_cursor") in (None, cursor):
                break
            cursor = page["next_cursor"]
        return rows

    # ── the words, and what goes with them ──

    async def content(self, chat, blocks):
        """ACP's prompt blocks as Hermes takes them: the words, and images put in the profile's own store first."""
        words, attached = [], []
        for block in blocks:
            if block.get("type") == "text":
                words.append(block["text"])
            elif block.get("type") == "image" and block.get("mimeType") in IMAGES:
                name = f"image{mimetypes.guess_extension(block['mimeType']) or '.png'}"
                stored = await self.rpc("image.attach_bytes", session_id=chat.id, content_base64=block["data"], filename=name, timeout=60)
                attached.append({"path": stored["path"], "mime": stored.get("mime") or block["mimeType"]})
            elif block.get("uri"):
                parsed = urlsplit(block["uri"])
                path = (path_from_uri(block["uri"]) or unquote(parsed.path)) if parsed.scheme == "file" else block["uri"]
                words.append(f"[Attached file: {block.get('name') or Path(path).name}]({path})")
        return "\n".join(words), attached

    async def submit(self, chat, blocks, ident):
        """Give Hermes a message once, whatever happens to the connection: the same id is the same message."""
        sent = None
        for attempt in range(3):
            try:
                sent = sent or await self.content(chat, blocks)
                text, attached = sent
                receipt = await self.rpc("prompt.submit", session_id=chat.id, text=text, submission_id=ident,
                                         **({"attachments": attached} if attached else {}))
                self.end_of(chat, receipt["admission_id"])
                return receipt["admission_id"]
            except GatewayError as exc:
                if exc.reason != "unknown_execution" or attempt:
                    raise
                snapshot = await self.rpc("session.resume", session_id=chat.id, omit_messages=True)
                for row in snapshot.get("pending") or []:
                    if row.get("status") == "unknown":
                        await self.let_go(chat, row)
            except ConnectionLost:
                await self.open(start=True)
                await self.rejoin_all()
        raise ConnectionLost

    async def prompt(self, params):
        chat = self.attached[params["sessionId"]]
        blocks = params["prompt"]
        if blocks and blocks[0].get("type") == "admission":  # a turn that began in Hermes: only its end is waited for
            return await self.outcome(chat, blocks[0]["id"])
        words = blocks[0].get("text", "") if len(blocks) == 1 else ""
        if words.lstrip().startswith("/") and (blocks := await self.command(chat, words.strip())) is None:
            return {"stopReason": "end_turn"}
        number = await self.submit(chat, blocks, f"{OWN}{uuid.uuid4().hex}")
        if not self.end_of(chat, number).done():
            chat.awaited.add(number)
        return await self.outcome(chat, number)

    async def command(self, chat, words):
        """A "/" command, as Hermes' ACP does it: its answer is shown (None), or it stands for a message to send."""
        name, _, rest = words[1:].partition(" ")
        rest = rest.strip()
        try:
            if name in ("help", "tools"):
                info = await self.rpc("session.info", session_id=chat.id) if name == "tools" else {}
                names = sorted({tool for tools in (info.get("tools") or {}).values() for tool in tools}) or info.get("enabled_toolsets") or []
                answer = ("Available tools: " + ", ".join(names) if name == "tools" else
                          "\n".join(["Available commands:", "", *(f"- `/{key}` {text}" for key, text in COMMANDS.items())]))
            elif name == "model":
                if rest:
                    await self.mutate(chat, "model", model_payload(rest))
                info = await self.rpc("session.info", session_id=chat.id)
                answer = f"{'Model switched to' if rest else 'Current model'}: {info.get('model')}\nProvider: {info.get('provider')}"
            elif name == "title" and rest:
                await self.rename(chat.id, rest)
                answer = f"Session title set: {rest}"
            elif name in ("queue", "steer") and rest:
                return [{"type": "text", "text": rest}]
            elif name in ("reset", "new", "clear"):
                await self.mutate(chat, "reset", {})
                answer = "Conversation history cleared."
            elif name == "compress":
                summary = (await self.mutate(chat, "compress", {"focus_topic": rest} if rest else {})).get("summary") or {}
                answer = "\n".join(filter(None, (summary.get("headline"), summary.get("token_line"), summary.get("note")))) or "Context compressed."
            elif name in ("undo", "retry"):
                return await self.rewind(chat, name, rest)
            else:
                reply = await self.rpc("slash.exec", session_id=chat.id, command=words, timeout=60)
                if reply.get("type") in ("skill", "send"):
                    return [{"type": "text", "text": reply["message"]}]
                answer = str(reply.get("output") or reply.get("notice") or f"/{name}: no output")
        except GatewayError as exc:
            if exc.reason == "unsupported_command":
                return [{"type": "text", "text": words}]  # not a command of Hermes': words for the model, as over ACP
            raise  # the turn's error, in Hermes' words
        self.tell(chat, answer)
        return None

    def tell(self, chat, words):
        self.on_update({"sessionId": chat.id, "update": text_update("agent_message_chunk", words, f"command:{uuid.uuid4().hex}")})

    async def rewind(self, chat, name, rest):
        turns = int(rest) if name == "undo" and rest.isdigit() and int(rest) else 1
        users = await self.users(chat)
        if len(users) < turns:
            self.tell(chat, "There is no message to go back to.")
            return None
        target = users[-turns]
        result = await self.mutate(chat, "rewind", {"target_message_id": target["row_id"]})
        if name == "retry":
            return [{"type": "text", "text": words_of(target.get("content"))}]
        self.tell(chat, f"Undid {turns} turn{'s' if turns != 1 else ''} ({result.get('rewound_count') or 0} messages).")
        return None

    async def users(self, chat):
        """The user's own messages, oldest first."""
        snapshot = await self.rpc("session.resume", session_id=chat.id)
        return [message for message in snapshot.get("messages") or [] if message.get("role") == "user" and not message.get("display_kind")]

    async def said_by_user(self, ident):
        """The user's messages in a chat: their words, and Hermes' own id of each."""
        return [(words_of(message.get("content")), message["row_id"]) for message in await self.users(self.attached[ident])]

    async def back_to(self, ident, row):
        await self.mutate(self.attached[ident], "rewind", {"target_message_id": row})

    async def steer(self, params):
        chat = self.attached[params["sessionId"]]
        text, attached = await self.content(chat, params["prompt"])
        if chat.running is None:
            return {"outcome": "refused"}
        result = await self.rpc("session.steer", session_id=chat.id, execution_generation=chat.generation, text=text,
                                **({"attachments": attached} if attached else {}))
        return {"outcome": "injected" if result.get("status") == "queued" else "refused"}

    async def stop(self, chat):
        """Stop, as Hermes' own Stop button: what waits stays, held until the user goes on."""
        if chat is None or self.socket is None:
            return
        try:
            if chat.running is None:
                for row in chat.pending:
                    if row.get("status") == "queued" and str(row.get("input_id")).startswith(OWN):
                        await self.rpc("prompt.cancel", session_id=chat.id, admission_id=row["admission_id"])
                        self.finish(chat, row["admission_id"], outcome="cancelled")
                return
            await self.rpc("session.interrupt", session_id=chat.id, execution_generation=chat.generation, hold_queue=True)
        except GatewayError as exc:
            logger.info("Hermes had nothing to stop (%s)", exc)

    # ── the queue: Hermes keeps it, for every program that shows the chat ──

    async def enqueue(self, ident, blocks, message):
        return await self.submit(self.attached[ident], blocks, message)

    async def replace(self, ident, number, blocks, message):
        """An edited message: Hermes takes the old one back and puts the new one at the end, in one step."""
        chat = self.attached[ident]
        text, attached = await self.content(chat, blocks)
        await self.rpc("prompt.replace_queued", session_id=ident, admission_id=number, submission_id=message, text=text,
                       **({"attachments": attached} if attached else {}))

    async def unqueue(self, ident, number):
        await self.rpc("prompt.cancel", session_id=ident, admission_id=number)

    async def release(self, ident):
        await self.rpc("prompt.resume_queue", session_id=ident)

    # ── the chat's own facts ──

    async def mutate(self, chat, operation, payload):
        for attempt in range(6):
            try:
                result = await self.rpc("session.mutate", timeout=120, session_id=chat.id, request_id=uuid.uuid4().hex, operation=operation,
                                        payload=payload, expected_revision=chat.revision, expected_generation=chat.generation)
                break
            except GatewayError as exc:
                if exc.reason not in ("revision_conflict", "stale_generation") or attempt == 5:
                    raise
                self.adopt(chat, await self.rpc("session.resume", session_id=chat.id, omit_messages=True), seq=False)
        if isinstance(result.get("revision"), int):
            chat.revision = result["revision"]
        if result.get("status") == "confirmation_required":
            raise AcpError(str(result.get("confirm_message") or "Hermes wants this confirmed in its own window."))
        return result

    async def about(self, ident):
        """The chat, to change something of it: attached for this alone when it isn't open here."""
        if not await self.need():
            raise AcpError("This Hermes doesn't take that from another program.")
        if (chat := self.attached.get(ident)) is not None:
            return chat
        return self.adopt(Attached(ident), await self.rpc("session.resume", session_id=ident, omit_messages=True))

    async def rename(self, ident, title):
        return (await self.mutate(await self.about(ident), "rename", {"title": title})).get("title")

    async def archive(self, ident, archived):
        await self.mutate(await self.about(ident), "archive", {"archived": archived})

    async def options(self, chat):
        """The chat's settings, under the names and values Hermes' ACP gives them: a chat's saved ones stay good."""
        info = chat.info
        found = [{"id": "edit_approval_policy", "name": "Edits", "category": "mode", "type": "select",
                  "currentValue": info.get("edit_approval_policy") or "ask", "options": [{"value": value, "name": name} for value, name in EDITS]}]
        models = await self.model_list(chat)
        current = model_id(info.get("provider"), info.get("model")) if info.get("model") else None
        if current and current not in {model["value"] for model in models}:
            models = [{"value": current, "name": info["model"]}, *models]
        if models:
            found.append({"id": "model", "name": "Model", "category": "model", "type": "select", "currentValue": current, "options": models})
        effort = info.get("reasoning_effort") or "default"
        found.append({"id": "reasoning_effort", "name": "Reasoning effort", "category": "thought_level", "type": "select",
                      "currentValue": effort if effort in EFFORTS else "default", "options": [{"value": value, "name": value} for value in EFFORTS]})
        with contextlib.suppress(AcpError):
            tier = await self.rpc("config.get", session_id=chat.id, key="service_tier")
            if tier.get("options"):
                found.append({"id": "service_tier", "name": "Service tier", "type": "select", "currentValue": tier.get("value") or "normal",
                              "options": [{"value": value, "name": value} for value in tier["options"]]})
        return {"configOptions": found, "modes": {"currentModeId": MODES.get(info.get("edit_approval_policy"), "default"),
                                                  "availableModes": [{"id": MODES[value], "name": name} for value, name in EDITS]}}

    async def tell_settings(self, chat):
        """Another model or setting, chosen in Hermes itself or by a command: the open chat shows it."""
        self.on_update({"sessionId": chat.id, "update": {"sessionUpdate": "config_option_update", **await self.options(chat)}})

    async def set_mode(self, params):
        policy = next((policy for policy, mode in MODES.items() if mode == params["modeId"]), "ask")
        return await self.set_option({"sessionId": params["sessionId"], "configId": "edit_approval_policy", "value": policy})

    async def providers(self):
        """The model providers, each with the limits of its account where Hermes has read them."""
        return (await self.rpc("model.options", timeout=20)).get("providers") or []

    async def model_list(self, chat):
        kept, at = self.models.get("list"), self.models.get("at", 0)
        if kept is not None and time.monotonic() - at < MODELS_KEPT_S:
            return kept
        try:
            answer = await self.rpc("model.options", session_id=chat.id, timeout=20)
        except AcpError:
            return kept or []
        found = [{"value": model_id(provider["slug"], model), "name": f"{provider.get('name') or provider['slug']} · {model}"}
                 for provider in answer.get("providers") or [] for model in provider.get("models") or [] if isinstance(model, str)]
        self.models = {"list": found, "at": time.monotonic(), "of": {
            model_id(provider["slug"], model): {"model": model, "provider": provider["slug"]}
            for provider in answer.get("providers") or [] for model in provider.get("models") or [] if isinstance(model, str)}}
        return found

    async def set_option(self, params):
        chat, key, value = self.attached[params["sessionId"]], params["configId"], params["value"]
        if key == "model":
            chosen = (self.models.get("of") or {}).get(value) or model_payload(value)
            await self.mutate(chat, "model", chosen)
            chat.info.update(chosen)
        elif key == "reasoning_effort":
            await self.mutate(chat, "reasoning", {"effort": None if value == "default" else value})
            chat.info["reasoning_effort"] = None if value == "default" else value
        elif key == "edit_approval_policy":
            await self.mutate(chat, "edit_policy", {"policy": value})
            chat.info["edit_approval_policy"] = value
        elif key == "service_tier":
            await self.rpc("config.set", session_id=chat.id, key=key, value=value)
        else:
            raise AcpError(f"Hermes doesn't offer {key!r} here.")
        return await self.options(chat)

    # ── closing ──

    async def close(self):
        self.closing = True
        self.over.set()
        origin = self.endpoint.get("api_origin")
        ours = bool(origin) and self.started.get(origin) == self.endpoint.get("instance_id")
        if ours and self.socket is not None:
            with contextlib.suppress(Exception):
                await asyncio.wait_for(self.end_turns(origin), 1.5)
        socket, self.socket = self.socket, None
        tasks = [task for task in self.tasks if task is not asyncio.current_task()]
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
        if socket is not None:
            with contextlib.suppress(Exception):
                await asyncio.wait_for(socket.close(), 1)
        if self.acp is not None:
            await self.acp.close()
        if ours and self.connections[origin] <= 0:
            with contextlib.suppress(Exception):
                await asyncio.to_thread(end_ours, self.endpoint)

    async def end_turns(self, origin):
        """With nobody else on the gateway this Fire started, Fire's turns end with Fire, as over ACP; the queue is held."""
        running = [chat for chat in self.attached.values() if chat.running is not None]
        if running and (await asyncio.to_thread(users_of, gateway_state(self.endpoint)["pid"], urlsplit(origin).port))[1] <= self.connections[origin]:
            await asyncio.gather(*(self.stop(chat) for chat in running))


def runs_on(chat):
    return [chat.info.get(key) for key in RUNS_ON]


def model_id(provider, model):
    provider = "custom:ollama" if provider == "ollama" else provider
    return f"{provider}:{model}" if provider else str(model)


def model_payload(value):
    """``provider:model`` as Hermes takes it, for a model it hasn't listed (a saved choice, or typed by hand)."""
    provider, found, model = value.partition(":")
    return {"model": model, "provider": provider} if found else {"model": value}


def users_of(pid, port):
    """Whether this process still listens there, and how many connections it has on that port."""
    try:
        import psutil
    except ImportError:
        def count(state):
            found = subprocess.run(["lsof", "-a", "-p", str(pid), f"-iTCP:{port}", f"-sTCP:{state}", "-P", "-n", "-Fn"],
                                   capture_output=True, text=True, timeout=2)
            return sum(line.startswith("n") for line in found.stdout.splitlines())
        return count("LISTEN") > 0, count("ESTABLISHED")
    connections = [one for one in psutil.Process(pid).net_connections(kind="tcp") if one.laddr.port == port]
    return (any(one.status == psutil.CONN_LISTEN for one in connections),
            sum(one.status == psutil.CONN_ESTABLISHED for one in connections))


def gateway_state(endpoint):
    home = Path(endpoint["profile_id"])
    home = home.parent.parent if home.parent.name == "profiles" else home  # one gateway serves every profile
    return json.loads((home / "gateway_state.json").read_text(encoding="utf-8"))


def end_ours(endpoint):
    """End the gateway this Fire started. It would end itself ten minutes after its last user; it is left to that, and to
    the user, when it has anything else to do: a messaging app, a turn or scheduled run, or any other program on it."""
    for _ in range(20):  # what it says of its work comes a moment after the work
        state = gateway_state(endpoint)
        if state.get("platforms") or "--idle-exit" not in (state.get("argv") or []):
            return
        if not state.get("active_agents") and not state.get("active_work"):
            listens, users = users_of(state["pid"], urlsplit(endpoint["api_origin"]).port)
            if listens and not users:
                os.kill(state["pid"], signal.SIGTERM)
            return
        time.sleep(0.1)
