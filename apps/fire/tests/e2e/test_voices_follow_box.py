"""The voice chip follows the box chosen in Voice settings, on a fresh install.

With Fish picked, the chip must not offer the voices of Kitten, Kokoro, Chatterbox and VoxCPM2 while Kokoro
speaks and nothing says so. A box that can't speak lists none of anyone else's voices, and one line says
why, in the engine's own words, and which voice speaks meanwhile.

* starts ``voices_follow_box_engine.py --door fire=<port>`` (FIRE_VOICES_BOX_PORT, default 19181): the real engine
  with no Orca, the contract's fixture home (no agent, no tokens), a temp FIRE_STATE and Fire's build
  (FIRE_WEB_DIST); Fish installed with no voice, VoxCPM2 held mid-download (the launcher's stand-ins);
* runs ``voices_follow_box_e2e.mjs``: on Fish's box and on VoxCPM2's, the chip opens with no voice row and no other
  engine's voice, its line carries the box's reason and names the voice speaking (Kitten's), the chip names it too;
  on Kitten's own box the chip lists Kitten's voices and no line. VOICES_SHOTS=<folder> keeps a capture of each.

No Orca chat is launched, so this suite runs on any machine with Kitten's box installed.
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
ROOT = APP.parents[1]
PORT = int(os.environ.get("FIRE_VOICES_BOX_PORT", "19181"))
BASE = f"http://127.0.0.1:{PORT}"
GRANTS = ["see", "drive", "answer", "settings", "manage", "files", "edit"]
#: VoxCPM2's download, held where a fresh install might find it.
HELD = [{"id": "voxcpm2", "state": "downloading", "bytesDone": 912_000_000, "bytesTotal": 2_280_000_000}]


def _port_free(port: int) -> bool:
    with socket.socket() as probe:
        return probe.connect_ex(("127.0.0.1", port)) != 0


def _get(path: str):
    with urllib.request.urlopen(f"{BASE}{path}", timeout=5) as response:
        return json.loads(response.read())


def _register_fixture(root: Path) -> None:
    """The contract's fixture home in full mode, run by Fire from its recipe (as test_no_orca.py registers it)."""
    homes = root / "homes"
    homes.mkdir(mode=0o700, exist_ok=True)
    folder = root / "scratch" / "fx"
    folder.mkdir(parents=True, exist_ok=True)
    entry = {"id": "fx", "name": "Fixture", "agent": "fixture", "profile": "saint-elmo/1.0", "protocolVersions": ["1.1.0"],
             "recipe": {"command": [str(ROOT / ".venv/bin/python"), "-m", "saint_elmo_kit.fixture_home", "--folder", str(folder),
                                    "--mode", "full", "--id", "fx", "--delta-ms", "30"],
                        "cwd": str(ROOT / "engine"), "log": str(root / "fx-bridge.log")},
             "check": {"folder": str(folder), "chat": "fixture-check", "model": "fixture-small", "permission": "ask"},
             "grants": GRANTS, "grantText": "all five lines"}
    fd = os.open(homes / "fx.json", os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w") as handle:
        json.dump(entry, handle)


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
    root = tmp_path_factory.mktemp("voices-follow-box-e2e")
    state, log, fish = root / "state", root / "engine.log", root / "fish-voices"
    state.mkdir()
    fish.mkdir()
    folder = Path(tempfile.mkdtemp(prefix="voicebox-", dir="/tmp"))  # a short path: the bridge's unix socket
    os.chmod(folder, 0o700)
    nowhere = root / "no-orca"
    env = {**os.environ, "HF_HUB_OFFLINE": "1", "TRANSFORMERS_OFFLINE": "1", "FIRE_STATE": str(state),
           "FIRE_NO_OPEN": "1", "FIRE_WEB_DIST": str(web_dist), "FIRE_DIR": str(folder),
           "FIRE_ORCA_RUNTIME": str(nowhere / "orca-runtime.json"), "FIRE_ORCA_APPS": str(nowhere / "Orca.app"),
           "FIRE_LIBRARY": "off", "FIRE_BOXES_ADOPT": "0", "FIRE_FISH_VOICES": str(fish),
           "FIRE_TEST_DOWNLOADS": json.dumps(HELD)}
    for key in ("FIRE_PORT", "FIRE_ALLOWED_CHATS"):
        env.pop(key, None)
    with open(log, "wb") as sink:
        proc = subprocess.Popen([str(ROOT / ".venv/bin/python"), str(HERE / "voices_follow_box_engine.py"),
                                 "--door", f"fire={PORT}"], cwd=ROOT / "engine", stdout=sink, stderr=subprocess.STDOUT,
                                env=env, start_new_session=True)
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
        _register_fixture(folder)
        deadline = time.monotonic() + 300
        while True:
            homes = {h["id"]: h for h in _get("/api/homes")["homes"]}
            if homes.get("fx", {}).get("state") == "connected":
                break
            if proc.poll() is not None or time.monotonic() > deadline:
                raise RuntimeError(f"the fixture home did not connect ({homes.get('fx')}); see {log}")
            time.sleep(0.5)
        yield {"log": log}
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


def test_the_engine_lists_only_the_boxs_voices(engine):
    """The routes, before the page: none of another engine's voices behind Fish's or VoxCPM2's name."""
    for box, label in (("fish_unified_pvad", "Fish Audio Drama 3"), ("voxcpm2_unified_pvad", "VoxCPM2")):
        body = _get(f"/api/chats/fx~fixture-history/speech?pipeline={box}")
        assert body["voices"] == [], f"{box}: {len(body['voices'])} voices of other engines"
        assert body["waiting"]["label"] == label and body["waiting"]["speaking"]["engine"] == "kitten"
    assert _get("/api/chats/fx~fixture-history/speech?pipeline=voxcpm2_unified_pvad")["waiting"]["download"] == HELD[0]
    kitten = _get("/api/chats/fx~fixture-history/speech?pipeline=kitten_unified_pvad")
    assert kitten["waiting"] is None and {v["engine"] for v in kitten["voices"]} == {"kitten"}


def test_the_chip_says_why_and_who_speaks(engine):
    result = subprocess.run(["node", "--max-old-space-size=512", str(HERE / "voices_follow_box_e2e.mjs"), BASE],
                            capture_output=True, text=True, timeout=240)
    print(result.stdout + result.stderr)
    assert result.returncode == 0, "voice chip checks failed (see output above)"


if __name__ == "__main__":  # pragma: no cover
    sys.exit(pytest.main([__file__, "-q"]))
