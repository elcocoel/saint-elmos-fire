"""The engine's shared tree and Crew snapshot, and the changes since a door opened it.

Every door reads one projection: ``GET /api/companion-projection`` answers the snapshot, and the WebSocket at the same
path sends it, then one ``delta`` per change (the homes whose tree, Crew or error changed, with ``from`` and
``revision``). A reader that falls behind is closed and reconnects for a fresh snapshot.

What invalidates it: Orca's live frames (tabs, status, attention, workspaces, runtime, Crew), a connected home's root
notifications (``Homes.tree_listeners``), Orca's health edges, the Crew database, the manual roles file and the hidden
chats file (file watches). A slow repair read (``REPAIR_S``) covers what publishes nothing: Orca's sidebar facts, a
home's closed fold, a home that only offers a list. An open Orca without its live link publishes nothing at all, so
its tree is read every ``UNPAIRED_S`` while a door listens, once for every door. Each door's own view (its
selection, its hidden fold, its unheard marks) is laid over the shared snapshot when it is sent.

No app waits for another, and names wait for nothing else of their app: each app's tree goes out as soon as the app gives
it. What takes longer fills in afterwards, over what is shown: the closed chats, who runs whom (``_details``), and
Orca's own tree while Orca is slow to answer (``_orca_tree``).
"""

from __future__ import annotations

import asyncio
import contextlib
import logging
import time
from collections.abc import Awaitable, Callable

from fastapi import WebSocket

from fire_engine import orca_connection, orca_live
from fire_engine.crew import OrcaCrew, _empty, crew_view, merge_home_crews
from fire_engine.homes import said
from fire_engine.orca_chat import OrcaCallError
from fire_engine.orca_home import SILENT, OrcaOff
from fire_engine.orca_rpc import OrcaUnavailable
from fire_engine.usage_routes import UsageFeed

logger = logging.getLogger(__name__)
MAPS = ("trees", "crew", "liveCrew", "errors", "options", "optionFields")
REPAIR_S = 120
#: Orca without its live link publishes nothing to Fire: its tree is read on the panel's old beat, once for every door.
UNPAIRED_S = 3.0
#: How long a read waits for Orca's tree. A slower one goes out when it comes; until then its last one stands.
ORCA_WAIT_S = 0.5
READING = "Loading your chats…"
READER_LIMIT = 16
OPTION_FIELDS = ("model", "effort", "permissionMode", "interactionMode", "serviceTier", "fastMode")


def live_options(record: dict) -> dict:
    """A chat's options as Orca's status names them now, in the words the page's options have."""
    out = {key: record[key] for key in OPTION_FIELDS if key in record}
    if "fastMode" in out:  # the status writes it in letters
        out["fastMode"] = out["fastMode"] in (True, "on", "true")
    if record.get("fallbackModel"):
        out["model"] = record["fallbackModel"]
    return out


def _changes(before: dict, after: dict) -> dict:
    return {key: after.get(key) for key in before.keys() | after.keys() if before.get(key) != after.get(key)}


class Projection:
    def __init__(self, read: Callable[[dict], Awaitable[dict]]) -> None:
        self.read = read
        self.value: dict = {}
        self.revision = 0
        self.dirty = True
        self.readers: set[asyncio.Queue] = set()
        self._lock = asyncio.Lock()
        self._task: asyncio.Task | None = None

    def listen(self) -> asyncio.Queue:
        queue: asyncio.Queue = asyncio.Queue(READER_LIMIT)
        self.readers.add(queue)
        return queue

    def invalidate(self) -> None:
        self.dirty = True
        if self.readers and (self._task is None or self._task.done()):
            self._task = asyncio.create_task(self._deliver(), name="fire-companion-projection")

    async def _deliver(self) -> None:
        try:
            await self.snapshot()
        except Exception:
            logger.exception("companion projection: could not refresh")

    def _publish(self, frame: dict) -> None:
        for queue in list(self.readers):
            try:
                queue.put_nowait(frame)
            except asyncio.QueueFull:
                self.readers.discard(queue)
                while not queue.empty():
                    queue.get_nowait()
                queue.put_nowait(None)

    async def snapshot(self) -> dict:
        async with self._lock:
            while self.dirty:
                self.dirty = False
                try:
                    value = await self.read(self.value)
                except BaseException:  # also a reader that left: what it was reading is still to be read
                    self.dirty = True
                    raise
                changes = {name: _changes(self.value.get(name, {}), value.get(name, {})) for name in MAPS}
                extra = {key: item for key, item in value.items() if key not in MAPS and self.value.get(key) != item}
                if "doorRevision" in extra:
                    changes["trees"]["orca"] = value["trees"].get("orca")
                if not self.revision or any(changes.values()) or extra:
                    previous = self.revision
                    self.revision += 1
                    self.value = value
                    self._publish({"type": "delta", "from": previous, "revision": self.revision, **changes, **extra})
            return {"type": "snapshot", "revision": self.revision, **self.value}

    async def close(self) -> None:
        if self._task is not None:
            self._task.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await self._task
        for queue in self.readers:
            while not queue.empty():
                queue.get_nowait()
            queue.put_nowait(None)
        self.readers.clear()


# Orca's workspace events that only redraw its sidebar: a row's activity or status (worktreeRowsChanged, coalesced and
# sent every 0.5 to 2 s while an agent works), the view, a terminal's sleep, the picked worktree, a linked issue. None
# changes which models an agent offers in a worktree, so none drops the model listings or makes every page re-read its
# chats' options. Repos and worktrees coming and going, the workspaces stream itself, availability and a runtime
# restart still do.
SIDEBAR_ONLY_CHANGES = frozenset({
    "worktreeRowsChanged", "workspaceViewChanged", "worktreeTerminalSleepState", "activateWorktree",
    "linearLinkedIssueUpdated",
})


def _may_change_catalogs(frame: dict) -> bool:
    change = frame.get("change")
    return not (isinstance(change, dict) and change.get("type") in SIDEBAR_ONLY_CHANGES)


def _tree_fields(tree: dict) -> dict:
    return {key: value for key, value in tree.items() if key != "capturedAt"}


def _waiting_line(home) -> str:
    """What the panel says of an app that has given no chats yet."""
    return home.reason or said.COMING.format(name=home.name)


def _chat_labels(trees: dict) -> dict:
    labels = {}

    def visit(workspaces):
        for workspace in workspaces:
            for chat in workspace["chats"]:
                labels[chat["sessionId"]] = chat
            visit(workspace.get("children", []))

    for tree in trees.values():
        for project in [*tree.get("projects", []), *tree.get("helpers", [])]:
            visit(project["workspaces"])
    return labels


def _door_tree(tree: dict, selected: str | None, hidden: set[str]) -> dict:
    def visit(workspace):
        chats, folded = [], []
        for row in workspace["chats"]:
            (folded if row["sessionId"] in hidden else chats).append(dict(row))
        return {**workspace, "chats": chats, **({"hidden": folded} if folded else {}),
                "children": [visit(child) for child in workspace.get("children", [])]}

    return {**tree, "selected": selected, "projects": [
        {**project, "workspaces": [visit(workspace) for workspace in project["workspaces"]]}
        for project in tree.get("projects", [])
    ]}


class CompanionProjection:
    name = "companion-projection"

    def __init__(self, *, orca, homes, layers, chat, lifecycle, roles, hidden, heard, allowed) -> None:
        self.orca = orca
        self.homes = homes
        self.layers = layers
        self.chat = chat
        self.lifecycle = lifecycle
        self.roles = roles
        self.hidden = hidden
        self.heard = heard
        self.allowed = allowed
        self.crew = OrcaCrew()
        self._crew_file_changed = False
        self._home_memberships: set[str] = set()
        self._details: dict[str, asyncio.Task] = {}  # home -> its closed chats and crew being read
        self._orca_reading: asyncio.Task | None = None
        self._orca_began = 0.0
        self._orca_late = False  # nobody waits for the reading any more: its end starts a read
        self._orca_changed = False  # something changed during the reading: read once more after it
        self._option_homes: set[str] = set()
        self._orca_error = ""  # why Orca's chats can't be read, as last logged
        self._home_options: dict[str, dict[str, dict]] = {}
        self._catalog_revision = 0
        self.projection = Projection(self._read)
        self.usage = UsageFeed(orca, layers, self.projection.invalidate)
        self.door_revision = 0
        self._repair: asyncio.Task | None = None
        self._files: asyncio.Task | None = None
        self._unpaired: asyncio.Task | None = None

    async def _read(self, previous: dict) -> dict:
        trees = {}
        errors = {}
        kept = previous.get("trees", {})
        if self.homes is not None:
            for home_id in self.homes.order.sort(self._home_memberships):
                if home_id not in self._details and self.homes.connected(home_id) is not None:
                    self._details[home_id] = asyncio.create_task(self._read_details(home_id), name=f"fire-details-{home_id}")
            option_homes = set(self.homes.homes) if not previous else set(self._option_homes)
            self._option_homes.clear()
            for home_id in option_homes:
                self._home_options[home_id] = self.chat.mirrored_options(home_id)
        orca_error = ""
        live = orca_live.hub()
        paired = orca_connection.available(live)
        connected = paired and orca_connection.connected(live)
        try:
            if connected and not self.orca.home.quiet() and not live.state.tabs_ready and "orca" in kept:
                trees["orca"] = kept["orca"]
            elif (raw := await self._orca_tree()) is None:  # still answering
                if "orca" in kept:
                    trees["orca"] = kept["orca"]
                else:
                    errors["orca"] = {"message": READING, "state": "open"}
            else:
                if raw.get("connected") is False:
                    state = raw.get("homeState")
                    errors["orca"] = {"message": raw["reason"], "state": state}
                    if "orca" in kept and state not in ("off", "absent"):
                        trees["orca"] = kept["orca"]
                else:
                    trees["orca"] = {**raw, **({"live": True} if paired else {})}
        except (OrcaUnavailable, OrcaCallError) as exc:
            # Orca being off, closed or on its way is said in plain words already; anything else goes to the log.
            plain = isinstance(exc, OrcaOff)
            errors["orca"] = {"message": str(exc) if plain else SILENT}
            if not plain and str(exc) != self._orca_error:
                logger.info("projection: Orca's chats can't be read: %s", exc)
            orca_error = "" if plain else str(exc)
            if "orca" in kept:
                trees["orca"] = kept["orca"]
        self._orca_error = orca_error

        if self.homes is not None:
            for home_id, home in list(self.homes.homes.items()):
                tree = self.homes.tree(home_id)
                if tree is not None:
                    trees[home_id] = self.layers.fill_so_far(home_id, tree) if self.layers is not None else tree
                elif home_id in kept and home.state != "leaving":
                    trees[home_id] = kept[home_id]
                    if home.reason:
                        errors[home_id] = {"message": home.reason, "state": home.state}
                elif home.state not in ("leaving", "hidden"):
                    errors[home_id] = {"message": _waiting_line(home), "state": home.state}

        for home, tree in list(trees.items()):
            if home in kept and _tree_fields(tree) == _tree_fields(kept[home]):
                trees[home] = kept[home]
        orca_crew = _empty()
        if self.orca.home.on and "orca" in trees:
            fresh, self._crew_file_changed = self._crew_file_changed, False
            orca_crew = await asyncio.to_thread(self.crew.read, fresh=fresh, max_age=REPAIR_S)
        crew = crew_view(orca_crew, self.roles.view(), _chat_labels(trees))
        if self.homes is not None:
            crew = merge_home_crews(crew, self.chat.crews_so_far())
        options = {sid: view for home in self._home_options.values() for sid, view in home.items()
                   if self.allowed is None or sid in self.allowed}
        option_fields = {
            sid: live_options(record)
            for sid, record in live.state.status.items() if self.allowed is None or sid in self.allowed
        } if connected else {}
        usage = self.usage.view(live.state.usage if connected else None)
        # liveCrew: each watched coordinator's workers from Orca 1.4.301's worker dock (orca_live, crew.live_crew).
        live_crew = dict(live.state.crew) if connected else {}
        return {"trees": trees, "errors": errors, "crew": crew, "liveCrew": live_crew,
                "options": options, "optionFields": option_fields, "catalogRevision": self._catalog_revision, "usage": usage,
                "orcaLive": paired, "doorRevision": self.door_revision}

    async def _orca_tree(self) -> dict | None:
        """Orca's tree, or None while Orca hasn't answered within ORCA_WAIT_S: its answer then starts the next read.
        One reading at a time; a change that comes during it is read after it."""
        if self._orca_reading is None:
            self._orca_late = self._orca_changed = False
            self._orca_began = time.monotonic()
            self._orca_reading = asyncio.create_task(self.orca.list_tree(
                allowed=self.allowed, lifecycle=self.lifecycle, include_sidebar=True, include_location=True,
                hidden_chats=self.hidden, door=None, later=self.projection.invalidate), name="fire-orca-tree")
            self._orca_reading.add_done_callback(lambda _: self.projection.invalidate() if self._orca_late else None)
        elif not self._orca_reading.done():
            self._orca_changed = True
        reading = self._orca_reading
        await asyncio.wait({reading}, timeout=max(0.0, self._orca_began + ORCA_WAIT_S - time.monotonic()))
        if not reading.done():
            self._orca_late = True
            return None
        self._orca_reading = None
        if self._orca_changed:
            self.projection.invalidate()
        return reading.result()

    async def _read_details(self, home_id: str) -> None:
        """One app's closed chats and who runs whom, read beside the trees; a change meanwhile reads them once more."""
        try:
            while home_id in self._home_memberships:
                self._home_memberships.discard(home_id)
                if self.layers is not None:
                    before = self.layers.closed_so_far(home_id)
                    self.layers.invalidate_closed(home_id)
                    await self.layers.closed(home_id)
                    if self.layers.closed_so_far(home_id) != before:
                        self.projection.invalidate()
                before = self.chat.crews_so_far()
                self.chat.invalidate_crew(home_id)
                await self.chat.home_crews(home_id)
                if self.chat.crews_so_far() != before:
                    self.projection.invalidate()
        except Exception:  # noqa: BLE001 - the names stand without them
            logger.exception("companion projection: %s's closed chats and crew didn't read", home_id)
        finally:
            del self._details[home_id]

    def _home_changed(self, home_id: str, membership: bool) -> None:
        self._option_homes.add(home_id)
        if membership:
            self._home_memberships.add(home_id)
        self.projection.invalidate()

    def _door_changed(self) -> None:
        self.door_revision += 1
        self.projection.invalidate()

    def _orca_frame(self, hub, frame: dict) -> None:
        kind = frame.get("type")
        if kind == "availability" or (kind == "workspaces" and _may_change_catalogs(frame)) or (
            kind == "runtime" and frame.get("restarted")
        ):
            self.orca.invalidate_model_catalogs()
            self._catalog_revision += 1
        if kind in ("tabs", "status", "attention", "workspaces", "runtime", "crew", "accounts", "availability") or (
            kind == "stream" and frame.get("key") in ("tabs", "status", "accounts")
        ):
            self.projection.invalidate()

    async def _follow_unpaired(self) -> None:
        while True:
            await asyncio.sleep(UNPAIRED_S)
            home = self.orca.home
            if self.projection.readers and home.on and home.paired() is None and not home.quiet():
                self.projection.invalidate()

    async def _reconcile(self) -> None:
        while True:
            await asyncio.sleep(REPAIR_S)
            self.roles.invalidate()
            if self.homes is not None:
                self._home_memberships.update(self.homes.homes)
            if self.hidden.invalidate():
                self._door_changed()
            else:
                self.projection.invalidate()

    async def _watch_files(self) -> None:
        from watchfiles import awatch

        crew, roles, hidden = (path.resolve() for path in (self.crew.path, self.roles.path, self.hidden.path))
        paths = (crew, roles, hidden)
        self.roles.path.parent.mkdir(parents=True, exist_ok=True)
        roots = {path.parent for path in paths if path.parent.is_dir()}
        crew_files = {str(crew) + suffix for suffix in ("", "-wal")}
        watched = {str(path) for path in paths} | crew_files
        if not roots:
            return
        async for changes in awatch(*roots, recursive=False, watch_filter=lambda _, path: path in watched):
            changes = {path for _, path in changes}
            if changes & crew_files:
                self._crew_file_changed = True
            if str(roles) in changes:
                self.roles.invalidate()
            if str(hidden) in changes:
                self.hidden.invalidate()
                self._door_changed()
            self.projection.invalidate()

    def start_engine(self) -> None:
        orca_live.add_hook(self._orca_frame)
        if self.homes is not None:
            self.homes.tree_listeners.add(self._home_changed)
            if self.usage.apps is not None:
                self.homes.usage_listeners.add(self.usage.apps.heard)
            self.homes.summary_listeners.add(self.heard.home_changed)
        self.orca.home.on_change(lambda _: self.projection.invalidate())
        self.orca.home.health_listeners.add(self.projection.invalidate)
        self._repair = asyncio.create_task(self._reconcile(), name="fire-companion-repair")
        self._files = asyncio.create_task(self._watch_files(), name="fire-companion-files")
        self._unpaired = asyncio.create_task(self._follow_unpaired(), name="fire-companion-unpaired")

    async def close_engine(self) -> None:
        orca_live.remove_hook(self._orca_frame)
        if self.homes is not None:
            self.homes.tree_listeners.discard(self._home_changed)
            if self.usage.apps is not None:
                self.homes.usage_listeners.discard(self.usage.apps.heard)
            self.homes.summary_listeners.discard(self.heard.home_changed)
        self.orca.home.health_listeners.discard(self.projection.invalidate)
        for task in (self._repair, self._files, self._unpaired):
            if task is not None:
                task.cancel()
                with contextlib.suppress(asyncio.CancelledError, Exception):
                    await task
        reads = [task for task in (self._orca_reading, *self._details.values()) if task is not None]
        for task in reads:
            task.cancel()
        await asyncio.gather(*reads, return_exceptions=True)
        await self.lifecycle.close_reads()
        await self.usage.close()
        await self.projection.close()

    def mount(self, app) -> None:
        app.state.usage_feed = self.usage
        lane = app.state.lane
        lane.on_view_change = self._door_changed

        def for_door(frame: dict) -> dict:
            selected = lane.selected.session_id if lane.selected else None
            trees = {}
            for home, tree in frame.get("trees", {}).items():
                if tree is None:
                    trees[home] = None
                    continue
                tree = _door_tree(tree, selected, self.hidden.hidden_in(lane.door) if home == "orca" else set())
                trees[home] = self.heard.annotate(tree, home)
            return {key: value for key, value in {**frame, "trees": trees}.items() if key != "doorRevision"}

        @app.get("/api/companion-projection")
        async def snapshot(refresh: bool = False):
            if refresh:
                self.orca.invalidate_sidebar()
                self._door_changed()
                await self.projection.snapshot()
                while self._orca_reading is not None:  # the user asked for what is there now: that one is waited for
                    await asyncio.wait({self._orca_reading})
                    self.projection.dirty = True
                    await self.projection.snapshot()
            return for_door(await self.projection.snapshot())

        @app.websocket("/api/companion-projection")
        async def socket(websocket: WebSocket):
            await websocket.accept()
            queue = self.projection.listen()

            async def publish():
                try:
                    initial = await self.projection.snapshot()
                    await websocket.send_json(for_door(initial))
                    revision = initial["revision"]
                    while True:
                        frame = await queue.get()
                        if frame is None:
                            await websocket.close(code=1012)
                            return
                        if frame["revision"] > revision:
                            await websocket.send_json(for_door(frame))
                            revision = frame["revision"]
                except Exception:
                    with contextlib.suppress(Exception):
                        await websocket.close(code=1011)

            sender = asyncio.create_task(publish(), name="fire-companion-projection-reader")
            try:
                while (await websocket.receive())["type"] != "websocket.disconnect":
                    pass
            finally:
                sender.cancel()
                self.projection.readers.discard(queue)
