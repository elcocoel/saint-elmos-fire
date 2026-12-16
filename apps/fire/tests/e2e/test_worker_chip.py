"""The worker chip e2e (Orca 1.4.309's worker chip in Fire), in a scratch Orca world only.

Run it inside the world: ``tools/scratch-orca.sh run .venv/bin/python -m pytest apps/fire/tests/e2e/test_worker_chip.py``
after ``SCRATCH_ORCA_CODEX=fixture tools/scratch-orca.sh up`` and ``npm run build``. Outside a scratch HOME it skips.

* a fresh coordinator chat (e2e_chats.py, the Codex fixture); the scratch Orca starts agents as chats
  (settings.update agentDefaultSurface, through Orca's RPC, in the scratch profile only);
* five workers started from it as Orca's own CLI starts them (worker-start, run as that chat: its session id and spawn
  token are read from its own provider process in the scratch world and kept in memory): one in a terminal (starting
  or running), one idle, one that asks the coordinator to approve a command (the fixture's ``touch /tmp/…`` prompt;
  never executed), one that reports failure (worker_done, failed), and one whose provider ends outright (unexpected);
* Fire's engine on its own port with the coordinator allowed, and ``worker_chip_e2e.mjs`` on the page: the chip, its
  rows, order, words and actions against Orca's own planDock on the same read; the approval card above the composer;
  Deny, Clear and Stop through the engine to the scratch Orca.
"""

from __future__ import annotations

import asyncio
import ctypes
import json
import os
import re
import signal
import socket
import subprocess
import sys
import time
import urllib.request
from pathlib import Path

import pytest

HERE = Path(__file__).resolve().parent
APP = HERE.parents[1]
ROOT = APP.parents[1]
sys.path.append(str(ROOT / "tools"))
sys.path.insert(0, str(ROOT / "engine"))
from engine_env import engine_env  # noqa: E402
from e2e_chats import main_chat  # noqa: E402

WORLD = Path(os.environ.get("SCRATCH_ORCA_DIR") or ROOT / ".gate/scratch-orca").resolve()
CLI = WORLD / "app/Orca.app/Contents/Resources/bin/orca"
PORT = int(os.environ.get("FIRE_WORKER_CHIP_PORT", "8866"))
BASE = f"http://127.0.0.1:{PORT}"


def _in_world() -> bool:
    return str(Path.home().resolve()).startswith(str(WORLD)) and CLI.exists()


def _rpc(method: str, params: dict) -> dict:
    from fire_engine.orca_rpc import OrcaRpc
    return asyncio.run(OrcaRpc().call(method, params, timeout_s=30))


def _command(pid: str) -> str:
    """A process's words and environment, as ``ps eww`` prints them: read from the kernel, since the world's fence runs no
    setuid program (ps). Empty when the process is gone."""
    size = ctypes.c_size_t(1 << 20)
    words = ctypes.create_string_buffer(size.value)
    procargs2 = (ctypes.c_int * 3)(1, 49, int(pid))  # CTL_KERN, KERN_PROCARGS2
    if ctypes.CDLL(None).sysctl(procargs2, 3, words, ctypes.byref(size), None, 0):
        return ""
    return " ".join(part.decode("utf-8", "replace") for part in words.raw[4:size.value].split(b"\0") if part) + " "


def _chat_env(chat: str) -> dict[str, str]:
    """The chat's own Orca identity, from its provider process in this world (never written anywhere)."""
    for pid in subprocess.run(["pgrep", "-f", "fake_apps/scratch_codex.py"], capture_output=True, text=True).stdout.split():
        command = _command(pid)
        if f"ORCA_AGENT_SESSION_ID={chat} " in command:
            token = re.search(r"ORCA_AGENT_SESSION_SPAWN_TOKEN=(\S+)", command)
            assert token, "the chat's process has no spawn token"
            return {"ORCA_AGENT_SESSION_ID": chat, "ORCA_AGENT_SESSION_SPAWN_TOKEN": token[1]}
    raise AssertionError(f"no provider process for {chat}")


def _as_chat(chat: str, *args: str) -> dict:
    out = subprocess.run([str(CLI), *args, "--json"], capture_output=True, text=True, timeout=180,
                         env={**os.environ, **_chat_env(chat)})
    line = (out.stdout.strip().splitlines() or ["{}"])[-1]
    result = json.loads(line)
    assert result.get("ok"), f"orca {' '.join(args[:2])}: {result.get('error') or out.stderr[-400:]}"
    return result["result"]


def _provider_pid(chat: str) -> int | None:
    for pid in subprocess.run(["pgrep", "-f", "fake_apps/scratch_codex.py"], capture_output=True, text=True).stdout.split():
        command = _command(pid)
        if f"ORCA_AGENT_SESSION_ID={chat} " in command:
            return int(pid)
    return None


def _dock(chat: str) -> list[dict]:
    frame = _rpc("orchestration.workerDockRead", {"party": f"orca_session_id:{chat}", "currentOnly": True})
    return (frame.get("result") or {}).get("rows") or []


def _wait(predicate, timeout_s: float, step_s: float = 0.5):
    end = time.monotonic() + timeout_s
    while True:
        value = predicate()
        if value or time.monotonic() > end:
            return value
        time.sleep(step_s)


@pytest.fixture(scope="module")
def world():
    if not _in_world():
        pytest.skip("runs only inside a scratch Orca world (tools/scratch-orca.sh run …)")
    coordinator = main_chat()
    start = lambda title, spec, *extra: _as_chat(coordinator, "orchestration", "worker-start", "--spec", spec,
                                                 "--task-title", title, "--agent", "codex", "--worktree", "current", *extra)
    # Starting or running: a terminal worker (the fixture's Codex CLI), started while the host starts terminals.
    assert _rpc("settings.update", {"agentDefaultSurface": "terminal"}).get("ok")
    runs = start("Worker runs", "Worker runs.")
    assert _rpc("settings.update", {"agentDefaultSurface": "chat"}).get("ok"), "scratch Orca kept terminal workers"
    workers = {
        "idle": start("Worker idle", "Worker idle: say done"),
        "asks": start("Worker asks", "Run `touch /tmp/fire-worker-chip-asks` and report."),
        "fails": start("Worker fails", "Worker fails: say done"),
        "ends": start("Worker ends", "Worker ends: say done"),
    }
    rows = lambda: {row["dispatchId"]: row for row in _dock(coordinator)}
    assert _wait(lambda: all(rows().get(w["dispatchId"], {}).get("state") in ("idle", "coordinator", "needs-you")
                             for w in workers.values()), 90), f"workers did not settle: {rows()}"
    # Failed: the worker's own report. Unexpected: its provider ends outright.
    fails = workers["fails"]
    _as_chat(_worker_session(coordinator, fails["dispatchId"]),
             "orchestration", "send", "--type", "worker_done", "--outcome", "failed", "--task-id", fails["taskId"],
             "--dispatch-id", fails["dispatchId"], "--subject", "Worker fails", "--body", "Failed on purpose.")
    ends = _provider_pid(_worker_session(coordinator, workers["ends"]["dispatchId"]))
    assert ends, "no provider for the worker that ends"
    os.kill(ends, signal.SIGKILL)
    assert _wait(lambda: rows().get(fails["dispatchId"], {}).get("state") == "failed"
                 and rows().get(workers["ends"]["dispatchId"], {}).get("state") == "unexpected", 60), rows()
    workers["runs"] = runs
    return coordinator, workers


def _worker_session(coordinator: str, dispatch: str) -> str:
    shown = json.dumps(_as_chat(coordinator, "orchestration", "worker-show", "--dispatch", dispatch))
    for pid in subprocess.run(["pgrep", "-f", "fake_apps/scratch_codex.py"], capture_output=True, text=True).stdout.split():
        command = _command(pid)
        handle = re.search(r"ORCA_TERMINAL_HANDLE=(structworker_[0-9a-f-]+)", command)
        session = re.search(r"ORCA_AGENT_SESSION_ID=(\S+)", command)
        if handle and session and handle[1] in shown:
            return session[1]
    raise AssertionError(f"no worker chat for {dispatch}")


@pytest.fixture(scope="module")
def engine(world, tmp_path_factory):
    coordinator, _ = world
    web_dist = APP / "dist"
    if not (web_dist / "index.html").is_file():
        pytest.skip(f"{web_dist} is not built")
    with socket.socket() as probe:
        if probe.connect_ex(("127.0.0.1", PORT)) == 0:
            pytest.fail(f"port {PORT} is busy")
    root = tmp_path_factory.mktemp("worker-chip-e2e")
    state, log = root / "state", root / "engine.log"
    state.mkdir()
    env = {**os.environ, "HF_HUB_OFFLINE": "1", "TRANSFORMERS_OFFLINE": "1", "FIRE_STATE": str(state),
           "FIRE_NO_OPEN": "1", "FIRE_ALLOWED_CHATS": coordinator, "FIRE_WEB_DIST": str(web_dist)}
    env.pop("FIRE_PORT", None)
    with open(log, "w") as sink:
        proc = subprocess.Popen([str(ROOT / ".venv/bin/python"), "-m", "fire_engine", "--door", f"fire={PORT}"],
                                cwd=ROOT / "engine", stdout=sink, stderr=subprocess.STDOUT, env=engine_env(env),
                                start_new_session=True)
    try:
        def up():
            try:
                with urllib.request.urlopen(f"{BASE}/api/tree", timeout=2) as response:
                    return response.status == 200
            except OSError:
                return False
        assert _wait(up, 120, 1), f"engine did not start; see {log}"
        yield BASE, log
    finally:
        os.killpg(proc.pid, signal.SIGTERM)
        try:
            proc.wait(timeout=15)
        except subprocess.TimeoutExpired:
            os.killpg(proc.pid, signal.SIGKILL)


def test_worker_chip(world, engine):
    coordinator, workers = world
    base, log = engine
    out = subprocess.run(["node", str(HERE / "worker_chip_e2e.mjs"), base, coordinator, json.dumps(workers)],
                         cwd=ROOT, capture_output=True, text=True, timeout=600, env=os.environ)
    print(out.stdout[-8000:])
    print(out.stderr[-4000:], file=sys.stderr)
    assert out.returncode == 0, f"worker_chip_e2e.mjs failed; engine log {log}"
