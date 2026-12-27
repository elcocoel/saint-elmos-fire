"""Read app versions without launching their updaters and hold Fire's own launches."""
from __future__ import annotations

import asyncio
from functools import cache, lru_cache
import hashlib
import json
import mmap
import os
from pathlib import Path
import plistlib
import re
import struct
import time

from fire_engine import acp_agents, desktop_platform
from fire_engine.desktop_platform import download_tls_context, for_system
from typing import TYPE_CHECKING, Literal, TypedDict
from urllib.request import urlopen

from fastapi import Request

if TYPE_CHECKING:
    from fastapi import FastAPI

CONTRACT = Path(__file__).resolve().parents[2] / "packages/saint-elmo-contract/world"
VERSION = re.compile(r"v?([0-9]+\.[0-9]+\.[0-9]+(?:[.+-][a-zA-Z0-9.+-]+)?)")
SYSTEM_PATHS = {"darwin": "/Library/Application Support/GeminiCli/settings.json",
                "win32": r"C:\ProgramData\gemini-cli\settings.json"}
PROGRAM_APPS = {"codex": "codex", "claude": "claude-code", "claude-agent-teams": "claude-code",
                "copilot": "copilot",
                "gemini": "gemini", "pi": "pi", "opencode": "opencode", "opencode2": "opencode", "goose": "goose",
                "grok": "cursor", "agent-host": "cursor", "cursor-agent": "cursor"}


class Installation(TypedDict):
    path: str
    version: str | None
    available: bool


class Status(TypedDict):
    id: str
    home: str
    name: str
    mechanism: str
    installed: Installation | None
    mappedVersion: str
    hold: Literal["held", "external", "uninstalled"]
    launchHeld: bool
    reason: str


@cache
def sources():
    rows = json.loads((CONTRACT / "homes/update-sources.json").read_text())["apps"]
    return {row["id"]: row for row in rows}


def _object(path: Path) -> dict:
    try:
        value = json.loads(path.read_text())
    except (OSError, ValueError):
        return {}
    return value if isinstance(value, dict) else {}


def version(value):
    match = VERSION.fullmatch(value) if isinstance(value, str) else None
    return match[1] if match else None


def npm_version(path: Path, packages) -> str | None:
    for folder in tuple(path.resolve().parents)[:6]:
        data = _object(folder / "package.json")
        if data.get("name") in packages:
            return version(data.get("version"))
    return None


def _bundle(paths, name):
    for folder in paths:
        path = folder / (name + ".app")
        if path.is_dir():
            return path
    return None


def _bundle_version(path):
    try:
        return version(plistlib.loads((path / "Contents/Info.plist").read_bytes()).get("CFBundleShortVersionString"))
    except (OSError, ValueError, plistlib.InvalidFileException):
        return None


def _asar_version(path):
    """An Electron app's version from the package.json in its resources/app.asar, read without launching it."""
    for folder in (path, *tuple(path.parents)[:3]):
        archive = folder / "resources/app.asar"
        try:
            with archive.open("rb") as handle:
                first, size, _, length = struct.unpack("<4I", handle.read(16))
                if first != 4 or not 0 < length <= size - 8 <= 64 * 1024 * 1024:
                    return None
                entry = json.loads(handle.read(length))["files"]["package.json"]
                if entry.get("unpacked"):
                    return version(_object(archive.with_name("app.asar.unpacked") / "package.json").get("version"))
                if not 0 < int(entry["size"]) <= 1024 * 1024:
                    return None
                handle.seek(8 + size + int(entry["offset"]))
                data = json.loads(handle.read(int(entry["size"])))
        except (FileNotFoundError, NotADirectoryError):
            continue
        except (OSError, ValueError, KeyError, TypeError, AttributeError, struct.error):
            return None
        return version(data.get("version")) if isinstance(data, dict) else None
    return None


CLAUDE_CODE_RELEASE = re.compile(r"[0-9]+\.[0-9]+\.[0-9]+")


def _claude_code_release(path):
    """The release folder Claude's desktop app downloads Code into: claude-code/<version>/[<checksum>/]claude."""
    for folder in tuple(path.parents)[:2]:
        if folder.parent.name == "claude-code" and CLAUDE_CODE_RELEASE.fullmatch(folder.name):
            return folder.name
    return None


def _claude_in_app(home):
    """Claude Code as Claude's desktop app keeps it on Windows and Linux, newest release first."""
    from fire_engine.connections import _claude_windows_roots

    roots = for_system(mac=list, windows=lambda: [Path(os.environ["APPDATA"]) / "Claude", *_claude_windows_roots()],
                       linux=lambda: [Path(os.getenv("XDG_CONFIG_HOME") or home / ".config") / "Claude"])()
    leaf = for_system(mac=None, windows="claude.exe", linux="claude")
    found = [(tuple(map(int, release.split("."))), path) for root in roots
             for path in (*root.glob("claude-code/*/" + str(leaf)), *root.glob("claude-code/*/*/" + str(leaf)))
             if path.is_file() and (release := _claude_code_release(path))]
    return max(found)[1] if found else None


def _codex_in_app(app):
    """Codex as the ChatGPT app keeps it on Windows (in its package, or the copy it stages per user) and Linux."""
    root = (app if app.is_dir() else app.parent) if app else None

    def windows():
        staged = Path(os.environ["LOCALAPPDATA"]) / "OpenAI/Codex/bin"
        return [*((root / "app/resources/codex.exe", root / "resources/codex.exe") if root else ()),
                *sorted(staged.glob("*/codex.exe"), key=lambda p: p.parent.name, reverse=True)]

    def linux():
        # The platform layer gives the app's program, or resources/codex itself from the package's file list.
        own = [app] if app and app.name == "codex" and app.parent.name == "resources" else \
            [root / "resources/codex"] if root else []
        return [*own, Path("/usr/lib/chatgpt/resources/codex")]

    return next((path for path in for_system(mac=list, windows=windows, linux=linux)() if path.is_file()), None)


def desktop_app(app, paths=None):
    """Orca or Nod where it is installed, with or without a command of its own."""
    paths = (Path("/Applications"), Path.home() / "Applications") if paths is None else paths
    # Windows and Linux packages install outside an Applications folder; the platform layer finds them.
    # Where each listed app is found on each platform, or why it isn't: platform_data.json "updates".
    registered = for_system(mac=None, windows=desktop_platform.registered_app, linux=desktop_platform.registered_app)
    return _bundle(paths, app.capitalize()) or (registered(app) if registered else None)


def _discover(home, paths):
    from fire_engine.command_line_tools import read_launcher
    from fire_engine.connections import _which, find_agent

    # _which normally consults the login shell. Settings reads need no login scripts.
    def cli(name):
        return _which(name, login=False)

    chatgpt = _bundle(paths, "ChatGPT")
    codex_dir = chatgpt / "Contents/Resources/codex-cli" if chatgpt else None
    bundled = codex_dir / "CodexCLI.app/Contents/MacOS/codex" if codex_dir else None
    claude_dir = home / "Library/Application Support/Claude/claude-code"
    claude = sorted((p for p in claude_dir.glob("*/*/claude.app/Contents/MacOS/claude")
                     if p.is_file() and version(p.parents[4].name)),
                    key=lambda p: tuple(map(int, p.parents[4].name.split("."))), reverse=True)
    registered = for_system(mac=None, windows=desktop_platform.registered_app, linux=desktop_platform.registered_app)
    orca = desktop_app("orca", paths)
    nod = desktop_app("nod", paths)
    bundled = bundled or (_codex_in_app(registered("codex")) if registered else None)
    installs = {"orca": orca, "chatgpt-codex": bundled,
                "claude-code": claude[0] if claude else _claude_in_app(home) or cli("claude"), "nod": nod}
    for ident in ("codex", "copilot", "gemini", "pi", "opencode", "hermes"):
        installs[ident] = cli(ident)
    for ident in ("goose", "cursor"):  # another program of the same name is told apart, and each app's own folders are looked in
        installs[ident] = find_agent(ident, login=False)
    # A command Fire itself registered (Settings, Command-line tools) is the program it starts, not another install.
    for ident in PROGRAM_APPS.values():
        if (command := installs.get(ident)) and (starts := read_launcher(Path(command))[0]):
            installs[ident] = None if ident == "codex" and starts == bundled else str(starts)
    hermes_node = home / ".hermes/node/bin"
    for ident, row in sources().items():
        if row.get("managedBy") == "hermes":
            installs[ident] = hermes_node / row["program"]
        elif isinstance(installs.get(ident), str):
            path = Path(installs[ident])
            installs[ident] = None if path.resolve().is_relative_to(hermes_node.parent) else path
    return installs


@lru_cache(maxsize=8)
def _copilot_build(path: Path, size: int, modified: int):
    # The standalone build embeds the words it prints for its binary-version option; newer builds put those together from
    # a version they set for themselves. A renamed executable, unknown format, or NPM installation has neither marker.
    marker = re.compile(rb'(?:Copilot binary version: |COPILOT_CLI_BINARY_VERSION=")([0-9]+\.[0-9]+\.[0-9]+[a-zA-Z0-9.+-]*)"')
    try:
        with path.open("rb") as handle:
            last = b""
            while chunk := handle.read(1024 * 1024):
                data = last + chunk
                if match := marker.search(data):
                    return version(match[1].decode())
                last = data[-256:]
    except OSError:
        pass
    return None


#: How a program names itself to a server; the words are in the program as they stand. OpenCode's own build script writes
#: its line into every program it makes, for every platform (packages/cli/script/build.ts). Claude Code's is its web fetch's,
#: Codex's its doctor's; Codex keeps no end after the number, so only a release's own form (0.180.0, 0.180.0-alpha.5.1) is read.
BUILDS = {"claude-code": re.compile(rb"Claude-User \(claude-code/([0-9]+\.[0-9]+\.[0-9]+[a-zA-Z0-9.+-]*); \+https://"),
          "codex": re.compile(rb"codex-doctor/([0-9]+\.[0-9]+\.[0-9]+(?:-(?:alpha|beta|rc)(?:\.[0-9]+)*)?)"),
          "goose": re.compile(rb"goose/([0-9]+\.[0-9]+\.[0-9]+[a-zA-Z0-9.+-]*) \(\+https://github\.com/"),
          "opencode": re.compile(rb"--user-agent=opencode/[^/\s]+/([0-9]+\.[0-9]+\.[0-9]+[a-zA-Z0-9.+-]*)/cli")}


@lru_cache(maxsize=8)
def _build(ident: str, path: Path, size: int, modified: int):
    try:
        with open(path, "rb") as handle, mmap.mmap(handle.fileno(), 0, access=mmap.ACCESS_READ) as data:
            found = BUILDS[ident].search(data)
            return version(found[1].decode()) if found else None
    except (OSError, ValueError):
        return None


GROK_BUILD_RELEASE = re.compile(r"agent-host-([0-9]+\.[0-9]+\.[0-9]+)-")


def _program_build(ident: str, path: Path):
    """The version the program itself carries, read from its file without starting it."""
    try:
        evidence = path.stat()
    except OSError:
        return None
    return _build(ident, path.resolve(), evidence.st_size, evidence.st_mtime_ns)


def _codex_release(path: Path):
    """Codex's version: written down beside its program (the ChatGPT app on a Mac, OpenAI's own installer), else in the
    program (the ChatGPT app on Windows and Linux brings the program alone)."""
    for folder in tuple(path.resolve().parents)[1:4]:
        if written := version(_object(folder / "codex-package.json").get("version")):
            return written
    return _program_build("codex", path)


def _cursor_release(path: Path):
    """The release Grok Build's command starts: its link goes to downloads/agent-host-<release>-<system>, and on Windows its
    installer leaves the newest of those beside the folder with the copy. For Cursor's command, before it: its link goes to
    versions/<release>, and on Windows its .cmd starts the newest of the versions beside it."""
    if match := GROK_BUILD_RELEASE.match((own := path.resolve()).name):
        return match[1]
    if own.parent.parent.name == "versions":
        return version(own.parent.name)
    if own.stem in ("grok", "agent-host"):
        made = [(tuple(map(int, match[1].split("."))), match[1]) for file in own.parent.parent.glob("downloads/agent-host-*")
                if (match := GROK_BUILD_RELEASE.match(file.name))]
        return max(made)[1] if made else None
    try:
        return max((release for folder in (path.parent / "versions").iterdir() if folder.is_dir()
                    and (release := version(folder.name))), default=None)
    except OSError:
        return None


def _pi_release(path: Path):
    """The release the launcher of Pi's own installer starts: it is written down beside it."""
    try:
        return version((path.resolve().parents[1] / "install/current-version").read_text(encoding="utf-8").strip())
    except (OSError, UnicodeError, IndexError):
        return None


def _hermes_release(home):
    """What Hermes's installer writes down beside its code, in its own folder: HERMES_HOME (a profile's is inside it), else
    where it goes on this system (its install.sh and install.ps1)."""
    folder = for_system(mac=lambda: home / ".hermes", linux=lambda: home / ".hermes",
                        windows=lambda: Path(os.getenv("LOCALAPPDATA") or home / "AppData/Local") / "hermes")()
    if chosen := os.getenv("HERMES_HOME"):
        folder = Path(chosen).expanduser()
        if folder.parent.name == "profiles":
            folder = folder.parent.parent
    return version(_object(folder / "hermes-agent/install-stamp.json").get("displayVersion"))


def installation(row, path, home):
    if path is None or not path.exists():
        return None
    ident = row["id"]
    packages = sources()[row.get("cliControl", ident)].get("packages", ())
    installed = npm_version(path, packages) if packages else None
    if ident in {"orca", "nod"}:
        installed = _bundle_version(path) or (_asar_version(path) if ident == "orca" else None)
        if ident == "nod" and installed is None:  # Windows and Linux builds keep the app unpacked (asar: false)
            installed = version(_object(path.parent / "resources/app/package.json").get("version"))
    elif ident == "chatgpt-codex":
        installed = _codex_release(path)
    elif ident == "codex" and installed is None:
        installed = _codex_release(path)
    elif ident == "claude-code" and path.parent.name == "MacOS":
        installed = _bundle_version(path.parents[2]) or version(path.parents[4].name)
    elif ident == "claude-code" and (release := _claude_code_release(path)):
        installed = release  # the desktop app's own download, on Windows and Linux
    elif ident == "claude-code" and installed is None:
        native = path.resolve()  # the native installer's launcher links to versions/<version>; on Windows it is a copy
        installed = (version(native.name) if native.parent.name == "versions" else None) or _program_build(ident, path)
    elif ident == "copilot" and installed is None:
        try:
            evidence = path.stat()
            installed = _copilot_build(path, evidence.st_size, evidence.st_mtime_ns)
        except OSError:
            pass
    elif ident == "pi" and installed is None:
        installed = _pi_release(path)
    elif ident in BUILDS and installed is None:
        installed = _program_build(ident, path)
    elif ident == "cursor":
        installed = _cursor_release(path)
    elif ident == "hermes":
        installed = _hermes_release(home)
    return {"path": str(path), "version": installed, "available": os.access(path, os.X_OK)}


@cache
def mapped_version(home):
    if home == "orca":
        return "Any"  # Fire finds what it uses in the installed Orca's own code, whatever its version
    return _object(CONTRACT / "homes" / (home + ".json")).get("version", "")


def inventory(*, home=None, paths=None) -> list[Status]:
    home = Path.home() if home is None else home
    paths = (Path("/Applications"), home / "Applications") if paths is None else paths
    installs = _discover(home, paths)
    result = []
    for row in sources().values():
        ident = row["id"]
        row = _as_installed(row, installs.get(ident))
        installed = installation(row, installs.get(ident), home)
        can_hold = "control" in row
        available = installed is not None and installed["available"]
        reason = row["reason"] if available or not installed else "This installation has no runnable executable."
        mechanism = row["mechanism"]
        if installed and mechanism in ("npm", "self-updater") and "Cellar" in Path(installed["path"]).resolve().parts:
            mechanism = "brew"
        result.append({
            "id": ident, "home": row["home"], "name": row["name"], "installed": installed,
            "mappedVersion": mapped_version(row["home"]), "mechanism": mechanism,
            "hold": ("held" if can_hold else "external") if available else "uninstalled",
            "launchHeld": can_hold or "cliControl" in row,
            "reason": reason,
        })
    return result


def _as_installed(row, path):
    """The app's row, with what holds for the program it was before where that is the one here (``earlier``)."""
    if path is None or not row.get("earlier") or acp_agents.is_present(acp_agents.row(row["id"]), str(path)):
        return row
    return {**row, **row["earlier"]}


def _rows_here():
    from fire_engine.connections import find_agent

    found = {ident: find_agent(ident, login=False) for ident, row in sources().items() if row.get("earlier")}
    return {ident: _as_installed(row, found.get(ident)) for ident, row in sources().items()}


@lru_cache(maxsize=32)
def release_endpoint(kind, source, _period):
    if kind == "npm":
        url = "https://registry.npmjs.org/" + source.replace("/", "%2f") + "/latest"
    elif kind == "script":
        url, words = source
    else:
        url = "https://api.github.com/repos/" + source + "/releases/latest"

    # Public publisher metadata only. Never call a vendor executable, installer, or local update cache.
    try:
        with urlopen(url, timeout=3, context=download_tls_context()) as response:
            body = response.read(1_000_000)
            if kind == "script":  # the publisher's own page to install it names the newest; read, never run
                found = re.search(words, body.decode("utf-8", "replace"))
                return version(found[1]) if found else None
            data = json.loads(body)
            tag = data.get("version" if kind == "npm" else "tag_name")
            return version(tag.removeprefix("nod-") if isinstance(tag, str) else None)
    except (OSError, ValueError, AttributeError):
        return None


async def latest_versions():
    def feed(row):
        if package := row.get("releasePackage"):
            return ("npm", package)
        if repo := row.get("releaseRepository"):
            return ("github", repo)
        if script := row.get("releaseScript"):
            return ("script", (script["url"], script["version"]))
        return None

    apps = await asyncio.to_thread(_rows_here)
    by_app = {ident: feed(apps[row.get("cliControl", ident)]) for ident, row in apps.items()
              if ident != "chatgpt-codex"}
    feeds = set(by_app.values()) - {None}
    period = int(time.monotonic() // 300)
    values = await asyncio.gather(*(asyncio.to_thread(release_endpoint, *entry, period) for entry in feeds))
    releases = dict(zip(feeds, values))
    return {ident: releases.get(entry) for ident, entry in by_app.items()}


def _gemini_policy(env, control):
    from fire_engine.settings_files import Document
    from saint_elmo_kit.registry import write_private_json

    setting = control["setting"]
    system = Path(env.get(setting) or for_system(mac=SYSTEM_PATHS["darwin"], windows=SYSTEM_PATHS["win32"],
                                                 linux="/etc/gemini-cli/settings.json"))
    defaults = "GEMINI_CLI_SYSTEM_DEFAULTS_PATH"
    try:
        existing = Document(system.read_text(encoding="utf-8-sig"), True, trailing_commas=True).root.value
    except FileNotFoundError:
        existing = {}
    if not isinstance(existing, dict) or not isinstance(existing.get("general", {}), dict):
        raise ValueError("Gemini’s system settings could not be preserved.")
    existing["general"] = {**existing.get("general", {}), **control["values"]}
    # Keep the defaults path pinned to its original directory. Gemini derives it from the
    # system settings path when it is not explicit, and the two files have different precedence.
    env.setdefault(defaults, str(system.with_name("system-defaults.json")))
    data = Path(env.get("FIRE_STATE") or env.get("FIRE_DIR") or Path.home() / ".fire")
    digest = hashlib.sha256(os.fsencode(system.absolute())).hexdigest()
    overlay = data / "update-policy" / f"gemini-{digest}.json"
    write_private_json(overlay, existing)
    env[setting] = str(overlay)


def update_environment(app, env):
    control = sources().get(app, {}).get("control", {})
    keys = set(control.get("environment", {}))
    if control.get("kind") == "environment":
        keys.update(control["values"])
    elif control.get("kind") == "system-settings":
        keys.update((control["setting"], "GEMINI_CLI_SYSTEM_DEFAULTS_PATH"))
    return {key: env[key] for key in keys if key in env}


def delegated_environment(app, env):
    launch = dict(env)
    hold_updates([], launch, app)
    return update_environment(app, launch)


def hold_updates(command, env, app):
    """Apply the vendor's control before interpreting npm shims, including renamed executables. Kind ``none``: what Fire
    starts of the app never updates itself, so there is nothing to turn off."""
    control = sources().get(app, {}).get("control", {})
    kind = control.get("kind")
    env.update(control.get("environment", {}))
    if kind == "arguments":
        args = control["values"]
        if command and command[1:1 + len(args)] != args:
            command[1:1] = args
    elif kind == "environment":
        env.update(control["values"])
    elif kind == "system-settings":
        _gemini_policy(env, control)


def mount(app: FastAPI):
    from fastapi import HTTPException

    from fire_engine import orca_world
    from fire_engine.home_sections import orca_paired_environments
    from fire_engine.homes.client import agent_request

    @app.get("/api/settings/updates")
    async def updates():
        if agent_request.get():
            raise HTTPException(403, "Open Updates in Fire Settings.")
        apps = await asyncio.to_thread(inventory)
        # Paths and launch details are local inventory data and are unnecessary in the page.
        return {"apps": [{**row, "installed": ({"version": row["installed"]["version"]}
                                               if row["installed"] else None)} for row in apps]}

    @app.get("/api/settings/updates/latest")
    async def latest():
        if agent_request.get():
            raise HTTPException(403, "Open Updates in Fire Settings.")
        return {"versions": await latest_versions()}

    @app.get("/api/settings/updates/servers")
    async def servers(request: Request):
        if (agent_request.get() or "authorization" in request.headers
                or getattr(getattr(app.state, "lane", None), "allowed", None) is not None):
            raise HTTPException(403, "Open Updates in Fire Settings.")
        rpc = orca_world.rpc_for(app)
        environments = await asyncio.to_thread(orca_paired_environments, getattr(rpc, "runtime_json", None))
        return {"servers": [{"id": row["id"], "name": row["name"], "managed": row["managed"]} for row in environments]}
