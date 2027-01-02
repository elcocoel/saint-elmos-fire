"""Claude Code's own stream-json protocol, spoken directly: the part of the Claude Agent SDK this bridge uses.

The bridge was written on the Python Claude Agent SDK (``claude-agent-sdk`` 0.2.185, MIT licence, Anthropic). The SDK
runs the user's ``claude`` CLI with ``--input-format stream-json --output-format stream-json`` and talks to it over
stdin and stdout: user messages in, Claude Code's messages out, and control requests both ways (initialize, interrupt,
set_model, set_permission_mode from here; can_use_tool, hook_callback and elicitation from Claude Code). Its package also carries a
spare 338 MB ``claude`` binary and imports ``mcp`` at the top, and this bridge uses neither: it always names the user's
own CLI. So this module speaks the same protocol itself, with the names the bridge calls (``ClaudeSDKClient``,
``ClaudeAgentOptions``, the message and permission types), ported from the SDK's ``_internal/transport/subprocess_cli.py``,
``_internal/query.py`` and ``_internal/message_parser.py`` at 0.2.185: the same command line (with Claude Code's own
system prompt, the SDK's "claude_code" preset), environment, control messages and message shapes. Only what the bridge uses is here; an unknown message type is skipped, as the SDK does.
"""

from __future__ import annotations

import asyncio
import contextlib
import json
import logging
import os
from dataclasses import dataclass, field
from typing import Any, AsyncIterable, AsyncIterator, Awaitable, Callable

#: The SDK protocol level this module speaks (the CLI reads it as CLAUDE_AGENT_SDK_VERSION).
__version__ = "0.2.185"

logger = logging.getLogger(__name__)

#: One message per line; a line this long is Claude Code's limit, not ours (a big tool result or file read).
MAX_LINE = 64 * 1024 * 1024
CONTROL_TIMEOUT_S = 60.0


class CLIError(Exception):
    """Claude Code could not be started, or stopped, or answered a control request with an error."""


# ── what Claude Code sends (the SDK's types, the fields it fills) ──────────────────────────────────────────────


@dataclass
class TextBlock:
    text: str


@dataclass
class ThinkingBlock:
    thinking: str
    signature: str = ""


@dataclass
class ToolUseBlock:
    id: str
    name: str
    input: dict[str, Any]


@dataclass
class ToolResultBlock:
    tool_use_id: str
    content: Any = None
    is_error: bool | None = None


@dataclass
class UserMessage:
    content: Any
    uuid: str | None = None
    parent_tool_use_id: str | None = None
    tool_use_result: Any = None
    tool_result_meta: Any = None
    origin: dict | None = None


@dataclass
class AssistantMessage:
    content: list
    model: str
    parent_tool_use_id: str | None = None
    error: Any = None
    usage: dict | None = None
    message_id: str | None = None
    stop_reason: str | None = None
    session_id: str | None = None
    uuid: str | None = None
    user_message_uuid: str | None = None
    user_message_uuids: list | None = None


@dataclass
class SystemMessage:
    subtype: str
    data: dict


@dataclass
class TaskStartedMessage(SystemMessage):
    task_id: str = ""
    description: str = ""
    uuid: str | None = None
    session_id: str | None = None
    tool_use_id: str | None = None
    task_type: str | None = None


@dataclass
class TaskNotificationMessage(SystemMessage):
    task_id: str = ""
    status: str | None = None
    output_file: str | None = None
    summary: str | None = None
    uuid: str | None = None
    session_id: str | None = None
    tool_use_id: str | None = None
    usage: dict | None = None


@dataclass
class TaskUpdatedMessage(SystemMessage):
    task_id: str = ""
    patch: dict = field(default_factory=dict)
    status: str | None = None
    session_id: str | None = None
    uuid: str | None = None


@dataclass
class ResultMessage:
    subtype: str
    duration_ms: int = 0
    duration_api_ms: int = 0
    is_error: bool = False
    num_turns: int = 0
    session_id: str | None = None
    stop_reason: str | None = None
    total_cost_usd: float | None = None
    usage: dict | None = None
    result: str | None = None
    model_usage: dict | None = None
    model_usage_since_last_result: dict | None = None
    permission_denials: list | None = None
    errors: list | None = None
    api_error_status: Any = None
    uuid: str | None = None
    terminal_reason: str | None = None
    user_message_uuid: str | None = None
    user_message_uuids: list | None = None


@dataclass
class StreamEvent:
    uuid: str | None
    session_id: str | None
    event: dict
    parent_tool_use_id: str | None = None
    user_message_uuid: str | None = None
    user_message_uuids: list | None = None


@dataclass
class RateLimitInfo:
    status: str
    resets_at: float | None = None
    rate_limit_type: str | None = None
    utilization: float | None = None
    overage_status: str | None = None
    overage_resets_at: float | None = None
    overage_disabled_reason: str | None = None
    raw: dict = field(default_factory=dict)


@dataclass
class RateLimitEvent:
    rate_limit_info: RateLimitInfo
    uuid: str | None = None
    session_id: str | None = None


# ── permissions and hooks (what the bridge answers) ────────────────────────────────────────────────────────────


@dataclass
class PermissionRuleValue:
    tool_name: str
    rule_content: str | None = None


@dataclass
class PermissionUpdate:
    type: str
    rules: list[PermissionRuleValue] | None = None
    behavior: str | None = None
    mode: str | None = None
    directories: list[str] | None = None
    destination: str | None = None

    def to_dict(self) -> dict[str, Any]:
        """The wire shape; a field the type needs and lacks raises ValueError (then no update is sent, as the SDK)."""
        out: dict[str, Any] = {"type": self.type, "destination": self.destination or "session"}
        if self.type in ("addRules", "replaceRules", "removeRules"):
            if self.rules is None or self.behavior is None:
                raise ValueError(f"PermissionUpdate({self.type}) needs rules and behavior")
            out["rules"] = [{"toolName": r.tool_name, **({"ruleContent": r.rule_content}
                                                         if r.rule_content is not None else {})} for r in self.rules]
            out["behavior"] = self.behavior
        elif self.type == "setMode":
            if self.mode is None:
                raise ValueError("PermissionUpdate(setMode) needs a mode")
            out["mode"] = self.mode
        elif self.type in ("addDirectories", "removeDirectories"):
            if self.directories is None:
                raise ValueError(f"PermissionUpdate({self.type}) needs directories")
            out["directories"] = self.directories
        else:
            raise ValueError(f"PermissionUpdate type {self.type!r} can't be sent")
        return out

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> "PermissionUpdate":
        rules = None
        if data.get("rules") is not None:
            rules = [PermissionRuleValue(tool_name=r["toolName"], rule_content=r.get("ruleContent"))
                     for r in data["rules"]]
        return cls(type=data["type"], rules=rules, behavior=data.get("behavior"), mode=data.get("mode"),
                   directories=data.get("directories"), destination=data.get("destination"))


@dataclass
class ToolPermissionContext:
    signal: Any = None
    suggestions: list[PermissionUpdate] = field(default_factory=list)
    tool_use_id: str | None = None
    agent_id: str | None = None
    blocked_path: str | None = None
    decision_reason: str | None = None
    title: str | None = None
    display_name: str | None = None
    description: str | None = None


@dataclass
class PermissionResultAllow:
    behavior: str = "allow"
    updated_input: dict[str, Any] | None = None
    updated_permissions: list[PermissionUpdate] | None = None


@dataclass
class PermissionResultDeny:
    behavior: str = "deny"
    message: str = ""
    interrupt: bool = False


@dataclass
class HookMatcher:
    matcher: str | None = None
    hooks: list[Callable[..., Awaitable[dict]]] = field(default_factory=list)
    timeout: float | None = None


@dataclass
class ClaudeAgentOptions:
    """The options the bridge sets (the SDK's names and meanings)."""

    cwd: str | None = None
    cli_path: str | None = None
    model: str | None = None
    permission_mode: str | None = None
    resume: str | None = None
    session_id: str | None = None
    include_partial_messages: bool = False
    can_use_tool: Callable[[str, dict, ToolPermissionContext], Awaitable[Any]] | None = None
    #: A connected server's question for the user (its form, or a page to open), as Claude Code sends it; the server's
    #: answer comes back ({"action", "content"}). Without it Claude Code tells the server "cancel".
    on_elicitation: Callable[[dict], Awaitable[dict]] | None = None
    hooks: dict[str, list[HookMatcher]] | None = None
    setting_sources: list[str] | None = None
    effort: str | None = None
    stderr: Callable[[str], None] | None = None
    client_app: str | None = None
    env: dict[str, str] = field(default_factory=dict)
    #: More folders the session may read without asking (Claude Code's --add-dir), beside ``cwd``.
    add_dirs: list[str] = field(default_factory=list)
    #: More of the CLI's own arguments, as given (Fire's window as MCP tools: --mcp-config and --allowedTools).
    extra_args: list[str] = field(default_factory=list)


# ── one line of Claude Code's output → a message (message_parser.py's mapping) ─────────────────────────────────


def _blocks(raw: list) -> list:
    out: list = []
    for block in raw:
        if not isinstance(block, dict):
            continue
        kind = block.get("type")
        if kind == "text":
            out.append(TextBlock(text=block.get("text") or ""))
        elif kind == "thinking":
            out.append(ThinkingBlock(thinking=block.get("thinking") or "", signature=block.get("signature") or ""))
        elif kind == "tool_use":
            out.append(ToolUseBlock(id=block.get("id") or "", name=block.get("name") or "",
                                    input=block.get("input") if isinstance(block.get("input"), dict) else {}))
        elif kind == "tool_result":
            out.append(ToolResultBlock(tool_use_id=block.get("tool_use_id") or "", content=block.get("content"),
                                       is_error=block.get("is_error")))
    return out


def parse_message(data: dict) -> Any | None:
    """A typed message, or None for a line the bridge has no use for (hook events, unknown types)."""
    kind = data.get("type")
    if kind == "user":
        message = data.get("message") or {}
        content = message.get("content")
        return UserMessage(content=_blocks(content) if isinstance(content, list) else content, uuid=data.get("uuid"),
                           parent_tool_use_id=data.get("parent_tool_use_id"),
                           tool_use_result=data.get("tool_use_result"),
                           tool_result_meta=data.get("tool_result_meta"), origin=data.get("origin"))
    if kind == "assistant":
        message = data.get("message") or {}
        return AssistantMessage(
            content=_blocks(message.get("content") or []), model=message.get("model") or "",
            parent_tool_use_id=data.get("parent_tool_use_id"), error=data.get("error"), usage=message.get("usage"),
            message_id=message.get("id"), stop_reason=message.get("stop_reason"), session_id=data.get("session_id"),
            uuid=data.get("uuid"), user_message_uuid=data.get("user_message_uuid"),
            user_message_uuids=data.get("user_message_uuids"))
    if kind == "system":
        subtype = data.get("subtype") or ""
        if subtype in ("hook_started", "hook_response"):
            return None
        if subtype == "task_started":
            return TaskStartedMessage(subtype, data, task_id=data.get("task_id") or "",
                                      description=data.get("description") or "", uuid=data.get("uuid"),
                                      session_id=data.get("session_id"), tool_use_id=data.get("tool_use_id"),
                                      task_type=data.get("task_type"))
        if subtype == "task_notification":
            return TaskNotificationMessage(subtype, data, task_id=data.get("task_id") or "", status=data.get("status"),
                                           output_file=data.get("output_file"), summary=data.get("summary"),
                                           uuid=data.get("uuid"), session_id=data.get("session_id"),
                                           tool_use_id=data.get("tool_use_id"), usage=data.get("usage"))
        if subtype == "task_updated":
            patch = data.get("patch") if isinstance(data.get("patch"), dict) else {}
            return TaskUpdatedMessage(subtype, data, task_id=data.get("task_id") or "", patch=patch,
                                      status=patch.get("status"), session_id=data.get("session_id"),
                                      uuid=data.get("uuid"))
        return SystemMessage(subtype, data)
    if kind == "result":
        return ResultMessage(
            subtype=data.get("subtype") or "", duration_ms=data.get("duration_ms") or 0,
            duration_api_ms=data.get("duration_api_ms") or 0, is_error=bool(data.get("is_error")),
            num_turns=data.get("num_turns") or 0, session_id=data.get("session_id"),
            stop_reason=data.get("stop_reason"), total_cost_usd=data.get("total_cost_usd"), usage=data.get("usage"),
            result=data.get("result"), model_usage=data.get("modelUsage"),
            model_usage_since_last_result=data.get("model_usage_since_last_result"),
            permission_denials=data.get("permission_denials"), errors=data.get("errors"),
            api_error_status=data.get("api_error_status"), uuid=data.get("uuid"),
            terminal_reason=data.get("terminal_reason"), user_message_uuid=data.get("user_message_uuid"),
            user_message_uuids=data.get("user_message_uuids"))
    if kind == "stream_event":
        return StreamEvent(uuid=data.get("uuid"), session_id=data.get("session_id"), event=data.get("event") or {},
                           parent_tool_use_id=data.get("parent_tool_use_id"),
                           user_message_uuid=data.get("user_message_uuid"),
                           user_message_uuids=data.get("user_message_uuids"))
    if kind == "rate_limit_event":
        info = data.get("rate_limit_info") or {}
        return RateLimitEvent(rate_limit_info=RateLimitInfo(
            status=info.get("status") or "", resets_at=info.get("resetsAt"), rate_limit_type=info.get("rateLimitType"),
            utilization=info.get("utilization"), overage_status=info.get("overageStatus"),
            overage_resets_at=info.get("overageResetsAt"), overage_disabled_reason=info.get("overageDisabledReason"),
            raw=info), uuid=data.get("uuid"), session_id=data.get("session_id"))
    return None


# ── one Claude Code process ────────────────────────────────────────────────────────────────────────────────────


def build_command(options: ClaudeAgentOptions) -> list[str]:
    """The CLI's arguments, as the SDK builds them for these options (subprocess_cli.py _build_command)."""
    if not options.cli_path:
        raise CLIError("Claude Code's command-line tool (claude) isn't on this computer.")
    # No --system-prompt: Claude Code's own default prompt, as in Claude Code itself (the SDK's "claude_code" preset;
    # the SDK's bare default, --system-prompt "", would run the chats without it).
    cmd = [options.cli_path, "--output-format", "stream-json", "--verbose"]
    if options.model:
        cmd += ["--model", options.model]
    if options.can_use_tool is not None:
        cmd += ["--permission-prompt-tool", "stdio"]  # permission requests come over the control protocol
    if options.permission_mode:
        cmd += ["--permission-mode", options.permission_mode]
    # --flag=value, so a value can never be read as another flag
    if options.resume:
        cmd.append(f"--resume={options.resume}")
    if options.session_id:
        cmd.append(f"--session-id={options.session_id}")
    if options.include_partial_messages:
        cmd.append("--include-partial-messages")
    if options.setting_sources is not None:
        cmd.append(f"--setting-sources={','.join(options.setting_sources)}")
    if options.effort is not None:
        cmd += ["--effort", options.effort]
    for folder in options.add_dirs:
        cmd.append(f"--add-dir={folder}")
    cmd += options.extra_args
    cmd += ["--input-format", "stream-json"]
    return cmd


def build_env(options: ClaudeAgentOptions) -> dict[str, str]:
    """The SDK's environment for the CLI: marked as an SDK session (so it isn't listed as the Claude app's own)."""
    env = {k: v for k, v in os.environ.items() if k != "CLAUDECODE"}
    env.update({"CLAUDE_CODE_ENTRYPOINT": "sdk-py", **options.env, "CLAUDE_AGENT_SDK_VERSION": __version__})
    env.pop("CLAUDE_AGENT_SDK_DERIVED_CLIENT_APP", None)
    if options.client_app is not None:
        env["CLAUDE_AGENT_SDK_CLIENT_APP"] = options.client_app
    env.setdefault("CLAUDE_CODE_SDK_READS_SESSION_STATE", "1")
    env.setdefault("CLAUDE_CODE_ENABLE_TODO_TOOLS", "1")  # its to-do list, off by itself; the user's own word wins
    if options.cwd:
        env["PWD"] = options.cwd
    return env


def _hook_output(output: dict | None) -> dict:
    """Python-safe names (async_, continue_) to the CLI's."""
    return {{"async_": "async", "continue_": "continue"}.get(k, k): v for k, v in (output or {}).items()}


_END = object()


class ClaudeSDKClient:
    """One Claude Code process for one chat, its stdin and stdout kept open (the SDK's streaming client)."""

    def __init__(self, options: ClaudeAgentOptions) -> None:
        self.options = options
        self._proc: asyncio.subprocess.Process | None = None
        self._reader: asyncio.Task | None = None
        self._stderr_task: asyncio.Task | None = None
        self._messages: asyncio.Queue = asyncio.Queue()
        self._pending: dict[str, asyncio.Future] = {}
        self._inflight: dict[str, asyncio.Task] = {}
        self._hooks: dict[str, Callable] = {}
        self._write_lock = asyncio.Lock()
        self._counter = 0
        self._server_info: dict | None = None
        self._exit_error: Exception | None = None

    # ── start, stop ──

    async def connect(self) -> None:
        options = self.options
        from fire_engine.cli_launch import launch

        cmd, env = launch(build_command(options), build_env(options), app="claude-code")
        try:
            self._proc = await asyncio.create_subprocess_exec(
                *cmd, stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE,
                stderr=asyncio.subprocess.PIPE if options.stderr is not None else asyncio.subprocess.DEVNULL,
                cwd=options.cwd, env=env, limit=MAX_LINE)
        except FileNotFoundError as exc:
            if options.cwd and not os.path.isdir(options.cwd):
                raise CLIError(f"Working directory does not exist: {options.cwd}") from exc
            raise CLIError(f"Claude Code not found at: {options.cli_path}") from exc
        except OSError as exc:
            raise CLIError(f"Failed to start Claude Code: {exc}") from exc
        self._reader = asyncio.ensure_future(self._read())
        if options.stderr is not None:
            self._stderr_task = asyncio.ensure_future(self._read_stderr())
        hooks: dict[str, list] = {}
        for event, matchers in (options.hooks or {}).items():
            for matcher in matchers or []:
                ids = []
                for callback in matcher.hooks:
                    callback_id = f"hook_{len(self._hooks)}"
                    self._hooks[callback_id] = callback
                    ids.append(callback_id)
                config: dict[str, Any] = {"matcher": matcher.matcher, "hookCallbackIds": ids}
                if matcher.timeout is not None:
                    config["timeout"] = matcher.timeout
                hooks.setdefault(event, []).append(config)
        timeout = max(int(os.environ.get("CLAUDE_CODE_STREAM_CLOSE_TIMEOUT", "60000")) / 1000.0, 60.0)
        try:
            self._server_info = await self._control({"subtype": "initialize", "hooks": hooks or None}, timeout)
        except BaseException:
            await self.disconnect()
            raise

    async def disconnect(self) -> None:
        proc, self._proc = self._proc, None
        if proc is None:
            return
        for task in list(self._inflight.values()):
            task.cancel()
        async with self._write_lock:
            if proc.stdin is not None:
                with contextlib.suppress(Exception):
                    proc.stdin.close()
        if proc.returncode is None:
            try:
                await asyncio.wait_for(proc.wait(), 5)
            except asyncio.TimeoutError:
                with contextlib.suppress(ProcessLookupError):
                    proc.terminate()
                try:
                    await asyncio.wait_for(proc.wait(), 5)
                except asyncio.TimeoutError:
                    with contextlib.suppress(ProcessLookupError):
                        proc.kill()
                    with contextlib.suppress(Exception):
                        await asyncio.wait_for(proc.wait(), 5)
        for task in (self._reader, self._stderr_task):
            if task is not None and not task.done():
                task.cancel()
        self._messages.put_nowait(_END)

    # ── what the bridge calls ──

    async def query(self, prompt: str | AsyncIterable[dict], session_id: str = "default") -> None:
        if isinstance(prompt, str):
            await self._write({"type": "user", "message": {"role": "user", "content": prompt},
                               "parent_tool_use_id": None, "session_id": session_id})
            return
        async for message in prompt:
            message.setdefault("session_id", session_id)
            await self._write(message)

    async def receive_messages(self) -> AsyncIterator[Any]:
        while True:
            data = await self._messages.get()
            if data is _END:
                if self._exit_error is not None:
                    raise self._exit_error
                return
            message = parse_message(data)
            if message is not None:
                yield message

    async def interrupt(self) -> None:
        await self._control({"subtype": "interrupt"})

    async def set_model(self, model: str | None = None) -> None:
        await self._control({"subtype": "set_model", "model": model})

    async def set_permission_mode(self, mode: str) -> None:
        await self._control({"subtype": "set_permission_mode", "mode": mode})

    async def hooks_listing(self) -> dict:
        return await self._control({"subtype": "get_hooks_listing"}, timeout=3)

    async def effective_settings(self) -> dict:
        return await self._control({"subtype": "get_settings"}, timeout=3)

    async def rewind(self, message: str, last: str) -> dict:
        """Take the user's ``message`` and what came after it out of the conversation. ``last``: the last one Fire knows of; with
        a later one Claude Code refuses, as when another program has the chat open."""
        return await self._control({"subtype": "rewind_conversation", "target_message_uuid": message,
                                    "last_seen_user_message_uuid": last, "refuse_if_open_elsewhere": True}, timeout=30)

    async def knows_rewind(self) -> bool:
        """Asked for no message, a Claude Code that has it says one is missing; an older one doesn't know the request."""
        try:
            await self._control({"subtype": "rewind_conversation"}, timeout=10)
        except (CLIError, TimeoutError) as exc:
            return "target_message_uuid" in str(exc)
        return False

    async def session_usage(self) -> dict:
        return await self._control({"subtype": "get_usage", "skip_behaviors": True}, timeout=3)

    async def context_usage(self) -> dict:
        return await self._control({"subtype": "get_context_usage"}, timeout=10)

    async def mcp_status(self) -> dict:
        return await self._control({"subtype": "mcp_status"}, timeout=3)

    async def get_server_info(self) -> dict | None:
        """Claude Code's answer to initialize (its models, commands, version)."""
        return self._server_info

    # ── the wire ──

    async def _write(self, data: dict) -> None:
        async with self._write_lock:
            proc = self._proc
            if proc is None or proc.stdin is None:
                raise CLIError("Claude Code isn't running for this chat.")
            if proc.returncode is not None:
                raise CLIError(f"Cannot write to terminated process (exit code: {proc.returncode})")
            try:
                proc.stdin.write((json.dumps(data) + "\n").encode())
                await proc.stdin.drain()
            except (OSError, RuntimeError) as exc:
                raise CLIError(f"Failed to write to Claude Code: {exc}") from exc

    async def _control(self, request: dict, timeout: float = CONTROL_TIMEOUT_S) -> dict:
        self._counter += 1
        request_id = f"req_{self._counter}_{os.urandom(4).hex()}"
        future = asyncio.get_running_loop().create_future()
        self._pending[request_id] = future
        try:
            await self._write({"type": "control_request", "request_id": request_id, "request": request})
            response = await asyncio.wait_for(future, timeout)
        except asyncio.TimeoutError as exc:
            raise CLIError(f"Control request timeout: {request.get('subtype')}") from exc
        finally:
            self._pending.pop(request_id, None)
        data = response.get("response")
        return data if isinstance(data, dict) else {}

    async def _read(self) -> None:
        proc = self._proc
        assert proc is not None and proc.stdout is not None
        try:
            while True:
                try:
                    line = await proc.stdout.readline()
                except ValueError:  # a line over MAX_LINE: drop it, keep reading
                    logger.warning("a line from Claude Code was over %s bytes; skipped", MAX_LINE)
                    continue
                if not line:
                    break
                text = line.decode("utf-8", "replace").strip()
                if not text.startswith("{"):
                    continue  # blank, or a debug line some builds write to stdout
                try:
                    data = json.loads(text)
                except ValueError:
                    logger.warning("skipped a line from Claude Code that isn't JSON: %s", text[:200])
                    continue
                if isinstance(data, dict):
                    self._route(data)
        except asyncio.CancelledError:
            raise
        except Exception as exc:  # noqa: BLE001
            self._exit_error = CLIError(f"Reading from Claude Code failed: {exc}")
        code = await proc.wait() if proc.returncode is None else proc.returncode
        if code and self._exit_error is None and self._proc is proc:
            self._exit_error = CLIError(f"Command failed with exit code {code}")
        for future in self._pending.values():
            if not future.done():
                future.set_exception(CLIError("Claude Code stopped"))
        self._messages.put_nowait(_END)

    def _route(self, data: dict) -> None:
        kind = data.get("type")
        if kind == "control_response":
            response = data.get("response") or {}
            future = self._pending.get(response.get("request_id"))
            if future is not None and not future.done():
                if response.get("subtype") == "error":
                    future.set_exception(CLIError(str(response.get("error") or "Unknown error")))
                else:
                    future.set_result(response)
            return
        if kind == "control_request":
            request_id = data.get("request_id")
            task = asyncio.ensure_future(self._answer(data))
            if request_id:
                self._inflight[request_id] = task
                task.add_done_callback(lambda _t, rid=request_id: self._inflight.pop(rid, None))
            return
        if kind == "control_cancel_request":
            task = self._inflight.pop(data.get("request_id"), None)
            if task is not None:
                task.cancel()
            return
        if kind == "system" and data.get("subtype") == "session_state_changed" and data.get("sdk_host_only") is True:
            return  # sent only because we asked (CLAUDE_CODE_SDK_READS_SESSION_STATE)
        self._messages.put_nowait(data)

    async def _answer(self, message: dict) -> None:
        """A control request from Claude Code: a permission (can_use_tool), a hook callback or a server's question."""
        request_id = message.get("request_id")
        request = message.get("request") or {}
        subtype = request.get("subtype")
        try:
            if subtype == "can_use_tool":
                if self.options.can_use_tool is None:
                    raise CLIError("canUseTool callback is not provided")
                original = request.get("input")
                context = ToolPermissionContext(
                    suggestions=[PermissionUpdate.from_dict(s) for s in request.get("permission_suggestions") or []],
                    tool_use_id=request.get("tool_use_id"), agent_id=request.get("agent_id"),
                    blocked_path=request.get("blocked_path"), decision_reason=request.get("decision_reason"),
                    title=request.get("title"), display_name=request.get("display_name"),
                    description=request.get("description"))
                result = await self.options.can_use_tool(request.get("tool_name"), original, context)
                if isinstance(result, PermissionResultAllow):
                    answer: dict[str, Any] = {"behavior": "allow", "updatedInput": result.updated_input
                                              if result.updated_input is not None else original}
                    if result.updated_permissions is not None:
                        try:
                            answer["updatedPermissions"] = [u.to_dict() for u in result.updated_permissions]
                        except ValueError as exc:  # all together or none, as the SDK
                            logger.warning("allowed, but no permission updates were sent: %s", exc)
                elif isinstance(result, PermissionResultDeny):
                    answer = {"behavior": "deny", "message": result.message}
                    if result.interrupt:
                        answer["interrupt"] = True
                else:
                    raise TypeError(f"can_use_tool must return a PermissionResult, got {type(result)}")
            elif subtype == "hook_callback":
                callback = self._hooks.get(request.get("callback_id"))
                if callback is None:
                    raise CLIError(f"No hook callback found for ID: {request.get('callback_id')}")
                answer = _hook_output(await callback(request.get("input"), request.get("tool_use_id"),
                                                     {"signal": None}))
            elif subtype == "elicitation" and self.options.on_elicitation is not None:
                answer = await self.options.on_elicitation(request)
            else:
                raise CLIError(f"Unsupported control request subtype: {subtype}")
            await self._write({"type": "control_response", "response": {
                "subtype": "success", "request_id": request_id, "response": answer}})
        except asyncio.CancelledError:
            raise  # Claude Code gave up on it: no answer
        except Exception as exc:  # noqa: BLE001
            with contextlib.suppress(Exception):
                await self._write({"type": "control_response", "response": {
                    "subtype": "error", "request_id": request_id, "error": str(exc)}})

    async def _read_stderr(self) -> None:
        proc = self._proc
        if proc is None or proc.stderr is None:
            return
        with contextlib.suppress(Exception):
            while line := await proc.stderr.readline():
                text = line.decode("utf-8", "replace").rstrip()
                if text and self.options.stderr is not None:
                    self.options.stderr(text)
