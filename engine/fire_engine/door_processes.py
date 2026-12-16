"""The programs a door needs, kept running by the engine while the door is open.

A door file in the data folder (fire_engine/doors.py, "doors in the data folder") may name them:

    "processes": [
      {"name": "exchange", "argv": ["/abs/python", "-m", "some.server"], "cwd": "/abs/folder",
       "env": {"KEY": "value"}, "ready": "http://127.0.0.1:9001/health", "label": "The exchange", "keep": true},
      {"name": "engine", "argv": ["/abs/python", "-m", "some.engine"], "ready": "http://127.0.0.1:9002/state"}
    ]

The engine starts them in order, each once the one before it answers at its ``ready`` address (a process without one
counts as ready once it has run ALIVE_S). It watches them: a process that exits, or stops answering at ``ready`` for
UNRESPONSIVE_S, is started again after a pause that doubles with each failure in a row (BACKOFF_S up to
BACKOFF_MAX_S) and goes back to the start once it answers. The door closing stops them, newest first: the group gets
TERM, then KILL (fire_engine/worker_process.py). ``keep``: the process outlives the engine's own shutdown (a quit Fire
leaves it running) and stops only when its door file goes.

Each runs in its own session, its output in ``<run>/<name>.log``, its pid and start time in ``<run>/<name>.pid``
(``<run>`` is ``<FIRE_DIR>/doors/.run/<door>``). An engine that starts while one is still running from before (a
kept process, or an engine that crashed) takes it over rather than starting a second.

What happens is said once per change through ``notify(event)``: a process that stopped and is started again, one that
keeps failing, one that stopped answering, and one back after any of those. ``status()`` is what the door's page reads.
Nothing here knows any door: a door file names its own programs.
"""

from __future__ import annotations

import asyncio
import contextlib
import json
import logging
import os
import subprocess
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Callable

logger = logging.getLogger(__name__)

BACKOFF_S = 1.0
BACKOFF_MAX_S = 60.0
READY_S = 90.0          # a process that never answers at ``ready`` this long after its start is started again
CHECK_S = 5.0           # how often a running process is asked at ``ready``
UNRESPONSIVE_S = 30.0   # no answer at ``ready`` this long, while it runs: it is started again
POLL_S = 0.25
ALIVE_S = 2.0           # a process without a ``ready`` address counts as ready once it has run this long
FAILING_AFTER = 3       # failures in a row before "keeps failing" is said (once, until it answers again)
LOG_MAX = 5 * 1024 * 1024
RUN = ".run"


@dataclass(frozen=True)
class Spec:
    name: str
    argv: tuple[str, ...]
    cwd: str | None = None
    env: tuple[tuple[str, str], ...] = ()
    ready: str | None = None
    label: str | None = None
    keep: bool = False

    @property
    def said(self) -> str:
        return self.label or self.name


def parse(raw: Any) -> tuple[Spec, ...] | None:
    """A door file's ``processes``: the specs, or None when the list is not valid (the door file is then skipped)."""
    if not isinstance(raw, list) or len(raw) > 16:
        return None
    specs: list[Spec] = []
    for item in raw:
        if not isinstance(item, dict):
            return None
        name, argv, cwd, env = item.get("name"), item.get("argv"), item.get("cwd"), item.get("env")
        ready, label, keep = item.get("ready"), item.get("label"), item.get("keep", False)
        if not (isinstance(name, str) and name.isidentifier() and name not in {s.name for s in specs}
                and isinstance(argv, list) and argv and all(isinstance(a, str) and a for a in argv)
                and Path(argv[0]).is_absolute()
                and (cwd is None or isinstance(cwd, str) and Path(cwd).is_absolute())
                and (env is None or isinstance(env, dict) and all(isinstance(k, str) and isinstance(v, str)
                                                                    for k, v in env.items()))
                and (ready is None or isinstance(ready, str) and ready.startswith("http://127.0.0.1:"))
                and (label is None or isinstance(label, str) and 0 < len(label) <= 80)
                and isinstance(keep, bool)):
            return None
        specs.append(Spec(name, tuple(argv), cwd, tuple(sorted((env or {}).items())), ready, label, keep))
    return tuple(specs)


def _pid_alive(pid: int) -> bool:
    from saint_elmo_kit.kit_platform import pid_alive

    return pid_alive(pid)


def _identity(pid: int) -> str | None:
    """A process's start as the system tells it: with the pid, it names one process, not a later one given its pid."""
    from fire_engine.worker_process import group_and_start

    found = group_and_start(pid)
    return found["started"] if found else None


class _Taken:
    """A process started by an engine before this one, still running: watched and stopped by its pid."""

    def __init__(self, pid: int) -> None:
        self.pid = pid
        self.returncode: int | None = None

    def poll(self) -> int | None:
        if self.returncode is None and not _pid_alive(self.pid):
            self.returncode = 0
        return self.returncode


@dataclass
class _Proc:
    spec: Spec
    state: str = "waiting"          # waiting, starting, ready, unresponsive, restarting, stopped
    pid: int | None = None
    restarts: int = 0
    failures: int = 0               # in a row, since it last answered
    last_exit: int | None = None
    since: float = field(default_factory=time.time)
    told_failing: bool = False
    troubled: bool = False          # something was said about it, so "back" is said when it answers again
    answered: asyncio.Event = field(default_factory=asyncio.Event)
    child: Any = None

    def json(self) -> dict:
        return {"name": self.spec.name, "label": self.spec.said, "state": self.state, "pid": self.pid,
                "restarts": self.restarts, "failures": self.failures, "last_exit": self.last_exit, "since": self.since}


class DoorProcesses:
    def __init__(self, door: str, specs: tuple[Spec, ...], run_dir: Path,
                 notify: Callable[[dict], None] | None = None) -> None:
        self.door = door
        self.run_dir = run_dir
        self.notify = notify or (lambda event: None)
        self.procs = [_Proc(spec) for spec in specs]
        self.tasks: list[asyncio.Task] = []
        self.stopping = False

    # ── reading ──

    def status(self) -> dict:
        states = {p.state for p in self.procs}
        overall = ("ready" if states == {"ready"} else "stopped" if states == {"stopped"}
                   else "degraded" if states & {"restarting", "unresponsive"} else "starting")
        return {"door": self.door, "state": overall, "restarts": sum(p.restarts for p in self.procs),
                "processes": [p.json() for p in self.procs]}

    # ── life ──

    def start(self) -> None:
        self.run_dir.mkdir(parents=True, exist_ok=True)
        before: _Proc | None = None
        for proc in self.procs:
            self.tasks.append(asyncio.create_task(self._keep(proc, before), name=f"door-{self.door}-{proc.spec.name}"))
            before = proc

    async def stop(self, *, engine_quitting: bool = False) -> None:
        """Stops every process, newest first. ``engine_quitting``: the engine itself is shutting down, so a ``keep``
        process is left running (its pid file stays, for the next engine to take over)."""
        self.stopping = True
        for task in self.tasks:
            task.cancel()
        await asyncio.gather(*self.tasks, return_exceptions=True)
        for proc in reversed(self.procs):
            if proc.child is None:
                proc.state = "stopped"
                continue
            if engine_quitting and proc.spec.keep:
                logger.info("door %s: %s keeps running (pid %s)", self.door, proc.spec.name, proc.pid)
                continue
            await self._end(proc)
            self._pidfile(proc).unlink(missing_ok=True)
            proc.state = "stopped"

    async def _end(self, proc: _Proc) -> None:
        from fire_engine.worker_process import stop_group

        child = proc.child
        proc.child = None
        if child is None or child.poll() is not None:
            return

        async def exited(alive, seconds):
            deadline = time.monotonic() + seconds
            while alive() and time.monotonic() < deadline:
                await asyncio.sleep(0.05)
            return not alive()

        try:
            await stop_group(child, exited)
        except PermissionError:
            pass  # it ended as it was asked to: the Mac refuses a signal to a group of only an exited child
        except OSError:
            logger.exception("door %s: stopping %s failed", self.door, proc.spec.name)
        if isinstance(child, subprocess.Popen):
            with contextlib.suppress(subprocess.TimeoutExpired):
                child.wait(timeout=1)

    # ── one process ──

    def _pidfile(self, proc: _Proc) -> Path:
        return self.run_dir / f"{proc.spec.name}.pid"

    async def _take_over(self, proc: _Proc) -> _Taken | None:
        """The process an earlier engine started from this spec, if it still runs: the same pid and start time, or,
        where the system won't say when a process started, a pid that leads its own group and answers at ``ready``."""
        from fire_engine.worker_process import leads_own_group

        try:
            saved = json.loads(self._pidfile(proc).read_text())
            pid, started, argv = int(saved["pid"]), saved["started"], saved["argv"]
        except (OSError, ValueError, KeyError, TypeError):
            return None
        if list(argv) == list(proc.spec.argv) and _pid_alive(pid):
            now = await asyncio.to_thread(_identity, pid)
            if now is not None and started:
                ours = now == started
            else:
                ours = leads_own_group(pid) and proc.spec.ready is not None and await self._answers(proc.spec.ready)
            if ours:
                return _Taken(pid)
        self._pidfile(proc).unlink(missing_ok=True)
        return None

    def _spawn(self, proc: _Proc) -> subprocess.Popen:
        from fire_engine.worker_process import group_options

        log = self.run_dir / f"{proc.spec.name}.log"
        with contextlib.suppress(OSError):
            if log.stat().st_size > LOG_MAX:
                log.replace(log.with_suffix(".log.1"))
        with open(log, "ab") as out:
            out.write(f"\n== {time.strftime('%Y-%m-%d %H:%M:%S')} started by Fire's engine\n".encode())
            out.flush()
            child = subprocess.Popen(list(proc.spec.argv), cwd=proc.spec.cwd, env={**os.environ, **dict(proc.spec.env)},
                                     stdin=subprocess.DEVNULL, stdout=out, stderr=subprocess.STDOUT,
                                     **group_options(session=True))
        started = _identity(child.pid) or ""   # "" where the system won't say (see _take_over)
        tmp = self._pidfile(proc).with_suffix(".tmp")
        tmp.write_text(json.dumps({"pid": child.pid, "started": started, "argv": list(proc.spec.argv)}))
        tmp.replace(self._pidfile(proc))
        return child

    async def _answers(self, url: str) -> bool:
        return await asyncio.to_thread(_answers, url)

    def _say(self, proc: _Proc, what: str, text: str, level: str) -> None:
        proc.troubled = proc.troubled or level != "info"
        event = {"door": self.door, "process": proc.spec.name, "what": what, "text": text, "level": level,
                 "restarts": proc.restarts, "at": time.time()}
        logger.info("door %s: %s", self.door, text)
        try:
            self.notify(event)
        except Exception:  # noqa: BLE001 - saying it never stops the watch
            logger.exception("door %s: notify failed", self.door)

    async def _keep(self, proc: _Proc, before: _Proc | None) -> None:
        spec = proc.spec
        if before is not None:
            await before.answered.wait()
        first = True
        while not self.stopping:
            child = await self._take_over(proc) if first else None
            taken = child is not None
            first = False
            proc.state = "starting"
            if child is None:
                try:
                    child = await asyncio.to_thread(self._spawn, proc)
                except OSError as exc:
                    child = None
                    proc.last_exit = None
                    logger.warning("door %s: %s did not start: %s", self.door, spec.name, exc)
            proc.child, proc.pid, proc.since = child, getattr(child, "pid", None), time.time()
            if taken:
                logger.info("door %s: %s already running (pid %s), watched", self.door, spec.name, proc.pid)
            ended = child is None or await self._until_ready(proc)
            if not ended:
                proc.state, proc.failures, proc.told_failing = "ready", 0, False
                proc.answered.set()
                if proc.troubled:
                    proc.troubled = False
                    self._say(proc, "back", f"{spec.said} is running again", "info")
                ended = await self._while_running(proc)
            if self.stopping:
                return
            # it stopped, or never answered, or stopped answering: started again after a pause
            code = child.poll() if child is not None else None
            if child is not None and code is None:
                await self._end(proc)            # it hangs: ended, then started again
                code = child.poll()
            proc.last_exit = code
            proc.child = None
            proc.failures += 1
            proc.restarts += 1
            pause = min(BACKOFF_MAX_S, BACKOFF_S * 2 ** (proc.failures - 1))
            was = proc.state
            proc.state = "restarting"
            if was == "ready":
                self._say(proc, "restarting", f"{spec.said} stopped{_code(code)}; starting it again", "error")
            elif was == "unresponsive":
                self._say(proc, "restarting", f"{spec.said} stopped answering; starting it again", "error")
            elif proc.failures >= FAILING_AFTER and not proc.told_failing:
                proc.told_failing = True
                self._say(proc, "failing", f"{spec.said} keeps failing to start{_code(code)}; "
                                           f"trying again every {pause:g} s at most", "error")
            await asyncio.sleep(pause)

    async def _until_ready(self, proc: _Proc) -> bool:
        """Waits for the process to answer; True if it ended (or never answered) instead."""
        child, url = proc.child, proc.spec.ready
        began = time.monotonic()
        deadline = began + READY_S
        while time.monotonic() < deadline:
            if child.poll() is not None:
                return True
            if url is None and time.monotonic() - began >= ALIVE_S or url is not None and await self._answers(url):
                return False
            await asyncio.sleep(POLL_S)
        return True

    async def _while_running(self, proc: _Proc) -> bool:
        """Watches a ready process until it ends or stops answering for UNRESPONSIVE_S; then True."""
        child, url = proc.child, proc.spec.ready
        last_answer = time.monotonic()
        next_check = last_answer + CHECK_S
        while True:
            if child.poll() is not None:
                return True
            now = time.monotonic()
            if url is not None and now >= next_check:
                next_check = now + CHECK_S
                if await self._answers(url):
                    last_answer = time.monotonic()
                    if proc.state == "unresponsive":
                        proc.state = "ready"
                elif time.monotonic() - last_answer >= UNRESPONSIVE_S:
                    proc.state = "unresponsive"
                    return True
            await asyncio.sleep(POLL_S)


def _answers(url: str) -> bool:
    """Whether the program answers at its ``ready`` address (any answer below 500). The standard library only: the
    module runs in any program's Python that keeps a door's programs, not only in Fire's engine."""
    import urllib.error
    import urllib.request

    try:
        direct = urllib.request.build_opener(urllib.request.ProxyHandler({}))  # this machine: never through a proxy
        with direct.open(urllib.request.Request(url, method="GET"), timeout=3) as response:
            return response.status < 500
    except urllib.error.HTTPError as exc:
        return exc.code < 500
    except (urllib.error.URLError, OSError, ValueError):
        return False


def _code(code: int | None) -> str:
    return "" if code is None else f" (exit {code})"


def run_dir(folder: Path, door: str) -> Path:
    return folder / RUN / door


__all__ = ["DoorProcesses", "Spec", "parse", "run_dir"]
