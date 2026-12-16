"""Orca 1.4.309's chat history size and cleanup on the real page, in a scratch Orca world only.

Run it inside the world: ``tools/scratch-orca.sh run .venv/bin/python -m pytest apps/fire/tests/e2e/test_chat_history.py``
after ``tools/scratch-orca.sh up`` and ``npm run build``. Outside a scratch HOME it skips.

Fire's engine on its own port and ``chat_history_e2e.mjs`` on the page: Settings › Orca › Agents' row and its writes to
the scratch Orca, the large-history notice (sizes stood in on the page's reads), a real Free up space answered by the
scratch Orca, and every agent press refused. The scratch switch is left as the run found it.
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
from pathlib import Path

import pytest

HERE = Path(__file__).resolve().parent
APP = HERE.parents[1]
ROOT = APP.parents[1]
sys.path.append(str(ROOT / "tools"))
sys.path.insert(0, str(ROOT / "engine"))
from engine_env import engine_env  # noqa: E402

WORLD = Path(os.environ.get("SCRATCH_ORCA_DIR") or ROOT / ".gate/scratch-orca").resolve()
CLI = WORLD / "app/Orca.app/Contents/Resources/bin/orca"
PORT = int(os.environ.get("FIRE_CHAT_HISTORY_PORT", "8884"))
BASE = f"http://127.0.0.1:{PORT}"


def _in_world() -> bool:
    return str(Path.home().resolve()).startswith(str(WORLD)) and CLI.exists()


def _wait(predicate, timeout_s: float, step_s: float = 0.5):
    end = time.monotonic() + timeout_s
    while True:
        value = predicate()
        if value or time.monotonic() > end:
            return value
        time.sleep(step_s)


@pytest.fixture(scope="module")
def engine(tmp_path_factory):
    if not _in_world():
        pytest.skip("runs only inside a scratch Orca world (tools/scratch-orca.sh run …)")
    web_dist = APP / "dist"
    if not (web_dist / "index.html").is_file():
        pytest.skip(f"{web_dist} is not built")
    with socket.socket() as probe:
        if probe.connect_ex(("127.0.0.1", PORT)) == 0:
            pytest.fail(f"port {PORT} is busy")
    root = tmp_path_factory.mktemp("chat-history-e2e")
    state, log = root / "state", root / "engine.log"
    state.mkdir()
    env = {**os.environ, "HF_HUB_OFFLINE": "1", "TRANSFORMERS_OFFLINE": "1", "FIRE_STATE": str(state),
           "FIRE_NO_OPEN": "1", "FIRE_WEB_DIST": str(web_dist)}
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


def test_chat_history(engine):
    base, log = engine
    with urllib.request.urlopen(f"{base}/api/orca/chat-history", timeout=20) as response:
        found = json.load(response)["settings"].get("deleteOrcaChatsWithWorkspace") is True
    out = subprocess.run(["node", str(HERE / "chat_history_e2e.mjs"), base, str(ROOT / ".gate/chat-history"),
                          "true" if found else "false"],
                         cwd=ROOT, capture_output=True, text=True, timeout=600, env=os.environ)
    print(out.stdout[-8000:])
    print(out.stderr[-4000:], file=sys.stderr)
    assert out.returncode == 0, f"chat_history_e2e.mjs failed; engine log {log}"
