"""A bounded page of Copilot CLI's durable, chronological event journal."""

from collections import Counter, deque
from contextlib import suppress
from datetime import datetime, timedelta
from functools import lru_cache
import json
import re
from uuid import UUID

MAX_EVENT_BYTES = 8 * 1024 * 1024
MAX_TEXT = 32_000
SHELL_TRAILER = re.compile(r"\n?<shellId: \d+ completed with exit code -?\d+>\s*$")


def _time(value):
    if isinstance(value, str):
        try:
            return int(datetime.fromisoformat(value.replace("Z", "+00:00")).timestamp() * 1000)
        except (ValueError, OverflowError, OSError):
            pass
    return None


def _events(journal):
    with journal.open("rb") as stream:
        index = 0
        while line := stream.readline(MAX_EVENT_BYTES + 1):
            index += 1
            if len(line) > MAX_EVENT_BYTES:
                while line and not line.endswith(b"\n"):
                    line = stream.readline(MAX_EVENT_BYTES + 1)
                continue
            if not line.endswith(b"\n"):
                break  # A concurrent append has not committed this record yet.
            try:
                event = json.loads(line)
            except (ValueError, RecursionError):
                continue
            if isinstance(event, dict) and isinstance(event.get("data"), dict):
                yield index, event


def _tool_subject(data):
    args = data.get("arguments")
    if not isinstance(args, dict):
        return None
    return next((args[key] for key in ("command", "path", "description")
                 if isinstance(args.get(key), str) and args[key].strip()), None)


def _tool_output(data):
    result, error = data.get("result"), data.get("error")
    output = result.get("content") if isinstance(result, dict) else None
    if not isinstance(output, str) and isinstance(error, dict):
        output = error.get("message")
    if not isinstance(output, str):
        return None
    if isinstance(data.get("shellExecution"), dict):
        output = SHELL_TRAILER.sub("", output)
    return output if output.strip() else None


def timeline_tool_detail(journal, call):
    """Read one tool through its native call ID, within the already resolved journal."""
    subject = output = None
    for _, event in _events(journal):
        data = event["data"]
        if data.get("toolCallId") != call:
            continue
        if event.get("type") == "tool.execution_start":
            subject = _tool_subject(data)
        elif event.get("type") == "tool.execution_complete":
            output = _tool_output(data)
    text = "\n\n".join(part for part in (subject, output) if part)
    return {"text": text[:MAX_TEXT], "partial": len(text) > MAX_TEXT} if text else None


def message_times(journal):
    """When the user sent each message, in their order."""
    return [event["timestamp"] for _, event in _events(journal)
            if event.get("type") == "user.message" and _time(event.get("timestamp"))
            and not (event.get("agentId") or event["data"].get("agentId") or event["data"].get("source"))]


def last_error(journal):
    """Copilot's own sentence for a turn that failed (``session.error``), when it is the newest turn's; else None."""
    said = None
    for _, event in _events(journal):
        if event.get("type") == "user.message":
            said = None
        elif event.get("type") == "session.error" and isinstance(event["data"].get("message"), str):
            said = event["data"]["message"]
    return said


def task_groups(journal):
    agents, shells = {}, {}
    for _, event in _events(journal):
        kind, data = event.get("type"), event["data"]
        if kind == "session.shutdown":
            for task in (*agents.values(), *shells.values()):
                if task["status"] == "running":
                    task["status"] = "unknown"
            continue
        call = data.get("toolCallId")
        if not isinstance(call, str) or not call:
            continue
        at = event.get("timestamp")
        stamp = at if _time(at) is not None else None
        if kind in ("subagent.started", "subagent.completed", "subagent.failed"):
            title = data.get("agentDisplayName") or data.get("agentName")
            if isinstance(title, str) and title:
                agents.setdefault(call, {"id": call, "name": title})
            if call in agents:
                task = agents[call]
                task["status"] = {"subagent.started": "running", "subagent.completed": "completed",
                                  "subagent.failed": "failed"}[kind]
                if stamp:
                    task["started" if kind == "subagent.started" else "finished"] = stamp
                if isinstance(data.get("model"), str):
                    task["model"] = data["model"]
        elif kind == "tool.execution_start" and data.get("toolName") in ("bash", "powershell"):
            args = data.get("arguments")
            if isinstance(args, dict) and args.get("mode") == "async":
                task = {"id": call, "name": data.get("toolTitle") or "Shell command", "status": "running"}
                if isinstance(args.get("description"), str) and args["description"]:
                    task["name"] = args["description"]
                if stamp:
                    task["started"] = stamp
                shells[call] = task
        elif kind == "tool.execution_complete" and call in shells:
            shell = data.get("shellExecution") or {}
            if data.get("success") is False or type(shell.get("exitCode")) is int:
                task = shells[call]
                task["status"] = "failed" if data.get("success") is False or shell.get("exitCode") != 0 else "completed"
                if stamp:
                    task["finished"] = stamp
    return list(agents.values()), list(shells.values())


USAGE_COUNTERS = ("inputTokens", "outputTokens", "cacheReadTokens", "cacheWriteTokens", "reasoningTokens", "duration")


def read_session_metrics(journal):
    models, limits, seen = {}, {}, set()
    context = {}
    summary = {}
    started = ended = None
    for _, event in _events(journal):
        data = event["data"]
        kind = event.get("type")
        ended = _time(event.get("timestamp")) or ended
        if kind == "session.start":
            started = _time(data.get("startTime")) or _time(event.get("timestamp"))
        elif kind == "session.usage_record":
            usage = data.get("usage")
            if not isinstance(usage, dict) or not isinstance(model := usage.get("model"), str) or not model:
                continue
            accounting = usage.get("accounting") or {}
            source = accounting.get("sourceSessionId")
            sequence = accounting.get("sequence")
            key = (source, sequence) if isinstance(source, str) and type(sequence) is int else usage.get("apiCallId")
            if isinstance(key, (str, tuple)):
                if key in seen:
                    continue
                seen.add(key)
            metrics = models.setdefault(model, {"requests": 0})
            metrics["requests"] += 1
            for name in USAGE_COUNTERS:
                value = usage.get(name)
                if type(value) in (int, float) and 0 <= value < 2**53:
                    metrics[name] = metrics.get(name, 0) + round(value)
            if isinstance(usage.get("maxPromptTokens"), int) and usage["maxPromptTokens"] > 0:
                limits[model] = usage["maxPromptTokens"]
        elif kind in ("session.shutdown", "session.usage_info"):
            if kind == "session.shutdown":
                if isinstance(data.get("codeChanges"), dict):
                    summary.update({key: data["codeChanges"][key] for key in ("linesAdded", "linesRemoved")
                                    if type(data["codeChanges"].get(key)) is int and data["codeChanges"][key] >= 0})
                if started is None and type(data.get("sessionStartTime")) is int:
                    started = data["sessionStartTime"]
            if type(data.get("currentTokens")) is int:
                context = dict(data)
                model = context.get("currentModel")
                limit = context.get("tokenLimit") or (limits.get(model) if isinstance(model, str) else None)
                if type(limit) is int and limit > 0:
                    context["maxPromptTokens"] = limit
    if started is not None and ended is not None:
        summary["openTime"] = max(0, ended - started)
    return models, context, summary


@lru_cache(maxsize=512)
def _daily_messages(journal, stamp, first, today):
    counts = Counter()
    with suppress(OSError):
        for _, event in _events(journal):
            if event.get("type") != "user.message":
                continue
            data = event["data"]
            if (event.get("agentId") or data.get("agentId") or data.get("parentToolCallId")
                    or data.get("isAutopilotContinuation") is True):
                continue
            source = data.get("source")
            if isinstance(source, str) and source not in ("", "user") and not source.startswith(("command-", "schedule-", "autopilot-")):
                continue
            if (stamp_ms := _time(event.get("timestamp"))) is not None:
                day = datetime.fromtimestamp(stamp_ms / 1000).date()
                if first <= day <= today:
                    counts[day] += 1
    return counts


def local_activity(profile, today):
    first = today - timedelta(days=179)
    cutoff = datetime.combine(first, datetime.min.time()).timestamp()
    journals = []
    for parent in (profile / "session-state").glob("*"):
        with suppress(ValueError, OSError):
            if str(UUID(parent.name)) != parent.name:
                continue
            journal = parent / "events.jsonl"
            if journal.resolve() != journal or not journal.is_file():
                continue
            stat = journal.stat()
            if stat.st_mtime >= cutoff:
                journals.append((stat.st_mtime_ns, stat.st_size, journal))
    counts = Counter()
    for modified, size, journal in sorted(journals, reverse=True)[:500]:
        counts.update(_daily_messages(journal, (modified, size), first, today))
    days = (first + timedelta(days=offset) for offset in range(180))
    return [{"date": day.isoformat(), "count": counts[day]} for day in days]


def timeline_page(journal, *, before, limit):
    """Keep a tool at its start record, even if its completion crosses a page boundary."""
    held = deque()
    tools = {}
    has_older = False
    for index, event in _events(journal):
        kind, data = event.get("type"), event["data"]
        call = data.get("toolCallId")
        if kind == "tool.execution_complete" and isinstance(call, str) and call in tools:
            tool = tools[call]
            tool["state"] = "failed" if data.get("success") is False else "completed"
            if output := _tool_output(data):
                tool["output"] = output[:MAX_TEXT]
                if len(output) > MAX_TEXT:
                    tool["partial"] = True
            continue
        if before is not None and index >= before:
            continue
        ident = event.get("id")
        if not isinstance(ident, str) or not ident:
            continue
        item = {"itemId": ident, "sequence": index, "observedAt": _time(event.get("timestamp"))}
        tool_key = None
        if kind in ("user.message", "assistant.message"):
            words = data.get("content")
            if data.get("source") or not isinstance(words, str) or not words.strip():
                continue
            item.update(kind="message", role=kind.split(".", 1)[0], text=words[:MAX_TEXT])
        elif kind == "tool.execution_start" and isinstance(call, str):
            title = data.get("toolTitle") or data.get("toolName")
            if not isinstance(title, str) or not title.strip():
                continue
            args = data.get("arguments")
            if data.get("toolName") in ("bash", "powershell") and isinstance(args, dict):
                description = args.get("description")
                title = "Shell · " + description if isinstance(description, str) and description.strip() else "Shell"
            tool = {"name": title[:240], "state": "running"}
            if subject := _tool_subject(data):
                tool["input"] = subject[:MAX_TEXT]
            item.update(kind="tool-call", tool=tool)
            tool_key = call
            tools[call] = tool
        else:
            continue
        held.append((item, tool_key))
        if len(held) > limit:
            evicted, key = held.popleft()
            if key and tools.get(key) is evicted.get("tool"):
                tools.pop(key)
            has_older = True
    items = [item for item, _ in held]
    return {"items": items, "hasOlder": has_older, "oldestSequence": items[0]["sequence"] if items else None}
