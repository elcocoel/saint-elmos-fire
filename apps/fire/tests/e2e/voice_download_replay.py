"""The voice's download from the press to ready, on a machine of its own, to look at as often as you like:

    .venv/bin/python apps/fire/tests/e2e/voice_download_replay.py --port 8961     # http://127.0.0.1:8961/replay

A real engine (voice_download_engine.py) in a scratch folder, with one made-up app (opening_app.py) that has one chat. No
model, no download, no account, no agent. Ctrl-C (or a TERM
to this process) stops it all and removes the folder.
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
sys.path.append(str(ROOT / "tools"))
from engine_env import engine_env  # noqa: E402

PYTHON = str(ROOT / ".venv/bin/python")
APP, NAME = "mango", "Mango"


class World:
    def __init__(self, port: int, *, app: bool = True, setup: bool = False, dist: Path | None = None) -> None:
        self.port = port
        self.root = Path(tempfile.mkdtemp(prefix="voice-", dir="/tmp"))  # short: a bridge's socket path stays under 104 bytes
        self.fire, self.state = self.root / "f", self.root / "state"
        for folder in (self.fire / "homes", self.state, self.root / "home", self.root / APP, self.root / "engine/models"):
            folder.mkdir(parents=True, mode=0o700)
        if app:
            if not setup:
                (self.state / "first_run.json").write_text(json.dumps({"need": ["en"], "nice": []}))  # setup was done
            (self.root / "app.json").write_text(json.dumps({"after": 0, "then": "works"}))
            entry = {"id": APP, "name": NAME, "agent": APP, "profile": "saint-elmo/1.0", "protocolVersions": ["1.1.0"],
                     "recipe": {"command": [PYTHON, str(HERE / "opening_app.py"), APP, NAME, str(self.root / "app.json"), str(self.root / APP)],
                                "cwd": str(ROOT / "engine"), "log": str(self.root / "app.log"), "env": {"PYTHONPATH": str(ROOT / "engine")}},
                     "check": {"folder": str(self.root / APP), "chat": "fixture-check", "model": "fixture-small", "permission": "ask"},
                     "grants": ["see", "drive", "answer", "settings", "manage", "files", "edit"], "grantText": "all"}
            path = self.fire / "homes" / f"{APP}.json"
            path.touch(mode=0o600)
            path.write_text(json.dumps(entry))
        nowhere = self.root / "nowhere"
        env = engine_env({**os.environ, "HOME": str(self.root / "home"), "FIRE_STATE": str(self.state), "FIRE_DIR": str(self.fire),
                          "FIRE_MODELS": str(self.root / "engine/models"), "HF_HOME": str(self.root / "hf"),
                          "FIRE_WEB_DIST": str(dist or ROOT / "apps/fire/dist"), "FIRE_NO_OPEN": "1", "FIRE_LIBRARY": "off",
                          "HF_HUB_OFFLINE": "1", "TRANSFORMERS_OFFLINE": "1", "FIRE_EDITION": "alpha", "FIRE_BOXES_ADOPT": "0",
                          "FIRE_ORCA_RUNTIME": str(nowhere / "orca-runtime.json"), "FIRE_ORCA_APPS": str(nowhere / "Orca.app")}, world=False)
        self.log = self.root / "engine.log"
        with open(self.log, "wb") as sink:
            self.engine = subprocess.Popen([PYTHON, str(HERE / "voice_download_engine.py"), "--door", f"fire={port}", "--no-warm"],
                                           cwd=ROOT / "engine", stdout=sink, stderr=subprocess.STDOUT, env=env, start_new_session=True)

    def up(self, seconds: float = 60) -> "World":
        deadline = time.monotonic() + seconds
        while time.monotonic() < deadline and self.engine.poll() is None:
            try:
                urllib.request.urlopen(f"http://127.0.0.1:{self.port}/api/health", timeout=2).close()
                return self
            except OSError:
                time.sleep(0.2)
        raise RuntimeError(f"the engine did not come up:\n{self.log.read_text()[-3000:]}")

    def _apps(self) -> list[int]:
        listed = subprocess.run(["ps", "-axo", "pid=,command="], capture_output=True, text=True).stdout.splitlines()
        return [int(line.split()[0]) for line in listed if "opening_app.py" in line and str(self.root) in line]

    def close(self) -> None:
        """The engine, then this world's app, each by its own number."""
        for sig in (signal.SIGTERM, signal.SIGKILL):
            if self.engine.poll() is None:
                os.killpg(self.engine.pid, sig)
                try:
                    self.engine.wait(10)
                except subprocess.TimeoutExpired:
                    continue
        for pid in self._apps():
            os.kill(pid, signal.SIGTERM)
        shutil.rmtree(self.root, ignore_errors=True)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--port", type=int, default=8961)
    parser.add_argument("--setup", action="store_true", help="start at setup, so the press is setup's own")
    parser.add_argument("--dist", type=Path, help="a built page to serve (this checkout's by default)")
    args = parser.parse_args()
    world = World(args.port, setup=args.setup, dist=args.dist)
    # Only now: the engine would start with these signals blocked too, and never hear its own TERM.
    signal.pthread_sigmask(signal.SIG_BLOCK, {signal.SIGINT, signal.SIGTERM})
    try:
        world.up()
        print(f"http://127.0.0.1:{args.port}/replay", flush=True)
        signal.sigwait({signal.SIGINT, signal.SIGTERM})
        return 0
    finally:
        world.close()


if __name__ == "__main__":
    sys.exit(main())
