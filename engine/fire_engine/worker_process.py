"""Platform-specific worker lifetime and timed text-pipe reads."""
import os
import queue
import subprocess
import threading


def process_groups():
    """Whether a child here can lead its own session and be signalled as a group (POSIX). On Windows the shell's job ends
    Fire's whole tree, and taskkill ends one."""
    return os.name != "nt"


def group_and_start(pid):
    """``{"pgid", "started"}`` of a live process read from the system, or None when it couldn't be read. Linux: /proc,
    the start in clock ticks since boot. The Mac: ``ps``, the start to the second (in UTC). Windows, which ends a process
    with its tree: the pid itself, and the system's own start time."""
    import sys
    if os.name == "nt":
        import psutil
        try:
            return {"pgid": pid, "started": str(psutil.Process(pid).create_time())}
        except psutil.Error:
            return None
    if sys.platform.startswith("linux"):
        try:
            return _linux_stat(pid)
        except (ValueError, IndexError):
            return None
    import re
    try:
        out = subprocess.run(["ps", "-o", "pgid=", "-o", "lstart=", "-p", str(pid)], capture_output=True,
                             text=True, timeout=5, env={**os.environ, "LC_ALL": "C", "TZ": "UTC"}).stdout.strip()
        read = re.match(r"^(\d+)\s+(.+)$", out)
        return {"pgid": int(read.group(1)), "started": " ".join(read.group(2).split())} if read else None
    except (OSError, subprocess.SubprocessError):
        return None


def leads_own_group(pid):
    """Whether a live process leads its own process group, as a child started in its own session does: the check left
    when the system won't say when a process started (``ps`` refused, as in a sandbox). Windows has no groups: False."""
    if os.name == "nt":
        return False
    try:
        return os.getpgid(pid) == pid
    except (ProcessLookupError, PermissionError):
        return False


def _linux_stat(pid):
    """Group and start time from /proc/<pid>/stat: the start is in clock ticks since boot (field 22), which no clock
    step or suspend moves, unlike ``ps lstart``."""
    from pathlib import Path
    try:
        text = Path(f"/proc/{pid}/stat").read_text()
    except OSError:
        return None
    fields = text[text.rindex(")") + 2:].split()  # after "pid (comm) ": state is field 3, so field N is fields[N - 3]
    return {"pgid": int(fields[2]), "started": f"ticks {fields[19]}"}


def signal_group(pid, *, force=False):
    """Ask the group ``pid`` leads to stop, or end it at once (``force``). Windows ends its tree either way."""
    import signal
    if os.name == "nt":
        subprocess.run(["taskkill.exe", "/F", "/T", "/PID", str(pid)], stdin=subprocess.DEVNULL,
                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=10,
                       creationflags=subprocess.CREATE_NO_WINDOW)
    else:
        os.killpg(pid, signal.SIGKILL if force else signal.SIGTERM)


async def stop_group(proc, exited):
    """End a child that leads its own group: POSIX sends the group TERM, then KILL after 3 s; Windows ends its tree with
    taskkill. ``exited(alive, seconds)`` waits until ``alive()`` is false or the time is up, and says which."""
    import asyncio
    import contextlib
    import signal
    if os.name == "nt":
        killer = await asyncio.create_subprocess_exec("taskkill.exe", "/F", "/T", "/PID", str(proc.pid),
                                                     stdout=asyncio.subprocess.DEVNULL, stderr=asyncio.subprocess.DEVNULL)
        await killer.wait()
        await exited(lambda: proc.poll() is None, 10)
        return
    with contextlib.suppress(ProcessLookupError):
        os.killpg(proc.pid, signal.SIGTERM)
    if not await exited(lambda: proc.poll() is None, 3):
        with contextlib.suppress(ProcessLookupError):
            os.killpg(proc.pid, signal.SIGKILL)
        await exited(lambda: proc.poll() is None, 5)


def group_options(*, session=False):
    if os.name == "nt":
        return {"creationflags": subprocess.CREATE_NO_WINDOW}
    return {"start_new_session": True} if session else {"process_group": 0}


def kill_tree(proc):
    if proc.poll() is not None:
        return
    if os.name == "nt":
        subprocess.run(["taskkill.exe", "/PID", str(proc.pid), "/T", "/F"], stdin=subprocess.DEVNULL,
                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=10,
                       creationflags=subprocess.CREATE_NO_WINDOW)
    else:
        import signal
        os.killpg(proc.pid, signal.SIGKILL)


def kill_session(proc):
    """End a child started with ``group_options(session=True)`` and everything it started, workers in groups of their own
    included (``kill_tree`` ends its own group alone on POSIX)."""
    if os.name == "nt":
        kill_tree(proc)
        return
    import contextlib
    import signal
    for _ in range(5):  # again while something of it was still starting
        with contextlib.suppress(OSError):  # it is going already
            kill_tree(proc)
        left = [pid for pid in _pids() if pid != proc.pid and _session(pid) == proc.pid]
        if not left:
            return
        for pid in left:
            with contextlib.suppress(ProcessLookupError, PermissionError):
                os.kill(pid, signal.SIGKILL)


def _pids():
    if os.path.isdir("/proc/self"):
        return [int(name) for name in os.listdir("/proc") if name.isdigit()]
    out = subprocess.run(["ps", "-axo", "pid="], capture_output=True, text=True, timeout=5).stdout
    return [int(pid) for pid in out.split()]


def _session(pid):
    try:
        return os.getsid(pid)
    except (ProcessLookupError, PermissionError):
        return None


def readline(process, timeout, name):
    """One line from a worker's stdout within ``timeout`` seconds: TimeoutError when none comes, RuntimeError when the
    worker ended. ``name`` says which worker. POSIX waits on the pipe; a Windows pipe can't be waited on, so a reader
    thread hands its lines over (windows_readline)."""
    if os.name == "nt":
        return windows_readline(process, timeout)
    import select
    readable, _, _ = select.select([process.stdout], [], [], timeout)
    if not readable:
        raise TimeoutError(f"{name} timed out")
    line = process.stdout.readline()
    if not line:
        raise RuntimeError(f"{name} exited unexpectedly ({process.poll()})")
    return line


def windows_readline(process, timeout):
    """Use one reader per child so a timed-out consumer never leaves competing reads."""
    if not hasattr(process, "_response_lines"):
        lines = queue.Queue()
        process._response_lines = lines

        def read():
            try:
                for line in process.stdout:
                    lines.put(line)
            finally:
                lines.put(None)
        threading.Thread(target=read, daemon=True).start()
    try:
        line = process._response_lines.get(timeout=timeout)
    except queue.Empty:
        raise TimeoutError("Voice worker timed out") from None
    if line is None:
        raise RuntimeError(f"Voice worker exited ({process.poll()})")
    return line


#: A setup command's Windows tree stop gets this long (taskkill /T).
TREE_STOP_S = 10.0
#: After a kill, wait() can still hang: asyncio releases it only once every pipe closes, and a child that inherited them
#: may outlive the kill. Waiting gives up after this long.
KILLED_WAIT_S = 5.0
#: What a maker's script gets to tidy up after itself before it is killed.
TERM_WAIT_S = 3.0


async def settle(proc):
    import asyncio
    import contextlib
    with contextlib.suppress(TimeoutError):
        await asyncio.wait_for(proc.wait(), KILLED_WAIT_S)


async def stop_windows_tree(pid):
    """End a running setup command with everything under it (a PowerShell or npm wrapper's installer): taskkill's tree,
    headless, at most TREE_STOP_S. The caller still holds the root's handle, so Windows can't reuse its PID meanwhile."""
    import asyncio
    import contextlib
    killer = await asyncio.create_subprocess_exec("taskkill.exe", "/F", "/T", "/PID", str(pid),
                                                  stdin=asyncio.subprocess.DEVNULL, stdout=asyncio.subprocess.DEVNULL,
                                                  stderr=asyncio.subprocess.DEVNULL,
                                                  creationflags=subprocess.CREATE_NO_WINDOW)
    try:
        await asyncio.wait_for(killer.wait(), TREE_STOP_S)
    finally:
        if killer.returncode is None:
            with contextlib.suppress(OSError):
                killer.kill()
            await settle(killer)


async def end_command(proc, *, detached, finished):
    """After a setup command (asyncio's process), end what it left running. Windows: a command still running is ended
    with its tree; cleanup that fails or runs long falls back to the direct kill. POSIX: a command that didn't finish is
    killed, a detached one with its whole session's group (a vendor script's download, npm), even when its root has
    gone, after TERM and up to TERM_WAIT_S for the script to remove what it had half downloaded. Either way a child that kept the pipes holds wait() open at most KILLED_WAIT_S. Never replaces the command's
    own TimeoutError or CancelledError."""
    import asyncio
    import contextlib
    import signal
    if not process_groups():
        if proc.returncode is None:
            try:
                with contextlib.suppress(OSError, TimeoutError):
                    await stop_windows_tree(proc.pid)
            finally:
                if proc.returncode is None:
                    with contextlib.suppress(OSError):
                        proc.kill()
                await settle(proc)
    elif not finished:
        with contextlib.suppress(ProcessLookupError, PermissionError):
            if detached:
                if proc.returncode is None:
                    os.killpg(proc.pid, signal.SIGTERM)
                    with contextlib.suppress(TimeoutError):
                        await asyncio.wait_for(proc.wait(), TERM_WAIT_S)
                os.killpg(proc.pid, signal.SIGKILL)
            elif proc.returncode is None:
                proc.kill()
        await settle(proc)
