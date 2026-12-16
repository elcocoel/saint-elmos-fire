"""The first run on a fresh Fire, end to end on the real engine and Fire's page.

* starts ``first_run_engine.py --door fire=<port> --no-warm`` (FIRE_FIRST_RUN_PORT, default 8900): the real engine on a
  scratch Fire folder with nothing connected, Orca pointed at nothing, a temp FIRE_STATE and Fire's build
  (FIRE_WEB_DIST); no voice box installed until the first run downloads it (the downloads seam, stubbed with its
  agreed shape); one shipped app found (Echo, the guide's toy app: no agent, no tokens); a 16 GB Mac whose first
  language is Swedish;
* runs ``first_run_e2e.mjs``: setup opens on its own, page one shows the machine, languages and downloads, and page two
  connects Echo and keeps the chosen appearance. Continue connects and
  setup stays until Done; then no chat was started, nothing was sent and the microphone is off. The person opens a chat and types. After setup, the rail, ``?first-run`` and Voice settings can open it again with the saved choices.

Echo is the only app the fixture can connect. The voice turn uses the local speech runtime.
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

import pytest

HERE = Path(__file__).resolve().parent
APP = HERE.parents[1]  # apps/fire
ROOT = APP.parents[1]  # the repo root
SKELETON = ROOT / "packages/saint-elmo-contract/connect/examples/skeleton-py"
PORT = int(os.environ.get("FIRE_FIRST_RUN_PORT", "8900"))
BASE = f"http://127.0.0.1:{PORT}"
MAC = {"chip": "Apple M4", "memoryGb": 16, "languages": ["sv-SE", "en-US"]}


def _port_free(port: int) -> bool:
    with socket.socket() as probe:
        return probe.connect_ex(("127.0.0.1", port)) != 0


def _get(path: str):
    with urllib.request.urlopen(f"{BASE}{path}", timeout=5) as response:
        return json.loads(response.read())


#: The pipeline the browser script ends on (English on 16 GB, Medium: Nemotron Unified + Chatterbox).
SPEAKS = "chatterbox_unified_pvad"


def _speech_ready(env: dict) -> None:
    """The script turns the voice on, which runs this machine's own speech runtime (the ears' and the voice's models and
    their environment): no stub can stand in for it. Said up front, by name, never as a cascade of failed checks. A
    release archive has no engine/models and no .venv-asr-latest: point the engine at a checkout's with FIRE_MODELS
    and FIRE_ASR_LATEST_PYTHON (the engine's own settings), as the archive's .venv is linked in."""
    probe = ("from fire_engine.stacks import resolve_stack; import json; "
             f"print(json.dumps(resolve_stack({SPEAKS!r}).availability()))")
    found = subprocess.run([str(ROOT / ".venv/bin/python"), "-c", probe], cwd=ROOT / "engine", env=env,
                           capture_output=True, text=True, timeout=60)
    try:
        ready, reason = json.loads(found.stdout.strip().splitlines()[-1])
    except (IndexError, ValueError):
        ready, reason = False, (found.stderr.strip().splitlines() or ["the engine couldn't say"])[-1]
    if not ready:
        pytest.fail(f"this machine can't speak {SPEAKS}: {reason} (set FIRE_MODELS and FIRE_ASR_LATEST_PYTHON "
                    "to a checkout's engine/models and .venv-asr-latest/bin/python)", pytrace=False)


@pytest.fixture(scope="module")
def engine(tmp_path_factory):
    if shutil.which("node") is None:
        pytest.skip("needs Node (the browser script)")
    web_dist = Path(os.environ.get("FIRE_WEB_DIST") or APP / "dist")
    web_dist = web_dist if web_dist.is_absolute() else ROOT / web_dist
    if not (web_dist / "index.html").is_file():
        pytest.skip(f"{web_dist} is not built")
    if not _port_free(PORT):
        pytest.fail(f"port {PORT} is busy; stop whatever holds it (lsof -nP -iTCP:{PORT} -sTCP:LISTEN)")
    root = tmp_path_factory.mktemp("first-run-e2e")
    state, log, library = root / "state", root / "engine.log", root / "library"
    state.mkdir()
    (root / "home").mkdir()
    shutil.copytree(SKELETON, library / "echo")  # Echo's shipped connection: the guide's toy bridge
    # A short folder: the toy bridge's unix socket path must stay under 104 bytes.
    folder = Path(tempfile.mkdtemp(prefix="firstrun-", dir="/tmp"))
    os.chmod(folder, 0o700)
    nowhere = root / "no-orca"  # Orca's runtime file and app bundle: neither exists
    env = {**os.environ, "HF_HUB_OFFLINE": "1", "TRANSFORMERS_OFFLINE": "1", "FIRE_STATE": str(state),
           "FIRE_NO_OPEN": "1", "FIRE_WEB_DIST": str(web_dist), "FIRE_DIR": str(folder),
           "FIRE_ORCA_RUNTIME": str(nowhere / "orca-runtime.json"), "FIRE_ORCA_APPS": str(nowhere / "Orca.app"),
           "FIRE_TEST_LIBRARY": str(library), "FIRE_TEST_MAC": json.dumps(MAC),
           "FIRE_TEST_DOWNLOAD_S": "4",
           # Nothing is really downloaded: the first launch's own downloads and the adoption of what's on disk stay off (a
           # clean archive otherwise installed the core box and Kitten from the network during the test).
           "FIRE_BOXES_ADOPT": "0"}
    for key in ("FIRE_PORT", "FIRE_ALLOWED_CHATS", "FIRE_LIBRARY"):
        env.pop(key, None)
    _speech_ready(env)
    with open(log, "wb") as sink:
        proc = subprocess.Popen([str(ROOT / ".venv/bin/python"), str(HERE / "first_run_engine.py"), "--door", f"fire={PORT}",
                                 "--no-warm"], cwd=ROOT / "engine", stdout=sink, stderr=subprocess.STDOUT, env=env,
                                start_new_session=True)
    try:
        deadline = time.monotonic() + 60
        while True:
            try:
                _get("/api/health")
                break
            except Exception:
                pass
            if proc.poll() is not None or time.monotonic() > deadline:
                raise RuntimeError(f"the engine did not come up; see {log}")
            time.sleep(0.3)
        yield {"log": log, "folder": folder}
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
        shutil.rmtree(folder, ignore_errors=True)


def test_the_engine_sees_a_fresh_fire(engine):
    """Nothing connected, no box installed, Echo found, Orca nowhere: the first run's facts say fresh, and the chooser
    preselects the Mac's own language as needed, at medium use, its set built boxes only."""
    plan = _get("/api/first-run")
    assert plan["fresh"] is True and plan["mac"] == MAC and plan["language"] == "SV"
    chooser = _get("/api/first-run/chooser")
    assert chooser["need"] == ["SV"] and chooser["nice"] == [] and chooser["level"] == "medium" and chooser["budget"] == "8 GB"
    built = {o["id"] for o in chooser["options"] if o["built"]}
    assert chooser["optimized"] and set(chooser["optimized"]) <= built, chooser["optimized"]
    assert chooser["choice"]["pipeline"] and chooser["choice"]["downloads"] == chooser["optimized"]
    homes = _get("/api/homes")["homes"]
    assert [(h["id"], h["state"]) for h in homes] == [("echo", "available")]
    assert not any(row["installed"] for row in _get("/api/voice-boxes")["boxes"])


def test_the_first_run_end_to_end(engine):
    result = subprocess.run(["node", "--max-old-space-size=512", str(HERE / "first_run_e2e.mjs"), BASE],
                            capture_output=True, text=True, timeout=300)
    print(result.stdout + result.stderr)
    assert result.returncode == 0, "first-run checks failed (see output above)"


def test_it_left_the_install_set_up(engine):
    """After it: Echo connected, the pick installed and remembered, so it never opens by itself again."""
    assert _get("/api/first-run")["fresh"] is False
    assert {h["id"]: h["state"] for h in _get("/api/homes")["homes"]}["echo"] == "connected"
    chooser = _get("/api/first-run/chooser")
    assert chooser["need"] == ["EN"] and chooser["nice"] == [] and chooser["level"] == "medium", "what was chosen is remembered"
    installed = {row["id"] for row in _get("/api/voice-boxes")["boxes"] if row["installed"]}
    assert installed and set(chooser["choice"]["ears"] + chooser["choice"]["voices"]) <= installed, installed


if __name__ == "__main__":  # pragma: no cover
    sys.exit(pytest.main([__file__, "-q"]))
