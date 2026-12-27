"""The proof on real engines (§4's first step).

1. A real engine restart during a real turn on a test bridge: the page's handoff, then the engine ended the way the
   app ends it (SIGTERM to the engine alone). The bridge keeps running, the next engine takes it over, and the turn
   completes there: the new engine shows its result.
2. Then a plain Quit (no handoff) stops the bridge.
3. Then a release with another ``requirements.lock``: the handoff arms nothing, so that restart stops the bridges.

Real engine processes (``python -m fire_engine``) on one port, in a scratch Fire folder, with Orca and the shipped
connections pointed at nothing; the test bridge is the fixture home (saint_elmo_kit/fixture_home.py). Nothing is opened
and nothing reaches the screen. Opt in with ``FIRE_ENGINE_E2E=1`` (it binds a port and starts three engines);
``FIRE_HANDOFF_PROOF=<file>`` keeps what each step saw."""

from __future__ import annotations

import json
import os
import platform
import shutil
import signal
import socket
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

import pytest

from fire_engine.homes import handoff

ENGINE = Path(__file__).resolve().parents[1]
PORT = int(os.environ.get("FIRE_HANDOFF_E2E_PORT", "18934"))
BASE = f"http://127.0.0.1:{PORT}"
WORDS = ("carry this reply through the restart please " * 5).split()
pytestmark = [
    pytest.mark.skipif(os.name == "nt", reason="Windows keeps today's behaviour: a restart stops the bridges"),
    pytest.mark.skipif(not os.environ.get("FIRE_ENGINE_E2E"), reason="real engines: set FIRE_ENGINE_E2E=1"),
]


def call(method: str, path: str, body: dict | None = None, timeout: float = 10) -> tuple[int, dict]:
    headers = {"content-type": "application/json"}
    if method != "GET":
        headers["origin"] = BASE  # the page's own origin (Fire's origin guard)
    data = json.dumps(body).encode() if body is not None else None
    request = urllib.request.Request(BASE + path, data=data, method=method, headers=headers)
    try:
        with urllib.request.urlopen(request, timeout=timeout) as answer:
            return answer.status, json.loads(answer.read() or b"{}")
    except urllib.error.HTTPError as refused:
        return refused.code, json.loads(refused.read() or b"{}")


def until(predicate, timeout_s: float, what: str, log: Path | None = None):
    deadline = time.monotonic() + timeout_s
    while time.monotonic() < deadline:
        try:
            value = predicate()
        except (OSError, ValueError):
            value = None
        if value:
            return value
        time.sleep(0.25)
    tail = log.read_text()[-3000:] if log is not None and log.exists() else ""
    raise AssertionError(f"timed out waiting for {what}\n{tail}")


class Engines:
    """Engines started one after another on one scratch folder, as the app starts them."""

    def __init__(self, folder: Path, scratch: Path):
        self.folder, self.scratch, self.proc, self.count = folder, scratch, None, 0
        nowhere = scratch / "no-orca"
        self.env = {**{k: v for k, v in os.environ.items() if k not in (
            "FIRE_PORT", "FIRE_ALLOWED_CHATS", "FIRE_SESSION_SECRET", "FIRE_UV", "FIRE_PARENT_PID",
            "PYTEST_CURRENT_TEST")},
            "HF_HUB_OFFLINE": "1", "TRANSFORMERS_OFFLINE": "1", "FIRE_STATE": str(scratch / "state"),
            "FIRE_NO_OPEN": "1", "FIRE_DIR": str(folder),
            "FIRE_ORCA_RUNTIME": str(nowhere / "orca-runtime.json"), "FIRE_ORCA_APPS": str(nowhere / "Orca.app"),
            "FIRE_LIBRARY": "off"}
        (scratch / "state").mkdir(exist_ok=True)

    @property
    def log(self) -> Path:
        return self.scratch / f"engine-{self.count}.log"

    def start(self) -> int:
        with socket.socket() as probe:
            if probe.connect_ex(("127.0.0.1", PORT)) == 0:
                pytest.fail(f"port {PORT} is busy (FIRE_HANDOFF_E2E_PORT picks another)")
        self.count += 1
        with open(self.log, "wb") as sink:
            self.proc = subprocess.Popen([sys.executable, "-m", "fire_engine", "--door", f"fire={PORT}", "--no-warm"],
                                         cwd=ENGINE, stdout=sink, stderr=subprocess.STDOUT, env=self.env,
                                         start_new_session=True)
        until(lambda: self.proc.poll() is None and call("GET", "/api/health", timeout=2)[0] == 200, 90,
              "the engine to answer", self.log)
        return self.proc.pid

    def end(self) -> None:
        """As the app ends it (EngineHost.stop: terminate the engine, the engine alone; SIGKILL after 4 s)."""
        proc, self.proc = self.proc, None
        if proc is None or proc.poll() is not None:
            return
        proc.terminate()
        try:
            proc.wait(10)
        except subprocess.TimeoutExpired:
            proc.kill()
            proc.wait(5)
            raise AssertionError(f"the engine didn't end within 10 s\n{self.log.read_text()[-3000:]}")


def register(folder: Path) -> None:
    """The test bridge: the fixture home, run by Fire from its recipe, its reply streamed slowly."""
    scratch = folder / "scratch" / "fx"
    scratch.mkdir(parents=True, exist_ok=True)
    homes = folder / "homes"
    homes.mkdir(mode=0o700, parents=True, exist_ok=True)
    recipe = {"command": [sys.executable, "-m", "saint_elmo_kit.fixture_home", "--folder", str(scratch), "--mode", "full",
                          "--id", "fx", "--delta-ms", "500"],
              "cwd": str(ENGINE), "log": str(folder / "fx-bridge.log"), "env": {"PYTHONPATH": str(ENGINE)}}
    fd = os.open(homes / "fx.json", os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w") as handle:
        json.dump({"name": "Fixture", "agent": "fixture", "recipe": recipe}, handle)


def stage(folder: Path, lock: bytes) -> Path:
    """A staged release (payload/pending): its requirements.lock and its bootstrap's Python, as a Mac app stages one."""
    version = "d" * 40
    engine = folder / "payload" / version / "engine"
    engine.mkdir(parents=True, exist_ok=True)
    (engine.parent / "manifest.json").write_text("{}")
    (engine / "requirements.lock").write_bytes(lock)
    (engine / "bootstrap").write_text(f"#!/bin/bash\nversion={platform.python_version()}\n")
    link = folder / "payload" / "pending"
    if not link.is_symlink():
        os.symlink(version, link)
    return engine / "requirements.lock"


def live_pid(folder: Path) -> int | None:
    try:
        return json.loads((folder / "homes" / "fx.live.json").read_text()).get("pid")
    except (OSError, ValueError):
        return None


def fixture_connected() -> bool:
    homes = {h["id"]: h for h in call("GET", "/api/homes")[1].get("homes", [])}
    return homes.get("fx", {}).get("state") == "connected"


def chat_row(title: str) -> dict | None:
    tree = call("GET", "/api/homes/fx/tree")[1]
    for project in tree.get("projects", []):
        for workspace in project.get("workspaces", []):
            for row in workspace.get("chats", []):
                if row.get("title") == title:
                    return row
    return None


def start_turn(chat: str, text: str) -> None:
    status, selected = call("POST", "/api/chats/select", {"sessionId": chat})
    assert status == 200 and selected.get("ok"), selected
    status, sent = call("POST", "/api/turn", {"text": text})
    assert status == 200 and sent.get("ok") is not False, sent
    until(lambda: (chat_row("An older chat") or {}).get("state") == "working", 30, "the turn to start")


def reply_text(chat: str) -> str:
    status, page = call("GET", f"/api/chats/{urllib.parse.quote(chat, safe='')}/history?before=1000000000000&limit=200")
    assert status == 200, page
    texts = []
    for item in page.get("items", []):
        body = item.get("body") or item
        if body.get("role") == "assistant":
            texts.append(body.get("text") or "".join(b.get("text") or "" for b in body.get("blocks") or []))
    return texts[-1] if texts else ""


@pytest.mark.parametrize("intent", ["update", "restart"])
def test_a_turn_runs_through_an_engine_restart_and_a_plain_quit_still_stops_it(intent):
    scratch = Path(tempfile.mkdtemp(prefix="mhe-", dir="/tmp"))
    os.chmod(scratch, 0o700)
    folder = scratch / "me"
    folder.mkdir(mode=0o700)
    engines = Engines(folder, scratch)
    proof: list[dict] = []
    seen = lambda step, **what: proof.append({"step": step, "at": round(time.time(), 1), **what})  # noqa: E731
    try:
        lock = stage(folder, (ENGINE / "requirements.lock").read_bytes())  # the next release: same Python and packages
        register(folder)

        # 1. A real turn, then a restart for an update during it.
        first = engines.start()
        until(fixture_connected, 90, "the fixture to connect", engines.log)
        bridge = live_pid(folder)
        chat = until(lambda: chat_row("An older chat"), 30, "the chat")["sessionId"]
        text = " ".join(WORDS)
        start_turn(chat, text)
        if intent == "update":
            status, armed = call("POST", "/api/update/handoff", {"kind": "payload"})
            assert status == 200 and armed["armed"] is True, armed
        else:
            assert call("POST", "/api/window/lifecycle", {"action": intent})[0] == 400
            status, armed = call("POST", "/api/window/lifecycle", {"action": intent, "confirmed": True})
            assert status == 200 and armed["ready"] is True, armed
        seen("turn running, hand-off armed", intent=intent, engine=first, bridge=bridge, chat=chat, armed=armed)
        engines.end()
        record = handoff.read_owner(folder / "homes", "fx")
        seen("first engine ended", bridge_alive=handoff.identity(bridge) is not None, record=record)
        assert handoff.identity(bridge) is not None and record and record.get("leftRunningAt"), "the bridge stays"

        second = engines.start()
        until(fixture_connected, 90, "the fixture to connect again", engines.log)
        assert live_pid(folder) == bridge, "the same bridge, taken over"
        assert handoff.read_owner(folder / "homes", "fx")["engine"] == second
        still = (chat_row("An older chat") or {}).get("state")
        seen("second engine connected", engine=second, bridge=live_pid(folder), state=still)
        assert still == "working", "the turn is still running when the new engine reaches it"
        until(lambda: (chat_row("An older chat") or {}).get("state") not in ("working", None), 120, "the turn to end",
              engines.log)
        reply = reply_text(chat)
        seen("second engine took over; turn ended", engine=second, bridge=live_pid(folder),
             state=chat_row("An older chat").get("state"), reply=reply)
        assert reply.startswith(f"ok: {text} ") and reply.endswith("from the fixture."), \
            "the whole reply, finished in the bridge and shown by the new engine"

        # 2. A plain Quit: no handoff, and the bridge stops.
        engines.end()
        until(lambda: handoff.identity(bridge) is None, 15, "the bridge to stop")
        seen("plain quit", bridge_alive=handoff.identity(bridge) is not None,
             record=handoff.read_owner(folder / "homes", "fx"))
        assert handoff.read_owner(folder / "homes", "fx") is None

        # 3. A release with other packages: the honest "stop it".
        lock.write_bytes(lock.read_bytes() + b"\n# another package\n")
        third = engines.start()
        until(fixture_connected, 90, "a new bridge", engines.log)
        start_turn(chat, "one more turn, " + text)
        status, plain = call("POST", "/api/update/handoff", {"kind": "payload"})
        framed = call("POST", "/api/update/handoff", {"kind": "frame"})[1]
        seen("changed lock, turn running", engine=third, handoff=plain, framed=framed)
        assert status == 200 and plain["armed"] is False and "packages" in plain["bridges"]["why"], plain
        assert framed["armed"] is False, "an app update stops them too"
        newer = live_pid(folder)
        engines.end()
        until(lambda: handoff.identity(newer) is None, 15, "that bridge to stop with the engine")
        seen("plain quit after the changed lock", bridge_alive=handoff.identity(newer) is not None)
    finally:
        engines.end()
        for pid in {live_pid(folder), *(p.get("bridge") for p in proof if isinstance(p.get("bridge"), int))}:
            if isinstance(pid, int) and handoff.identity(pid) is not None:
                os.killpg(pid, signal.SIGKILL)  # a failed run's bridge: its own group only
        keep = os.environ.get("FIRE_HANDOFF_PROOF")
        if keep:
            Path(keep).write_text(json.dumps(proof, indent=1) + "\n")
        shutil.rmtree(scratch, ignore_errors=True)


def test_an_engine_killed_again_and_again_always_connects_again():
    """The engine is killed outright, no handoff, and the next one starts at moments spread over the 0 to 5 s after. Its
    app connects every time, on one bridge, and nothing is left at the end. The bridge takes 2 s to end, as Codex's does.
    ``FIRE_KILLS`` kills (50 is the proof); ``FIRE_KILLS_LOG=<file>`` keeps when each engine looked and how long it took."""
    from test_bridge_comes_back import bridges, slow_to_end

    kills = int(os.environ.get("FIRE_KILLS", "6"))
    scratch = Path(tempfile.mkdtemp(prefix="mhe-", dir="/tmp"))
    os.chmod(scratch, 0o700)
    folder = scratch / "me"
    folder.mkdir(mode=0o700)
    engines, took = Engines(folder, scratch), []
    try:
        slow_to_end(folder, 2)
        engines.start()
        until(fixture_connected, 90, "the fixture to connect", engines.log)
        for turn in range(kills):
            before, after = live_pid(folder), 5 * turn / max(1, kills - 1)
            engines.proc.kill()
            engines.proc.wait(10)
            killed = time.monotonic()
            time.sleep(after)
            engines.start()
            up = time.monotonic()
            until(fixture_connected, 200, f"the fixture to connect after kill {turn + 1}", engines.log)
            took.append({"startedAfter": round(after, 2), "upAfter": round(up - killed, 2),
                         "connectedAfterUp": round(time.monotonic() - up, 2), "same": live_pid(folder) == before})
            assert bridges(folder) == [live_pid(folder)], f"one bridge, at {took[-1]}"
            assert handoff.read_owner(folder / "homes", "fx")["engine"] == engines.proc.pid
        engines.end()
        until(lambda: not bridges(folder), 15, "the bridge to stop with a plain Quit")
        assert not list((folder / "homes").glob("fx.*.json")), "no record, no live file"
    finally:
        engines.end()
        for pid in bridges(folder):
            os.kill(pid, signal.SIGKILL)  # a failed run's bridge, by its scratch folder
        if os.environ.get("FIRE_KILLS_LOG"):
            Path(os.environ["FIRE_KILLS_LOG"]).write_text(json.dumps(took, indent=1) + "\n")
        shutil.rmtree(scratch, ignore_errors=True)
