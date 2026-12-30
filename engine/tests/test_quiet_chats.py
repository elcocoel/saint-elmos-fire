"""A Claude Code chat that is open in Fire is still there after a quiet month (``connections/claude-code/quiet_chats.py``):
Claude Code deletes each conversation file nothing wrote to for 30 days, soon after it starts."""
from __future__ import annotations

import asyncio
import json
import os
from pathlib import Path
import plistlib
import re
import sys
import time

import pytest

import every_connection
from test_claude_app_open import bridge  # noqa: F401
from test_connected_updates import _Registry
from test_connections import FAKES, Homes, _chats, _earlier, _hosted, _log, _program, _until, root  # noqa: F401

sys.path.append(str(every_connection.folder("claude-code")))
import quiet_chats  # noqa: E402

DAY = quiet_chats.DAY
NOW = time.time_ns()


@pytest.fixture
def config(tmp_path, monkeypatch):
    """A config folder of its own, and no administrator."""
    monkeypatch.setenv("HOME", str(tmp_path / "home"))
    monkeypatch.setenv("USERPROFILE", str(tmp_path / "home"))
    monkeypatch.setattr(quiet_chats, "PROFILES", tmp_path / "profiles")
    (tmp_path / "config/projects/work").mkdir(parents=True)
    return tmp_path / "config"


def chat(config, name, days, folder="work"):
    path = config / "projects" / folder / f"{name}.jsonl"
    path.parent.mkdir(exist_ok=True)
    path.write_text(f"what was said in {name}\n")
    os.utime(path, ns=(NOW, NOW - int(days * DAY)))
    return path


def age(path):
    return (NOW - path.lstat().st_mtime_ns) / DAY


def keep(config, *names):
    quiet_chats.keep(config, config.parent / "managed/managed-settings.json", set(names), NOW)


def test_an_old_open_chat_is_dated_back_and_nothing_else_is_touched(config):
    old, recent, stranger = chat(config, "old", 29), chat(config, "recent", 19), chat(config, "stranger", 29)
    before = old.stat()
    keep(config, "old", "recent", "never-written")
    assert 15 <= age(old) < 20 and old.read_text() == "what was said in old\n"
    assert (old.stat().st_ino, old.stat().st_atime_ns) == (before.st_ino, before.st_atime_ns)
    assert age(recent) == 19 and age(stranger) == 29


def test_alone_in_its_folder_it_is_dated_15_days_ago(config):
    old = chat(config, "old", 40)
    keep(config, "old")
    assert age(old) == 15


def test_the_order_stays_and_the_newest_stays_the_newest(config):
    names = {"a": 45, "b": 33, "c": 33 - 1e-6, "d": 20.00001, "e": 19.99999, "f": 16, "stranger": 12}
    paths = [chat(config, name, days) for name, days in names.items()]
    keep(config, *(set(names) - {"stranger"}))
    ages = [age(path) for path in paths]
    assert ages == sorted(ages, reverse=True) and len(set(ages)) == len(ages)
    assert max(ages) < 20.001 and ages[-3:] == [pytest.approx(19.99999), 16, 12]


def test_the_newest_of_the_folder_stays_ahead_whoever_s_it_is(config):
    old, stranger = chat(config, "old", 40), chat(config, "stranger", 17)
    keep(config, "old")
    assert age(stranger) == 17 < age(old) < 17.001


def test_a_link_is_never_followed(config, tmp_path):
    away = tmp_path / "away"
    away.mkdir()
    for name in ("linked", "inside"):
        (away / f"{name}.jsonl").write_text("theirs")
        os.utime(away / f"{name}.jsonl", ns=(NOW, NOW - 40 * DAY))
    (config / "projects/work/linked.jsonl").symlink_to(away / "linked.jsonl")
    (config / "projects/elsewhere").symlink_to(away)
    link = (config / "projects/work/linked.jsonl").lstat().st_mtime_ns
    keep(config, "linked", "inside")
    assert [age(away / f"{name}.jsonl") for name in ("linked", "inside")] == [40, 40]
    assert (config / "projects/work/linked.jsonl").lstat().st_mtime_ns == link


def test_dating_works_where_a_link_can_t_be_told_apart(config, monkeypatch):
    """Windows' os.utime takes no follow_symlinks=False."""
    real = os.utime

    def windows(path, *, ns, follow_symlinks=True):
        if not follow_symlinks:
            raise NotImplementedError("utime: follow_symlinks unavailable on this platform")
        real(path, ns=ns)

    old = chat(config, "old", 40)
    monkeypatch.setattr(os, "utime", windows)
    monkeypatch.setattr(os, "supports_follow_symlinks", set())
    keep(config, "old")
    assert age(old) == 15


@pytest.mark.parametrize("place", ["config/settings.json", "config/settings.local.json", "config/remote-settings.json",
                                   "managed/managed-settings.json", "managed/managed-settings.d/10-ours.json"])
@pytest.mark.parametrize("words", ['{"cleanupPeriodDays": 30}', '{"cleanupPeriodDays": 0}', '{"settings": {"cleanupPeriodDays": 365}}',
                                   '{"policyHelper": {"path": "/x"}}', "{not json", "[]"])
def test_a_period_somebody_set_or_that_can_t_be_read_leaves_all_alone(config, place, words):
    old = chat(config, "old", 40)
    path = config.parent / place
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(words)
    if words == "[]" or words == "{not json":
        with pytest.raises(ValueError):
            keep(config, "old")
    else:
        keep(config, "old")
    assert age(old) == 40
    path.write_text('\ufeff{"model": "opus"}')
    keep(config, "old")
    assert age(old) == 15, "other settings don't matter"


def _as(monkeypatch, system):
    monkeypatch.setattr(quiet_chats, "for_system", lambda **cells: cells[system])


@pytest.mark.parametrize("nested", [False, True])
def test_a_mac_profile_that_sets_it_counts(config, monkeypatch, nested):
    _as(monkeypatch, "mac")
    old = chat(config, "old", 40)
    profile = config.parent / "profiles/com.anthropic.claudecode.plist"
    profile.parent.mkdir()
    said = {"cleanupPeriodDays": 20}
    profile.write_bytes(plistlib.dumps({"Settings": said} if nested else said, fmt=plistlib.FMT_BINARY))
    keep(config, "old")
    assert age(old) == 40
    profile.write_bytes(b"bplist00 cut off")
    with pytest.raises(Exception):  # noqa: B017 - whatever the reader says of it
        keep(config, "old")
    assert age(old) == 40


@pytest.mark.parametrize("hive", ["HKLM", "HKCU"])
def test_a_windows_policy_that_sets_it_counts(config, monkeypatch, hive):
    _as(monkeypatch, "windows")
    old = chat(config, "old", 40)
    at = (hive, r"SOFTWARE\Policies\ClaudeCode")
    monkeypatch.setitem(sys.modules, "winreg", _Registry({at: {"Settings": '{"cleanupPeriodDays": 20}'}}))
    keep(config, "old")
    assert age(old) == 40
    monkeypatch.setitem(sys.modules, "winreg", _Registry())
    keep(config, "old")
    assert age(old) == 15


def test_the_usual_folder_s_settings_count_when_it_holds_the_same_conversations(config, tmp_path):
    old = chat(config, "old", 40)
    usual = tmp_path / "home/.claude"
    usual.mkdir(parents=True)
    (usual / "settings.json").write_text('{"cleanupPeriodDays": 365}')
    (usual / "projects").symlink_to(config / "projects")
    keep(config, "old")
    assert age(old) == 40
    (usual / "projects").unlink()
    keep(config, "old")
    assert age(old) == 15


def test_usage_counts_the_same_after_a_file_is_dated(config):
    from test_usage_days import counting, written

    written("claude-code", config)
    path = chat(config, "old", 40)
    path.write_text(json.dumps({"type": "assistant", "timestamp": "2020-01-01T10:00:00Z", "message": {
        "id": "x", "role": "assistant", "model": "opus", "usage": {"input_tokens": 4, "output_tokens": 3}}}) + "\n")
    os.utime(path, ns=(NOW, NOW - 40 * DAY))
    before = counting("claude-code", config).count()
    keep(config, "old")
    assert age(path) == 15 and counting("claude-code", config).count() == before


def test_a_chat_starts_whatever_goes_wrong_and_the_dates_wait_a_day(bridge, monkeypatch):
    from saint_elmo_kit.host import Host

    asked, connected = [], []

    class Client:
        def __init__(self, options):
            pass

        async def connect(self):
            connected.append(len(asked))
            raise OSError("no Claude Code here")

        async def disconnect(self):
            pass

    def broken(config, managed, sessions):
        asked.append(sessions)
        raise RuntimeError("the disk is gone")

    monkeypatch.setattr(bridge, "ClaudeSDKClient", Client)
    monkeypatch.setattr(bridge.quiet_chats, "keep", broken)

    async def run():
        home = bridge.ClaudeCodeHome(Host(token="t", server_info={}), "claude-code", Path("/tmp"), None, "")
        chats = {name: bridge.Chat(name, name, Path("/tmp"), name, {}, closed=name == "closed") for name in ("open", "closed")}
        home.chats = {one.chat: one for one in chats.values()}

        async def start():
            with pytest.raises(OSError):
                await home.ensure_client(chats["open"])
        await start()
        await start()
        assert connected == [1, 1] and asked == [{"open"}], "once a day, the open ones only"
        home.dated_at -= 25 * 3600
        await start()
        assert connected == [1, 1, 2]
    asyncio.run(asyncio.wait_for(run(), 30))


def _sweeping(root):
    """The made-up Claude Code, deleting as the real one does when a session starts."""
    program = _program(root, "claude", "fake_claude.py")
    Path(program).write_text(f"""#!{sys.executable}
import os, pathlib, runpy, sys, time
if "--version" not in sys.argv:
    for path in pathlib.Path(os.environ["CLAUDE_CONFIG_DIR"], "projects").glob("*/*.jsonl"):
        if path.lstat().st_mtime < time.time() - 30 * 86400:
            path.unlink()
sys.argv[0] = {str(FAKES / "fake_claude.py")!r}
runpy.run_path(sys.argv[0], run_name="__main__")
""")
    return program


def test_after_a_quiet_month_fire_opens_with_its_chats_as_they_were_and_goes_on_in_one(root):
    from fire_engine.heard import HeardMarks
    from fire_engine.homes.chat import HomesChat

    _earlier(root, "claude-code", _sweeping(root), CLAUDE_CONFIG_DIR=str(root / ".claude"), FAKE_CLAUDE_TRANSCRIPTS="1")
    work = root.resolve() / "work"
    work.mkdir()
    folder = root / ".claude/projects" / re.sub(r"[^A-Za-z0-9]", "-", str(work))
    folder.mkdir(parents=True)
    # name: its file's age in days, closed, and whether Fire's list says when it was last used (older versions' didn't)
    chats = {"month": (40, False, True), "unsaid": (35, False, False), "weeks": (18, False, True), "closed": (40, True, True)}
    ids = {name: f"0f6f2f43-55b4-4c4f-8a4b-6f0c5f1b9d2{n}" for n, name in enumerate([*chats, "terminal", "app"])}
    now, used, rows = time.time(), {}, []
    for name, days in {**{name: about[0] for name, about in chats.items()}, "terminal": 40, "app": 12}.items():
        path = folder / f"{ids[name]}.jsonl"
        entrypoint = "sdk-py" if name in chats else "cli"
        path.write_text("".join(json.dumps({
            "type": kind, "uuid": f"{name}-{kind}", "timestamp": "2026-10-01T10:00:00Z", "entrypoint": entrypoint, "cwd": str(work),
            "sessionId": ids[name], "message": {"role": kind, "content": [{"type": "text", "text": f"{kind} said in {name}"}],
                                                **({"stop_reason": "end_turn"} if kind == "assistant" else {})}}) + "\n"
            for kind in ("user", "assistant")))
        os.utime(path, (now, now - days * 86400))
        if name in chats:
            _, closed, known = chats[name]
            used[name] = int(path.stat().st_mtime * 1000)
            rows.append({"sid": name, "title": name, "folder": str(work), "cliSession": ids[name], "hasHistory": True, "closed": closed,
                         "settings": {}, "createdAt": "2026-10-01T10:00:00.000Z", **({"lastActive": used[name]} if known else {})})
    (root / "state/claude-code/hosted.json").write_text(json.dumps(rows))

    async def then(homes, marks):
        terminal = f"claude-code~{ids['app']}"
        await _until(lambda: terminal in _chats(homes, "claude-code"), 20, "the terminal's recent chat")
        tree = marks.annotate(homes.tree("claude-code"), "claude-code")
        shown = {row["sessionId"].partition("~")[2]: row for p in tree["projects"] for w in p["workspaces"] for row in w["chats"]}
        assert ids["terminal"] not in shown, "a quiet chat of the terminal went, as Claude Code has it"
        mine = {name: shown[name] for name in ("month", "unsaid", "weeks")}
        assert {name: row["lastActiveAt"] for name, row in mine.items()} == {name: used[name] for name in mine}
        assert [row["unheard"] for row in mine.values()] == [False] * 3
        assert sorted(mine, key=lambda name: -mine[name]["lastActiveAt"]) == ["weeks", "unsaid", "month"]
        talk = HomesChat(object(), homes)
        assert "assistant said in month" in json.dumps(await talk.history("claude-code~month", 0))
        assert (await talk.send("claude-code~month", "and on")).ok
        async with asyncio.timeout(20):
            while "ok: and on" not in json.dumps(await talk.history("claude-code~month", 0)):
                await asyncio.sleep(0.1)

    async def opened():
        homes, marks = Homes(root, root / "engine-state", tick_s=0.2), HeardMarks(root / "heard")
        marks._since = 0
        marks.voice_opened()
        homes.summary_listeners.add(marks.home_changed)
        await homes.start()
        try:
            await _until(lambda: homes.connected("claude-code"), 60, "connected")
            await then(homes, marks)
        finally:
            await homes.close()

    asyncio.run(asyncio.wait_for(opened(), 120))
    left = {name for name, ident in ids.items() if (folder / f"{ident}.jsonl").exists()}
    assert left == {"month", "unsaid", "weeks", "app"}, "a closed one and a terminal's go as before"
    assert any(f"--resume={ids['month']}" in m["argv"] for m in _log(root / "calls.jsonl") if "argv" in m)
    kept = {row["sid"]: row["lastActive"] for row in _hosted(root)}
    assert [kept[name] for name in ("unsaid", "weeks", "closed")] == [used[name] for name in ("unsaid", "weeks", "closed")]
