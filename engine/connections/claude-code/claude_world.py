"""Project Claude Code runtime catalogues and task events onto the AHP session."""

TASK_KINDS = {
    "local_agent": "agent",
    "local_bash": "shell",
    "local_workflow": "workflow",
    "local_monitor": "monitor",
    "mcp_task": "command",
}
TASK_STATES = {
    "pending": "waiting", "running": "working", "paused": "waiting", "completed": "done",
    "failed": "done", "stopped": "done", "killed": "done",
}


def observe_task(host, session: str, frame: dict, at: int) -> None:
    """Keep the current run per task; the parent task, tool-use and run IDs have different meanings."""
    task_id = frame.get("task_id")
    if not isinstance(task_id, str) or not task_id:
        return
    subtype = frame.get("subtype")
    meta = host.states[session].get("_meta") or {}
    tasks = meta.get("saint-elmo/childWork") or {}
    prior = tasks.get(task_id) or {}
    raw = prior.get("raw") or {}
    run_id, prior_run = frame.get("run_id"), raw.get("runId")
    if run_id and prior_run and run_id < prior_run:
        return
    new_run = run_id and prior_run and run_id != prior_run
    if not new_run and prior.get("state") == "done" and subtype in ("task_started", "task_progress"):
        return
    row = {**(prior if not new_run else {}), "kind": prior.get("kind", "unknown"), "providerId": task_id}
    patch = frame.get("patch") or {}
    status = frame.get("status") or patch.get("status")
    if subtype == "task_started":
        row.update(kind=TASK_KINDS.get(frame.get("task_type"), row["kind"]),
                   startedAt=row.get("startedAt", at), state="working")
    elif status in TASK_STATES:
        state = TASK_STATES[status]
        if row.get("state") != "done" or state == "done":
            row["state"] = state
        if state == "done":
            row.update(outcome=status, settledAt=patch.get("end_time") or row.get("settledAt") or at)
    row.setdefault("state", "working")
    row["membership"] = "settled" if row["state"] == "done" else "live"
    for key, value in (
        ("title", frame.get("description") or patch.get("description")),
        ("agentType", frame.get("subagent_type")),
        ("parent", frame.get("parent_task_id")),
        ("lastMessage", frame.get("summary")),
    ):
        if isinstance(value, str) and value:
            row[key] = value
    tokens = (frame.get("usage") or {}).get("total_tokens")
    if type(tokens) in (int, float):
        row["totalTokens"] = tokens
    row["raw"] = {**(raw if not new_run else {}),
                  **{key: value for key, value in (
                      ("toolUseId", frame.get("tool_use_id")), ("runId", run_id), ("taskType", frame.get("task_type")),
                  ) if isinstance(value, str)}}
    if row != prior:
        updated = {**tasks, task_id: row}
        if len(updated) > 200:
            oldest = next((key for key, item in updated.items()
                           if key != task_id and item["membership"] == "settled"), None)
            if oldest is not None:
                del updated[oldest]
        host.emit(session, {"type": "session/metaChanged", "_meta": {**meta, "saint-elmo/childWork": updated}})



def observe_catalog(host, session: str, payload: dict) -> None:
    """Keep named, display-safe fields from initialize, system/init and commands_changed."""
    if session not in host.states:
        return
    meta = host.states[session].get("_meta") or {}
    prior = meta.get("saint-elmo/catalog") or {}
    catalog = dict(prior)
    for label, keys in (
        ("commands", ("name", "description", "argumentHint", "builtin")),
        ("agents", ("name", "description", "model")),
        ("plugins", ("name", "version")),
        ("mcp_servers", ("name", "source", "status")),
    ):
        values = payload.get(label)
        if not isinstance(values, list):
            continue
        # The init stream's agents are names. The control initialize reply supplies their descriptions and models.
        if label == "agents" and values and isinstance(values[0], str):
            continue
        catalog[label] = [
            {key: item[key] for key in keys if isinstance(item.get(key), str) or
             (key == "builtin" and isinstance(item.get(key), bool))}
            for item in values if isinstance(item, dict) and isinstance(item.get("name"), str)
        ]
    for key in ("skills", "terminal_slash_commands"):
        if isinstance(payload.get(key), list):
            catalog[key] = [item for item in payload[key] if isinstance(item, str)]
    if isinstance(payload.get("model"), str):
        catalog["reportedModel"] = payload["model"]
    mode = payload.get("permissionMode") or payload.get("current_permission_mode")
    if isinstance(mode, str):
        catalog["reportedPermissionMode"] = mode
    if catalog != prior:
        host.emit(session, {"type": "session/metaChanged", "_meta": {**meta, "saint-elmo/catalog": catalog}})


def task_source_closed(host, session: str) -> None:
    if session not in host.states:
        return
    meta = host.states[session].get("_meta") or {}
    tasks = meta.get("saint-elmo/childWork") or {}
    updated = {key: {**task, "state": "unverifiable"} if task["membership"] == "live" else task
               for key, task in tasks.items()}
    if updated != tasks:
        host.emit(session, {"type": "session/metaChanged", "_meta": {**meta, "saint-elmo/childWork": updated}})


# Its whole-app pages, then what belongs to the open chat, then what is set once; in each, what can't be used here is last.
SECTIONS = [
    {"id": "sessions", "label": "Sessions", "icon": "folders", "view": "workspace-tree"},
    {"id": "scheduled-tasks", "label": "Scheduled tasks", "icon": "calendar", "view": "scheduled-tasks"},
    {"id": "artifacts", "label": "Artifacts", "icon": "archive", "headerIcon": "artifacts", "view": "artifacts",
     "unavailable": "Artifact previews and their editor are available in Claude Code Desktop."},
    {"id": "cloud-sessions", "label": "Cloud sessions", "icon": "cloud-session", "headerIcon": "cloud", "view": "cloud-sessions",
     "unavailable": "Claude cloud sessions require the Claude account that owns them and a matching repository for teleport."},
    {"id": "background-agents", "placement": "right", "label": "Background agents", "icon": "agents", "view": "background-agents"},
    {"id": "tasks", "placement": "right", "label": "Tasks", "icon": "list", "view": "tasks"},
    {"id": "diff", "placement": "right", "label": "Diff", "icon": "branch", "view": "diff"},
    {"id": "checkpoints", "placement": "right", "label": "Checkpoints", "icon": "checklist", "view": "checkpoints"},
    {"id": "usage", "placement": "right", "label": "Usage", "icon": "usage", "view": "usage"},
    {"id": "remote-control", "placement": "right", "label": "Remote Control", "icon": "phone", "view": "remote-control",
     "unavailable": "Remote Control pairing requires a Claude subscription and a native Claude Code session."},
    {"id": "agents", "placement": "settings", "label": "Agents", "icon": "workflow", "view": "agents"},
    {"id": "skills", "placement": "settings", "label": "Skills", "icon": "book", "view": "skills"},
    {"id": "hooks", "placement": "settings", "label": "Hooks", "icon": "activity", "view": "hooks"},
    {"id": "mcp", "placement": "settings", "label": "MCP", "icon": "plug", "view": "mcp"},
    {"id": "plugins", "placement": "settings", "label": "Plugins", "icon": "dashboard", "view": "plugins"},
    {"id": "memory", "placement": "settings", "label": "Memory", "icon": "files", "view": "memory"},
    {"id": "settings", "placement": "settings", "label": "Settings", "icon": "settings", "view": "settings"},
]
