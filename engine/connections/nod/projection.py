"""Map Nod's public state to AHP turns and owner-scoped World inventory."""
from __future__ import annotations

import asyncio
import re
from collections import defaultdict

from connections.nod.cards import card_pictures, card_text
from connections.nod.channels import channels_inventory
from connections.nod.native import NodError, uuid_text
from connections.nod.questions import question_part, split_question
from connections.nod.scheduled import epoch, run_fields, schedule_rows, task_fields
from connections.nod.steps import step_parts
from connections.nod.usage import counted, usage_inventory
from connections.nod.ideas import idea_rows
from connections.nod.rules import PREFERENCES, rule_rows
from connections.nod.settings import model_readings, settings_scope
from saint_elmo_kit import approval_words
from saint_elmo_kit.tool_facts import ACP_KIND, ASKED_BECAUSE, steered_part

BUSY = {"queued", "running"}
SETTLED = {"succeeded": "complete", "failed": "error", "cancelled": "cancelled", "waiting": "complete"}
TASKS = {"queued": "waiting", "working": "working", "needs_you": "blocked", "waiting": "waiting",
         "scheduled": "waiting", "done": "done", "failed": "done", "cancelled": "done"}

#: A link to a page of Nod's own window (its Settings, its Usage) leads nowhere outside that window: its words stay.
OWN_PAGE = re.compile(r"\[([^\]\n]+)\]\(/(?:settings|usage|vault|prepared|apps|channels|tasks|memory)\b[^)\s]*\)")

ASKS_BECAUSE = {"unrequested": "Your messages and rules don’t cover this", "rule": "One of your rules asks first",
                "background": "Your notification rule doesn’t cover this", "schedule": "The schedule doesn’t cover this",
                "check_failed": "The action check failed", "answer_rejected": "The action check gave no usable answer"}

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


def _approval_part(message, card):
    work = message.get("work") or {}
    is_task = work.get("kind") == "task" and uuid_text(work.get("id"))
    detail = [str(card[k]) for k in ("cardQuestion", "body") if card.get(k)]
    detail.extend(f"{v['label']}: {v['value']}" for v in card.get("fields") or [])
    if card.get("bodyCut"):
        detail.append("Nod shortened this preview.")
    state, app = card["state"], card.get("app") or "Nod"
    call = {"toolCallId": card["id"], "toolName": "approval", "displayName": app,
            "invocationMessage": card["title"], "confirmationTitle": card["title"],
            "toolInput": "\n".join(detail), "options": approval_options(card, is_task),
            "_meta": {"saint-elmo/nativeItemId": message["id"], **asked_because(card)}}
    # What Nod says of an answer that did not go through, in its own card's words.
    failed = card.get("failure") or (f"May have run. {app} didn’t confirm it, and Nod won’t retry it. Check {app} before trying again."
                                     if state == "uncertain" else None)
    if state == "pending":
        call.update(status="pending-confirmation")
    elif failed or state in ("working", "done", "declined"):
        selected = next(option for option in call["options"] if option["id"] == ("decline" if state == "declined" else "approve"))
        if state == "declined":
            call.update(status="cancelled", reason="denied")
        elif state == "working":
            call.update(status="running")
        else:
            call.update(status="completed", success=not failed, pastTenseMessage=card["title"],
                        content=[{"type": "text", "text": failed}] if failed else [])
        call.update(confirmed="user-action", selectedOption=selected)
    else:
        call.update(status="cancelled", reason="skipped")
    return {"kind": "toolCall", "toolCall": call}


def asked_because(card):
    """Why Nod asks, in the words of its own card (``askTexts``, src/web/components/action-card.tsx)."""
    reason, check = card.get("reason"), card.get("trustCheck") or {}
    if reason not in ASKS_BECAUSE:
        return {}
    more = ([check["rejection"]] if reason == "answer_rejected" and check.get("rejection") else
            [str(one) for one in (check.get("errorClass"), check.get("status") and f"HTTP {check['status']}", check.get("code")) if one]
            if reason == "check_failed" else [])
    return {ASKED_BECAUSE: ASKS_BECAUSE[reason] + (f" ({', '.join(more)})" if more else "")}


def assistant_parts(message, files=None):
    """One reply of Nod's: its words with its files and its card, its question, its approval."""
    asked, shown = question_part(message), message.get("presentation")
    text = split_question(message["text"])[0] if asked and asked.get("response") != "cancel" else message["text"]
    text = OWN_PAGE.sub(r"\1", text)
    text = "\n\n".join(part for part in (text, card_text(shown)) if part)
    held = files.of(message, card_pictures(shown)) if files else []
    # The chat draws the pictures of a reply. Any other file of Nod's is named, and opens in Nod.
    named = [f"`{one['label']}`" for one in held if one["displayKind"] != "image"]
    held = [one for one in held if one["displayKind"] == "image"]
    text = "\n\n".join(part for part in (text, ", ".join(named)) if part)
    if text or held:
        yield {"kind": "markdown", "id": message.get("streamId") or message["id"], "content": text,
               "_meta": {"saint-elmo/nativeItemId": message["id"], **({"saint-elmo/attachments": held} if held else {})}}
    if asked:
        yield asked
    card = message.get("approval")
    if card and uuid_text(card.get("id")) and card.get("title"):
        yield _approval_part(message, card)


def _user_part(message, files):
    held = files.of(message) if files else []
    part = steered_part(message["id"], message.get("displayText") or message["text"], held)
    return {**part, "_meta": {"saint-elmo/nativeItemId": message["id"], **part["_meta"]}}


def _projected(turn, entries, files, steps, extra=()):
    """One of Nod's turns: what the user wrote, then all that happened in it, in the order it happened."""
    user = next((m for m in entries if m["role"] == "user"), None)
    held = files.of(user) if files and user else []
    message = ({"text": user.get("displayText") or user["text"], "origin": {"kind": "user"},
                "_meta": {"saint-elmo/nativeItemId": user["id"]}, **({"attachments": held} if held else {})} if user else
               {"text": "", "origin": {"kind": "systemNotification"}})
    dated = [(at, 0, part) for at, part in step_parts(steps, turn["status"] == "running")]
    for entry in entries:
        if entry is not user:
            found = assistant_parts(entry, files) if entry["role"] == "assistant" else [_user_part(entry, files)]
            dated += [(entry["createdAt"], 1, part) for part in found]
    dated += extra
    parts = [part for _, _, part in sorted(dated, key=lambda row: row[:2])]
    return {"id": turn["id"], "startedAt": turn["createdAt"], "message": message, "responseParts": parts}


def _settled(turn, entries, files, steps, went_on=False):
    projected = _projected(turn, entries, files, steps)
    # Nod mostly says itself what went wrong; the reason then stands in the chat once.
    if turn["status"] == "failed" and turn.get("error") and not any(turn["error"] in m["text"] for m in entries):
        projected["responseParts"].append({"kind": "error", "id": "nod-error", "error": {"errorType": "nod", "message": turn["error"]}})
    # Nod keeps the historical waiting turn after a separate resume turn takes over.
    if turn["status"] == "waiting":
        projected["_meta"] = {"saint-elmo/turnOutcome": "waiting"}
    start, end = epoch(turn["createdAt"]), epoch(turn.get("finishedAt"))
    return {**projected, "state": "complete" if went_on else SETTLED[turn["status"]], "duration": max(0, (end or start) - start)}


def mirror(state, drafts, previous, *, files=None, steps=None, kept=None):
    """Nod's conversation as finished turns and the one going on. ``drafts``: (turn, stream) -> (when it began, its words so
    far). ``kept``: finished turns as made before, made again only when something in them changed."""
    steps, kept = steps or {}, {} if kept is None else kept
    messages = defaultdict(list)
    for message in state["messages"]:
        if uuid_text(message.get("turnId")) and not message.get("cardAnswer"):
            messages[message["turnId"]].append(message)
    pending = {m["turnId"] for group in messages.values() for m in group
               if (m.get("approval") or {}).get("state") == "pending"}
    question_ids = set(state.get("pendingAnswerChoiceMessageIds") or [])
    waiting = pending | {m["turnId"] for group in messages.values() for m in group
                         if m["id"] in question_ids or m.get("answerChoicesPending") is True}
    waiting.update(r["turnId"] for r in state.get("verificationRequests") or [])
    # A bot's work belongs to that bot's own chat, and its messages are not in this one.
    turns = sorted((turn for turn in state["turns"] if not turn.get("botId")), key=lambda turn: (turn["createdAt"], turn["id"]))
    active = [turn for turn in turns if turn["status"] in BUSY or turn["status"] == "waiting"
              and (turn["id"] in waiting or turn.get("handoffMessageId"))]
    # Of several, the first one still at work; a message behind it goes into it, as Nod itself takes it in.
    focus = max(active, default=None, key=lambda t: (
        t["id"] in pending, t["id"] == previous and t["status"] != "queued", t["status"] == "running", t["source"] == "user"))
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
    # An answer starts a new turn and ends the one that asked, in the same moment. That one was not stopped: it went on.
    begun = {turn["createdAt"] for turn in turns}
    past, current, fresh = [], None, {}
    for turn in turns:
        ident = turn["id"]
        if turn is focus:
            behind = [(m["createdAt"], 2, _user_part(m, files)) for other in active if other is not focus and other["status"] == "queued"
                      for m in messages[other["id"]] if m["role"] == "user"]
            typed = [(began, 1, {"kind": "markdown", "id": stream, "content": text})
                     for (owner, stream), (began, text) in drafts.items() if owner == ident]
            current = _projected(turn, messages[ident], files, steps.get(ident, ()), [*typed, *behind])
        elif turn["status"] in SETTLED and messages[ident]:  # work that said nothing has no place in Nod's chat either
            made_of = (turn, messages[ident], steps.get(ident, ()), turn["status"] == "cancelled" and turn.get("finishedAt") in begun)
            before = kept.get(ident)
            fresh[ident] = before if before and before[0] == made_of else (made_of, _settled(turn, messages[ident], files, *made_of[2:]))
            past.append(fresh[ident][1])
    kept.clear()
    kept.update(fresh)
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
