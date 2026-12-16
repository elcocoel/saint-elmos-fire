"""Owner schedule rows and revision-checked commands from Nod’s web API."""
from __future__ import annotations

from datetime import datetime, timezone
import re
from uuid import uuid4
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from connections.nod.native import NodError, uuid_text
from connections.nod.timing import TIMING_FIELDS, timing_input
from saint_elmo_kit.host import INVALID_PARAMS, RpcError

RUN_LABELS = {
    "queued": "Queued", "running": "Working", "waiting": "Needs your input",
    "succeeded": "Done", "failed": "Could not finish", "cancelled": "Stopped",
}
TASK_LABELS = {"queued": "Queued", "failed": "Failed", "working": "Working", "needs_you": "Needs you",
               "waiting": "Waiting", "scheduled": "Checking back", "done": "Done", "cancelled": "Stopped"}
WEEKDAYS = ("Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday")


def epoch(value):
    return int(datetime.fromisoformat(value).timestamp() * 1000) if value else None


def cadence(cron):
    parts = cron.split()
    if len(parts) != 5:
        return "Custom timing"
    minute, hour, day, month, weekday = parts
    if (month == "*" and re.fullmatch(r"[0-9]{1,2}", minute) and int(minute) < 60
            and re.fullmatch(r"[0-9]{1,2}", hour) and int(hour) < 24):
        frequency = None
        if day == "*":
            frequency = {"*": "Every day", "1-5": "Every weekday"}.get(weekday)
            if weekday in {"0,6", "6,0", "6-7"}:
                frequency = "Every Saturday and Sunday"
            elif len(weekday) == 1 and weekday in "01234567":
                frequency = f"Every {WEEKDAYS[int(weekday) % 7]}"
        elif weekday == "*" and day.isdigit() and 1 <= int(day) <= 31:
            ending = "every month" if int(day) <= 28 else "each month that has that day"
            frequency = f"Day {int(day)} of {ending}"
        if frequency:
            return f"{frequency} at {int(hour):02}:{int(minute):02}"
    if day == month == weekday == "*":
        if hour == "*":
            if minute == "*":
                return "Every minute"
            if match := re.fullmatch(r"\*/([0-9]{1,2})", minute):
                interval = int(match[1])
                if 0 < interval < 60 and 60 % interval == 0:
                    return "Every minute" if interval == 1 else f"Every {interval} minutes"
            if minute.isdigit() and int(minute) < 60:
                return "Every hour" if int(minute) == 0 else f"Every hour at :{int(minute):02}"
        if minute == "0" and (match := re.fullmatch(r"\*/([0-9]{1,2})", hour)):
            interval = int(match[1])
            if 0 < interval < 24 and 24 % interval == 0:
                return "Every hour" if interval == 1 else f"Every {interval} hours"
    return "Custom timing"


def editor_timing(item):
    if item["kind"] == "once":
        try:
            local = datetime.fromisoformat(item["runAt"]).astimezone(ZoneInfo(item["timeZone"]))
        except (KeyError, ValueError, TypeError, ZoneInfoNotFoundError):
            return {}
        return {"frequency": "once", "localDate": local.date().isoformat(), "localTime": local.strftime("%H:%M")}
    cron = (item.get("cron") or "").split()
    if len(cron) != 5 or cadence(" ".join(cron)) == "Custom timing":
        return {"frequency": "custom"}
    minute, hour, day, month, weekday = cron
    if month != "*" or not hour.isdigit() or not minute.isdigit():
        return {"frequency": "custom"}
    if day != "*" and weekday == "*":
        return {"frequency": "monthly", "monthDay": str(int(day)), "localTime": f"{int(hour):02}:{int(minute):02}"}
    frequency = {"*": "daily", "1-5": "weekdays", "0,6": "weekends", "6,0": "weekends", "6-7": "weekends"}.get(weekday)
    if frequency:
        return {"frequency": frequency, "localTime": f"{int(hour):02}:{int(minute):02}"}
    if day == "*" and weekday in "01234567" and len(weekday) == 1:
        return {"frequency": "weekly", "weekDay": str(int(weekday) % 7), "localTime": f"{int(hour):02}:{int(minute):02}"}
    return {"frequency": "custom"}


def money(value):
    if value is None:
        return None
    if 0 < value < .01:
        return "<$0.01"
    return f"${value:,.2f}"


def schedule_rows(items, default_model=None):
    upcoming = sorted((item for item in items if item["enabled"] and item.get("nextRun")),
                      key=lambda item: (item["nextRun"], item["id"]))
    inactive = [item for item in items if not (item["enabled"] and item.get("nextRun"))]
    rows = []
    for item in [*upcoming, *inactive]:
        next_run = epoch(item.get("nextRun"))
        last = item.get("lastRun") or {}
        active = item.get("activeRun") or {}
        once = item["kind"] == "once"
        date = item.get("runAt")
        future = bool(date and datetime.fromisoformat(date) > datetime.now(timezone.utc))
        label = ("One time" if item["enabled"] else RUN_LABELS.get(last.get("status"), "Paused") if once and not future
                 else "Paused")
        state = RUN_LABELS.get(active.get("status")) or (label if once or not item["enabled"] else "Scheduled")
        baseline = item.get("baselineObservation") or {}
        model = item.get("model") or {}
        rows.append((item["id"], {
            "name": item["title"], "prompt": item["prompt"], "enabled": item["enabled"], "timezone": item["timeZone"],
            "state": state, "scheduleLabel": "One time" if once else cadence(item.get("cron") or ""),
            "nextRunAt": next_run, "lastRunAt": epoch(last.get("scheduledFor")), "dtstart": epoch(date) if date else None,
            "schedule": item.get("cron"), "revision": item["revision"], "activeRunId": active.get("turnId"),
            "scheduleKind": item["kind"], "runAt": date, **editor_timing(item),
            "canToggle": item["enabled"] or not once or future,
            "group": "Upcoming" if item["enabled"] and next_run else "Inactive",
            "model": model.get("modelId") or default_model,
            "monthlyCost": (f"≈{money(item['monthlyUsd'])} a month" if item.get("monthlyUsd") is not None
                            else "No estimate yet" if not once else None),
            "baseline": baseline.get("value") if baseline.get("status") == "verified" else None,
            "baselineAt": epoch(baseline.get("checkedAt")),
            "raw": {k: item[k] for k in ("kind", "activeRun", "lastRun", "watch", "model") if k in item},
        }))
    return rows


def run_fields(item):
    observation = item.get("observation") or {}
    return {
        "automation": "nod~" + item["scheduleId"], "title": item["title"],
        "firstLine": item.get("error") or item.get("messagePreview") or observation.get("summary"),
        "state": RUN_LABELS.get(item["status"], item["status"]),
        "at": epoch(item["scheduledFor"]), "createdAt": epoch(item["createdAt"]),
        "timezone": item["timeZone"], "cost": money(item.get("costUsd")),
        "messageText": item.get("messageText"), "error": item.get("error"),
        "observation": observation.get("value") or observation.get("summary"),
        "checkedAt": epoch(observation.get("checkedAt")),
        "raw": {"turnId": item["turnId"]},
    }


def task_fields(item, thread):
    status = item["status"]
    closed = status in {"done", "cancelled"}
    headline = item.get("now")
    if closed:
        headline = item.get("result") or headline
    elif status == "needs_you":
        headline = item.get("question") or "Reply to continue this task."
    elif status == "failed":
        headline = "This task failed. Reply to continue, or stop the task."
    fields = {
        "kind": "workflow", "title": item["title"], "lastMessage": headline,
        "group": "Finished" if closed else "Open tasks", "statusLabel": TASK_LABELS.get(status, status),
        "startedAt": epoch(item["createdAt"]), "settledAt": epoch(item.get("closedAt")),
        "nextCheckAt": epoch(item.get("nextCheck")), "doneWhen": item.get("doneWhen"),
        "waitingFor": [f"{wait['who']} · {wait['via']}" for wait in item.get("waitingFor") or []],
        "question": item.get("question") if status == "needs_you" else None,
        "result": item.get("result") if closed else None, "steps": item.get("steps"),
        "model": (item.get("model") or {}).get("modelId"), "stoppable": not closed,
        "chat": f"nod~{thread}" if thread and (item.get("questionMessageId") or item.get("messageId")) else None,
        "ownerUpdateQueued": (item.get("revision") or 0) > (item.get("appliedRevision") or 0) and not closed,
    }
    return {key: value for key, value in fields.items() if value is not None}


class ScheduleCommands:
    def __init__(self, native):
        self.native = native
        self.pending_runs = {}

    async def handle(self, _connection, params):
        target, action, args = params.get("target"), params.get("operation"), params.get("arguments")
        ident = target.removeprefix("nod~") if isinstance(target, str) and target.startswith("nod~") else None
        if not uuid_text(ident) or not isinstance(args, dict):
            raise RpcError(INVALID_PARAMS, "Choose a task or schedule from Nod.")
        if action == "stopTask" and not args:
            try:
                return await self.native.request("POST", f"/api/tasks/{ident}/stop")
            except NodError as exc:
                raise RpcError(INVALID_PARAMS, str(exc), {"status": exc.status or 504}) from exc
        path = f"/api/schedules/{ident}"
        try:
            if action == "runs" and not args:
                page = await self.native.request("GET", f"/api/schedule-runs?scheduleId={ident}&limit=10")
                return {"runs": [{"home": "nod", "id": "nod~" + item["id"], "source": {"via": "x-saint-elmo", "name": "Nod schedule history"},
                                  **run_fields(item)} for item in page["runs"]]}
            if action == "preview":
                if args.keys() == {"cron", "timeZone"} and all(isinstance(v, str) and v.strip() for v in args.values()):
                    timing = args
                else:
                    timing = timing_input(args)
                return await self.native.request("POST", path + "/preview", timing)
            revision = args.get("revision")
            if action == "enabled" and args.keys() == {"enabled", "revision"} and type(args["enabled"]) is bool and type(revision) is int:
                result = await self.native.request("PATCH", path, {"enabled": args["enabled"], "expectedRevision": revision})
                return {"enabled": result["enabled"]}
            if action == "edit" and type(revision) is int:
                return await self.edit(ident, args, revision)
            if action == "run" and args.keys() == {"revision"} and type(revision) is int:
                # Nod deduplicates on the request id. Keep it across an uncertain network outcome.
                pending_revision, request_id = self.pending_runs.setdefault(ident, (revision, str(uuid4())))
                try:
                    result = await self.native.request("POST", path + "/run",
                                                       {"requestId": request_id, "expectedRevision": pending_revision})
                except NodError as exc:
                    if exc.status is not None:
                        self.pending_runs.pop(ident, None)
                    raise
                self.pending_runs.pop(ident, None)
                return {"turnId": result["turnId"]}
            if action == "stop" and args.keys() == {"turnId"} and uuid_text(args["turnId"]):
                return await self.native.request("POST", path + f"/runs/{args['turnId']}/stop")
            if action == "delete" and not args:
                result = await self.native.request("DELETE", path)
                return {"deleted": result.get("ok") is True}
        except NodError as exc:
            raise RpcError(INVALID_PARAMS, str(exc), {"status": exc.status or 504}) from exc
        raise RpcError(INVALID_PARAMS, "This schedule action is unavailable.")


    async def edit(self, ident, args, revision):
        content = {"revision", "title", "prompt"}
        timing_args = {key: args[key] for key in args.keys() & TIMING_FIELDS}
        structured = "frequency" in args
        if structured:
            body = timing_input(timing_args)
            fields_valid = args.keys() == content | timing_args.keys()
        else:
            timing_keys = args.keys() & {"cron", "runAt"}
            fields_valid = len(timing_keys) == 1 and args.keys() == content | timing_keys | {"timeZone"}
            body = {key: args[key] for key in timing_keys | {"timeZone"} if key in args}
        if not fields_valid or not all(isinstance(value, str) and value.strip()
                                       for key, value in args.items() if key != "revision"):
            raise RpcError(INVALID_PARAMS, "Enter a name, instruction and timing for the schedule.")
        schedules = await self.native.request("GET", "/api/schedules")
        current = next((item for item in schedules if item["id"] == ident), None)
        if current is None:
            raise RpcError(INVALID_PARAMS, "Schedule not found.", {"status": 404})
        if current["revision"] != revision:
            raise RpcError(INVALID_PARAMS, "The schedule changed. Review it and try again.", {"status": 409})
        if structured:
            saved = editor_timing(current)
            field_map = {"date": "localDate", "time": "localTime"}
            if (all(saved.get(field_map.get(key, key)) == value for key, value in timing_args.items() if key != "timeZone")
                    and body["timeZone"] == current["timeZone"]):
                body = {}
        changed = {key: value for key, value in {**body, "title": args["title"], "prompt": args["prompt"]}.items()
                   if current.get(key) != value}
        if changed:
            await self.native.request("PATCH", f"/api/schedules/{ident}", {"expectedRevision": revision, **changed})
        return {"saved": True}
