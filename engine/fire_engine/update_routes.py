"""Updates: what the rail's update link needs from the engine, and the page a release that changes only the page.

One behaviour. At launch the app starts on the newest release, under its splash. While Fire is
open nothing happens by itself: once a newer release is ready, the rail shows the update link
(packages/side-pane/src/UpdateLink.tsx), and its one click applies it. A release that changes only the page becomes
current while this engine runs, and the page reloads: ``page_root`` serves the current release's page. Anything more is
a restart.

For a restart the page first calls ``POST /api/update/handoff``: when this update leaves the engine's bridges running
(fire_engine/homes/handoff.py: not for an app update, and on a Mac only when the next release keeps the
same Python and packages), the engine's next shutdown leaves them for the next engine. A plain Quit still stops them.

Restart goes to the app when it has the ``update.apply`` command (apps from 0.1.2 on). The installed 0.1.1 Mac app
has none, so the page asks the engine (``POST /api/update/restart``): it starts a small relauncher outside the app, ends
the app, and the relauncher opens it again once the app, the engine, and any app update Sparkle installs at quit are
done. The app switches to the staged payload itself at that launch, verifying its signatures exactly as at any launch.

Apps up to 0.1.1 forget a release they went back from, and offer it again (H1 of the review). ``GET /api/update/held``
says when that is the only release on offer, so the page doesn't download it again: an installed version newer than the
one running, other than a staged one, is a release this Mac ran or staged and then left; it stays held until the feed
offers a newer one. New apps keep their own ``rejected`` list and don't need this.

Desktop apps from 0.2.11 on replace themselves on Windows and Linux too (apps/desktop/app-update.cjs, the shell's
``update.app``). The ones before it can't, but they get this page: ``GET /api/update/app`` tells it a newer app exists and
where the right file for this system is, and the same link opens that download (``newer_app``).

Sparkle's own setting (``SUAutomaticallyUpdate``) is left alone on installed apps. 0.1.1 keeps Sparkle's own "new
version" alert.
"""
from __future__ import annotations

import asyncio
import base64
import binascii
import ctypes
import hashlib
import json
import logging
import os
import plistlib
import re
import signal
import subprocess
import sys
import threading
import time
import urllib.request

from fire_engine.desktop_platform import UnsupportedPlatform, app_format, download_tls_context, for_system, platform_key, programs_folder
from pathlib import Path

from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse

log = logging.getLogger(__name__)

VERSION = re.compile(r"^[0-9a-f]{40,64}$")

#: What opens the app again. Tests replace it for the whole session (tests/conftest.py); under pytest the real one is
#: refused outright, so no test can open an app on the screen.
OPENER = "/usr/bin/open"
SYSTEM_OPENER = "/usr/bin/open"
#: Relaunchers started by this process, each the leader of its own process group (so tests can end them).
relaunchers: list[subprocess.Popen] = []


def under_test() -> bool:
    return "pytest" in sys.modules or "PYTEST_CURRENT_TEST" in os.environ

#: Sparkle's installer, which installs a downloaded app update when the app quits. Tests name one that never runs.
INSTALLER = "Autoupdate"

#: Waits for the app and the engine to end, then for Sparkle's installer if it runs, then opens the app again.
#: Arguments: app pid, engine pid, app bundle, opener, installer name. Bounded throughout (30 s, then 30 s): at worst it
#: opens an app that's still there, which only brings it forward.
RELAUNCHER = r"""
app="$1" engine="$2" bundle="$3" opener="$4" installer="$5"
i=0
while kill -0 "$app" 2>/dev/null || kill -0 "$engine" 2>/dev/null; do
    i=$((i + 1)); [ "$i" -gt 150 ] && break; sleep 0.2
done
i=0
while /usr/bin/pgrep -qx "$installer"; do
    i=$((i + 1)); [ "$i" -gt 30 ] && break; sleep 1
done
exec "$opener" "$bundle"
"""


def mac_app(env=os.environ) -> Path | None:
    """The .app around this engine: its setup helper lives at <app>/Contents/Helpers/uv."""
    helper = env.get("FIRE_UV")
    if not helper or not for_system(mac=helper, windows=None, linux=None):  # only the Mac's app is a .app
        return None
    bundle = Path(helper).parents[2] if len(Path(helper).parents) > 2 else None
    if bundle is None or bundle.suffix != ".app" or not (bundle / "Contents" / "Info.plist").is_file():
        return None
    return bundle


def reopenable(bundle: Path) -> bool:
    """An app macOS runs from a temporary translocated copy can't be opened again at that path once it quits."""
    return "/AppTranslocation/" not in str(bundle)


def app_info(bundle: Path) -> dict:
    try:
        with open(bundle / "Contents" / "Info.plist", "rb") as handle:
            return plistlib.load(handle)
    except (OSError, plistlib.InvalidFileException):
        return {}


def staged(env=os.environ) -> bool:
    """A payload waits for the next launch (the app's own `pending` link, as PayloadStore writes it)."""
    data = env.get("FIRE_DIR")
    if not data:
        return False
    link = Path(data) / programs_folder("payload") / "pending"
    try:
        name = os.readlink(link)
    except OSError:
        return False
    return bool(VERSION.match(name)) and (link.parent / name / "manifest.json").is_file()


def pid_path(pid: int) -> str | None:
    """The executable a process runs (libproc's proc_pidpath)."""
    try:
        libproc = ctypes.CDLL("/usr/lib/libproc.dylib")
        buffer = ctypes.create_string_buffer(4096)
        size = libproc.proc_pidpath(pid, buffer, ctypes.sizeof(buffer))
        return buffer.value[:size].decode() if size > 0 else None
    except OSError:
        return None


def restart_plan(env=os.environ, parent: int | None = None) -> tuple[int, Path] | None:
    """(app pid, app bundle) when Restart now can go through the engine: the Mac app is this engine's parent and a payload
    is staged. None otherwise; then the page leaves the switch to the next launch."""
    bundle = mac_app(env)
    if bundle is None or not reopenable(bundle) or not staged(env):
        return None
    parent = os.getppid() if parent is None else parent
    executable = app_info(bundle).get("CFBundleExecutable")
    if parent <= 1 or not executable or pid_path(parent) != str(bundle / "Contents" / "MacOS" / executable):
        return None
    return parent, bundle


def relaunch(plan: tuple[int, Path], end_after: float = 0.4, engine: int | None = None) -> None:
    """Start the relauncher in its own session (it outlives the app and the engine), then end the app."""
    app, bundle = plan
    from fire_engine.desktop_platform import refuse_opening
    refuse_opening("an app")  # a scratch world never restarts into the real app (FIRE_NO_OPEN)
    opener = OPENER
    if under_test() and os.path.realpath(opener) == os.path.realpath(SYSTEM_OPENER):
        raise RuntimeError("Tests never open apps: tests/conftest.py replaces update_routes.OPENER")
    engine = os.getpid() if engine is None else engine
    relaunchers.append(subprocess.Popen(
        ["/bin/sh", "-c", RELAUNCHER, "relaunch", str(app), str(engine), str(bundle), opener, INSTALLER],
        stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
        start_new_session=True, close_fds=True))

    def end() -> None:
        # The engine notices its parent is gone and stops itself (fire_engine/__main__.py watch_parent).
        try:
            os.kill(app, signal.SIGTERM)
        except OSError as exc:
            log.warning("Could not end the app for its restart: %s", exc)

    threading.Timer(end_after, end).start()


def release_sequence(manifest: Path) -> int:
    """The sequence a release manifest names, 0 if unreadable. The app verified the manifest when it installed it."""
    try:
        envelope = json.loads(manifest.read_bytes())
        value = json.loads(base64.b64decode(envelope["content"], validate=True)).get("sequence")
    except (OSError, ValueError, KeyError, TypeError, AttributeError, binascii.Error):
        return 0
    return value if isinstance(value, int) and not isinstance(value, bool) and value > 0 else 0


def left_behind(env=os.environ) -> int:
    """The newest release this Mac ran or staged and then went back from, or 0: an installed version newer than the one
    running, other than a staged one. Apps up to 0.1.1 keep no other record of it, and never delete a version folder."""
    data = env.get("FIRE_DIR")
    if not data:
        return 0
    root = Path(data) / programs_folder("payload")
    try:
        current = os.readlink(root / "current")
    except OSError:
        return 0
    try:
        pending = os.readlink(root / "pending")
    except OSError:
        pending = None
    running = release_sequence(root / current / "manifest.json")
    if not running:
        return 0
    try:
        folders = [f for f in root.iterdir() if VERSION.match(f.name) and f.name not in (current, pending)]
    except OSError:
        return 0
    newest = max((release_sequence(f / "manifest.json") for f in folders), default=0)
    return newest if newest > running else 0


def feeds(env=os.environ, preferences: Path | None = None) -> list[str]:
    """The app's own payload feed on GitHub, as it reads it (Info.plist and its PayloadChannel setting)."""
    bundle = mac_app(env)
    if bundle is None:
        return []
    info = app_info(bundle)
    repo = info.get("FireReleaseRepository")
    domain = info.get("CFBundleIdentifier") or ""
    preferences = preferences or Path.home() / "Library" / "Preferences" / f"{domain}.plist"
    try:
        with open(preferences, "rb") as handle:
            channel = plistlib.load(handle).get("PayloadChannel")
    except (OSError, plistlib.InvalidFileException, ValueError):
        channel = None
    name = "manifest-beta.json" if channel == "beta" else "manifest.json"
    urls = []
    if isinstance(repo, str) and repo:
        urls.append(f"https://github.com/{repo}/releases/latest/download/{name}")
    return urls


def fetch(url: str, timeout: float = 6) -> bytes:
    request = urllib.request.Request(url, headers={"Cache-Control": "no-cache"})
    context = download_tls_context()
    with urllib.request.urlopen(request, timeout=timeout, context=context) as answer:  # noqa: S310 - https feeds from the app's own plist
        return answer.read(65536)


def read_feed(env=os.environ, get=None) -> int | None:
    """The sequence the feed offers now, or None. Read without verifying: it only decides whether the page asks the app
    to install, and the app verifies whatever it installs."""
    if get is None and under_test():
        return None  # a test never reaches a real feed
    for url in feeds(env):
        try:
            envelope = json.loads((get or fetch)(url))
            value = json.loads(base64.b64decode(envelope["content"], validate=True)).get("sequence")
        except Exception:  # noqa: BLE001 - one unreachable or odd feed: try the next
            continue
        if isinstance(value, int) and not isinstance(value, bool) and value > 0:
            return value
    return None


#: This app run, as the engine knows it: the shell's per-launch session secret, hashed (an engine restarted within the
#: same run sees the same one). Set when the routes are mounted, before the engine drops the secret from its environment.
_run_key: str | None = None


def seen_file(env=os.environ) -> Path | None:
    state = env.get("FIRE_STATE") or (str(Path(env["FIRE_DIR"]) / "state") if env.get("FIRE_DIR") else "")
    return Path(state) / "update-seen.json" if state else None


def app_seen(env=os.environ, get=None, *, fresh=False, run=None, store=None) -> int | None:
    """The feed sequence the app itself has seen in this run (R1 of the re-check). 0.1.1 installs the offer it cached at
    its own check (at launch, then daily), not what the feed says now: the hold may lift only on a release the app has
    seen too. Read once per app run (close to its launch check) and kept across engine restarts in that run; read again
    only when the page says the app has just checked (`fresh`), so a release published mid-run lifts the hold at the
    app's next check or launch, never before."""
    run = run if run is not None else (_run_key or f"pid-{os.getppid()}")
    store = store if store is not None else seen_file(env)
    if not fresh and store is not None:
        try:
            saved = json.loads(store.read_text())
            if saved.get("run") == run and isinstance(saved.get("latest"), int):
                return saved["latest"]
        except (OSError, ValueError, AttributeError):
            pass
    latest = read_feed(env, get)
    if latest is not None and store is not None:
        try:
            store.parent.mkdir(parents=True, exist_ok=True)
            temporary = store.with_name(store.name + ".new")
            temporary.write_text(json.dumps({"run": run, "latest": latest}))
            temporary.replace(store)
        except OSError as exc:
            log.warning("Could not remember the feed the app saw: %s", exc)
    return latest


def held(env=os.environ, get=None, *, fresh=False, run=None, store=None) -> dict:
    """Whether the only release on offer is one this Mac went back from (H1): then it isn't downloaded again until the
    app has seen a newer one. When the feed can't be read, a release left behind keeps it held."""
    left = left_behind(env)
    if not left:
        return {"held": False, "left": 0, "latest": None}
    latest = app_seen(env, get, fresh=fresh, run=run, store=store)
    return {"held": not (latest and latest > left), "left": left, "latest": latest}


#: Where the desktop apps are published, as the shell reads it (apps/desktop/payload.cjs FEEDS).
DESKTOP_FEED = "https://github.com/elcocoel/fire-releases/releases/latest/download/"
DESKTOP_DOWNLOADS = "https://github.com/elcocoel/fire-releases/releases/latest"
#: The announcement is read again after this many seconds, however often the page asks.
ANNOUNCEMENT_AGE = 600
_announced: tuple[float, dict] | None = None


def reach(get=None) -> bool:
    """Whether Fire's releases answer now (a file every release has, unread). Without them nobody can say that this
    release is the newest (Settings, Fire updates)."""
    if get is None and under_test():
        return False  # a test never reaches a real feed
    try:
        return bool((get or fetch)(DESKTOP_FEED + "fire-manifest.json"))
    except Exception:  # noqa: BLE001 - no internet, a blocked network
        return False


def version_parts(value) -> tuple[int, ...] | None:
    if not isinstance(value, str) or not re.fullmatch(r"\d+(\.\d+)+", value):
        return None
    parts = [int(part) for part in value.split(".")]
    while parts and not parts[-1]:
        parts.pop()
    return tuple(parts)


def announcement(target: str, get=None) -> dict | None:
    """The newest desktop app as the release names it. Read without verifying, like ``read_feed``: it only decides
    whether the page's link shows. The link opens a file of Fire's own releases, whatever this says."""
    if get is None and under_test():
        return None  # a test never reaches a real feed
    try:
        envelope = json.loads((get or fetch)(f"{DESKTOP_FEED}fire-app-{target}.json"))
        value = json.loads(base64.b64decode(envelope["content"], validate=True))
    except Exception:  # noqa: BLE001 - unreachable, none published yet, or odd: no link
        return None
    return value if isinstance(value, dict) and value.get("kind") == "app" and value.get("target") == target else None


def newer_app(env=os.environ, get=None) -> dict:
    """``{version, url}`` of a desktop app newer than the one around this engine: the file for how that one was installed,
    or the downloads page when Fire can't tell. Both None when there is none, and always on the Mac."""
    none = {"version": None, "url": None}
    own = version_parts(env.get("FIRE_SHELL_VERSION"))
    try:
        target = for_system(mac=None, windows=platform_key, linux=platform_key)
        target = target and target()
    except UnsupportedPlatform:
        return none
    if own is None or target is None:
        return none
    found = announcement(target, get)
    newest = version_parts(found and found.get("version"))
    if newest is None or newest <= own:
        return none
    files = found.get("files")
    file = files.get(app_format(env.get("FIRE_UV"), env)) if isinstance(files, dict) else None
    name = file.get("name") if isinstance(file, dict) else None
    whole = isinstance(name, str) and re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]*", name)
    return {"version": found["version"], "url": DESKTOP_FEED + name if whole else DESKTOP_DOWNLOADS}


def newer_app_now() -> dict:
    global _announced
    if _announced is None or time.monotonic() - _announced[0] > ANNOUNCEMENT_AGE:
        _announced = (time.monotonic(), newer_app())
    return _announced[1]


def homes_of(lane):
    """The engine's homes (fire_engine/homes/supervisor.py), as the lane's layers hold them, or None (homes off)."""
    return getattr(getattr(lane, "layers", None), "homes", None)


def current_version(payloads: Path) -> str | None:
    """The release the app has made current: the Mac's ``current`` link, or ``current`` in versions.json (Windows,
    Linux)."""
    try:
        name = os.readlink(payloads / "current")
    except OSError:
        try:
            name = json.loads((payloads / "versions.json").read_text()).get("current")
        except (OSError, ValueError, AttributeError):
            return None
    return name if isinstance(name, str) and VERSION.match(name) else None


def page_root(root: Path, env=os.environ) -> Path:
    """The page folder to serve. A desktop engine serves <data>/payload/<version>/web (programs_folder); when the app makes a release that
    changes only the page current while this engine runs (the update link's hard reload), this engine's files are that
    release's too, and its page is served from that release's folder. Elsewhere (a dev engine, another door): ``root``."""
    data = env.get("FIRE_DIR")
    if not data or root.name != "web":
        return root
    payloads = Path(data) / programs_folder("payload")
    if os.path.realpath(root.parent.parent) != os.path.realpath(payloads):
        return root
    name = current_version(payloads)
    if name is None or name == root.parent.name:
        return root
    moved = payloads / name / "web"
    return moved if (moved / "index.html").is_file() else root


def earlier_asset(root: Path, rel: str, env=os.environ) -> Path | None:
    """A part of an earlier release's page, for a window or an iPad still on that page: it loads its parts when they are
    first opened, and one that can't be loaded takes the whole window down. Assets are named by their content, so a name
    is the same file in every release that has it. Only from the releases beside ``root``'s; elsewhere: None.
    A release Fire deleted since (old_versions.py) has none either: that page loads again, as the newest
    (packages/ui/src/page-follow.ts, ``recoverLostPart``)."""
    data = env.get("FIRE_DIR")
    if not data or root.name != "web" or not rel.startswith("assets/"):
        return None
    payloads = Path(os.path.realpath(Path(data) / programs_folder("payload")))
    if Path(os.path.realpath(root.parent.parent)) != payloads:
        return None
    for release in payloads.iterdir():
        if not VERSION.match(release.name) or release.is_symlink():
            continue
        assets = (release / "web" / "assets").resolve()
        target = (release / "web" / rel).resolve()
        if assets in target.parents and target.is_file():
            return target
    return None


def page_id(html: bytes) -> str:
    """A page's id: its index.html's digest. The page's entry names every asset by its content hash, so any change to
    the page changes its index.html and so its id."""
    return hashlib.sha256(html).hexdigest()[:16]


def arm(homes, kind) -> dict:
    """Just before a restart for an update: when this update leaves the bridges running, the engine's next shutdown
    leaves them for the next engine; otherwise the shutdown is a plain Quit and stops them."""
    from fire_engine.homes import handoff

    stay, why = handoff.bridges_stay(kind_of(kind)) if homes is not None else (False, "")
    if homes is not None:
        homes.arm_handoff() if stay else homes.disarm_handoff()
    return {"stay": stay, "why": why}


def kind_of(value) -> str:
    return "frame" if value == "frame" else "payload"


def mount(app: FastAPI) -> None:
    global _run_key
    secret = os.environ.get("FIRE_SESSION_SECRET")
    if secret and _run_key is None:
        _run_key = hashlib.sha256(secret.encode()).hexdigest()[:16]

    async def asked_of(request: Request) -> dict:
        try:
            asked = await request.json() if await request.body() else {}
        except ValueError:
            asked = {}
        return asked if isinstance(asked, dict) else {}

    @app.post("/api/update/handoff")
    async def update_handoff(request: Request):
        """Just before the app restarts for an update ({kind}): arm the hand-off when this update leaves the bridges
        running (handoff.py). ``{cancel: true}``: the app refused the restart after all, so the next shutdown is a
        plain Quit again."""
        asked = await asked_of(request)
        homes = homes_of(app.state.lane)
        if asked.get("cancel") is True:
            if homes is not None:
                homes.disarm_handoff()
            return {"ok": True, "armed": False}
        bridges = arm(homes, asked.get("kind"))
        return {"ok": True, "armed": bridges["stay"], "bridges": bridges}

    @app.get("/api/about")
    async def about_this_fire():
        """This Fire and its system, the last line of what a failure's Copy takes (boxes/said.py)."""
        from fire_engine.boxes.said import about

        return {"about": await asyncio.to_thread(about)}

    @app.get("/api/update/held")
    async def update_held(fresh: bool = False):
        # fresh: the page heard the app report a check of its own just now
        return await asyncio.to_thread(held, fresh=fresh)

    @app.get("/api/update/app")
    async def update_app():
        """A newer desktop app than the one showing this page, for the apps that can't replace themselves."""
        return await asyncio.to_thread(newer_app_now)

    @app.get("/api/update/reach")
    async def update_reach():
        return {"reached": await asyncio.to_thread(reach)}

    @app.post("/api/update/restart")
    async def update_restart(request: Request):
        """The update link's click on apps without ``update.apply`` (0.1.1): restart into the staged payload."""
        plan = restart_plan()
        if plan is None:
            return JSONResponse({"ok": False, "error": "It's used the next time the app opens."}, status_code=409)
        from fire_engine.desktop_platform import opening_allowed
        if not opening_allowed():
            return JSONResponse({"ok": False, "error": "This Fire instance does not open apps."}, status_code=409)
        arm(homes_of(app.state.lane), "payload")  # the engine ends with the app; its bridges may stay for the next one
        relaunch(plan)
        return {"ok": True}
