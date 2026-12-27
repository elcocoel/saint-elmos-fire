"""One standing check over every connection's usage. Each app answers, for every metric, whether
Fire shows it or why not (``metrics`` in its features.json), and what it says it gives reaches Fire's shared parts in the
shared form: the strip, the ring, its Usage page, Stats & Usage.

A new app that gives something adds its reading to ``READINGS``: the bridge's own function, on the app's own words. The ring
is seen filled, app by app, in ``test_message_box_row.py``.
"""
from __future__ import annotations

import importlib
import json
import runpy
from pathlib import Path

import pytest

import every_connection
import test_usage_days
from fire_engine import world_home
from fire_engine.app_usage import AppUsage, _App
from fire_engine.connections import LIBRARY_DIR
from fire_engine.usage_routes import merge_usage
from saint_elmo_kit import usage as shape
from test_world_routes import ENTITY

HOMES = LIBRARY_DIR.parents[1] / "packages/saint-elmo-contract/world/homes"
APPS = every_connection.apps()
CHAT = ("chatTokens", "chatCost", "chatTime")
#: Which of the kit's metrics answers each question about a chat
SHOWS = {"chatTokens": {"tokens"}, "chatCost": {"cost"}, "chatTime": {"modelTime", "openTime"}}


def world(app):
    return runpy.run_path(str(LIBRARY_DIR / app / "world.py"))


def fields(rows):
    """A bridge's rows, as pairs or as the world's own, as (id, fields)."""
    return [(row["id"], row["fields"]) if isinstance(row, dict) and "fields" in row else row for row in rows]


def days(app):
    """The history of an app whose chats' own files are counted, from one chat file as the app writes it (test_usage_days.py)."""
    return test_usage_days.history(app)


def codex():
    usage = importlib.import_module("codex_usage")
    window = {"usedPercent": 10, "windowDurationMins": 300, "resetsAt": 1800000000}
    return {"limits": usage.limits({"primary": window}), "history": list(usage.reports(
        {"summary": {"lifetimeTokens": 9}, "dailyUsageBuckets": [{"startDate": "2026-12-22", "tokens": 9}]}))}


def claude_code():
    usage = importlib.import_module("claude_usage")
    live = {"total_cost_usd": 0.01, "total_api_duration_ms": 114, "total_duration_ms": 410,
            "model_usage": {"opus": {"inputTokens": 9, "outputTokens": 3, "costUSD": 0.01}}}
    return {"limits": usage.limits(usage.told({"five_hour": {"utilization": 25, "resets_at": None}})),
            "chat": list(usage.usage_rows("claude-code~a", [], live)), "history": days("claude-code")}


def opencode():
    found, tokens = world("opencode"), {"input": 3, "output": 2, "reasoning": 1, "cache": {"read": 5, "write": 7}}
    return {"limits": found["plan_limits"]({"go": {"rolling": {"percent": 5, "resetsAt": None}}}), "history": fields(found["usage_rows"](
        {"tokens": tokens, "cost": 0.1, "sessions": 1, "streak": 1, "activeDays": 1, "activity": [{"date": "2026-12-22", "steps": 7}],
         "models": [{"model": {"providerID": "a", "id": "b"}, "steps": 7, "tokens": tokens, "cost": 0.1}]}))}


def hermes():
    usage = importlib.import_module("hermes_usage")
    [limits] = usage.limits([{"slug": "nous", "name": "Nous Portal", "usage": {"windows": [{"label": "Session", "used_percent": 5}]}}])
    return {"limits": limits, "history": list(usage.reports([{"totals": {"total_input": 4, "total_output": 1, "total_sessions": 1},
            "daily": [{"day": "2026-12-22", "input_tokens": 4, "output_tokens": 1}], "by_model": [{"model": "m", "input_tokens": 4}]}]))}


def pi():
    stats = {"sessionId": "a", "sessionFile": "/scratch/a.jsonl", "totalMessages": 2, "userMessages": 1, "assistantMessages": 1,
             "toolCalls": 0, "toolResults": 0, "tokens": {"input": 4, "output": 1, "cacheRead": 5, "cacheWrite": 0, "total": 10},
             "cost": 0.01, "contextUsage": {"tokens": 10, "contextWindow": 100, "percent": 10}}
    usage, context = importlib.import_module("pi_world").session_measurements(
        "pi~a", stats, {"autoCompactionEnabled": True}, None, "idle", [("a/b", {"input": 4, "output": 1, "cost": 0.01})])
    return {"chat": fields([*usage, context]), "history": days("pi")}


def gemini():
    message = {"type": "gemini", "model": "m", "tokens": {"input": 4, "output": 1, "cached": 1, "thoughts": 1, "total": 6}}
    groups = list(importlib.import_module("gemini_inventory").usage_groups([message]))
    return {"chat": [(group.pop("id"), group) for group in groups], "history": days("gemini")}


def copilot():
    found, day = world("copilot"), [{"date": "2026-12-22", "count": 2}]
    models = {"m": {"inputTokens": 4, "outputTokens": 1, "duration": 9, "requests": 1}}
    return {"limits": found["plan_limits"]({"quotaSnapshots": {"premium_interactions": {"entitlementRequests": 9, "remainingPercentage": 50}}}),
            "chat": fields([*found["usage_metrics"]("copilot~a", models, summary={"openTime": 20}, activity=day),
                            *found["context_metrics"]("copilot~a", {"currentTokens": 4, "maxPromptTokens": 9})]),
            "history": fields(found["usage_reports"](day))}


def cursor():
    usage = importlib.import_module("grok_usage")
    return {"limits": usage.plan_limits({"kind": "planUsage", "plan": "a plan", "period": None, "usedPercent": 25.0,
                                         "resetsAtMs": 1800000000000, "onDemand": {"mode": "disabled"}, "partialFailure": None})}


def nod():
    from connections.nod.usage import plan_limits, usage_rows
    trust = {"month": {"start": "2026-12-01T00:00:00.000Z", "days": 31, "spentUsd": 1, "forecastUsd": 2, "daily": [1]},
             "limit": {"monthlyUsd": 10, "reached": False}}
    work = {"lanes": {"chat": {"input": 4, "output": 1, "agentUsd": 1, "otherUsd": 0}}}
    return {"limits": plan_limits(trust), "history": list(usage_rows(trust, work, {}, {}))}


READINGS = {"codex": codex, "claude-code": claude_code, "opencode": opencode, "hermes": hermes, "pi": pi, "gemini": gemini,
            "copilot": copilot, "cursor": cursor, "nod": nod}


@pytest.fixture
def reading(request, monkeypatch):
    app = request.param
    folder = every_connection.folder(app)
    if app != "nod":
        monkeypatch.syspath_prepend(str(folder))
    return app, READINGS[app]() if app in READINGS else {}


def says(app, name):
    return every_connection.features(app)["metrics"][name][0] == "yes"


@pytest.mark.parametrize("app", APPS)
def test_each_answer_agrees_with_what_fire_asks_the_app_for(app):
    features = every_connection.features(app)
    offered = {name for name, (answer, _) in features["capabilities"].items() if answer == "yes"}
    assert says(app, "limits") == ("accountUsage" in offered)
    assert says(app, "context") == ("usage" in offered)
    assert says(app, "history") == (app in world_home.APPS and "usageReport" in world_home.APPS[app].rows)
    assert any(says(app, name) for name in CHAT) == (app in world_home.APPS and "sessionUsage" in world_home.APPS[app].chat_rows)
    if any(says(app, name) for name in (*CHAT, "limits", "history")):
        assert app in READINGS, f"{app} says it gives usage: add its reading to READINGS"


@pytest.mark.parametrize("reading", APPS, indirect=True, ids=str)
def test_what_an_app_gives_is_what_it_says_it_gives(reading):
    app, given = reading
    assert bool(given.get("limits")) == says(app, "limits")
    assert bool(given.get("history")) == says(app, "history")
    counted = {metric["id"] for _, report in given.get("chat", ()) for metric in report["metrics"]}
    for name, wanted in SHOWS.items():
        assert bool(counted & wanted) == says(app, name), f"{app}: {name}"


@pytest.mark.parametrize("reading", APPS, indirect=True, ids=str)
def test_an_app_s_limits_reach_the_strip(reading):
    app, given = reading
    if (limits := given.get("limits")) is None:
        return
    feed = AppUsage(None, lambda: None)
    feed._apps[app] = _App(object())
    feed._take(feed._apps[app], shape.account(limits))
    merged = merge_usage({"ok": True, "off": True}, feed.views())
    [(key, shown)] = merged["rateLimits"].items()
    assert merged["orcaOff"] and merged["apps"] == {key: app} and shown == limits
    windows = [shown[place] for place in ("session", "weekly", "monthly") if shown.get(place)] + shown.get("buckets", [])
    assert windows and all(set(window) >= {"usedPercent", "windowMinutes", "resetsAt"} for window in windows)
    assert shown["status"] == "ok" and shown["updatedAt"] > 1_700_000_000_000


@pytest.mark.parametrize("reading", APPS, indirect=True, ids=str)
def test_one_metric_has_one_name_one_unit_and_one_place(reading):
    app, given = reading
    names = {name: ident for ident, (name, _) in shape.METRICS.items()}
    for kind, entity in (("chat", "sessionUsage"), ("history", "usageReport")):
        for ident, report in given.get(kind, ()):
            assert report["metrics"] == shape.ordered(report["metrics"]), f"{app}, {ident}: another order"
            for metric in report["metrics"]:
                where = f"{app}, {ident}: {metric}"
                assert names.get(metric["name"], metric["id"]) == metric["id"], where
                if metric["id"] in shape.METRICS:
                    name, unit = shape.METRICS[metric["id"]]
                    assert metric["name"] == name and ("value" not in metric or metric.get("unit") == unit), where
                assert not any(mark in str(metric.get("display", "")) for mark in "$%"), f"the page writes money and shares: {where}"
            ENTITY[entity].validate({**report, "home": app, "id": ident, **({"chat": f"{app}~a"} if kind == "chat" else {}),
                                     "source": {"via": "x-saint-elmo", "name": "usage", "at": 1}})


@pytest.mark.parametrize("reading", APPS, indirect=True, ids=str)
def test_an_app_s_history_has_the_overview_stats_and_usage_reads(reading):
    _, given = reading
    if rows := dict(given.get("history", ())):
        assert rows["overview"]["activity"] and rows["overview"]["activityUnit"] in ("tokens", "steps", "messages", "USD")
        assert all(set(day) == {"date", "count"} for day in rows["overview"]["activity"])


def test_the_apps_that_count_a_chat_share_one_usage_page():
    pages = {path.parent.name: json.loads(path.read_text()) for path in HOMES.glob("*/usage.json")}
    counting = {app for app, offered in world_home.APPS.items() if "sessionUsage" in offered.chat_rows}
    bodies = [{**pages[app], "home": None} for app in sorted(counting)]
    assert len(counting) > 1 and all(body == bodies[0] for body in bodies)
