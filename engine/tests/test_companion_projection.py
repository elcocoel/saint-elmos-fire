import asyncio

from fastapi.testclient import TestClient

from conftest import run
from fire_engine.chat_voices import ChatVoices
from fire_engine.companion_projection import Projection
from fire_engine.doors import Door, Engine


def test_two_doors_share_one_snapshot_and_receive_home_deltas():
    calls = 0
    state = {"trees": {"orca": {"projects": []}, "echo": {"projects": []}}, "crew": {}, "errors": {}}

    async def read(previous):
        nonlocal calls
        calls += 1
        await asyncio.sleep(0)
        return state

    async def scenario():
        nonlocal state
        projection = Projection(read)
        first = projection.listen()
        second = projection.listen()
        try:
            snapshots = await asyncio.gather(projection.snapshot(), projection.snapshot())
            assert snapshots[0] == snapshots[1]
            assert calls == 1
            for queue in (first, second):
                assert queue.get_nowait()["revision"] == snapshots[0]["revision"]
            state = {**state, "trees": {**state["trees"], "echo": {"projects": [{"id": "new"}]}}}
            projection.invalidate()
            updates = await asyncio.gather(first.get(), second.get())
            assert updates[0] == updates[1]
            assert updates[0]["type"] == "delta"
            assert updates[0]["from"] == snapshots[0]["revision"]
            assert updates[0]["trees"] == {"echo": {"projects": [{"id": "new"}]}}
            assert (await projection.snapshot())["trees"] == state["trees"]
            assert calls == 2
        finally:
            await projection.close()

    run(scenario())


def test_a_page_that_leaves_during_the_first_reading_leaves_the_next_one_a_whole_snapshot():
    """A page reloaded just after the engine started: its socket went away in the middle of the first reading, and the
    page that came next got a snapshot without trees or errors, and stayed white."""
    state = {"trees": {"echo": {"projects": []}}, "crew": {}, "errors": {}}
    reading = asyncio.Event()

    async def read(previous):
        reading.set()
        await asyncio.sleep(0)
        return state

    async def scenario():
        projection = Projection(read)
        left = asyncio.create_task(projection.snapshot())
        await reading.wait()
        left.cancel()
        await asyncio.gather(left, return_exceptions=True)
        assert await projection.snapshot() == {"type": "snapshot", "revision": 1, **state}
        await projection.close()

    run(scenario())


def test_reader_overflow_signals_a_gap_and_a_new_snapshot_has_current_data():
    state = {"trees": {}, "crew": {}, "errors": {}}

    async def read(previous):
        return state

    async def scenario():
        nonlocal state
        projection = Projection(read)
        queue = projection.listen()
        try:
            await projection.snapshot()
            for index in range(queue.maxsize + 1):
                state = {**state, "crew": {"current": {"index": index}}}
                projection.invalidate()
                await projection.snapshot()
            assert queue.get_nowait() is None
            assert (await projection.snapshot())["crew"] == state["crew"]
        finally:
            await projection.close()

    run(scenario())


def test_engine_mounts_projection_before_the_page_with_the_door_chat_scope(tmp_path, monkeypatch):
    monkeypatch.setenv("FIRE_ALLOWED_CHATS", "codex_only")
    monkeypatch.setenv("FIRE_ORCA_RUNTIME", str(tmp_path / "missing-runtime"))
    monkeypatch.setenv("FIRE_ORCA_APPS", "")
    monkeypatch.delenv("FIRE_ORCA_LIVE", raising=False)
    engine = Engine([Door("fire", "fire", 8848, tmp_path)], chat_voices=ChatVoices(tmp_path), warm=False, phone=None)
    lane = engine.by_name["fire"].app.state.lane
    assert engine.projection.allowed == lane.allowed == {"codex_only"}
    with TestClient(engine, base_url="http://127.0.0.1:8848") as client:
        snapshot = client.get("/api/companion-projection").json()
        assert snapshot["type"] == "snapshot"
        assert snapshot["errors"]["orca"]["state"] == "absent"


def test_an_open_orca_without_its_live_link_is_read_on_one_shared_beat_while_a_door_listens(monkeypatch):
    from types import SimpleNamespace

    from fire_engine import companion_projection

    monkeypatch.setattr(companion_projection, "UNPAIRED_S", 0.01)
    home = SimpleNamespace(on=True, paired=lambda: None, quiet=lambda: False)
    owner = companion_projection.CompanionProjection.__new__(companion_projection.CompanionProjection)
    owner.orca = SimpleNamespace(home=home)
    reads = []
    owner.projection = SimpleNamespace(readers=set(), invalidate=lambda: reads.append(1))

    async def scenario():
        task = asyncio.create_task(owner._follow_unpaired())
        try:
            await asyncio.sleep(0.05)
            assert reads == [], "no door listens: nothing is read"
            owner.projection.readers.add(object())
            await asyncio.sleep(0.05)
            assert len(reads) >= 2
            home.paired = lambda: object()
            await asyncio.sleep(0.02)
            settled = len(reads)
            await asyncio.sleep(0.05)
            assert len(reads) == settled, "a paired Orca publishes its own changes"
        finally:
            task.cancel()

    run(scenario())


def test_only_events_that_can_change_model_listings_drop_them_and_move_the_catalog_revision():
    """While agents work, Orca sends worktreeRowsChanged every 0.5 to 2 s.
    It moved catalogRevision, and each move made every page re-read the options of every chat on screen. Sidebar-only
    events still refresh the tree; they no longer drop the model listings."""
    from types import SimpleNamespace

    from fire_engine import companion_projection
    from fire_engine.orca_live import LiveState

    owner = companion_projection.CompanionProjection.__new__(companion_projection.CompanionProjection)
    dropped, reads = [], []
    owner.orca = SimpleNamespace(invalidate_model_catalogs=lambda: dropped.append(1))
    owner.projection = SimpleNamespace(invalidate=lambda: reads.append(1))
    owner._catalog_revision = 0
    state = LiveState()

    def feed(event: dict) -> tuple[int, int, int]:
        before = (owner._catalog_revision, len(dropped), len(reads))
        for frame in state.apply(event):
            owner._orca_frame(None, frame)
        return owner._catalog_revision - before[0], len(dropped) - before[1], len(reads) - before[2]

    client = {"t": "frame", "stream": "runtime.clientEvents.subscribe", "key": "workspaces"}
    for sidebar_only in sorted(companion_projection.SIDEBAR_ONLY_CHANGES):
        assert feed({**client, "result": {"type": sidebar_only}}) == (0, 0, 1), sidebar_only
    for catalog in ("reposChanged", "worktreesChanged"):
        assert feed({**client, "result": {"type": catalog}}) == (1, 1, 1), catalog
    # the workspaces stream opening again (Orca reconnected), availability and a runtime restart still drop them
    assert feed({"t": "open", "key": "workspaces"}) == (1, 1, 1)
    availability = {"t": "frame", "stream": "agentSession.subscribeAvailability",
                    "result": {"type": "availability", "agents": [{"agent": "codex", "state": "available"}]}}
    assert feed(availability) == (1, 1, 1)
    assert feed({"t": "frame", "runtimeId": "first", "stream": "agentSession.subscribeStatus", "result": {}})[:2] == (0, 0)
    assert feed({"t": "frame", "runtimeId": "second", "stream": "agentSession.subscribeStatus", "result": {}})[:2] == (1, 1)
