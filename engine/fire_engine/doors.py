"""The doors: one engine process, one port per door.

A door is a page on a port: Fire on 8848, and any door another app in this checkout keeps (off by default:
see "doors kept in this checkout" below). Each door is a
full ``create_app``: Fire's API routes, plus its own page, Host/Origin guard, lane (its
selected chat and event stream), conversation voice socket and watch feeds, and its
modules. A lane costs nothing until a page selects a chat, which is when its poller starts.

Loaded once and shared by every door:
- the speech resources and their warm-up;
- the chat voices;
- the Orca connection (one ``OrcaChat`` with its 30-second workspace cache);
- the closed-chat memory, so a chat closed through one door shows as closed in every door's tree;
- the mic lease (fire_engine/lease.py): which door's page may use the mic and hear speech;
- ``state/``, which every piece reads from the same place.

One uvicorn server listens on every door's port. ``Engine`` is its ASGI app: it hands each
request to the door whose port it arrived on. That door's own guard still checks Host and
Origin, so a page on one port can never drive another door's routes. Every door also has the page's stream socket
(fire_engine/streams.py), which runs each of its streams through the guard of the door it came in on.

With no ``--door``, the engine serves Fire alone on 8848 (or ``FIRE_PORT``), as before.

A door the user keeps on this machine (not one of this repo's) can be registered in Fire's data folder: one file per
door in ``<FIRE_DIR>/doors/``. The engine serves each at start, and opens and closes them while it runs as their files
come and go, on its own listener per door: so a running Fire, the installed one too, gains a door without a restart, and
every door has the same voice, agents and window tool behind it (see "doors in the data folder" below).

The phone door (fire_engine/phone_door.py) is one more door of Fire's kind, on the LAN over TLS, off until Fire's window
turns it on: its own server and guard (a paired device's token), built the first time it goes on.
"""

from __future__ import annotations

import asyncio
import logging
import os
import tempfile
import time
from collections import deque
from collections.abc import Callable, Sequence
from contextlib import AsyncExitStack
from dataclasses import dataclass, field, replace
from pathlib import Path
from typing import Any, Literal, Protocol

from fastapi.responses import PlainTextResponse

from fire_engine import door_processes, notify_away, streams

logger = logging.getLogger(__name__)

ROOT = Path(__file__).resolve().parents[2]  # the fire repo root


class Module(Protocol):
    """A door's extra routes (another app's own, from its door file).

    ``mount`` adds routes to the door's app; it runs before the page routes, so the page's
    catch-all never shadows them. ``close``, if the module has one, runs when the door shuts down.
    """

    name: str

    def mount(self, app: Any) -> None: ...


# Module factories by name. Each is called once per door that names it, with the engine,
# so a module can use the shared pieces (the Orca connection). A door's own file adds its factory here when the door
# is first served (module_factory).
MODULES: dict[str, Callable[["Engine"], Module]] = {}


@dataclass(frozen=True)
class DoorKind:
    """One row of the registry: what a door is unless the command line says otherwise."""

    name: str
    port: int
    page_env: str  # the setting that overrides the page folder (absolute, or relative to the repo root)
    page: str  # the page folder, relative to the repo root
    modules: tuple[str, ...] = ()
    on_by_default: bool = False


REGISTRY: dict[str, DoorKind] = {
    "fire": DoorKind("fire", 8848, "FIRE_WEB_DIST", "apps/fire/dist", on_by_default=True),
}


# ── doors kept in this checkout ─────────────────────────────────────────────
# An app in this checkout that is a door of the engine but not part of Fire keeps its door beside its code:
# ``apps/<app>/door/door.json``, {"name": "<name>", "port": <port>, "page_env": "<setting>", "page": "<page folder,
# relative to the repo root>", "module": "<.py file beside door.json>"} ("page_env" and "module" optional). The module
# file defines ``make(engine) -> Module``, loaded once, when a door that names it is served. Served only when asked
# (``--door <name>=<port>``); an app that is not in the checkout (Fire's installed payload, the public repository) has
# no such door. A shipped door's name can't be taken, and a wrong file is skipped with a warning, never fatal.
CHECKOUT_DOORS = "apps/*/door/door.json"
_checkout_cache: dict[Path, tuple[dict[str, DoorKind], dict[str, Path]]] = {}


def _checkout(root: Path | None = None) -> tuple[dict[str, DoorKind], dict[str, Path]]:
    import json

    root = ROOT if root is None else root
    if root in _checkout_cache:
        return _checkout_cache[root]
    kinds: dict[str, DoorKind] = {}
    files: dict[str, Path] = {}
    for spec_file in sorted(root.glob(CHECKOUT_DOORS)):
        try:
            entry = json.loads(spec_file.read_text())
        except (OSError, ValueError):
            entry = None
        entry = entry if isinstance(entry, dict) else {}
        name, port, page = entry.get("name"), entry.get("port"), entry.get("page")
        page_env, module = entry.get("page_env"), entry.get("module")
        ok = (isinstance(name, str) and name.isidentifier() and name not in REGISTRY and name not in kinds
              and isinstance(port, int) and 0 < port < 65536 and isinstance(page, str) and page.strip()
              and (page_env is None or (isinstance(page_env, str) and page_env.isidentifier()))
              and (module is None or (isinstance(module, str) and module.endswith(".py") and "/" not in module
                                      and (spec_file.parent / module).is_file())))
        if not ok:
            logger.warning("engine: %s: skipping a wrong door file", spec_file.relative_to(root))
            continue
        modules: tuple[str, ...] = ()
        if module:
            files[f"door:{name}"] = spec_file.parent / module
            modules = (f"door:{name}",)
        kinds[name] = DoorKind(name, port, page_env or f"FIRE_{name.upper()}_WEB_DIST", page, modules=modules)
    _checkout_cache[root] = (kinds, files)
    return kinds, files


# ── private doors ───────────────────────────────────────────────────────────
# A door that is not one of this repo's (one the user keeps on this machine, outside the public set) is named in a JSON
# file at the path FIRE_PRIVATE_DOORS gives: {"<name>": {"port": <port>, "page": "<absolute page folder>",
# "module": "<absolute .py file>"}} ("module" optional). The module file defines ``make(engine) -> Module``; it is
# loaded once, when a door that names it is served. Off unless the setting is there; a shipped door's name can't be
# taken, and a wrong entry is skipped with a warning, never fatal. Nothing of a private door is in this repo.
PRIVATE_ENV = "FIRE_PRIVATE_DOORS"
_private_cache: dict[str, tuple[dict[str, DoorKind], dict[str, Path]]] = {}


def _private(env: dict | None = None) -> tuple[dict[str, DoorKind], dict[str, Path]]:
    import json

    raw = ((os.environ if env is None else env).get(PRIVATE_ENV) or "").strip()
    if not raw:
        return {}, {}
    if raw in _private_cache:
        return _private_cache[raw]
    log = logging.getLogger(__name__)
    kinds: dict[str, DoorKind] = {}
    files: dict[str, Path] = {}
    try:
        wanted = json.loads(Path(raw).expanduser().read_text())
    except (OSError, ValueError):
        log.warning("engine: %s names no readable file; no private doors", PRIVATE_ENV)
        wanted = {}
    for name, entry in (wanted.items() if isinstance(wanted, dict) else []):
        entry = entry if isinstance(entry, dict) else {}
        port, page, module = entry.get("port"), entry.get("page"), entry.get("module")
        ok = (isinstance(name, str) and name.isidentifier() and name not in REGISTRY
              and isinstance(port, int) and 0 < port < 65536
              and isinstance(page, str) and Path(page).is_absolute()
              and (module is None or (isinstance(module, str) and Path(module).is_absolute() and module.endswith(".py"))))
        if not ok:
            log.warning("engine: %s: skipping %r", PRIVATE_ENV, name)
            continue
        modules: tuple[str, ...] = ()
        if module:
            files[f"private:{name}"] = Path(module)
            modules = (f"private:{name}",)
        kinds[name] = DoorKind(name, port, f"FIRE_{name.upper()}_WEB_DIST", page, modules=modules)
    _private_cache[raw] = (kinds, files)
    return kinds, files


def _private_kinds(env: dict | None = None) -> dict[str, DoorKind]:
    return _private(env)[0]


def kind_of(name: str, env: dict | None = None) -> DoorKind | None:
    """A door's kind: a shipped one (REGISTRY), else one kept in this checkout (apps/*/door/door.json), else a private
    one (FIRE_PRIVATE_DOORS)."""
    return REGISTRY.get(name) or _checkout()[0].get(name) or _private_kinds(env).get(name)


def module_factory(name: str) -> Callable[["Engine"], Module]:
    """A module's factory by name: one already loaded (MODULES), else a door's own file, loaded once."""
    if name in MODULES:
        return MODULES[name]
    path = _checkout()[1].get(name) or _private()[1].get(name)
    if path is None:
        raise KeyError(f"no module called {name!r}")
    MODULES[name] = _load_make(name.split(":", 1)[1], path)
    return MODULES[name]


def _load_make(name: str, path: Path) -> Callable[..., Module]:
    """A private door's module file: its ``make``."""
    import importlib.util

    spec = importlib.util.spec_from_file_location(f"fire_private_door_{name}", path)
    if spec is None or spec.loader is None:
        raise ImportError(f"{name}: {path} can't be loaded")
    loaded = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(loaded)
    return loaded.make


# ── doors in the data folder ────────────────────────────────────────────────
# ``<FIRE_DIR>/doors/<name>.json``: {"port": <port>, "page": "<absolute page folder>", "module": "<absolute .py file>",
# "config": {...}, "title": "<name said in notices>", "processes": [...]} (all but "port" and "page" optional). The
# module file defines ``make(engine)``, or ``make(engine, config)`` when the entry has a config. "processes" names the
# programs the door needs: the engine starts them with the door, keeps them running and stops them when it closes
# (fire_engine/door_processes.py); what happens to them reaches Fire's notifications (``Engine.notify``). "alerts"
# declares the kinds of alert the door says, {what: {"label", "away"}}: the user picks in Fire's notification settings
# which reach them away from this machine (fire_engine/notify_away.py), "away" being the door's suggestion. Whoever keeps the door writes its file to open it and removes it
# to close it; the engine looks at the folder every FOLLOW_S and opens, reopens (a changed file) or closes doors to match.
# These are browser doors: a plain browser opens them (Host and Origin checked, as on every door; the native shell's
# session cookie is not asked for). A wrong file, a name or port already served, or a port another program holds is
# skipped with one warning, never fatal. Nothing of such a door is in this repo.
FOLDER = "doors"
FOLLOW_S = 2.0
FOLDER_RETRY_S = 30.0  # a door that could not open (its port taken) is tried again this often, and when its file changes


@dataclass(frozen=True)
class FolderDoor:
    door: Door
    module: Path | None
    config: dict | None
    stamp: tuple[int, int]  # its file's (mtime_ns, size): a change reopens the door
    processes: tuple = ()   # fire_engine/door_processes.Spec, in start order
    title: str | None = None
    alerts: dict | None = None  # {what: {"label", "away"}} (fire_engine/notify_away.py)


def door_folder(env: dict | None = None) -> Path | None:
    raw = ((os.environ if env is None else env).get("FIRE_DIR") or "").strip()
    return Path(raw).expanduser() / FOLDER if raw else None


def read_folder(folder: Path | None, *, warned: set | None = None) -> dict[str, FolderDoor]:
    """The doors the folder names now, by name. ``warned``: files already warned about (by name and stamp)."""
    import json

    found: dict[str, FolderDoor] = {}
    if folder is None or not folder.is_dir():
        return found
    for path in sorted(folder.glob("*.json")):
        name = path.stem
        try:
            stat = path.stat()
            stamp = (stat.st_mtime_ns, stat.st_size)
            entry = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            continue  # half written, or gone: looked at again next time
        entry = entry if isinstance(entry, dict) else {}
        port, page, module, config = entry.get("port"), entry.get("page"), entry.get("module"), entry.get("config")
        title = entry.get("title")
        processes = door_processes.parse(entry["processes"]) if "processes" in entry else ()
        alerts = notify_away.parse_alerts(entry["alerts"]) if "alerts" in entry else {}
        ok = (name.isidentifier() and name not in REGISTRY and name != "phone"
              and processes is not None and alerts is not None and (title is None or isinstance(title, str) and 0 < len(title) <= 40)
              and isinstance(port, int) and not isinstance(port, bool) and 0 < port < 65536
              and isinstance(page, str) and Path(page).is_absolute()
              and (module is None or (isinstance(module, str) and Path(module).is_absolute() and module.endswith(".py")))
              and (config is None or isinstance(config, dict)))
        if not ok:
            if warned is None or (name, stamp) not in warned:
                logger.warning("engine: %s/%s is not a door entry; skipped", FOLDER, path.name)
                if warned is not None:
                    warned.add((name, stamp))
            continue
        door = Door(name=name, kind=name, port=port, web_dist=Path(page), browser=True)
        found[name] = FolderDoor(door, Path(module) if module else None, config, stamp, processes, title, alerts)
    return found


@dataclass(frozen=True)
class Door:
    """A door as the engine serves it. ``name`` is unique per engine: the kind's name, or
    ``kind@port`` when one kind is served on several ports."""

    name: str
    kind: str
    port: int
    web_dist: Path
    modules: tuple[Any, ...] = field(default=())  # module names (see MODULES) or module objects
    browser: bool = False  # dev only (doors.json): Host and Origin are checked, the shell's session cookie is not


def page_folder(kind: DoorKind) -> Path:
    """The door's page folder: its setting (absolute, or relative to the repo root), else the registry's."""
    raw = os.environ.get(kind.page_env, "").strip()
    if raw:
        return Path(raw) if Path(raw).is_absolute() else ROOT / raw
    return ROOT / kind.page


def make_door(kind_name: str, port: int | None = None, *, name: str | None = None) -> Door:
    kind = kind_of(kind_name)
    if kind is None:
        known = ", ".join(sorted({*REGISTRY, *_checkout()[0], *_private_kinds()}))
        raise ValueError(f"{kind_name!r} is not a door (known doors: {known})")
    return Door(name=name or kind.name, kind=kind.name, port=kind.port if port is None else port,
                web_dist=page_folder(kind), modules=kind.modules)


def default_doors(port: int | None = None) -> list[Door]:
    """The doors that are on by default: Fire alone, on ``port`` (else FIRE_PORT, else 8848)."""
    if port is None:
        port = int(os.environ.get("FIRE_PORT") or REGISTRY["fire"].port)
    return [make_door(k.name, port if k.name == "fire" else None) for k in REGISTRY.values() if k.on_by_default]


def extra_doors(env: dict | None = None) -> list[Door]:
    """The doors the data folder asks for beyond Fire: ``<FIRE_DIR>/doors.json``, e.g.
    ``{"myapp": {"port": 8847, "page": "/path/to/apps/myapp/dist", "browser": true}}`` ("page" optional: else the registry's;
    "browser": a door with no native shell yet answers a plain browser: Host and Origin checked, no session cookie).
    Off unless that file exists; a missing, unreadable or wrong file means Fire alone, as ever. Never in a normal install."""
    import json
    import logging
    raw = ((os.environ if env is None else env).get("FIRE_DIR") or "").strip()
    if not raw:
        return []
    try:
        wanted = json.loads((Path(raw).expanduser() / "doors.json").read_text())
    except FileNotFoundError:
        return []
    except (OSError, ValueError):
        logging.getLogger(__name__).warning("engine: doors.json is unreadable; serving Fire alone")
        return []
    doors: list[Door] = []
    for name, entry in (wanted.items() if isinstance(wanted, dict) else []):
        kind = kind_of(name)
        entry = entry if isinstance(entry, dict) else {}
        port = entry.get("port", kind.port if kind else None)
        if kind is None or kind.on_by_default or not isinstance(port, int) or not 0 < port < 65536:
            logging.getLogger(__name__).warning("engine: doors.json: skipping %r", name)
            continue
        door = make_door(name, port)
        page = entry.get("page")
        if isinstance(page, str) and page.strip():
            path = Path(page.strip()).expanduser()
            door = replace(door, web_dist=path if path.is_absolute() else ROOT / path)
        if entry.get("browser") is True:
            door = replace(door, browser=True)
        doors.append(door)
    return doors


def parse_doors(values: Sequence[str]) -> list[Door]:
    """``["fire=8848", "myapp=8847"]`` -> doors. One kind may appear on several ports."""
    doors: list[Door] = []
    for value in values:
        kind_name, sep, port_text = value.partition("=")
        kind_name = kind_name.strip()
        if not sep or not port_text.strip().isdigit():
            raise ValueError(f"--door wants NAME=PORT, as in fire=8848 (got {value!r})")
        port = int(port_text)
        if not 0 < port < 65536:
            raise ValueError(f"{port} is not a port")
        taken = any(d.kind == kind_name for d in doors)
        doors.append(make_door(kind_name, port, name=f"{kind_name}@{port}" if taken else None))
    check_doors(doors)
    return doors


def check_doors(doors: Sequence[Door]) -> None:
    if not doors:
        raise ValueError("the engine needs at least one door")
    ports = [d.port for d in doors]
    if len(set(ports)) != len(ports):
        raise ValueError(f"two doors on one port: {sorted(p for p in ports if ports.count(p) > 1)[0]}")
    names = [d.name for d in doors]
    if len(set(names)) != len(names):
        raise ValueError(f"two doors named {sorted(n for n in names if names.count(n) > 1)[0]!r}")


@dataclass
class MountedDoor:
    door: Door
    asgi: Any  # the door's guard, wrapping its app
    app: Any  # the door's FastAPI app (app.state.lane, .voice, .watches, ...)


class Engine:
    """The ASGI app for every door's port: shared pieces once, one ``create_app`` per door."""

    def __init__(
        self,
        doors: Sequence[Door],
        *,
        resources: Any = None,
        chat_voices: Any = None,
        orca: Any = None,
        allowed: set[str] | None | Literal["env"] = "env",
        warm: bool = True,
        phone: Any = "env",
        folder: Path | None | Literal["env"] = "env",
    ) -> None:
        from fire_engine.chat_lifecycle import ChatLifecycle
        from fire_engine.chat_voices import ChatVoices
        from fire_engine.lane import allowed_chats_from_env
        from fire_engine.lease import MicLease
        from fire_engine.orca_chat import OrcaChat
        from fire_engine.resources import Resources

        check_doors(doors)
        allowed = allowed_chats_from_env() if allowed == "env" else allowed
        self.resources = resources if resources is not None else Resources()
        self.chat_voices = chat_voices if chat_voices is not None else ChatVoices()
        from fire_engine.chatterbox import ChatterboxVoices

        # The Chatterbox box's per-chat voices, beside chat_voices.json (fire_engine/chatterbox.py).
        self.chatterbox_voices = ChatterboxVoices(self.chat_voices.state_root)
        from fire_engine.chat_speech import ChatSpeech

        # The voice picker: each chat's language and engine, for every door (fire_engine/chat_speech.py).
        from fire_engine import voice_engines

        # Every voice engine's store (fire_engine/voice_engines.py), one per file, shared by every door.
        self.chat_speech = ChatSpeech(voice_engines.stores(self.chat_voices.state_root, kokoro=self.chat_voices,
                                                           chatterbox_voices=self.chatterbox_voices),
                                      self.chat_voices.state_root)
        from fire_engine.orca_home import GatedOrcaChat, GatedRpc, OrcaHome
        from fire_engine.orca_rpc import OrcaRpc

        # Orca as an app like any other (fire_engine/orca_home.py): found if present, Disconnect and Connect again, and
        # Fire runs without it. Every Orca call goes through the one gated rpc; an Orca handed in (tests) stands in.
        self.orca_home = OrcaHome(self.chat_voices.state_root, stand_in=orca is not None)
        inner = orca if orca is not None else OrcaChat(GatedRpc(OrcaRpc(self.orca_home.runtime_json), self.orca_home))
        self.orca = GatedOrcaChat(inner, self.orca_home)
        from fire_engine.models_on_machine import Models
        from fire_engine.view_changes import ViewChanges

        from fire_engine.voice_staging import Boxes

        self.view_changes = ViewChanges()
        # What waits in every door's message boxes: words heard through one door take a picture waiting in another.
        self.boxes = Boxes(on_gone=lambda door: self.view_changes.publish("attachments", door))
        self.models = Models(self.resources, self.chat_voices.state_root)
        self._last_orca_row = None
        self.lifecycle = ChatLifecycle()
        from fire_engine.hidden_chats import HiddenChats

        # One hidden set for every door (fire_engine/hidden_chats.py), in the engine's state folder.
        self.hidden_chats = HiddenChats(self.chat_voices.state_root)
        self.lease = MicLease()  # the mic lease across doors (fire_engine/lease.py)
        from fire_engine.phone_door import PhoneDoor, PhoneRoutes, PhoneSettings

        # The phone door (fire_engine/phone_door.py): Fire on a paired phone over the LAN, off until Fire's window (or
        # FIRE_PHONE=1) turns it on. ``phone``: "env" (the settings from the environment), settings, or None.
        settings = PhoneSettings.from_env() if phone == "env" else phone
        self.phone = None
        self.phone_mounted: MountedDoor | None = None
        if settings is not None and settings.enabled and any(d.kind == "fire" for d in doors):
            self.phone = PhoneDoor(self.chat_voices.state_root / "phone", self._build_phone_app, settings=settings,
                                   changed=lambda: self.view_changes.publish("phone"), removed=self._phone_removed)
        self.phone_notify = None
        if self.phone is not None:
            from fire_engine.fire_notifications import Preferences
            from fire_engine.phone_notify import PhoneNotify

            # Notifications on a phone that has Fire closed, for the phones whose person turned them on.
            self.phone_notify = PhoneNotify(
                self.phone, state=self._chat_state, tree=self._chat_tree,
                settings=Preferences(self.chat_voices.state_root).read, on_screen=lambda: self.shows("phone"),
                talking=lambda: self.phone_mounted is not None and self.phone_mounted.app.state.voice.ws is not None)
        from fire_engine.surface import SurfaceRelay

        # One relay for every door's open pages; an unqualified command reaches the lease's door.
        self.surface = SurfaceRelay(self.lease, doors=[d.name for d in doors] + (["phone"] if self.phone else []),
                                    # A browser-only dev door is not the native shell's: left out, its links open in the browser.
                                    origins={d.name: f"http://127.0.0.1:{d.port}" for d in doors if not d.browser})
        from fire_engine.speech_log import SpeechLog

        self.speech_log = SpeechLog()  # replay: one log for every door (fire_engine/speech_log.py)
        from fire_engine.heard import HeardMarks

        self.heard = HeardMarks()  # replay R2: one set of unheard marks for every door (fire_engine/heard.py)
        self.shell_authenticated = bool(os.environ.get("FIRE_SESSION_SECRET"))
        self.warm = warm
        from fire_engine.homes.routes import for_engine

        # The Fire contract's homes: the guide at /connect/, the registry watcher, the bridges and the
        # engine's own check, for every door. Off unless FIRE_DIR names a folder (fire_engine/homes/).
        self.homes = for_engine(doors, self.chat_voices.state_root, orca_home=self.orca_home, changes=self.view_changes)
        lane_chat = self.homes.chat(self.orca) if self.homes is not None else self.orca
        # Every layer for any app (fire_engine/homes/layers.py): one router to the connected homes' capabilities.
        from fire_engine.homes.layers import Layers

        from fire_engine.app_defaults import AppDefaults

        # Fire's own default model and effort per app (fire_engine/app_defaults.py), one file for every door.
        self.layers = Layers(self.homes.homes, AppDefaults(self.chat_voices.state_root)) if self.homes is not None else None
        if self.layers is not None:
            lane_chat.layers = self.layers  # a send's attachments: the paths this engine's uploads stored per chat
        from fire_engine.chat_roles import ChatRoles
        from fire_engine.companion_projection import CompanionProjection

        self.opening = None  # this launch's splash (fire_engine/opening.py): only with a shell, whose splash it is
        fire = next((d for d in doors if d.kind == "fire"), None)
        if self.shell_authenticated and self.homes is not None and not self.orca_home.stand_in and fire is not None:
            from fire_engine.continuity import Continuity
            from fire_engine.opening import Opening

            self.opening = self.surface.opening = Opening(
                self.chat_voices.state_root, os.environ["FIRE_SESSION_SECRET"],
                Continuity(self.chat_voices.state_root).record, door=fire.name)
        self.projection = None if self.orca_home.stand_in else CompanionProjection(
            orca=self.orca, homes=self.homes.homes if self.homes else None, layers=self.layers, chat=lane_chat,
            lifecycle=self.lifecycle, roles=ChatRoles.shared(self.chat_voices.state_root), hidden=self.hidden_chats,
            heard=self.heard, allowed=allowed,
        )
        self.surface.shows = self.shows
        self.surface.names = self.homes.homes.chat_named if self.homes else None
        self.by_port: dict[int, MountedDoor] = {}
        self.by_name: dict[str, MountedDoor] = {}
        self._lane_chat, self._allowed = lane_chat, allowed
        # The data folder's doors (``<FIRE_DIR>/doors/``), opened and closed while the engine runs. ``folder``: "env"
        # (FIRE_DIR's), a folder, or None (none).
        self.folder = door_folder() if folder == "env" else folder
        self._opened: dict[str, AsyncExitStack] = {}  # every door opened while running, by name: its way out
        self._from_folder: dict[str, FolderDoor] = {}
        self._folder_warned: set = set()
        self._folder_failed: dict[str, tuple[tuple[int, int], float]] = {}  # name -> (stamp, when): retried later
        self._agent_token: bytes | None = None
        self.door_processes: dict[str, door_processes.DoorProcesses] = {}  # by door: the programs each keeps running
        self.door_alerts: dict[str, list[dict]] = {}  # by door: the kinds of alert it says (notify_away.kinds_of)
        self.door_titles: dict[str, str] = {}
        self.away = notify_away.Away(self.chat_voices.state_root)
        self._said_away: deque = deque(maxlen=256)  # the alerts said lately: one sent away once, however often said
        self._away_tasks: set = set()
        self._quitting = False
        for door in doors:
            # The phone door's routes on the loopback Fire door(s) only: Fire's window pairs and removes phones there.
            extra = [PhoneRoutes(self.phone)] if self.phone is not None and door.kind == "fire" else []
            mounted = self._mount(door, extra)
            self.by_port[door.port] = mounted
            self.by_name[door.name] = mounted
        self.orca_home.on_change(self._orca_switched)

    def _mount(self, door: Door, extra: Sequence[Any] = ()) -> MountedDoor:
        from fire_engine.app import create_app
        from fire_engine.homes.routes import OrcaOnly
        from fire_engine.lane import ChatLane

        lane = ChatLane(self._lane_chat, allowed=self._allowed, require_owner=True)
        lane.lifecycle = self.lifecycle
        lane.layers = self.layers
        lane.hidden_chats = self.hidden_chats
        if self.phone_notify is not None:
            lane.person_wrote = lambda chat: self.phone_notify.wrote(chat, door.name)
        modules = [module_factory(m)(self) if isinstance(m, str) else m for m in door.modules] + list(extra)
        # /api/homes on every door: with homes off it answers Orca alone (no 404 for the page).
        modules.append(self.homes.module() if self.homes is not None else OrcaOnly(self.orca_home))
        if self.projection is not None:
            modules.append(self.projection)
        modules.append(streams.Module())  # the page's event streams on one socket, off the browser's six connections
        if door.kind == "fire" and door.name != "phone" and os.environ.get("FIRE_NOTIFICATIONS") != "off":
            from fire_engine.fire_notifications import Module as Notifications

            modules.append(Notifications(self.phone_notify.happened) if self.phone_notify is not None else Notifications())
        if door.name == "phone" and self.phone_notify is not None:
            modules.append(self.phone_notify)
        guard, app = create_app(
            port=door.port, lane=lane, resources=self.resources, warm=False, chat_voices=self.chat_voices,
            web_dist=door.web_dist, modules=modules, owns_resources=False, name=door.name, lease=self.lease,
            speech_log=self.speech_log, heard=self.heard, chatterbox_voices=self.chatterbox_voices,
            chat_speech=self.chat_speech, surface=self.surface, browser=door.browser,
            view_changes=self.view_changes, models=self.models, boxes=self.boxes,
        )
        app.state.door = door
        app.state.orca_home = self.orca_home
        app.state.connect_order = self.homes.homes.order if self.homes is not None else None
        app.state.away = self.away                # Fire's notification settings: the away channel and its kinds
        app.state.door_alerts = self.door_alerts
        return MountedDoor(door, guard, app)

    def _chat_state(self, item) -> str | None:
        """working, blocked, idle or done: a chat's state now, as its list row has it. None when it can't be known."""
        from fire_engine import orca_live
        from fire_engine.homes.supervisor import split_chat_id, tree_state

        if (split := split_chat_id(item.chat)) is None:
            live = orca_live.hub()
            word = ((live.state.status.get(item.chat) if live is not None else None) or {}).get("status")
            return "blocked" if word == "attention" else word
        home = self.homes.homes.homes.get(split[0]) if self.homes is not None else None
        summary = home.link.sessions.get(split[1]) if home is not None and home.link is not None else None
        return tree_state(summary)[0] if summary is not None else None

    async def _chat_tree(self, home: str) -> dict | None:
        if self.projection is None:
            return None
        return ((await self.projection.projection.snapshot()).get("trees") or {}).get(home)

    def _phone_removed(self, device_id: str) -> None:
        """A paired device removed: what the engine kept for it goes too."""
        from fire_engine import pane_layout

        self.hidden_chats.forget_device(device_id)
        pane_layout.store(self.chat_voices.state_root).forget_device(device_id)

    def _build_phone_app(self):
        """The phone door's app, the first time it goes on: Fire's page and API, its own lane, the shared pieces.
        Its guard is fire_engine/phone_door.py's PhoneGuard, not the loopback guard create_app returns."""
        fire = next(m.door for m in self.by_port.values() if m.door.kind == "fire")
        self.phone_mounted = self._mount(Door(name="phone", kind="fire", port=self.phone.port, web_dist=fire.web_dist))
        return self.phone_mounted.app

    def _orca_switched(self, on: bool) -> None:
        """Orca disconnected: every door's lane lets go of an Orca chat it had selected (its page's lane empties, its
        turns stop speaking), as when that chat's app leaves."""
        from fire_engine import orca_live

        orca_live.follow(on)  # its server and live connection run only while it is connected
        self._publish_orca_change()
        if on:
            return
        from fire_engine.homes.supervisor import split_chat_id

        for mounted in [*self.by_port.values(), *([self.phone_mounted] if self.phone_mounted else [])]:
            lane = mounted.app.state.lane
            if lane.selected is not None and split_chat_id(lane.selected.session_id) is None:
                asyncio.get_running_loop().create_task(lane.deselect())

    def _publish_orca_change(self) -> None:
        if self.homes is not None and self.orca_home.status() == "open":
            self.homes.homes.order.done("orca")  # the next app's turn to connect
        row = self.orca_home.entry()
        if row != self._last_orca_row:
            self._last_orca_row = row
            self.view_changes.publish("homes")

    def _orca_view_frame(self, hub, frame: dict) -> None:
        kind = frame.get("type")
        if kind in ("status", "runtime", "connection", "availability"):
            self._publish_orca_change()
        if kind == "workspaces":
            self.view_changes.publish("workspaces")

    @property
    def doors(self) -> list[Door]:
        return [m.door for m in self.by_port.values()]

    def shows(self, name: str) -> set[str]:
        """The chats a door's page shows now, as Fire's list names them: its selected chat and its watched panes."""
        mounted = self.by_name.get(name) or (self.phone_mounted if name == "phone" else None)
        if mounted is None:
            return set()
        state = mounted.app.state
        shown = set(getattr(getattr(state, "watches", None), "watches", None) or ())
        selected = getattr(getattr(state, "lane", None), "selected", None)
        if selected is not None:
            shown.add(selected.session_id)
        return shown

    # ── doors opened while the engine runs ──────────────────────────────────

    async def open_door(self, door: Door, modules: Sequence[Any] = (), processes: tuple = (),
                        title: str | None = None, alerts: dict | None = None) -> MountedDoor:
        """Serves one more door now: its programs start (``processes``, fire_engine/door_processes.py), its app (and
        modules) start, then its own listener on its port. Closing it stops them in reverse: the listener, the app,
        then the programs."""
        if door.port in self.by_port or door.name in self.by_name or door.name == "phone":
            raise ValueError(f"{door.name} or port {door.port} is already served")
        kept = None
        if processes:
            where = door_processes.run_dir(self.folder, door.name) if self.folder is not None else \
                Path(tempfile.gettempdir()) / "fire-door-processes" / door.name
            kept = door_processes.DoorProcesses(door.name, processes, where,
                                                notify=lambda event: self._process_notice(door.name, title, event))
            modules = (*modules, _ProcessRoutes(kept))
        stack = AsyncExitStack()
        try:
            stack.callback(self.surface.withdraw, door.name)
            mounted = self._mount(replace(door, modules=tuple(modules)))
            self.door_alerts[door.name] = notify_away.kinds_of(door.name, title, alerts, bool(processes))
            self.door_titles[door.name] = title or door.name
            stack.callback(self.door_alerts.pop, door.name, None)
            if kept is not None:  # the stack unwinds in reverse: the programs stop after the door, then are forgotten
                self.door_processes[door.name] = kept
                stack.callback(self.door_processes.pop, door.name, None)
                stack.push_async_callback(lambda: kept.stop(engine_quitting=self._quitting))
            await stack.enter_async_context(mounted.app.router.lifespan_context(mounted.app))
            if self._agent_token is not None:
                mounted.asgi.agent_token = self._agent_token
            self.by_port[door.port] = mounted
            self.by_name[door.name] = mounted
            self.surface.doors.append(door.name)
            stack.callback(self._forget, mounted)
            listener = await _listen(self, door.port)
            stack.push_async_callback(listener.close)
            if kept is not None:
                kept.start()  # once the door is served: a door that can't open starts nothing
        except BaseException:
            await stack.aclose()
            raise
        self._opened[door.name] = stack
        logger.info("engine: door %s opened on %s", door.name, door.port)
        return mounted

    async def close_door(self, name: str) -> bool:
        """Closes a door opened while running: its listener (and its pages' connections), then its app."""
        stack = self._opened.pop(name, None)
        if stack is None:
            return False
        self._from_folder.pop(name, None)
        try:
            await stack.aclose()
        except Exception:  # noqa: BLE001 - a door that closes badly is still closed
            logger.exception("engine: door %s closed with an error", name)
        logger.info("engine: door %s closed", name)
        return True

    def _forget(self, mounted: MountedDoor) -> None:
        if self.by_port.get(mounted.door.port) is mounted:
            del self.by_port[mounted.door.port]
        if self.by_name.get(mounted.door.name) is mounted:
            del self.by_name[mounted.door.name]
        if mounted.door.name in self.surface.doors:
            self.surface.doors.remove(mounted.door.name)

    async def sync_folder(self) -> None:
        """Opens, reopens and closes the data folder's doors to match its files now."""
        import time

        wanted = read_folder(self.folder, warned=self._folder_warned)
        for name, entry in list(self._from_folder.items()):
            if name not in wanted or wanted[name].stamp != entry.stamp:
                await self.close_door(name)
        phone_port = getattr(self.phone, "port", None)
        for name, entry in wanted.items():
            if name in self._from_folder:
                continue
            failed = self._folder_failed.get(name)
            if failed is not None and failed[0] == entry.stamp and time.monotonic() - failed[1] < FOLDER_RETRY_S:
                continue
            first = failed is None or failed[0] != entry.stamp
            try:
                if name in self.by_name or entry.door.port in self.by_port or entry.door.port == phone_port:
                    raise ValueError(f"{name} or port {entry.door.port} is already served")
                modules: tuple[Any, ...] = ()
                if entry.module is not None:
                    make = _load_make(name, entry.module)
                    modules = (make(self) if entry.config is None else make(self, entry.config),)
                await self.open_door(entry.door, modules, entry.processes, entry.title, entry.alerts)
            except Exception as exc:  # noqa: BLE001 - a door that can't open never stops the engine
                if first:
                    logger.warning("engine: door %s (%s/%s.json) not opened: %s", name, FOLDER, name, exc)
                self._folder_failed[name] = (entry.stamp, time.monotonic())
                continue
            self._folder_failed.pop(name, None)
            self._from_folder[name] = entry

    async def _follow_folder(self) -> None:
        while True:
            await asyncio.sleep(FOLLOW_S)
            try:
                await self.sync_folder()
            except Exception:  # noqa: BLE001 - the folder is looked at again next time
                logger.exception("engine: following %s failed", self.folder)

    async def _close_opened(self) -> None:
        self._quitting = True  # a door's ``keep`` programs outlive the engine (fire_engine/door_processes.py)
        for name in list(self._opened):
            await self.close_door(name)

    # ── notices from doors ──────────────────────────────────────────────────

    def notify(self, door: str, text: str, *, level: str = "info", key: str | None = None, title: str | None = None,
               at: float | None = None, what: str | None = None) -> dict:
        """Says something to the user through Fire's notifications (fire_engine/fire_notifications.py): every Fire door's
        feed, so the Fire window shows and speaks it as its other notices, and, for a kind the user sends away, their
        Telegram (fire_engine/notify_away.py). ``door``: the door it is about (the notice's home); ``key``: the same key
        is said once; ``level``: "info" or "error"; ``what``: its kind among the door's alerts (``<door>.<what>``)."""
        from fire_engine.fire_notifications import make_event

        when = at if at is not None else time.time()
        kind = f"{door}.{what}" if what and notify_away.KIND.match(f"{door}.{what}") else None
        event = make_event(door, "alert", key or f"{when}:{text}", int(when * 1000), "door",
                           hidden=False, title=(title or door)[:100], message=text[:200],
                           level="error" if level == "error" else "info", **({"alertKind": kind} if kind else {}))
        fresh = not any(row["id"] == event["id"] for _, row in self._said_away)
        self._said_away.append((when, event))
        if kind and fresh:
            self._away(kind, f"{(title or self.door_titles.get(door) or door)}: {text}")
        for mounted in list(self.by_name.values()):
            feed = getattr(mounted.app.state, "notification_feed", None)
            if feed is not None:
                feed.publish(event)
        logger.info("engine: notice from door %s (%s): %s", door, event["level"], event["message"])
        return event

    def _away(self, kind: str, text: str) -> None:
        """Sends one alert away, if the user sends its kind away (else the door's suggestion) and a channel is set."""
        from fire_engine.fire_notifications import Preferences

        try:
            prefs = Preferences(self.chat_voices.state_root).read()
        except (KeyError, ValueError, OSError):
            return
        if not prefs.get("enabled", True):
            return
        default = next((k["away"] for rows in self.door_alerts.values() for k in rows if k["key"] == kind), False)
        if not self.away.wants(kind, prefs.get("away") or {}, default):
            return
        try:
            task = asyncio.get_running_loop().create_task(self.away.send(text), name="fire-notify-away")
        except RuntimeError:  # said from outside the engine's loop: sent from a thread of its own
            import threading

            threading.Thread(target=lambda: asyncio.run(self.away.send(text)), name="fire-notify-away", daemon=True).start()
            return
        self._away_tasks.add(task)
        task.add_done_callback(self._away_tasks.discard)

    def _process_notice(self, door: str, title: str | None, event: dict) -> None:
        self.notify(door, event["text"], level=event["level"], title=title, what="process",
                    key=f"process:{event['process']}:{event['what']}:{event['restarts']}:{event['at']}", at=event["at"])

    def app(self, name: str):
        return self.by_name[name].app

    # ── ASGI ────────────────────────────────────────────────────────────────

    async def __call__(self, scope, receive, send):
        if scope["type"] == "lifespan":
            return await self._lifespan(receive, send)
        server = scope.get("server") or (None, None)
        mounted = self.by_port.get(server[1])
        if mounted is not None:
            if scope["type"] == "websocket":  # the stream socket runs each of its streams through this door's guard
                scope = {**scope, streams.GUARD: mounted.asgi}
            return await mounted.asgi(scope, receive, send)
        logger.warning("engine: no door on port %s for %s %s", server[1], scope["type"], scope.get("path"))
        if scope["type"] == "websocket":
            await receive()  # websocket.connect
            await send({"type": "websocket.close", "code": 1008, "reason": "no door here"})
            return
        await PlainTextResponse("Not found", status_code=404)(scope, receive, send)

    async def _lifespan(self, receive, send) -> None:
        await receive()  # lifespan.startup
        stack = AsyncExitStack()
        try:
            await self._start(stack)
        except BaseException as exc:
            await stack.aclose()
            await send({"type": "lifespan.startup.failed", "message": repr(exc)})
            return
        await send({"type": "lifespan.startup.complete"})
        await receive()  # lifespan.shutdown
        try:
            await stack.aclose()
        except Exception as exc:
            logger.exception("engine: shutdown failed")
            await send({"type": "lifespan.shutdown.failed", "message": repr(exc)})
            return
        await send({"type": "lifespan.shutdown.complete"})

    async def _start(self, stack: AsyncExitStack) -> None:
        """Startup in order; the stack unwinds in reverse at shutdown: the warm-up is cancelled,
        then every door closes (its sockets, watches, lane and modules), then the shared resources."""

        async def close_resources() -> None:
            await asyncio.get_running_loop().run_in_executor(None, self.resources.close)

        stack.push_async_callback(close_resources)
        from fire_engine.browser.routes import close_all as close_browser

        stack.push_async_callback(close_browser)
        for mounted in self.by_port.values():
            await stack.enter_async_context(mounted.app.router.lifespan_context(mounted.app))
        from fire_engine import orca_live
        from fire_engine.models_on_machine import policy_loop
        from fire_engine.old_versions import OldVersions

        orca_live.add_hook(self._orca_view_frame)
        stack.callback(orca_live.remove_hook, self._orca_view_frame)
        self.orca_home.health_listeners.add(self._publish_orca_change)
        stack.callback(self.orca_home.health_listeners.discard, self._publish_orca_change)

        async def stop_task(task):
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)

        probe = asyncio.create_task(self.orca_home.follow_unpaired(), name="fire-orca-health")
        stack.push_async_callback(stop_task, probe)
        samples = asyncio.create_task(policy_loop(self.models, changes=self.view_changes, unload=self.warm,
                                                  tidy=OldVersions().look),
                                      name="fire-models")
        stack.push_async_callback(stop_task, samples)
        from fire_engine.browser.comes_along import come_along

        browser = asyncio.create_task(come_along(self.chat_voices.state_root), name="fire-browser-comes-along")
        stack.push_async_callback(stop_task, browser)
        if self.projection is not None:
            self.projection.start_engine()
            stack.push_async_callback(self.projection.close_engine)
        if self.homes is not None:
            await self.homes.start()
            stack.push_async_callback(self.homes.close)
            if self.opening is not None:
                opening = asyncio.create_task(self.opening.follow(
                    self.homes.homes, self.orca_home, self.projection.projection), name="fire-opening")
                stack.push_async_callback(stop_task, opening)
            if self.shell_authenticated:
                from saint_elmo_kit.registry import new_token, write_private_text

                # The shell socket is already reserved. Publish one credential for all this engine’s doors.
                token = new_token()
                write_private_text(self.homes.root / "agent-token", token + "\n")
                self._agent_token = token.encode("ascii")
                for mounted in self.by_port.values():
                    mounted.asgi.agent_token = self._agent_token
        if self.phone is not None:  # on at start only when asked or when a phone is paired (fire_engine/phone_door.py)
            stack.push_async_callback(self.phone.aclose)
            stack.push_async_callback(self.phone_notify.close)
            await self.phone.boot()
        # Doors opened while running close first at shutdown (the stack unwinds in reverse): the follower stops,
        # then each door's listener and app.
        stack.push_async_callback(self._close_opened)
        if self.folder is not None:
            await self.sync_folder()
            follower = asyncio.create_task(self._follow_folder(), name="fire-door-folder")
            stack.push_async_callback(stop_task, follower)
        if self.warm:
            task = asyncio.create_task(self.resources.warm(), name="fire-warm")
            stack.callback(lambda: task.done() or task.cancel())
        # Before all of them: a voice's install stops with the processes it started, which would outlive this engine and
        # work beside the next one's (a new Fire after an update); the next start goes on with it.
        from fire_engine.boxes import routes as box_routes

        stack.push_async_callback(asyncio.to_thread, box_routes.close)
        logger.info("engine: %d door(s): %s", len(self.by_port),
                    ", ".join(f"{m.door.name} on {m.door.port}" for m in self.by_port.values()))


class _ProcessRoutes:
    """``GET /api/door/processes`` on a door that keeps programs: their state, restarts and last exits."""

    name = "door-processes"

    def __init__(self, kept: "door_processes.DoorProcesses") -> None:
        self.kept = kept

    def mount(self, app: Any) -> None:
        app.state.door_processes = self.kept

        @app.get("/api/door/processes")
        async def processes():
            return self.kept.status()


async def _listen(app: Any, port: int):
    """One door's own listener on 127.0.0.1:``port``, for a door opened while the engine runs (the engine's server
    listens on the doors it started with). The engine is its app, so a request reaches the door by its port as on any
    other; the door's app runs its own lifespan, so the listener has none."""
    import uvicorn

    from fire_engine.phone_door import _Listener, _QuietServer

    config = uvicorn.Config(app, host="127.0.0.1", port=port, lifespan="off", log_level="info",
                            timeout_graceful_shutdown=2)
    try:
        sock = config.bind_socket()  # uvicorn's own bind: it exits when the port is taken
    except SystemExit:
        raise OSError(f"port {port} is taken") from None
    server = _QuietServer(config)

    async def serve():
        try:
            await server.serve(sockets=[sock])
        finally:
            sock.close()

    listener = _Listener(server, asyncio.create_task(serve(), name=f"fire-door-{port}"))
    try:
        async with asyncio.timeout(5):
            while not server.started and not listener.task.done():
                await asyncio.sleep(0.025)
        if not server.started:
            raise OSError(f"port {port}: no listener")
    except BaseException:
        await listener.close()
        raise
    return listener


__all__ = ["Door", "DoorKind", "Engine", "FOLDER", "FolderDoor", "door_folder", "read_folder", "MODULES", "Module", "PRIVATE_ENV", "REGISTRY",
           "check_doors", "default_doors", "kind_of", "make_door", "module_factory", "page_folder", "parse_doors"]
