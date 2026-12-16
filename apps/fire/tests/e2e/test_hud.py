"""Run the HUD against the real engine on FIRE_HUD_E2E_PORT (default 8950, and the next port for a second door) with
isolated fixture chats. HUD v1: picking a chat, the reply heard in the HUD, the HUD held until it ends
(hud_v1_e2e.mjs), and WebKit screenshots of the picker in HUD_SHOTS."""
import os
import socket
import subprocess
import time
import urllib.request
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[3]
PORT = int(os.environ.get("FIRE_HUD_E2E_PORT", "8950"))


def test_hud(tmp_path):
    dist = Path(os.environ.get("FIRE_WEB_DIST", ROOT / "apps/fire/dist")).resolve()
    assert (dist / "hud.html").is_file(), f"Build the HUD into {dist} first"
    for port in (PORT, PORT + 1):  # Fire's door, and another door on the same mic lease (hud_engine.py)
        with socket.socket() as probe:
            assert probe.connect_ex(("127.0.0.1", port)) != 0, f"Fixture port {port} is occupied"
    with (tmp_path / "engine.log").open("w+") as log:
        engine = subprocess.Popen([ROOT / ".venv/bin/python", HERE / "hud_engine.py", dist],
                                  stdout=log, stderr=subprocess.STDOUT)
        try:
            for _ in range(150):
                if engine.poll() is not None:
                    log.seek(0)
                    raise RuntimeError(log.read())
                try:
                    with urllib.request.urlopen(f"http://127.0.0.1:{PORT}/hud", timeout=1):
                        break
                except OSError:
                    time.sleep(.2)
            else:
                raise RuntimeError("Fixture engine did not start")
            shots = os.environ.get("HUD_SHOTS", str(tmp_path / "shots"))
            subprocess.run(["node", "--max-old-space-size=768", HERE / "hud_e2e.mjs", shots],
                           cwd=ROOT, check=True, timeout=240)
        finally:
            engine.terminate()
            engine.wait(timeout=10)
