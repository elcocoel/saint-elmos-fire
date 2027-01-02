"""The homes on every door: the guide at ``/connect/``, and the homes the engine found (Fire contract).

- ``GET /connect/``: the setup prompt for the person (``START.md``), with this door's own address filled in.
- ``GET /connect/<file>``: the rest of the guide's folder (``GUIDE.md``, ``llms.txt``, the templates, the examples and
  skeletons, ``contract.json``, ``schema/``, ``ahp-1.1.0/``, ``check.mjs``, ``kit-py/``), read-only.
- ``GET /api/homes``: every home, Orca first, with its state and what is switched on (passed and granted), and the
  setup message (``setup.message``, from ``START.md``) for the rail's "+" card. With homes off: Orca alone, no setup.
- ``GET /api/homes/<id>/tree``: one connected home's projects › workspaces › chats, shaped as ``/api/tree``.
- ``GET /api/homes/<id>/setup``: the agent's own chat (where it connected itself), read-only, for the progress card.
- ``POST /api/homes/<id>/disconnect``: remove an app's entry (the rail's right-click, apps.disconnect by voice); for
  Orca, built in, its switch goes off (fire_engine/orca_home.py).
- ``POST /api/homes/<id>/download``: install one of setup's other apps (``downloads`` in ``GET /api/homes``: a built-in
  bridge, not on this machine) with its vendor's installer, then connect it; the user's own Continue only.
- ``POST /api/homes/<id>/connect``: connect a built-in app (Orca again, or a shipped connection, Codex or Claude
  Code, found on this Mac: fire_engine/connections.py), from the "+" card; no paste, no check.
- ``POST /api/homes/front``: the apps on screen (``{"apps": [...]}``, the active pane's first), or the app the user
  clicked and then those (``clicked``): who connects first (fire_engine/homes/order.py). It starts no other app.
- ``GET /api/first-run``: the first run's facts (fire_engine/first_run.py): the Mac, its languages and voice sets, and
  whether this is a fresh Fire, which needs the homes listed here.
- ``/api/first-run/outside``: that first setup done from outside, by the ``setup`` command in the guide's installed
  folder (fire_engine/outside_setup.py).

``Runtime`` is the engine's one ``Homes`` plus its guide folder, made only when ``FIRE_DIR`` names a folder.
"""

from __future__ import annotations

import asyncio
import contextlib
import logging
from pathlib import Path

from fastapi import Request
from fastapi.responses import JSONResponse, PlainTextResponse, RedirectResponse, Response

from fire_engine import command_line_tools, first_run, mcp_connectors, mcp_registration, preview_mode, preview_settings, setup_command, window_mcp
from fire_engine.app_catalogue import says
from fire_engine.connections import Library, bridge_suggestions, rescan
from fire_engine.connection_setup import ConnectionSetup
from fire_engine.continuity import Continuity
from fire_engine.homes import said
from fire_engine.homes.connect import GENERATED, ConnectFolder, content_type
from fire_engine.homes.order import ConnectOrder, on_screen
from fire_engine.homes.supervisor import ORCA, Homes, connect_built_in, disconnect_built_in, fire_dir
from fire_engine.outside_setup import OutsideSetup
from fire_engine.rail_preferences import RailPreferences

logger = logging.getLogger(__name__)


def _address(request: Request) -> str:
    server = request.scope.get("server") or ("127.0.0.1", 8848)
    return f"http://127.0.0.1:{server[1]}"


def setup_message(start: str) -> str:
    """The message the person pastes: what START.md holds between its two rules (``---``), word for word."""
    lines = start.splitlines()
    rules = [i for i, line in enumerate(lines) if line.strip() == "---"]
    if len(rules) < 2:
        return start.strip()
    return "\n".join(lines[rules[0] + 1:rules[1]]).strip()


async def _rail_rows(preferences: RailPreferences | None, rows: list[dict], orca_home) -> list[dict]:
    mcp = mcp_connectors.enabled()
    if mcp:
        rows = [{**row, "sections": [section for section in row["sections"] if section["id"] != "mcp"]}
                if row.get("sections") else row for row in rows]
    rows = [{**row, "settings": {
        "commandLine": row["id"] in command_line_tools.PROGRAMS,
        "mcpRegistration": mcp and row["id"] in mcp_registration.APPS,
    }} for row in rows]
    if preferences is None:
        return rows
    return await asyncio.to_thread(preferences.project, rows, getattr(orca_home, "runtime_json", None))


class HomesModule:
    """A door's routes for the homes (``fire_engine.doors.Module``)."""

    name = "homes"

    def __init__(self, runtime: "Runtime") -> None:
        self.runtime = runtime

    def mount(self, app) -> None:
        folder = self.runtime.folder
        homes = self.runtime.homes
        app.state.world_homes = homes
        rail = app.state.rail_preferences = self.runtime.rail_preferences
        app.state.mcp_preferences = self.runtime.mcp_preferences
        app.state.mcp_registrations = self.runtime.mcp_registrations
        setup = self.runtime.setup

        @app.get("/connect", include_in_schema=False)
        async def connect_bare():
            return RedirectResponse("/connect/", status_code=307)

        @app.get("/connect/{path:path}", include_in_schema=False)
        async def connect_file(path: str, request: Request):
            rel = path or "START.md"
            if rel not in folder.files and rel not in ("files.txt", *GENERATED):
                if folder.is_folder(rel):  # a folder's URL lists its files, for a reader with only HTTP
                    return PlainTextResponse(folder.listing(rel.rstrip("/") + "/").decode(), headers={"Cache-Control": "no-cache"})
                return PlainTextResponse("Not found", status_code=404)
            return Response(folder.render(rel, _address(request)), media_type=content_type(rel),
                            headers={"Cache-Control": "no-cache"})

        @app.get("/api/homes")
        async def list_homes(request: Request):
            """Every home, Orca first; and the setup message for the rail's "+" card, with this door's address."""
            address = _address(request)
            fresh = request.headers.get("x-fire-rescan") == "1"
            if fresh:
                rescan()
            if homes.orca_home is not None:
                await homes.orca_home.refresh(force=fresh)
            rows = await setup.listing()
            listed = await _rail_rows(rail, rows, homes.orca_home)
            if preview_mode.on():  # apps whose settings the preview reads itself (fire_engine/preview_settings.py)
                known = {row.get("id") for row in listed}
                listed += [row for row in await asyncio.to_thread(preview_settings.homes) if row["id"] not in known]
            from fire_engine.connection_setup import recommended

            return {"homes": listed, "recommended": recommended(listed), "downloads": await setup.downloads(rows),
                    "setup": {"message": setup_message(folder.render("START.md", address).decode()),
                              "suggestions": await asyncio.to_thread(bridge_suggestions, rows),
                              "guide": f"{address}/connect/GUIDE.md"}}

        @app.post("/api/homes/front")
        async def homes_front(request: Request):
            body = await request.json()
            apps = body.get("apps") if isinstance(body, dict) else None
            homes.go_first(apps if isinstance(apps, list) else [], clicked=isinstance(body, dict) and body.get("clicked") is True)
            return {"ok": True}

        @app.get("/api/homes/{home_id}/setup")
        async def home_setup_chat(home_id: str):
            """The agent's own chat, read-only, for the rail's progress card (its newest messages)."""
            chat = await homes.setup_chat(home_id)
            if chat is None:
                return JSONResponse({"error": f"{home_id}'s bridge doesn't list its own chat yet"}, status_code=404)
            return chat

        @app.post("/api/homes/{home_id}/disconnect")
        async def disconnect_home(home_id: str, request: Request):
            """Remove an app's entry: its bridge stops and it leaves the panel (Orca, built in: its switch goes off)."""
            if says(home_id, "userConnects") and "authorization" in request.headers:
                return JSONResponse({"error": f"Use {said.name_of(home_id, None)}’s connection controls."}, status_code=403)
            await setup.cancel(home_id)
            status, body = homes.disconnect(home_id)
            return JSONResponse(body, status_code=status)

        @app.post("/api/homes/{home_id}/connect")
        async def connect_home(home_id: str, request: Request):
            """Connect a built-in app again (Orca): its bridge comes with Fire. Other apps' agents connect them."""
            if says(home_id, "userConnects") and "authorization" in request.headers:
                return JSONResponse({"error": f"Use {said.name_of(home_id, None)}’s setup button."}, status_code=403)
            status, body = await connect(home_id)
            return JSONResponse(body, status_code=status)

        async def connect(home_id: str) -> tuple[int, dict]:
            answer = await setup.connect(home_id)
            setup.changed()
            return answer

        @app.post("/api/homes/{home_id}/download")
        async def download_home(home_id: str, request: Request):
            """Install one of setup's other apps with its vendor's installer, then connect it: the user's Continue only."""
            origin = request.headers.get("origin")
            if (request.headers.get("x-fire-action") != "1" or "authorization" in request.headers
                    or request.url.hostname not in ("127.0.0.1", "localhost", "::1", "testserver")
                    or (origin and origin != str(request.base_url).rstrip("/"))):
                return JSONResponse({"error": "Use setup’s Continue."}, status_code=403)
            status, body = await setup.download(home_id)
            return JSONResponse(body, status_code=status)

        @app.post("/api/homes/{home_id}/action/{action}")
        async def home_action(home_id: str, action: str, request: Request):
            origin = request.headers.get("origin")
            if (request.headers.get("x-fire-action") != "1"
                    or (says(home_id, "userConnects") and "authorization" in request.headers)
                    or request.url.hostname not in ("127.0.0.1", "localhost", "::1", "testserver")
                    or (origin and origin != str(request.base_url).rstrip("/"))):
                return JSONResponse({"error": "Use this app’s setup button."}, status_code=403)
            if action == "start-orca" and "authorization" in request.headers:
                return JSONResponse({"error": "Use Try again in Fire."}, status_code=403)
            if action in ("handoff", "handoff-failed"):
                status, body = await setup.handoff(home_id, failed=action == "handoff-failed")
            else:
                status, body = await setup.act(home_id, action)
            setup.changed()
            return JSONResponse(body, status_code=status)

        @app.get("/api/homes/{home_id}/tree")
        async def home_tree(home_id: str, request: Request):
            lane = request.app.state.lane
            selected = lane.selected.session_id if lane.selected else None
            tree = homes.tree(home_id, selected=selected)
            if tree is None:
                return JSONResponse({"error": f"{home_id} is not connected", "projects": [], "selected": selected},
                                    status_code=404)
            layers = getattr(lane, "layers", None)
            if layers is not None:  # the closed fold, from the app's own x-saint-elmo/closed (when it offers close)
                tree = await layers.fill_tree(home_id, tree)
            return tree

        async def listing() -> list[dict]:
            if homes.orca_home is not None:
                await homes.orca_home.refresh()
            return await setup.listing()

        first_run.mount(app, listing, connect, from_outside=self.runtime.outside.holds)
        self.runtime.outside.mount(app)


class OrcaOnly:
    """A door's ``/api/homes`` when homes are off (no ``FIRE_DIR``): Orca alone when it's on this Mac, as a live
    engine with no other home answers, so a page never meets a 404 there (every e2e engine runs this way); and Orca's
    Disconnect and Connect, as with homes on."""

    name = "homes"

    def __init__(self, orca_home=None) -> None:
        self.orca_home = orca_home

    def mount(self, app) -> None:
        orca_home = self.orca_home
        voices = getattr(app.state, "chat_voices", None)
        rail = app.state.rail_preferences = RailPreferences(voices.state_root) if voices is not None else None
        app.state.mcp_preferences = mcp_connectors.Preferences(voices.state_root) if voices is not None else None
        app.state.mcp_registrations = mcp_registration.Registrations(voices.state_root) if voices is not None else None

        @app.get("/api/homes")
        async def list_homes():
            return {"homes": await _rail_rows(rail, await listing(), orca_home)}

        @app.post("/api/homes/front")
        async def homes_front():
            return {"ok": True}  # one app: no order to keep

        @app.post("/api/homes/{home_id}/disconnect")
        async def disconnect_home(home_id: str):
            status, body = disconnect_built_in(orca_home, home_id)
            return JSONResponse(body, status_code=status)

        @app.post("/api/homes/{home_id}/connect")
        async def connect_home(home_id: str):
            status, body = connect_built_in(orca_home, home_id)
            return JSONResponse(body, status_code=status)

        async def listing() -> list[dict]:
            if orca_home is None:
                return [dict(ORCA)]
            await orca_home.refresh()
            entry = orca_home.entry()
            return [entry] if entry else []

        async def connect(home_id: str) -> tuple[int, dict]:
            return connect_built_in(orca_home, home_id)

        @app.get("/api/first-run/outside")
        async def outside_status():
            return {"state": "none"}  # the page asks at every load; only an engine with homes is set up from outside

        first_run.mount(app, listing, connect)


class Runtime:
    """The engine's homes: the watcher and the guide's folder, shared by every door."""

    def __init__(self, root: Path, state_root: Path, *, address: str, orca_home=None, changes=None) -> None:
        self.root = Path(root)
        self.address = address
        self.rail_preferences = RailPreferences(state_root)
        self.mcp_preferences = mcp_connectors.Preferences(state_root)
        self.mcp_registrations = mcp_registration.Registrations(state_root)
        self.folder = ConnectFolder.assemble(self.root)
        # Codex and Claude Code ship with Fire (fire_engine/connections.py): found if present, one click
        # What was on screen when Fire was last left goes first, before the page says so (fire_engine/homes/order.py)
        self.homes = Homes(self.root, state_root, orca_home=orca_home, library=Library(self.root),
                           order=ConnectOrder(on_screen(Continuity(state_root).record)))
        self.homes.line_up()
        # Every chat a bridge starts gets Fire's window as MCP tools through Fire's door (fire_engine/window_mcp.py)
        self.homes.surface_url = address
        if mcp_connectors.enabled():
            self.homes.extra_bridge_env[window_mcp.MCP_PREFS_ENV] = str(self.mcp_preferences.path)
        from fire_engine.window_tools import WindowTools

        # Fire's window tools in every connected app's own settings, by default (fire_engine/window_tools.py)
        self.window_tools = WindowTools(self.root, self.homes.homes_dir, orca_home=orca_home)
        self._window_tools_task: asyncio.Task | None = None
        self._window_tools_wake = asyncio.Event()
        if orca_home is not None:
            orca_home.on_change(lambda _on: self._window_tools_wake.set())
        self.homes.on_entries_changed = self._window_tools_wake.set
        self.in_orca = None  # Fire's browser in Orca's own list of tool servers (fire_engine/browser/in_orca.py)
        self._in_orca_task: asyncio.Task | None = None
        if orca_home is not None and not orca_home.stand_in:
            from fire_engine.browser.in_orca import OrcaEntry
            from fire_engine.orca_rpc import OrcaRpc

            self.in_orca = OrcaEntry(self.root, address, orca_home, OrcaRpc(orca_home.runtime_json))
            orca_home.on_change(lambda _on: self.in_orca.wake.set())
        if changes is not None:
            self.homes.on_change = lambda: changes.publish("homes")
            self.homes.on_setup = lambda home: changes.publish(f"setup:{home}")
        self.window_tools.changed = lambda: self.homes.on_change()
        self.setup = ConnectionSetup(self.homes, changed=self.homes.on_change, tools=self.window_tools.answer)
        self.outside = OutsideSetup(state_root, self.setup, changed=lambda: changes and changes.publish("first-run"))

    def module(self) -> HomesModule:
        return HomesModule(self)

    def chat(self, orca):
        """The lane's chat: Orca's chats as before, a connected home's ``<home>~<id>`` through the contract."""
        from fire_engine.homes.chat import HomesChat

        return HomesChat(orca, self.homes)

    async def start(self) -> None:
        from fire_engine import window_tools

        # The stable launcher the apps' own settings name (fire_engine/window_tools.py): this engine's Python and door.
        window_tools.install_launcher(self.root, self.address,
                                      self.mcp_preferences.path if mcp_connectors.enabled() else None)
        target = self.folder.install(self.address, setup_command.programs(self.root, self.address))
        logger.info("homes: the guide is in %s; watching %s", target, self.homes.homes_dir)
        await self.homes.start()
        self._window_tools_task = asyncio.get_running_loop().create_task(
            self.window_tools.run(self._window_tools_wake), name="fire-window-tools")
        if self.in_orca is not None:
            self._in_orca_task = asyncio.get_running_loop().create_task(self.in_orca.run(), name="fire-browser-in-orca")
        self.setup.start()

    async def close(self) -> None:
        if self._window_tools_task is not None:
            self._window_tools_task.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await self._window_tools_task
        if self._in_orca_task is not None:
            self._in_orca_task.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await self._in_orca_task
        await self.outside.close()
        await self.setup.close()
        await self.homes.close()


def for_engine(doors, state_root: Path, *, orca_home=None, changes=None) -> Runtime | None:
    """The runtime when ``FIRE_DIR`` is set, else None (homes off). The installed guide names Fire's door."""
    root = fire_dir()
    if root is None:
        return None
    port = next((d.port for d in doors if d.kind == "fire"), doors[0].port)
    return Runtime(root, state_root, address=f"http://127.0.0.1:{port}", orca_home=orca_home, changes=changes)


__all__ = ["HomesModule", "Runtime", "for_engine"]
