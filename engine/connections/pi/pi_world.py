"""Read Pi's session tree without acquiring or changing an external session."""
from dataclasses import dataclass, replace
from datetime import datetime
import json
import math
from os.path import realpath
from pathlib import Path
import re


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
    count = 0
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
            try:
                when = (datetime.fromtimestamp(message["timestamp"] / 1000, tz=datetime.fromisoformat(created).tzinfo)
                        if type(message.get("timestamp")) in (int, float) else datetime.fromisoformat(row["timestamp"]))
                if activity is None or when > activity:
                    activity = when
            except (KeyError, TypeError, ValueError, OverflowError, OSError):
                pass
    return " ".join((name or first_prompt or "(no messages)").split()), name, count, activity.isoformat() if activity else created


def session_catalog(root, *, cache=None, changed=None):
    if cache is None:
        cache = {}
    if changed is None:
        try:
            paths = set(root.glob("*.jsonl"))
            for directory in root.iterdir():
                if directory.is_dir() and not directory.is_symlink():
                    paths.update(directory.glob("*.jsonl"))
        except OSError:
            paths = set()
        for path in cache.keys() - paths:
            del cache[path]
    else:
        paths = changed
    for path in paths:
        if (path.suffix != ".jsonl" or path.is_symlink()
                or path.parent != root and (path.parent.parent != root or path.parent.is_symlink())):
            cache.pop(path, None)
            continue
        try:
            stat = path.stat()
            signature = stat.st_ino, stat.st_size, stat.st_mtime_ns
            if path in cache and cache[path][0] == signature:
                continue
            with path.open(encoding="utf-8", errors="replace") as stream:
                header = json.loads(stream.readline())
                ident = header["id"]
                cwd = Path(header["cwd"])
                stamp = header["timestamp"]
                if (header["type"] != "session" or not cwd.is_absolute() or not isinstance(stamp, str)
                        or not re.fullmatch(r"[A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?", ident)):
                    cache.pop(path, None)
                    continue
                title, name, count, modified = session_index(read_records(stream), stamp)
                parent = header.get("parentSession")
                parent_path = (Path(parent) if isinstance(parent, str) and "\0" not in parent
                               and Path(parent).is_absolute() else None)
                cache[path] = signature, Record(ident, path, cwd, stamp, title, name, count, modified), parent_path
        except (KeyError, TypeError, ValueError, AttributeError, OSError):
            cache.pop(path, None)
    found, parent_paths, duplicates = {}, {}, set()
    for _, record, parent in cache.values():
        if record.id in found:
            duplicates.add(record.id)
        found[record.id] = record
        if parent:
            parent_paths[record.id] = parent
    valid = [record for ident, record in found.items() if ident not in duplicates]
    if not parent_paths:
        return valid
    ids_by_path = {realpath(record.path): record.id for record in valid}
    return [replace(record, parent_id=ids_by_path.get(realpath(parent_paths[record.id]))) if record.id in parent_paths
            else record for record in valid]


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


def session_replay(path):
    """Replay the active branch. Pi restores the model from model changes and assistant messages in order."""
    entries, leaf = journal_entries(path)
    branch = list(entry_path(entries, leaf))
    turns = []
    model = None
    for row in reversed(branch):
        if row.get("type") == "model_change":
            model = session_model(row.get("provider"), row.get("modelId"))
        message = row.get("message") or {}
        if row.get("type") != "message" or not isinstance(message, dict):
            continue
        role = message.get("role")
        if role == "assistant":
            model = session_model(message.get("provider"), message.get("model"))
        if role == "user":
            turns.append({"id": f"pi-{row['id']}", "startedAt": row["timestamp"], "duration": 0,
                          "message": {"text": message_text(message)}, "responseParts": [], "state": "complete"})
        if role == "assistant" and turns:
            text = message_text(message)
            if text:
                turns[-1]["responseParts"].append({"kind": "markdown", "id": f"pi-{row['id']}", "content": text})
            if message.get("stopReason") in ("aborted", "error"):
                turns[-1]["state"] = "cancelled" if message["stopReason"] == "aborted" else "error"
    return turns, model


def session_model(provider, model):
    if isinstance(provider, str) and provider and isinstance(model, str) and model:
        return f"{provider}/{model}"
    return None


def session_turns(path):
    return session_replay(path)[0]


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


def usage_cost_breakdown(path):
    """Pi's /session groups cost by the response model, with summaries on their own line."""
    totals = {}
    for entry in records(path):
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
        cost = dollars.get("total") if isinstance(dollars, dict) else None
        previous_cost, previous_tokens = totals.get(key, (0, 0))
        tokens = sum(value for name in ("input", "output", "cacheRead", "cacheWrite")
                     if type(value := usage.get(name)) is int and value >= 0)
        totals[key] = (previous_cost + (cost if type(cost) in (int, float) and math.isfinite(cost) else 0),
                       previous_tokens + tokens)
    return sorted(((key, cost, tokens) for key, (cost, tokens) in totals.items() if cost > 0 or tokens > 0),
                  key=lambda row: -row[1])


def session_measurements(chat, stats, state, compaction, warming, costs=()):
    def usage(key, heading, *metrics):
        return measurement("sessionUsage", chat, key, heading, list(metrics))

    tokens = stats["tokens"]
    prompt = tokens["input"] + tokens["cacheRead"] + tokens["cacheWrite"]
    identity = [metric("name", "Name", state["sessionName"])] if state.get("sessionName") else []
    file = stats.get("sessionFile")
    identity.extend([metric("file", "File", file, mark=True) | {"valueMark": "file"} if file
                     else metric("file", "File", "In-memory"),
                     metric("id", "ID", stats["sessionId"], mark=True) | {"valueMark": "short-id"}])
    token_rows = [metric("input", "Input", prompt)]
    if prompt and (tokens["cacheRead"] or tokens["cacheWrite"]):
        cached, written = tokens["cacheRead"], tokens["cacheWrite"]
        extra = f" ({written:,} written to cache)" if written else ""
        token_rows.extend([metric("cached", "Cached", f"{cached:,} ({cached / prompt:.1%})"),
                           metric("uncached", "Uncached", f"{tokens['input'] + written:,}{extra}")])
    token_rows.extend([metric("output", "Output", tokens["output"]), metric("total-tokens", "Total", tokens["total"])])
    usage_rows = [
        usage("info", "Session Info", *identity),
        usage("messages", "Messages", metric("messages", "Total", stats["totalMessages"]),
              metric("user", "User", stats["userMessages"]), metric("assistant", "Assistant", stats["assistantMessages"]),
              metric("tools", "Tools", f"{stats['toolCalls']} calls, {stats['toolResults']} results")),
        usage("tokens", "Tokens", *token_rows),
        usage("warming", "Cache Warming", metric("warming-mode", "Mode", warming, mark=True),
              metric("warming-status", "Status", "Inactive (cache warming unavailable)")),
    ]
    if stats.get("cost", 0) > 0:
        selected = state.get("model") or {}
        cost_rows = [metric("total-cost", "Total", f"${stats['cost']:.3f}")]
        if len(costs) != 1 or costs[0][0] != f"{selected.get('provider')}/{selected.get('id')}":
            cost_rows.extend({**metric(f"cost:{key}", key, f"${cost:.3f} ({count:,} tokens)"), "machineTitle": True}
                             for key, cost, count in costs)
        usage_rows.append(usage("cost", "Cost", *cost_rows))
    context = stats.get("contextUsage") or {}
    used, capacity = context.get("tokens"), context.get("contextWindow")
    context_rows = [metric("context-used", "Context", used if used is not None else "Unknown", total=capacity)]
    if capacity is not None:
        context_rows.append(metric("context-window", "Context window", capacity))
    if context.get("percent") is not None:
        context_rows.append(metric("occupancy", "Used", f"{context['percent']:.1f}%"))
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
        choices = [("Confirm", {"confirmed": True}, "approve"), ("Decline", {"confirmed": False}, "deny")]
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


def model_preference_changes(changes, models):
    if "defaultModelRef" not in changes:
        return changes
    selection = changes["defaultModelRef"]
    if selection is not None and not any(item["id"] == selection for item in models):
        raise ValueError("Choose an available model.")
    provider, _, model = (selection or "").partition("/")
    return {**{key: value for key, value in changes.items() if key != "defaultModelRef"},
            "defaultProvider": provider or None, "defaultModel": model or None}
