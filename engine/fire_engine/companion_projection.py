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
"""

from __future__ import annotations

import asyncio
import contextlib
import logging
from collections.abc import Awaitable, Callable

from fastapi import WebSocket

from fire_engine import orca_connection, orca_live
from fire_engine.crew import OrcaCrew, _empty, crew_view, merge_home_crews
from fire_engine.orca_chat import OrcaCallError
from fire_engine.orca_rpc import OrcaUnavailable
from fire_engine.usage_routes import UsageFeed

logger = logging.getLogger(__name__)
MAPS = ("trees", "crew", "liveCrew", "errors", "options", "optionFields")
REPAIR_S = 120
#: Orca without its live link publishes nothing to Fire: its tree is read on the panel's old beat, once for every door.
UNPAIRED_S = 3.0
READER_LIMIT = 16
OPTION_FIELDS = ("model", "effort", "permissionMode", "interactionMode", "serviceTier", "fastMode")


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
                except Exception:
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


def _chat_labels(trees: dict) -> dict:
    labels = {}

    def visit(workspaces):
        for workspace in workspaces:
            for chat in workspace["chats"]:
                labels[chat["sessionId"]] = chat
            visit(workspace.get("children", []))

    for tree in trees.values():
        for project in tree.get("projects", []):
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
        self._option_homes: set[str] = set()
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
        for home_id in self._home_memberships:
            if self.layers is not None:
                self.layers.invalidate_closed(home_id)
            self.chat.invalidate_crew(home_id)
        self._home_memberships.clear()
        if self.homes is not None:
            option_homes = set(self.homes.homes) if not previous else set(self._option_homes)
            self._option_homes.clear()
            for home_id in option_homes:
                self._home_options[home_id] = self.chat.mirrored_options(home_id)
        live = orca_live.hub()
        paired = orca_connection.available(live)
        connected = paired and orca_connection.connected(live)
        try:
            if connected and not self.orca.home.quiet() and not live.state.tabs_ready and "orca" in kept:
                trees["orca"] = kept["orca"]
            else:
                raw = await self.orca.list_tree(allowed=self.allowed, lifecycle=self.lifecycle, include_sidebar=True,
                                                include_location=True,
                                                hidden_chats=self.hidden, door=None)
                if raw.get("connected") is False:
                    state = raw.get("homeState")
                    errors["orca"] = {"message": raw["reason"], "state": state}
                    if "orca" in kept and state not in ("off", "absent"):
                        trees["orca"] = kept["orca"]
                else:
                    trees["orca"] = {**raw, **({"live": True} if paired else {})}
        except (OrcaUnavailable, OrcaCallError) as exc:
            errors["orca"] = {"message": str(exc)}
            if "orca" in kept:
                trees["orca"] = kept["orca"]

        if self.homes is not None:
            for home_id, home in list(self.homes.homes.items()):
                tree = self.homes.tree(home_id)
                if tree is not None:
                    trees[home_id] = await self.layers.fill_tree(home_id, tree, max_age=REPAIR_S) if self.layers is not None else tree
                elif home_id in kept and home.state != "leaving":
                    trees[home_id] = kept[home_id]
                    if home.reason:
                        errors[home_id] = {"message": home.reason, "state": home.state}

        for home, tree in list(trees.items()):
            if home in kept and _tree_fields(tree) == _tree_fields(kept[home]):
                trees[home] = kept[home]
        orca_crew = _empty()
        if self.orca.home.on and "orca" in trees:
            fresh, self._crew_file_changed = self._crew_file_changed, False
            orca_crew = await asyncio.to_thread(self.crew.read, fresh=fresh, max_age=REPAIR_S)
        crew = crew_view(orca_crew, self.roles.view(), _chat_labels(trees))
        if self.homes is not None:
            crew = merge_home_crews(crew, await self.chat.crews(max_age=REPAIR_S))
        options = {sid: view for home in self._home_options.values() for sid, view in home.items()
                   if self.allowed is None or sid in self.allowed}
        option_fields = {
            sid: {key: record[key] for key in OPTION_FIELDS if key in record}
            for sid, record in live.state.status.items() if self.allowed is None or sid in self.allowed
        } if connected else {}
        usage = self.usage.view(live.state.usage if connected else None)
        # liveCrew: each watched coordinator's workers from Orca 1.4.301's worker dock (orca_live, crew.live_crew).
        live_crew = dict(live.state.crew) if connected else {}
        return {"trees": trees, "errors": errors, "crew": crew, "liveCrew": live_crew,
                "options": options, "optionFields": option_fields, "catalogRevision": self._catalog_revision, "usage": usage,
                "orcaLive": paired, "doorRevision": self.door_revision}

    def _home_changed(self, home_id: str, membership: bool) -> None:
        self._option_homes.add(home_id)
        if membership:
            self._home_memberships.add(home_id)
            self.usage.invalidate_apps()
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
        self.orca.home.on_change(lambda _: self.projection.invalidate())
        self.orca.home.health_listeners.add(self.projection.invalidate)
        self._repair = asyncio.create_task(self._reconcile(), name="fire-companion-repair")
        self._files = asyncio.create_task(self._watch_files(), name="fire-companion-files")
        self._unpaired = asyncio.create_task(self._follow_unpaired(), name="fire-companion-unpaired")

    async def close_engine(self) -> None:
        orca_live.remove_hook(self._orca_frame)
        if self.homes is not None:
            self.homes.tree_listeners.discard(self._home_changed)
        self.orca.home.health_listeners.discard(self.projection.invalidate)
        for task in (self._repair, self._files, self._unpaired):
            if task is not None:
                task.cancel()
                with contextlib.suppress(asyncio.CancelledError, Exception):
                    await task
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
                trees[home] = self.heard.annotate(tree) if home == "orca" else tree
            return {key: value for key, value in {**frame, "trees": trees}.items() if key != "doorRevision"}

        @app.get("/api/companion-projection")
        async def snapshot(refresh: bool = False):
            if refresh:
                self.orca.invalidate_sidebar()
                self._door_changed()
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
