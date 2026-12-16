"""Alpha's one setup page in its states, on setup_preview.py's machines (a real engine each, in scratch folders; the
agent apps and the downloads are stand-ins): two apps found, one that needs a sign-in, none found, six found, one
connecting, one connected; at 1440 x 900 and in a narrow window; and a Danish one with forty made-up themes, for the
panel's sizes, the theme list, the language add-on and the line for the person's AI.
``plain_setup_e2e.mjs`` reads the page and leaves a picture of each state in ``FIRE_PLAIN_SHOTS`` (default: a temp
folder). ``plain_done_e2e.mjs`` then goes through setup to its end on first_run_engine.py in alpha, with Echo (no agent, no
tokens): Connect, Done, and then no chat exists, no message was sent and the microphone is off. Ports from ``FIRE_PLAIN_PORT`` (default 8951), six of them.
"""

from __future__ import annotations

import json
import os
import shutil
import signal
import subprocess
import tempfile
import time
import urllib.request
from pathlib import Path

import pytest

import made_up_themes
from test_first_run import SKELETON

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[3]
PORT = int(os.environ.get("FIRE_PLAIN_PORT", "8951"))
BASES = [f"http://127.0.0.1:{PORT + i}" for i in (0, 1, 2, 3, 5)]  # the fifth is the second test's


def _up(base: str) -> bool:
    try:
        with urllib.request.urlopen(f"{base}/api/health", timeout=2):
            return True
    except OSError:
        return False


@pytest.fixture(scope="module")
def machines(tmp_path_factory):
    if shutil.which("node") is None:
        pytest.skip("needs Node (the browser script)")
    if not (ROOT / "apps/fire/dist/index.html").is_file():
        pytest.skip("Fire's page is not built")
    if any(_up(base) for base in BASES):
        pytest.fail(f"a port from {PORT} on is busy")
    themes = tmp_path_factory.mktemp("themes")
    made_up_themes.write(themes)
    preview = [str(ROOT / ".venv/bin/python"), str(HERE / "setup_preview.py"), "--port"]
    env = {**os.environ, "FIRE_TEST_JOIN_S": "4", "FIRE_TEST_DOWNLOAD_S": "20"}
    procs = [subprocess.Popen([*preview, str(PORT), "--machines", "two,sign-in,none,many"], cwd=ROOT, env=env),
             subprocess.Popen([*preview, str(PORT + 5), "--machines", "danish", "--themes", str(themes)], cwd=ROOT, env=env)]
    try:
        deadline = time.monotonic() + 100
        while not all(_up(base) for base in BASES):
            if any(proc.poll() is not None for proc in procs) or time.monotonic() > deadline:
                pytest.fail("the preview machines did not come up")
            time.sleep(0.3)
        yield BASES
    finally:
        for proc in procs:
            proc.send_signal(signal.SIGTERM)
        for proc in procs:
            proc.wait(timeout=60)


def test_the_plain_page_in_each_state(machines, tmp_path):
    shots = os.environ.get("FIRE_PLAIN_SHOTS") or str(tmp_path / "shots")
    result = subprocess.run(["node", "--max-old-space-size=768", str(HERE / "plain_setup_e2e.mjs"), *machines, shots],
                            capture_output=True, text=True, timeout=420)
    print(result.stdout + result.stderr)
    assert result.returncode == 0, "the plain setup page failed (see output above)"


def test_after_connect_and_done_nothing_has_begun_by_itself(tmp_path):
    if shutil.which("node") is None or not (ROOT / "apps/fire/dist/index.html").is_file():
        pytest.skip("needs Node and Fire's built page")
    base = f"http://127.0.0.1:{PORT + 4}"
    if _up(base):
        pytest.fail(f"port {PORT + 4} is busy")
    (tmp_path / "state").mkdir()
    shutil.copytree(SKELETON, tmp_path / "library/echo")
    bridge = tmp_path / "library/echo/bridge.py"  # Echo without its sample chat: an app nobody has chatted in yet
    sample = 'self.chats = [AppChat(check_chat, "Fire check", check_folder, check=True),\n                      AppChat("hello", "Say hello to Echo", check_folder)]'
    assert sample in bridge.read_text()
    bridge.write_text(bridge.read_text().replace(sample, 'self.chats = [AppChat(check_chat, "Fire check", check_folder, check=True)]'))
    folder = Path(tempfile.mkdtemp(prefix="plain-", dir="/tmp"))  # short: the toy bridge's socket path stays < 104 bytes
    nowhere = tmp_path / "no-orca"
    env = {**os.environ, "FIRE_EDITION": "alpha", "HF_HUB_OFFLINE": "1", "TRANSFORMERS_OFFLINE": "1", "FIRE_NO_OPEN": "1",
           "FIRE_STATE": str(tmp_path / "state"), "FIRE_WEB_DIST": str(ROOT / "apps/fire/dist"), "FIRE_DIR": str(folder),
           "FIRE_ORCA_RUNTIME": str(nowhere / "orca-runtime.json"), "FIRE_ORCA_APPS": str(nowhere / "Orca.app"),
           "FIRE_TEST_LIBRARY": str(tmp_path / "library"), "FIRE_BOXES_ADOPT": "0",
           "FIRE_TEST_MAC": json.dumps({"chip": "Apple M4", "memoryGb": 16, "languages": ["en-US"]}), "FIRE_TEST_DOWNLOAD_S": "12"}
    for key in ("FIRE_PORT", "FIRE_ALLOWED_CHATS", "FIRE_LIBRARY"):
        env.pop(key, None)
    with open(tmp_path / "engine.log", "wb") as log:
        proc = subprocess.Popen([str(ROOT / ".venv/bin/python"), str(HERE / "first_run_engine.py"), "--door", f"fire={PORT + 4}",
                                 "--no-warm"], cwd=ROOT / "engine", stdout=log, stderr=subprocess.STDOUT, env=env,
                                start_new_session=True)
    try:
        deadline = time.monotonic() + 60
        while not _up(base):
            if proc.poll() is not None or time.monotonic() > deadline:
                pytest.fail(f"the engine did not come up; see {tmp_path / 'engine.log'}")
            time.sleep(0.3)
        shots = os.environ.get("FIRE_PLAIN_SHOTS") or str(tmp_path / "shots")
        result = subprocess.run(["node", "--max-old-space-size=512", str(HERE / "plain_done_e2e.mjs"), base, shots],
                                capture_output=True, text=True, timeout=200)
        print(result.stdout + result.stderr)
        assert result.returncode == 0, "setup to its end failed (see output above)"
    finally:
        os.killpg(proc.pid, signal.SIGTERM)
        proc.wait(timeout=20)
        shutil.rmtree(folder, ignore_errors=True)
