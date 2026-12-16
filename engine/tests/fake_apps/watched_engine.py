"""An engine that says what it does to the world: ``python watched_engine.py <log> <engine folder> [engine arguments]``.

Every program it starts and every connection it opens is a line in the log. A connection off this machine is refused,
and so is any program outside the scratch folder, the system's own folders and this Python. No real agent app, no real
Orca and no download can run from here. Apps are looked for in the scratch home's Applications folder only: the bridges
this engine starts aren't watched, so they must never be handed a real app's program."""

import json
import os
import shutil
import sys
import threading
import time

log, engine = sys.argv[1], sys.argv[2]
scratch = os.path.realpath(os.environ["HOME"])
ALLOWED = tuple(os.path.realpath(p) + os.sep for p in (scratch, "/bin", "/usr/bin", "/usr/sbin", "/sbin", sys.prefix, sys.base_prefix))
REFUSED = {"open", "osascript"}
guard = threading.local()


def say(what, value, refused):
    if getattr(guard, "on", False):
        return
    guard.on = True
    try:
        with open(log, "a") as out:
            out.write(json.dumps({"at": round(time.time(), 2), "what": what, "value": value, "refused": refused}) + "\n")
    finally:
        guard.on = False


def hook(event, args):
    if event == "subprocess.Popen":
        argv = [str(a) for a in args[1]] if isinstance(args[1], (list, tuple)) else [str(args[1])]
        program = str(args[0] or argv[0])
        found = os.path.realpath(shutil.which(program) or program)
        wrong = (not found.startswith(ALLOWED) and os.path.realpath(sys.executable) != found) or os.path.basename(found) in REFUSED
        say("program", [found, *argv[1:]], wrong)
        if wrong:
            raise PermissionError("not from a watched engine: " + found)
    elif event == "socket.connect" and not isinstance(args[1], (str, bytes)):
        host = str(args[1][0])
        wrong = host not in ("127.0.0.1", "localhost", "::1")
        say("connect", list(map(str, args[1][:2])), wrong)
        if wrong:
            raise PermissionError("not from a watched engine: " + host)
    elif event == "socket.connect":
        say("connect", os.fsdecode(args[1]), False)
    elif event == "socket.getaddrinfo" and str(args[0]) not in ("127.0.0.1", "localhost", "::1", "None", ""):
        say("connect", [str(args[0]), str(args[1])], True)
        if os.environ.get("WATCHED_SLOW") and threading.current_thread() is not threading.main_thread():
            time.sleep(float(os.environ["WATCHED_SLOW"]))  # a download that is under way, and stays so
        raise PermissionError("not from a watched engine: " + str(args[0]))


sys.addaudithook(hook)
sys.modules["uvloop"] = None  # it starts programs without an audit event, so nothing here would see or refuse them
sys.path.insert(0, engine)
os.chdir(engine)
sys.argv = ["fire_engine", *sys.argv[3:]]
from pathlib import Path  # noqa: E402

from fire_engine import connections  # noqa: E402
from fire_engine.__main__ import main  # noqa: E402

connections.APP_DIRS = (Path(scratch) / "Applications",)

raise SystemExit(main())
