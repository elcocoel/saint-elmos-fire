"""A needs-input alert names the chat's question (Orca 1.4.309) on the real page, in a scratch Orca world only.

Run it inside the world: ``tools/scratch-orca.sh run .venv/bin/python -m pytest apps/fire/tests/e2e/test_needs_input.py``
after ``SCRATCH_ORCA_CODEX=fixture tools/scratch-orca.sh up`` and ``npm run build``. Outside a scratch HOME it skips.

A fresh Codex chat (e2e_chats.py, the Codex fixture) in the scratch repo's own workspace, Fire's engine on its own port
held to no list of chats (notifications are off in a held engine), and
``needs_input_e2e.mjs`` on the page: the fixture asks a question, the engine's needs-input event carries it and the
chat's agent, and the page's system notification (caught by a stand-in for the app's side, nothing on screen) has
Fire's title and Orca's body for that question. The question is cancelled at the end.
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
WORLD = Path(os.environ.get("SCRATCH_ORCA_DIR") or ROOT / ".gate/scratch-orca").resolve()
import e2e_chats  # noqa: E402
from engine_env import engine_env  # noqa: E402
from e2e_chats import main_chat  # noqa: E402

# The run's chat in the scratch repo's own workspace, not the hidden e2e worktree (the world's FIRE_E2E_WORKSPACE): this
# engine is not held to a list of chats (that turns notifications off), so it sees only the chats Orca's tree shows.
e2e_chats.WORKSPACE = str(WORLD / "repo")

CLI = WORLD / "app/Orca.app/Contents/Resources/bin/orca"
PORT = int(os.environ.get("FIRE_NEEDS_INPUT_PORT", "8875"))
BASE = f"http://127.0.0.1:{PORT}"


def _in_world() -> bool:
    return str(Path.home().resolve()).startswith(str(WORLD)) and CLI.exists() and bool(os.environ.get("FIRE_E2E_CODEX_FIXTURE"))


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
        pytest.skip("runs only inside a scratch Orca world with the Codex fixture (tools/scratch-orca.sh run …)")
    chat = main_chat()
    web_dist = APP / "dist"
    if not (web_dist / "index.html").is_file():
        pytest.skip(f"{web_dist} is not built")
    with socket.socket() as probe:
        if probe.connect_ex(("127.0.0.1", PORT)) == 0:
            pytest.fail(f"port {PORT} is busy")
    root = tmp_path_factory.mktemp("needs-input-e2e")
    state, log = root / "state", root / "engine.log"
    state.mkdir()
    # No FIRE_ALLOWED_CHATS: an engine held to a list of chats has no notifications at all (fire_notifications.py
    # can_use_notifications). The scratch Orca holds only scratch chats.
    env = {**os.environ, "HF_HUB_OFFLINE": "1", "TRANSFORMERS_OFFLINE": "1", "FIRE_STATE": str(state),
           "FIRE_NO_OPEN": "1", "FIRE_WEB_DIST": str(web_dist)}
    env.pop("FIRE_ALLOWED_CHATS", None)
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
        yield chat, BASE, log
    finally:
        os.killpg(proc.pid, signal.SIGTERM)
        try:
            proc.wait(timeout=15)
        except subprocess.TimeoutExpired:
            os.killpg(proc.pid, signal.SIGKILL)


def test_needs_input(engine):
    chat, base, log = engine
    out = subprocess.run(["node", str(HERE / "needs_input_e2e.mjs"), base, chat],
                         cwd=ROOT, capture_output=True, text=True, timeout=600, env=os.environ)
    print(out.stdout[-8000:])
    print(out.stderr[-4000:], file=sys.stderr)
    assert out.returncode == 0, f"needs_input_e2e.mjs failed; engine log {log}"
