import ast
import asyncio
import select
import threading
from contextlib import aclosing
from pathlib import Path
from types import SimpleNamespace

import pytest

from fire_engine import store_watch
from fire_engine.store_watch import OpenFileChanges, file_changes, store_changes


def test_store_watch_follows_an_uncreated_directory_and_ignores_other_files(tmp_path):
    store = tmp_path / "profile" / "projects"

    async def check():
        async with asyncio.timeout(5):
            changes = store_changes(store, accept=lambda path: path.suffix == ".jsonl")
            try:
                assert await anext(changes) is None
                pending = asyncio.create_task(anext(changes))
                store.mkdir(parents=True)
                assert await pending is None  # a newly attached watcher needs a snapshot
                pending = asyncio.create_task(anext(changes))
                (store / "settings.json").write_text("{}")
                expected = store / "chat.jsonl"
                expected.write_text("{}\n")
                assert await pending == {expected}
            finally:
                await changes.aclose()

    asyncio.run(check())


@pytest.mark.skipif(not hasattr(select, "kqueue"), reason="the persistent file descriptor observer uses kqueue")
def test_kept_open_file_emits_each_write_without_waiting_for_close(tmp_path):
    journal = tmp_path / "state.db-wal"

    async def check():
        observed = asyncio.Queue()
        watch = OpenFileChanges(observed.put_nowait)
        try:
            with journal.open("wb", buffering=0) as writer:
                watch.follow({journal})
                for block in (b"first transaction", b"another transaction"):
                    writer.write(block)
                    assert await asyncio.wait_for(observed.get(), 2) == {journal}
        finally:
            watch.close()

    asyncio.run(check())


def test_file_changes_can_follow_atomic_saves_with_the_directory_watch_alone(tmp_path, monkeypatch):
    monkeypatch.setattr(store_watch, "select", SimpleNamespace())
    path = tmp_path / "current.txt"
    path.write_text("before")

    async def check():
        async with asyncio.timeout(5), aclosing(file_changes(path)) as changes:
            await anext(changes)
            replacement = path.with_suffix(".new")
            replacement.write_text("after")
            replacement.replace(path)
            await anext(changes)
            assert path.read_text() == "after"

    asyncio.run(check())


# ── Nothing waits for a watch ───────────────────────────────────────────────────────────────────────────────────


def test_a_watch_that_takes_forever_to_attach_holds_up_neither_the_snapshot_nor_the_program(tmp_path, monkeypatch):
    """100,000 folders on a slow disk: Linux looks into each of them before the first change can come."""
    go_on = threading.Event()
    monkeypatch.setattr(store_watch, "_walk", lambda folders, stop: go_on.wait(20))
    monkeypatch.setattr(store_watch, "ATTACH_S", 0.1)

    async def check():
        async with asyncio.timeout(5), aclosing(store_changes(tmp_path)) as changes:
            assert await anext(changes) is None  # the lists are read
            pending = asyncio.create_task(anext(changes))
            await asyncio.sleep(0.2)
            assert not pending.done()
            go_on.set()
            assert await pending is None  # attached: what changed meanwhile is read too
            pending = asyncio.create_task(anext(changes))
            (tmp_path / "chat.jsonl").write_text("{}")
            assert await pending == {tmp_path.resolve() / "chat.jsonl"}

    try:
        asyncio.run(check())
    finally:
        go_on.set()


def test_a_machine_out_of_file_watches_gives_the_snapshot_at_once_and_again_later(tmp_path, monkeypatch):
    async def none_left(*paths, **_):
        raise OSError("OS file watch limit reached")
        yield

    monkeypatch.setattr(store_watch, "awatch", none_left)
    monkeypatch.setattr(store_watch, "REPAIR_S", 0.3)

    async def check():
        async with aclosing(store_changes(tmp_path)) as changes:
            async with asyncio.timeout(0.25):
                assert await anext(changes) is None
            async with asyncio.timeout(5):
                assert await anext(changes) is None

    asyncio.run(check())


def test_only_the_named_folders_of_an_apps_home_are_watched_whole(tmp_path, monkeypatch):
    """An app's home can hold whole projects (Codex's worktrees, with everything they installed)."""
    (tmp_path / "worktrees" / "a1" / "node_modules" / "pkg").mkdir(parents=True)
    (tmp_path / "sessions" / "2026").mkdir(parents=True)
    home, attached = tmp_path.resolve(), []

    def noted(*paths, recursive, **options):
        attached.append((paths, recursive))
        return awatch(*paths, recursive=recursive, **options)

    awatch = store_watch.awatch
    monkeypatch.setattr(store_watch, "awatch", noted)

    async def check():
        async with asyncio.timeout(10), aclosing(store_changes(
                tmp_path, accept=lambda path: path.suffix == ".jsonl", inside=("sessions", "archived"))) as changes:
            assert await anext(changes) is None
            assert attached == [((home,), False), ((home / "sessions",), True)]
            pending = asyncio.create_task(anext(changes))
            (home / "worktrees" / "a1" / "node_modules" / "pkg" / "other.jsonl").write_text("{}")
            (home / "sessions" / "2026" / "chat.jsonl").write_text("{}")
            assert await pending == {home / "sessions" / "2026" / "chat.jsonl"}
            pending = asyncio.create_task(anext(changes))
            (home / "index.jsonl").write_text("{}")
            assert await pending == {home / "index.jsonl"}
            pending = asyncio.create_task(anext(changes))
            (home / "archived").mkdir()  # the app makes it the first time a chat is archived
            assert await pending is None
            assert attached[-1] == ((home / "archived", home / "sessions"), True)
            pending = asyncio.create_task(anext(changes))
            (home / "archived" / "old.jsonl").write_text("{}")
            assert await pending == {home / "archived" / "old.jsonl"}

    asyncio.run(check())


#: What each connection watches whole. An app's own home folder is never one of them; a new watch gets its row here.
WATCHED_WHOLE = {
    "claude-code": None,  # projects/ and the Claude app's own sessions
    "codex": "tuple(ROLLOUT_ROOTS)",
    "copilot": None,  # session-state/
    "gemini-cli": "('tmp',)",
    "hermes": "('profiles',)",
    "pi": None,  # its sessions folder
}


def test_every_connection_says_which_folders_of_its_app_it_watches():
    found = {}
    for bridge in (Path(__file__).parents[1] / "connections").glob("*/bridge.py"):
        for node in ast.walk(ast.parse(bridge.read_text())):
            if isinstance(node, ast.Call) and getattr(node.func, "id", "") == "store_changes":
                found[bridge.parent.name] = next((ast.unparse(k.value) for k in node.keywords if k.arg == "inside"), None)
    assert found == WATCHED_WHOLE
