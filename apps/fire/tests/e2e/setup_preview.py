"""Setup on a few machines, each on its own local address, for a person to judge (nothing opens on the screen):

    .venv/bin/python apps/fire/tests/e2e/setup_preview.py            # alpha: 8931 (16 GB M4), 8932 (8 GB M1), 8933 (nothing answers yet)
    .venv/bin/python apps/fire/tests/e2e/setup_preview.py --machines two,sign-in,none   # the plain page's states, one machine each
    .venv/bin/python apps/fire/tests/e2e/setup_preview.py --port 8941 --engine-root <checkout>/engine --web-dist <checkout>/apps/fire/dist

Each machine is a real engine (setup_preview_engine.py) in a scratch folder of its own (state, home, Fire folder, no
Orca). The first two have every app Fire offers in mixed states (a few connected, some on the machine but signed out);
the third has two apps on the machine, both signed out, and the rest to download.
Open ``http://127.0.0.1:<port>/?first-run``. A sign-in pressed there lands a few seconds later, as if finished in the
app. Ctrl-C stops them and removes the scratch folders.
"""

from __future__ import annotations

import argparse
import json
import os
import shutil
import signal
import subprocess
import sys
import tempfile
import time
import urllib.request
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[3]

#: The apps Fire can also get, on a machine without them (the engine keeps those it really offers here).
MISSING = [("cursor", "missing"), ("opencode", "missing"), ("orca", "missing")]

MACHINES = {
    "m4": {"mac": {"chip": "Apple M4", "memoryGb": 16, "languages": ["en-US", "pt-PT"]},
           "apps": [("codex", "connected"), ("orca", "connected"), ("opencode", "connected"),
                    ("claude-code", "signed-out"), ("cursor", "signed-out"), ("hermes", "signed-out")]},
    "m1": {"mac": {"chip": "Apple M1", "memoryGb": 8, "languages": ["en-US", "pt-PT"]},
           "apps": [("orca", "connected"), ("hermes", "connected"),
                    ("claude-code", "signed-out"), ("codex", "signed-out"),
                    ("cursor", "missing"), ("opencode", "missing")]},
    # Nothing answers yet: two apps on the machine, both signed out; the rest offered with their download.
    "new": {"mac": {"chip": "Apple M4", "memoryGb": 16, "languages": ["en-US", "pt-PT"]},
            "apps": [("claude-code", "signed-out"), ("codex", "signed-out"), ("cursor", "missing"), ("opencode", "missing"),
                     ("orca", "missing")]},
    # The plain page's states: two apps found and nothing known about them yet, one whose sign-in is waiting, every app Fire
    # offers in mixed states, none.
    "two": {"mac": {"chip": "Apple M4", "memoryGb": 16, "languages": ["en-US"]},
            "apps": [("claude-code", "signed-in"), ("codex", "signed-in"), *MISSING]},
    "sign-in": {"mac": {"chip": "Apple M4", "memoryGb": 16, "languages": ["en-US"]},
                "apps": [("claude-code", "signed-out"), ("codex", "missing"), *MISSING]},
    "many": {"mac": {"chip": "Apple M4", "memoryGb": 16, "languages": ["en-US"]},
             "apps": [("claude-code", "signed-in"), ("codex", "signed-in"), ("opencode", "connected"),
                      ("hermes", "signed-out"), ("orca", "signed-in"), ("cursor", "signed-out")]},
    # The language add-on ticks itself: Danish is the computer's second language.
    "danish": {"mac": {"chip": "Apple M4", "memoryGb": 16, "languages": ["en-GB", "da-DK"]},
               "apps": [("claude-code", "signed-in"), ("codex", "signed-in"), *MISSING]},
    "none": {"mac": {"chip": "Apple M4", "memoryGb": 16, "languages": ["en-US"]}, "apps": [("claude-code", "missing"), ("codex", "missing"), *MISSING]},
}


FOLDERS: list[Path] = []


def _up(port: int) -> bool:
    try:
        with urllib.request.urlopen(f"http://127.0.0.1:{port}/api/health", timeout=2):
            return True
    except Exception:
        return False


def start(name: str, port: int, engine_root: Path, web_dist: Path, edition: str | None, scratch: Path,
          themes: Path | None = None) -> subprocess.Popen:
    machine = MACHINES[name]
    root = scratch / name
    for sub in ("state", "home"):
        (root / sub).mkdir(parents=True, exist_ok=True)
    folder = Path(tempfile.mkdtemp(prefix=f"fire-setup-{name}-", dir="/tmp"))  # short: bridge sockets stay under 104 bytes
    FOLDERS.append(folder)
    if themes is not None:  # made themes to look at, in the scratch folder alone
        shutil.copytree(themes, folder / "themes", ignore=lambda _at, names: [n for n in names if not n.endswith(".json")])
    nowhere = root / "no-orca"
    env = {**os.environ, "HOME": str(root / "home"), "HF_HUB_OFFLINE": "1", "TRANSFORMERS_OFFLINE": "1",
           "FIRE_STATE": str(root / "state"), "FIRE_NO_OPEN": "1", "FIRE_WEB_DIST": str(web_dist), "FIRE_DIR": str(folder),
           "FIRE_ORCA_RUNTIME": str(nowhere / "orca-runtime.json"), "FIRE_ORCA_APPS": str(nowhere / "Orca.app"),
           "FIRE_TEST_MAC": json.dumps(machine["mac"]),
           "FIRE_TEST_APPS": json.dumps([{"id": key, "state": state} for key, state in machine["apps"]]),
           "FIRE_BOXES_ADOPT": "0", "FIRE_ENGINE_ROOT": str(engine_root),
           "FIRE_MODELS": str(root / "no-models")}
    for key in ("FIRE_PORT", "FIRE_ALLOWED_CHATS", "FIRE_LIBRARY", "FIRE_EDITION"):
        env.pop(key, None)
    if edition:
        env["FIRE_EDITION"] = edition
    log = open(root / "engine.log", "wb")
    return subprocess.Popen([str(ROOT / ".venv/bin/python"), str(HERE / "setup_preview_engine.py"), "--door", f"fire={port}",
                             "--no-warm"], cwd=engine_root, stdout=log, stderr=subprocess.STDOUT, env=env,
                            start_new_session=True)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--port", type=int, default=8931, help="the first machine's port; the others take the next ones")
    parser.add_argument("--engine-root", type=Path, default=ROOT / "engine")
    parser.add_argument("--web-dist", type=Path, default=ROOT / "apps/fire/dist")
    parser.add_argument("--edition", default="alpha", help="alpha or dev; 'none' for an engine from before editions")
    parser.add_argument("--machines", default="m4,m1,new")
    parser.add_argument("--themes", type=Path, help="a folder of made themes (THEMES.md's shape) to show beside the shipped ones")
    args = parser.parse_args()
    scratch = Path(tempfile.mkdtemp(prefix="fire-setup-preview-"))
    procs = []
    try:
        for i, name in enumerate(args.machines.split(",")):
            procs.append((name, args.port + i, start(name, args.port + i, args.engine_root.resolve(), args.web_dist.resolve(),
                                                    None if args.edition == "none" else args.edition, scratch, args.themes)))
        deadline = time.monotonic() + 90
        for name, port, proc in procs:
            while not _up(port):
                if proc.poll() is not None or time.monotonic() > deadline:
                    print(f"{name} did not come up; see {scratch / name / 'engine.log'}", file=sys.stderr)
                    return 1
                time.sleep(0.3)
            mac = MACHINES[name]["mac"]
            print(f"{mac['memoryGb']} GB {mac['chip']}: http://127.0.0.1:{port}/?first-run", flush=True)
        signal.pthread_sigmask(signal.SIG_BLOCK, {signal.SIGINT, signal.SIGTERM})
        signal.sigwait({signal.SIGINT, signal.SIGTERM})
        return 0
    finally:
        for _name, _port, proc in procs:
            try:
                os.killpg(proc.pid, signal.SIGTERM)
                proc.wait(timeout=15)
            except (ProcessLookupError, PermissionError, subprocess.TimeoutExpired):  # PermissionError: macOS's answer for one that has ended
                try:
                    os.killpg(proc.pid, signal.SIGKILL)
                except (ProcessLookupError, PermissionError):
                    pass
        for folder in [scratch, *FOLDERS]:
            shutil.rmtree(folder, ignore_errors=True)


if __name__ == "__main__":
    sys.exit(main())
