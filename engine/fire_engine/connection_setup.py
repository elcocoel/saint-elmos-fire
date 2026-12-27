"""First-use handoffs for the shipped homes. Listing observes; only an explicit action opens or installs."""
from __future__ import annotations

import asyncio
import base64
import contextlib
import json
import logging
import os
import platform
import re
import shutil
import subprocess
import sys
import tempfile
import time
import urllib.request
from pathlib import Path

import yaml

from connections.codex.native import RPC
from connections.pi.pi_rpc import PiRpc
from fire_engine.boxes.said import about, clean
from fire_engine import desktop_platform as desktop
from fire_engine.cli_launch import launch
from fire_engine.connected_updates import PROGRAM_APPS, update_environment
from fire_engine.fire_folder import fire_folder
from fire_engine import acp_agents, acp_dialect, platform_data, release_app, worker_process
from fire_engine.acp_client import AGENTS as ACP_AGENTS, AcpClient, AcpClosed, AcpError
from fire_engine.connections import AVAILABLE, claude_roots, find_programs, program_env, rescan
from fire_engine.homes import said
from fire_engine.homes.said import blocker
from fire_engine.orca_rpc import OrcaUnavailable

log = logging.getLogger(__name__)

NAMES = {"orca": "Orca", "codex": "Codex", "claude-code": "Claude Code", **ACP_AGENTS, "pi": "Pi"}
AGENTS = {"orca": "orca", "codex": "codex", "claude-code": "claude", **{key: key for key in ACP_AGENTS}, "pi": "pi"}
# Vendor pages and the sign-in and install steps of every ACP agent come from its row in the table (agents.json).
VENDOR_SETUP = {key: acp_agents.link(key, "setup") for key in ACP_AGENTS}
VENDOR_ACCESS = {**{key: acp_agents.link(key, "access") for key in ACP_AGENTS}, "pi": "https://pi.dev/docs/latest/providers"}
#: What the person does in the app itself to sign in, where the ACP table doesn't say it: Pi has it on its own screen only.
SIGN_IN = {"pi": {"login": {"args": []}, "reason": "Type /login in Pi and choose a provider."}}
REASONS = {
    "finish-hermes": "Finish setting up Hermes to connect it here.",
    "enable-hermes-acp": "Add the Hermes component that lets Fire connect.",
    "repair-hermes": "Repair the Hermes installation to connect it here.",
    "sign-in": "Sign in to connect this account.",
    "access": "This account’s policy prevents access.",
    "quota": "This account has reached its usage limit.",
    "retry": "The app didn’t answer. Check that it opens by itself, then press Try again.",
    "update": "This version needs an update to connect.",
    "open-code": "Open Code to connect Claude.",
    "open-claude": "Select Code once in Claude.",
    "open-orca": "Open Orca to bring your chats here.",
    "reconnect": "Reconnect Orca to bring your chats here.",
    "install": "Install the app to connect it here.",
    "retry-install": "The installer didn’t finish.",
}


def sign_in(key):
    """An app's own sign-in: its row in the ACP table, or ``SIGN_IN``."""
    return acp_agents.sign_in(key) if key in ACP_AGENTS else SIGN_IN.get(key, {})


#: The reasons above that say what went wrong, as setup's tile has them.
SHORT = {"access": said.SHORT["access"], "quota": said.SHORT["quota"], "retry": said.SHORT["silent"]}


def with_program(details, program):
    """A failure's details with the program Fire picked (the user may have several; the home folder as ~) above their last
    line, Fire's version."""
    *lines, version = details.splitlines()
    return "\n".join([*lines, *([f"program: {clean(program)}"] if program else []), version])


def own_words(key, action, what):
    """An app's own name for its sign-in (``step``) and what it asks (``reason``), where it has a setup instead (Goose)."""
    return sign_in(key).get(what) if action == "sign-in" else None


#: How long Codex may take to start. The first start after an install or an update puts every old chat in Codex's index
#: (24,000 took 87 s beside the voice's download), and one that is stopped halfway refuses the next starts for minutes.
CODEX_START_S = 300
#: How long a started Codex may take to say whose account it is: it can ask ChatGPT first.
CODEX_ACCOUNT_S = 30

#: The button for each thing said of an app that can't be reached (homes/said.py); the rest are named as their step is.
STEPS = {"missing": "install", "start": "retry", "silent": "retry", "error": "retry"}

#: Page two's other apps: the apps with a built-in bridge that aren't on this machine, each installed
#: by its vendor's own per-user installer or release (no admin password) once the user selects it and presses Continue, then
#: connected like a found app. What each platform installs, and whether setup offers it there, is data
#: (``platform_data.json``, installers): a vendor's script, a program from the vendor's release (``release_app.py``), or
#: Orca's desktop installer, which opens for the user. ``mb``
#: is the space an app takes once installed, where it was measured (on a Mac, arm64, in a scratch home).
DOWNLOADS = tuple(platform_data.data()["installers"]["apps"])


def _app_cell(key, system=None, machine=None):
    """The app's installer cell on this platform, or None when it has none here (a reason). A desktop installer is a
    release asset built for a chip: it comes from the app's cell for this system and chip, or its ``source`` entry for
    a machine Fire ships no build for but runs from source (an Intel Mac)."""
    try:
        app = platform_data.data()["installers"]["apps"][key]
        cell = platform_data.cell(("installers", "apps", key, "platforms"), platform_data.here())
        if cell.get("kind") in ("desktop", "release"):
            chip = desktop.machine_key(system, machine)
            cell = app["platforms"].get(chip) or app.get("source", {}).get(chip)
            if cell is None or set(cell) == {"reason"}:
                return None
    except (platform_data.PlatformGap, desktop.UnsupportedPlatform, KeyError):
        return None
    return cell


def _offered(key):
    cell = _app_cell(key)
    return cell is not None and cell.get("offered", True)


#: Actions the person is in the middle of (a sign-in open in the terminal, an install running): checked soon, never
#: slower than RECHECK_ACTIVE_MAX. Every other answer waits for the person, and is asked about less and less.
ACTIVE = ("waiting-code", "opening", "installing", "updating", "checking-access", "signing-in")
RECHECK_FIRST, RECHECK_ACTIVE_MAX, RECHECK_IDLE_FIRST, RECHECK_IDLE_MAX = 4.0, 20.0, 15.0, 120.0
#: The answers setup looks at again by itself, on its own deadline (next_check).
RECHECK_ACTIONS = ("waiting-code", "opening", "installing", "install", "open-orca", "open-code", "sign-in", "retry",
                   "updating", "checking-access")


#: While the person finishes a sign-in in the app itself (pressed in setup or on a row), Fire looks every second (two for
#: an app whose check starts the app itself) for this long, so it moves on as soon as they are done; then the pace above.
SIGNING_WINDOW = 300.0
#: The order setup recommends one app in, when several are on this machine (setup's page two, alpha).
RECOMMENDED = ("claude-code", "codex", "cursor")
#: What the person finishes in the app's own window, terminal or page; Fire watches for it closely meanwhile.
FINISHED_IN_APP = ("sign-in", "open-code", "open-claude", "finish-hermes", "access", "quota")


def signing_delay(key):
    """Seconds between checks while a sign-in is open: 1, or 2 where the check starts the app's own process."""
    if key == "claude-code":
        return 1.0  # `claude auth status`
    check = acp_agents.sign_in(key).get("check") if key in ACP_AGENTS else None
    return 1.0 if check and check.get("args") else 2.0


def recommended(rows):
    """The one app setup puts forward: one already connected, else one signed in and ready to connect, else one on this
    machine that needs its sign-in, else one to install; within each, Fire's order (RECOMMENDED), then the listing's."""
    rank = {key: i for i, key in enumerate(RECOMMENDED)}
    rows = sorted((r for r in rows if r.get("id")), key=lambda r: rank.get(r["id"], len(rank)))
    tiers = (lambda r: r.get("state") == "connected" and not r.get("action"),
             lambda r: r.get("state") == "available" and r.get("action") in (None, "connect"),
             lambda r: r.get("action") in FINISHED_IN_APP,
             lambda r: r.get("action") in ("install", "update"))
    for tier in tiers:
        found = next((r["id"] for r in rows if tier(r)), None)
        if found:
            return found
    return None


def recheck_delay(action, repeats):
    """Seconds until an app is checked again: doubling with each same answer (4 s to 20 s while the person is in the middle of
    something, 15 s to 2 min otherwise)."""
    if action in ACTIVE:
        return min(RECHECK_FIRST * 2 ** min(repeats, 5), RECHECK_ACTIVE_MAX)
    return min(RECHECK_IDLE_FIRST * 2 ** min(repeats, 5), RECHECK_IDLE_MAX)


async def command(*args, timeout=12, env=None, cwd=None, detached=False, app=None):
    """``detached``: no terminal to ask in (an installer's questions take their defaults and never wait for an answer)."""
    app = app or PROGRAM_APPS.get(Path(args[0]).stem.lower())
    argv, child_env = launch(args, {**os.environ, **program_env(str(args[0])), **(env or {})}, app=app)
    proc = await asyncio.create_subprocess_exec(*argv, stdin=asyncio.subprocess.DEVNULL,
                                                stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE,
                                                env=child_env, cwd=cwd or fire_folder(), start_new_session=detached)
    finished = False
    try:
        out, err = await asyncio.wait_for(proc.communicate(), timeout)
        finished = True
        # Each in the code page it was written in: the apps' own words are UTF-8, Windows' tools write the console's.
        return proc.returncode, desktop.tool_text(out), desktop.tool_text(err)
    finally:
        await worker_process.end_command(proc, detached=detached, finished=finished)


class DidNotStart(RuntimeError):
    """The app's program ended before it answered; its own last words."""


async def account(home_id, program, env=None):
    """Whether someone is signed in to the app, by its own status: (what it needs or None, the account's name or None).
    No app is ever sent a message to find out: a problem only a message shows comes up at the person's first one."""
    if home_id == "claude-code":
        code, out, err = await command(program, "auth", "status", env=env, app=home_id)
        try:
            data = json.loads(out)
        except ValueError:
            if (asks := blocker(err or out)) == "retry":
                raise RuntimeError(err or out or f"it ended with code {code} and without a word") from None
            return asks, None
        if not isinstance(data, dict):
            return "update", None
        if data.get("loggedIn") is False:
            reason = blocker(data.get("error") or err)
            return (reason if reason in ("access", "quota") else "sign-in"), None
        if code or data.get("loggedIn") is not True:
            return blocker(err or data.get("error")), None
        method = data.get("authMethod")
        label = {"oauth_token": "Claude account", "api_key": "API billing"}.get(method, method) if isinstance(method, str) else None
        return None, data.get("orgName") or data.get("email") or label

    if home_id in ACP_AGENTS:
        child_env = {**os.environ, **program_env(program), **(env or {})}
        check = acp_agents.sign_in(home_id).get("check")
        if check and not any(child_env.get(name) for name in check.get("skipEnv", ())):
            # The vendor's own account command: it sends no message.
            code, output, error = await command(program, *check["args"], env=env, app=home_id)
            result = blocker(output + error)
            if result != "retry" or (code and check.get("exitMeansSignedOut")):
                return (result if result != "retry" else "sign-in"), None
        probe = await asyncio.to_thread(acp_agents.probe_env, home_id, child_env)
        client = AcpClient()
        try:
            info = await client.start(program, {**child_env, **(probe or {})}, agent=home_id)
            methods = info.get("authMethods") or []
            if home_id == "hermes" and {method.get("id") for method in methods} == {"hermes-setup"}:
                return "sign-in", None
            if asks := acp_agents.sign_in(home_id).get("asks"):
                try:
                    kept = await client.call(asks["method"], {})
                except AcpError as exc:
                    if exc.code != acp_dialect.NO_SUCH_METHOD:
                        raise
                else:
                    if not all(kept.get(name) for name in asks["needs"]):
                        return "sign-in", None
            if probe is not None:
                # An agent with no account command refuses a new session when nobody is signed in (nothing is sent to a model).
                try:
                    opened = await client.call("session/new", {"cwd": str(fire_folder()), "mcpServers": []}, timeout=20)
                except AcpError as exc:
                    return ("sign-in" if exc.code == -32000 else blocker(exc)), None
                if "close" in (client.capabilities.get("sessionCapabilities") or {}) and opened.get("sessionId"):
                    with contextlib.suppress(AcpError, TimeoutError):
                        await client.call("session/close", {"sessionId": opened["sessionId"]}, timeout=5)
            return None, None
        except AcpError as exc:
            if exc.code == -32000:
                return "sign-in", None
            if isinstance(exc, AcpClosed):
                startup_error = await client.startup_error()
                if home_id == "hermes":
                    if "no dependency environment is committed" in startup_error.lower():
                        return "repair-hermes", None
                    if "protocol packages are missing" in startup_error.lower():
                        return "enable-hermes-acp", None
                if (asks := blocker(startup_error)) == "retry":
                    raise DidNotStart(startup_error or "it ended without a word") from exc
                return asks, None
            raise
        finally:
            await client.close()

    if home_id == "pi":
        # Pi lists the models of the providers someone is signed in to: none is nobody. No chat is kept, nothing is sent.
        async with PiRpc.open(program, str(fire_folder()), "--no-session",
                              env={**os.environ, **program_env(program), **(env or {})}) as pi:
            return (None if (await pi.call("get_available_models"))["models"] else "sign-in"), None

    rpc = RPC()
    try:
        await rpc.start(program, quiet=True, env={**os.environ, **program_env(program), **(env or {})}, wait=CODEX_START_S)
        async with asyncio.timeout(CODEX_ACCOUNT_S):
            data = await rpc.call("account/read", {"refreshToken": False})
            identity = data.get("account")
            if isinstance(identity, dict):
                return None, identity.get("email") or ("API billing" if identity.get("type") == "apiKey" else identity.get("type"))
            if data.get("requiresOpenaiAuth") is False:
                return None, "Configured provider"
            return ("sign-in" if "account" in data else "update"), None
    finally:
        await rpc.close()


def _orca_asset(system, machine, package):
    """The pattern of the release asset for this system and chip (None: this machine's own): a package manager's file
    where there is one, else the AppImage."""
    assets = _app_cell("orca", system, machine)["assets"]
    return assets[package if package in assets else "appimage" if "appimage" in assets else next(iter(assets))]


ORCA_RELEASES = "https://github.com/stablyai/orca/releases"


def _fetch_orca():
    package = "deb" if shutil.which("dpkg") else "rpm" if shutil.which("rpm") else None
    pattern = _orca_asset(None, None, package)
    # The release's own list of its files, as Orca's updater reads it. GitHub's API says the same, but answers an internet
    # address only 60 times an hour, and an office or a VPN shares one address.
    index = f"{ORCA_RELEASES}/latest/download/{_app_cell('orca')['index']}"
    with urllib.request.urlopen(index, timeout=12, context=desktop.download_tls_context()) as response:
        release = yaml.safe_load(response.read(1_000_000))
    asset = next((a for a in release["files"] if re.fullmatch(pattern, a["url"])), None)
    if not asset or not re.fullmatch("[A-Za-z0-9+/]{86}==", asset.get("sha512") or ""):
        raise RuntimeError("The installer could not be verified.")
    if not re.fullmatch(r"[0-9]+(\.[0-9]+)+[0-9A-Za-z.-]*", str(release["version"])):
        raise RuntimeError("Unexpected installer location.")
    folder = desktop.app_data("Fire") / "installers"
    folder.mkdir(mode=0o700, parents=True, exist_ok=True)
    target = folder / asset["url"]
    with release_app.fetched({"browser_download_url": f"{ORCA_RELEASES}/download/v{release['version']}/{asset['url']}",
                              "size": asset["size"], "digest": "sha512:" + base64.b64decode(asset["sha512"]).hex()},
                             folder) as partial:
        partial.chmod(0o700)
        os.replace(partial, target)
    return target


async def install_orca():
    desktop.refuse_opening("an installer")  # a scratch world or a test fetches and opens no installer (FIRE_NO_OPEN)
    installer = await asyncio.to_thread(_fetch_orca)
    if installer.suffix == ".AppImage":
        return  # This is the installed user-owned launcher. Open Orca is its own button.
    # The system's installer must outlive Fire's quit, update and restart.
    try:
        await desktop.open_link(installer)
    except OSError as exc:
        raise RuntimeError("The installer couldn’t open.") from exc


#: PowerShell's execution-policy scopes (about_Execution_Policies). Group Policy's two come first and always win.
POLICY_SCOPES = ("MachinePolicy", "UserPolicy", "Process", "CurrentUser", "LocalMachine")
POLICY_PROBE = "Get-ExecutionPolicy -List | ForEach-Object { '{0}={1}' -f $_.Scope, $_.ExecutionPolicy }"


async def policy_unset():
    """True only when PowerShell reports every execution-policy scope Undefined: nobody chose a policy, and the built-in
    default (Restricted on Windows clients) would refuse any script run with -File. A scope that is set, by Group Policy or
    by the user, a probe that fails, or any other answer: False, and that policy decides."""
    encoded = base64.b64encode(POLICY_PROBE.encode("utf-16le")).decode("ascii")
    try:
        code, out, _ = await command("powershell.exe", "-NoProfile", "-NonInteractive", "-EncodedCommand", encoded,
                                     timeout=20)
    except (OSError, TimeoutError):
        return False
    lines = sorted(line.strip() for line in out.splitlines() if line.strip())
    return code == 0 and lines == sorted(f"{scope}=Undefined" for scope in POLICY_SCOPES)


def _script(home_id):
    """(the vendor's own install script's address, how this platform runs it) for an app, or None when Fire has no
    installer for it here: the app's cell in the data, else the ACP table's row for an agent the data doesn't list."""
    run = platform_data.cell(("installers", "scripts"), platform_data.here())
    if home_id in platform_data.data()["installers"]["apps"]:
        cell = _app_cell(home_id)
        if cell is None or cell.get("kind") != "script":
            return None
        url = cell["url"]
    elif home_id in ACP_AGENTS:
        url = "acp"
    else:
        return None
    if url == "acp":
        url = (acp_agents.row(home_id).get("installer") or {}).get(run["family"])
    return (url, run) if url else None


def installs_here(key):
    """Can setup install this app on this system: Orca's desktop installer comes from its release for this system
    (``_orca_asset``); a CLI needs its vendor's script here (``_script``) or its release's program (``release``)."""
    cell = _app_cell(key)
    return cell is not None if key == "orca" else _script(key) is not None or (cell or {}).get("kind") == "release"


async def _needs(cell):
    """What a vendor's installer needs on the machine first (``needs``: a program and its oldest version that will do):
    the environment that has it, or the words that say it is missing. Pi's installer adds Node.js only after a question
    in a terminal, so without one it stops."""
    if not (needs := cell.get("needs")):
        return {}
    for found in await asyncio.to_thread(find_programs, needs["program"]):
        env = program_env(found)
        with contextlib.suppress(OSError, TimeoutError):
            _, out, _ = await command(found, "--version", env=env)
            if [int(n) for n in re.findall(r"\d+", out)[:3]] >= [int(n) for n in needs["version"].split(".")]:
                return env
    raise RuntimeError(needs["reason"])


# The system's own software manager for an install it placed: WinGet's on Windows, GNOME Software for /usr/bin on Linux.
def _no_manager(path, name):
    return None


def _winget_update(path, name):
    if any(p.lower() == "winget" for p in path.parts):
        return ["winget", "upgrade", "--id", "OpenAI.Codex" if name == "codex" else "Anthropic.ClaudeCode", "--exact"]
    return None


def _gnome_software_update(path, name):
    if path.parent in (Path("/usr/bin"), Path("/bin")) and shutil.which("gnome-software"):
        return ["gnome-software", "--mode=updates"]
    return None


async def vendor_install(home_id, existing=None):
    """Use the current install owner for updates. Fresh CLIs use the vendor's per-user installer."""
    name = AGENTS[home_id]
    cell = _app_cell(home_id) or {}
    if not existing and cell.get("kind") == "release":
        await asyncio.to_thread(release_app.install, cell)
        return
    if existing and home_id == "pi":
        code, out, err = await command(existing, "update", timeout=240)  # Pi knows how it was installed
    elif existing:
        app = await asyncio.to_thread(desktop.registered_app, name)
        path = Path(existing).resolve()
        managed_code = name == "claude" and any(path.is_relative_to(root / "claude-code") for root in claude_roots())
        if app and (path.is_relative_to(app if app.is_dir() else app.parent) or managed_code):
            await open_app(name)
            return
        if "node_modules" in path.parts:
            manager = shutil.which("npm", path=str(Path(existing).parent) + os.pathsep + os.getenv("PATH", ""))
            if not manager:
                raise RuntimeError("The package manager is unavailable.")
            args = [manager, "install", "-g", {"codex": "@openai/codex", "claude": "@anthropic-ai/claude-code"}[name]]
        elif "Cellar" in path.parts or "Caskroom" in path.parts:
            prefix = next(parent.parent for parent in path.parents if parent.name in ("Cellar", "Caskroom"))
            args = [str(prefix / "bin/brew"), "upgrade", "codex" if name == "codex" else "claude-code"]
        elif managed := desktop.for_system(mac=_no_manager, windows=_winget_update, linux=_gnome_software_update)(path, name):
            args = managed
        elif name == "claude" and ".local" in path.parts:
            args = [existing, "update"]
        else:
            # Leave distribution and managed installs with their owner.
            raise RuntimeError("Update this app through its existing software manager.")
        code, out, err = await command(*args, timeout=240)
    else:
        found = _script(home_id)
        if not found:
            raise RuntimeError("This app has no installer here.")
        url, how = found
        needed = await _needs(cell)
        with tempfile.TemporaryDirectory() as folder:
            script = Path(folder) / ("install." + how["suffix"])
            def download():
                # A plain client name: claude.ai and chatgpt.com refuse Python's default one (403).
                request = urllib.request.Request(url, headers={"User-Agent": "Fire"})
                with urllib.request.urlopen(request, timeout=20, context=desktop.download_tls_context()) as response:
                    content = response.read(4_000_001)
                    if len(content) > 4_000_000 or not content:
                        raise RuntimeError("The installer download was incomplete.")
                    script.write_bytes(content)
            await asyncio.to_thread(download)
            args = []
            for word in how["run"]:
                if word == "{execution-policy}":
                    # The vendor's own script, from this file only. When no scope set a policy, this one process runs
                    # it under RemoteSigned (a local file without a download mark runs); a chosen policy is never
                    # overridden.
                    args += ["-ExecutionPolicy", "RemoteSigned"] if await policy_unset() else []
                else:
                    args.append(str(script) if word == "{script}" else word)
            # NON_INTERACTIVE keeps Codex's installer from asking to start the CLI.
            code, out, err = await command(*args, *cell.get("args", ()), timeout=cell.get("seconds", 240),
                                           env={**needed, "NON_INTERACTIVE": "1"}, detached=True)
    if code:
        log.warning("%s: its installer ended with %s: %s", home_id, code, (err or out).strip()[-600:])
        raise RuntimeError("The installer didn’t finish.")


async def open_url(url):
    desktop.refuse_opening("a link")
    await desktop.open_link(url)


async def open_app(name):
    desktop.refuse_opening("an app")
    app = await asyncio.to_thread(desktop.registered_app, name)
    await desktop.open_app(name, app, by_path=name in ACP_AGENTS)


async def open_vendor_terminal(args, profile_env, *, app=None):
    """Run the selected vendor's interactive setup in a native terminal."""
    desktop.refuse_opening("a terminal")
    program = str(args[0])
    app = app or PROGRAM_APPS.get(Path(program).stem.lower())
    argv, env = launch(args, {**os.environ, **program_env(program), **profile_env}, app=app)
    # The Mac's Terminal starts a login shell, so the profile and policy overrides are exported again there.
    exports = {**program_env(program), **profile_env, **update_environment(app, env)}
    await desktop.open_terminal(argv, env=env, cwd=fire_folder(), exports=exports, run=command)


class ConnectionSetup:
    def __init__(self, homes, changed=lambda: None, tools=lambda _key: None):
        self.homes = homes
        self.tools = tools  # whether an app's own settings took Fire's window tools (window_tools.WindowTools.answer)
        self.pending = {}
        self.accounts = {}
        self.programs = {}  # key -> the program last asked who is signed in
        self.joining = set()
        self.links = {}
        self.jobs = {}
        self.next_check = {}
        self.repeats = {}
        self.started_at = {}
        self.raw = {}  # key -> what its last check failed on, for Copy beside the sentence
        self.signing = {}  # key -> until when a sign-in the person is finishing is watched closely
        self.locks = {key: asyncio.Lock() for key in NAMES}
        self.changed = changed
        self.timer = None
        self.running = False

    def start(self):
        """The engine's own deadlines move every app's setup on; a page's read of /api/homes no longer does."""
        self.running = True
        self._schedule()

    def _schedule(self):
        if self.timer is not None:
            self.timer.cancel()
            self.timer = None
        if not self.running:
            return
        due = min((self.next_check[key] for key, (action, _) in self.pending.items()
                   if key not in self.jobs and not acp_agents.hidden(key) and action in RECHECK_ACTIONS),
                  default=float("inf"))
        if due < float("inf"):
            self.timer = asyncio.get_running_loop().call_later(max(0, due - time.monotonic()), self.tick)

    def _program(self, key):
        lib = self.homes.library
        if lib and key in lib.shipped:
            app = lib.shipped[key]
            entry = lib._entry(key) or {}
            pinned = entry.get("recipe", {}).get("env", {}).get(app.program_env)
            return pinned if pinned and os.access(pinned, os.X_OK) else app.find()
        return None

    def _profile_env(self, key):
        lib = self.homes.library
        entry = (lib._entry(key) or {}) if lib else {}
        recipe = entry.get("recipe") or {}
        env = dict(recipe.get("env") or {})
        if env.get("PATH") == recipe.get("discoveredPath") and "discoveredPath" in recipe:
            app = lib.shipped.get(key) if lib else None
            program = env.get(app.program_env) if app else None
            if program and program_env(program):
                env.pop("PATH", None)
        return env

    def _owned(self, key):
        library = self.homes.library
        return library and key in library.shipped and (library._entry(key) or {}).get("library") == key

    @staticmethod
    def _missing_action(key, here):
        if here:
            return {"claude-code": "open-code", "hermes": "finish-hermes"}.get(key, "install")
        return "install"

    async def listing(self):
        offers = await asyncio.to_thread(self.homes.library.rows) if self.homes.library else []
        return self.rows(self.homes.listing(offers=offers))

    def _downloadable(self, listed):
        """The apps page two offers to download: a built-in bridge, its vendor's installer for this system, not on this
        machine at all (no program, no desktop app, no entry), and nothing under way for it."""
        library = self.homes.library
        seen = {row["id"] for row in listed if not (row["id"] == "orca" and row.get("action") == "install")}
        out = []
        for key in DOWNLOADS:
            if (key in seen or key in self.pending or key in self.jobs or key in self.joining or acp_agents.hidden(key)
                    or not _offered(key) or not installs_here(key)):
                continue
            if key == "orca":
                home = self.homes.orca_home
                if home is None or home.status() != "absent":
                    continue
            else:
                app = library.shipped.get(key) if library else None
                if (app is None or library._entry(key) is not None or app.find() or app.here()):
                    continue
            cell = _app_cell(key)
            out.append({"id": key, "name": NAMES[key], "agent": AGENTS[key],
                        "what": platform_data.data()["installers"]["apps"][key]["what"],
                        **({"bytes": cell["mb"] * 1_000_000} if cell.get("mb") else {})})
        return out

    async def downloads(self, listed):
        """Page two's other apps, with the rows ``listing`` just gave (GET /api/homes's ``downloads``)."""
        return await asyncio.to_thread(self._downloadable, listed)

    async def download(self, key):
        """The user selected this app and pressed Continue: its vendor's installer runs now, then it connects like a
        found app (sign-in, when it needs it, is the row's own button). A Try again after a failure comes here too."""
        if key not in DOWNLOADS or acp_agents.hidden(key):
            return 404, {"error": "Unknown app."}
        if not _offered(key) or not installs_here(key):
            return 409, {"error": "Setup can’t install this app on this computer."}
        self.repeats.pop(key, None)
        async with self.locks[key]:
            rescan()
            failed = self.pending.get(key, (None,))[0] == "retry-install"
            if not failed and not any(row["id"] == key for row in await self.downloads(await self.listing())):
                return 409, {"error": "The app is already on this machine."}
            name = NAMES[key]
            if key == "orca":
                self._set(key, "installing", "Finish installing Orca to connect it here.")
                self._job(key, self._settled(key, install_orca()), failure="retry-install")
            else:
                self._set(key, "installing", "Installing.")
                self._job(key, self._settled(key, vendor_install(key)), failure="retry-install")
        return 200, {"ok": True, "id": key, "name": name}

    def rows(self, rows):
        by_id = {row["id"]: dict(row) for row in rows}
        for key in self.joining.copy():
            if key in by_id:
                self.joining.discard(key)
            elif self._owned(key):
                by_id[key] = {**self._row(key, "joining", "Connecting to the app."), "state": "starting"}
            else:
                self.joining.discard(key)
        if not by_id and not self.pending:
            by_id["orca"] = self._row("orca", "install")
        for key, row in by_id.items():
            if key in NAMES and key != "orca" and row["state"] == "available" and row["reason"] != AVAILABLE and not row.get("action"):
                action = self._missing_action(key, True)
                row.update(action=action, reason=REASONS[action])
            elif row.get("action") in ("open-orca", "reconnect"):
                row["reason"] = REASONS[row["action"]]
            elif key in NAMES and key != "orca" and row["state"] == "available" and not row.get("action"):
                reason = "Use this agent in Fire." if key in ACP_AGENTS else "Bring your chats here."
                row.update(action="connect", reason=reason)
            if key in self.accounts and row["state"] == "connected":
                row["account"] = self.accounts[key]
            if row["state"] == "connected" and (note := (self.tools(key) or {}).get("said")):
                row["note"] = note
            refused = row["state"] == "unreachable" or (row["state"] == "waiting" and row.get("cause") == "unsafe")
            if key in NAMES and refused and self._owned(key):
                why = row.pop("cause", None) or said.cause(row.get("reason", ""), "silent")
                why = why if why in said.BUTTON else "start"
                row.update(action="retry" if why == "unsafe" else STEPS.get(why, why),
                           reason=said.because(said.BUTTON[why].format(name=NAMES[key]), row.pop("own", "") if why == "start" else ""))
                if row["action"] == "retry" and why != "unsafe" and (program := self._program(key)):
                    row["details"] = with_program(row.get("details") or about(), program)
            if key in NAMES and row.get("lastError") and self._owned(key):
                action = blocker(row["lastError"].get("text", ""))
                if action in ("sign-in", "access", "quota", "update"):
                    row.update(action=action, reason=said.BUTTON[action].format(name=NAMES[key]))
        for key, (action, reason) in self.pending.items():
            if by_id.get(key, {}).get("action") == "start-orca":
                continue  # the keeper owns this failure and its explicit recovery action
            by_id[key] = {**by_id.get(key, {}), **self._row(key, action, reason)}
            if action == "retry":
                by_id[key]["details"] = with_program(f"{clean(self.raw.get(key) or f'{key}: {reason}')}\n{about()}", self.programs.get(key))
        for key, row in by_id.items():
            if step := own_words(key, row.get("action"), "step"):
                row["step"] = step
            reason = row.get("reason") or ""
            brief = SHORT.get(row.get("action")) if reason == REASONS.get(row.get("action")) else said.short(reason, row["name"])
            if brief:
                row["short"] = brief  # the same on setup's tile
        # An agent app that hasn't passed the end-to-end check is never shown, whatever state it is in.
        return [row for key, row in by_id.items() if acp_agents.shown(key)]

    @staticmethod
    def _row(key, action, reason=None):
        if action == "install" and not reason:
            reason = "Install Orca to connect your first agent." if key == "orca" else f"Install {NAMES[key]} to connect it here."
        return {"id": key, "name": NAMES[key], "agent": AGENTS[key], "state": "available",
                "action": action, "reason": reason or own_words(key, action, "reason") or REASONS.get(action, ""), "builtIn": True}

    def _set(self, key, action, reason=None):
        # The same answer again means nobody changed anything: ask less often each time (each check starts the app's
        # process; Copilot was started five times in 30 s). A new answer, or a press by the person, starts over.
        previous = self.pending.get(key, (None,))
        again = previous[0] == action
        self.repeats[key] = self.repeats.get(key, 0) + 1 if again else 0
        self.pending[key] = (action, self._row(key, action, reason)["reason"])
        delay = recheck_delay(action, self.repeats[key])
        if time.monotonic() < self.signing.get(key, 0.0):
            delay = min(delay, signing_delay(key))
        self.next_check[key] = time.monotonic() + delay
        if not again:
            self.started_at[key] = time.monotonic()
        if self.pending[key] != previous:
            self.changed()
        self._schedule()

    def _trouble(self, key, exc):
        """The sentence for an app whose check failed; what it failed on is kept for Copy (``rows``, details)."""
        self.raw[key] = f"{key}: {str(exc).strip() if isinstance(exc, DidNotStart) else f'{type(exc).__name__}: {exc}'}"
        kind = "silent" if isinstance(exc, TimeoutError) else "start" if isinstance(exc, (OSError, DidNotStart)) else "error"
        return said.BUTTON[kind].format(name=NAMES[key])

    def _job(self, key, coroutine, failure=None):
        """``failure``: the action a failure leaves (a download's: Try again, with what failed)."""
        async def run():
            previous = self.pending.get(key)
            deadline = self.next_check.get(key)
            try:
                await coroutine
            except (RuntimeError, OSError, TimeoutError, ValueError, KeyError) as exc:
                log.warning("%s: %s stopped: %s: %s", key, self.pending.get(key, ("setup",))[0], type(exc).__name__, exc)
                if failure:
                    self._set(key, failure, str(exc) if isinstance(exc, RuntimeError) else None)
                    return
                action = self.pending.get(key, ("retry", ""))[0]
                retry = {"installing": "install", "signing-in": "sign-in", "updating": "update"}.get(action, "retry")
                reason = {"installing": "The installation didn’t finish.",
                          "signing-in": "Sign in again to finish connecting."}.get(action)
                if isinstance(exc, RuntimeError) and action == "updating":
                    reason = str(exc)
                self._set(key, retry, reason or (retry == "retry" and self._trouble(key, exc)) or None)
            finally:
                self.jobs.pop(key, None)
                if self.pending.get(key) != previous:
                    self.changed()
                if key in self.pending and self.next_check.get(key) == deadline:
                    self.repeats[key] = self.repeats.get(key, 0) + 1
                    self.next_check[key] = time.monotonic() + recheck_delay(self.pending[key][0], self.repeats[key])
                self._schedule()
        self.jobs[key] = asyncio.create_task(run())
        self._schedule()

    async def _settled(self, key, installer):
        """An installer, to its end. ``tick`` waits two minutes for the app to show up: from here, not from the press."""
        await installer
        self.started_at[key] = time.monotonic()

    def tick(self):
        for key, (action, _) in list(self.pending.items()):
            if acp_agents.hidden(key):
                continue
            if key not in self.jobs and action in ("installing", "updating") and time.monotonic() - self.started_at[key] > 120:
                self._set(key, "install" if action == "installing" else "update")
                continue
            if key not in self.jobs and time.monotonic() >= self.next_check[key] and action in RECHECK_ACTIONS:
                self.next_check[key] = time.monotonic() + 5  # _set sets the next one when the check ends
                self._job(key, self.resume(key))
        self._schedule()

    async def resume(self, key):
        async with self.locks[key]:
            return await self._check(key)

    async def _check(self, key):
        if key == "orca":
            home = self.homes.orca_home
            if home:
                await home.refresh(force=True)
                if home.status() == "absent":
                    return
                if home.status() == "closed":
                    if self.pending.get(key, ("",))[0] != "opening":
                        self._set(key, "open-orca")
                    return
            self.pending.pop(key, None)
            return self.homes.connect(key)
        program = await asyncio.to_thread(self._program, key)
        if not program:
            if key not in self.pending or self.pending[key][0] not in ("installing", "waiting-code", "open-claude", "open-code", "opening"):
                library = self.homes.library
                app = library.shipped.get(key) if library else None
                here = app and await asyncio.to_thread(app.here)
                self._set(key, self._missing_action(key, here))
            return
        self.programs[key] = program
        self.raw.pop(key, None)
        env = self._profile_env(key)
        try:
            action, label = await account(key, program, env)
        except (OSError, TimeoutError, RuntimeError, ValueError) as exc:
            action, label = blocker(exc), None
            if action == "retry":
                self._set(key, action, self._trouble(key, exc))
                return
        if action:
            self._set(key, action, said.BUTTON["odd"].format(name=NAMES[key]) if action == "retry" else None)
            return
        self.accounts[key] = label
        status, body = self.homes.connect(key, program=program)
        if status == 200:
            self.joining.add(key)
            if key in self.homes.homes:
                self.homes.homes[key].last_error = None
            self.pending.pop(key, None)
        return status, body

    async def connect(self, key):
        if acp_agents.hidden(key):
            return 404, {"error": "Unknown app."}
        if key not in NAMES:
            return self.homes.connect(key)
        rescan()
        self.repeats.pop(key, None)  # a press by the person: asked afresh
        async with self.locks[key]:
            if key not in self.pending:
                row = next((r for r in await self.listing() if r["id"] == key), None)
                if row and row["state"] == "connected" and not row.get("action"):
                    return 200, {"ok": True, "id": key, "name": row["name"]}
                if row and row.get("action") == "start-orca":
                    return 200, {"ok": True, "id": key, "name": row["name"]}
                if row and row.get("action") and row["action"] not in ("connect", "reconnect"):
                    self._set(key, row["action"])
                elif key == "orca":
                    return self.homes.connect(key)
                elif await asyncio.to_thread(self._program, key):
                    await self._check(key)
                else:
                    lib = self.homes.library
                    app = lib.shipped.get(key) if lib else None
                    self._set(key, self._missing_action(key, app and await asyncio.to_thread(app.here)))
        return 200, {"ok": True, "id": key, "name": NAMES[key]}

    async def act(self, key, action):
        if key not in NAMES or acp_agents.hidden(key):
            return 404, {"error": "Unknown app."}
        if action == "retry-install" and self.pending.get(key, (None,))[0] == "retry-install" and key not in self.jobs:
            return await self.download(key)
        self.repeats.pop(key, None)
        async with self.locks[key]:
            rescan()
            rows = await self.listing()
            row = next((r for r in rows if r["id"] == key), {})
            current = row.get("action")
            if action in ("connect", "open-code", "install") and current == "connect":
                action = current
            if action == "connect" and current in ("open-code", "install", "sign-in", "finish-hermes"):
                self._set(key, current)
                return 200, {"ok": True, "id": key, "name": NAMES[key]}
            again = action == current == "signing-in"
            if again:  # the page was closed, or never came: the sign-in that waits ends, and a new one starts
                await self._stop_job(key)
                action = "sign-in"
            elif action not in (current, row.get("secondaryAction")) or key in self.jobs:
                return 409, {"error": "The connection has changed."}
            if action in FINISHED_IN_APP:
                self.signing[key] = time.monotonic() + SIGNING_WINDOW
            try:
                status, body = await self._act(key, action)
                if body.get("url"):
                    self.links[key] = body["url"]
                return status, body
            except (OSError, ValueError, RuntimeError, TimeoutError):
                if again:
                    self._set(key, "sign-in")
                return 409, {"error": "The app couldn’t finish this step."}

    async def _act(self, key, action):
        result = {"ok": True, "id": key, "name": NAMES[key]}
        if key == "orca" and action == "start-orca":
            from fire_engine import orca_home, orca_live

            live = orca_live.hub()
            if live is None or live.keeper is None:
                return 409, {"error": "The connection has changed."}
            # A final automatic probe can still own the live task as the failed row appears.
            if live.reviving is not None and not live.reviving.done():
                await asyncio.shield(live.reviving)
            task = live.revive(again=True)
            if task is None:
                return 409, {"error": "The connection has changed."}
            await asyncio.shield(task)
            if self.homes.orca_home:
                await self.homes.orca_home.refresh(force=True)
            if live.keeper.state == "failed":
                return 409, {"error": orca_home.NOT_STARTED}
            self.pending.pop(key, None)
            return 200, result
        if action in ("open-code", "waiting-code"):
            try:
                await open_url("claude://code/new")
            except (OSError, TimeoutError):
                self._set(key, "open-claude")
            else:
                self._set(key, "waiting-code", "Claude is getting Code ready.")
        elif action in ("finish-hermes", "opening") and key == "hermes":
            await open_app("hermes")
            self._set(key, "opening", "Finish setup in Hermes.")
        elif action in ("open-orca", "open-claude", "opening"):
            if key == "orca":
                from fire_engine.orca_open import open_orca
                try:
                    await open_orca(lambda: open_app(AGENTS[key]))  # a hand-over while Fire keeps Orca's server
                except OrcaUnavailable as exc:
                    return 409, {"error": str(exc)}
            else:
                await open_app(AGENTS[key])
            if key == "orca":
                self.homes.connect(key)
            self._set(key, "opening" if key == "orca" else "waiting-code", "Waiting for the app.")
        elif action == "connect":
            await self._check(key)
        elif action == "reconnect":
            return self.homes.connect(key)
        elif key == "hermes" and action in ("enable-hermes-acp", "repair-hermes"):
            program = await asyncio.to_thread(self._program, key)
            if not program:
                self._set(key, "install")
                return 200, result
            args = ("pm", "repair") if action == "repair-hermes" else ("pm", "install", "--extra", "acp")

            async def prepare_hermes():
                code, _, _ = await command(program, *args, timeout=240, env=self._profile_env(key))
                if code:
                    self._set(key, action, "Hermes couldn’t finish this step.")
                    return
                rescan()
                await self.resume(key)

            self._set(key, "updating", "Waiting for Hermes to finish.")
            self._job(key, prepare_hermes())
        elif action in ("install", "update"):
            if key == "orca":
                self._set(key, "installing", "Finish installing Orca to connect it here.")
                self._job(key, self._settled(key, install_orca()))
            elif key in ACP_AGENTS:
                existing = self._program(key) if action == "update" else None
                installer = acp_agents.row(key).get("installer")  # only agents whose row offers an installer
                if installer and not existing:
                    self._set(key, "installing", f"Waiting for the {NAMES[key]} installer.")
                    self._job(key, self._settled(key, vendor_install(key)))
                elif installer and existing:
                    async def update_agent():
                        code, _, _ = await command(existing, *installer["update"], timeout=240, env=self._profile_env(key))
                        if code:
                            raise RuntimeError(f"The {NAMES[key]} update didn’t finish.")
                        rescan()
                        await self.resume(key)
                    self._set(key, "updating", f"Waiting for {NAMES[key]} to update.")
                    self._job(key, self._settled(key, update_agent()))
                else:
                    await open_url(VENDOR_SETUP[key])
                    self._set(key, "installing" if action == "install" else "updating", "Finish this step with the app.")
            else:
                existing = self._program(key) if action == "update" else None
                self._set(key, "updating" if existing else "installing", "Waiting for the installer.")
                self._job(key, self._settled(key, vendor_install(key, existing)))
        elif action in ("access", "quota"):
            result["url"] = VENDOR_ACCESS.get(key) or ("https://claude.ai/settings/usage" if key == "claude-code"
                                                          else "https://chatgpt.com/codex/settings/usage")
            self._set(key, "checking-access", "Checking access with the app.")
        elif action == "sign-in":
            program = self._program(key)
            if not program:
                self._set(key, "install")
                return 200, result
            if key == "pi":  # its sign-in is a command on its own screen
                try:
                    await open_vendor_terminal([program], self._profile_env(key), app=key)
                except OSError:
                    await open_url(VENDOR_ACCESS[key])
                self._set(key, "sign-in")
                return 200, result
            login = acp_agents.sign_in(key).get("login") if key in ACP_AGENTS else None
            if key in ACP_AGENTS and (login is None or login["how"] != "background"):
                # The vendor's own sign-in, in its desktop app when it has one, else in a terminal, else its page.
                app = await asyncio.to_thread(desktop.registered_app, key) if login and login["how"] == "app-or-terminal" else None
                if app:
                    await open_app(key)
                elif login:
                    try:
                        await open_vendor_terminal([program, *login["args"]], self._profile_env(key), app=key)
                    except OSError:
                        await open_url(VENDOR_ACCESS[key])
                else:
                    await open_url(VENDOR_ACCESS[key])
                self._set(key, "sign-in", "Finish setting up the provider in the app.")
                return 200, result
            if key == "codex":
                rpc = RPC()
                try:
                    async with asyncio.timeout(12):
                        await rpc.start(program, quiet=True, env={**os.environ, **program_env(program), **self._profile_env(key)})
                        login = await rpc.call("account/login/start", {"type": "chatgpt"})
                        from urllib.parse import urlsplit
                        url = login.get("authUrl", "")
                        if urlsplit(url).scheme != "https" or not login.get("loginId"):
                            raise ValueError("Invalid sign-in link")
                except BaseException:
                    await rpc.close()
                    raise
                result["url"] = url
                async def login_done():
                    try:
                        async with asyncio.timeout(300):
                            while True:
                                event = await rpc.login_events.get()
                                if event.get("loginId") == login["loginId"]:
                                    if not event.get("success"):
                                        raise RuntimeError("Sign-in cancelled")
                                    break
                    finally:
                        await rpc.close()
                    await self.resume(key)
            else:
                async def login_done():
                    args = tuple(acp_agents.sign_in(key)["login"]["args"]) if key in ACP_AGENTS else ("auth", "login")
                    code, _, _ = await command(program, *args, timeout=300, env=self._profile_env(key), app=key)
                    if code:
                        raise RuntimeError("Sign-in cancelled")
                    await self.resume(key)
            self._set(key, "signing-in", "Finish signing in to connect this account.")
            self._job(key, login_done())
        elif action == "retry":
            await self._check(key)
        else:
            return 409, {"error": "The connection is already in progress."}
        return 200, result

    async def handoff(self, key, failed=False):
        url = self.links.pop(key, None)
        if not url:
            return 409, {"error": "This step has already finished."}
        try:
            if failed:
                raise OSError()
            await open_url(url)
        except (OSError, TimeoutError):
            await self.cancel(key)
            self._set(key, "install" if key == "orca" else "sign-in")
            return 409, {"error": "The app couldn’t open."}
        return 200, {"ok": True}

    async def _stop_job(self, key):
        self.links.pop(key, None)
        task = self.jobs.pop(key, None)
        if task:
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)

    async def cancel(self, key):
        await self._stop_job(key)
        async with self.locks.get(key, asyncio.Lock()):
            self.pending.pop(key, None)
            self.accounts.pop(key, None)
            self.joining.discard(key)
        self.changed()
        self._schedule()

    async def close(self):
        self.running = False
        self._schedule()
        for key in list(self.jobs):
            await self.cancel(key)
