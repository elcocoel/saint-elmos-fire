"""Shared invalidations for engine-owned views. A reconnect always reseeds the readers."""

from __future__ import annotations

import asyncio
from contextlib import asynccontextmanager, suppress
from pathlib import Path

from fastapi import WebSocket

from fire_engine.store_watch import store_changes


class ViewChanges:
    def __init__(self) -> None:
        self._readers: dict[asyncio.Queue, tuple[str, bool, asyncio.AbstractEventLoop]] = {}
        self._users = 0
        self._tasks: list[asyncio.Task] = []

    @staticmethod
    def _put(queue: asyncio.Queue, frame: dict) -> None:
        if queue.full():
            while not queue.empty():
                queue.get_nowait()
            queue.put_nowait({"reset": True})
        else:
            queue.put_nowait(frame)

    @property
    def has_readers(self) -> bool:
        return bool(self._readers)

    def here(self, door: str) -> bool:
        """Is a page of this door connected?"""
        return any(name == door for name, _, _ in list(self._readers.values()))

    def publish(self, topic: str, door: str | None = None, *, value=None) -> None:
        frame = {"topic": topic}
        if value is not None:
            frame["value"] = value
        for queue, (name, owner, loop) in list(self._readers.items()):
            if door is not None and name != door:
                continue
            if topic == "phone" and not owner:
                continue
            if not loop.is_closed():
                loop.call_soon_threadsafe(self._put, queue, frame)

    async def _watch(self, topic: str, folder: Path, accept) -> None:
        async for _ in store_changes(folder, accept=accept, recursive=False):
            self.publish(topic)

    @asynccontextmanager
    async def running(self, state_root: Path, speech):
        from fire_engine.boxes.routes import described, downloads
        from fire_engine.chatterbox import own_folder
        from fire_engine.layout_routes import layouts_folder
        from fire_engine.theme_routes import themes_folder

        self._users += 1
        manager = downloads()
        loop = asyncio.get_running_loop()
        pending = None
        settled = False
        active = True

        def flush():
            nonlocal pending, settled
            pending = None
            if settled:
                settled = False
                self._tasks = [task for task in self._tasks if not task.done()]
                self._tasks.append(asyncio.create_task(speech.boxes_changed()))
            if self.has_readers:
                self.publish("downloads", value=[described(row) for row in manager.list()])

        def schedule(done):
            nonlocal pending, settled
            if not active:
                return
            settled = settled or done
            if pending is None:
                pending = loop.call_later(0.4, flush)

        def boxes_changed(done):
            if not loop.is_closed():
                loop.call_soon_threadsafe(schedule, done)

        if self._users == 1:
            manager.listeners.add(boxes_changed)
            self._tasks = [
                asyncio.create_task(self._watch("themes", themes_folder(state_root), lambda p: p.suffix == ".json")),
                asyncio.create_task(self._watch("layouts", layouts_folder(state_root), lambda p: p.suffix == ".json")),
                asyncio.create_task(self._watch("voices", own_folder() or state_root / "voices",
                                                lambda p: p.suffix.lower() in (".wav", ".json"))),
                asyncio.create_task(self._watch("homes", state_root, lambda p: p.name == "rail_visibility.json")),
            ]
        try:
            yield
        finally:
            self._users -= 1
            active = False
            manager.listeners.discard(boxes_changed)
            if pending is not None:
                pending.cancel()
            if not self._users:
                tasks, self._tasks = self._tasks, []
                for task in tasks:
                    task.cancel()
                await asyncio.gather(*tasks, return_exceptions=True)

    def mount(self, app, door: str) -> None:
        @app.websocket("/ws/view-changes")
        async def view_changes(socket: WebSocket):
            queue: asyncio.Queue = asyncio.Queue(maxsize=64)
            owner = door != "phone" and "authorization" not in socket.headers
            self._readers[queue] = (door, owner, asyncio.get_running_loop())
            listener = sender = None
            try:
                await socket.accept()
                await socket.send_json({"reset": True})

                async def follow():
                    while (await socket.receive())["type"] != "websocket.disconnect":
                        pass

                async def forward():
                    while True:
                        await socket.send_json(await queue.get())

                listener = asyncio.create_task(follow())
                sender = asyncio.create_task(forward())
                await asyncio.wait((listener, sender), return_when=asyncio.FIRST_COMPLETED)
            except asyncio.CancelledError:
                return  # the server or test client closed the socket
            finally:
                self._readers.pop(queue, None)
                tasks = [task for task in (listener, sender) if task is not None]
                for task in tasks:
                    task.cancel()
                with suppress(asyncio.CancelledError):
                    await asyncio.gather(*tasks, return_exceptions=True)
