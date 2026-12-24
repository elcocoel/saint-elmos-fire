"""One real engine with every connected app in it, each made up (strips_app.py): for test_strips.py and its pictures.

    .venv/bin/python apps/fire/tests/e2e/strips_world.py <web-dist> <port>     runs it until Ctrl-C
"""
from __future__ import annotations

import json
import os
import shutil
import signal
import socket
import subprocess
import sys
import tempfile
import time
import urllib.request
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[3]
sys.path[:0] = [str(HERE), str(ROOT / "tools")]
from engine_env import engine_env  # noqa: E402  (its engine never starts the installed Orca)
from strips_app import APPS, declared  # noqa: E402

PYTHON = str(ROOT / ".venv/bin/python")
GRANTS = ["see", "drive", "answer", "settings", "manage", "files", "edit"]
#: An app nobody has made yet, with forty pages: the strips hold for it without a word about it anywhere.
MANY = [{"id": f"page-{number}", "label": f"Page {number}", "icon": "files", "view": "page", "unavailable": f"Nothing on page {number} yet.",
         **({"placement": place} if (place := ("", "right", "settings", "")[number % 4]) else {})} for number in range(1, 40)]
MANY.insert(0, {"id": "sessions", "label": "Sessions", "icon": "folders", "view": "workspace-tree"})


def free_port() -> int:
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        return probe.getsockname()[1]


class World:
    def __init__(self, dist: Path, port: int, *, many: bool = False, entry: list[str] | None = None) -> None:
        # A short folder: a bridge's unix socket path must stay under 104 bytes.
        self.root = Path(tempfile.mkdtemp(prefix="strips-", dir="/tmp"))
        self.fire, state, home = self.root / "f", self.root / "state", self.root / "home"
        for folder in (self.fire / "homes", state, home):
            folder.mkdir(parents=True, mode=0o700)
        (state / "first_run.json").write_text(json.dumps({"need": ["en"], "nice": []}))  # setup was done once
        self.pages = {app: declared(app) for app in APPS} | ({"many": MANY} if many else {})
        for app, pages in self.pages.items():
            name, agent = APPS[app][:2] if app in APPS else ("Many pages", "many")
            self.connect(app, name, agent, pages)
        self.port, self.base = port, f"http://127.0.0.1:{port}"
        self.log = self.root / "engine.log"
        nowhere = self.root / "nowhere"
        env = engine_env({**os.environ, "HOME": str(home), "FIRE_STATE": str(state), "FIRE_DIR": str(self.fire),
                          "FIRE_WEB_DIST": str(dist), "FIRE_NO_OPEN": "1", "FIRE_LIBRARY": "off", "HF_HUB_OFFLINE": "1",
                          "TRANSFORMERS_OFFLINE": "1", "PYTHONDONTWRITEBYTECODE": "1", "FIRE_ORCA_CONNECTED": "0", "FIRE_ACP_TRY": "all",
                          "FIRE_ORCA_RUNTIME": str(nowhere / "orca-runtime.json"), "FIRE_ORCA_APPS": str(nowhere / "Orca.app")}, world=False)
        with open(self.log, "wb") as sink:
            self.engine = subprocess.Popen([PYTHON, *(entry or ["-m", "fire_engine"]), "--door", f"fire={port}", "--no-warm"],
                                           cwd=ROOT / "engine", stdout=sink, stderr=subprocess.STDOUT, env=env, start_new_session=True)

    def connect(self, app: str, name: str, agent: str, pages: list[dict]) -> None:
        folder = self.root / app / "garden"
        folder.mkdir(parents=True)
        file = self.root / app / "pages.json"
        file.write_text(json.dumps(pages))
        entry = {"id": app, "name": name, "agent": agent, "profile": "saint-elmo/1.0", "protocolVersions": ["1.1.0"],
                 "recipe": {"command": [PYTHON, str(HERE / "strips_app.py"), app, name, agent, str(file), str(folder)],
                            "cwd": str(ROOT / "engine"), "log": str(self.root / f"{app}.log"), "env": {"PYTHONPATH": str(ROOT / "engine")}},
                 "check": {"folder": str(folder), "chat": "fixture-check", "model": "fixture-small", "permission": "ask"},
                 "grants": GRANTS, "grantText": "all"}
        with os.fdopen(os.open(self.fire / "homes" / f"{app}.json", os.O_WRONLY | os.O_CREAT, 0o600), "w") as handle:
            json.dump(entry, handle)

    def homes(self) -> list[dict]:
        with urllib.request.urlopen(self.base + "/api/homes", timeout=5) as response:
            return json.loads(response.read())["homes"]

    def wait(self, seconds: float = 90) -> None:
        """Until every app is connected and says its pages."""
        end, missing = time.monotonic() + seconds, set(self.pages)
        while missing:
            if self.engine.poll() is not None or time.monotonic() > end:
                raise RuntimeError(f"not connected: {sorted(missing)}\n" + self.log.read_text()[-3000:])
            try:
                missing = set(self.pages) - {row["id"] for row in self.homes() if row.get("state") == "connected"}
            except OSError:
                pass
            time.sleep(.3)

    def close(self) -> None:
        """The engine, then the bridges it left running, each by its own number."""
        self.engine.send_signal(signal.SIGTERM)
        try:
            self.engine.wait(timeout=20)
        except subprocess.TimeoutExpired:
            self.engine.kill()
            self.engine.wait()
        shutil.rmtree(self.root, ignore_errors=True)


if __name__ == "__main__":
    world = World(Path(sys.argv[1]).resolve(), int(sys.argv[2]))
    try:
        world.wait()
        print(world.base, flush=True)
        world.engine.wait()
    except KeyboardInterrupt:
        pass
    finally:
        world.close()
