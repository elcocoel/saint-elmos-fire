"""Claude Code's own transcripts, read-only, as AHP chat actions.

Claude Code writes each chat as plain JSON lines in ~/.claude/projects/<folder>/<session id>.jsonl while it runs:
one line per user message, per assistant content block, per tool result, and its own bookkeeping lines. The format is
Claude Code's and undocumented, so it may change without notice (MAPPING.md calls it unstable). The bridge only ever
reads these files; it never writes them.

A reader keeps its place in one file and turns each new complete line into AHP actions for one chat channel:
- a user line that opens a turn (`turnOrigin` set, or a plain prompt in older files) → chat/turnStarted;
- words the user added to a running turn (a `queued_command` attachment) → chat/responsePart, as theirs;
- assistant text / thinking / tool_use blocks → chat/responsePart (markdown, reasoning) and chat/toolCall*;
- tool_result blocks → chat/toolCallComplete, or the user's no with their words → chat/toolCallConfirmed;
- "[Request interrupted by user…]" → chat/turnCancelled;
- an assistant `end_turn` followed by Claude Code's stop-hook line, the next turn, or a quiet spell → chat/usage then
  chat/turnComplete.
"""

from __future__ import annotations

import json
import re
import time
from datetime import datetime
from functools import partial
from pathlib import Path
from typing import Callable, Sequence

from file_changes import BY_RULE, done_changes, found_pages
from todo_list import list_after
from saint_elmo_kit import approval_words
from saint_elmo_kit.notice import notice_part
from saint_elmo_kit.pictures import Pictures, of_message, of_result
from saint_elmo_kit.opened_pull_requests import opened_meta
from saint_elmo_kit.tool_facts import PLAN, REFUSED, changes_meta, found_meta, output, steered_id, steered_part

INTERRUPTED = "[Request interrupted by user"
#: Claude Code's own mark under a message it was stopped at before it answered, written when the chat goes on. Not a reply.
UNANSWERED = "No response requested."
#: A call the user said no to, with words: as the bridge tells Claude Code (bridge.py ``_permission``), as Orca does, and as Claude
#: Code's own menu does. The words are all that is kept of it.
DENIED_WITH = re.compile(r"(?:The user said no: |The user asked you to keep planning and said: |The user denied this action and said: "
                         r"|The user doesn't want to .{0,400}?the user said:\n)(.+?)(?:\n\nNote: The user's next message .*)?", re.DOTALL)
MAX_PROMPT_TEXT = 20000
SETTLE_AFTER_END_S = 3.0  # an end_turn with nothing after it for this long is the turn's end


def epoch(stamp: str | None) -> float:
    if not stamp:
        return time.time()
    try:
        return datetime.fromisoformat(stamp.replace("Z", "+00:00")).timestamp()
    except ValueError:
        return time.time()


def iso(t: float) -> str:
    return time.strftime("%Y-%m-%dT%H:%M:%S", time.gmtime(t)) + f".{int(t * 1000) % 1000:03d}Z"


def text_of(content) -> str:
    if content is None:
        return ""
    if isinstance(content, str):
        return content
    out = []
    for block in content:
        if isinstance(block, dict):
            if block.get("type") == "text":
                out.append(block.get("text") or "")
            elif block.get("type") == "image":
                out.append("[image]")
        else:
            out.append(str(block))
    return "\n".join(out)


def picture_at(path: Path, offset: int, where: tuple[int, ...]) -> str:
    """The bytes (base64) of one picture of a transcript: the line it is in, and which block of that line's content."""
    with open(path, "rb") as fh:
        fh.seek(offset)
        content = json.loads(fh.readline())["message"]["content"]
    for index in where[:-1]:
        content = content[index]["content"]
    return content[where[-1]]["source"]["data"]


def shortened(entry: dict) -> dict:
    """Claude Code shortened the chat: the words of its own window, which its live stream leaves out."""
    return notice_part(entry.get("content") or "Conversation compacted", "compaction")


#: How the bridge names a message's files in the words it sends (bridge.py ``_prompt``), one line per file.
ATTACHED = "Attached files:\n"
ATTACHED_LINE = re.compile(r"- (?P<label>.+?): (?P<path>.+) \(\d+ bytes, (?P<kind>[^()]+)\)")


def attached(text: str) -> tuple[str, list[dict]]:
    """A message the bridge sent, as it was: its words, and the files it named after them."""
    before, mark, after = text.rpartition(ATTACHED)
    found = [ATTACHED_LINE.fullmatch(line) for line in after.splitlines() if line != "[image]"]
    if not mark or not found or not all(one and Path(one["path"]).is_absolute() for one in found):
        return text, []
    return before.strip(), [{"type": "resource", "uri": Path(one["path"]).as_uri(), "label": one["label"], "contentType": one["kind"],
                             **({"displayKind": "image"} if one["kind"].startswith("image/") else {})} for one in found]


#: A "/" command as the file keeps it: its name and the words after it in marks, in the order of its kind.
COMMAND = re.compile(r"\s*(?:<command-(name|message|args)>.*?</command-\1>\s*)+", re.DOTALL)
COMMAND_PART = re.compile(r"<command-(name|args)>(.*?)</command-\1>", re.DOTALL)


def typed(text: str) -> str:
    """A message as the user typed it: a "/" command without Claude Code's marks, as its own window shows it."""
    parts = dict(COMMAND_PART.findall(text)) if COMMAND.fullmatch(text) else {}
    return f"{parts['name'].strip()} {parts.get('args', '').strip()}".strip() if parts.get("name", "").strip() else text


#: What Fire's own Claude Code processes write in a transcript's lines (the bridge starts them with
#: CLAUDE_CODE_ENTRYPOINT=sdk-py, as the Claude Agent SDK does).
OWN_ENTRYPOINT = "sdk-py"


class TranscriptReader:
    def __init__(self, path: Path, describe_tool: Callable[[str, dict], tuple[str, str, str]],
                 context_window: Callable[[str | None], int | None] = lambda _model: None,
                 pictures: Pictures | None = None) -> None:
        self.context_window = context_window
        self.pictures = pictures  # where a picture of the transcript goes once it is looked at
        self.at = 0  # where the line being read begins in the file
        self.path = path
        self.describe = describe_tool
        self.offset = 0
        self.inode: int | None = None
        self.rest = b""
        self.seen: set[str] = set()  # entry uuids taken (a rewritten file is read again without repeats)
        self.turn: dict | None = None  # the turn open in the transcript
        self.last_entry_wall = 0.0  # when the last line was read (wall clock)
        self.last_entry_at = 0.0  # the last line's own timestamp
        self.last_said_at = 0.0  # the same of the last line that belongs to a turn (its queue's lines come before the next one)
        self.model: str | None = None
        #: what the chat runs on, by its last line that says so: model, effort, permissions (Claude Code's own names)
        self.runs: dict[str, str] = {}
        self.runs_own = False  # that line is Fire's own Claude Code's
        self.todo: dict[str, dict] = {}  # its to-do list (todo_list.py)
        self.turn_count = 0
        self.begun: list[tuple[str, str, str]] = []  # the turns a message began: its words, its uuid, the turn's id
        self.before: dict[str, int] = {}  # by a message's uuid: how many of those there were before it
        #: a chat Fire also writes (the same session, continued here): its own lines arrive through its live stream,
        #: so they are skipped here (Fire's Claude Code writes them with entrypoint OWN_ENTRYPOINT)
        self.skip_own = False

    # ── reading ──────────────────────────────────────────────────────────────

    def read_new(self) -> list[dict]:
        try:
            st = self.path.stat()
        except OSError:
            return []
        if self.inode is not None and (st.st_ino != self.inode or st.st_size < self.offset):
            self.offset, self.rest = 0, b""  # rewritten: read again, skipping the lines already taken
        self.inode = st.st_ino
        if st.st_size <= self.offset:
            return []
        try:
            with open(self.path, "rb") as fh:
                fh.seek(self.offset)
                data = fh.read(st.st_size - self.offset)
        except OSError:
            return []
        begins = self.offset - len(self.rest)
        self.offset += len(data)
        lines = (self.rest + data).split(b"\n")
        self.rest = lines.pop()
        actions: list[dict] = []
        for raw in lines:
            self.at, begins = begins, begins + len(raw) + 1
            if not raw.strip():
                continue
            try:
                entry = json.loads(raw)
            except ValueError:
                continue
            if not isinstance(entry, dict):
                continue
            key = entry.get("uuid")
            if key:
                if key in self.seen:
                    continue
                self.seen.add(key)
            if self.skip_own and entry.get("entrypoint") == OWN_ENTRYPOINT:
                continue
            try:
                actions += self._entry(entry)
            except Exception:  # noqa: BLE001 - one odd line never stops the chat
                continue
        if lines:
            self.last_entry_wall = time.time()
        return actions

    def settle(self, app_idle: bool | None = None, quiet_s: float = 10.0) -> list[dict]:
        """End the open turn when Claude Code is done with it: an end_turn with nothing after it for a few seconds,
        or the app saying the chat is idle while the transcript has been quiet."""
        turn = self.turn
        if turn is None:
            return []
        quiet = time.time() - self.last_entry_wall
        if turn["pendingEnd"] and quiet >= SETTLE_AFTER_END_S:
            return self._end("complete")
        if app_idle and quiet >= quiet_s:
            return self._end("complete")
        return []

    def settle_at(self, app_idle_at: float | None = None) -> float | None:
        """The one deadline at which quiet is enough to close this observed turn."""
        if self.turn is None:
            return None
        deadlines = []
        if self.turn["pendingEnd"]:
            deadlines.append(self.last_entry_wall + SETTLE_AFTER_END_S)
        if app_idle_at is not None:
            deadlines.append(max(app_idle_at, self.last_entry_wall + 10.0))
        return min(deadlines) if deadlines else None

    @property
    def working(self) -> bool:
        return self.turn is not None

    @property
    def blocked(self) -> bool:
        """A tool call that started and has no result yet (likely waiting on the user's approval)."""
        turn = self.turn
        return bool(turn and turn["open"] and not turn["pendingEnd"])

    # ── one line ─────────────────────────────────────────────────────────────

    def _entry(self, entry: dict) -> list[dict]:
        if entry.get("isSidechain"):
            return []  # a subagent's own lines
        kind = entry.get("type")
        self._runs(kind, entry)
        stamp = entry.get("timestamp")
        before = self.last_said_at
        if stamp:
            self.last_entry_at = epoch(stamp)
            if kind in ("user", "assistant", "system"):
                self.last_said_at = self.last_entry_at
        if kind == "user":
            return self._user(entry, before)
        if kind == "assistant":
            return self._assistant(entry, before)
        if kind == "attachment":
            return self._steered(entry)
        if kind == "system" and entry.get("subtype") == "compact_boundary":
            return self._shortened(entry)
        if kind == "last-prompt" and entry.get("rewound"):
            return self._cut(entry.get("cutUuid"))
        if kind == "system" and entry.get("subtype") == "stop_hook_summary":
            if self.turn is not None and self.turn["pendingEnd"]:
                return self._end("complete")
        return []

    def _pictures(self, entry: dict, content, *inside: int) -> tuple[list[Path], list]:
        """The pictures among one line's blocks, each at the file it gets when it is looked at, and the blocks left."""
        if self.pictures is None or not isinstance(content, list):
            return [], content
        found, left = [], []
        for index, block in enumerate(content):
            source = block.get("source") if isinstance(block, dict) and block.get("type") == "image" else None
            path = None
            if isinstance(source, dict) and source.get("type") == "base64" and source.get("data"):
                where = (*inside, index)
                path = self.pictures.later(f"{self.path}:{entry.get('uuid') or self.at}:{where}", source.get("media_type"),
                                           partial(picture_at, self.path, self.at, where))
            found.append(path) if path else left.append(block)
        return found, left

    def _runs(self, kind: str | None, entry: dict) -> None:
        message = entry.get("message") if kind == "assistant" else None
        model = message.get("model") if isinstance(message, dict) else None
        said = {"model": model, "effort": entry.get("effort")} if model and model != "<synthetic>" else {}
        if kind in ("user", "permission-mode"):
            said["permissions"] = entry.get("permissionMode")
        if said := {key: value for key, value in said.items() if isinstance(value, str) and value}:
            self.runs.update(said)
            if model:
                self.runs_own = entry.get("entrypoint") == OWN_ENTRYPOINT

    def _shortened(self, entry: dict) -> list[dict]:
        """Claude Code shortened the chat, in a running turn or on the user's /compact between two of them."""
        between = self.turn is None
        actions = self._ensure_turn(entry)
        if between:
            actions[0]["message"]["text"] = ""  # the user asked for it, so it didn't go on by itself
        actions.append({"type": "chat/responsePart", "turnId": self.turn["id"], "part": shortened(entry)})
        return actions + (self._end("complete") if between else [])

    def _cut(self, uuid: str | None) -> list[dict]:
        """The user went back to a message: it and what follows it is out of the chat, though it stays in the file.
        ``before`` is the first turn that goes; the chat this goes to says which stays (bridge.py ``_told``)."""
        at = self.before.get(uuid)
        if at is None or at >= len(self.begun):
            return []
        turn = self.begun[at][2]
        del self.begun[at:]
        self.turn = None
        return [{"type": "chat/truncated", "before": turn}]

    def _user(self, entry: dict, before: float) -> list[dict]:
        if entry.get("isCompactSummary"):
            return []  # what Claude Code tells the model of the chat it shortened; its own window doesn't show it either
        message = entry.get("message") or {}
        content = message.get("content")
        actions: list[dict] = []
        if isinstance(content, list) and any(isinstance(b, dict) and b.get("type") == "tool_result" for b in content):
            for index, block in enumerate(content):
                if isinstance(block, dict) and block.get("type") == "tool_result":
                    seen, left = self._pictures(entry, block.get("content"), index)
                    actions += self._tool_result({**block, "content": left}, entry.get("toolUseResult"), seen)
            return actions
        sent, content = self._pictures(entry, content)
        self.before[entry.get("uuid")] = len(self.begun)
        text = text_of(content)
        if text.lstrip().startswith(INTERRUPTED):
            return self._end("cancelled") if self.turn is not None else []
        if "turnOrigin" in entry:
            opens = bool(entry.get("turnOrigin"))
            origin = entry.get("turnOrigin")
        else:  # older transcripts: a plain prompt opens a turn
            opens = not entry.get("isMeta") and bool(text.strip() or sent) and not text.lstrip().startswith(
                ("<command-", "<local-command", "<system-reminder>"))
            origin = "human"
        if not opens:
            return []
        if self.turn is not None:
            actions += self._end("complete", before)  # it ended with its own last line, not when the user wrote again
        turn_id = "t-" + (entry.get("uuid") or f"{len(self.seen)}").replace("-", "")[:16]
        started = epoch(entry.get("timestamp"))
        self.turn = {"id": turn_id, "started": started, "parts": 0, "tools": {}, "open": set(), "pendingEnd": False,
                     "usage": None, "error": None}
        self.turn_count += 1
        text = typed(text.strip())
        body, files = attached(text) if entry.get("entrypoint") == OWN_ENTRYPOINT else (text, [])
        files = files or [of_message(path) for path in sent]  # a message sent from Fire names its own
        self.begun.append((body, entry.get("uuid"), turn_id))
        if len(body) > MAX_PROMPT_TEXT:
            body = body[:MAX_PROMPT_TEXT] + "…"
        msg: dict = {"text": body, **({"attachments": files} if files else {})}
        if origin not in ("human", "sdk", None):  # "sdk": the user's own words, sent from Fire
            msg["origin"] = {"kind": "systemNotification"}
        actions.append({"type": "chat/turnStarted", "turnId": turn_id, "startedAt": iso(started), "message": msg})
        return actions

    def _steered(self, entry: dict) -> list[dict]:
        """Words the user added while a turn ran, where Claude Code took them in."""
        added = entry.get("attachment") or {}
        if (self.turn is None or added.get("type") != "queued_command" or added.get("commandMode") != "prompt" or added.get("isMeta")
                or (added.get("origin") or {}).get("kind", "human") != "human"):
            return []
        text = text_of(added.get("prompt")).strip()
        body, files = attached(text) if entry.get("entrypoint") == OWN_ENTRYPOINT else (text, [])
        if not body and not files:
            return []
        return [{"type": "chat/responsePart", "turnId": self.turn["id"],
                 "part": steered_part(steered_id(added.get("source_uuid") or entry.get("uuid") or ""), body[:MAX_PROMPT_TEXT], files)}]

    def _ensure_turn(self, entry: dict) -> list[dict]:
        if self.turn is not None:
            self.turn["pendingEnd"], self.turn["error"] = False, None
            return []
        turn_id = "t-" + (entry.get("uuid") or f"{len(self.seen)}").replace("-", "")[:16]
        started = epoch(entry.get("timestamp"))
        self.turn = {"id": turn_id, "started": started, "parts": 0, "tools": {}, "open": set(), "pendingEnd": False,
                     "usage": None, "error": None}
        self.turn_count += 1
        return [{"type": "chat/turnStarted", "turnId": turn_id, "startedAt": iso(started),
                 "message": {"text": "Claude continued on its own.", "origin": {"kind": "systemNotification"}}}]

    def _assistant(self, entry: dict, before: float) -> list[dict]:
        message = entry.get("message") or {}
        blocks = [b for b in message.get("content") or [] if isinstance(b, dict)]
        if message.get("model") == "<synthetic>" and text_of(blocks).strip() == UNANSWERED:
            return self._end("cancelled", before) if self.turn is not None else []
        actions = self._ensure_turn(entry)
        turn = self.turn
        if message.get("model") and message.get("model") != "<synthetic>":
            self.model = message["model"]
        usage = message.get("usage")
        if isinstance(usage, dict) and usage.get("input_tokens") is not None:
            turn["usage"] = {**usage, "model": message.get("model")}
        for block in blocks:
            btype = block.get("type")
            if btype == "text" and (block.get("text") or "").strip():
                part = f"{turn['id']}-p{turn['parts']}"
                turn["parts"] += 1
                actions.append({"type": "chat/responsePart", "turnId": turn["id"],
                                "part": {"kind": "markdown", "id": part, "content": block["text"]}})
            elif btype == "thinking" and (block.get("thinking") or "").strip():
                part = f"{turn['id']}-r{turn['parts']}"
                turn["parts"] += 1
                actions.append({"type": "chat/responsePart", "turnId": turn["id"],
                                "part": {"kind": "reasoning", "id": part, "content": block["thinking"],
                                         "startedAt": iso(epoch(entry.get("timestamp")))}})
            elif btype == "tool_use" and block.get("id") and block["id"] not in turn["tools"]:
                name = block.get("name") or "tool"
                tool_input = block.get("input") if isinstance(block.get("input"), dict) else {}
                display, invocation, past = self.describe(name, tool_input)
                turn["tools"][block["id"]] = (past, name, tool_input)
                turn["open"].add(block["id"])
                actions.append({"type": "chat/toolCallStart", "turnId": turn["id"], "toolCallId": block["id"],
                                "toolName": name, "displayName": display})
                actions.append({"type": "chat/toolCallReady", "turnId": turn["id"], "toolCallId": block["id"],
                                "invocationMessage": invocation, "toolInput": invocation, "confirmed": "not-needed"})
        if message.get("stop_reason") == "end_turn":
            turn["pendingEnd"] = True
        if entry.get("isApiErrorMessage"):  # the turn was refused, in these words
            turn["pendingEnd"], turn["error"] = True, text_of(blocks)
        return actions

    def _tool_result(self, block: dict, detail=None, seen: Sequence[Path] = ()) -> list[dict]:
        turn = self.turn
        call = block.get("tool_use_id")
        if turn is None or call not in turn["open"]:
            return []
        turn["open"].discard(call)
        text = text_of(block.get("content"))
        ok = not block.get("is_error")
        past, name, tool_input = turn["tools"].get(call) or ("Used a tool", "", {})
        if not ok and (said := DENIED_WITH.fullmatch(text)):  # as the user's answer in Fire leaves it (bridge.py, _permission)
            plan = str(tool_input.get("plan") or "").strip() if name == "ExitPlanMode" else ""
            invocation = self.describe(name, tool_input)[1]
            return [{"type": "chat/toolCallReady", "turnId": turn["id"], "toolCallId": call, "invocationMessage": invocation,
                     "toolInput": plan or invocation, **({"_meta": {PLAN: True}} if plan else {}),
                     "options": [{"id": "deny", "label": approval_words.KEEP_PLANNING if plan else approval_words.DENY, "kind": "deny"}]},
                    {"type": "chat/toolCallConfirmed", "turnId": turn["id"], "toolCallId": call, "approved": False, "reason": "denied",
                     "selectedOptionId": "deny", "reasonMessage": said[1].strip()}]
        content, cut = output(text)
        result: dict = {"success": ok, "pastTenseMessage": past if ok else f"Failed: {past}", "content": [*content, *of_result(seen)]}
        meta = {**(changes_meta(done_changes(name, tool_input, detail)) if ok else {}), **found_meta(found_pages(name, detail)),
                **opened_meta(tool_input.get("command"), text),
                **({REFUSED: True} if not ok and BY_RULE.fullmatch(text) else {}), **cut}
        if not ok:
            result["error"] = {"message": text[:2000] or "The tool failed."}
        steps = list_after(self.todo, name, tool_input, detail) if ok else None
        return [{"type": "chat/toolCallComplete", "turnId": turn["id"], "toolCallId": call, "result": result,
                 **({"_meta": meta} if meta else {})},
                *([{"type": "chat/responsePart", "turnId": turn["id"], "part": steps}] if steps else [])]

    def _end(self, how: str, at: float | None = None) -> list[dict]:
        turn = self.turn
        self.turn = None
        if turn is None:
            return []
        end = max(self.last_said_at if at is None else at, turn["started"])
        duration = int(max(0.0, end - turn["started"]) * 1000)
        actions: list[dict] = []
        usage = turn.get("usage")
        if usage and how == "complete":
            context = (usage.get("input_tokens") or 0) + (usage.get("cache_creation_input_tokens") or 0) + (
                usage.get("cache_read_input_tokens") or 0)
            window = self.context_window(usage.get("model") or self.model)
            actions.append({"type": "chat/usage", "turnId": turn["id"], "usage": {
                **({"_meta": {"contextWindow": window}} if window else {}), "inputTokens": context, "outputTokens": usage.get("output_tokens") or 0,
                "model": usage.get("model") or self.model, "cacheReadTokens": usage.get("cache_read_input_tokens") or 0}})
        if how == "complete" and turn["error"]:
            return [*actions, {"type": "chat/error", "turnId": turn["id"], "duration": duration, "part": {
                "kind": "error", "error": {"errorType": "error", "message": turn["error"][:2000]}}}]
        kind = "chat/turnComplete" if how == "complete" else "chat/turnCancelled"
        actions.append({"type": kind, "turnId": turn["id"], "duration": duration})
        return actions
