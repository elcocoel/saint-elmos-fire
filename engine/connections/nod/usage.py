"""Make Nod’s spending summary and activity statement available as World metrics."""
from __future__ import annotations

import asyncio
from datetime import datetime, timedelta

from saint_elmo_kit import usage as shape

SOURCES = {"task": "Task", "started": "Task Nod started", "schedule": "Schedule", "check": "Activity check"}
LANES = {"chat": "Chat", "schedule": "Schedule", "background": "Background work"}
OUTSIDE = {"email": "Email checks", "memory": "Memory upkeep", "style": "Writing style",
           "ideas": "Task and schedule ideas", "other": "Other work"}
COUNTERS = {"input": "inputTokens", "output": "outputTokens", "cacheRead": "cacheReadTokens", "cacheWrite": "cacheWriteTokens",
            "cacheWrite1h": "cacheWrite1hTokens", "agentUsd": "agentUsd", "otherUsd": "otherUsd"}


def metric(key, name, value, *, mark=False):
    field = "display" if isinstance(value, str) else "value"
    return {"id": key, "name": name, field: value, **({"machineValue": True} if mark else {})}


def dollars(key, name, value):
    return {"id": key, "name": name, "value": value, "unit": "USD"}


def report(title, metrics, **fields):
    return {"title": title, "state": "ready", "metrics": metrics, **fields}


def counted(entry):
    """One lane's, task's or schedule's own counts, by the kit's ids. Nod counts a model without a price at $0: no cost."""
    unpriced = "pricingSignatures" in entry and not any(entry["pricingSignatures"])
    return {ident: entry[key] for key, ident in COUNTERS.items()
            if key in entry and not (unpriced and ident == "agentUsd" and not entry[key])}


def days_of(month):
    """The month's first day and its days so far, with what was spent on each. ``start`` is the owner's midnight in UTC, so
    it can still say the day before."""
    first = (datetime.fromisoformat(month["start"]) + timedelta(days=2)).date().replace(day=1)
    return first, [{"date": (first + timedelta(days=index)).isoformat(), "count": spent}
                   for index, spent in enumerate(month.get("daily") or [])]


def plan_limits(trust):
    """The owner's own monthly spending limit; none when Nod has none."""
    month, limit = trust["month"], trust.get("limit")
    if not limit or not limit.get("monthlyUsd"):
        return None
    following = datetime.fromisoformat(month["start"]) + timedelta(days=month["days"])
    return shape.limits("nod", name="Nod", monthly=shape.window(
        100 * month["spentUsd"] / limit["monthlyUsd"], shape.MONTH_MINUTES, int(following.timestamp() * 1000)))


def usage_rows(trust, work, schedules, tasks):
    if isinstance(trust, dict):
        month = trust["month"]
        limit = trust.get("limit")
        first, days = days_of(month)
        title = first.strftime("%B")
        spending = [
            dollars("spent", f"API spending in {title}", month["spentUsd"]),
            dollars("limit", "Monthly limit", limit["monthlyUsd"]) if limit else metric("limit", "Monthly limit", "No monthly limit"),
        ]
        if month["spentUsd"] > 0:
            spending.append(dollars("forecast", "On track for", month["forecastUsd"]))
        if month.get("planUsd"):
            spending.append(dollars("plan", "Covered by your ChatGPT plan at API prices", month["planUsd"]))
        if month.get("backgroundUsd"):
            spending.append(dollars("background", "Background work", month["backgroundUsd"]))
        for item in month.get("outside") or []:
            spending.append(dollars(f"outside:{item['kind']}", OUTSIDE.get(item["kind"], "Other work"), item["costUsd"]))
        if preparation := trust.get("preparation"):
            spending.extend([
                dollars("preparation-spent", "Automatic preparation", preparation["spentUsd"]),
                dollars("preparation-limit", "Monthly preparation allowance", preparation["monthlyUsd"]),
            ])
            if preparation.get("reservedUsd"):
                spending.append(dollars("preparation-reserved", "Held for requests without a final cost",
                                        preparation["reservedUsd"]))
        if limit and limit["reached"]:
            note = "Limit reached. New chat and background requests pause until the limit resets."
        elif month.get("unpriced"):
            note = "Some usage has no price in Nod, such as a local or free model."
        else:
            note = None
        yield "overview", report(title, spending, note=note, activityUnit="USD", activity=days,
                                 **({"startDate": days[0]["date"], "endDate": days[-1]["date"]} if days else {}))
        for item in trust.get("entries") or []:
            details = [metric("time", "Time", datetime.fromisoformat(item["at"]).strftime("%H:%M %Z"))]
            for index, model in enumerate(item.get("models") or []):
                if model.get("model"):
                    details.append(metric(f"model:{index}", "Model", model["model"], mark=True))
            if label := SOURCES.get(item["source"]):
                details.append(metric("kind", "Source", label))
            if item.get("costUsd") is not None:
                details.append(shape.metric("cost", item["costUsd"]))
            elif item.get("pricing") in {"plan", "unpriced"}:
                details.append(metric("cost", "Cost", "ChatGPT plan" if item["pricing"] == "plan" else "No price"))
            if item.get("error"):
                details.append(metric("error", "Error", item["error"]))
            for index, action in enumerate(item.get("actions") or []):
                label = " · ".join(filter(None, (action["label"], action.get("target"))))
                details.append(metric(f"action:{index}", "Action", label))
            yield f"activity:{item['id']}", report(item["title"], details,
                category=datetime.fromisoformat(item["at"]).strftime("%A, %B %d"), expandable=True)
    totals = {}
    for entry in (work.get("lanes") or {}).values():
        for ident, value in counted(entry).items():
            totals[ident] = totals.get(ident, 0) + value
    if any(totals.values()):
        yield "totals", report("Totals", [
            *shape.tokens(**{kit: totals.get(ident) for kit, ident in (
                ("input", "inputTokens"), ("output", "outputTokens"), ("cache_read", "cacheReadTokens"), ("cache_write", "cacheWriteTokens"))}),
            *shape.metrics(**{ident: totals.get(ident) for ident in ("cacheWrite1hTokens", "agentUsd", "otherUsd")})], category="Work usage")
    for key, category, titles in (
        ("lanes", "Work usage", LANES), ("tasks", "Tasks", tasks), ("schedules", "Schedules", schedules),
    ):
        for ident, entry in (work.get(key) or {}).items():
            title = titles.get(ident)
            if not title:
                continue
            counts = shape.metrics(**counted(entry))
            counts.extend(metric(f"model:{index}", "Model", model, mark=True)
                          for index, model in enumerate(entry.get("models") or []))
            yield f"{key}:{ident}", report(title, counts, category=category, expandable=True)


async def usage_inventory(read):
    trust, work, schedules, tasks = await asyncio.gather(
        read("/api/trust"), read("/api/usage/work"), read("/api/schedules"), read("/api/tasks"))
    names = {item["id"]: item["title"] for item in schedules or []}
    task_names = {item["id"]: item["title"] for item in tasks or []}
    return list(usage_rows(trust, work or {}, names, task_names))
