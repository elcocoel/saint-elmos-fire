"""Read Pi's session tree without acquiring or changing an external session."""
from contextlib import suppress
from dataclasses import dataclass
from datetime import datetime
from functools import partial
import json
import os
from pathlib import Path
import re

from saint_elmo_kit import approval_words, usage as shape
from saint_elmo_kit.chat_files import listing
from saint_elmo_kit.notice import notice_part
from saint_elmo_kit.pictures import of_message, of_result
from saint_elmo_kit.usage_days import day_of
from saint_elmo_kit.tool_facts import asks_meta, changes_meta, output, patch_change, steered_part, text_change


@dataclass(frozen=True)
class Record:
    id: str
    path: Path
    cwd: Path
    timestamp: str
    title: str
    name: str | None
    message_count: int
    modified: str
    parent_id: str | None = None
    first: str = ""  # what the user said first, as far as a run of Orca's own is told by it
    spoken: tuple[int, int] = (0, 0)  # how many messages are the user's, and how many are theirs or the agent's


def read_records(lines):
    for line in lines:
        if not line.endswith("\n"):
            break
        try:
            row = json.loads(line)
        except ValueError:
            continue
        if isinstance(row, dict):
            yield row


def records(path):
    with path.open(encoding="utf-8", errors="replace") as stream:
        yield from read_records(stream)


def session_index(entries, created):
    name, first_prompt, activity = None, None, None
    count = theirs = both = 0
    for row in entries:
        if row.get("type") == "session_info":
            name = row["name"].strip() or None if isinstance(row.get("name"), str) else None
        if row.get("type") != "message":
            continue
        count += 1
        message = row.get("message")
        if first_prompt is None and isinstance(message, dict) and message.get("role") == "user":
            first_prompt = message_text(message).strip() or None
        if isinstance(message, dict) and message.get("role") in ("user", "assistant"):
            theirs, both = theirs + (message["role"] == "user"), both + 1
            try:
                when = (datetime.fromtimestamp(message["timestamp"] / 1000, tz=datetime.fromisoformat(created).tzinfo)
                        if type(message.get("timestamp")) in (int, float) else datetime.fromisoformat(row["timestamp"]))
                if activity is None or when > activity:
                    activity = when
            except (KeyError, TypeError, ValueError, OverflowError, OSError):
                pass
    return " ".join((name or first_prompt or "(no messages)").split()), name, count, activity.isoformat() if activity else created, \
        (first_prompt or "")[:60], (theirs, both)


#: The folder a session keeps its helpers' files in, named as its own file is (Orca v1.4.310,
#: ai-vault/scanners/omp/session-scanner-omp-subagent-transcripts.ts): no chats of the user are in it.
HELPERS = re.compile(r"\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z_[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}", re.I)


def session_files(root):
    """Every session's file, right in the store or in a folder of it, and when it was written: nothing of it is read or kept."""
    def journal(name):
        return name.endswith(".jsonl")

    yield from listing(root, journal)
    try:
        with os.scandir(root) as entries:
            folders = (entry.path for entry in entries if entry.is_dir(follow_symlinks=False) and not HELPERS.fullmatch(entry.name))
            for folder in folders:
                yield from listing(folder, journal)
    except OSError:
        return


def session_header(path):
    with path.open(encoding="utf-8", errors="replace") as stream:
        return json.loads(stream.readline())


def session_record(path, root):
    """What one file says of its session. None: it isn't one of the store's."""
    if (path.suffix != ".jsonl" or path.is_symlink()
            or path.parent != root and (path.parent.parent != root or path.parent.is_symlink() or HELPERS.fullmatch(path.parent.name))):
        return None
    try:
        with path.open(encoding="utf-8", errors="replace") as stream:
            header = json.loads(stream.readline())
            ident = header["id"]
            cwd = Path(header["cwd"])
            stamp = header["timestamp"]
            if (header["type"] != "session" or not cwd.is_absolute() or not isinstance(stamp, str)
                    or not re.fullmatch(r"[A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?", ident)):
                return None
            title, name, count, modified, first, spoken = session_index(read_records(stream), stamp)
        parent, parent_id = header.get("parentSession"), None
        if isinstance(parent, str) and "\0" not in parent and Path(parent).is_absolute():
            with suppress(KeyError, TypeError, ValueError, AttributeError, OSError):
                parent_id = str(session_header(Path(parent))["id"])
        return Record(ident, path, cwd, stamp, title, name, count, modified, parent_id, first, spoken)
    except (KeyError, TypeError, ValueError, AttributeError, OSError):
        return None


def session_catalog(root):
    """The sessions of one chat's own folder."""
    return [record for _, path in session_files(root) if (record := session_record(Path(path), root)) is not None]


def message_text(message):
    content = message.get("content")
    if isinstance(content, str):
        return content
    return "\n".join(block["text"] for block in (content if isinstance(content, list) else [])
                     if isinstance(block, dict) and block.get("type") == "text" and isinstance(block.get("text"), str))


def journal_entries(path):
    entries = {}
    leaf = None
    for index, row in enumerate(records(path)):
        if row.get("type") == "session":
            continue
        if not isinstance(row.get("id"), str):
            # Pi v1 journals are linear and don't carry entry IDs.
            row = {**row, "id": f"legacy-{index}", "parentId": leaf}
        leaf = row["id"]
        entries[leaf] = row
    return entries, leaf


def tool_words(name, args):
    """What a call's row says beside its name: the command, the file, else the call's own arguments."""
    if not isinstance(args, dict):
        return ""
    if name in ("bash", "powershell") and isinstance(args.get("command"), str):
        return args["command"]
    if name in ("read", "write", "edit") and isinstance(args.get("path"), str):
        return json.dumps({"path": args["path"]}, ensure_ascii=False)
    return json.dumps(args, ensure_ascii=False)[:2000] if args else ""


def tool_changes(name, args, details):
    """The file one finished ``edit`` or ``write`` changed. Pi hands over an edit's patch; without it the patch is made
    from the replaced texts. A write names only its new text: what the file held before is not in Pi's record."""
    if not isinstance(args, dict) or not isinstance(path := args.get("path"), str):
        return []
    if name == "write" and isinstance(args.get("content"), str):
        return [text_change(path, None, args["content"])]
    if name != "edit":
        return []
    if isinstance(details, dict) and isinstance(patch := details.get("patch"), str) and patch:
        return [patch_change(path, "update", patch[max(0, patch.find("@@")):])]  # its hunks: the row names the file
    edits = args.get("edits")
    if isinstance(edits, str):  # some models hand the list over as text; Pi takes it
        try:
            edits = json.loads(edits)
        except ValueError:
            edits = None
    parts = [text_change(path, edit["oldText"], edit["newText"])
             for edit in [*(edits if isinstance(edits, list) else [edits]), args]
             if isinstance(edit, dict) and isinstance(edit.get("oldText"), str) and isinstance(edit.get("newText"), str)]
    return [patch_change(path, "update", "".join(part["patch"] for part in parts if part))] if any(parts) else []


def message_pictures(message, keep):
    """The pictures of a message or a call's result, each through ``keep`` (its number, its block): the files they are."""
    content = message.get("content") if keep else None
    return [path for index, block in enumerate(content if isinstance(content, list) else [])
            if isinstance(block, dict) and block.get("type") == "image" and (path := keep(index, block))]


def picture_at(path, ident, index):
    """The bytes (base64) of one picture of a session's file."""
    return journal_entries(path)[0][ident]["message"]["content"][index]["data"]


def tool_result(name, args, result, failed, keep=None):
    """A finished call in the form every bridge sends: ``(result, _meta)``."""
    result = result if isinstance(result, dict) else {}
    content, cut = output(message_text(result))
    content = [*content, *of_result(message_pictures(result, keep))]
    meta = {**asks_meta(args), **({} if failed else changes_meta(tool_changes(name, args, result.get("details")))), **cut}
    return {"success": not failed, "pastTenseMessage": name, **({"content": content} if content else {})}, meta


def shortened(compaction):
    """Pi shortened the chat: the words of its own window."""
    before = compaction.get("tokensBefore")
    return notice_part(f"Compacted from {before:,} tokens", "compaction") if type(before) is int else None


def context_usage(usage, window):
    """A reply's usage in the shared names; Pi counts everything the reply read and wrote as what fills the window."""
    if not isinstance(usage, dict):
        return None
    counts = {key: value if type(value := usage.get(key)) is int and value >= 0 else 0
              for key in ("input", "output", "cacheRead", "cacheWrite", "totalTokens")}
    used = counts["totalTokens"] or sum(counts.values())
    if not used:
        return None
    return {"inputTokens": counts["input"], "outputTokens": counts["output"], "cacheReadTokens": counts["cacheRead"],
            "_meta": {"contextTokens": used, **({"contextWindow": window} if window else {})}}


LEVELS = ("off", "minimal", "low", "medium", "high", "xhigh", "max")
LEVEL_LABELS = {"off": "Off", "minimal": "Minimal", "low": "Low", "medium": "Medium", "high": "High",
                "xhigh": "Extra high", "max": "Max"}


def thinking_levels(model):
    """The levels Pi offers for one of its models, by Pi's own rule: a level its map holds back is out, and the two
    highest are in only where the map names them. A model that doesn't reason has none to choose."""
    if not model.get("reasoning"):
        return []
    mapped = model.get("thinkingLevelMap")
    mapped = mapped if isinstance(mapped, dict) else {}
    return [level for level in LEVELS if (mapped.get(level) is not None if level in ("xhigh", "max")
                                          else mapped.get(level, "") is not None)]


def nearest_level(level, levels):
    """The level Pi itself would run at when a model doesn't offer ``level``: the next one up, else the next one down."""
    if level in levels or level not in LEVELS:
        return level if level in levels else None
    at = LEVELS.index(level)
    return next((other for other in (*LEVELS[at:], *reversed(LEVELS[:at])) if other in levels), None)


@dataclass
class Replay:
    turns: list
    model: str | None = None
    level: str | None = None


def session_replay(path, windows=None, pictures=None):
    """Replay the active branch: words, reasoning, tool calls with what they printed and changed, and messages steered
    into a running turn. Pi restores the model and thinking level from their changes and assistant messages in order."""
    entries, leaf = journal_entries(path)
    branch = list(entry_path(entries, leaf))
    replay = Replay([])
    turns, calls = replay.turns, {}
    usage, working = None, False
    for row in reversed(branch):
        if row.get("type") == "model_change":
            replay.model = session_model(row.get("provider"), row.get("modelId"))
        elif row.get("type") == "thinking_level_change" and row.get("thinkingLevel") in LEVELS:
            replay.level = row["thinkingLevel"]
        elif row.get("type") == "compaction":
            usage = None  # Pi knows what fills the window again with its next reply
            if turns and (part := shortened(row)):
                turns[-1]["responseParts"].append(part)
        message = row.get("message") or {}
        if row.get("type") != "message" or not isinstance(message, dict):
            continue
        role = message.get("role")
        keep = pictures and (lambda index, block, ident=row["id"]: pictures.later(
            f"{path}:{ident}:{index}", block.get("mimeType"), partial(picture_at, path, ident, index)))
        sent = [of_message(found) for found in message_pictures(message, keep)] if role == "user" else []
        parts = turns[-1]["responseParts"] if turns else []
        if role == "user" and working and turns:
            parts.append(steered_part(f"pi-{row['id']}", message_text(message), sent))
        elif role == "user":
            turns.append({"id": f"pi-{row['id']}", "startedAt": row["timestamp"], "duration": 0,
                          "message": {"text": message_text(message), **({"attachments": sent} if sent else {})}, "responseParts": [], "state": "complete"})
        elif role == "assistant":
            replay.model = session_model(message.get("provider"), message.get("model"))
            stopped = message.get("stopReason")
            working = stopped == "toolUse"
            if not turns:
                continue
            parts.extend(reply_parts(row["id"], message, calls))
            if stopped in ("aborted", "error"):
                turns[-1]["state"] = "cancelled" if stopped == "aborted" else "error"
            else:
                usage = context_usage(message.get("usage"), (windows or {}).get(replay.model)) or usage
        elif role == "toolResult" and (known := calls.pop(message.get("toolCallId"), None)):
            call, args = known
            result, meta = tool_result(call["toolName"], args, message, bool(message.get("isError")), keep)
            call.update(status="completed", **result, **({"_meta": meta} if meta else {}))
    if usage and turns:
        turns[-1]["usage"] = usage
    last = {id(part.get("toolCall")) for part in turns[-1]["responseParts"]} if turns and working else set()
    for call, _ in calls.values():
        if id(call) not in last:  # its turn went on, or ended, without a result
            call.pop("confirmed")
            call.update(status="cancelled", reason="skipped")
    return replay


def reply_parts(ident, message, calls):
    """One assistant message's blocks in order. Its tool calls wait in ``calls`` for their results."""
    content = message.get("content")
    blocks = content if isinstance(content, list) else [{"type": "text", "text": content}]
    parts = []
    for index, block in enumerate(blocks):
        kind = block.get("type") if isinstance(block, dict) else None
        if kind in ("text", "thinking") and isinstance(words := block.get(kind), str) and words.strip():
            parts.append({"kind": "markdown" if kind == "text" else "reasoning", "id": f"pi-{ident}-{index}", "content": words})
        elif kind == "toolCall" and isinstance(block.get("id"), str) and isinstance(name := block.get("name"), str):
            words = tool_words(name, block.get("arguments"))
            call = {"status": "running", "toolCallId": f"pi-tool:{block['id']}", "toolName": name, "displayName": name,
                    "invocationMessage": words or name, **({"toolInput": words} if words else {}), "confirmed": "not-needed",
                    **({"_meta": asks} if (asks := asks_meta(block.get("arguments"))) else {})}
            calls[block["id"]] = call, block.get("arguments")
            parts.append({"kind": "toolCall", "toolCall": call})
    return parts


def user_messages(turns):
    """How many messages of the user's own these turns hold: each turn's, and those steered into it."""
    return sum(1 + sum((part.get("_meta") or {}).get("saint-elmo/role") == "user" for part in turn["responseParts"])
               for turn in turns)


def turns_missing(saved, recorded):
    """The recording's last turns that the saved chat doesn't hold (Fire ended before it could save them)."""
    room = user_messages(recorded) - user_messages(saved)
    missing = []
    for turn in reversed(recorded):
        room -= user_messages([turn])
        if room < 0:
            break
        missing.insert(0, turn)
    return missing


def session_model(provider, model):
    if isinstance(provider, str) and provider and isinstance(model, str) and model:
        return f"{provider}/{model}"
    return None


def entry_path(entries, leaf, parent_key="parentId"):
    seen = set()
    while isinstance(leaf, str) and leaf in entries and leaf not in seen:
        seen.add(leaf)
        row = entries[leaf]
        yield row
        leaf = row.get(parent_key)


def session_tree(path):
    entries, leaf = journal_entries(path)
    active = {row["id"] for row in entry_path(entries, leaf)}
    labels = {row["targetId"]: row.get("label") for row in entries.values()
              if row.get("type") == "label" and isinstance(row.get("targetId"), str)}
    settings = {"label", "context_edit", "custom", "model_change", "thinking_level_change", "session_info"}
    nodes = []
    for ident, row in entries.items():
        kind = row.get("type")
        if kind == "usage" or not isinstance(kind, str):
            continue
        message = row.get("message")
        message = message if isinstance(message, dict) else {}
        role = message.get("role") if kind == "message" else None
        if role in ("user", "assistant"):
            text = message_text(message)
            if not text:
                reason = message.get("stopReason")
                if role == "assistant" and ident != leaf and reason in (None, "stop", "toolUse"):
                    continue
                text = str(message.get("errorMessage") or ("(aborted)" if reason == "aborted" else "(no content)"))
        elif role in ("toolResult", "bashExecution"):
            text = str(message.get("toolName") or ("Bash" if role == "bashExecution" else "Tool"))
            role = "tool"
        elif kind == "branch_summary":
            text = str(row.get("summary") or "Branch summary")
        elif kind == "custom_message":
            text = message_text(row)
        else:
            text = str(row.get("name") or row.get("modelId") or row.get("label") or kind.replace("_", " ").capitalize())
        parent = row.get("parentId")
        nodes.append({
            "entryId": ident, "parentEntryId": parent if isinstance(parent, str) else None,
            "role": role if role in ("user", "assistant", "tool") else "entry",
            "title": " ".join(text.split())[:240] or "Empty entry",
            "text": text[:20000], "onActivePath": ident in active, "current": ident == leaf,
            "inDefault": kind not in settings, "label": labels.get(ident) if isinstance(labels.get(ident), str) else None,
        })
    # Entries skipped by Pi's selector can still be parents of visible rows.
    visible = {row["entryId"] for row in nodes}
    for node in nodes:
        parent = node["parentEntryId"]
        if parent and parent not in visible:
            node["parentEntryId"] = next((row["id"] for row in entry_path(entries, parent) if row["id"] in visible), None)
    return nodes


def session_branch(nodes, entry_id):
    entries = {node["entryId"]: node for node in nodes}
    if entry_id not in entries:
        return None
    return [{"role": row["role"], "text": row["text"]} for row in reversed(list(entry_path(entries, entry_id, "parentEntryId")))
            if row["inDefault"] or row["entryId"] == entry_id]


def last_compaction(path):
    entries, leaf = journal_entries(path)
    return next((entry for entry in entry_path(entries, leaf) if entry.get("type") == "compaction"), None)


def measurement(kind, chat, key, title, metrics):
    return {"kind": kind, "id": f"{chat}:{key}", "fields": {
        "chat": chat, "title": title, "state": "ready", "metrics": metrics}}


def metric(key, label, value, *, mark=False, total=None):
    return {"id": key, "name": label, **({"display": value} if isinstance(value, str) else {"value": value}),
            **({"machineValue": True} if mark else {}), **({"total": total} if total is not None else {})}


def counted(entries):
    """Each entry Pi counted: the entry, the model that answered (or its summaries' line), and its tokens and cost."""
    for entry in entries:
        kind = entry.get("type")
        observed = entry.get("message") if kind == "message" else entry
        if not isinstance(observed, dict) or not isinstance(usage := observed.get("usage"), dict):
            continue
        role = observed.get("role")
        if kind in ("branch_summary", "compaction") or (kind == "message" and role == "toolResult"):
            key = "Tools/summaries"
        elif kind == "usage" or (kind == "message" and role == "assistant"):
            provider, model = observed.get("provider"), observed.get("responseModel") or observed.get("model")
            if not isinstance(provider, str) or not isinstance(model, str):
                continue
            key = f"{provider}/{model}"
        else:
            continue
        dollars = usage.get("cost")
        yield entry, key, {name: value for name, value in (
            ("input", usage.get("input")), ("output", usage.get("output")), ("cache_read", usage.get("cacheRead")),
            ("cache_write", usage.get("cacheWrite")), ("cost", dollars.get("total") if isinstance(dollars, dict) else None))
            if shape.number(value) is not None}


def usage_by_model(path):
    """Tokens and cost by the model that answered, with summaries on their own line, as Pi's /session has them."""
    totals = {}
    for _, key, found in counted(records(path)):
        counts = totals.setdefault(key, {})
        for name, value in found.items():
            counts[name] = counts.get(name, 0) + value
    return sorted(((key, counts) for key, counts in totals.items() if any(counts.values())), key=lambda row: -row[1].get("cost", 0))


def answers(path):
    """Each counted entry of a session: its day, its model, and its tokens and cost. What is older than the session itself
    came with a fork, and is counted in the session it was forked from."""
    entries = records(path)
    began = (next(entries, None) or {}).get("timestamp")
    for entry, key, counts in counted(entries):
        at = entry.get("timestamp")
        if isinstance(at, str) and isinstance(began, str) and at >= began:
            yield day_of(at), key, counts


def session_measurements(chat, stats, state, compaction, warming, models=()):
    def group(key, heading, *metrics, **fields):
        found = measurement("sessionUsage", chat, key, heading, shape.ordered(metrics))
        found["fields"].update(fields)
        return found

    def counted(input=None, output=None, cache_read=None, cache_write=None, total=None, cost=None):
        # Pi knows no price for a model of the user's own, and says 0.
        return [*shape.metrics(cost=cost or None), *shape.tokens(input=input, output=output, cache_read=cache_read,
                                                                 cache_write=cache_write, total=total)]

    tokens = stats["tokens"]
    prompt = tokens["input"] + tokens["cacheRead"] + tokens["cacheWrite"]
    identity = [metric("name", "Name", state["sessionName"])] if state.get("sessionName") else []
    file = stats.get("sessionFile")
    identity.extend([metric("file", "File", file, mark=True) | {"valueMark": "file"} if file
                     else metric("file", "File", "In-memory"),
                     metric("id", "ID", stats["sessionId"], mark=True) | {"valueMark": "short-id"}])
    usage_rows = [
        group("session", "This chat",
              *counted(tokens["input"], tokens["output"], tokens["cacheRead"], tokens["cacheWrite"], tokens["total"], stats.get("cost")),
              *shape.metrics(cacheShare=round(100 * tokens["cacheRead"] / prompt, 1) if prompt and tokens["cacheRead"] else None,
                             messages=stats["totalMessages"], prompts=stats["userMessages"], replies=stats["assistantMessages"],
                             toolCalls=stats["toolCalls"], toolResults=stats["toolResults"])),
        *(group(f"model:{key}", key, *counted(**counts), category="Models", machineTitle=True) for key, counts in models),
        group("info", "File", *identity),
        group("warming", "Cache warming", metric("warming-mode", "Mode", warming, mark=True),
              metric("warming-status", "Status", "Inactive (cache warming unavailable)")),
    ]
    context = stats.get("contextUsage") or {}
    used, capacity = context.get("tokens"), context.get("contextWindow")
    share = shape.number(context.get("percent"))
    context_rows = [shape.metric("contextTokens", used, **({"total": capacity} if capacity else {})) or metric("contextTokens", "Context used", "Unknown"),
                    *shape.metrics(contextWindow=capacity, contextShare=None if share is None else round(share, 1))]
    if model := state.get("model"):
        context_rows.append(metric("model", "Model", f"{model['provider']}/{model['id']}", mark=True))
    if thinking := state.get("thinkingLevel"):
        context_rows.append(metric("thinking", "Thinking", thinking, mark=True))
    context_rows.append(metric("auto-compact", "Auto-compact", "On" if state["autoCompactionEnabled"] else "Off"))
    if compaction and type(before := compaction.get("tokensBefore")) is int:
        context_rows.append(metric("last-compaction", "Last compaction", f"{before:,} tokens before compaction"))
    return usage_rows, measurement("sessionContext", chat, "context", "", context_rows)


def workspace_rows(folders):
    rows = {}
    for cwd in sorted(set(folders)):
        root = next((parent for parent in (cwd, *cwd.parents) if (parent / ".git").exists()), cwd)
        project = f"pi-project:{root}"
        rows[project] = {"kind": "project", "id": project,
                         "fields": {"name": root.name or str(root), "path": str(root),
                                    "kind": "git" if (root / ".git").exists() else "folder"}}
        ident = f"pi~{cwd}"
        rows[ident] = {"kind": "workspace", "id": ident, "fields": {
            "name": cwd.name or str(cwd), "path": str(cwd), "kind": "cwd", "project": project}}
    return list(rows.values())


def dialog_options(event):
    """Native choice values are sent back against the extension dialog ID, independent of model tool IDs."""
    method = event["method"]
    if method == "select":
        choices = [(text, {"value": text}, "approve") for text in event["options"]]
    elif method == "confirm":
        choices = [(approval_words.YES, {"confirmed": True}, "approve"), (approval_words.NO, {"confirmed": False}, "deny")]
    else:
        return [], {}
    options = [{"id": str(index), "label": label, "kind": kind}
               for index, (label, _, kind) in enumerate(choices)]
    responses = {option["id"]: {"type": "extension_ui_response", "id": event["id"], **payload}
                 for option, (_, payload, _) in zip(options, choices)}
    return options, responses


def subagent_rows(call_id, details, at, previous):
    """The shipped Pi subagent example has ordered results and no separate child session ID."""
    if not isinstance(details, dict) or details.get("mode") not in ("single", "parallel", "chain"):
        return {}
    states = {"pending": "waiting", "running": "working", "completed": "done", "failed": "done", "aborted": "done"}
    result = {}
    children = details.get("results")
    if not isinstance(children, list):
        return result
    for index, child in enumerate(children):
        if not isinstance(child, dict) or child.get("status") not in states or not isinstance(child.get("agent"), str):
            continue
        status = child["status"]
        ident = f"{call_id}:{index}"
        row = {"kind": "agent", "title": child["agent"], "state": states[status],
               "membership": "settled" if states[status] == "done" else "live",
               "startedAt": previous.get(ident, {}).get("startedAt", at)}
        if isinstance(child.get("model"), str):
            row["model"] = child["model"]
        if row["membership"] == "settled":
            row.update(settledAt=previous.get(ident, {}).get("settledAt", at), outcome=status)
        result[ident] = row
    return result


def subagent_details(call_id, details):
    rows = {}
    if (not isinstance(details, dict) or details.get("mode") not in ("single", "parallel", "chain")
            or not isinstance(details.get("results"), list)):
        return rows
    for index, item in enumerate(details["results"]):
        if not isinstance(item, dict) or item.get("status") not in ("pending", "running", "completed", "failed", "aborted"):
            continue
        messages = item.get("messages")
        output = "\n\n".join(text for message in (messages if isinstance(messages, list) else [])
                             if isinstance(message, dict) and message.get("role") == "assistant"
                             and (text := message_text(message)))
        rows[f"{call_id}:{index}"] = {
            "status": item["status"], "mode": details["mode"], "output": output[:24000],
            **{target: item[source][:4000] for target, source in (
                ("summary", "task"), ("text", "errorMessage"), ("source", "agentSource"),
                ("signal", "terminationSignal"), ("model", "model")) if isinstance(item.get(source), str)},
        }
    return rows


def user_settings(path):
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    allow = ("defaultProvider", "defaultModel", "defaultThinkingLevel", "steeringMode", "followUpMode",
             "theme", "showImages", "quietStartup", "cacheWarming")
    return {key: data[key] for key in allow if isinstance(data, dict) and type(data.get(key)) in (str, bool)}


def model_catalog_reading(models):
    choices = []
    for model in models:
        provider, _, name = model["id"].partition("/")
        if not name:
            continue
        label = model.get("name") or model.get("label") or ""
        choices.append({"source": label if label != name else provider, "mark": name,
                        "matcher": provider if label != name else "", "type": ""})
    return {"state": "read-only", "records": choices}


def default_model_reading(values, models):
    provider, model = (values[key] for key in ("defaultProvider", "defaultModel"))
    if any(reading["state"] == "unavailable" for reading in (provider, model)):
        return {"state": "unavailable"}
    ref = f"{provider['value']}/{model['value']}" if "value" in provider and "value" in model else None
    options = [{"label": item["id"], "value": item["id"]} for item in models]
    return {"state": "set" if ref else "unset", "options": options,
            **({"value": ref, "stored": True} if ref else {})}


def model_patterns(form):
    """Pi's form with its model settings picked from Pi's own models: the default as provider and model together, and the
    models it cycles through."""
    picked = {"defaultModel": {"id": "defaultModelRef", "kind": "choice", "label": "Default model"}, "enabledModels": {}}
    def drawn(field):
        if field["id"] not in picked or form.get("origin") != "schema":
            return field
        return {**field, **picked[field["id"]], "optionsFromReading": True, "optionSearch": "Search models"}
    return {**form, "groups": [{**group, "fields": [drawn(field) for field in group["fields"]]} for group in form["groups"]]}


def model_preference_changes(changes, models, kept=()):
    """The changes as Pi's file holds them. A model is one Pi offers; a pattern the user's file already has stays."""
    offered = {item["id"] for item in models}
    if isinstance(cycled := changes.get("enabledModels"), list) and not all(item in offered or item in kept for item in cycled):
        raise ValueError("Choose an available model.")
    if "defaultModelRef" not in changes:
        return changes
    selection = changes["defaultModelRef"]
    if selection is not None and selection not in offered:
        raise ValueError("Choose an available model.")
    provider, _, model = (selection or "").partition("/")
    return {**{key: value for key, value in changes.items() if key != "defaultModelRef"},
            "defaultProvider": provider or None, "defaultModel": model or None}
