"""A whole engine on a machine that has agent apps and Orca, before and after the person presses.

1. A new install: started, its setup page open (every list read), restarted. No app gets a message, no app's settings are written, nothing is downloaded, no Orca server runs.
2. The press (``POST /api/first-run/start``): that app connects and gets Fire's tools; its first voices
   start; the other apps and Orca stay as they were. No app is sent a message, then or when Claude Code is connected. Orca's server starts when Orca is connected.
3. Fire killed outright: the bridge and the app it runs are gone within seconds.
4. An install an earlier version set up, opened by this one: every connection, setting and voice it had, no press.

Real engine processes in a scratch home, watched (fake_apps/watched_engine.py: no connection off this machine, no
program from outside the scratch), with stand-ins for every app and for Orca. Nothing is opened or shown. Opt in with
``FIRE_ENGINE_E2E=1``. ``FIRE_FRESH_LOG=<folder>`` keeps the logs; ``FIRE_EARLIER_ENGINE=<engine folder>`` (an
earlier checkout's) sets up 4 with that version itself, else its files are written as it left them."""

from __future__ import annotations

import json
import os
import plistlib
import shutil
import signal
import socket
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
from pathlib import Path

import pytest

ENGINE = Path(__file__).resolve().parents[1]
FAKES = Path(__file__).resolve().parent / "fake_apps"
sys.path.insert(0, str(ENGINE.parent / "tools"))
from engine_env import engine_env  # noqa: E402

pytestmark = [pytest.mark.skipif(sys.platform != "darwin", reason="Fire keeps Orca's server on a Mac only"),
              pytest.mark.skipif(not os.environ.get("FIRE_ENGINE_E2E"), reason="real engines: set FIRE_ENGINE_E2E=1")]
APPS = {"claude-code": ("claude", "CLAUDE_CODE_CLI"), "codex": ("codex", "CODEX_CLI"),
        "opencode": ("opencode", "OPENCODE_CLI"), "hermes": ("hermes", "HERMES_CLI"),
        "gemini": ("gemini", "FIRE_GEMINI_CLI"), "copilot": ("copilot", "FIRE_COPILOT_CLI"), "pi": ("pi", "FIRE_PI_CLI")}
#: The app's own files Fire's tools go into, under the scratch home.
SETTINGS = (".claude.json", ".claude", ".codex", ".config", ".hermes", ".gemini", ".copilot", ".pi")


def until(check, seconds: float, what: str, world=None):
    deadline = time.monotonic() + seconds
    while time.monotonic() < deadline:
        try:
            if value := check():
                return value
        except (OSError, ValueError, KeyError):
            pass
        time.sleep(0.2)
    raise AssertionError(f"timed out waiting for {what}\n{world.tail() if world else ''}")


def alive(pid: int) -> bool:
    out = subprocess.run(["ps", "-o", "stat=", "-p", str(pid)], capture_output=True, text=True).stdout.strip()
    return bool(out) and not out.startswith("Z")


class World:
    def __init__(self, name: str) -> None:
        self.name = name
        self.home = Path(tempfile.mkdtemp(prefix="fp-", dir="/tmp")).resolve()
        self.fire = self.home / "Library/Application Support/Fire"
        self.count, self.proc = 0, None
        for folder in (self.fire / "state", self.home / "bin", self.home / "tmp"):
            folder.mkdir(parents=True)
        for program, _ in APPS.values():
            path = self.home / "bin" / program
            path.write_text(f"#!{sys.executable}\n" + (FAKES / "any_agent.py").read_text())
            path.chmod(0o755)
        self._orca()
        with socket.socket() as free:
            free.bind(("127.0.0.1", 0))
            self.port = free.getsockname()[1]
        self.base = f"http://127.0.0.1:{self.port}"

    def _orca(self) -> None:
        """An Orca.app whose server says it is ready, then holds."""
        contents = self.home / "Apps/Orca.app/Contents"
        (contents / "MacOS").mkdir(parents=True)
        (contents / "Resources/app.asar.unpacked/out/shared").mkdir(parents=True)
        (contents / "Info.plist").write_bytes(plistlib.dumps({"CFBundleShortVersionString": "1.99.0"}))
        framework = contents / "Frameworks/Electron Framework.framework/Electron Framework"
        framework.parent.mkdir(parents=True)
        framework.write_bytes(b"dL7pKGdnNz796PbbjQWNKmHXBZaB9tsX" + bytes([1, 1]) + b"1" + b"\0" * 64)
        ready = json.dumps({"type": "orca_server_ready", "runtimeId": "r1",
                            "pairing": {"available": True, "url": "orca://pair?code=standin"}}, separators=(",", ":"))
        binary = contents / "MacOS/Orca"
        binary.write_text(f"#!/bin/sh\necho \"$$ $*\" >> '{self.home}/orca.log'\nprintf '%s\\n' '{ready}'\nexec sleep 120\n")
        binary.chmod(0o755)

    def env(self) -> dict:
        home = {"HOME": str(self.home), "PATH": f"{self.home}/bin:/usr/bin:/bin:/usr/sbin:/sbin", "SHELL": "/bin/sh",
                "TMPDIR": str(self.home / "tmp"), "USER": "someone", "LANG": "en_US.UTF-8", "PYTHONDONTWRITEBYTECODE": "1"}
        return engine_env(home, FIRE_DIR=str(self.fire), FIRE_STATE=str(self.fire / "state"),
                          FIRE_MODELS=str(self.fire / "rt/models"), FIRE_RUNTIME=str(self.fire / "rt"),
                          HF_HOME=str(self.fire / "rt/hf"), FIRE_KITTEN_PYTHON=str(self.fire / "rt/.venv-kitten/bin/python"),
                          FIRE_ASR_LATEST_PYTHON=str(self.fire / "rt/.venv-asr-latest/bin/python"),
                          FIRE_UV_HOME=str(self.fire / "rt/uv"), FIRE_UV="/nonexistent/uv",
                          FIRE_SCRATCH="1", FIRE_ORCA_LIVE_APP=str(self.home / "Apps/Orca.app"),
                          FIRE_ORCA_APPS=str(self.home / "Apps/Orca.app"), FIRE_ORCA_CONNECTED="",
                          FIRE_WINDOW_TOOLS="on", FIRE_SETTINGS_FENCE=str(self.home), FIRE_NO_OPEN="1",
                          FIRE_BOXES_ADOPT="1", FIRE_BOXES_ADOPT_DELAY="2", FIRE_NOTIFICATIONS="off",
                          **{var: str(self.home / "bin" / program) for program, var in APPS.values()})

    # ── the engine ──

    def tail(self) -> str:
        path = self.home / f"engine-{self.count}.log"
        return path.read_text(errors="replace")[-5000:] if path.exists() else ""

    def start(self, engine: Path = ENGINE) -> None:
        self.count += 1
        with open(self.home / f"engine-{self.count}.log", "wb") as sink:
            self.proc = subprocess.Popen([sys.executable, str(FAKES / "watched_engine.py"), str(self.home / "watched.log"),
                                          str(engine), "--door", f"fire={self.port}", "--no-warm"],
                                         env=self.env(), cwd=engine, stdout=sink, stderr=subprocess.STDOUT,
                                         start_new_session=True)
        until(lambda: self.get("/api/health") is not None, 90, "the engine", self)

    def stop(self, how=signal.SIGTERM) -> None:
        proc, self.proc = self.proc, None
        if proc is not None and proc.poll() is None:
            proc.send_signal(how)
            proc.wait(20)

    def call(self, method: str, path: str, body: dict | None = None) -> tuple[int, object]:
        request = urllib.request.Request(self.base + path, method=method, data=json.dumps(body or {}).encode() if method == "POST" else None,
                                         headers={"content-type": "application/json", "origin": self.base, "x-fire-action": "1"})
        try:
            with urllib.request.urlopen(request, timeout=60) as answer:
                return answer.status, json.loads(answer.read() or b"{}")
        except urllib.error.HTTPError as refused:
            return refused.code, json.loads(refused.read() or b"{}")

    def get(self, path: str):
        return self.call("GET", path)[1]

    def rows(self) -> dict:
        return {row["id"]: row for row in self.get("/api/homes")["homes"]}

    def open_setup(self) -> None:
        """What setup's page reads."""
        for path in ("/api/first-run", "/api/first-run/chooser", "/api/voice-boxes", "/api/voice-boxes/downloads", "/api/tree"):
            self.get(path)
        self.rows()

    # ── what happened ──

    def lines(self, name: str) -> list[dict]:
        path = self.home / name
        return [json.loads(line) for line in path.read_text().splitlines()] if path.exists() else []

    def did(self) -> dict:
        """Everything outside Fire's folder: the messages, the settings written, the downloads, Orca's server."""
        apps, watched = self.lines("apps.log"), self.lines("watched.log")
        orca = self.home / "orca.log"
        return {
            "messages": [(row["app"], row["detail"]) for row in apps if row["what"] == "message"],
            "settings commands": [row["app"] for row in apps if row["what"] == "settings"],
            "settings files": [name for name in SETTINGS if (self.home / name).exists()
                               and any(p.is_file() for p in [self.home / name, *(self.home / name).rglob("*")])],
            "connections off this machine": sorted({str(row["value"][0]) for row in watched
                                                    if row["what"] == "connect" and row["refused"]}),
            "downloads listed": [row["id"] for row in self.get("/api/voice-boxes/downloads")] if self.proc else [],
            "orca servers": [line for line in (orca.read_text().splitlines() if orca.exists() else [])
                             if "orca_node_serve" in line],
        }

    def finish(self) -> None:
        self.stop()
        orca = self.home / "orca.log"
        for line in orca.read_text().splitlines() if orca.exists() else []:  # its server, and the live sidecar
            try:
                os.kill(int(line.split()[0]), signal.SIGKILL)
            except ProcessLookupError:
                pass
        for record in (self.fire / "homes").glob("*.owner.json"):
            try:
                os.killpg(json.loads(record.read_text())["pid"], signal.SIGKILL)
            except (ProcessLookupError, PermissionError):
                pass
        if keep := os.environ.get("FIRE_FRESH_LOG"):
            target = Path(keep) / self.name
            shutil.rmtree(target, ignore_errors=True)
            target.mkdir(parents=True)
            for path in self.home.glob("*.log"):
                shutil.copy(path, target)
        shutil.rmtree(self.home, ignore_errors=True)


NOTHING = {"messages": [], "settings commands": [], "settings files": [], "connections off this machine": [],
           "downloads listed": [], "orca servers": []}


@pytest.fixture
def world(request):
    made = World(request.node.name)
    yield made
    made.finish()


def seen(world: World, step: str) -> dict:
    did = world.did()
    with open(world.home / "seen.log", "a") as out:
        out.write(json.dumps({"step": step, **did}, indent=1) + "\n")
    return did


def test_nothing_before_the_press_then_only_what_was_pressed(world):
    for start in ("first start", "second start"):
        world.start()
        world.open_setup()
        time.sleep(8)  # past the engine's own looks: the settings pass, the adoption timer, Orca's supervisor
        assert seen(world, f"{start}, nothing pressed") == NOTHING
        rows = world.rows()
        assert {"orca", "opencode", "claude-code", "codex"} <= set(rows), rows
        assert all(row["state"] == "available" for row in rows.values()), rows
        world.stop()

    world.start()
    status, body = world.call("POST", "/api/first-run/start", {"home": "opencode", "boxes": ["kokoro"]})
    assert status == 200 and body["home"]["ok"], body
    until(lambda: world.rows()["opencode"]["state"] == "connected", 60, "OpenCode to connect", world)
    until(lambda: world.did()["settings commands"], 20, "Fire's tools in OpenCode", world)
    until(lambda: world.did()["connections off this machine"], 20, "a download to be tried", world)
    did = seen(world, "OpenCode and a voice pressed")
    assert did["messages"] == []
    assert world.rows()["opencode"]["state"] == "connected" and "sessionId" not in json.dumps(world.get("/api/homes/opencode/tree"))
    assert did["settings commands"] == ["opencode"] and did["settings files"] == [".config"]
    assert [box for box in did["downloads listed"] if box in ("unified", "kitten", "kokoro")] == ["unified", "kitten", "kokoro"]
    assert did["orca servers"] == [] and world.rows()["orca"]["action"] == "connect"

    assert world.call("POST", "/api/homes/orca/connect")[0] == 200
    until(lambda: world.did()["orca servers"], 30, "Orca's server", world)
    assert seen(world, "Orca pressed")["settings commands"] == ["opencode"], "Orca's press is no yes to the others"
    assert world.call("POST", "/api/homes/claude-code/connect")[0] == 200
    until(lambda: (world.fire / "homes/claude-code.json").is_file(), 60, "Claude Code to connect", world)
    time.sleep(4)
    assert seen(world, "Claude Code pressed")["messages"] == []

    agents = [row["pid"] for row in world.lines("apps.log") if row["what"] == "run" and "acp" in row["detail"]]
    bridge = json.loads((world.fire / "homes/opencode.owner.json").read_text())["pid"]
    running = [pid for pid in (bridge, *agents) if alive(pid)]
    assert bridge in running
    world.stop(signal.SIGKILL)
    killed = time.monotonic()
    until(lambda: not any(alive(pid) for pid in running), 10, "the bridge and its agent to stop", world)
    with open(world.home / "seen.log", "a") as out:
        out.write(json.dumps({"step": "Fire killed", "processes": len(running),
                              "gone after": round(time.monotonic() - killed, 1)}) + "\n")


def earlier(world: World) -> None:
    """An install an earlier version set up: OpenCode connected by a press, Orca by being here, and through it Fire's
    tools in Claude Code too; its first voices on their way."""
    if old := os.environ.get("FIRE_EARLIER_ENGINE"):
        world.start(Path(old))
        assert world.call("POST", "/api/homes/opencode/connect")[0] == 200
        until(lambda: world.rows()["opencode"]["state"] == "connected", 60, "OpenCode to connect", world)
        until(lambda: {"claude", "opencode"} <= set(world.did()["settings commands"]), 30, "the tools", world)
        until(lambda: world.did()["orca servers"], 30, "Orca's server", world)
        until(lambda: world.did()["downloads listed"], 30, "the first voices", world)
        seen(world, "as the earlier version left it")
        world.stop()
        return
    world.start()
    for app in ("opencode", "claude-code"):
        assert world.call("POST", f"/api/homes/{app}/connect")[0] == 200
    until(lambda: {"claude", "opencode"} <= set(world.did()["settings commands"]), 60, "the tools", world)
    world.call("POST", "/api/homes/orca/connect")
    until(lambda: world.did()["orca servers"], 30, "Orca's server", world)
    world.call("POST", "/api/first-run/start", {"boxes": []})
    world.stop()
    (world.fire / "homes/claude-code.json").unlink()  # it had its tools through Orca alone
    (world.fire / "state/orca.json").unlink()
    ledger = json.loads((world.fire / "window-tools.json").read_text())
    ledger.pop("throughOrca", None)
    for record in ledger["apps"].values():
        record.pop("by", None)
    (world.fire / "window-tools.json").write_text(json.dumps(ledger))


def test_an_install_set_up_before_keeps_everything_with_no_press(world):
    earlier(world)
    assert not (world.fire / "state/orca.json").exists()
    for line in world.did()["orca servers"]:  # the machine restarted meanwhile: nothing of Orca runs
        try:
            os.kill(int(line.split()[0]), signal.SIGKILL)
        except ProcessLookupError:
            pass
    settings = {path: path.read_bytes() for name in SETTINGS for path in [world.home / name, *(world.home / name).rglob("*")]
                if path.is_file()}
    before = seen(world, "before the update")
    assert len(settings) >= 2 and before["orca servers"]
    world.start()
    until(lambda: world.rows()["opencode"]["state"] == "connected", 60, "OpenCode to connect by itself", world)
    until(lambda: len(world.did()["orca servers"]) > len(before["orca servers"]), 30, "Orca's server to start by itself", world)
    time.sleep(6)
    after = seen(world, "after the update, nothing pressed")
    assert world.rows()["orca"].get("action") != "connect"
    assert {path: path.read_bytes() for path in settings} == settings, "every app's settings byte for byte"
    assert after["settings commands"] == before["settings commands"] and after["messages"] == before["messages"]
    assert {"unified", "kitten"} <= set(after["downloads listed"]), "its voices carry on"
    ledger = json.loads((world.fire / "window-tools.json").read_text())
    assert {"claude-code", "opencode"} <= set(ledger["apps"]) and "claude-code" in ledger["throughOrca"]


def test_a_connected_pi_whose_node_became_too_old_says_so_until_one_that_will_do_is_here(world):
    """Its bridge runs without Pi, so the row said connected (Linux, the first hour)."""
    def node(folder, version, body):
        folder.mkdir(parents=True, exist_ok=True)
        (folder / "node").write_text(f'#!/bin/sh\n[ "$1" = --version ] && {{ echo {version}; exit 0; }}\n{body}\n')
        (folder / "npm").write_text("#!/bin/sh\necho 10\n")
        for name in ("node", "npm"):
            (folder / name).chmod(0o755)
    works = f'export FAKE_LOG={world.home}/pi.jsonl\nshift\nexec {sys.executable} {FAKES}/fake_pi.py "$@"'
    node(world.home / "bin", "v22.24.0", works)
    (world.home / "bin/pi").write_text("#!/usr/bin/env node\n")
    world.start()
    assert world.call("POST", "/api/homes/pi/connect")[0] == 200
    until(lambda: world.rows()["pi"]["state"] == "connected", 40, "Pi to connect", world)
    time.sleep(3)
    assert world.rows()["pi"]["state"] == "connected"
    world.stop()
    node(world.home / "bin", "v18.19.1", "echo 'SyntaxError: no export named styleText' >&2\nexit 1")
    world.start()
    row = until(lambda: (row := world.rows()["pi"]).get("reason") == "Update Node.js" and row, 40, "what Pi needs", world)
    assert row["state"] == "available" and row["action"] == "install" and row["bytes"] and "note" not in row

    node(world.home / ".local/share/pi-node/current/bin", "v22.24.0", works)  # as Pi's own installer or Get leaves it
    asked = len(world.lines("pi.jsonl"))
    until(lambda: world.rows()["pi"]["state"] == "connected", 60, "Pi to connect again", world)
    until(lambda: "runs older code and its chats are idle" in world.tail(), 40, "its bridge to start with the new Node", world)
    until(lambda: world.rows()["pi"]["state"] == "connected", 40, "Pi with its new bridge", world)
    until(lambda: len(world.lines("pi.jsonl")) > asked + 1, 20, "the bridge to reach Pi", world)
