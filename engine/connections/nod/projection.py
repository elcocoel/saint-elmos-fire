"""Map Nod's public state to AHP turns and owner-scoped World inventory."""
from __future__ import annotations

import asyncio
from collections import defaultdict

from connections.nod.channels import channels_inventory
from connections.nod.native import NodError, uuid_text
from connections.nod.scheduled import epoch, run_fields, schedule_rows, task_fields
from connections.nod.usage import counted, usage_inventory
from connections.nod.ideas import idea_rows
from connections.nod.rules import PREFERENCES, rule_rows
from connections.nod.settings import model_readings, settings_scope
from saint_elmo_kit import approval_words
from saint_elmo_kit.tool_facts import ACP_KIND

BUSY = {"queued", "running"}
SETTLED = {"succeeded": "complete", "failed": "error", "cancelled": "cancelled", "waiting": "complete"}
TASKS = {"queued": "waiting", "working": "working", "needs_you": "blocked", "waiting": "waiting",
         "scheduled": "waiting", "done": "done", "failed": "done", "cancelled": "done"}


#: A card is one act, asked once: Nod keeps no rule from its answer. So its yes allows once, and its no refuses once.
ONCE, NOT_NOW = {ACP_KIND: "allow_once"}, {ACP_KIND: "reject_once"}


def approval_options(card, task):
    title = card["title"]
    if task and "fields" not in card:
        return [{"id": "approve", "label": title, "kind": "approve", "group": 0, "_meta": ONCE},
                {"id": "decline", "label": "Skip this step", "kind": "deny", "group": 0, "_meta": NOT_NOW},
                {"id": "stop-task", "label": "Stop the task", "kind": "deny", "group": 0}]
    [decline] = approval_words.labels([(card.get("decline") or approval_words.DENY, "reject_once")])
    label = (title.split() or [approval_words.ALLOW])[0] if "fields" in card else title
    return [{"id": "approve", "label": label, "kind": "approve", "group": 0, "_meta": ONCE},
            {"id": "decline", "label": decline, "kind": "deny", "group": 0, "_meta": NOT_NOW}]


def assistant_parts(message):
    text = message["text"]
    if text:
        yield {"kind": "markdown", "id": message.get("streamId") or message["id"], "content": text,
               "_meta": {"saint-elmo/nativeItemId": message["id"]}}
    card = message.get("approval")
    if not (card and uuid_text(card.get("id")) and card.get("title")):
        return
    work = message.get("work") or {}
    is_task = work.get("kind") == "task" and uuid_text(work.get("id"))
    detail = [str(card[k]) for k in ("cardQuestion", "body") if card.get(k)]
    detail.extend(f"{v['label']}: {v['value']}" for v in card.get("fields") or [])
    if card.get("bodyCut"):
        detail.append("Nod shortened this preview.")
    state = card["state"]
    call = {"toolCallId": card["id"], "toolName": "approval", "displayName": card.get("app") or "Nod",
            "invocationMessage": card["title"], "confirmationTitle": card["title"],
            "toolInput": "\n".join(detail), "options": approval_options(card, is_task),
            "_meta": {"saint-elmo/nativeItemId": message["id"]}}
    if state == "pending":
        call.update(status="pending-confirmation")
    elif state in ("working", "done", "declined"):
        decision = "decline" if state == "declined" else "approve"
        selected = next(option for option in call["options"] if option["id"] == decision)
        if state == "declined":
            call.update(status="cancelled", reason="denied")
        else:
            call.update(status="running" if state == "working" else "completed", **(
                {"success": True, "pastTenseMessage": card["title"], "content": []} if state == "done" else {}))
        call.update(confirmed="user-action", selectedOption=selected)
    else:
        call.update(status="cancelled", reason="skipped")
    yield {"kind": "toolCall", "toolCall": call}


def mirror(state, drafts, previous):
    messages = defaultdict(list)
    for message in state["messages"]:
        if uuid_text(message.get("turnId")) and not message.get("cardAnswer"):
            messages[message["turnId"]].append(message)
    pending = {m["turnId"] for group in messages.values() for m in group
               if (m.get("approval") or {}).get("state") == "pending"}
    question_ids = set(state.get("pendingAnswerChoiceMessageIds") or [])
    waiting = pending | {m["turnId"] for group in messages.values() for m in group if m["id"] in question_ids}
    waiting.update(r["turnId"] for r in state.get("verificationRequests") or [])
    turns = sorted(state["turns"], key=lambda turn: (turn["createdAt"], turn["id"]))
    active = [turn for turn in turns if turn["status"] in BUSY or turn["status"] == "waiting"
              and (turn["id"] in waiting or turn.get("handoffMessageId"))]
    focus = max(active, default=None, key=lambda t: (
        t["id"] in pending, t["id"] == previous, t["source"] == "user", t["createdAt"]))
    children = {}
    for task in state.get("tasks") or []:
        status = task["status"]
        closed = status in {"done", "failed", "cancelled"}
        children[task["id"]] = {"kind": "workflow", "state": TASKS.get(status, "unverifiable"),
                                 "title": task["title"], "membership": "settled" if closed else "live",
                                 "startedAt": epoch(task["createdAt"]),
                                 **({"settledAt": epoch(task.get("closedAt")), "outcome": status} if closed else {}),
                                 "raw": {key: task[key] for key in ("status", "messageId", "questionMessageId",
                                                                   "revision", "appliedRevision") if key in task}}
    past, current = [], None
    for turn in turns:
        ident = turn["id"]
        parts = []
        user = next((m for m in messages[ident] if m["role"] == "user"), None)
        message = ({"text": user.get("displayText") or user["text"], "origin": {"kind": "user"},
                    "_meta": {"saint-elmo/nativeItemId": user["id"]}} if user else
                   {"text": "", "origin": {"kind": "systemNotification"}})
        for entry in messages[ident]:
            if entry["role"] == "assistant":
                parts.extend(assistant_parts(entry))
            elif entry is not user:
                parts.append({"kind": "markdown", "id": entry["id"], "content": entry["text"],
                              "_meta": {"saint-elmo/nativeItemId": entry["id"], "saint-elmo/role": "user"}})
        for (owner, stream), text in drafts.items():
            if owner == ident:
                parts.append({"kind": "markdown", "id": stream, "content": text})
        projected = {"id": ident, "startedAt": turn["createdAt"], "message": message, "responseParts": parts}
        if turn is focus:
            current = projected
        elif turn["status"] in SETTLED:
            if turn["status"] == "failed" and turn.get("error"):
                parts.append({"kind": "error", "id": "nod-error",
                              "error": {"errorType": "nod", "message": turn["error"]}})
            start, end = epoch(turn["createdAt"]), epoch(turn.get("finishedAt"))
            # Nod keeps the historical waiting turn after a separate resume turn takes over.
            if turn["status"] == "waiting":
                projected["_meta"] = {"saint-elmo/turnOutcome": "waiting"}
            past.append({**projected, "state": SETTLED[turn["status"]], "duration": max(0, (end or start) - start)})
    if focus:
        status_word = "blocked" if focus["id"] in pending else "waiting" if focus["status"] == "waiting" else "working"
    elif turns:
        status_word = "failed" if turns[-1]["status"] == "failed" else "done"
    else:
        status_word = "idle"
    return past, current, children, status_word


async def inventory_rows(native, state, instance, kinds):
    rows, unavailable = [], []

    def row(kind, ident, /, **fields):
        if kind in kinds:
            rows.append({"kind": kind, "id": ident, "fields": fields})

    workspace = f"nod~{instance}"
    if state:
        row("workspace", workspace, name="Nod Workspace", kind="folder",
            raw={"scope": "nod-sandbox", "threadId": state["threadId"]})

    async def read(path, *, optional=False):
        try:
            return await native.request("GET", path)
        except NodError as exc:
            if not optional:
                unavailable.append({"source": path, "reason": str(exc)})
            return None

    if "serviceIntegration" in kinds:
        from .apps import apps_inventory
        for ident, fields in await apps_inventory(native, read):
            row("serviceIntegration", ident, **fields)

    if "messagingPlatform" in kinds:
        for ident, fields in await channels_inventory(native, read, instance):
            row("messagingPlatform", ident, **fields)

    if "usageReport" in kinds:
        for ident, fields in await usage_inventory(read):
            row("usageReport", ident, **fields)

    if "settingsScope" in kinds:
        row("settingsScope", "nod~account", **await settings_scope(lambda path: read(path, optional=True)))

    if "automationBlueprint" in kinds:
        async for ident, fields in idea_rows(read):
            row("automationBlueprint", ident, **fields)

    if "instructionRule" in kinds:
        prefs = await read(PREFERENCES)
        if isinstance(prefs, dict) and isinstance(prefs.get("rules"), str):
            for ident, fields in rule_rows(prefs["rules"]):
                row("instructionRule", ident, **fields)

    paths = {"childWork": "/api/tasks", "account": "/api/models", "automation": "/api/schedules", "automationRun": "/api/schedule-runs",
             "workUsage": "/api/usage/work"}
    if "appSettings" in kinds:
        prefs = await read("/api/configuration")
        if isinstance(prefs, dict):
            allowed = ("provider", "model", "llmReady", "modelReconnect", "integrationsReady")
            row("appSettings", "configuration", scope="host", values={k: prefs[k] for k in allowed if k in prefs})
    selected = [(kind, path) for kind, path in paths.items() if kind in kinds]
    if "automation" in kinds and "account" not in kinds:
        selected.append(("scheduleModel", "/api/models"))
    results = dict(zip((kind for kind, _ in selected), await asyncio.gather(*(
        read(path, optional=kind == "scheduleModel") for kind, path in selected
    ))))
    models = model_readings(results.get("account") or results.get("scheduleModel"))
    default_model = models.get("scheduleModel")
    if default_model == "The same model":
        default_model = models.get("chatModel")
    for kind, data in results.items():
        if kind == "childWork" and isinstance(data, list):
            for task in data:
                row(kind, "nod~" + task["id"], **task_fields(task, state.get("threadId")))
        if kind == "account" and isinstance(data, dict):
            choice = data.get("selection") or {}
            for item in data.get("connections") or []:
                row(kind, item["id"], provider=item["provider"], authMethod=item["method"],
                    active=item["id"] == choice.get("connectionId"),
                    raw={k: item[k] for k in ("status", "models") if k in item})
        if kind == "automation" and isinstance(data, list):
            for ident, fields in schedule_rows(data, default_model if default_model != "No model yet" else None):
                row(kind, "nod~" + ident, **{key: value for key, value in fields.items() if value is not None})
        if kind == "automationRun" and isinstance(data, dict):
            for item in data.get("runs") or []:
                row(kind, "nod~" + item["id"], **{key: value for key, value in run_fields(item).items() if value is not None})
        if kind == "workUsage" and isinstance(data, dict):
            for group, scope in (("lanes", "lane"), ("tasks", "task"), ("schedules", "schedule")):
                for ident, usage in (data.get(group) or {}).items():
                    row(kind, f"{scope}:{ident}", scope=scope,
                        **({"name": ident.capitalize()} if scope == "lane" else {"subject": ident}),
                        **counted(usage), **({"models": usage["models"]} if "models" in usage else {}))
    return {"rows": rows, "unavailable": unavailable}
