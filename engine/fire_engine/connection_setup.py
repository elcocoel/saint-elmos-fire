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
from fire_engine.boxes.said import Dropped, about, clean
from fire_engine import desktop_platform as desktop
from fire_engine.cli_launch import launch
from fire_engine.connected_updates import PROGRAM_APPS, update_environment
from fire_engine.fire_folder import fire_folder
from fire_engine import acp_agents, acp_dialect, curl_stand_in, needed, platform_data, release_app, sign_in_link, worker_process
from fire_engine.acp_client import AGENTS as ACP_AGENTS, AcpClient, AcpClosed, AcpError
from fire_engine.connections import AVAILABLE, claude_roots, other_program, present_program, program_env, rescan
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
SIGN_IN = {"pi": {"login": {"args": []}, "reason": "Type /login in Pi"}}
REASONS = {
    "finish-hermes": "Finish Hermes’ setup first",
    "enable-hermes-acp": "Hermes needs one more part",
    "repair-hermes": "Hermes needs a repair",
    "sign-in": "Signed out",
    "access": "This account has no access",
    "quota": "Usage limit reached",
    "retry": "No answer. Check the app opens",
    "update": "Needs an update",
    "open-code": "Open Code in Claude",
    "open-claude": "Open Code in Claude once",
    "open-orca": "Orca is closed",
    "reconnect": "Orca is disconnected",
    "install": "Not installed",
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
#: How long an app may take to say who is signed in while a sign-in is open; then it is asked again.
SIGNED_IN_CHECK_S = 30

#: The button for each thing said of an app that can't be reached (homes/said.py); the rest are named as their step is.
STEPS = {"missing": "install", "start": "retry", "silent": "retry", "error": "retry"}

#: An app whose window is on this machine and whose command isn't: what its tile says, beside Get.
NEEDS_TOOL = "Needs its command-line tool"
#: The same for a part of the system the app doesn't start without (needed.py, lacking).
NEEDS = "Needs {what}"
#: How long an app's program may take to answer the first time: its first start after an install unpacks and is checked by
#: the system. Later it has ``ANSWER_S``.
FIRST_ANSWER_S, ANSWER_S = 55, 12

#: Page two's other apps: the apps with a built-in bridge that aren't on this machine, each installed
#: by its vendor's own per-user installer or release (no admin password) once the user selects it and presses Continue, then
#: connected like a found app. What each platform installs, and whether setup offers it there, is data
#: (``platform_data.json``, installers): a vendor's script, a program from the vendor's release (``release_app.py``), or
#: Orca's desktop installer, which opens for the user. ``mb``
#: is the space an app takes once installed there.
DOWNLOADS = tuple(platform_data.data()["installers"]["apps"])


def _app_cell(key, system=None, machine=None):
    """The app's installer cell on this platform, or None when it has none here (a reason). A desktop installer is a
    release asset built for a chip: it comes from the app's cell for this system and chip, or its ``source`` entry for
    a machine Fire ships no build for but runs from source (an Intel Mac)."""
    try:
        app = platform_data.data()["installers"]["apps"][key]
        cell = platform_data.cell(("installers", "apps", key, "platforms"), platform_data.here())
        if cell.get("kind") in ("desktop", "release"):
            # The running build's chip: on Windows on ARM that is x64, whose programs run there as Fire itself does.
            chip = desktop.machine_key(system, desktop.build_chip(system, machine))
            cell = app["platforms"].get(chip) or app.get("source", {}).get(chip)
            if cell is None or set(cell) == {"reason"}:
                return None
    except (platform_data.PlatformGap, desktop.UnsupportedPlatform, KeyError):
        return None
    return cell


def _offered(key):
    cell = _app_cell(key)
    return cell is not None and cell.get("offered", True)


def lacks(key, program):
    """The parts of the system the app's program here doesn't start without and this machine doesn't have."""
    cell = _app_cell(key) or {}
    if "earlier" in cell and not acp_agents.is_present(acp_agents.row(key), program):
        cell = cell["earlier"]
    return needed.lacking(cell)


def _took(needs):
    """What a row says of these, for its button: their size and their names."""
    return {"bytes": sum(need["mb"] for need in needs) * 1_000_000, "with": [need["name"] for need in needs]}


def _and(names):
    *most, last = names
    return f"{', '.join(most)} and {last}" if most else last


def takes(cell):
    """What an app's installer adds to this machine, for the line beside its button: the space, where it was measured, and
    the names of what comes along because it is missing here (Pi's Node.js)."""
    along = needed.missing(cell)
    return {**({"bytes": (cell["mb"] + sum(need["mb"] for need in along)) * 1_000_000} if cell.get("mb") else {}),
            **({"with": [need["name"] for need in along]} if along else {})}


#: Actions the person is in the middle of (a sign-in open in the terminal, an install running): checked soon, never
#: slower than RECHECK_ACTIVE_MAX. Every other answer waits for the person, and is asked about less and less.
ACTIVE = ("waiting-code", "opening", "installing", "updating", "checking-access", "signing-in")
RECHECK_FIRST, RECHECK_ACTIVE_MAX, RECHECK_IDLE_FIRST, RECHECK_IDLE_MAX = 4.0, 20.0, 15.0, 120.0
#: The answers setup looks at again by itself, on its own deadline (next_check).
RECHECK_ACTIONS = ("waiting-code", "opening", "installing", "install", "retry-install", "open-orca", "open-code", "sign-in",
                   "retry", "updating", "checking-access")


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
    ways = acp_agents.sign_in(key) if key in ACP_AGENTS else {}
    return 1.0 if (ways.get("check") or {}).get("args") and not ways.get("probe") else 2.0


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


class InstallerStopped(RuntimeError):
    """A maker's installer that didn't get to its end: the sentence for the person, and for Copy what it said itself."""

    def __init__(self, key, details, output="", code=None, slow=False):
        self.details, self.output, self.code, self.slow = details, output, code, slow
        super().__init__(said.stopped(self, NAMES[key]))


class InstallerRefused(RuntimeError):
    """Windows asked whether a part the app needs may be added, and the answer was no, or none came."""

    def __init__(self, name, why):
        super().__init__(said.REFUSED.format(name=name, what=why.name))
        self.details = why.details


class DidNotStart(RuntimeError):
    """The app's program ended before it answered; its own last words."""


async def signed_in(home_id, program) -> bool:
    """Whether the app's own account command says somebody is signed in to it; no when it can't be told."""
    check = acp_agents.sign_in(home_id, program).get("check")
    try:
        code, output, error = await command(program, *check["args"], timeout=5, app=home_id)
    except (OSError, TimeoutError, ValueError):
        return False
    return code == 0 and blocker(output + error) == "retry"


async def account(home_id, program, env=None, wait=ANSWER_S):
    """Whether someone is signed in to the app, by its own status: (what it needs or None, the account's name or None).
    No app is ever sent a message to find out: a problem only a message shows comes up at the person's first one."""
    if home_id == "claude-code":
        code, out, err = await command(program, "auth", "status", timeout=wait, env=env, app=home_id)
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
        ways = await asyncio.to_thread(acp_agents.sign_in, home_id, program)
        check, probe = ways.get("check"), None
        if check and not any(child_env.get(name) for name in check.get("skipEnv", ())):
            # The vendor's own account command: it sends no message.
            code, output, error = await command(program, *check["args"], timeout=wait, env=env, app=home_id)
            result = blocker(output + error)
            if result == "retry" and code and check.get("exitMeansSignedOut"):
                result = "sign-in"
            # Signed out, it may still work with a key or a model of the user's own: a new session tells (``probe``).
            if result != "retry" and (result != "sign-in" or not ways.get("probe")):
                return result, None
            asked = result == "sign-in"
        else:
            asked = True
        if asked:
            probe = await asyncio.to_thread(acp_agents.probe_env, home_id, child_env, program)
        client = AcpClient()
        try:
            info = await client.start(program, {**child_env, **(probe or {})}, agent=home_id, wait=wait)
            methods = info.get("authMethods") or []
            if home_id == "hermes" and {method.get("id") for method in methods} == {"hermes-setup"}:
                return "sign-in", None
            if asks := ways.get("asks"):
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
                    with contextlib.suppress(TimeoutError):
                        await asyncio.wait_for(client.process.wait(), 1)
                    raise DidNotStart(startup_error or said.ended_with(client.process.returncode)) from exc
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
    if (cell := _app_cell("orca", system, machine)) is None:
        raise RuntimeError("This app has no installer here.")
    assets = cell["assets"]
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


def quiet_script(script, args):
    """PowerShell's command for a maker's script with the progress display off (Windows PowerShell draws it for every few
    bytes: Cursor's download took over four minutes with it and under two without), its exit code kept as -File gives it."""
    path = str(script).replace("'", "''")
    return (f"$ProgressPreference = 'SilentlyContinue'; & {' '.join([f"'{path}'", *args])}; "
            "if (-not $?) { exit [Math]::Max(1, [int]$LASTEXITCODE) }; exit 0")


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
        await asyncio.to_thread(release_app.free, cell)
        await asyncio.to_thread(needed.ready, cell)
        await asyncio.to_thread(release_app.install, cell)
        return
    if existing and home_id == "pi":
        env = needed.beside(cell, program_env(existing).get("PATH") or os.environ.get("PATH", ""))
        code, out, err = await command(existing, "update", env=env, timeout=release_app.INSTALL_S)  # Pi knows how it was installed
    elif existing:
        app = await asyncio.to_thread(desktop.registered_app, name)
        path = Path(existing).resolve()
        managed_code = name == "claude" and any(path.is_relative_to(root / "claude-code") for root in claude_roots())
        if app and (path.is_relative_to(app if app.is_dir() else app.parent) or managed_code):
            await open_app(name)
            return
        managed = None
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
        if managed:
            code, out, err = await desktop.open_in_front(*args, kind="manager", run=command, timeout=release_app.INSTALL_S)
        else:
            code, out, err = await command(*args, timeout=release_app.INSTALL_S)
    else:
        found = _script(home_id)
        if not found:
            raise RuntimeError("This app has no installer here.")
        url, how = found
        env = await asyncio.to_thread(needed.ready, cell)
        with tempfile.TemporaryDirectory() as folder:
            script = Path(folder) / ("install." + how["suffix"])
            def download():
                # A plain client name: claude.ai and chatgpt.com refuse Python's default one (403).
                request = urllib.request.Request(url, headers={"User-Agent": "Fire"})
                with urllib.request.urlopen(request, timeout=20, context=desktop.download_tls_context()) as response:
                    content = response.read(4_000_001)
                    if len(content) > 4_000_000 or not content:
                        raise Dropped("The installer download was incomplete.")
                    script.write_bytes(content)
            await asyncio.to_thread(download)
            args, given, seconds = [], list(cell.get("args", ())), cell.get("seconds", release_app.INSTALL_S)
            for word in how["run"]:
                if word == "{execution-policy}":
                    # The vendor's own script, from this file only. When no scope set a policy, this one process runs
                    # it under RemoteSigned (a local file without a download mark runs); a chosen policy is never
                    # overridden.
                    args += ["-ExecutionPolicy", "RemoteSigned"] if await policy_unset() else []
                elif word == "{quiet-script}":
                    args.append(quiet_script(script, given))
                    given = []
                else:
                    args.append(str(script) if word == "{script}" else word)
            if how["family"] == "posix":
                env = {**env, **curl_stand_in.path(Path(folder), env.get("PATH") or program_env(args[0]).get("PATH"))}
            try:
                # NON_INTERACTIVE keeps Codex's installer from asking to start the CLI.
                code, out, err = await command(*args, *given, timeout=seconds,
                                               env={**env, "NON_INTERACTIVE": "1"}, detached=True)
            except TimeoutError:
                raise InstallerStopped(home_id, f"its installer was stopped after {seconds} seconds", slow=True) from None
    if code:
        words = (err or out).strip()[-600:]
        log.warning("%s: its installer ended with %s: %s", home_id, code, words)
        raise InstallerStopped(home_id, f"its installer ended with {code}: {words}", output=words, code=code)


async def open_url(url):
    desktop.refuse_opening("a link")
    await desktop.open_link(url)


async def open_app(name, page=None):
    desktop.refuse_opening("an app")
    app = await asyncio.to_thread(desktop.registered_app, name)
    await desktop.open_app(name, app, by_path=name in ACP_AGENTS, page=page)


async def open_vendor_terminal(args, profile_env, *, app=None, token=None):
    """Run the selected vendor's interactive setup in a native terminal."""
    desktop.refuse_opening("a terminal")
    program = str(args[0])
    app = app or PROGRAM_APPS.get(Path(program).stem.lower())
    argv, env = launch(args, {**os.environ, **program_env(program), **profile_env}, app=app)
    # The Mac's Terminal starts a login shell, so the profile and policy overrides are exported again there.
    exports = {**program_env(program), **profile_env, **update_environment(app, env)}
    await desktop.open_terminal(argv, env=env, cwd=fire_folder(), exports=exports, run=command, token=token)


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
        self.parts = {}  # key -> the same for an app that is here and only lacks a part of the system (lacks)
        self.adds = {}  # key -> what its installer adds here (takes), as the last listing found it
        self.raw = {}  # key -> what its last check failed on, for Copy beside the sentence
        self.looked = set()  # the connected apps asked once whether they start with the old program they get (_doubted)
        self.answered = set()  # the programs that answered once: from then on they are known to start fast
        self.no_window = set()  # the apps that can't be reached and are a program alone here (_windowless)
        self.signing = {}  # key -> until when a sign-in, or a maker's page, the person is finishing is watched closely
        self.signed_out = set()  # the apps whose own status said nobody is signed in
        self.orca_first = False  # Orca was offered as the first app
        self.locks = {key: asyncio.Lock() for key in NAMES}
        self.changed = changed
        self.timer = None
        self.running = False

    def start(self):
        """The engine's own deadlines move every app's setup on; a page's read of /api/homes no longer does."""
        self.running = True
        self._schedule()

    def _looks_again(self, key, action):
        """Whether setup asks the app again by itself; an update only while the user is at it, on its maker's page."""
        return action in RECHECK_ACTIONS or action == "update" and time.monotonic() < self.signing.get(key, 0.0)

    def _schedule(self):
        if self.timer is not None:
            self.timer.cancel()
            self.timer = None
        if not self.running:
            return
        due = min((self.next_check[key] for key, (action, _) in self.pending.items()
                   if key not in self.jobs and not acp_agents.hidden(key) and self._looks_again(key, action)),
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
            if program and "PATH" in program_env(program):
                env.pop("PATH", None)
        return env

    def _outdated(self, key, program):
        """What the app gets too old, or not at all, from the PATH its bridge runs it with and this machine has nowhere else."""
        cell = _app_cell(key) or {}
        path = self._bridge_env(key, program).get("PATH") if needed.versioned(cell) else None
        return [need for need in needed.outdated(cell, path) if needed.here(need) is None] if path else []

    def _bridge_env(self, key, program):
        """What the app's bridge runs its program with."""
        lib = self.homes.library
        if not lib or key not in lib.shipped:
            return {"PATH": os.environ.get("PATH", ""), **self._profile_env(key)}
        previous = (lib._entry(key) or {}).get("recipe") if self._owned(key) else None
        return {"PATH": os.environ.get("PATH", ""), **lib.recipe(key, program, previous=previous)["env"]}

    def _run_env(self, key, program):
        env = self._profile_env(key)
        return {**env, "PATH": self._bridge_env(key, program)["PATH"]} if needed.versioned(_app_cell(key) or {}) else env

    def _doubted(self, listed):
        """The connected apps whose program gets something too old: a bridge runs without its app, so only a look tells."""
        return [row["id"] for row in listed
                if row["state"] == "connected" and row["id"] in NAMES and row["id"] not in self.looked | self.pending.keys() | self.jobs.keys()
                and self._owned(row["id"]) and (program := self._program(row["id"])) and self._outdated(row["id"], program)]

    def _owned(self, key):
        library = self.homes.library
        return library and key in library.shipped and (library._entry(key) or {}).get("library") == key

    @staticmethod
    def _missing_action(key, here):
        if here:
            return {"claude-code": "open-code", "hermes": "finish-hermes"}.get(key, "install")
        return "install"

    def _missing(self, key, here):
        """The step for an app whose program isn't on this machine, and what is said of it. ``here``: its window is."""
        action = self._missing_action(key, here)
        return action, NEEDS_TOOL if here and action == "install" else None

    def _windowless(self, key):
        """Whether the app is a program alone here: nothing for the user to open and look at."""
        app = self.homes.library.shipped.get(key) if self.homes.library else None
        return app is not None and not app.here()

    def _not_started(self, key, words):
        """The step and the sentence for a program without a window that didn't start or answer. ``words``: what it said."""
        own = said.own_reason(words)
        reason = (said.TOOL_WHY if own else said.TOOL_UNREAD if words else said.TOOL).format(name=NAMES[key], own=own)
        return "retry-install" if not words and key in DOWNLOADS and _offered(key) and installs_here(key) else "retry", reason

    async def listing(self):
        offers = await asyncio.to_thread(self.homes.library.rows) if self.homes.library else []
        listed = self.homes.listing(offers=offers)
        self.adds = await asyncio.to_thread(lambda: {key: takes(cell) for key in DOWNLOADS if (cell := _app_cell(key))})
        for key in [row["id"] for row in listed if row["state"] == "unreachable" and row["id"] in NAMES]:
            (self.no_window.add if await asyncio.to_thread(self._windowless, key) else self.no_window.discard)(key)
        for key in await asyncio.to_thread(self._doubted, listed) if self.running else ():
            if key not in self.looked and key not in self.jobs:
                self.looked.add(key)
                self._job(key, self._look(key))
        return self.rows(listed)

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
            out.append({"id": key, "name": NAMES[key], "agent": AGENTS[key],
                        "what": platform_data.data()["installers"]["apps"][key]["what"], **self.adds.get(key, {})})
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
                self._set(key, "installing", "Finish installing Orca")
                self._job(key, self._settled(key, install_orca()), failure="retry-install")
            else:
                await self._get(key)
        return 200, {"ok": True, "id": key, "name": name}

    async def _get(self, key):
        """The person pressed Get: the maker's installer runs, with what it needs first. An app that is here and only
        lacks a part of the system gets that part."""
        program = await asyncio.to_thread(self._program, key)
        parts = await asyncio.to_thread(lambda: lacks(key, program) or self._outdated(key, program)) if program else []
        first = parts or await asyncio.to_thread(needed.missing, _app_cell(key) or {})

        async def install():
            try:
                await (asyncio.to_thread(needed.bring, parts) if parts else vendor_install(key))
            except needed.NotAdded as exc:
                if exc.refused:
                    raise InstallerRefused(NAMES[key], exc) from exc
                raise
        self._set(key, "installing", "Choose Yes when Windows asks" if needed.asks(first) else "Installing…")
        self._job(key, self._settled(key, install()), failure="retry-install")

    def rows(self, rows):
        by_id = {row["id"]: dict(row) for row in rows}
        for key in self.joining.copy():
            if key in by_id:
                self.joining.discard(key)
            elif self._owned(key):
                by_id[key] = {**self._row(key, "joining", "Connecting to the app."), "state": "starting"}
            else:
                self.joining.discard(key)
        if "orca" not in by_id and "orca" not in self.pending and installs_here("orca"):
            if not by_id and not self.pending:
                self.orca_first = True
                by_id["orca"] = self._row("orca", "install")
            elif self.orca_first and not _offered("orca"):
                # Where ``downloads`` doesn't list it, its row stays while the person gets another app.
                by_id["orca"] = self._row("orca", "install", f"Install {NAMES['orca']} to connect it here.")
        for key, row in by_id.items():
            if key in NAMES and key != "orca" and row["state"] == "available" and row["reason"] != AVAILABLE and not row.get("action"):
                action, reason = self._missing(key, True)
                row.update(action=action, reason=reason or REASONS[action])
            elif row.get("action") in ("open-orca", "reconnect"):
                row["reason"] = REASONS[row["action"]]
            elif key in NAMES and key != "orca" and row["state"] == "available" and not row.get("action"):
                reason = "Use this agent in Fire." if key in ACP_AGENTS else "Bring your chats here."
                row.update(action="connect", reason=reason)
            if key in self.accounts and row["state"] == "connected":
                row["account"] = self.accounts[key]
            if row["state"] == "connected" and (told := self.tools(key) or {}).get("said"):
                row.update(note=told["said"], noteShort=told["short"], details=f"{key}: {clean(told['why'])}\n{about()}")
            refused = row["state"] == "unreachable" or (row["state"] == "waiting" and row.get("cause") == "unsafe")
            if key in NAMES and refused and self._owned(key):
                why = row.pop("cause", None) or said.cause(row.get("reason", ""), "silent")
                why = why if why in said.BUTTON else "start"
                own = row.pop("own", "") if why == "start" else ""
                if key in self.no_window and why in ("start", "silent"):
                    action, reason = self._not_started(key, own)
                else:
                    action, reason = "retry" if why == "unsafe" else STEPS.get(why, why), said.because(said.BUTTON[why].format(name=NAMES[key]), own)
                row.update(action=action, reason=reason)
                if row["action"] in ("retry", "retry-install") and why != "unsafe" and (program := self._program(key)):
                    row["details"] = with_program(row.get("details") or about(), program)
            if key in NAMES and row.get("lastError") and self._owned(key):
                action = blocker(row["lastError"].get("text", ""))
                if action in said.BLOCKS:
                    row.update(action=action, reason=said.BUTTON[action].format(name=NAMES[key]))
        for key, (action, reason) in self.pending.items():
            if by_id.get(key, {}).get("action") == "start-orca":
                continue  # the keeper owns this failure and its explicit recovery action
            told = {name: value for name, value in by_id.get(key, {}).items() if name not in ("note", "noteShort", "details")}
            by_id[key] = {**told, **self._row(key, action, reason)}
            if action in ("retry", "retry-install") or (action in ("update", "repair-hermes", "enable-hermes-acp") and key in self.raw):
                by_id[key]["details"] = with_program(f"{clean(self.raw.get(key) or f'{key}: {reason}')}\n{about()}", self.programs.get(key))
        for key, row in by_id.items():
            if step := own_words(key, row.get("action"), "step"):
                row["step"] = step
            reason = row.get("reason") or ""
            if row.get("action") in ("install", "retry-install") and _offered(key):
                adds = self.parts.get(key) or self.adds.get(key, {})
                if key in self.parts and (reason == said.UPDATE_NODE or reason.startswith(NEEDS.format(what=""))):
                    row["bytes"] = adds["bytes"]  # the reason says what it is
                elif reason in (NEEDS_TOOL, said.UPDATE_NODE) or any(name not in reason for name in adds.get("with", ())):
                    # Never something along that its button doesn't say first.
                    row.update(adds)
            if row.get("action") == "retry-install" and reason == said.TOOL.format(name=NAMES.get(key)):
                row["step"] = "Get"  # what the sentence says to do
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
                "action": action, "reason": reason or own_words(key, action, "reason")
                or (said.STOPPED.format(name=NAMES[key]) if action == "retry-install" else REASONS.get(action, "")), "builtIn": True}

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
            except Exception as exc:  # whatever it was, the row says that it stopped
                log.warning("%s: %s stopped: %s: %s", key, self.pending.get(key, ("setup",))[0], type(exc).__name__, exc)
                if failure or self.pending.get(key, ("",))[0] == "updating":
                    self.raw[key] = f"{key}: {getattr(exc, 'details', '') or f'{type(exc).__name__}: {exc}'}"
                if failure:
                    self._set(key, failure, str(exc) if isinstance(exc, (InstallerStopped, InstallerRefused, needed.NotAdded))
                              else said.stopped(exc, NAMES[key]))
                    return
                action = self.pending.get(key, ("retry", ""))[0]
                retry = {"installing": "install", "signing-in": "sign-in", "updating": "update"}.get(action, "retry")
                reason = {"installing": "Didn’t install",
                          "signing-in": "Sign in again"}.get(action)
                if action == "updating":
                    known = isinstance(exc, RuntimeError) and not isinstance(exc, InstallerStopped)
                    reason = str(exc) if known else said.stopped(exc, NAMES[key])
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
                # A maker's script or program that ended and left no app didn't do its work; a desktop installer may still
                # be open in front of the person.
                stopped = action == "installing" and (_app_cell(key) or {}).get("kind") in ("script", "release")
                if stopped:
                    self.raw[key] = f"{key}: its installer ended, and the app isn’t on this machine"
                self._set(key, "retry-install" if stopped else "install" if action == "installing" else "update")
                continue
            if key not in self.jobs and time.monotonic() >= self.next_check[key] and self._looks_again(key, action):
                self.next_check[key] = time.monotonic() + 5  # _set sets the next one when the check ends
                self._job(key, self.resume(key))
        self._schedule()

    async def resume(self, key):
        async with self.locks[key]:
            return await self._check(key)

    async def _look(self, key):
        """A connected app that may not start any more: only what it needs is said here, the rest at the person's press."""
        async with self.locks[key]:
            program = await asyncio.to_thread(self._program, key)
            if key in self.pending or not program:
                return
            try:
                await account(key, program, await asyncio.to_thread(self._run_env, key, program), FIRST_ANSWER_S)
            except TimeoutError:
                return
            except (OSError, RuntimeError, ValueError) as exc:
                if parts := await asyncio.to_thread(self._outdated, key, program):
                    self._trouble(key, exc)
                    self._needs(key, parts)

    def _needs(self, key, parts):
        self.parts[key] = _took(parts)
        what = _and(self.parts[key]["with"])
        self._set(key, "install", said.UPDATE_NODE if what == "Node.js" else NEEDS.format(what=what))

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
            self.parts.pop(key, None)
            if key not in self.pending or self.pending[key][0] not in ("installing", "retry-install", "waiting-code", "open-claude", "open-code", "opening"):
                library = self.homes.library
                app = library.shipped.get(key) if library else None
                here = app and await asyncio.to_thread(app.here)
                self._set(key, *self._missing(key, here))
            return
        self.programs[key] = program
        self.raw.pop(key, None)
        if parts := await asyncio.to_thread(lacks, key, program):  # its sign-in and its answers would all fail the same way
            self._needs(key, parts)
            return
        self.parts.pop(key, None)
        env = await asyncio.to_thread(self._run_env, key, program)
        try:
            action, label = await account(key, program, env, **({} if program in self.answered else {"wait": FIRST_ANSWER_S}))
            self.answered.add(program)
        except (OSError, TimeoutError, RuntimeError, ValueError) as exc:
            action, label = blocker(exc), None
            if isinstance(exc, TimeoutError) and self.pending.get(key, ("",))[0] == "sign-in" and program in self.answered:
                return  # a look by itself on a busy machine: what the app said before still stands
            if action == "retry":
                reason = self._trouble(key, exc)
                if not isinstance(exc, TimeoutError) and (parts := await asyncio.to_thread(self._outdated, key, program)):
                    self._needs(key, parts)
                    return
                if isinstance(exc, (OSError, DidNotStart)) and await asyncio.to_thread(self._windowless, key):  # a TimeoutError too
                    action, reason = self._not_started(key, str(exc).replace(said.SILENT_END, "") if isinstance(exc, DidNotStart) else "")
                self._set(key, action, reason)
                return
        if action == "sign-in" and (found := await self._with_the_other(key, program, env)):
            program, action, label = found
        if action:
            self._set(key, action, said.BUTTON["odd"].format(name=NAMES[key]) if action == "retry" else None)
            if action == "sign-in":
                self.signed_out.add(key)
            return
        self.signed_out.discard(key)
        self.accounts[key] = label
        status, body = self.homes.connect(key, program=program)
        if status == 200:
            self.joining.add(key)
            if key in self.homes.homes:
                self.homes.homes[key].last_error = None
            self.pending.pop(key, None)
        return status, body

    async def _with_the_other(self, key, program, env):
        """Signed out in one program of an app that was another before: the other one, when the user is signed in to that."""
        other = await asyncio.to_thread(other_program, key, program) if key in ACP_AGENTS else None
        with contextlib.suppress(OSError, TimeoutError, RuntimeError, ValueError):
            action, label = await account(key, other, env) if other else ("sign-in", None)
            if action is None:
                return other, None, label
        return None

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
                    self._set(key, *self._missing(key, app and await asyncio.to_thread(app.here)))
        return 200, {"ok": True, "id": key, "name": NAMES[key]}

    async def act(self, key, action):
        if key not in NAMES or acp_agents.hidden(key):
            return 404, {"error": "Unknown app."}
        if (action == "retry-install" and self.pending.get(key, (None,))[0] == "retry-install" and key not in self.jobs
                and _offered(key) and installs_here(key)):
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
                if await self._signed_in_by_now(key):
                    await self._check(key)
                    return 200, {"ok": True, "id": key, "name": NAMES[key]}
                action = "sign-in"
            elif action not in (current, row.get("secondaryAction")) or key in self.jobs:
                return 409, {"error": "This changed. Look again"}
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
                return 409, {"error": "This changed. Look again"}
            # A final automatic probe can still own the live task as the failed row appears.
            if live.reviving is not None and not live.reviving.done():
                await asyncio.shield(live.reviving)
            task = live.revive(again=True)
            if task is None:
                return 409, {"error": "This changed. Look again"}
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
                self._set(key, "waiting-code", REASONS["open-code"])
        elif action in ("finish-hermes", "opening") and key == "hermes":
            await open_app("hermes")
            self._set(key, "opening", "Finish in Hermes")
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
            self._set(key, "opening" if key == "orca" else "waiting-code", "Waiting for the app…")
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
                code, out, err = await command(program, *args, timeout=release_app.INSTALL_S, env=self._profile_env(key))
                if code:
                    words = (err or out).strip()[-600:]
                    stopped = InstallerStopped(key, f"it ended with {code}: {words}", output=words, code=code)
                    self.raw[key] = f"{key}: {stopped.details}"
                    self._set(key, action, said.stopped(stopped, NAMES[key]))
                    return
                rescan()
                await self.resume(key)

            self._set(key, "updating", "Waiting for Hermes…")
            self._job(key, prepare_hermes())
        elif action in ("install", "retry-install", "update"):
            if key == "orca":
                self._set(key, "installing", "Finish installing Orca")
                self._job(key, self._settled(key, install_orca()), failure="retry-install")
            elif action != "update" and _offered(key) and installs_here(key):
                await self._get(key)
            elif key in ACP_AGENTS:
                existing = self._program(key) if action == "update" else None
                installer = acp_agents.row(key).get("installer")  # only agents whose row offers an installer
                if installer and not existing:
                    self._set(key, "installing", f"Waiting for the {NAMES[key]} installer.")
                    self._job(key, self._settled(key, vendor_install(key)), failure="retry-install")
                elif installer and existing:
                    async def update_agent():
                        code, out, err = await command(existing, *installer["update"], timeout=release_app.INSTALL_S, env=self._profile_env(key))
                        if code:
                            words = (err or out).strip()[-600:]
                            raise InstallerStopped(key, f"its update ended with {code}: {words}", output=words, code=code)
                        rescan()
                        await self.resume(key)
                    self._set(key, "updating", f"Waiting for {NAMES[key]} to update.")
                    self._job(key, self._settled(key, update_agent()))
                else:  # on its maker's page: the button stays, to open it again, and Fire watches for the app meanwhile
                    result["url"] = VENDOR_SETUP[key]
                    self.signing[key] = time.monotonic() + SIGNING_WINDOW
                    self._set(key, "update" if action == "update" else "install")
            else:
                existing = self._program(key) if action == "update" else None
                self._set(key, "updating" if existing else "installing", "Waiting for the installer…")
                self._job(key, self._settled(key, vendor_install(key, existing)), failure=None if existing else "retry-install")
        elif action in ("access", "quota"):
            result["url"] = VENDOR_ACCESS.get(key) or ("https://claude.ai/settings/usage" if key == "claude-code"
                                                          else "https://chatgpt.com/codex/settings/usage")
            self._set(key, "checking-access", "Checking access…")
        elif action == "sign-in":
            program = self._program(key)
            if not program:
                self._set(key, "install")
                return 200, result
            if key in ACP_AGENTS:  # to what the app is now, also where Fire still runs the program it was before
                program = await asyncio.to_thread(present_program, key, program)
            if key == "pi":  # its sign-in is a command on its own screen
                try:
                    await open_vendor_terminal([program], self._profile_env(key), app=key)
                except OSError:
                    result["url"] = VENDOR_ACCESS[key]
                self._set(key, "sign-in")
                return 200, result
            login = acp_agents.sign_in(key).get("login") if key in ACP_AGENTS else None
            if key in ACP_AGENTS and (login is None or login["how"] != "background"):
                # The vendor's own sign-in, in its desktop app when it has one, else in a terminal, else its page.
                app = await asyncio.to_thread(desktop.registered_app, key) if login and login["how"] == "app-or-terminal" else None
                if app:
                    await open_app(key, login.get("page"))
                elif login:
                    try:
                        await open_vendor_terminal([program, *login["args"]], self._profile_env(key), app=key)
                    except OSError:
                        result["url"] = VENDOR_ACCESS[key]
                else:
                    result["url"] = VENDOR_ACCESS[key]
                self._set(key, "sign-in", "Choose a provider in the app")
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
                    args = tuple(acp_agents.sign_in(key, program)["login"]["args"]) if key in ACP_AGENTS else ("auth", "login")
                    env = {**program_env(program), **self._profile_env(key)}
                    async with page.environment(env.get("PATH") or os.environ.get("PATH", os.defpath)) as extra:
                        code, _, _ = await command(program, *args, timeout=300, env={**env, **extra}, app=key)
                    if code:
                        raise RuntimeError("Sign-in cancelled")
                    await self.resume(key)
            page = None if key == "codex" else sign_in_link.Catcher(open_url)
            self._set(key, "signing-in", "Finish signing in")
            self._job(key, self._signing_in(key, program, login_done()))
            if page and (link := await page.link(self.jobs[key])):
                result["url"] = link
        elif action == "retry":
            await self._check(key)
        else:
            return 409, {"error": "Already connecting"}
        return 200, result

    async def _signed_in_by_now(self, key, program=None):
        """An app that said nobody was signed in says somebody is, however they did it: in its own window, in a terminal.
        (One that never said so has a sign-in that is refused: only a new one helps.)"""
        if key not in self.signed_out or not (program := program or await asyncio.to_thread(self._program, key)):
            return False
        try:
            async with asyncio.timeout(SIGNED_IN_CHECK_S):
                return (await account(key, program, self._profile_env(key)))[0] is None
        except Exception:
            return False

    async def _signing_in(self, key, program, login):
        """The sign-in Fire opened, to its end, or until the app says somebody is signed in."""
        async def elsewhere():
            while True:
                await asyncio.sleep(signing_delay(key))
                if await self._signed_in_by_now(key, program):
                    return
        login, seen = asyncio.create_task(login), asyncio.create_task(elsewhere())
        try:
            await asyncio.wait((login, seen), return_when=asyncio.FIRST_COMPLETED)
            if login.done():
                return await login
        finally:
            login.cancel()
            seen.cancel()
            await asyncio.gather(login, seen, return_exceptions=True)
        await self.resume(key)

    async def handoff(self, key, failed=False):
        url = self.links.pop(key, None)
        if not url:
            return 409, {"error": "Already done"}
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
