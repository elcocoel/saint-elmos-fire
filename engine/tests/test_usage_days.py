"""An app that counts every answer in its file of a chat, and gives no count over its chats: Fire adds up what its files say
(``saint_elmo_kit/usage_days.py``), so Settings, Stats & Usage has it beside the others.

``history(app)`` is also what ``test_usage_every_app.py`` holds to the shared form.
"""
from __future__ import annotations

import asyncio
from datetime import datetime, timedelta, timezone
import importlib
import json
import os
from pathlib import Path
import sys
import tempfile
import time

import pytest

import every_connection
from saint_elmo_kit import usage_days
from saint_elmo_kit.chat_files import listing
from saint_elmo_kit.usage_days import UsageDays

APPS = ("claude-code", "gemini", "pi")
NOW = datetime.now(timezone.utc)


def at(days=0):
    return (NOW - timedelta(days=days)).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def lines(path, rows):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("".join(json.dumps(row) + "\n" for row in rows))
    return path


def claude(ident, day, **more):
    counts = {"input_tokens": 4, "output_tokens": 3, "cache_read_input_tokens": 5, "cache_creation_input_tokens": 1}
    return {"type": "assistant", "timestamp": at(day), "message": {"id": ident, "role": "assistant", "model": "opus", "usage": counts}, **more}


def pi(day):
    return {"type": "message", "timestamp": at(day), "message": {"role": "assistant", "provider": "a", "model": "opus", "usage": {
        "input": 4, "output": 3, "cacheRead": 5, "cacheWrite": 1, "cost": {"total": 0.25}}}}


def written(app, root):
    """One chat of the app, as the app writes it: two answers of 13 tokens, one today and one two days ago; one answer older
    than the page looks back; and what must not be counted twice."""
    if app == "claude-code":
        return lines(root / "projects/site/a.jsonl", [
            {"type": "user", "timestamp": at(), "message": {"role": "user", "content": 'say "usage" and "assistant"'}},
            claude("old", 40), claude("one", 2), claude("two", 0), claude("two", 0),
            claude("three", 0, forkedFrom={"sessionId": "b", "messageUuid": "c"}), claude("four", 0, isSidechain=True)])
    if app == "pi":
        return lines(root / "sessions/site/a.jsonl", [
            {"type": "session", "id": "a", "timestamp": at(50), "cwd": "/work"}, pi(60), pi(40), pi(2),
            {"type": "message", "timestamp": at(), "message": {"role": "user", "content": "hello"}}, pi(0)])
    # Gemini's input holds the cache, and its output leaves the thoughts out
    answers = [{"id": str(day), "timestamp": at(day), "type": "gemini", "model": "opus", "content": "ok", "tokens": {
        "input": 10, "output": 2, "cached": 5, "thoughts": 1, "tool": 0, "total": 13}} for day in (40, 2, 0)]
    return lines(root / "chats/session-a.jsonl", [
        {"sessionId": "57417fa6-edc3-4539-8054-b7b24a06e891", "projectHash": "x", "startTime": at(40), "lastUpdated": at()}, *answers])


def counting(app, root) -> UsageDays:
    if (folder := str(every_connection.folder(app))) not in sys.path:
        sys.path.append(folder)
    walk = lambda: (one for folder in root.rglob("*") if folder.is_dir() for one in listing(folder))  # noqa: E731
    if app == "claude-code":
        return UsageDays(walk, importlib.import_module("claude_usage").answers)
    if app == "pi":
        return UsageDays(walk, importlib.import_module("pi_world").answers)
    inventory, store = importlib.import_module("gemini_inventory"), importlib.import_module("store").Store(root)
    return UsageDays(walk, lambda path: inventory.answers(store.messages(path)), **inventory.HOLDS)


def history(app):
    with tempfile.TemporaryDirectory() as root:
        written(app, Path(root))
        return counting(app, Path(root)).count()


@pytest.mark.parametrize("app", APPS)
def test_a_chat_s_own_counts_are_added_up_by_day_and_model(app):
    rows = dict(history(app))
    assert list(rows) == ["overview", "model:a/opus" if app == "pi" else "model:opus"]
    overview = rows["overview"]
    counts = {metric["id"]: metric["value"] for metric in overview["metrics"]}
    assert counts["tokens"] == 26 and counts["sessions"] == 1 and counts["activeDays"] == 2
    assert counts["inputTokens"] == (10 if app == "gemini" else 8) and counts["outputTokens"] == 6 and counts["cacheReadTokens"] == 10
    assert counts.get("cost") == (0.5 if app == "pi" else None), "a cost only where the app wrote one"
    assert len(overview["activity"]) == 30 and overview["activity"][-1]["date"] == overview["endDate"]
    assert [day["count"] for day in overview["activity"] if day["count"]] == [13, 13]
    assert overview["activityUnit"] == "tokens"


@pytest.mark.parametrize("app", APPS)
def test_no_chats_is_no_report(app, tmp_path):
    assert counting(app, tmp_path).count() == []


def test_a_file_is_read_again_only_when_it_changed(tmp_path):
    read = []

    def answers(path):
        read.append(path.name)
        yield datetime.now().date(), "m", {"input": int(path.read_text()), "output": 0}

    for name in ("a", "b"):
        (tmp_path / name).write_text("1")
    days = UsageDays(lambda: listing(tmp_path), answers)

    def total():
        return next((metric["value"] for ident, report in days.count() if ident == "overview"
                     for metric in report["metrics"] if metric["id"] == "tokens"), None)

    assert total() == 2 and total() == 2 and sorted(read) == ["a", "b"]
    (tmp_path / "b").write_text("20")
    assert total() == 21 and read[2:] == ["b"]
    (tmp_path / "a").unlink()
    assert total() == 20 and list(days.files) == [str(tmp_path / "b")], "a chat that is gone is not remembered"


def test_a_long_first_count_is_not_waited_for_and_is_there_next_time(tmp_path, monkeypatch):
    """The page is told it is still counting, the bridge's loop stays free, and the count is never begun twice."""
    monkeypatch.setattr(usage_days, "WAIT_S", 0.05)
    (tmp_path / "a").write_text("x")
    begun = []

    def slow(path):
        begun.append(path)
        time.sleep(0.4)
        yield datetime.now().date(), "m", {"input": 1, "output": 1}

    async def run():
        days = UsageDays(lambda: listing(tmp_path), slow)
        for _ in range(2):
            asked = time.monotonic()
            with pytest.raises(TimeoutError):
                await days.reports()
            assert time.monotonic() - asked < 0.3
        await asyncio.sleep(0.5)
        assert dict(await days.reports())["overview"]["metrics"]

    asyncio.run(run())
    assert len(begun) == 1


@pytest.mark.parametrize("app", APPS)
def test_a_heavy_user_s_chats_are_counted_within_the_wait(app, tmp_path):
    """600 chats of 200 KB each; and once counted, opening the page again reads none of them."""
    first = written(app, tmp_path)
    text = first.read_text() + (json.dumps({"type": "user", "timestamp": at(), "message": {"role": "user", "content": "x" * 2000}}) + "\n") * 100
    for n in range(600):
        (first.parent / f"session-{n}.jsonl").write_text(text)
    days = counting(app, tmp_path)
    began = time.monotonic()
    rows = dict(days.count())
    assert {m["id"]: m["value"] for m in rows["overview"]["metrics"]}["tokens"] == 26 * 601
    assert time.monotonic() - began < usage_days.WAIT_S
    days.read = None  # reading any file again would fail
    assert dict(days.count()) == rows


def test_a_chat_not_written_to_in_those_days_is_not_opened(tmp_path):
    old = tmp_path / "old"
    old.write_text("x")
    os.utime(old, (time.time() - 40 * 86400,) * 2)
    assert UsageDays(lambda: listing(tmp_path), None).count() == []
