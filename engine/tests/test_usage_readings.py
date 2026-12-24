"""What Codex and Hermes say of their limits and use, as Fire's one shape. The other apps' own
readings are tested with their worlds. Limits need a signed-in account: their input here is the app's own protocol."""
from __future__ import annotations

import asyncio
from pathlib import Path
from types import SimpleNamespace

import pytest

from saint_elmo_kit import usage as shape

CONNECTIONS = Path(__file__).resolve().parents[1] / "connections"


@pytest.fixture(autouse=True)
def _beside_their_bridges(monkeypatch):
    for app in ("codex", "hermes"):
        monkeypatch.syspath_prepend(str(CONNECTIONS / app))


def read(report):
    return {item["id"]: item["value"] for item in report["metrics"]}


def test_tokens_are_counted_alike_whichever_way_an_app_counts_them():
    """The same request, 400 new and 800 from the cache, 120 written of which 100 are reasoning, as three kinds of app tell it."""
    alike = {"tokens": 1320, "inputTokens": 400, "outputTokens": 120, "reasoningTokens": 100, "cacheReadTokens": 800}
    for said in (dict(input=400, output=120, cache_read=800, reasoning=100),
                 dict(input=1200, output=120, cache_read=800, reasoning=100, cache_in_input=True),
                 dict(input=1200, output=20, cache_read=800, reasoning=100, cache_in_input=True, reasoning_in_output=False, total=1320)):
        assert {item["id"]: item["value"] for item in shape.tokens(**said)} == alike
    assert shape.tokens() == [] and shape.metrics(cost=None, messages=float("nan")) == []  # nothing given, nothing shown


def test_codex_windows_are_known_by_their_length():
    from codex_usage import limits, merged

    week = {"usedPercent": 10, "windowDurationMins": 10080, "resetsAt": 1800000000}
    hours = {"usedPercent": 62, "windowDurationMins": 300, "resetsAt": None}
    found = limits({"primary": week, "secondary": None, "planType": "plus"})
    assert found["session"] is None and found["weekly"]["usedPercent"] == 10 and found["weekly"]["resetsAt"] == 1800000000000
    known = limits(merged({"primary": hours, "secondary": week, "planType": "plus"}, {"primary": {**hours, "usedPercent": 70}, "planType": None}))
    assert (known["session"]["usedPercent"], known["weekly"]["usedPercent"], known["planType"]) == (70, 10, "plus")
    assert limits({"credits": {"hasCredits": True, "balance": "12.5", "unlimited": False}})["extraUsage"]["balance"] == 12.5
    assert limits({"planType": "free"}) is None and limits(None) is None


def test_a_signed_out_codex_says_so_and_a_sign_in_is_told_at_once():
    from codex_usage import Usage

    told, account = [], {"error": "codex account authentication required to read rate limits"}

    async def call(_method, _params):
        if "error" in account:
            raise RuntimeError(account["error"])
        return account

    host = SimpleNamespace(requests={}, notify=lambda *said: told.append(said))
    usage = Usage(SimpleNamespace(host=host, app=SimpleNamespace(rpc=SimpleNamespace(call=call))))
    answer = asyncio.run(usage.answer(None, {}))
    assert answer["refused"] == "Nobody is signed in to Codex." and answer["rateLimits"] == {}
    usage.heard("account/login/completed", {"success": False})
    assert told == []
    usage.heard("account/login/completed", {"success": True})
    assert told == [("x-saint-elmo/usageChanged", {"channel": "ahp-root://"})]
    account.clear()
    window = {"usedPercent": 5, "windowDurationMins": 300, "resetsAt": 1800000000}
    account["rateLimits"] = {"primary": window}
    assert asyncio.run(usage.answer(None, {}))["rateLimits"]["codex"]["session"]["usedPercent"] == 5
    usage.heard("account/rateLimits/updated", {"rateLimits": {"primary": window}})
    assert len(told) == 1  # nothing new in it
    usage.heard("account/rateLimits/updated", {"rateLimits": {"primary": {**window, "usedPercent": 6}}})
    assert told[-1][1]["usage"]["rateLimits"]["codex"]["session"]["usedPercent"] == 6


def test_codex_history_is_a_report():
    from codex_usage import reports

    [(ident, found)] = reports({"summary": {"lifetimeTokens": 900, "longestRunningTurnSec": 75, "currentStreakDays": None},
                                "dailyUsageBuckets": [{"startDate": "2026-12-22", "tokens": 900}]})
    assert ident == "overview" and read(found) == {"tokens": 900, "longestTurn": 75000}
    assert found["activity"] == [{"date": "2026-12-22", "count": 900}] and found["activityUnit"] == "tokens"
    assert list(reports({"summary": {}, "dailyUsageBuckets": None})) == []


def test_hermes_gives_the_limits_of_the_accounts_behind_its_models():
    from hermes_usage import limits

    row = {"used_percent": 30, "resets_at": "2027-01-01T00:00:00Z"}
    found = {one["provider"]: one for one in limits([
        {"slug": "openai-codex", "name": "OpenAI Codex", "usage": {"windows": [{**row, "label": "Session"}, {**row, "label": "Weekly"}]}},
        {"slug": "nous", "name": "Nous Portal", "usage": {"last_known": {"as_of": "2026-12-23T00:00:00Z", "windows": [
            {**row, "label": "Session"}, {**row, "label": "Tool calls"}]}}},
        {"slug": "anthropic", "name": "Anthropic", "usage": None}, {"slug": "local", "name": "Local"}])}
    assert list(found) == ["codex", "nous"]  # the id of the same account elsewhere, so that it shows once
    assert found["codex"]["session"]["usedPercent"] == found["codex"]["weekly"]["usedPercent"] == 30 and "name" not in found["codex"]
    assert found["nous"]["name"] == "Nous Portal" and found["nous"]["updatedAt"] == 1797984000000  # as old as the reading is
    assert [(one["name"], one["windowMinutes"]) for one in found["nous"]["buckets"]] == [("Session", 300), ("Tool calls", 0)]


def test_hermes_history_is_one_report_over_its_profiles_without_an_estimated_cost():
    from hermes_usage import reports

    profile = {"totals": {"total_input": 400, "total_output": 120, "total_cache_read": 800, "total_reasoning": 100, "total_sessions": 1,
                          "total_api_calls": 1, "total_estimated_cost": 0.5, "total_actual_cost": 0},
               "by_model": [{"model": "fake-1", "input_tokens": 400, "output_tokens": 120, "api_calls": 1}],
               "daily": [{"day": "2026-12-23", "input_tokens": 400, "output_tokens": 120, "cache_read_tokens": 800}]}
    rows = dict(reports([profile, profile]))
    assert read(rows["overview"]) == {"tokens": 2640, "inputTokens": 800, "outputTokens": 240, "reasoningTokens": 200,
                                      "cacheReadTokens": 1600, "sessions": 2, "requests": 2}
    assert rows["overview"]["activity"] == [{"date": "2026-12-23", "count": 2640}]
    assert read(rows["model:fake-1"]) == {"inputTokens": 800, "outputTokens": 240, "requests": 2}
    assert dict(reports([{"totals": {"total_sessions": 0}}])) == {}
