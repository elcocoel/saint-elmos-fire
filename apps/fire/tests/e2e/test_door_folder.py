"""One engine, every door (e2e): the real engine with Fire's door, and a second door that a file in the data folder
opens while the engine runs (engine/fire_engine/doors.py, "doors in the data folder").

* starts ``python -m fire_engine --door fire=<A>`` with FIRE_DIR a temp data folder, the run's two fresh test chats
  allowed (e2e_chats.py), a temp FIRE_STATE and Fire's build;
* once it answers, writes ``<FIRE_DIR>/doors/desk.json`` (port B, Fire's build as its page) and waits for the door;
* runs door_folder_e2e.mjs: two browsers with a silent fake mic. The window tool (fire_engine/window_mcp.py, run as an
  agent's app runs it) reaches the door whose page shows its chat; the mic lease moves between the two doors;
* removes the file: the door closes, its port is free, and Fire's door never moved.

Ports: FIRE_DOOR_FOLDER_PORTS (two, comma-separated), else two free ones. Nothing is said into any chat.
"""

from __future__ import annotations

import json
import os
import signal
import socket
import subprocess
import sys
import time
import urllib.request
import wave
from pathlib import Path

import pytest

HERE = Path(__file__).resolve().parent
APP = HERE.parents[1]  # apps/fire
ROOT = APP.parents[1]  # the repo root
sys.path.append(str(ROOT / "tools"))
from engine_env import engine_env  # noqa: E402  (its engine never starts the installed Orca)
from e2e_chats import NO_TEST_ORCA, ORCA_RUNTIME, allowed_chats  # noqa: E402

DOOR = "desk"


def _free_port() -> int:
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        return probe.getsockname()[1]


def _port_free(port: int) -> bool:
    with socket.socket() as probe:
        return probe.connect_ex(("127.0.0.1", port)) != 0


PORTS = ([int(p) for p in os.environ["FIRE_DOOR_FOLDER_PORTS"].split(",")] if os.environ.get("FIRE_DOOR_FOLDER_PORTS")
         else [_free_port(), _free_port()])
BASES = [f"http://127.0.0.1:{p}" for p in PORTS]


def _health(base: str) -> dict:
    with urllib.request.urlopen(f"{base}/api/health", timeout=5) as response:
        return json.loads(response.read())


def _silence(path: Path, seconds: int = 60) -> None:
    with wave.open(str(path), "wb") as out:
        out.setnchannels(1)
        out.setsampwidth(2)
        out.setframerate(16000)
        out.writeframes(b"\x00\x00" * 16000 * seconds)


def _until(check, seconds: float):
    deadline = time.monotonic() + seconds
    while time.monotonic() < deadline:
        try:
            if value := check():
                return value
        except Exception:
            pass
        time.sleep(0.25)
    return None


@pytest.fixture(scope="module")
def engine(tmp_path_factory):
    if not ORCA_RUNTIME.exists():
        pytest.skip(NO_TEST_ORCA)
    web_dist = Path(os.environ.get("FIRE_WEB_DIST") or APP / "dist")
    web_dist = web_dist if web_dist.is_absolute() else ROOT / web_dist
    if not (web_dist / "index.html").is_file():
        pytest.skip(f"{web_dist} is not built")
    for port in PORTS:
        if not _port_free(port):
            pytest.fail(f"port {port} is busy; stop whatever holds it (lsof -nP -iTCP:{port} -sTCP:LISTEN)")
    root = tmp_path_factory.mktemp("door-folder-e2e")
    state, data, log, silent = root / "state", root / "data", root / "engine.log", root / "silence.wav"
    state.mkdir()
    data.mkdir()
    _silence(silent)
    env = {
        **os.environ,
        "HF_HUB_OFFLINE": "1",
        "TRANSFORMERS_OFFLINE": "1",
        "FIRE_STATE": str(state),
        "FIRE_DIR": str(data),
        "FIRE_WINDOW_TOOLS": "off",  # never an app's own settings from a test engine
        "FIRE_NO_OPEN": "1",
        "FIRE_ALLOWED_CHATS": allowed_chats(second=True),
        "FIRE_WEB_DIST": str(web_dist),
    }
    env.pop("FIRE_PORT", None)
    with open(log, "wb") as sink:
        proc = subprocess.Popen([str(ROOT / ".venv/bin/python"), "-m", "fire_engine", "--door", f"fire={PORTS[0]}"],
                                cwd=ROOT / "engine", stdout=sink, stderr=subprocess.STDOUT, env=engine_env(env),
                                start_new_session=True)
    door_file = data / "doors" / f"{DOOR}.json"
    try:
        if not _until(lambda: "kokoro" in _health(BASES[0])["warm"] or proc.poll() is not None, 120) or proc.poll() is not None:
            raise RuntimeError(f"the engine did not come up; see {log}")
        if not _health(BASES[0])["orca"]["reachable"]:
            pytest.skip("Orca is not reachable")
        # The door, opened by the running engine from its file, as a keeper writes it: whole, in one step.
        door_file.parent.mkdir()
        temp = door_file.with_suffix(".tmp")
        temp.write_text(json.dumps({"port": PORTS[1], "page": str(web_dist)}))
        temp.replace(door_file)
        if not _until(lambda: _health(BASES[1]), 20):
            raise RuntimeError(f"the {DOOR} door did not open; see {log}")
        yield {"proc": proc, "silence": silent, "log": log, "door_file": door_file}
    finally:
        try:
            os.killpg(proc.pid, signal.SIGTERM)
        except ProcessLookupError:
            pass
        try:
            proc.wait(timeout=20)
        except subprocess.TimeoutExpired:
            os.killpg(proc.pid, signal.SIGKILL)
            proc.wait()


def test_one_engine_every_door(engine):
    result = subprocess.run(["node", str(HERE / "door_folder_e2e.mjs"), *BASES, DOOR, str(engine["silence"]),
                             str(ROOT / ".venv/bin/python"), str(ROOT / "engine/fire_engine/window_mcp.py")],
                            capture_output=True, text=True, timeout=600)
    print(result.stdout + result.stderr)
    assert result.returncode == 0, "one-engine checks failed (see output above)"


def test_the_engine_starts_each_ears_worker_once(engine):
    """One listener per engine: each speech worker is warmed once, whichever door's page dialled it."""
    lines = [line for line in engine["log"].read_text(errors="replace").splitlines() if "warm: " in line and " ready in " in line]
    keys = [line.split("warm: ", 1)[1].split(" ready in ", 1)[0] for line in lines]
    assert len(keys) == len(set(keys)), keys


def test_removing_the_file_closes_the_door_and_fire_stays(engine):
    engine["door_file"].unlink()
    assert _until(lambda: _port_free(PORTS[1]), 15), f"port {PORTS[1]} is still served"
    assert _health(BASES[0])["orca"] is not None
    # the listener frees the port first; the door's app closes after it, then the log says so
    said = _until(lambda: f"door {DOOR} closed" in engine["log"].read_text(errors="replace"), 15)
    assert said and f"door {DOOR} opened on {PORTS[1]}" in engine["log"].read_text(errors="replace")
