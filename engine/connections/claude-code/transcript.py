"""Claude Code's own transcripts, read-only, as AHP chat actions.

Claude Code writes each chat as plain JSON lines in ~/.claude/projects/<folder>/<session id>.jsonl while it runs:
one line per user message, per assistant content block, per tool result, and its own bookkeeping lines. The format is
Claude Code's and undocumented, so it may change without notice (MAPPING.md calls it unstable). The bridge only ever
reads these files; it never writes them.

A reader keeps its place in one file and turns each new complete line into AHP actions for one chat channel:
- a user line that opens a turn (`turnOrigin` set, or a plain prompt in older files) → chat/turnStarted;
- assistant text / thinking / tool_use blocks → chat/responsePart (markdown, reasoning) and chat/toolCall*;
- tool_result blocks → chat/toolCallComplete;
- "[Request interrupted by user…]" → chat/turnCancelled;
- an assistant `end_turn` followed by Claude Code's stop-hook line, the next turn, or a quiet spell → chat/usage then
  chat/turnComplete.
"""

from __future__ import annotations

import json
import time
from datetime import datetime
from pathlib import Path
from typing import Callable

from file_changes import done_changes
from saint_elmo_kit.tool_facts import changes_meta, output

INTERRUPTED = "[Request interrupted by user"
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


#: What Fire's own Claude Code processes write in a transcript's lines (the bridge starts them with
#: CLAUDE_CODE_ENTRYPOINT=sdk-py, as the Claude Agent SDK does).
OWN_ENTRYPOINT = "sdk-py"


class TranscriptReader:
    def __init__(self, path: Path, describe_tool: Callable[[str, dict], tuple[str, str, str]],
                 context_window: Callable[[str | None], int | None] = lambda _model: None) -> None:
        self.context_window = context_window
        self.path = path
        self.describe = describe_tool
        self.offset = 0
        self.inode: int | None = None
        self.rest = b""
        self.seen: set[str] = set()  # entry uuids taken (a rewritten file is read again without repeats)
        self.turn: dict | None = None  # the turn open in the transcript
        self.last_entry_wall = 0.0  # when the last line was read (wall clock)
        self.last_entry_at = 0.0  # the last line's own timestamp
        self.model: str | None = None
        self.turn_count = 0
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
        self.offset += len(data)
        lines = (self.rest + data).split(b"\n")
        self.rest = lines.pop()
        actions: list[dict] = []
        for raw in lines:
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
        stamp = entry.get("timestamp")
        if stamp:
            self.last_entry_at = epoch(stamp)
        if kind == "user":
            return self._user(entry)
        if kind == "assistant":
            return self._assistant(entry)
        if kind == "system" and entry.get("subtype") == "stop_hook_summary":
            if self.turn is not None and self.turn["pendingEnd"]:
                return self._end("complete")
        return []

    def _user(self, entry: dict) -> list[dict]:
        message = entry.get("message") or {}
        content = message.get("content")
        actions: list[dict] = []
        if isinstance(content, list) and any(isinstance(b, dict) and b.get("type") == "tool_result" for b in content):
            for block in content:
                if isinstance(block, dict) and block.get("type") == "tool_result":
                    actions += self._tool_result(block, entry.get("toolUseResult"))
            return actions
        text = text_of(content)
        if text.lstrip().startswith(INTERRUPTED):
            return self._end("cancelled") if self.turn is not None else []
        if "turnOrigin" in entry:
            opens = bool(entry.get("turnOrigin"))
            origin = entry.get("turnOrigin")
        else:  # older transcripts: a plain prompt opens a turn
            opens = not entry.get("isMeta") and bool(text.strip()) and not text.lstrip().startswith(
                ("<command-", "<local-command", "<system-reminder>"))
            origin = "human"
        if not opens:
            return []
        if self.turn is not None:
            actions += self._end("complete")
        turn_id = "t-" + (entry.get("uuid") or f"{len(self.seen)}").replace("-", "")[:16]
        started = epoch(entry.get("timestamp"))
        self.turn = {"id": turn_id, "started": started, "parts": 0, "tools": {}, "open": set(), "pendingEnd": False,
                     "usage": None}
        self.turn_count += 1
        body = text.strip()
        if len(body) > MAX_PROMPT_TEXT:
            body = body[:MAX_PROMPT_TEXT] + "…"
        msg: dict = {"text": body}
        if origin not in ("human", None):
            msg["origin"] = {"kind": "systemNotification"}
        actions.append({"type": "chat/turnStarted", "turnId": turn_id, "startedAt": iso(started), "message": msg})
        return actions

    def _ensure_turn(self, entry: dict) -> list[dict]:
        if self.turn is not None:
            self.turn["pendingEnd"] = False
            return []
        turn_id = "t-" + (entry.get("uuid") or f"{len(self.seen)}").replace("-", "")[:16]
        started = epoch(entry.get("timestamp"))
        self.turn = {"id": turn_id, "started": started, "parts": 0, "tools": {}, "open": set(), "pendingEnd": False,
                     "usage": None}
        self.turn_count += 1
        return [{"type": "chat/turnStarted", "turnId": turn_id, "startedAt": iso(started),
                 "message": {"text": "Claude continued on its own.", "origin": {"kind": "systemNotification"}}}]

    def _assistant(self, entry: dict) -> list[dict]:
        message = entry.get("message") or {}
        blocks = [b for b in message.get("content") or [] if isinstance(b, dict)]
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
        return actions

    def _tool_result(self, block: dict, detail=None) -> list[dict]:
        turn = self.turn
        call = block.get("tool_use_id")
        if turn is None or call not in turn["open"]:
            return []
        turn["open"].discard(call)
        text = text_of(block.get("content"))
        ok = not block.get("is_error")
        past, name, tool_input = turn["tools"].get(call) or ("Used a tool", "", {})
        content, cut = output(text)
        result: dict = {"success": ok, "pastTenseMessage": past if ok else f"Failed: {past}", "content": content}
        meta = {**(changes_meta(done_changes(name, tool_input, detail)) if ok else {}), **cut}
        if not ok:
            result["error"] = {"message": text[:2000] or "The tool failed."}
        return [{"type": "chat/toolCallComplete", "turnId": turn["id"], "toolCallId": call, "result": result,
                 **({"_meta": meta} if meta else {})}]

    def _end(self, how: str) -> list[dict]:
        turn = self.turn
        self.turn = None
        if turn is None:
            return []
        end = max(self.last_entry_at, turn["started"])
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
        kind = "chat/turnComplete" if how == "complete" else "chat/turnCancelled"
        actions.append({"type": kind, "turnId": turn["id"], "duration": duration})
        return actions
