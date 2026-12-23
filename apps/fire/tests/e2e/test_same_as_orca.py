"""An app connected on its own shows what the same app shows through Orca, on the real page, in a scratch Orca world only.

Run it inside the world: ``tools/scratch-orca.sh run .venv/bin/python -m pytest apps/fire/tests/e2e/test_same_as_orca.py``
after ``SCRATCH_ORCA_CODEX=fixture tools/scratch-orca.sh up`` and ``npm run build``. Outside a scratch HOME it skips.

Two engines have the Codex fixture: one through the scratch Orca, and one without Orca at all, as a person with only Codex
has it, where Codex is connected directly (the shipped bridge, its program fixed to the same fixture, so no real Codex can
run). ``same_as_orca_e2e.mjs`` plays one script in both (a question, a file change, an approval, a command's output, the
context numbers, a stop), writes down what the page shows at each step, and compares. A feature that reaches Orca's chats
only, or a route that comes only with Orca, makes the two differ.
"""

from __future__ import annotations

import contextlib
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

import pytest

HERE = Path(__file__).resolve().parent
APP = HERE.parents[1]
ROOT = APP.parents[1]
sys.path.append(str(ROOT / "tools"))
sys.path.insert(0, str(ROOT / "engine"))
from engine_env import engine_env  # noqa: E402
import e2e_chats  # noqa: E402

WORLD = Path(os.environ.get("SCRATCH_ORCA_DIR") or ROOT / ".gate/scratch-orca").resolve()
# The run's chat in the scratch repo's own workspace, so the engine lists it with the other app's (no allowlist).
e2e_chats.WORKSPACE = str(WORLD / "repo")
CLI = WORLD / "app/Orca.app/Contents/Resources/bin/orca"
PORT = int(os.environ.get("FIRE_SAME_AS_ORCA_PORT", "8874"))  # Orca's; the engine without Orca takes the next one


def _in_world() -> bool:
    return str(Path.home().resolve()).startswith(str(WORLD)) and CLI.exists() and bool(os.environ.get("FIRE_E2E_CODEX_FIXTURE"))


def _connect(folder: Path, home: Path) -> None:
    """Codex as the "+" card connects it, its program the fixture."""
    from fire_engine.connections import Library

    program = home / "codex"
    program.write_text(f"#!/bin/zsh\nexport HOME={home}\n"
                       f"exec {ROOT}/.venv/bin/python {ROOT}/engine/tests/fake_apps/scratch_codex.py \"$@\"\n")
    program.chmod(0o700)
    status, said = Library(folder).connect("codex", program=str(program))
    assert status == 200, said


@contextlib.contextmanager
def _engine(port: int, root: Path, *, orca: bool):
    """One engine on the built page: with the scratch Orca, or with Codex connected directly and no Orca."""
    with socket.socket() as probe:
        if probe.connect_ex(("127.0.0.1", port)) == 0:
            pytest.fail(f"port {port} is busy")
    state, log = root / "state", root / "engine.log"
    state.mkdir(parents=True)
    # A short folder: a bridge's unix socket path must stay under 104 bytes.
    folder = Path(tempfile.mkdtemp(prefix="same-", dir="/tmp"))
    folder.chmod(0o700)
    env = {**os.environ, "HF_HUB_OFFLINE": "1", "TRANSFORMERS_OFFLINE": "1", "FIRE_STATE": str(state), "FIRE_DIR": str(folder),
           "FIRE_LIBRARY": "off", "FIRE_NO_OPEN": "1", "FIRE_WEB_DIST": str(APP / "dist")}
    for name in ("FIRE_ALLOWED_CHATS", "FIRE_PORT"):
        env.pop(name, None)
    if not orca:
        home = folder / "home"
        (home / ".codex").mkdir(parents=True)
        _connect(folder, home)
        env = {**{k: v for k, v in env.items() if not k.startswith(("ORCA_", "FIRE_ORCA_"))},
               "CODEX_HOME": str(home / ".codex"), "FIRE_ORCA_CONNECTED": "0"}
    with open(log, "w") as sink:
        proc = subprocess.Popen([str(ROOT / ".venv/bin/python"), "-m", "fire_engine", "--door", f"fire={port}", "--no-warm"],
                                cwd=ROOT / "engine", stdout=sink, stderr=subprocess.STDOUT, env=engine_env(env, world=orca),
                                start_new_session=True)
    try:
        for _ in range(240):
            try:
                with urllib.request.urlopen(f"http://127.0.0.1:{port}/api/tree", timeout=2) as response:
                    if response.status == 200:
                        break
            except OSError:
                time.sleep(0.5)
        else:
            pytest.fail(f"engine did not start; see {log}")
        yield f"http://127.0.0.1:{port}"
    finally:
        os.killpg(proc.pid, signal.SIGTERM)
        try:
            proc.wait(timeout=15)
        except subprocess.TimeoutExpired:
            os.killpg(proc.pid, signal.SIGKILL)
        shutil.rmtree(folder, ignore_errors=True)


def test_codex_connected_directly_shows_what_it_shows_through_orca(tmp_path):
    if not _in_world():
        pytest.skip("runs only inside a scratch Orca world with the Codex fixture (tools/scratch-orca.sh run …)")
    if not (APP / "dist/index.html").is_file():
        pytest.skip(f"{APP / 'dist'} is not built")
    chat = e2e_chats.launch(**e2e_chats.MAIN)
    shots = [os.environ["SAME_AS_ORCA_SHOTS"]] if os.environ.get("SAME_AS_ORCA_SHOTS") else []
    with _engine(PORT, tmp_path / "orca", orca=True) as orca, _engine(PORT + 1, tmp_path / "direct", orca=False) as direct:
        out = subprocess.run(["node", str(HERE / "same_as_orca_e2e.mjs"), orca, chat, direct, *shots],
                             cwd=ROOT, capture_output=True, text=True, timeout=400, env=os.environ)
    print(out.stdout[-12000:])
    print(out.stderr[-4000:], file=sys.stderr)
    assert out.returncode == 0, f"same_as_orca_e2e.mjs failed; engine logs in {tmp_path}"
