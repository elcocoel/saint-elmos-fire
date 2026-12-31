"""Fire keeps Orca's headless server running, and hands the profile to Orca's app when Fire opens it.

The user's Orca profile has one host at a time: Orca's app or its headless server. Both refuse a profile the other holds
(Orca's profile lock), and both leave the user's agents running in Orca's terminal daemon when they stop. Fire is only a
client of whichever host runs.

- **The app closes.** When the runtime socket goes quiet, Fire starts Orca's Node server on the same profile, retrying
  with backoff (``RETRY_S``) while the closing app still holds the profile. Orca's row says "Starting Orca…" until the
  retries run out; then it says the start failed and offers Try again and Open Orca.
- **Fire opens the app** (``hand_over``): every place Fire opens Orca comes here. A headless server Fire started is
  stopped (a bounded stop; Orca only disconnects the daemon), the app is opened, and Fire waits up to ``HANDOVER_S`` for
  it to serve the profile before the live connection pairs again. Fire starts nothing while it waits. A host Fire didn't
  start is left alone: the app is brought forward, or, for someone else's headless server, Fire says so and opens
  nothing (the app would refuse the profile).
- **The user opens the app outside Fire** (the Dock, Finder, Spotlight: ``yield_to_app``). Orca's app takes the profile
  lock (``orcad.lock``) before any window and refuses one the headless server holds: an error box, "Orca could not
  start", then it quits. It never waits. So while Fire's own server keeps the user's profile, Fire looks for the app's
  process every ``APP_WATCH_S`` (one system call, no process started). When one starts, Fire stops its server at once
  (the same bounded stop) and starts nothing while it waits, as in ``hand_over``. If the app took the profile, Fire
  waits for it to serve (``settle``). If it refused, Fire ends that instance, and only it, then opens the app itself
  through ``hand_over``. The proof that it refused: Electron's single-instance lock in the profile folder
  (``desktop_platform.orca_instance``) names it, the app tries the profile lock in the same step right after (``TRIED_S`` allows for
  it), and the profile lock is not its. Without that proof Fire ends nothing: it waits for the user to close the box,
  then opens the app.
- **The clean way.** Fire starts the installed bundle's own Node selection and serve functions from a clean login
  shell. If selection fails it stops; it never starts Orca's Electron serve command.
- **Outside Fire.** A short ``/bin/sh`` puts the server in the background and exits, so the server's parent is the
  system, in its own session (on Windows a short program under the user's shell does): Fire quitting, crashing or
  updating never stops it, and the user's agents keep working.
- **Pairing on.** The server binds to loopback and prints a JSON pairing offer for Fire's live connection. The output
  goes to ``<offer>.starting`` (only the user can read it) and becomes the offer file once the server says it is ready;
  the server's log is ``serve.log`` beside it. The offer's runtime is how Fire knows the server is its own.
- **Whose profile.** The one whose runtime file Fire reads (``orca_rpc.runtime_json_path``). The default profile gets
  no ``ORCA_USER_DATA_PATH`` (as when started by hand); a scratch runtime file names its own profile folder.
- **Where.** Per platform, from ``orcaHost`` in ``platform_data.json`` (``orca_host_switch``). What a system does in its
  own way (where Orca keeps its parts, how a program is started, found and asked to stop) is ``desktop_platform``'s.
- **Behind the live switch.** Only while the live connection is on (``orca_live.offer_path``); a dev or scratch engine
  that points ``FIRE_ORCA_LIVE`` at an offer also sets ``FIRE_ORCA_KEEP=1`` to have its server kept.
"""

from __future__ import annotations

import asyncio
import json
import logging
import os
import shutil
import signal
import subprocess
import time
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path

from fire_engine.platform_data import orca_host_switch
from fire_engine.connected_updates import delegated_environment
from fire_engine.desktop_platform import (ORCA_SERVER_ENTRIES, for_system, login_environment, open_orca_pipe, orca_app_of,
                                          orca_endpoint, orca_instance, orca_parts, orca_program, pipe_server_pid,
                                          start_in_background, stop_orca_server)
from fire_engine.machine_readings import process_command, processes_named
from fire_engine.orca_rpc import DEFAULT_RUNTIME_JSON, RUNTIME_ENV, OrcaRpc, OrcaUnavailable, runtime_json_path
from saint_elmo_kit.kit_platform import pid_alive

logger = logging.getLogger(__name__)

KEEP_ENV = "FIRE_ORCA_KEEP"
NODE_SERVE = Path(__file__).with_name("orca_node_serve.cjs")
CLI = "Contents/Resources/bin/orca"
READY = '"type":"orca_server_ready"'
WATCH_S = 0.25  # how often a starting server's output (or a starting app's socket) is read; not a deadline
RETRY_S = (1.0, 2.0, 4.0, 8.0, 15.0, 30.0)  # waits between starts while nothing serves the profile (about a minute)
HANDOVER_S = 90.0  # how long Fire waits for Orca's app to serve the profile after opening it
STOP_S = 10.0  # Orca's own bounded stop finishes well inside it
APP_WATCH_S = 0.25  # while Fire's own server keeps the user's profile, how often Fire looks for Orca's app starting
APP_STEP_S = 0.1  # how often Fire reads the profile's locks while it waits to see whether the app took the profile
TRIED_S = 1.0  # after its single-instance lock, the app tries the profile lock in the same synchronous step
# How long a refused app has to end after SIGTERM, then after SIGKILL. Electron ignores SIGTERM while its error box is
# up (Orca 1.4.282 on GitHub's macOS runner), so the first wait is short.
END_S = (0.5, 2.0)
PROFILE_LOCK = "orcad.lock"  # Orca's profile lock: {"pid", "role": "orcad" (or none) | "desktop", "acquiredAt", ...}
HEADLESS_ELSEWHERE = "Orca is running without its window, started outside Fire."

@dataclass(frozen=True)
class AppLaunch:
    """Orca's app, started outside Fire: its process (the pid and its start, seconds since the epoch) and the app
    (``orca_app_of``)."""

    pid: int
    started: float
    app: Path


class OrcaKeeper:
    """Starts Orca's headless server for the live connection, and stops the one it started to hand the profile over."""

    def __init__(self, offer: Path, *, app_for=None, runtime_json: Path | None = None) -> None:
        self.offer = offer
        self.app_for = app_for  # () -> the Orca.app folder, or a line saying why there is none
        self.runtime_json = runtime_json or runtime_json_path()
        self.state = "idle"  # idle | starting | opening (handing over to the app) | failed
        self.held_until = 0.0  # while Fire waits for Orca's app to serve the profile, nothing starts
        self.started_at: float | None = None  # the event loop's time of the last start that served (the first dial)
        self.lock = asyncio.Lock()
        self.looked: set[tuple[int, float]] = set()  # Orca processes already looked at (pid, start): each is read once
        self.stopped_at = 0.0  # when Fire last stopped its server for Orca's app opened outside Fire (epoch seconds)
        #: When Fire's server had taken the profile from Orca's app (``own_since``), read as it hands the profile back:
        #: a spot Fire noted after it is newer than Orca's own (orca_landing). None: unknown.
        self.held_since: float | None = None

    def connected(self) -> None:
        if self.state != "opening":
            self.state = "idle"

    def holding(self) -> bool:
        return asyncio.get_running_loop().time() < self.held_until

    async def answers(self) -> bool:
        try:
            await OrcaRpc(self.runtime_json).call("session.tabs.listAll")
        except OrcaUnavailable:
            return False
        return True

    async def wake(self) -> bool:
        """Orca starts its chat host on the first call that lists chats; until then its chat streams refuse
        (``structured_agent_session_unsupported``, ``hostDisabled``), so a server Fire started would stay quiet until a
        page asks for the tree. This is the panel's own list of chats (``chat_lifecycle``), asked once."""
        return await self._asked("aiVault.listSessions")

    async def wake_host(self) -> bool:
        """Only after Orca itself refused with ``structured_agent_session_unsupported``: from 1.4.315 the list starts its
        chat host only where a chat was saved before. Which chats a restart interrupted is a read that always starts it."""
        return await self._asked("agentSession.restartResumable")

    async def _asked(self, method: str) -> bool:
        try:
            result = await OrcaRpc(self.runtime_json).call(method, {}, timeout_s=20.0)
        except OrcaUnavailable:
            return False
        return result.get("ok") is True

    async def _restart_pid(self) -> int:
        """Only signal the Node server whose runtime file and pairing offer belong to this keeper."""
        refusal = "Only when Fire runs Orca"
        if orca_host_switch() is not None:
            raise OrcaUnavailable(refusal)
        try:
            meta = json.loads(self.runtime_json.read_text())
            pid, runtime = meta["pid"], meta["runtimeId"]
            offers = (json.loads(line) for line in self.offer.read_text().splitlines() if line.startswith("{"))
            if (type(pid) is not int or pid < 2 or not runtime
                    or not any(row.get("type") == "orca_server_ready" and row.get("runtimeId") == runtime for row in offers)):
                raise OrcaUnavailable(refusal)
            async with asyncio.timeout(2):
                _, stream = await open_orca_pipe(orca_endpoint(meta), 4096)
                try:
                    if pipe_server_pid(stream) != pid:
                        raise OrcaUnavailable(refusal)
                    if not await _is_headless(pid):
                        raise OrcaUnavailable(refusal)
                    if json.loads(self.runtime_json.read_text()).get("runtimeId") != runtime:
                        raise OrcaUnavailable(refusal)
                finally:
                    stream.close()
        except (OSError, TypeError, ValueError, KeyError, IndexError, AttributeError, TimeoutError,
                subprocess.TimeoutExpired) as exc:
            raise OrcaUnavailable(refusal) from exc
        return pid

    async def _stop_server(self, pid: int, *, refusal: str = "Orca didn’t stop. Nothing changed") -> None:
        try:
            stop_orca_server(pid, _server_args(pid))
            async with asyncio.timeout(STOP_S):
                while pid_alive(pid):
                    await asyncio.sleep(WATCH_S)
        except ProcessLookupError:
            return
        except (OSError, TimeoutError) as exc:
            raise OrcaUnavailable(refusal) from exc

    async def release(self, why: str = "Orca isn't connected") -> bool:
        """Orca isn't connected any more, or is being installed: stop the headless server, only when it is proven
        Fire's own. Left running with nobody to hand the profile over, it would keep Orca's own app from opening. Its
        agents carry on in Orca's terminal daemon."""
        async with self.lock:
            try:
                pid = await self._restart_pid()
            except OrcaUnavailable:
                return False
            await self._stop_server(pid, refusal="Orca’s server didn’t stop")
            self.state, self.held_until = "idle", 0.0
            logger.info("orca keeper: stopped Fire's headless server; %s", why)
            return True

    async def restart_for_settings(self, write, *, prepare=None, reconnected=None) -> None:
        async with self.lock:
            if prepare is not None and not await prepare():
                return
            pid = await self._restart_pid()
            self.state = "starting"
            try:
                await self._stop_server(pid)
            except BaseException:
                self.state = "idle"
                raise
            try:
                await write()
            finally:
                # Restore service even when the maintenance lock, backup or revision check refused the write.
                self.state = "failed"
                try:
                    async with asyncio.timeout(30):
                        problem = await self._start()
                except TimeoutError:
                    problem = "timed out waiting for the Node server"
                if problem is not None:
                    logger.warning("orca keeper: restart after Apply failed: %s", problem)
                    raise OrcaUnavailable("Orca didn’t restart. Start it again")
                self.started_at = asyncio.get_running_loop().time()
                self.state = "idle"
                if not await self.wake():
                    raise OrcaUnavailable("Orca restarted but could not list chats yet.")
                if reconnected is not None:
                    await reconnected()

    async def ensure(self, *, again: bool = False) -> str:
        """One check, and one start when nothing serves the profile: ``serving``, ``started``, ``waiting`` (Fire is
        handing the profile to Orca's app) or ``failed``. After the retries ran out, only ``again`` starts it."""
        async with self.lock:
            if self.holding():
                return "waiting"
            if self.state == "failed" and not again:
                return "failed"
            if await self.answers():
                self.state = "idle"
                return "serving"
            self.state = "starting"
            problem = await self._start()
            if problem is None:
                self.started_at = asyncio.get_running_loop().time()
                await self.wake()
                self.state = "idle"
                logger.info("orca keeper: started Orca's headless server")
                return "started"
            if await self.answers():  # another Orca took the profile meanwhile (its window app, or a start by hand)
                self.state = "idle"
                return "serving"
            self.state = "failed"
            logger.warning("orca keeper: Orca's headless server did not start: %s", problem)
            return "failed"

    async def keep(self, *, again: bool = False) -> str:
        """Start the server while nothing serves the profile, retrying with backoff: a closing app still holds the
        profile for a moment. Orca's row says it is starting until the waits run out; then only ``again`` (the user's
        Try again) starts another round."""
        if self.state == "failed" and not again:
            return "failed"
        result = await self.ensure(again=again)
        for wait in RETRY_S:
            if result != "failed":
                return result
            self.state = "starting"
            await asyncio.sleep(wait)
            result = await self.ensure(again=True)
        return result

    async def hand_over(self, launch) -> bool:
        """Open Orca's app (``launch``) on this profile. True when Fire stopped its own headless server or nothing
        served the profile, so the caller waits for the app (``settle``); False when the app already serves it."""
        async with self.lock:
            # Kept when unknown: after an app that refused the profile, Fire's server is already stopped (yield_to_app).
            self.held_since = self.own_since() or self.held_since
            try:
                mine = await self._restart_pid()
            except OrcaUnavailable:
                mine = None
            if mine is None and await self.answers():
                if await self._serving_headless():
                    raise OrcaUnavailable(HEADLESS_ELSEWHERE)  # not Fire's to stop; the app would refuse the profile
                await launch()  # the app itself: bring it forward
                return False
            self.held_until = asyncio.get_running_loop().time() + HANDOVER_S
            self.state = "opening"
            try:
                if mine is not None:
                    await self._stop_server(mine, refusal="Orca’s server didn’t stop")
                    logger.info("orca keeper: stopped Fire's headless server for Orca's app")
                await launch()
            except BaseException:
                self.held_until, self.state = 0.0, "idle"
                raise
            return True

    async def settle(self) -> bool:
        """After ``hand_over``: wait until Orca's app serves the profile (True), or give up after ``HANDOVER_S``."""
        loop = asyncio.get_running_loop()
        try:
            while loop.time() < self.held_until:
                if await self.answers():
                    return True
                await asyncio.sleep(WATCH_S)
            return await self.answers()
        finally:
            self.held_until = 0.0
            if self.state == "opening":
                self.state = "idle"

    # ── Orca's app, opened outside Fire ─────────────────────────────────────────────────────────────────────────────

    def default_profile(self) -> bool:
        """The profile Orca's app opens when the user starts it (Dock, Finder, Spotlight): Fire keeps that one, not a
        scratch or test profile. The same test that leaves ``ORCA_USER_DATA_PATH`` out of the server's start."""
        return self.runtime_json.expanduser() == DEFAULT_RUNTIME_JSON and not os.environ.get(RUNTIME_ENV)

    def _lock_record(self) -> dict:
        try:
            record = json.loads((self.runtime_json.parent / PROFILE_LOCK).read_text())
        except (OSError, ValueError):
            return {}
        return record if isinstance(record, dict) else {}

    def own_since(self) -> float | None:
        """When Fire's own headless server took the profile (its lock's ``acquiredAt``, seconds since the epoch), while
        it keeps it and Fire is not switching hosts; else None. Three small files and whether it lives, no call to Orca."""
        if self.state != "idle" or (self.held_until and self.holding()):
            return None
        try:
            lock = self._lock_record()
            meta = json.loads(self.runtime_json.read_text())
            pid, runtime = meta["pid"], meta["runtimeId"]
            offers = (json.loads(line) for line in self.offer.read_text().splitlines() if line.startswith("{"))
            if (type(pid) is not int or pid < 2 or lock.get("pid") != pid or lock.get("role", "orcad") != "orcad"
                    or not any(row.get("type") == "orca_server_ready" and row.get("runtimeId") == runtime
                               for row in offers)):
                return None
            if not pid_alive(pid):
                return None
            return datetime.fromisoformat(lock["acquiredAt"].replace("Z", "+00:00")).timestamp()
        except (OSError, ValueError, KeyError, TypeError, AttributeError):
            return None

    def app_started(self) -> AppLaunch | None:
        """Orca's app, started after Fire's own headless server took the profile and while it keeps it (an app that
        was closing as the server started is older). Reads the process table only while that server is up."""
        since = self.own_since()
        if since is None:
            return None
        found = processes_named(orca_program())
        self.looked &= set(found.items())
        for pid, started in found.items():
            if started < since or (pid, started) in self.looked:
                continue
            self.looked.add((pid, started))
            opened = orca_app_of(process_command(pid))
            if opened is not None:
                return AppLaunch(pid, started, opened)
        return None

    def _same(self, app: AppLaunch) -> bool:
        """The app's process still runs: the same pid with the same start."""
        return processes_named(orca_program()).get(app.pid) == app.started

    def _holds(self, app: AppLaunch) -> bool:
        return self._lock_record().get("pid") == app.pid

    def _tried(self, app: AppLaunch) -> float | None:
        """When ``app`` took Electron's single-instance lock in this profile's folder: the app takes it and then, in the
        same synchronous step, tries the profile lock."""
        pid, made = orca_instance(self.runtime_json.parent) or (None, 0.0)
        return made if pid == app.pid and made + 1.0 >= app.started else None  # not another's, nor an older process's

    async def yield_to_app(self, app: AppLaunch) -> str | None:
        """The user opened Orca's app outside Fire while Fire's own headless server keeps the profile: Fire stops its
        server at once and starts nothing while the app opens (``settle`` ends that). ``won``: the app took the
        profile. ``refused``: the app tried while Fire's server held it, and Fire ended that instance; the caller opens
        the app (``hand_over``). ``gone``: it ended by itself without the profile (the user closed its error box); the
        caller opens the app. ``lost``: none of these was proven before ``HANDOVER_S``. None: the host isn't Fire's own
        server, or the app is gone already; nothing was stopped."""
        async with self.lock:
            self.held_since = self.own_since()
            if self.held_since is None or not self._same(app):
                return None
            try:
                mine = await self._restart_pid()
            except OrcaUnavailable:
                return None
            self.held_until = asyncio.get_running_loop().time() + HANDOVER_S
            self.state = "opening"
            self.stopped_at = time.time()
            try:
                await self._stop_server(mine, refusal="Orca’s server didn’t stop")
            except BaseException:
                self.held_until, self.state = 0.0, "idle"
                raise
            logger.info("orca keeper: Orca's app started outside Fire (pid %s); stopped Fire's headless server", app.pid)
        outcome = await self._outcome(app)
        if outcome == "refused":
            outcome = await self._end(app)
        logger.info("orca keeper: Orca's app (pid %s): %s", app.pid, {
            "won": "it took the profile", "refused": "it refused the profile; Fire ended it",
            "gone": "it closed without the profile", "lost": "it neither took the profile nor closed"}[outcome])
        return outcome

    async def _outcome(self, app: AppLaunch) -> str:
        loop = asyncio.get_running_loop()
        while True:
            if self._holds(app):
                return "won"
            if not self._same(app):
                return "won" if self._holds(app) else "gone"
            tried = self._tried(app)
            if tried is not None and time.time() - tried >= TRIED_S and not self._holds(app):
                logger.info("orca keeper: Orca's app (pid %s) tried the profile %.2f s %s Fire's server stopped and "
                            "doesn't hold it", app.pid, abs(self.stopped_at - tried),
                            "before" if tried < self.stopped_at else "after")
                return "refused"
            if loop.time() >= self.held_until:
                return "lost"
            await asyncio.sleep(APP_STEP_S)

    async def _end(self, app: AppLaunch) -> str:
        """End the refused instance, and only it: the same process, still without the profile. It holds no lock, no
        window but its error box, and nothing of the user's. SIGTERM, then SIGKILL (Windows has only the one)."""
        loop = asyncio.get_running_loop()
        for sent, wait in zip((signal.SIGTERM, getattr(signal, "SIGKILL", signal.SIGTERM)), END_S):
            if self._holds(app):
                return "won"
            if not self._same(app):
                return "refused"
            try:
                os.kill(app.pid, sent)
            except ProcessLookupError:
                return "refused"
            deadline = loop.time() + wait
            while loop.time() < deadline:
                if not self._same(app):
                    logger.info("orca keeper: ended Orca's refused app (pid %s, %s)", app.pid, sent.name)
                    return "refused"
                await asyncio.sleep(APP_STEP_S)
        return "lost"

    async def _serving_headless(self) -> bool:
        try:
            pid = json.loads(self.runtime_json.read_text())["pid"]
        except (OSError, ValueError, KeyError, TypeError):
            return False
        return type(pid) is int and pid > 1 and await _is_headless(pid)

    def _env(self) -> dict[str, str]:
        env = {**login_environment(), "ORCA_SERVE_RUNTIME": "orcad"}
        if not self.default_profile():
            env["ORCA_USER_DATA_PATH"] = str(self.runtime_json.expanduser().parent)
        return env

    async def _start(self) -> str | None:
        app = await asyncio.to_thread(self.app_for) if self.app_for is not None else None
        if not isinstance(app, Path):
            return app or "no Orca app to start"
        parts = orca_parts(app)
        # Set Node mode after login scripts run, stripping the same options as Orca’s bundled CLI.
        try:
            policy_env = {key: value for agent in ("claude-code", "copilot", "gemini", "opencode", "pi")
                          for key, value in delegated_environment(agent, os.environ).items()}
        except (OSError, ValueError):
            return "Fire could not prepare the app update controls."
        if not os.access(parts.binary, os.X_OK):
            return f"Orca is missing {parts.binary}"
        self.offer.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
        out = self.offer.with_name(self.offer.name + ".starting")
        log = self.offer.with_name("serve.log")
        try:
            out.unlink(missing_ok=True)
            pid = await asyncio.to_thread(
                start_in_background, [parts.binary, NODE_SERVE, parts.unpacked],
                variables={"ELECTRON_RUN_AS_NODE": "1", **policy_env},
                without=("NODE_OPTIONS", "NODE_REPL_EXTERNAL_MODULE"), out=out, log=log, env=self._env())
        except (OSError, ValueError) as exc:
            return f"could not launch ({type(exc).__name__})"
        while True:
            try:
                if READY in out.read_text(errors="replace"):
                    try:
                        os.replace(out, self.offer)
                    except PermissionError:  # Windows moves no file that a program writes to
                        shutil.copyfile(out, self.offer)
                    return None
            except OSError:
                pass
            if not pid_alive(pid):
                return f"orca serve stopped at start (its log: {log})"
            await asyncio.sleep(WATCH_S)


def _server_args(pid: int) -> list[str]:
    command = process_command(pid)
    return command[1] if command else []


async def _is_headless(pid: int) -> bool:
    """Is ``pid`` Orca's headless server (its Node runtime running ``ORCA_SERVER_ENTRIES``), not the app?"""
    return await asyncio.to_thread(for_system(mac=_pgrep_headless, windows=_reads_headless, linux=_reads_headless), pid)


def _reads_headless(pid: int) -> bool:
    command = process_command(pid)
    return (command is not None and Path(command[0]).stem.lower() == "node"
            and any(Path(arg).name in ORCA_SERVER_ENTRIES for arg in command[1]))


def _pgrep_headless(pid: int) -> bool:
    """Asked of pgrep, which reads the same process table as ps without being setuid, so it also answers inside a
    sandboxed test world."""
    def pids(*query: str) -> set[str]:
        return set(subprocess.run(["/usr/bin/pgrep", *query], capture_output=True, text=True, timeout=2).stdout.split())

    try:
        return str(pid) in pids("-x", "node") & pids("-f", r"orcad(-server)?\.js ")
    except (OSError, subprocess.TimeoutExpired):
        return False


__all__ = ["APP_WATCH_S", "AppLaunch", "HANDOVER_S", "KEEP_ENV", "OrcaKeeper", "RETRY_S"]
