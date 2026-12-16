"""End-to-end: the real server (started through run.sh) + the real built page in headless bundled Chromium.

    cd <repo root> && .venv/bin/python -m pytest apps/fire/tests/e2e -q -s

What it does:
* makes Kokoro fake-mic clips (make_clips.py) in a temp dir, and one Swedish question in macOS's own Swedish voice
  (Alva; Kokoro speaks no Swedish) for the ``swedish`` scenario (v1's ears);
* starts ``run.sh --port 8849`` with FIRE_ALLOWED_CHATS = the run's own
  fresh Codex chat (e2e_chats.py), a temp FIRE_STATE (Voice ID is enrolled there, never in
  state/) and FIRE_NO_OPEN=1;
* runs browser_e2e.mjs (playwright-core + bundled Chromium) through every scenario;
* checks the server and its Nemotron child listen on 127.0.0.1:<port> only, and
  that no Orca token / oMLX key / OpenAI key appears in the server log or the
  driver output (the secrets are read into memory and never printed);
* stops the server.

Sends real turns into that fresh chat only (closed after the run). Skips when
Orca, node or web/dist is missing. Takes about 3 minutes.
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
import wave
from pathlib import Path

import pytest

HERE = Path(__file__).resolve().parent
APP = HERE.parents[1]  # apps/fire
ROOT = HERE.parents[3]  # the repo root: venvs, engine/
PORT = int(os.environ.get("FIRE_E2E_PORT", "8849"))
#: The browser_e2e scenarios to run (suites_for.py names them for a change, space- or comma-separated); unset: all.
SCENARIOS = os.environ.get("FIRE_E2E_SCENARIOS", "").replace(",", " ").split()
BASE = f"http://127.0.0.1:{PORT}"
from e2e_chats import allowed_chats, queue_follow_ups  # FIRE_E2E_CHAT, else a fresh Codex chat launched for this run (e2e_chats.py)
ORCA_RUNTIME = Path.home() / "Library/Application Support/orca/orca-runtime.json"
# A local model server's key, kept out of the logs when this machine has one (FIRE_E2E_OMLX_KEY: the key file's path).
OMLX_KEY = Path(os.environ.get("FIRE_E2E_OMLX_KEY") or os.devnull)


def _secrets() -> list[str]:
    found: list[str] = []
    try:
        token = json.loads(ORCA_RUNTIME.read_text()).get("authToken")
        if isinstance(token, str) and len(token) >= 8:
            found.append(token)
    except Exception:
        pass
    if not os.environ.get("FIRE_SCRATCH"):
        try:
            key = OMLX_KEY.read_text().strip()
            if len(key) >= 8:
                found.append(key)
        except OSError:
            pass
    key = os.environ.get("OPENAI_API_KEY", "")
    if len(key) >= 8:
        found.append(key)
    return found


#: The Swedish scenario's question (browser_e2e.mjs checks the words that come back).
SV_ASK = "Vad är huvudstaden i Frankrike? Svara med fem ord."


def _swedish_clip(clips: Path) -> None:
    """``ask_sv.wav``: the question in macOS's Swedish voice, with lead silence for cold Whisper and 50 s of trailing silence.
    Without Alva on this Mac no clip is made, and the scenario says so."""
    import numpy as np

    from make_clips import sil, write

    if "Alva" not in subprocess.run(["say", "-v", "?"], capture_output=True, text=True).stdout:
        return
    with tempfile.TemporaryDirectory() as tmp:
        aiff, wav = Path(tmp) / "sv.aiff", Path(tmp) / "sv.wav"
        subprocess.run(["say", "-v", "Alva", SV_ASK, "-o", str(aiff)], check=True)
        subprocess.run(["afconvert", "-f", "WAVE", "-d", "LEI16@16000", "-c", "1", str(aiff), str(wav)], check=True)
        with wave.open(str(wav), "rb") as clip:
            audio = np.frombuffer(clip.readframes(clip.getnframes()), dtype="<i2").astype(np.float32) / 32768.0
    # The fake mic starts its clock before the chosen Whisper worker loads. Give the language test
    # time to reach a ready recognizer on a cold start before it sends the question.
    write(clips / "ask_sv.wav", np.concatenate([sil(10.0), audio, sil(50.0)]))


def _port_free(port: int) -> bool:
    with socket.socket() as s:
        return s.connect_ex(("127.0.0.1", port)) != 0


def _get(path: str, timeout: float = 2.0) -> dict:
    with urllib.request.urlopen(f"{BASE}{path}", timeout=timeout) as r:  # noqa: S310 (local)
        return json.loads(r.read())


def _tree(pid: int) -> list[int]:
    pids = [pid]
    out = subprocess.run(["pgrep", "-P", str(pid)], capture_output=True, text=True).stdout.split()
    for child in out:
        pids.extend(_tree(int(child)))
    return pids


def _listening(pids: list[int]) -> list[str]:
    out = subprocess.run(
        ["lsof", "-nP", "-a", "-p", ",".join(map(str, pids)), "-iTCP", "-sTCP:LISTEN"],
        capture_output=True, text=True,
    ).stdout.splitlines()[1:]
    return sorted({line.split()[8] for line in out if len(line.split()) > 8})


@pytest.fixture(scope="module")
def server(tmp_path_factory):
    if not ORCA_RUNTIME.exists():
        pytest.skip("Orca is not running (no orca-runtime.json)")
    if shutil.which("node") is None:
        pytest.skip("needs node")
    web_dist = Path(os.environ.get("FIRE_WEB_DIST") or APP / "dist")  # relative = to the repo root
    if not (web_dist if web_dist.is_absolute() else ROOT / web_dist).joinpath("index.html").is_file():
        pytest.skip(f"{web_dist} is not built (run setup.sh)")
    if not (ROOT / "node_modules/playwright-core").is_dir():
        pytest.skip("playwright-core missing (npm ci at the repo root)")
    if not _port_free(PORT):
        pytest.fail(f"port {PORT} is busy; stop whatever holds it (lsof -nP -iTCP:{PORT} -sTCP:LISTEN)")

    root = tmp_path_factory.mktemp("fire-e2e")
    clips, state, log = root / "clips", root / "state", root / "server.log"
    subprocess.run(
        [str(ROOT / ".venv/bin/python"), str(HERE / "make_clips.py"), str(clips)],
        check=True, capture_output=True, cwd=ROOT / "engine",
        env={**os.environ, "HF_HUB_OFFLINE": "1", "TRANSFORMERS_OFFLINE": "1"},
    )
    if not SCENARIOS or "swedish" in SCENARIOS:
        _swedish_clip(clips)
    queue_follow_ups()  # the steer and queue scenarios expect a queued card
    allowed = allowed_chats()  # launches the run's chat (once), after the skips above
    env = {
        **os.environ,
        "FIRE_ALLOWED_CHATS": allowed,
        "FIRE_STATE": str(state),
        "FIRE_NO_OPEN": "1",
    }
    env.pop("FIRE_PORT", None)
    with open(log, "wb") as sink:
        proc = subprocess.Popen(
            [str(APP / "run.sh"), "--port", str(PORT)],
            stdout=sink, stderr=subprocess.STDOUT, env=env, start_new_session=True,
        )
    try:
        deadline = time.monotonic() + 120
        while True:
            try:
                health = _get("/api/health", timeout=5)
                if "kokoro" in health.get("warm", {}):
                    break
            except Exception:
                pass
            if proc.poll() is not None or time.monotonic() > deadline:
                raise RuntimeError(f"server did not come up; see {log}")
            time.sleep(0.5)
        if not health["orca"]["reachable"]:
            pytest.skip("Orca is not reachable")
        yield {"proc": proc, "clips": clips, "state": state, "log": log}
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


def test_binds_loopback_only(server):
    addresses = _listening(_tree(server["proc"].pid))
    assert addresses == [f"127.0.0.1:{PORT}"], addresses


def test_browser_end_to_end(server):
    result = subprocess.run(
        ["node", str(HERE / "browser_e2e.mjs"), BASE, str(server["clips"]), *SCENARIOS],
        capture_output=True, text=True, timeout=1800,
    )
    output = result.stdout + result.stderr
    secrets = _secrets()
    leaked = [i for i, s in enumerate(secrets) if s in output]
    assert not leaked, "a secret appeared in the browser driver output"
    print(output)
    assert result.returncode == 0, "browser end-to-end checks failed (see output above)"
    # Voice ID was enrolled into the temp state root, never into state/ (when the enrol scenario ran).
    if not SCENARIOS or "enrol" in SCENARIOS:
        assert (server["state"] / "voice_id").is_dir()


def test_no_secrets_in_server_log(server):
    text = server["log"].read_text(errors="replace")
    assert "Fire listening on" in text
    leaked = [i for i, s in enumerate(_secrets()) if s in text]
    assert not leaked, "a secret appeared in the server log"


if __name__ == "__main__":
    sys.exit(pytest.main([__file__, "-q", "-s"]))
