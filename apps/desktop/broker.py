"""Own the account listener for the shell lifetime, including restarts and payload switches."""
import base64
import errno
import json
import os
import signal
import socket
import subprocess
import sys
import threading
import time
from pathlib import Path


#: What the person reads when Fire's own place on this machine is taken (AccountPort.swift says the same).
BUSY = "Another program blocks Fire. Restart this computer"
NO_PLACE = "Restart this computer"


class Taken(RuntimeError):
    """The saved port can't be had; its words are the person's."""


def bind(number, wait):
    """The listener on ``number``. A taken port is tried again for ``wait`` seconds."""
    until = time.monotonic() + wait
    while True:
        sock = socket.socket()
        try:
            if os.name == "nt":
                sock.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
            else:
                sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            sock.bind(("127.0.0.1", number))
            sock.listen(128)
            return sock
        except OSError as error:
            sock.close()
            if error.errno not in (errno.EADDRINUSE, 10048, 10013) or time.monotonic() >= until:
                raise
        time.sleep(0.1)


def reserve(data, uid, wait=6):
    """The account's listener. Its saved port may still be held by the engine of a Fire that was just forced to quit,
    which stops within five seconds (fire_engine/__main__.py, ``watch_parent``): waited for, ``wait`` seconds."""
    data.mkdir(parents=True, exist_ok=True, mode=0o700)
    path = data / "port"
    try:
        raw = path.read_bytes()
    except FileNotFoundError:
        raw = None
    first = 18848 + (uid - 501 if 501 <= uid <= 600 else 0)
    if raw is not None:
        # A damaged file (a full disk, a power cut) names no port: chosen again, as at the first launch.
        number = int(raw) if raw.strip().isdigit() else 0
        if not 18848 <= number <= 18999 or raw not in (str(number).encode(), f"{number}\n".encode()):
            raw = None
    if raw is not None:
        numbers = [number]
    else:
        numbers = range(first, 19000)
    for number in numbers:
        try:
            sock = bind(number, 0 if raw is None else wait)
        except OSError as error:
            if error.errno not in (errno.EADDRINUSE, 10048, 10013):
                raise
            if raw is not None:
                raise Taken(BUSY) from error
            continue
        if raw is None:
            try:
                temp = path.with_suffix(".new")
                temp.write_bytes(f"{number}\n".encode())
                temp.replace(path)
            except OSError:
                sock.close()
                raise
        return sock
    raise Taken(NO_PLACE)


def own_windows_job():
    """Assign ourselves before starting any child. Closing the last handle reaps the tree."""
    import ctypes
    from ctypes import wintypes as w
    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    class Limits(ctypes.Structure):
        _fields_ = [("process_time", ctypes.c_int64), ("job_time", ctypes.c_int64), ("flags", w.DWORD),
                    ("min_ws", ctypes.c_size_t), ("max_ws", ctypes.c_size_t), ("active", w.DWORD),
                    ("affinity", ctypes.c_size_t), ("priority", w.DWORD), ("scheduling", w.DWORD)]
    class Extended(ctypes.Structure):
        _fields_ = [("basic", Limits), ("io", ctypes.c_uint64 * 6), ("memory", ctypes.c_size_t * 4)]
    kernel.CreateJobObjectW.restype = w.HANDLE
    kernel.SetInformationJobObject.argtypes = [w.HANDLE, ctypes.c_int, w.LPVOID, w.DWORD]
    kernel.GetCurrentProcess.restype = w.HANDLE
    kernel.AssignProcessToJobObject.argtypes = [w.HANDLE, w.HANDLE]
    job = kernel.CreateJobObjectW(None, None)
    limits = Extended()
    limits.basic.flags = 0x2000  # JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
    if not job or not kernel.SetInformationJobObject(job, 9, ctypes.byref(limits), ctypes.sizeof(limits)):
        raise ctypes.WinError(ctypes.get_last_error())
    if not kernel.AssignProcessToJobObject(job, kernel.GetCurrentProcess()):
        raise ctypes.WinError(ctypes.get_last_error())


def emit(**fields):
    print(json.dumps(fields), flush=True)


def main():
    if os.name == "nt":
        own_windows_job()
    data = Path(os.environ["FIRE_DIR"])
    listener = reserve(data, os.getuid() if hasattr(os, "getuid") else 0)
    port = listener.getsockname()[1]
    emit(port=port)
    active = None

    def stop():
        if active is None or active.poll() is not None:
            return
        if os.name == "nt":
            subprocess.run(["taskkill.exe", "/F", "/T", "/PID", str(active.pid)], capture_output=True, timeout=10)
        else:
            os.killpg(active.pid, signal.SIGTERM)
        try:
            active.wait(6)
        except subprocess.TimeoutExpired:
            if os.name == "nt":
                active.kill()
            else:
                os.killpg(active.pid, signal.SIGKILL)
            active.wait()

    def monitor(child, generation):
        waiting_for_socket = os.name == "nt"
        pid = child.pid
        for line in child.stdout:
            if waiting_for_socket and line.startswith("socket-pid: "):
                pid = int(line.removeprefix("socket-pid: "))
                child.stdin.write(base64.b64encode(listener.share(pid)).decode() + "\n")
                child.stdin.flush()
                waiting_for_socket = False
            elif line.startswith("foreground: "):
                # Only the engine that owns our socket. No process id or launch target from the request.
                emit(foreground=line[12:].strip(), engine=pid, generation=generation)
                continue
            elif line.startswith("progress: "):
                emit(progress=line[10:].strip()[:256], generation=generation)
            elif line.startswith("stopped: "):
                emit(stopped=line[9:].strip()[:256], generation=generation)
            print(line, end="", file=sys.stderr, flush=True)
        emit(exit=child.wait(), generation=generation)

    try:
        for line in sys.stdin:
            message = json.loads(line)
            stop()
            if message.get("stop"):
                continue
            engine = Path(message["payload"]) / "engine"
            env = {**os.environ, "FIRE_PORT": str(port), "FIRE_INHERITED_SOCKET": "1",
                   "FIRE_PAYLOAD_VERSION": message["version"], "FIRE_PARENT_PID": str(os.getpid())}
            active = subprocess.Popen([sys.executable, "-u", "-m", "fire_engine.desktop_start"], cwd=engine, env=env,
                                      stdin=subprocess.PIPE if os.name == "nt" else listener,
                                      stdout=subprocess.PIPE, text=True, encoding="utf-8", errors="replace",
                                      start_new_session=os.name != "nt")
            threading.Thread(target=monitor, args=(active, message["generation"]), daemon=True).start()
    finally:
        stop()
        listener.close()


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        emit(error=f"{type(error).__name__}: {error}", **({"said": str(error)} if isinstance(error, Taken) else {}))
        raise
