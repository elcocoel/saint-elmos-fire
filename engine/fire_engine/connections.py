"""The connection library (shipped connections first; an agent-built bridge from the prompt only when none fits): Codex and Claude Code ship with Fire, the way Orca does.

Their bridges are in ``engine/connections/<id>/``, the ones the agents built and proved, cleaned for any Mac.
This module is what makes them built in:

- **Found if present.** Codex when the ChatGPT app's Codex (or a ``codex`` CLI) is on this Mac; Claude Code when the
  user's ``claude`` CLI is, or the Claude app (then its card says plainly that the connection needs the CLI). An app
  that's here and has no entry is an ``available`` row, which the "+" card offers in one click.
- **One click.** Connect writes the app's entry, ``<Fire folder>/homes/<id>.json``, with a recipe that runs the
  shipped bridge on the engine's own Python; the watcher (homes/supervisor.py) starts it as it starts any app's. No
  paste, no agent, no check: it's on when it answers.
- **Disconnect and Connect again** as any app: Disconnect removes the entry, and the app is offered again.
- **Moved over.** An entry for a shipped app whose recipe runs a bridge an agent built in
  ``<Fire folder>/bridges/<id>/`` gets the shipped recipe at engine start, everything else in it kept (its setup
  chat, name, agent); that bridge's state comes along, and the old bridge is stopped once so the shipped one starts.
  The home id and the chat ids stay the same, so the user's chats, talk chats and what's on carry over. The old folder
  is left as it is.

Everything else (an app with no shipped connection) is connected by its agent, from the message on the "+" card.
``FIRE_LIBRARY=off`` finds nothing (tests that want no shipped apps).
"""

from __future__ import annotations

import asyncio
import functools
import json
import logging
import mmap
import os
import re
import shutil
import signal
import subprocess
import sys
import time
import shlex
from dataclasses import dataclass
from pathlib import Path
from typing import Callable

from fire_engine import acp_agents, desktop_platform as desktop
from fire_engine.acp_client import AGENTS as ACP_AGENTS
from saint_elmo_kit import registry

logger = logging.getLogger(__name__)

#: The shipped bridges: engine/connections/<id>/bridge.py.
LIBRARY_DIR = Path(__file__).resolve().parents[1] / "connections"
ENABLED_ENV = "FIRE_LIBRARY"
AVAILABLE = desktop.for_system(mac="On this computer",
                               windows="On this computer",
                               linux="On this computer")
STOP_WAIT_S = 10.0

#: Where people install the CLIs (the engine's own PATH can be short when the app starts it).
PLACES = [Path.home() / ".local/bin", Path.home() / ".claude/local", Path("/opt/homebrew/bin"), Path("/usr/local/bin"),
          Path.home() / ".bun/bin", Path.home() / ".npm-global/bin", Path.home() / ".volta/bin"]
APP_DIRS = (Path("/Applications"), Path.home() / "Applications")
CHATGPT_CODEX = "ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex"


def _npm_prefix(home, env):
    configured = env.get("NPM_CONFIG_PREFIX") or env.get("npm_config_prefix")
    if not configured:
        config = Path(env.get("NPM_CONFIG_USERCONFIG") or env.get("npm_config_userconfig") or home / ".npmrc").expanduser()
        try:
            with config.open(encoding="utf-8", errors="replace") as handle:
                entries = re.findall(r"^\s*prefix\s*=\s*(.+)$", handle.read(65536), re.M)
            configured = entries[-1].strip().strip("'\"") if entries else ""
        except OSError:
            return None
    candidate = Path(os.path.expandvars(configured)).expanduser()
    return candidate if candidate.is_absolute() else None


def _windows_places():
    """Where Windows keeps programs the engine's PATH may miss: the registry's PATH, then the Store, WinGet and npm."""
    env, local = os.environ, Path(os.environ["LOCALAPPDATA"])
    return [*desktop.windows_path(), local / "Microsoft/WindowsApps", local / "Microsoft/WinGet/Links",
            Path(env["APPDATA"]) / "npm", Path.home() / ".grok/bin", local / "cursor-agent", local / "hermes/bin"]


def _which(name: str, *, login: bool = True) -> str | None:
    env = os.environ
    process_path = env.get("PATH", "")
    process_candidate = shutil.which(name, path=process_path)
    if login and desktop.login_shells():
        shell = env.get("SHELL")
        if not shell:
            import pwd
            try:
                shell = pwd.getpwuid(os.getuid()).pw_shell
            except KeyError:
                shell = None
        if found := _login_program(name, shell, int(time.monotonic() // 10)):
            return found
    if process_candidate:
        return process_candidate
    search = _search_path(name)
    if found := shutil.which(name, path=search):
        _shell_paths[found] = search
    return found


def _search_path(name):
    """The engine's own PATH, then every folder programs are kept in on this system."""
    home, env = Path.home(), os.environ

    def version(directory):
        return tuple(int(part) for part in re.findall(r"\d+", directory.parent.name))

    places = [*PLACES, home / ".opencode/bin", home / ".local/share/pnpm", home / ".asdf/shims",
              home / ".local/share/mise/shims", Path("/opt/local/bin"), Path("/home/linuxbrew/.linuxbrew/bin")]
    for key in ("PNPM_HOME", "NVM_SYMLINK", "FNM_MULTISHELL_PATH", "VOLTA_HOME", "BUN_INSTALL"):
        if value := env.get(key):
            root = Path(value).expanduser()
            if root.is_absolute():
                places.append(root if key in ("PNPM_HOME", "NVM_SYMLINK", "FNM_MULTISHELL_PATH") else root / "bin")
    if name == "pi":  # Pi's own installer keeps it here when no folder of the user's own programs is on the PATH
        places.append(Path(env.get("PI_CODING_AGENT_DIR") or home / ".pi/agent").expanduser() / "bin")
    if prefix := _npm_prefix(home, env):
        places.insert(0, desktop.for_system(mac=prefix / "bin", windows=prefix, linux=prefix / "bin"))
    places += sorted(home.glob(".nvm/versions/node/*/bin"), key=version, reverse=True)
    places = [*desktop.for_system(mac=list, windows=_windows_places, linux=list)(), *places]
    return os.pathsep.join([env.get("PATH", ""), *(str(place) for place in places)])


_shell_paths = {}


def _login_names():
    return {"claude", "codex", "pi", *acp_agents.program_names()}


@functools.lru_cache(maxsize=4)
def _login_batch(shell, _period):
    """Every program the library knows, looked up by one login shell (a shell with a heavy startup costs a third of a
    second or more, and the table has seventeen names). ``None`` when the shell doesn't answer in this form: each name
    is then asked on its own, as before. A shell that fails or times out finds nothing until the next round."""
    if not shell or not Path(shell).is_absolute():
        return None
    names = sorted(_login_names())
    query = ("printf '\\n__MINI_BATCH__\\n'; for n in " + " ".join(shlex.quote(name) for name in names) + "; do "
             "p=$(command -v \"$n\"); [ -n \"$p\" ] && printf '__MINI_FOUND__%s\\t%s\\n' \"$n\" \"$p\"; done; "
             "printf '__MINI_PATH__%s\\n__MINI_DONE__\\n' \"$PATH\"")
    try:
        result = subprocess.run([shell, "-lic", query], stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                                stderr=subprocess.DEVNULL, timeout=4, cwd=Path.home(), text=True, errors="replace")
    except (OSError, subprocess.TimeoutExpired):
        return {}  # a shell that can't answer in time finds nothing this round; asking name by name would take longer
    _, start, body = result.stdout.rpartition("__MINI_BATCH__\n")
    if not start or "__MINI_DONE__" not in body:
        return None
    before, _, after = body.rpartition("__MINI_PATH__")
    path = after.splitlines()[0] if after.strip() else ""
    found = {}
    for line in before.splitlines():
        name, _, program = line.removeprefix("__MINI_FOUND__").partition("\t")
        candidate = Path(program.strip())
        if line.startswith("__MINI_FOUND__") and name in names and candidate.is_absolute() and candidate.is_file() \
                and os.access(candidate, os.X_OK):
            found[name] = (str(candidate), path)
    return found


@functools.lru_cache(maxsize=32)
def _login_program(name, shell, _period):
    if not shell or not Path(shell).is_absolute() or name not in _login_names():
        return None
    if (batch := _login_batch(shell, _period)) is not None:
        if found := batch.get(name):
            _shell_paths[found[0]] = found[1]
            return found[0]
        return None
    # Shell startup may print banners. Use a private marker; never log its output or source profile files ourselves.
    query = f"""printf '\\n__MINI_CLI__\\n'; command -v {shlex.quote(name)}; printf '\\n__MINI_PATH__%s\\n' "$PATH" """
    try:
        result = subprocess.run([shell, "-lic", query], stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                                stderr=subprocess.DEVNULL, timeout=2, cwd=Path.home(), text=True, errors="replace")
        before, sep, after = result.stdout.rpartition("__MINI_PATH__")
        _, start, line = before.rpartition("__MINI_CLI__\n")
        path = Path(line.strip())
        if start and sep and path.is_absolute() and path.is_file() and os.access(path, os.X_OK):
            _shell_paths[str(path)] = after.splitlines()[0]
            return str(path)
    except (IndexError, OSError, subprocess.TimeoutExpired):
        pass
    return None


def find_programs(name: str) -> list[str]:
    """Every copy of a program an installer needs (Node.js), first found first, where the apps' own are looked for: the
    system's old one often stands before the one a version manager keeps. ``program_env`` has the PATH each is on."""
    found = (shutil.which(name, path=folder) for folder in _search_path(name).split(os.pathsep) if folder)
    return list(dict.fromkeys(program for program in found if program))


def program_env(program):
    """What a program needs of its environment: the PATH it is on, and the folders of the sandbox it was installed in."""
    search = _shell_paths.get(program)
    folder = Path(program).parent
    if (folder / desktop.for_system(mac="node", windows="node.exe", linux="node")).is_file():
        paths = (search or os.getenv("PATH", "")).split(os.pathsep)
        search = os.pathsep.join([str(folder), *(path for path in paths if path and path != str(folder))])
    return {**desktop.sandbox_folders(program), **({"PATH": search} if search else {})}


def _with_needs(home_id, path):
    """The PATH an app's program runs with, what it needs in front where the one it would get is too old (needed.py)."""
    from fire_engine import needed
    from fire_engine.connection_setup import _app_cell

    now = path or os.getenv("PATH", "")
    better = needed.ahead(_app_cell(home_id) or {}, now)
    return path if better == now else better


def rescan():
    _login_batch.cache_clear()
    _login_program.cache_clear()
    desktop._registered_app.cache_clear()
    _shell_paths.clear()


def _extension_cli(name):
    arch = desktop.machine_arch()
    platform_name = desktop.node_platform()  # the editors name their builds as Node does (darwin, win32, linux)
    platform_name = platform_name if platform_name in ("darwin", "win32", "linux") else None
    if not arch or not platform_name:
        return None
    triple = {"arm64": "aarch64", "x64": "x86_64"}[arch] + "-" + {
        "darwin": "apple-darwin", "win32": "pc-windows-msvc", "linux": "unknown-linux-gnu",
    }[platform_name]
    exe = name + desktop.for_system(mac="", windows=".exe", linux="")
    leaf = f"bin/{triple}/{exe}" if name == "codex" else f"resources/native-binary/{exe}"
    publisher = {"codex": "openai.chatgpt", "claude": "anthropic.claude-code"}[name]
    candidates = []
    for editor in (".vscode", ".vscode-insiders", ".cursor"):
        for extension in (Path.home() / editor / "extensions").glob(f"{publisher}-*"):
            match = re.fullmatch(r"(\d+(?:\.\d+)+)(?:-(darwin|win32|linux)-(arm64|x64))?",
                                 extension.name.removeprefix(publisher + "-"))
            if not match or (match[2] and (match[2], match[3]) != (platform_name, arch)):
                continue
            path = extension / leaf
            if path.is_file() and path.resolve().is_relative_to(extension.resolve()) and os.access(path, os.X_OK):
                candidates.append((tuple(map(int, match[1].split("."))), str(path)))
    return max(candidates)[1] if candidates else None


def _codex_mac(app):
    paths = []
    for bundle in ([app] if app else []) + [d / name for d in APP_DIRS for name in ("ChatGPT.app", "Codex.app")]:
        resources = bundle / "Contents/Resources"
        package = resources / "codex-cli"
        paths.append(package / "CodexCLI.app/Contents/MacOS/codex")
        try:
            entry = (package / json.loads((package / "codex-package.json").read_text())["entrypoint"]).resolve()
            if entry.is_relative_to(package.resolve()):
                paths.append(entry)
        except (OSError, KeyError, ValueError, TypeError):
            pass
        paths.append(resources / "codex")
    return paths


def _codex_windows(app):
    paths = []
    local = Path(os.environ["LOCALAPPDATA"])
    if app:
        root = app if app.is_dir() else app.parent
        paths.extend((root / "app/resources/codex.exe", root / "resources/codex.exe"))
    staged = local / "OpenAI/Codex/bin"
    paths.extend(sorted(staged.glob("*/codex.exe"), key=lambda p: p.parent.name, reverse=True))
    paths.append(local / "Programs/OpenAI/Codex/bin/codex.exe")
    return paths


def _codex_linux(app):
    paths = []
    if app:
        paths.append(app if app.name == "codex" and app.parent.name == "resources" else app.parent / "resources/codex")
    paths.append(Path("/usr/lib/chatgpt/resources/codex"))
    return paths


def find_codex(*, login: bool = True) -> str | None:
    """Codex as the ChatGPT app keeps it, else on the user's own PATH, else an editor's. ``login=False`` asks no login shell."""
    app = desktop.registered_app("codex")
    paths = desktop.for_system(mac=_codex_mac, windows=_codex_windows, linux=_codex_linux)(app)
    return next((str(p) for p in paths if p.is_file() and os.access(p, os.X_OK)), None) \
        or (_which("codex") if login else _which("codex", login=False)) or _extension_cli("codex")


def claude_roots():
    return [desktop.app_data("Claude"), *desktop.for_system(mac=list, windows=_claude_windows_roots, linux=list)()]


def _claude_windows_roots():
    """Claude's other data folders on Windows: the per-user data copies and the Store package's."""
    local = Path(os.environ["LOCALAPPDATA"])
    return [*(local / "Claude-Data").glob("claude_*"),
            *(p / "LocalCache/Roaming/Claude" for p in (local / "Packages").glob("Claude_*"))]


def find_claude(*, login: bool = True) -> str | None:
    leaf = desktop.for_system(mac="claude.app/Contents/MacOS/claude", windows="claude.exe", linux="claude")
    candidates = []
    for root in claude_roots():
        for version in (root / "claude-code").glob("*"):
            if not re.fullmatch(r"\d+\.\d+\.\d+", version.name) or not version.is_dir():
                continue
            dirs = [version, *(p for p in version.glob("*") if re.fullmatch(r"[a-fA-F0-9]{12}", p.name))]
            for folder in dirs:
                path = folder / leaf
                if path.is_file() and os.access(path, os.X_OK):
                    candidates.append((tuple(map(int, version.name.split("."))), str(path)))
    if candidates:
        return max(candidates)[1]
    return (_which("claude") if login else _which("claude", login=False)) or _extension_cli("claude")


def claude_app() -> bool:
    if desktop.registered_app("claude"):
        return True
    return desktop.for_system(
        mac=lambda: any((apps / "Claude.app").is_dir() for apps in APP_DIRS),
        windows=lambda: (Path(os.environ["LOCALAPPDATA"]) / "AnthropicClaude").is_dir(),
        linux=lambda: desktop.desktop_entry("claude") is not None)()


def _resources(app):
    path = desktop.registered_app(app)
    if path is None:
        return None
    folder = path if path.is_dir() else path.parent
    beside = folder / "resources"
    # A Store package has the app in a folder of its own.
    packaged = beside if beside.is_dir() else folder / "app/resources"
    return desktop.for_system(mac=path / "Contents/Resources", windows=packaged, linux=beside)


def _expand(text):
    return Path(text.replace("%LOCALAPPDATA%", os.environ.get("LOCALAPPDATA", "")) if "%" in text else text).expanduser()


def _usable(path):
    return path.is_file() and os.access(path, os.X_OK)


def _find_stamp(spec, hint):
    """A bundled runtime: the install stamp inside the desktop app says which command to run."""
    resources = _resources(spec["app"])
    if resources is None:
        return None
    root = resources / hint["resources"]
    for stamp in (root / name for name in hint["stamps"]):
        try:
            data = json.loads(stamp.read_text())
            for key in hint["path"]:
                data = data[key]
            path = root / data
            if path.resolve().is_relative_to(root.resolve()) and _usable(path):
                return str(path)
        except (OSError, ValueError, KeyError, TypeError):
            continue
    return next((str(path) for name in hint["fallbacks"]
                 if _usable(path := root / name) and path.resolve().is_relative_to(root.resolve())), None)


def _find_sidecar(spec, hint):
    """The agent's own executable inside its desktop app, or where the app's package puts it (the row's ``packaged``)."""
    system = desktop.node_platform()  # agents.json names systems as Node does
    app, leaf = desktop.registered_app(spec["app"]), hint["files"].get(system)
    if app is None or leaf is None:
        return None
    places = [_resources(spec["app"]) / leaf]
    if beside := hint.get("packaged", {}).get(system):
        places.append((app if app.is_dir() else app.parent) / beside)
    return next((os.path.normpath(path) for path in places if _usable(path)), None)


def _find_folders(spec, hint):
    """Vendor install folders. A folder that also holds other programs' links must resolve into the vendor's own."""
    for place in hint["folders"]:
        if place.get("os") not in (None, desktop.node_platform()):
            continue
        root = _expand(place["path"])
        if place["path"].startswith("%LOCALAPPDATA%") and not os.getenv("LOCALAPPDATA"):
            continue
        for name in hint["names"]:
            candidate = root / name
            if inside := place.get("resolvesInside"):
                if not candidate.resolve().is_relative_to(_expand(inside)):
                    continue
            if _usable(candidate):
                return str(candidate)
    return None


_HINTS = {"stamp": _find_stamp, "sidecar": _find_sidecar, "folders": _find_folders}


@functools.lru_cache(maxsize=32)
def _holds(path, words, _size, _changed):
    """Whether this file holds these words (read once, until the file changes)."""
    try:
        with open(path, "rb") as f, mmap.mmap(f.fileno(), 0, access=mmap.ACCESS_READ) as data:
            return data.find(words.encode()) >= 0
    except (OSError, ValueError):
        return False


def _is_window(spec, path):
    """The program the agent's desktop app is opened with, where that app has the agent's own program apart."""
    sidecar = next((hint for hint in spec["find"] if hint["kind"] == "sidecar"), None)
    app = sidecar and desktop.registered_app(spec["app"])
    return bool(app and app.resolve() == path and (own := _find_sidecar(spec, sidecar)) and Path(own) != path)


def _another(spec, program):
    """A program with the agent's name that isn't the agent, told without running it: the agent's own desktop app (a
    Linux package links the app itself as /usr/bin/<name>), or another vendor's program (the row's ``notA``)."""
    path = Path(program).resolve()
    if spec["app"] and ((path.parent / "resources/app.asar").is_file() or _is_window(spec, path)):
        return True
    if not (words := spec.get("notA")):
        return False
    try:
        now = path.stat()
    except OSError:
        return False
    return _holds(str(path), words, now.st_size, now.st_mtime_ns)


def find_agent(agent_id: str, *, login: bool = True) -> str | None:
    """Find an ACP agent's program from its row in the table: the names on the user's own PATH first (login shell,
    version managers, npm prefixes, WinGet: ``_which``), then the places its row names. ``login=False`` asks no login shell.
    An app that was another program before (``earlier``) is looked for as what it is now, then as that."""
    spec = acp_agents.row(agent_id)
    return _find(spec, login) or (_find(acp_agents.earlier(spec), login) if spec.get("earlier") else None)


#: "0": an app that was another program before is only the program it is given (tools/engine_env.py: every test).
OTHER_PROGRAM = "FIRE_OTHER_PROGRAM"


def present_program(agent_id: str, program: str) -> str:
    """The app as it is now, where this machine has it, else ``program``: the one the app was before."""
    spec = acp_agents.row(agent_id)
    return program if os.environ.get(OTHER_PROGRAM) == "0" or acp_agents.is_present(spec, program) else _find(spec, True) or program


def other_program(agent_id: str, program: str) -> str | None:
    """For an app that was another program before: the present one's earlier, or the earlier one's present; None: not here."""
    spec = acp_agents.row(agent_id)
    if not spec.get("earlier") or os.environ.get(OTHER_PROGRAM) == "0":
        return None
    if not acp_agents.is_present(spec, program):
        return _find(spec, True)
    found = _find(acp_agents.earlier(spec), True)
    return found if found and not acp_agents.is_present(spec, found) else None


def _find(spec, login):
    for name in spec["programs"]:
        if (program := _which(name) if login else _which(name, login=False)) and _is_it(spec, program):
            return program
    for hint in spec["find"]:
        if (found := _HINTS[hint["kind"]](spec, hint)) and _is_it(spec, found):
            return found
    return None


def _is_it(spec, program):
    return not _another(spec, program) and acp_agents.is_present(spec, program)


def find_hermes():
    return find_agent("hermes")


def find_cursor():
    return find_agent("cursor")


def find_opencode():
    return find_agent("opencode")


def bridge_suggestions(homes: list[dict]) -> list[dict]:
    """Recognize a few local coding agents by app or executable presence, without launching them."""
    listed = {row.get(key) for row in homes for key in ("id", "agent")}
    def here(spec):
        return (any((folder / bundle).is_dir() for folder in APP_DIRS for bundle in spec["bundles"])
                or ((program := _which(spec["programs"][0]))
                    and (_is_it(spec, program) or _is_window(spec, Path(program).resolve())))
                or (spec.get("earlier") and here({**acp_agents.earlier(spec), "bundles": []})))

    return [{"id": key, "name": spec.get("shortName") or spec["name"], "agent": key}
            for key, spec in acp_agents.rows().items()
            if spec["bundles"] and key not in listed and acp_agents.shown(key) and here(spec)]


@dataclass(frozen=True)
class Shipped:
    """One app with a connection in the library."""

    id: str
    name: str
    agent: str
    #: The environment variable the bridge reads for the app's program (the recipe sets it).
    program_env: str
    find: Callable[[], str | None]
    #: The app is on this Mac, even when the program its connection needs isn't (then ``missing`` says so).
    here: Callable[[], bool]
    missing: str
    #: Where it keeps its keys (``key_folders.py``); an app in the ACP table says it in its row.
    key_folders: tuple[str | dict, ...] = ()


SHIPPED: dict[str, Shipped] = {
    "pi": Shipped("pi", "Pi", "pi", "FIRE_PI_CLI", lambda: _which("pi"), lambda: bool(desktop.registered_app("pi")),
                  "Install the Pi command-line tool",
                  ("~/.pi", "%PI_CODING_AGENT_DIR%", "%PI_CODING_AGENT_SESSION_DIR%")),
    "codex": Shipped("codex", "Codex", "codex", "CODEX_CLI", find_codex, lambda: bool(desktop.registered_app("codex") or desktop.registered_app("chatgpt")),
                     desktop.for_system(
                         mac="Install ChatGPT with Codex, or the Codex CLI",
                         windows="Install the Codex CLI",
                         linux="Install the Codex CLI"),
                     ({"path": "~/.codex", "open": ["worktrees", "attachments"]},
                      {"path": "%CODEX_HOME%", "open": ["worktrees", "attachments"]})),
    "claude-code": Shipped("claude-code", "Claude Code", "claude", "CLAUDE_CODE_CLI", find_claude,
                           claude_app,
                           desktop.for_system(
                               mac="Claude Code's connection needs its command-line tool, claude, and it isn't on "
                                   "this Mac. Install Claude Code's CLI, then connect again.",
                               windows="Install the Claude Code CLI",
                               linux="Install the Claude Code CLI"),
                           ("~/.claude", "%CLAUDE_CONFIG_DIR%")),
}
for key, spec in acp_agents.rows().items():
    # An agent's row shows in setup only when its program (or, for the three with a desktop app, the app) is on this machine.
    SHIPPED[key] = Shipped(key, spec["name"], key, spec["programEnv"], functools.partial(find_agent, key),
                           (lambda app=spec["app"]: bool(app and desktop.registered_app(app))),
                           f"Install {spec['name']} to connect it.")


def _runs_from(pid: int, folder: Path) -> bool:
    """Is this process a bridge from ``folder`` (its command names the folder, or it runs in it)?"""
    from fire_engine.machine_readings import runs_from
    return runs_from(pid, {str(folder), str(folder.resolve())})


def _runs_bridge(recipe: dict, bridge: Path) -> bool:
    """Does this recipe run ``bridge`` (an argument naming it, absolute or from the recipe's folder)?"""
    cwd = Path(str(recipe.get("cwd") or "")).expanduser()
    for arg in recipe.get("command") or []:
        path = Path(str(arg)).expanduser()
        if (path if path.is_absolute() else cwd / path) == bridge:
            return True
    return False


class Library:
    """The shipped connections, for one Fire folder."""

    def __init__(self, root: Path, *, shipped: dict[str, Shipped] | None = None, python: str | None = None,
                 library_dir: Path = LIBRARY_DIR) -> None:
        self.root = Path(root)
        self.homes_dir = self.root / "homes"
        off = (os.environ.get(ENABLED_ENV) or "").strip().lower() in ("off", "0", "no")
        self.shipped = {} if off and shipped is None else dict(SHIPPED if shipped is None else shipped)
        # abspath, not realpath: a venv's python is a symlink, and resolving it would lose the venv's packages
        self.python = python or os.path.abspath(sys.executable)
        self.library_dir = Path(library_dir)

    def __contains__(self, home_id: str) -> bool:
        return home_id in self.shipped

    # ── an entry for a shipped app ──

    def bridge(self, home_id: str) -> Path:
        library = "acp" if home_id in ACP_AGENTS and home_id != "copilot" else home_id
        if home_id in ACP_AGENTS:
            library = acp_agents.row(home_id).get("bridge", library)
        return self.library_dir / library / "bridge.py"

    def recipe(self, home_id: str, program: str, *, previous: dict | None = None) -> dict:
        """Run the shipped bridge with the selected executable and the existing vendor profile."""
        app = self.shipped[home_id]
        previous = previous or {}
        env = dict(previous.get("env") or {})
        for name, value in desktop.sandbox_folders(env.get(app.program_env)).items():
            if env.get(name) == value:
                del env[name]  # the program before was a Flatpak
        own = program_env(program)
        path = own.pop("PATH", None)
        theirs = "PATH" in env and env["PATH"] != previous.get("discoveredPath")
        if theirs:
            path = None  # A profile's explicit PATH wins over discovery.
        elif path is None and env.get(app.program_env) == program:
            path = previous.get("discoveredPath")
        elif path is None and "discoveredPath" in previous:
            env.pop("PATH", None)
        if not theirs:
            path = _with_needs(home_id, path)
        env = {**own, **env, "PYTHONDONTWRITEBYTECODE": "1"}
        env[app.program_env] = program
        if path is not None:
            env["PATH"] = path
        return {"command": [self.python, str(self.bridge(home_id))], "cwd": str(self.root / "state" / home_id),
                "log": str(self.root / "logs" / f"{home_id}.log"), "env": env,
                **({"discoveredPath": path} if path is not None else {})}

    def _write(self, home_id: str, entry: dict) -> None:
        for folder in (self.homes_dir, self.root / "state", self.root / "state" / home_id, self.root / "logs"):
            registry.ensure_private_dir(folder)
        registry.write_private_json(registry.entry_path(self.homes_dir, home_id), entry)

    def _entry(self, home_id: str) -> dict | None:
        return registry.read_json(registry.entry_path(self.homes_dir, home_id))

    # ── what the doors read ──

    def rows(self) -> list[dict]:
        """A row for each shipped app on this Mac that has no entry: the "+" card offers it in one click."""
        out = []
        for home_id, app in self.shipped.items():
            if acp_agents.hidden(home_id):
                continue  # an agent app not verified end to end: in the table, never offered
            if registry.entry_path(self.homes_dir, home_id).exists():
                continue
            program = app.find()
            if not program and not app.here():
                continue
            out.append({"id": home_id, "name": app.name, "agent": app.agent, "state": "available",
                        "reason": AVAILABLE if program else app.missing, "switchedOn": [], "notOffered": {},
                        "setupChat": False, "builtIn": True})
        return out

    def connect(self, home_id: str, *, program: str | None = None) -> tuple[int, dict]:
        """The "+" card's one click: write the entry; the watcher starts the shipped bridge."""
        app = self.shipped[home_id]
        if acp_agents.hidden(home_id):
            return 404, {"error": f"{app.name} can’t be connected here yet"}
        program = program or app.find()
        if not program:
            return 409, {"error": app.missing}
        entry = self._entry(home_id)
        if entry is None:
            entry = {"name": app.name, "agent": app.agent}
        elif (home_id in ACP_AGENTS or home_id == "pi") and entry.get("library") != home_id:
            return 409, {"error": "This app already has its own connection."}
        previous = entry.get("recipe") if entry.get("library") == home_id else None
        recipe = self.recipe(home_id, program, previous=previous)
        self._write(home_id, {**entry, "library": home_id, "recipe": recipe})
        logger.info("library: connected %s (%s)", app.name, program)
        return 200, {"ok": True, "id": home_id, "name": app.name}

    def program_gone(self, home_id: str, entry: dict) -> bool:
        """The app itself is no longer where its connection looks for it (``refresh_recipe`` found it nowhere else)."""
        if entry.get("library") != home_id or home_id not in self.shipped:
            return False
        program = ((entry.get("recipe") or {}).get("env") or {}).get(self.shipped[home_id].program_env)
        return isinstance(program, str) and not os.access(program, os.X_OK)

    def refresh_recipe(self, home_id: str, entry: dict, *, failed: bool = False, save: bool = True) -> dict:
        """Repair a shipped recipe in place, preserving the home and the vendor profile."""
        if entry.get("library") != home_id or home_id not in self.shipped:
            return entry
        app = self.shipped[home_id]
        recipe = entry.get("recipe") or {}
        env = dict(recipe.get("env") or {})
        pinned = env.get(app.program_env)
        usable = isinstance(pinned, str) and Path(pinned).is_file() and os.access(pinned, os.X_OK)
        if failed:
            rescan()
        found = app.find() if failed or not usable else None
        program = pinned if usable else found
        if not program:
            return entry
        updated = self.recipe(home_id, program, previous=recipe)
        renamed = home_id in ACP_AGENTS and entry.get("name") in acp_agents.row(home_id).get("namesBefore", ())
        if updated == recipe and not renamed:
            return entry
        replacement = {**entry, "recipe": updated, **({"name": app.name} if renamed else {})}
        if save:
            latest = self._entry(home_id)
            if latest != entry:
                return latest or entry
            self._write(home_id, replacement)
        return replacement

    # ── at engine start ──

    async def move_over(self) -> list[str]:
        """Entries for a shipped app that run an agent-built bridge (``<root>/bridges/<id>/``) get the shipped recipe,
        and a shipped entry's recipe follows this install (its Python, its path). Returns the ids moved over."""
        moved = []
        for home_id, app in self.shipped.items():
            entry = self._entry(home_id)
            recipe = entry.get("recipe") if isinstance(entry, dict) else None
            if not isinstance(recipe, dict):
                continue
            env = recipe.get("env") if isinstance(recipe.get("env"), dict) else {}
            program = env.get(app.program_env)
            if not (isinstance(program, str) and os.access(program, os.X_OK)):
                program = app.find()
            legacy = self.root / "bridges" / home_id
            if entry.get("library") == home_id:
                await asyncio.to_thread(self.refresh_recipe, home_id, entry)
                await self._onto_present(home_id, program)
                continue
            if home_id in ACP_AGENTS or not _runs_bridge(recipe, legacy / "bridge.py"):
                continue  # an agent's own bridge elsewhere: its agent's to change
            if not program:
                logger.warning("library: %s's entry not moved over: %s", home_id, app.missing)
                continue
            await self._stop_old(home_id, legacy)  # first, so what it saves as it stops comes along
            self._carry_state(home_id, legacy)
            self._write(home_id, {**entry, "library": home_id, "recipe": self.recipe(home_id, program)})
            logger.info("library: %s moved over to the shipped connection (was %s)", app.name, legacy)
            moved.append(home_id)
        return moved

    async def _onto_present(self, home_id: str, program: str | None) -> None:
        """A connection to the program an app was before goes to what the app is now, once that is here and somebody is
        signed in to it. Its chats stay: the bridge opens those of the earlier program with that program."""
        if not program or not (home_id in ACP_AGENTS and acp_agents.row(home_id).get("earlier")):
            return
        from fire_engine.connection_setup import signed_in

        present = await asyncio.to_thread(present_program, home_id, program)
        if present != program and await signed_in(home_id, present):
            self.connect(home_id, program=present)

    def _carry_state(self, home_id: str, legacy: Path) -> None:
        """A bridge that kept its state in its own folder: copy it to <root>/state/<id>/, once (Claude Code's
        hosted.json: its talk chat and the chats it runs). Codex's is already there."""
        source = legacy / "state"
        target = self.root / "state" / home_id
        if not source.is_dir():
            return
        registry.ensure_private_dir(self.root / "state")
        registry.ensure_private_dir(target)
        for item in source.iterdir():
            if item.is_file() and not (target / item.name).exists():
                shutil.copy2(item, target / item.name)
                (target / item.name).chmod(0o600)

    async def _stop_old(self, home_id: str, legacy: Path) -> None:
        """Stop the agent-built bridge once (only if it is that bridge), and wait for it to go, so the shipped one
        takes its place on the watcher's next start."""
        live = registry.read_json(registry.live_path(self.homes_dir, home_id)) or {}
        pid = live.get("pid")
        if not isinstance(pid, int) or not registry.pid_alive(pid) or not _runs_from(pid, legacy):
            return
        try:
            os.kill(pid, signal.SIGTERM)
        except OSError:
            return
        deadline = time.monotonic() + STOP_WAIT_S
        while time.monotonic() < deadline and registry.pid_alive(pid):
            await asyncio.sleep(0.1)


__all__ = ["AVAILABLE", "LIBRARY_DIR", "Library", "SHIPPED", "Shipped", "find_claude", "find_codex"]


if __name__ == "__main__":  # what this Mac has: python -m fire_engine.connections
    print(json.dumps({app.id: {"here": app.here(), "program": app.find()} for app in SHIPPED.values()}, indent=2))
