"""Make Nod’s spending summary and activity statement available as World metrics."""
from __future__ import annotations

import asyncio
from datetime import datetime

from connections.nod.scheduled import money

SOURCES = {"task": "Task", "started": "Task Nod started", "schedule": "Schedule", "check": "Activity check"}
LANES = {"chat": "Chat", "schedule": "Schedule", "background": "Background work"}
OUTSIDE = {"email": "Email checks", "memory": "Memory upkeep", "style": "Writing style",
           "ideas": "Task and schedule ideas", "other": "Other work"}
COUNTERS = (
    ("input", "Input tokens"), ("output", "Output tokens"), ("cacheRead", "Cache read"),
    ("cacheWrite", "Cache write"), ("cacheWrite1h", "One-hour cache write"),
)


def metric(key, name, value, *, mark=False):
    field = "display" if isinstance(value, str) else "value"
    return {"id": key, "name": name, field: value, **({"machineValue": True} if mark else {})}


def report(title, metrics, **fields):
    return {"title": title, "state": "ready", "metrics": metrics, **fields}


def usage_rows(trust, work, schedules, tasks):
    if isinstance(trust, dict):
        month = trust["month"]
        limit = trust.get("limit")
        title = datetime.fromisoformat(month["start"]).strftime("%B")
        spending = [
            metric("spent", f"API spending in {title}", money(month["spentUsd"])),
            metric("limit", "Monthly limit", money(limit["monthlyUsd"]) if limit else "No monthly limit"),
        ]
        if month["spentUsd"] > 0:
            spending.append(metric("forecast", "On track for", money(month["forecastUsd"])))
        if month.get("planUsd"):
            spending.append(metric("plan", "Covered by your ChatGPT plan at API prices", money(month["planUsd"])))
        if month.get("backgroundUsd"):
            spending.append(metric("background", "Background work", money(month["backgroundUsd"])))
        for item in month.get("outside") or []:
            spending.append(metric(f"outside:{item['kind']}", OUTSIDE.get(item["kind"], "Other work"), money(item["costUsd"])))
        if preparation := trust.get("preparation"):
            spending.extend([
                metric("preparation-spent", "Automatic preparation", money(preparation["spentUsd"])),
                metric("preparation-limit", "Monthly preparation allowance", money(preparation["monthlyUsd"])),
            ])
            if preparation.get("reservedUsd"):
                spending.append(metric("preparation-reserved", "Held for requests without a final cost",
                                       money(preparation["reservedUsd"])))
        if limit and limit["reached"]:
            note = "Limit reached. New chat and background requests pause until the limit resets."
        elif month.get("unpriced"):
            note = "Some usage has no price in Nod, such as a local or free model."
        else:
            note = None
        yield "month", report(title, spending, note=note)
        for item in trust.get("entries") or []:
            details = [metric("time", "Time", datetime.fromisoformat(item["at"]).strftime("%H:%M %Z"))]
            for index, model in enumerate(item.get("models") or []):
                if model.get("model"):
                    details.append(metric(f"model:{index}", "Model", model["model"], mark=True))
            if label := SOURCES.get(item["source"]):
                details.append(metric("kind", "Source", label))
            if item.get("costUsd") is not None:
                details.append(metric("cost", "Cost", money(item["costUsd"])))
            elif item.get("pricing") in {"plan", "unpriced"}:
                details.append(metric("cost", "Cost", "ChatGPT plan" if item["pricing"] == "plan" else "No price"))
            if item.get("error"):
                details.append(metric("error", "Error", item["error"]))
            for index, action in enumerate(item.get("actions") or []):
                label = " · ".join(filter(None, (action["label"], action.get("target"))))
                details.append(metric(f"action:{index}", "Action", label))
            yield f"activity:{item['id']}", report(item["title"], details,
                category=datetime.fromisoformat(item["at"]).strftime("%A, %B %d"), expandable=True)
    for key, category, titles in (
        ("lanes", "Work usage", LANES), ("tasks", "Tasks", tasks), ("schedules", "Schedules", schedules),
    ):
        for ident, entry in (work.get(key) or {}).items():
            title = titles.get(ident)
            if not title:
                continue
            counts = [metric(field, name, entry[field]) for field, name in COUNTERS if field in entry]
            counts.extend(metric(field, label, money(entry[field])) for field, label in (
                ("agentUsd", "Model cost"), ("otherUsd", "Other cost")) if field in entry)
            counts.extend(metric(f"model:{index}", "Model", model, mark=True)
                          for index, model in enumerate(entry.get("models") or []))
            yield f"{key}:{ident}", report(title, counts, category=category, expandable=True)


async def usage_inventory(read):
    trust, work, schedules, tasks = await asyncio.gather(
        read("/api/trust"), read("/api/usage/work"), read("/api/schedules"), read("/api/tasks"))
    names = {item["id"]: item["title"] for item in schedules or []}
    task_names = {item["id"]: item["title"] for item in tasks or []}
    return list(usage_rows(trust, work or {}, names, task_names))
