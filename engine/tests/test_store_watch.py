import asyncio
import select
from contextlib import aclosing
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
