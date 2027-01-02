"""The pane's socket, a file for a page or from one, and the agents' way in.

An agent's helper (agent-browser) speaks Chromium's developer protocol. It gets it from here, not from Chromium, so it sees
its own chat's page and no other chat's, and can't end the browser or change where files go: ``narrowed``.
"""
from __future__ import annotations

import asyncio
import contextlib
import json
import logging
import mimetypes
import os
from pathlib import Path
from urllib.parse import quote, unquote, urlsplit

import websockets
from fastapi import Request, WebSocket, WebSocketDisconnect
from fastapi.responses import FileResponse, JSONResponse, Response

from fire_engine import desktop_platform as desktop
from fire_engine.boxes.said import why
from fire_engine.browser import bring_over
from fire_engine.browser.cdp import Refused
from fire_engine.browser.in_orca import orca_chat_of
from fire_engine.browser.pages import Browser, ChatPage, NoSandbox, Viewer
from fire_engine.browser.pointed import Pointed
from fire_engine.update_routes import DESKTOP_DOWNLOADS
from fire_engine.world_routes import _from_agent

logger = logging.getLogger(__name__)
MOST_UPLOAD = 500_000_000
#: How often a pane that waits for the browser hears how far it is.
COMING_S = 0.5
#: How a picture begins, for one whose address doesn't say its kind.
IMAGES = ((b"\x89PNG", "image/png"), (b"\xff\xd8\xff", "image/jpeg"), (b"GIF8", "image/gif"), (b"RIFF", "image/webp"), (b"<svg", "image/svg+xml"),
          (b"<?xml", "image/svg+xml"))
BESIDE = {"go", "back", "forward", "reload", "stop", "at", "pick", "caret", "find"}
_BROWSERS: dict[Path, Browser] = {}


def browser_of(state_root: Path) -> Browser:
    """One browser for every door of this engine."""
    folder = Path(state_root) / "browser"
    return _BROWSERS.setdefault(folder, Browser(folder))


async def close_all() -> None:
    for browser in list(_BROWSERS.values()):
        await browser.close()


class Narrow:
    """What of Chromium one chat's agent gets: the messages it may send on, and those it hears."""

    #: The pane decides these: the size of the page, where a download goes, what a site may use, and that the browser goes on.
    KEPT = {"Browser.close", "Browser.crash", "Browser.setDownloadBehavior", "Browser.setWindowBounds", "Emulation.setDeviceMetricsOverride",
            "Emulation.clearDeviceMetricsOverride", "Emulation.setUserAgentOverride", "Page.setInterceptFileChooserDialog",
            "Storage.clearCookies", "Network.clearBrowserCookies",
            "Storage.getCookies", "Network.getAllCookies",  # every site's sign-ins, not only its own page's
            "Browser.setPermission", "Browser.grantPermissions", "Browser.resetPermissions"}  # the person is asked
    SHOTS = {"Page.captureScreenshot", "Page.printToPDF"}

    def __init__(self, page: ChatPage) -> None:
        self.page = page
        self.lists: set[int] = set()   # calls whose answer is a list of pages
        self.makes: set[int] = set()   # calls that open a page
        self.shots: dict[int, asyncio.Future] = {}
        self.mine: set[str] = set()    # frames and workers attached under this chat's pages

    def owns(self, target: str | None, opener: str | None = None) -> bool:
        owner = self.page.browser.owner
        return owner.get(target or "") is self.page or owner.get(opener or "") is self.page or target in self.mine

    def outward(self, message: dict) -> dict | None:
        """None: goes on. A dict: the answer, and Chromium never hears of it."""
        method, params, number = message.get("method", ""), message.get("params") or {}, message.get("id")
        if method in self.KEPT:
            return {"id": number, "result": {}, **({"sessionId": message["sessionId"]} if "sessionId" in message else {})}
        if str(params.get("url", "")).strip().lower().startswith("chrome-extension:"):  # Fire's own page films every chat's
            return {"id": number, "error": {"code": -32000, "message": "Cannot navigate to invalid URL"},
                    **({"sessionId": message["sessionId"]} if "sessionId" in message else {})}
        if method == "Target.getTargets":
            self.lists.add(number)
        elif method == "Target.createTarget":
            self.makes.add(number)
        elif method.startswith("Target.") and "targetId" in params and not self.owns(params["targetId"]):
            return {"id": number, "error": {"code": -32602, "message": "No target with given id found"}}
        elif method == "Target.setAutoAttach" and "sessionId" not in message:
            return {"id": number, "result": {}}  # every chat's pages; under one page of its own it may
        return None

    async def inward(self, message: dict) -> dict | None:
        number = message.get("id")
        if number is not None:
            if (taking := self.shots.pop(number, None)) is not None and not taking.done():
                taking.set_result(None)
            result = message.get("result") or {}
            if number in self.lists and "targetInfos" in result:
                self.lists.discard(number)
                shown = self.page.targets
                rows = [row for row in result["targetInfos"] if self.owns(row["targetId"])]
                rows.sort(key=lambda row: -shown.index(row["targetId"]) if row["targetId"] in shown else 1)  # the one on screen first
                return {**message, "result": {"targetInfos": rows}}
            if number in self.makes and "targetId" in result:
                self.makes.discard(number)
                await self.page.take(result["targetId"])
            return message
        method, params = message.get("method", ""), message.get("params") or {}
        if method.startswith("Target.") and "sessionId" not in message:
            info = params.get("targetInfo") or {"targetId": params.get("targetId")}
            if method == "Target.detachedFromTarget" or self.owns(info.get("targetId"), info.get("openerId")):
                return message
            return None
        if method.startswith("Browser."):
            return None
        if method.startswith(("Network.", "Fetch.")):
            _without_passwords(params)
        return message


def _without_passwords(held) -> None:
    """Takes a name and password the person gave a site out of what the page sent, before an agent hears of it."""
    if isinstance(held, list):
        for one in held:
            _without_passwords(one)
    elif isinstance(held, dict):
        for name, value in list(held.items()):
            if name == "requestHeadersText" or (name.lower() in ("authorization", "proxy-authorization")
                                                and str(value).lower().startswith(("basic", "digest"))):
                del held[name]
            else:
                _without_passwords(value)


async def _agent(websocket: WebSocket, page: ChatPage) -> None:
    narrow = Narrow(page)
    async with websockets.connect(page.browser.address, max_size=None, ping_interval=None, compression=None, proxy=None) as chromium:

        async def out() -> None:
            while True:
                message = json.loads(await websocket.receive_text())
                if "sessionId" in message:  # to the page, not about which pages there are
                    page.acts(message.get("method", ""), message.get("params"))
                if (answer := narrow.outward(message)) is not None:
                    await websocket.send_text(json.dumps(answer))
                elif message.get("method") in narrow.SHOTS:
                    page.browser.task(shot(message))
                else:
                    if message.get("method") == "Target.activateTarget":
                        page.browser.task(page.show(message["params"]["targetId"]))
                    await chromium.send(json.dumps(message))

        async def shot(message: dict) -> None:
            taken = narrow.shots[message["id"]] = asyncio.get_running_loop().create_future()

            async def taking() -> None:
                await chromium.send(json.dumps(message))
                with contextlib.suppress(asyncio.TimeoutError):
                    await asyncio.wait_for(taken, 15)

            await page.shot(taking())

        async def back() -> None:
            async for raw in chromium:
                if (message := await narrow.inward(json.loads(raw))) is not None:
                    if "id" in message and page.agent is not None:
                        page.acts()
                    await websocket.send_text(json.dumps(message))

        tasks = [asyncio.create_task(out()), asyncio.create_task(back()), asyncio.create_task(page.over.wait())]
        try:
            await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
        finally:
            for task in tasks:
                task.cancel()
            for task in tasks:
                with contextlib.suppress(asyncio.CancelledError, WebSocketDisconnect, websockets.ConnectionClosed, RuntimeError):
                    await task


NOT_STARTED = "The browser was fetched, but it didn't start."


NO_SANDBOX = "Fire's browser can't run here: this system refuses it a sandbox. Nothing was downloaded, and trying again won't help."


def _instead() -> dict | None:
    """The package that brings the sandbox along, for a Fire that runs from an AppImage; None where there is none to get."""
    kind = desktop.package_kind() if desktop.app_format(os.environ.get("FIRE_UV")) == "appimage" else None
    return {"name": f".{kind}", "url": DESKTOP_DOWNLOADS} if kind else None


class NoBrowser(Exception):
    """It didn't start: the pane says so and waits for the person's Retry, and nothing tries again by itself."""


def mount(app, state_root, view_changes) -> None:
    browser = browser_of(state_root)
    pointed = Pointed(state_root)
    browser.waiting.append(lambda chat, **what: view_changes.publish("browser", value={"chat": chat, **what}))

    @app.websocket("/api/browser/pane")
    async def pane(websocket: WebSocket):
        chat = (websocket.query_params.get("chat") or "").strip()
        await websocket.accept()
        if not chat:
            return await websocket.close(code=1008)
        viewer = Viewer(far=getattr(getattr(app.state, "door", None), "name", "") == "phone")
        page = None

        async def show() -> None:
            while True:
                what = await viewer.next()
                if what == {"t": "ended"}:
                    return await websocket.close(code=1012)  # the pane's line comes back by itself
                await (websocket.send_bytes(what) if isinstance(what, bytes) else websocket.send_json(what))

        async def pick(said: dict) -> dict:
            """The thing the person pressed while pointing: its picture into the chat's own store, for the message box."""
            answer = {"t": "picked", "n": said.get("n"), "file": None}
            if (taken := await page.pick(said)) is None:
                return answer
            tag, note, picture = taken
            name = f"{tag}.png"
            kept = await app.state.keep_attachment(chat, name, picture)
            if not isinstance(kept, dict):
                return {**answer, "name": name, "error": json.loads(kept.body).get("error")}
            await asyncio.to_thread(pointed.keep, kept["path"], note)
            return {**answer, "name": name, "file": {"path": kept["path"], "name": kept["name"]}}

        async def hear(said: dict) -> None:
            try:
                if (answer := await (pick if said.get("t") == "pick" else page.hear)(said)) is not None:
                    viewer.say(**answer)
            except Refused as exc:
                logger.info("browser: %s: %s", said.get("t"), exc)

        async def coming() -> None:
            """How far the browser is, for the pane that waits for it, and the address it will be at."""
            said = None
            while said != 100:
                if (percent := await asyncio.to_thread(browser.programs.percent)) != said:
                    said = percent
                    viewer.say(t="fetching", percent=said, url=browser.kept.get(chat, ""))
                await asyncio.sleep(COMING_S)

        showing, waits = asyncio.create_task(show()), None
        try:
            if not browser.programs.all_here() and await browser.can_run():
                waits = asyncio.create_task(coming())
            try:
                page = await browser.chat(chat)
            except RuntimeError as exc:
                raise NoBrowser(exc) from exc  # past the line below, which is for a pane that left
            if waits is not None:
                waits.cancel()
            asks = websocket.query_params
            viewer.can = (asks.get("can") or "").split() or viewer.can
            with contextlib.suppress(KeyError, ValueError):  # the first picture is at the pane's size already
                viewer.size = tuple(float(asks[name]) for name in ("w", "h", "dots", "zoom"))
                await page.resize(*viewer.size)
            await page.join(viewer)
            while True:
                said = json.loads(await websocket.receive_text())
                if said.get("t") == "drawn":
                    page.drawn(viewer, int(said["n"]))
                    continue
                if said.get("t") == "look":
                    await page.look(viewer, bool(said["away"]))
                    continue
                if said.get("t") == "size":
                    viewer.size = tuple(float(said[name]) for name in ("w", "h", "dots", "zoom"))
                if said.get("k") == "down":
                    page.used_by(viewer)
                # Only the person's hands go in order. What waits for the page (a slow site, one that asks something or hangs)
                # goes beside them, or the next press, Stop and the answer would wait for it too.
                if said.get("t") in BESIDE:
                    browser.task(hear(said))
                else:
                    await hear(said)
        except (WebSocketDisconnect, RuntimeError):
            pass
        except Exception as exc:  # noqa: BLE001 - the pane hears that the browser didn't come, the log has why
            logger.warning("browser: %s", exc)
            with contextlib.suppress(Exception):
                instead = await asyncio.to_thread(_instead) if isinstance(exc.__cause__, NoSandbox) else None
                await websocket.send_json({"t": "failed", **({"instead": instead} if instead else {})})
                await websocket.close(code=1011)
        finally:
            showing.cancel()
            if waits is not None:
                waits.cancel()
            if page is not None:
                await page.leave(viewer)

    @app.websocket("/api/browser/agent")
    async def agent(websocket: WebSocket):
        # A tool server that serves several chats of an app sends the app's own id (fire_engine/surface.py, ``named``).
        chat = app.state.surface.named((websocket.query_params.get("chat") or "").strip())
        await websocket.accept()
        if not chat:
            return await websocket.close(code=1008)
        try:
            page = await browser.chat(chat)
            view_changes.publish("browser", value={"chat": chat})  # the window that shows this chat opens the tab
            await _agent(websocket, page)
        except (WebSocketDisconnect, RuntimeError, websockets.ConnectionClosed):
            pass
        except Exception as exc:  # noqa: BLE001
            logger.warning("browser: %s", exc)
        with contextlib.suppress(Exception):
            await websocket.close()

    @app.post("/api/browser/ready")
    async def ready(request: Request):
        """The programs are here, fetched now if need be, and the browser runs: an agent's browser call waits for this. An
        agent Orca runs says its chat (``chat``): one that Fire shows now, or whose page it opened before, else no."""
        asked = (json.loads(await request.body() or b"{}") or {}).get("chat")
        chat = None
        if asked:
            surface = app.state.surface
            chat = orca_chat_of(asked)
            seen = chat and ((page := browser.chats.get(chat)) and page.targets
                             or any(chat in surface.shows(door) for door in surface.open_doors()))
            if not seen:
                return JSONResponse({"ok": False, "error": "Fire doesn't show this chat."}, status_code=409)
        try:
            await browser.start()
        except NoSandbox:
            instead = await asyncio.to_thread(_instead)
            more = (f" It is so for Fire's AppImage only: with Fire's {instead['name']} the browser works, and the user's chats stay."
                    f" The user can get it at {instead['url']}") if instead else ""
            return JSONResponse({"ok": False, "error": NO_SANDBOX + more}, status_code=503)
        except Exception as exc:  # noqa: BLE001
            logger.warning("browser: it didn't start: %s", exc)
            error = NOT_STARTED if browser.programs.all_here() else why(exc, "The browser couldn't be fetched.")
            return JSONResponse({"ok": False, "error": error}, status_code=503)
        return {"ok": True, **({"chat": chat} if chat else {}), "helper": str(browser.programs.path("helper")), "folder": str(browser.folder), "sockets": str(browser.sockets)}

    @app.post("/api/browser/said")
    async def said(request: Request):
        """After an agent's call: what its page says, and the files it gave (``ChatPage.said``)."""
        asked = json.loads(await request.body())
        page = browser.chats.get(app.state.surface.named(str(asked["chat"])))
        return await page.said(float(asked["seconds"]), bool(asked.get("all"))) if page is not None else {}

    @app.post("/api/browser/close")
    async def close(chat: str):
        """The tab was closed: its page goes too."""
        if (page := browser.chats.get(chat)) is not None:
            await page.close()
        await browser.keep(chat, None)
        return {"ok": True}

    @app.post("/api/browser/files")
    async def files(request: Request, chat: str, id: str, name: str, last: int = 1, x: float | None = None, y: float | None = None):
        """One file the person picked for the page, or let go over it at a place (``last``: the page gets them all now)."""
        folder = browser.folder / "picked" / _plain(id)
        folder.mkdir(parents=True, exist_ok=True)
        place = folder / (Path(name).name or "file")
        size = 0
        with place.open("wb") as out:
            async for part in request.stream():
                size += len(part)
                if size > MOST_UPLOAD:
                    return JSONResponse({"ok": False}, status_code=413)
                await asyncio.to_thread(out.write, part)
        if last:
            page, paths = browser.chats.get(chat), [str(path) for path in sorted(folder.iterdir())]
            done = page is not None and await (page.chosen(id, paths) if x is None or y is None else page.dropped(x, y, paths))
            return {"ok": done}
        return {"ok": True}

    @app.get("/api/browser/image")
    async def image(chat: str, url: str):
        """A picture of the page the person copies or saves, under its own name."""
        page = browser.chats.get(chat)
        try:
            held = await page.image(url) if page is not None else None
        except Refused:
            held = None
        if not held:
            return JSONResponse({"ok": False}, status_code=404)
        name = Path(unquote(urlsplit(url).path)).name if url.startswith(("http:", "https:")) else ""
        kind = mimetypes.guess_type(name)[0] or ""
        if not kind.startswith("image/"):
            kind = next((kind for start, kind in IMAGES if held.startswith(start)), "image/png")
            name = (name or "image") + (mimetypes.guess_extension(kind) or ".png")
        return Response(held, media_type=kind, headers={"X-Content-Type-Options": "nosniff", "Cache-Control": "no-store",
                                                        "Content-Security-Policy": "default-src 'none'; sandbox",
                                                        "Content-Disposition": f"attachment; filename*=UTF-8''{quote(name, safe='')}"})

    @app.get("/api/browser/download/{guid}")
    async def download(guid: str):
        held = browser.downloaded(guid)
        if held is None or not held[0].is_file():
            return JSONResponse({"ok": False}, status_code=404)
        path, name = held
        return FileResponse(path, filename=name, media_type=mimetypes.guess_type(name)[0] or "application/octet-stream")

    bringing = asyncio.Lock()

    async def bring(request: Request, work):
        """A step of the person's own import. An agent is refused, and nothing of another browser is looked at before."""
        if _from_agent(request):
            return JSONResponse({"error": "This action is the user’s own; ask the user to choose it."}, status_code=403)
        try:
            async with bringing:
                return await work()
        except bring_over.NotBrought as exc:
            return {"error": str(exc)}
        except Exception as exc:  # noqa: BLE001 - the log has why, the person that it didn't come
            logger.warning("browser import: %s: %s", type(exc).__name__, exc)
            return {"error": "Could not import cookies."}

    @app.post("/api/browser/import/sources")
    async def import_sources(request: Request, chat: str):
        """The browsers on this machine, and the site the chat's page is on."""
        async def work():
            page = browser.chats.get(chat)
            site = await page.site() if page is not None else None
            return {"sources": await asyncio.to_thread(bring_over.sources), "site": site}
        return await bring(request, work)

    @app.post("/api/browser/import/sites")
    async def import_sites(request: Request, source: str):
        async def work():
            return {"sites": await asyncio.to_thread(bring_over.sites, source)}
        return await bring(request, work)

    @app.post("/api/browser/import")
    async def import_now(request: Request):
        async def work():
            asked = json.loads(await request.body())
            await browser.start()
            only = asked.get("sites")
            return await bring_over.bring(browser.cdp, str(asked["source"]), [str(site) for site in only] if only is not None else None)
        return await bring(request, work)

    @app.post("/api/browser/import/file")
    async def import_file(request: Request):
        async def work():
            await browser.start()
            return await bring_over.bring_file(browser.cdp, await request.body())
        return await bring(request, work)


def _plain(number: str) -> str:
    return "".join(letter for letter in number if letter.isalnum())[:32] or "x"
