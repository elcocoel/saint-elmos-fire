"""Fire opens on its splash until it works: the whole start, with made-up apps and a stand-in shell.

A world is a scratch Fire folder with the apps ``mango`` and ``papaya`` (opening_app.py: the kit's fixture home under
another name) and, where a test says so, a made-up Orca (opening_orca.py). Its first launch connects them and leaves one
chat on screen. Each test then launches that world again, with the apps coming up as the test says, under
``opening_shell.mjs``: the real splash page over the real window, asking the engine and the page what the Mac's, the
Windows and the Linux shell ask.

No agent, no tokens, no Orca, no voice and no sound. OPENING_PORT (default 8934) is this suite's own port; OPENING_FILM
(a folder) also keeps every launch's frames there, with ffmpeg's list of them (ffmpeg -f concat -i <launch>/frames.txt).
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
from pathlib import Path

import pytest

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[3]
sys.path.append(str(ROOT / "tools"))
from engine_env import engine_env  # noqa: E402  (its engine never starts the installed Orca)

PYTHON = str(ROOT / ".venv/bin/python")
PORT = int(os.environ.get("OPENING_PORT", "8934"))
DIST = Path(os.environ.get("FIRE_WEB_DIST") or ROOT / "apps/fire/dist")
FILM = os.environ.get("OPENING_FILM")
NAMES = {"mango": "Mango", "papaya": "Papaya"}
GRANTS = ["see", "drive", "answer", "settings", "manage", "files", "edit"]
NOW = {"after": 0, "then": "works"}
FIXTURE = {"title": "An older chat", "words": "Old answer 4"}
ORCA = {"title": "Plan the herb garden", "words": "Two beds are ready."}


class World:
    def __init__(self, apps=(), orca: bool = False) -> None:
        # A short folder: a bridge's unix socket path must stay under 104 bytes.
        self.root = Path(tempfile.mkdtemp(prefix="opening-", dir="/tmp"))
        self.fire, self.state, self.home = self.root / "f", self.root / "state", self.root / "home"
        for folder in (self.fire / "homes", self.state, self.home):
            folder.mkdir(parents=True, mode=0o700)
        self.apps, self.orca, self.launches, self.engine = list(apps), orca, 0, None
        for app in self.apps:
            self._entry(app)
        if self.apps:  # setup was done once, so it doesn't open by itself
            (self.state / "first_run.json").write_text(json.dumps({"need": ["en"], "nice": []}))

    def _entry(self, app: str) -> None:
        folder = self.root / app
        folder.mkdir()
        command = [PYTHON, str(HERE / "opening_app.py"), app, NAMES[app], str(self.root / f"{app}.json"), str(folder)]
        entry = {"id": app, "name": NAMES[app], "agent": app, "profile": "saint-elmo/1.0", "protocolVersions": ["1.1.0"],
                 "recipe": {"command": command, "cwd": str(ROOT / "engine"), "log": str(self.root / f"{app}.log"),
                            "env": {"PYTHONPATH": str(ROOT / "engine")}},
                 "check": {"folder": str(folder), "chat": "fixture-check", "model": "fixture-small", "permission": "ask"},
                 "grants": GRANTS, "grantText": "all"}
        fd = os.open(self.fire / "homes" / f"{app}.json", os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with os.fdopen(fd, "w") as handle:
            json.dump(entry, handle)

    def start(self, secret: str, orca: str = "closed", **apps) -> Path:
        with socket.socket() as probe:
            if probe.connect_ex(("127.0.0.1", PORT)) == 0:
                pytest.fail(f"port {PORT} is busy")
        for app in self.apps:
            (self.root / f"{app}.json").write_text(json.dumps({**NOW, **apps.get(app, {})}))
        self.launches += 1
        log = self.root / f"engine-{self.launches}.log"
        nowhere = self.root / "nowhere"
        env = engine_env({**os.environ, "HOME": str(self.home), "FIRE_STATE": str(self.state), "FIRE_DIR": str(self.fire),
                          "FIRE_WEB_DIST": str(DIST), "FIRE_NO_OPEN": "1", "FIRE_LIBRARY": "off", "HF_HUB_OFFLINE": "1",
                          "TRANSFORMERS_OFFLINE": "1", "PYTHONDONTWRITEBYTECODE": "1", "FIRE_SESSION_SECRET": secret,
                          "FIRE_ORCA_RUNTIME": str(nowhere / "orca-runtime.json"), "FIRE_ORCA_APPS": str(nowhere / "Orca.app"),
                          "OPENING_ORCA": orca}, world=False)
        entry = [str(HERE / "opening_orca.py")] if self.orca else ["-m", "fire_engine"]
        with open(log, "wb") as sink:
            self.engine = subprocess.Popen([PYTHON, *entry, "--door", f"fire={PORT}", "--no-warm"], cwd=ROOT / "engine",
                                           stdout=sink, stderr=subprocess.STDOUT, env=env, start_new_session=True)
        return log

    def stop(self) -> None:
        """The engine, then this world's bridges (they outlive an engine by design), each by its own number."""
        if self.engine is not None:
            for sig in (signal.SIGTERM, signal.SIGKILL):
                if self.engine.poll() is None:
                    os.killpg(self.engine.pid, sig)
                    try:
                        self.engine.wait(15)
                    except subprocess.TimeoutExpired:
                        continue
        self.engine = None
        for pid in self.bridges():
            os.kill(pid, signal.SIGTERM)
        deadline = time.monotonic() + 10
        while self.bridges() and time.monotonic() < deadline:
            time.sleep(0.1)
        for pid in self.bridges():
            os.kill(pid, signal.SIGKILL)

    def bridges(self, app: str = "") -> list[int]:
        listed = subprocess.run(["ps", "-axo", "pid=,command="], capture_output=True, text=True).stdout.splitlines()
        return [int(line.split()[0]) for line in listed if f"opening_app.py {app}" in line and str(self.root) in line]

    def shell(self, log: Path, secret: str, *, shell: str = "mac", stay: float = 0, set_up=None, browser=True) -> Shell:
        kept = self.root / "browser.json"
        return Shell({"port": PORT, "secret": secret, "log": str(log), "shell": shell, "stay": int(stay * 1000), "setUp": set_up,
                      "keep": str(kept), "browser": str(kept) if browser and kept.exists() else None, "film": str(Path(FILM) / f"{self.root.name}-{self.launches}") if FILM else None})

    def first(self, on_screen: str) -> None:
        """The launch before: everything answers at once, and the person leaves one chat on screen."""
        chat = ORCA if on_screen == "orca" else FIXTURE
        steps = [{"rail": on_screen}, {"chat": chat["title"], "words": chat["words"]}]
        log = self.start("first", orca="0")
        self.shell(log, "first", set_up=steps).end()
        self.stop()
        record = json.loads((self.state / "continuity.json").read_text())
        assert record["record"]["focused"]["app"] == on_screen, record

    def launch(self, *, shell: str = "mac", stay: float = 0, orca: str = "closed", **apps) -> tuple[dict, dict]:
        secret = f"launch-{self.launches}"
        log = self.start(secret, orca, **apps)
        try:
            seen = self.shell(log, secret, shell=shell, stay=stay)
            return seen.opened(), seen.end()
        finally:
            self.stop()

    def close(self) -> None:
        self.stop()
        shutil.rmtree(self.root, ignore_errors=True)


class Shell:
    def __init__(self, ask: dict) -> None:
        self.proc = subprocess.Popen(["node", str(HERE / "opening_shell.mjs"), json.dumps(ask)], stdout=subprocess.PIPE, text=True)
        self._opened = None

    def _line(self, word: str) -> dict:
        for line in self.proc.stdout:
            if line.startswith(f"{word} "):
                return json.loads(line[len(word) + 1:])
        pytest.fail(f"the stand-in shell stopped before {word}")

    def opened(self) -> dict:
        if self._opened is None:
            self._opened = self._line("OPEN")
            print(json.dumps({**self._opened, "window": self._opened.get("window", {}).get("text", "")[:300], "after": None}))
        return self._opened

    def end(self) -> dict:
        self.opened()
        try:
            return self._line("END")
        finally:
            self.proc.wait(20)


@pytest.fixture(scope="module", autouse=True)
def built():
    if shutil.which("node") is None:
        pytest.skip("needs Node (the stand-in shell)")
    if not (DIST / "index.html").is_file():
        pytest.skip(f"{DIST} is not built")


def _world(apps, on_screen=None, orca=False):
    world = World(apps, orca)
    try:
        if on_screen:
            world.first(on_screen)
        yield world
    finally:
        world.close()


@pytest.fixture(scope="module")
def mango():
    yield from _world(["mango"], "mango")


@pytest.fixture(scope="module")
def two():
    yield from _world(["mango", "papaya"], "mango")


@pytest.fixture(scope="module")
def orca():
    yield from _world(["papaya"], "orca", orca=True)


def _works(seen: dict, chat: dict) -> None:
    """The window as the splash leaves it: the chat's name, its words and a message box that takes typing."""
    for moment in ("window", "after"):
        window = seen[moment]
        assert chat["title"] in " ".join(window["tabs"]), window
        assert chat["words"] in window["text"], window
        assert window["box"] and all(window["box"]), window
        assert "Connecting to" not in window["text"], window
    assert seen["samePicture"]


def _says(seen: dict, line: str) -> None:
    """The window is open with Fire's own line about the app, never with "No app is connected" or with words only Fire
    knows (a bridge, a chat's id)."""
    shown = seen["window"]["text"], seen["after"]["text"]
    assert line in shown[0] or line in shown[1], shown
    for inside in ("No app is connected", "no Orca chat", "bridge", "live file", "exited with", "mango-", "mango is"):
        assert not any(inside in text for text in shown), (inside, shown)


def _quiet(end: dict) -> None:
    """The splash is over for good, the page is well, and its end started nothing with the voice or in a chat."""
    assert end["held"] == [] and end["problems"] == [], end
    assert not [path for path in end["sent"] if any(word in path for word in ("mic", "voice/", "listen", "speak", "/send", "turn"))], end["sent"]


def test_nothing_connected_is_no_wait():
    world = World()
    try:
        seen, end = world.launch(stay=3)
        assert seen["answered"] < 1 and seen["gone"] < 5 and seen["lines"] == [], seen
        assert seen["window"]["text"]
        _quiet(end)
    finally:
        world.close()


@pytest.mark.parametrize("shell", ["mac", "desktop"])
def test_an_app_that_takes_15_seconds(mango, shell):
    seen, end = mango.launch(shell=shell, stay=3, mango={"after": 15})
    assert seen["lines"] == ["Connecting to Mango"]
    assert 14 < seen["answered"] < 20 and seen["gone"] < 23, seen
    _works(seen, FIXTURE)
    _quiet(end)


def test_orca_that_takes_15_seconds(orca):
    seen, end = orca.launch(orca="15", stay=3)
    assert seen["lines"] == ["Connecting to Orca"]
    assert 12 < seen["answered"] < 20 and seen["gone"] < 23, seen
    _works(seen, ORCA)
    _quiet(end)


def test_an_app_that_is_there_at_once(mango):
    seen, end = mango.launch(stay=2)
    assert seen["gone"] < 7, seen
    _works(seen, FIXTURE)
    _quiet(end)


def test_two_apps_the_one_on_screen_first(two):
    seen, end = two.launch(stay=2, papaya={"after": 25})
    assert seen["gone"] < 9 and seen["lines"] in ([], ["Connecting to Mango"]), seen
    _works(seen, FIXTURE)
    _quiet(end)


@pytest.mark.parametrize("then,line", [
    ("signed out", "Mango is signed out. Sign in to it, then click its icon on the rail."),
    ("error", "Mango answered with an error. Click its icon on the rail to try again.")])
def test_an_app_that_cannot_opens_the_window_at_once(mango, then, line):
    seen, end = mango.launch(stay=2, mango={"then": then})
    assert seen["gone"] < 9, seen
    _says(seen, line)
    assert end["held"] == []


def test_an_app_that_is_gone_opens_the_window_at_once(mango):
    entry = mango.fire / "homes" / "mango.json"
    kept = entry.read_text()
    try:
        entry.write_text(json.dumps({**json.loads(kept), "recipe": {**json.loads(kept)["recipe"], "command": [str(mango.root / "gone")]}}))
        seen, end = mango.launch(stay=2)
    finally:
        entry.write_text(kept)
    assert seen["gone"] < 9, seen
    _says(seen, "Fire can’t find Mango on this computer. Install it, then click its icon on the rail.")
    assert end["held"] == []


def test_orca_closed_opens_the_window_at_once(orca):
    seen, end = orca.launch(orca="closed", stay=1)
    assert seen["gone"] < 9, seen
    _says(seen, "Orca isn't open")


@pytest.mark.parametrize("shell", ["mac", "desktop"])
def test_an_app_that_never_answers_opens_at_30_seconds(mango, shell):
    seen, end = mango.launch(shell=shell, stay=6, mango={"then": "silent"})
    assert 27 < seen["answered"] < 29.5 and 27 < seen["gone"] < 31.5, seen
    _says(seen, "Connecting Mango")
    last = {**seen, "after": end["window"]}
    _says(last, "Mango didn’t answer. Fire is trying again.")
    _quiet(end)


def test_an_app_that_drops_and_returns_brings_no_splash(mango):
    log = mango.start("drops")
    try:
        shell = mango.shell(log, "drops", stay=20)
        assert shell.opened()["gone"] < 9
        (mango.root / "mango.json").write_text(json.dumps({"after": 5, "then": "works"}))
        (pid,) = mango.bridges("mango")
        os.kill(pid, signal.SIGKILL)
        end = shell.end()
        assert mango.bridges("mango") not in ([], [pid]), "it came back"
        assert end["held"] == []
        assert FIXTURE["words"] in end["window"]["text"]
    finally:
        mango.stop()


def test_an_engine_that_starts_again_in_the_middle_of_use_brings_no_splash(mango):
    """The same shell, so the same secret: a crash, or an update's restart."""
    try:
        mango.shell(mango.start("restarts"), "restarts").end()
        mango.stop()
        seen = mango.shell(mango.start("restarts", mango={"after": 12}), "restarts").opened()
        assert seen["answered"] < 1 and seen["lines"] == [], seen
    finally:
        mango.stop()


@pytest.mark.parametrize("world,on_screen,back", [
    ("mango", "mango", {}), ("mango", "mango", {"mango": {"after": 6}}), ("orca", "orca", {}), ("orca", "orca", {"orca": "6"})],
    ids=["app", "app-6-seconds-later", "orca", "orca-6-seconds-later"])
def test_an_engine_that_starts_again_leaves_the_open_chat_its_message_box(request, world, on_screen, back):
    """An update restarts the engine under an open window. It comes back with no chat picked, and the page asks for the
    one it shows, once its app is connected; without that the chat stood there with no message box."""
    here = request.getfixturevalue(world)
    now = {"orca": "0"} if on_screen == "orca" else {}
    shell = here.shell(here.start("again", **now), "again", stay=20)
    try:
        assert all(shell.opened()["after"]["box"]) and shell.opened()["after"]["box"]
        here.stop()
        here.start("again", **{**now, **back})
        window = shell.end()["window"]
        assert (ORCA if on_screen == "orca" else FIXTURE)["words"] in window["text"], window
        assert window["box"] and all(window["box"]), window
        assert "no Orca chat" not in window["text"], window
    finally:
        here.stop()
