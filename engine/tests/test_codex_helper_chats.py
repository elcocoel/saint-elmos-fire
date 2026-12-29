"""Codex's own helpers (guardian reviews, reviews, memory runs) and Orca's naming and dictation runs are no rows of the list: not at
first, not a thousand of them ahead of the user's chats, and not as one starts. An agent a chat started has its row under that chat,
whichever of the two is read first, and none when that chat isn't in the list. The made-up
Codex says as little as the real one: who began a thread is only in the thread's own file, and in Codex's table of threads."""
from __future__ import annotations

import asyncio
import contextlib
import json
import sqlite3
import uuid
from pathlib import Path

import pytest

from fire_engine.connections import Library
from fire_engine.homes.layers import Layers
from fire_engine.homes.supervisor import Homes
from saint_elmo_kit.helper_chats import OPENINGS
from test_connections import _program, _shipped, _until, _with_env, root  # noqa: F401 - root is a fixture

NOW = 1_790_000_000


def spawned(parent, key="subAgent"):
    return {key: {"thread_spawn": {"parent_thread_id": parent, "depth": 1, "agent_nickname": "Tests"}}}


SPAWN = spawned(str(uuid.UUID(int=1)))


class Threads:
    """The made-up Codex's threads, and the files the bridge reads and watches."""

    def __init__(self, root):  # noqa: F811
        self.file, self.folder, self.rows = root / "threads.json", root / ".codex" / "sessions" / "2026" / "12" / "23", []
        self.folder.mkdir(parents=True)

    def begin(self, title, *, at=0, source="vscode", said=None, mine=2, **more):
        """``source``: what the app's list says; ``said``: what the thread's own first line says."""
        ident = str(uuid.UUID(int=len(self.rows) + 1))
        path = self.folder / f"rollout-2026-12-23T10-00-00-{ident}.jsonl"
        items = [{"type": "userMessage", "id": f"u{n}", "content": []} for n in range(mine)] + [{"type": "agentMessage", "id": "a", "text": "Done."}]
        self.rows.append({"id": ident, "name": None, "preview": title, "cwd": str(path.parents[5]), "createdAt": NOW + at, "updatedAt": NOW + at,
                          "source": source, "threadSource": None, "path": str(path), "turns": [{"id": "t", "status": "completed", "items": items}], **more})
        self.save()
        path.write_text(json.dumps({"type": "session_meta", "payload": {"id": ident, "cwd": str(path.parents[5]), **(said or {"source": "vscode"})}}) + "\n")
        return ident

    def compress(self, ident, thread_source=None):
        """As Codex does it a week after a thread's last use. ``thread_source``: what its table of threads keeps of the first line."""
        path = next(Path(row["path"]) for row in self.rows if row["id"] == ident)
        path.unlink()
        Path(f"{path}.zst").write_bytes(b"\x28\xb5\x2f\xfd")
        with contextlib.closing(sqlite3.connect(self.folder.parents[3] / "state_5.sqlite")) as table, table:
            table.execute("CREATE TABLE IF NOT EXISTS threads (id TEXT PRIMARY KEY, thread_source TEXT)")
            table.execute("INSERT INTO threads VALUES (?, ?)", (ident, thread_source))

    def save(self):
        self.rows.sort(key=lambda row: -row["updatedAt"])
        self.file.write_text(json.dumps(self.rows))


def _rows(homes, part="projects"):
    return [c for p in (homes.tree("codex") or {}).get(part, []) for w in p["workspaces"] for c in w["chats"]]


def _titles(homes, part="projects"):
    """The rows; one under a chat with that chat's title before it."""
    names = {c["sessionId"]: c["title"] for c in _rows(homes)}
    return [(names.get(c["under"], "?") + " > " if part == "projects" and c.get("under") else "") + c["title"] for c in _rows(homes, part)]


def test_codex_lists_the_users_chats_and_none_of_its_helpers(root):  # noqa: F811
    threads = Threads(root)
    threads.begin("Plan the tour")
    threads.begin("A script run", source="exec", said={"source": "exec"})
    threads.begin("Somebody else's program", source="unknown", said={"source": {"custom": "tool"}})
    threads.begin("A subagent the user went on with", source=SPAWN, said={"source": {"subagent": "review"}, "thread_source": "user"})
    threads.begin(OPENINGS[0] + " And then we went on.", source="exec")
    mine = {row["preview"] for row in threads.rows}
    # The agents a chat started: read before their chat, one of an agent, one whose chat isn't here, and a review that names a chat.
    tests = threads.begin("Run the tests", at=1500, source=SPAWN, agentNickname="Tests", said={"source": spawned(str(uuid.UUID(int=1)), "subagent"), "thread_source": "subagent"})
    threads.begin("Fix one test", at=1501, source=spawned(tests), said={"source": spawned(tests, "subagent")})
    threads.begin("Of a chat that is gone", at=1502, source=spawned("gone"), said={"source": spawned("gone", "subagent")})
    threads.begin("Review the tour", source={"subAgent": "review"}, parentThreadId=str(uuid.UUID(int=1)), said={"source": {"subagent": "review"}, "thread_source": "subagent"})
    under = {"Plan the tour > Run the tests", "Run the tests > Fix one test"}
    threads.begin("Consolidate", said={"source": "vscode", "thread_source": "memory_consolidation"})
    naming = threads.begin(OPENINGS[0] + "\n\nReply with a title.", source="exec", mine=1)
    threads.begin(OPENINGS[1] + " um so", source="exec", mine=1)
    for n in range(1000):
        threads.begin(f"Guardian review {n}", at=n + 1, source={"subAgent": {"other": "guardian"}}, said={"source": {"subagent": {"other": "guardian"}}})
    library = Library(root, shipped=_shipped("codex", _program(root, "codex", "fake_codex.py")))
    assert library.connect("codex")[0] == 200
    _with_env(root, "codex", HOME=str(root), FAKE_CODEX_THREADS=str(threads.file))
    homes, seen = Homes(root, root / "engine-state", tick_s=0.05), set()
    homes.tree_listeners.add(lambda *_: seen.update(_titles(homes)))
    short = lambda titles: {title[:40] for title in titles}  # noqa: E731

    async def run():
        await homes.start()
        try:
            await _until(lambda: homes.connected("codex") and len(_titles(homes)) == len(mine | under), 30, "the user's chats, past a thousand helpers, and each agent under its chat, read long after it")
            assert short(_titles(homes)) == short(mine | under)
            await _until(lambda: set(_titles(homes, "helpers")) == {"Run the tests", "Fix one test", "Of a chat that is gone", "Review the tour"}, 10,
                         "all that are here, in their own places")
            link = homes.connected("codex").link

            def work_of():
                parent = next(s for s in link.sessions.values() if s["title"] == "Plan the tour")
                return [w for w in (parent["_meta"].get("saint-elmo/childWork") or {}).values() if w.get("title") == "Tests" and "chat" in w]
            [work, *_] = await _until(work_of, 10, "and still under its chat")
            assert work["chat"] in link.sessions
            assert Layers(homes).is_helper("codex~" + work["chat"].removeprefix("ahp-session:/"))
            # While Fire looks on: a helper of each kind starts, and a chat of the user after them.
            threads.begin("Guardian review, live", at=5000, said={"source": "vscode", "thread_source": "guardian_review"})
            threads.begin("Look at the change", at=5001, source=SPAWN, said={"source": spawned(str(uuid.UUID(int=1)), "subagent"), "thread_source": "subagent"})
            later = str(uuid.UUID(int=len(threads.rows) + 2))
            threads.begin("Ahead of its chat", at=5001, source=spawned(later), said={"source": spawned(later, "subagent")})
            threads.begin("A new chat", at=5002)
            await _until(lambda: "A new chat" in _titles(homes), 20, "a chat that starts")
            await asyncio.sleep(1)
            seen.update(_titles(homes))
            live = {"A new chat", "Plan the tour > Look at the change", "A new chat > Ahead of its chat"}
            assert short(seen) == short(mine | under | live), "no helper was ever a row of its own"
            # Somebody goes on with a naming run: it is a chat then.
            run_ = next(row for row in threads.rows if row["id"] == naming)
            run_["turns"][0]["items"].append({"type": "userMessage", "id": "more", "content": []})
            run_["updatedAt"] = NOW + 6000
            threads.save()
            with open(run_["path"], "a", encoding="utf-8") as file:
                file.write("{}\n")
            await _until(lambda: len(_titles(homes)) == len(mine | under | live) + 1, 20, "a run somebody went on with")
        finally:
            await homes.close()

    asyncio.run(asyncio.wait_for(run(), 120))


def test_the_users_chats_wait_for_no_batch_of_helpers(root):  # noqa: F811
    """Codex lists the newest first, a hundred at a time, its helpers among them. On a slow machine only the new chat showed,
    and the older ones came after ten batches of guardian reviews."""
    threads = Threads(root)
    mine = {"Plan the tour", "Write to the landlord", "Help me name my new boat"}
    threads.begin("Plan the tour")
    threads.begin("Write to the landlord", at=1, source="cli")
    for n in range(1000):
        threads.begin(f"Guardian review {n}", at=n + 2, source={"subAgent": {"other": "guardian"}}, said={"source": {"subagent": {"other": "guardian"}}})
    threads.begin("Help me name my new boat", at=5000)
    library = Library(root, shipped=_shipped("codex", _program(root, "codex", "fake_codex.py")))
    assert library.connect("codex")[0] == 200
    _with_env(root, "codex", HOME=str(root), FAKE_CODEX_THREADS=str(threads.file), FAKE_CODEX_ONE_BATCH="1")
    homes = Homes(root, root / "engine-state", tick_s=0.05)

    async def run():
        await homes.start()
        try:
            await _until(lambda: "Help me name my new boat" in _titles(homes), 30, "the newest chat")
            await _until(lambda: set(_titles(homes)) == mine, 5, "the older ones, with the second batch of helpers still on its way")
        finally:
            await homes.close()

    asyncio.run(asyncio.wait_for(run(), 60))


@pytest.mark.parametrize("trouble, walks", [("FAKE_CODEX_LONG_WALK", 1), ("FAKE_CODEX_NO_TABLE", None)])
def test_a_history_too_long_to_walk_is_read_from_codex_s_table(root, trouble, walks):  # noqa: F811
    """Codex walks every file it has for each hundred threads it looks at: a long history took longer than the list waits, over
    and over. And where its table can't be read, the files say it as before."""
    threads, log = Threads(root), root / "codex.log"
    threads.begin("Plan the tour")
    threads.begin("Run the tests", at=1, source=SPAWN, said={"source": spawned(str(uuid.UUID(int=1)), "subagent"), "thread_source": "subagent"})
    library = Library(root, shipped=_shipped("codex", _program(root, "codex", "fake_codex.py")))
    assert library.connect("codex")[0] == 200
    _with_env(root, "codex", HOME=str(root), FAKE_CODEX_THREADS=str(threads.file), FAKE_LOG=str(log), **{trouble: "1"})
    homes = Homes(root, root / "engine-state", tick_s=0.05)

    def asked():
        lists = [m["params"] for m in map(json.loads, log.read_text().splitlines()) if m.get("method") == "thread/list"]
        return [p for p in lists if not p.get("useStateDbOnly") and "subAgent" not in p["sourceKinds"] and not p["archived"]]

    async def run():
        await homes.start()
        try:
            await _until(lambda: set(_titles(homes)) == {"Plan the tour", "Plan the tour > Run the tests"}, 18, "every row, within the time the list waits")
            threads.begin("A new chat", at=2)
            await _until(lambda: "A new chat" in _titles(homes), 8, "the next reading, which waits for no walk")
            if walks:
                assert len(asked()) == walks, "a walk that took too long is never asked for again"
        finally:
            await homes.close()

    asyncio.run(asyncio.wait_for(run(), 60))


def test_a_helper_leaves_the_rows_with_its_chat():
    def left(*rows):
        tree = {"projects": [{"workspaces": [{"chats": [{"sessionId": key, **({"under": under} if under else {})} for key, under in rows]}]}]}
        return [row["sessionId"] for row in Layers._none_alone(tree)["projects"][0]["workspaces"][0]["chats"]]

    assert left(("chat", None), ("tests", "chat"), ("one test", "tests")) == ["chat", "tests", "one test"]
    assert left(("other", None), ("tests", "chat"), ("one test", "tests")) == ["other"], "closed or gone: and what hangs under it"


@pytest.mark.parametrize("table", [True, False])
def test_threads_codex_has_compressed(root, table):  # noqa: F811
    threads = Threads(root)
    threads.begin("Plan the tour")
    mine = threads.begin("A subagent the user went on with", source=SPAWN)
    its = threads.begin("Run the tests", source=SPAWN)
    alone = threads.begin("Of a chat that is gone", source=spawned("gone"))
    guardian = threads.begin("Guardian review", source={"subAgent": {"other": "guardian"}})
    renamed = threads.begin("Consolidate", source="vscode")
    for ident, word in ((mine, "user"), (its, "subagent"), (alone, None), (guardian, "guardian_review"), (renamed, "memory_consolidation")):
        threads.compress(ident, word)
    if not table:
        (threads.folder.parents[3] / "state_5.sqlite").unlink()
    library = Library(root, shipped=_shipped("codex", _program(root, "codex", "fake_codex.py")))
    assert library.connect("codex")[0] == 200
    _with_env(root, "codex", HOME=str(root), FAKE_CODEX_THREADS=str(threads.file))
    homes = Homes(root, root / "engine-state", tick_s=0.05)

    async def run():
        await homes.start()
        try:
            want = {"Plan the tour", "A subagent the user went on with", "Plan the tour > Run the tests"} if table else {
                # Nothing says who went on with them: no chat of the user is hidden for that. A guardian's is none.
                "Plan the tour", "A subagent the user went on with", "Run the tests", "Of a chat that is gone", "Consolidate"}
            await _until(lambda: homes.connected("codex") and set(_titles(homes)) >= want, 20, "the list")
            await asyncio.sleep(0.5)
            assert set(_titles(homes)) == want
        finally:
            await homes.close()

    asyncio.run(asyncio.wait_for(run(), 60))
