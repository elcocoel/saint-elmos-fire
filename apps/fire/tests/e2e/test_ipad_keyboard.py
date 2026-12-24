"""The iPad's keyboard never changes Fire's layout: headless WebKit as an iPad, two panes, the keyboard's height taken
from the page (ipad_keyboard_e2e.mjs), against the UI gate's fixture engine (fixture chats, no Orca, no models)."""
import os
import shutil
import socket
import subprocess
import sys
import time
import urllib.request
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[4]
DIST = Path(os.environ.get("FIRE_WEB_DIST") or ROOT / "apps/fire/dist")


def _free_port() -> int:
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        return probe.getsockname()[1]


@pytest.fixture(scope="module")
def fixture_engine(tmp_path_factory):
    if shutil.which("node") is None:
        pytest.skip("needs Node (the browser script)")
    dist = DIST if DIST.is_absolute() else ROOT / DIST
    if not (dist / "index.html").is_file():
        pytest.skip(f"{dist} is not built")
    port = _free_port()
    log = tmp_path_factory.mktemp("ipad-keyboard") / "engine.log"
    env = {**os.environ, "HF_HUB_OFFLINE": "1", "TRANSFORMERS_OFFLINE": "1", "FIRE_NO_OPEN": "1"}
    # fixture_engine.py fences itself (tools/engine_env.py) and takes a scratch home before the engine reads anything
    with open(log, "wb") as sink:
        proc = subprocess.Popen([sys.executable, str(ROOT / "tools/ui-gate/fixture_engine.py"), str(ROOT), str(dist), str(port)],
                                stdout=sink, stderr=subprocess.STDOUT, env=env, start_new_session=True)
    base = f"http://127.0.0.1:{port}"
    try:
        deadline = time.monotonic() + 60
        while True:
            try:
                urllib.request.urlopen(f"{base}/api/health", timeout=2).read()
                break
            except Exception:
                if proc.poll() is not None or time.monotonic() > deadline:
                    raise RuntimeError(f"the fixture engine did not come up; see {log}")
                time.sleep(0.3)
        yield base
    finally:
        proc.terminate()
        try:
            proc.wait(timeout=10)
        except subprocess.TimeoutExpired:
            proc.kill()


def test_the_keyboard_keeps_the_ipads_layout(fixture_engine):
    driver = Path(__file__).with_name("ipad_keyboard_e2e.mjs")
    subprocess.run(["node", "--max-old-space-size=768", str(driver), fixture_engine], check=True, timeout=300)


def test_the_chat_keeps_its_room_beside_the_list_and_a_page(fixture_engine):
    driver = Path(__file__).with_name("ipad_upright_e2e.mjs")
    subprocess.run(["node", "--max-old-space-size=768", str(driver), fixture_engine], check=True, timeout=300)
