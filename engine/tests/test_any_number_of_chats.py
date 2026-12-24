"""However many chats somebody has, an app connects and takes a new chat at once, and shows the newest first. Checked for every
app Fire connects, found by ``every_connection.py``, so a new connection is checked without a line here:

- with 100,000 old chats, and with a list that never ends where the app hands its list over in pages;
- with a list that never answers.

In each: connected, and a new chat, without waiting for the list; the newest chats on screen first; no more memory than with a
few hundred chats; and an old chat is still found by its words, further down, and when it is opened.

An app that answers with its list is played by its stand-in, which makes the list up (``fake_apps/many_chats.py``). An app whose
chats Fire reads from its own files gets them in a scratch home (``FILES`` below), and a disk that hangs for the third.

``ANY_NUMBER_REPORT=<file>`` writes down what was measured, one JSON line a run.
"""
from __future__ import annotations

import asyncio
import json
import os
import sqlite3
import subprocess
import sys
import time
import uuid
from contextlib import closing
from pathlib import Path

import pytest

import every_connection
from fire_engine.connections import Library
from fire_engine.homes.chat import HomesChat
from fire_engine.homes.layers import Layers
from fire_engine.homes.supervisor import Homes
from test_acp_bridge import _new_chat
from test_connections import _chats, _shipped, _until, _with_env, root  # noqa: F401 - root is a fixture

HERE = Path(__file__).resolve().parent
sys.path.append(str(HERE / "fake_apps"))
import many_chats  # noqa: E402

MANY, FEW = 100_000, 300
#: The user has waited long enough by then, on a busy computer too.
SOON = 15
#: What a bridge may take more with MANY chats than with FEW, and how many of them it and the engine may hold.
MORE_MB, HELD = 40, 450


# ── the apps whose chats are files ───────────────────────────────────────────
# ``numbers``: which of the made-up chats. A helper among them (``many_chats.helper``) is kept as the app keeps its own.

#: The chat the made-up helpers work for.
def _parent() -> int:
    return many_chats.helpers() + 1


def _claude(home: Path, work: Path, numbers) -> Path:
    folder = home / "home" / ".claude" / "projects" / "-work"
    folder.mkdir(parents=True, exist_ok=True)
    for n in numbers:
        path, more = folder / f"{uuid.UUID(int=n + 1)}.jsonl", {}
        if many_chats.helper(n):
            path, more = folder / str(uuid.UUID(int=_parent() + 1)) / "subagents" / f"agent-{n:017x}.jsonl", {"isSidechain": True}
            path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps({"type": "user", "entrypoint": "cli", "cwd": str(work), "sessionId": path.stem, "uuid": f"u{n}", **more,
                                    "timestamp": many_chats.stamp(n), "message": {"role": "user", "content": many_chats.begins(n)}}) + "\n")
        os.utime(path, (many_chats.used(n),) * 2)
    return folder


def _gemini(home: Path, work: Path, numbers) -> Path:
    config = home / "home" / ".gemini"
    chats = config / "tmp" / "work" / "chats"
    chats.mkdir(parents=True, exist_ok=True)
    (chats.parent / ".project_root").write_text(str(work.resolve()))
    (config / "projects.json").write_text(json.dumps({"projects": {str(work.resolve()): "work"}}))
    for n in numbers:
        ident, at = f"{n:08x}-0000-4000-8000-000000000000", many_chats.stamp(n)
        path, kind = chats / f"session-{at[:16].replace(':', '-')}-{ident[:8]}.jsonl", "main"
        if many_chats.helper(n):  # in its chat's folder; every other one beside the chats, where the word alone tells it
            path, kind = path if n % 2 else chats / f"{_parent():08x}-0000-4000-8000-000000000000" / f"{ident}.jsonl", "subagent"
            path.parent.mkdir(exist_ok=True)
        path.write_text(json.dumps({"sessionId": ident, "projectHash": "hash", "kind": kind, "startTime": at, "lastUpdated": at}) + "\n" +
                        json.dumps({"id": f"u{n}", "timestamp": at, "type": "user", "content": [{"text": many_chats.begins(n)}]}) + "\n")
        os.utime(path, (many_chats.used(n),) * 2)
    return config / "tmp"


def _pi(home: Path, work: Path, numbers) -> Path:
    folder = home / "home" / ".pi" / "agent" / "sessions" / "work"
    folder.mkdir(parents=True, exist_ok=True)
    for n in numbers:
        ident, at = many_chats.ident(n), many_chats.stamp(n)
        path = folder / f"{at[:19].replace(':', '-')}_{ident}.jsonl"
        if many_chats.helper(n):  # in its session's folder, wherever that is
            own = f"2026-12-23T10-00-00-000Z_{uuid.UUID(int=_parent() + 1)}"
            path = (folder if n % 2 else folder.parent) / own / path.name
            path.parent.mkdir(exist_ok=True)
        path.write_text(json.dumps({"type": "session", "id": ident, "version": 3, "cwd": str(work), "timestamp": at}) + "\n" +
                        json.dumps({"type": "message", "id": f"u{n}", "timestamp": at,
                                    "message": {"role": "user", "content": many_chats.begins(n)}}) + "\n")
        os.utime(path, (many_chats.used(n),) * 2)
    return folder.parent


def _hermes(home: Path, work: Path, numbers) -> Path:
    folder = home / "home" / "hermes"
    os.environ.setdefault("HERMES_HOME", str(folder))  # its stand-in's module asks for one
    from made_up_gateway import COLUMNS

    folder.mkdir(parents=True, exist_ok=True)
    with closing(sqlite3.connect(folder / "state.db")) as db, db:
        db.execute("PRAGMA journal_mode=WAL")
        db.execute(f"CREATE TABLE IF NOT EXISTS sessions ({COLUMNS})")
        # Hermes marks a helper in three ways: begun from another session, delegated, or a tool's own.
        ways = [("cli", many_chats.ident(_parent()), None), ("cli", None, '{"_delegate_from": "x"}'), ("tool", None, None)]
        db.executemany("INSERT INTO sessions (id, title, cwd, message_count, started_at, last_activity_at, source, parent_session_id, model_config) "
                       "VALUES (?, ?, ?, 2, ?, ?, ?, ?, ?)",
                       ((many_chats.ident(n), many_chats.title(n), str(work), many_chats.used(n), many_chats.used(n),
                         *(ways[n % 3] if many_chats.helper(n) else ("cli", None, None))) for n in numbers))
        if many_chats.helpers():
            db.execute("CREATE TABLE IF NOT EXISTS messages (id INTEGER PRIMARY KEY, session_id TEXT, role TEXT, content TEXT, timestamp REAL)")
            db.executemany("INSERT INTO messages (session_id, role, content) VALUES (?, 'user', ?)",
                           ((many_chats.ident(n), many_chats.begins(n)) for n in numbers))
    return folder


FILES = {"claude-code": _claude, "gemini": _gemini, "pi": _pi, "hermes": _hermes}


# ── one run ──────────────────────────────────────────────────────────────────


def _memory(pid: int) -> int:
    """What a process and its own children hold, in MB: the bridge, without the stand-in it started."""
    out = subprocess.run(["ps", "-o", "rss=", "-p", str(pid)], capture_output=True, text=True).stdout.strip()
    return int(out or 0) // 1024


def _old(homes: Homes, app: str, held: bool = False) -> list[int]:
    """The made-up chats in the panel, by their numbers, in its order; or all the engine holds."""
    tree = homes.tree(app) or {"projects": []}
    titles = [str(s.get("title") or "") for s in homes.connected(app).link.sessions.values()] if held else \
        [c["title"] for p in tree["projects"] for w in p["workspaces"] for c in w["chats"]]
    return [int(title[7:16]) for title in titles if title.startswith("Oldchat")]


async def _play(root: Path, app: str, listed: str, look) -> dict:  # noqa: F811
    """Connect ``app`` with this list of old chats, begin a new one, and measure."""
    home, work = root / "app", root / "work"
    work.mkdir()
    program, env = every_connection.install(app, home, work)
    folder = FILES[app](home, work, range(FEW if listed == "silent" else int(listed))) if app in FILES else None
    env = {**env, "FIRE_MANY_CHATS": listed} if folder is None else env
    if folder is not None and listed == "silent":
        env = {**env, "FIRE_HANGING_FOLDER": str(folder), "PYTHONPATH": str(HERE / "fake_apps" / "hanging_disk")}
    library = Library(root, shipped=_shipped(app, str(program)))
    assert library.connect(app)[0] == 200
    _with_env(root, app, **env)
    homes, out, peak = Homes(root, root / "engine-state", tick_s=0.05, library=library), {"app": app, "chats": listed}, [0]
    began = time.monotonic()

    async def watch():
        while True:
            if (running := homes.homes.get(app)) is not None and (pid := running.bridge_pid()):
                peak[0] = max(peak[0], await asyncio.to_thread(_memory, pid))
            await asyncio.sleep(0.1)

    watching = asyncio.create_task(watch())
    await homes.start()
    try:
        await _until(lambda: homes.connected(app), LIMIT, f"{app} connected")
        out["connected_s"] = round(time.monotonic() - began, 2)
        chat = await _new_chat(homes, app, work)
        out["new_chat_s"] = round(time.monotonic() - began, 2)
        assert chat in _chats(homes, app), "the new chat is in the list"
        out["chat"] = chat
        await look(homes, out, began)
        out["held"] = len(homes.connected(app).link.sessions)
        out["bridge_mb"] = peak[0]
        return out
    finally:
        watching.cancel()
        await homes.close()


LIMIT = 60


def _run(root, app, listed, look):  # noqa: F811
    out = asyncio.run(asyncio.wait_for(_play(root, app, listed, look), 600))
    if report := os.environ.get("ANY_NUMBER_REPORT"):
        with open(report, "a", encoding="utf-8") as file:
            file.write(json.dumps(out) + "\n")
    return out


async def _shown(homes, app, out, began):
    first = await _until(lambda: _old(homes, app), LIMIT, f"{app}'s old chats. A new app needs a made-up list: its stand-in answers with "
                                                          "fake_apps/many_chats.py's, or FILES here writes its files")
    out["first_shown_s"], out["first"] = round(time.monotonic() - began, 2), first[:3]
    await _until(lambda: len(_old(homes, app)) >= 190, LIMIT, f"the panel's worth of {app}'s chats")
    out["panel_full_s"] = round(time.monotonic() - began, 2)


def _playable(app):
    if not_played := every_connection.features(app)["messageBox"].get("notPlayed"):
        pytest.skip(f"{app}: {not_played}")


@pytest.fixture(scope="module")
def few(tmp_path_factory):
    return {}


@pytest.mark.parametrize("app", every_connection.apps())
@pytest.mark.parametrize("listed", [str(FEW), str(MANY), "endless"])
def test_any_number_of_chats(root, app, listed, few, monkeypatch):  # noqa: F811
    monkeypatch.setenv("FIRE_ACP_TRY", "all")
    _playable(app)
    if listed == "endless" and app in FILES:
        pytest.skip("its chats are files: there are as many as there are")

    async def look(homes, out, began):
        await _shown(homes, app, out, began)
        await asyncio.sleep(1)
        told = []
        homes.tree_listeners.add(lambda *change: told.append(change))
        await asyncio.sleep(1)
        assert not told, "the newest are in: nothing goes on reading, and the page isn't sent the same list again"
        panel = [n for n in _old(homes, app)]
        assert panel[:100] == sorted(panel)[:100] == list(range(100)), "the newest first"
        out["settled_held"] = len(homes.connected(app).link.sessions)
        if listed == str(FEW):
            return
        assert out["settled_held"] <= HELD, "what is held doesn't grow with the list"
        layers, old = Layers(homes), max(_old(homes, app, held=True))
        at = time.monotonic()
        for _ in range(4):
            await layers.look_further(app)
        deeper = await _until(lambda: max(_old(homes, app)) > old and max(_old(homes, app)), 10, "older ones, further down")
        out["further_s"], at = round(time.monotonic() - at, 2), time.monotonic()
        assert deeper < 1000
        await layers.look_further(app, many_chats.title(5000)[:16])
        await _until(lambda: 5000 in _old(homes, app), LIMIT, "one found by its words")
        out["found_s"], at = round(time.monotonic() - at, 2), time.monotonic()
        link = homes.connected(app).link
        like = next(r for r, s in link.sessions.items() if str(s.get("title")).startswith("Oldchat000005000"))
        opened = {"claude-code": str(uuid.UUID(int=7001)), "gemini": f"{7000:08x}"}.get(app, f"{7000:09d}")
        mark = {"claude-code": str(uuid.UUID(int=5001)), "gemini": f"{5000:08x}"}.get(app, f"{5000:09d}")
        assert await layers.reach(f"{app}~{like.replace(mark, opened).removeprefix('ahp-session:/')}")
        assert 7000 in _old(homes, app), "one that is opened, from its address alone"
        out["opened_s"] = round(time.monotonic() - at, 2)

    out = _run(root, app, listed, look)
    assert out["new_chat_s"] < SOON
    if listed == str(FEW):
        few[app] = out["bridge_mb"]
    elif app in few:
        assert out["bridge_mb"] <= few[app] + MORE_MB, f"{out['bridge_mb']} MB, and {few[app]} MB with {FEW} chats"


@pytest.mark.parametrize("app", every_connection.apps())
def test_a_list_that_never_answers_takes_nothing_down(root, app, monkeypatch):  # noqa: F811
    monkeypatch.setenv("FIRE_ACP_TRY", "all")
    _playable(app)

    async def look(homes, out, _began):
        for _ in range(3):
            await asyncio.sleep(1)
            assert homes.connected(app), "it stays connected"
        link = homes.connected(app).link
        [chat] = [chat for chat in _chats(homes, app) if chat == out["chat"]]
        at = time.monotonic()
        assert (await HomesChat(object(), homes).send(chat, "WAVE2_A_COMMAND_OUTPUT")).ok
        out["sent_s"] = round(time.monotonic() - at, 2)
        assert homes.connected(app).link is link, "on the same connection"

    out = _run(root, app, "silent", look)
    assert out["new_chat_s"] < SOON and out["sent_s"] < 5


def test_the_chat_codex_was_connected_from_is_found_beside_the_rest(root):  # noqa: F811
    """Its file is looked for among all of Codex's: that is not waited for either."""
    asked, work = str(uuid.UUID(int=77)), root / "work"
    work.mkdir()
    program, env = every_connection.install("codex", root / "app", work)
    day = Path(env["CODEX_HOME"]) / "sessions" / "2026" / "12" / "01"
    day.mkdir(parents=True, exist_ok=True)
    (day / f"rollout-2026-12-01T10-00-00-{asked}.jsonl").write_text(json.dumps({"type": "session_meta", "payload": {"id": asked, "cwd": str(work)}}) + "\n")
    library = Library(root, shipped=_shipped("codex", str(program)))
    assert library.connect("codex")[0] == 200
    _with_env(root, "codex", **env)
    entry = root / "homes" / "codex.json"
    entry.write_text(json.dumps({**json.loads(entry.read_text()), "setup": {"chat": asked}}))

    async def run():
        homes = Homes(root, root / "engine-state", tick_s=0.05, library=library)
        await homes.start()
        try:
            await _until(lambda: homes.connected("codex"), 30, "codex connected")
            await _until(lambda: homes.homes["codex"].setup_session == f"ahp-session:/{asked}", 10, "the chat it was connected from")
        finally:
            await homes.close()

    asyncio.run(asyncio.wait_for(run(), 60))
