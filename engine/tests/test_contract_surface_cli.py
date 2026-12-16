"""The contract's surface.mjs, run as AGENCY.md says (``node surface.mjs state`` from the installed guide folder), finds
the installed app's folder on the Mac, Windows and Linux (connect/app-folder.mjs) and talks to its engine."""
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import shutil
import subprocess
import threading

import pytest

from fire_engine.homes.connect import ConnectFolder

TOKEN = "ab" * 32


@pytest.fixture
def engine():
    seen = []

    class Door(BaseHTTPRequestHandler):
        def do_GET(self):
            seen.append((self.path, self.headers.get("Authorization")))
            body = json.dumps({"doors": ["fire"], "door": "fire"}).encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, *args):
            pass

    server = ThreadingHTTPServer(("127.0.0.1", 0), Door)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    yield server.server_address[1], seen
    server.shutdown()


@pytest.mark.skipif(shutil.which("node") is None, reason="needs Node")
@pytest.mark.parametrize("system", ["darwin", "win32", "linux"])
def test_one_plain_invocation_finds_the_app_on_each_system(tmp_path, engine, system):
    port, seen = engine
    guide = ConnectFolder.assemble(tmp_path / "data").install(f"http://127.0.0.1:{port}")
    assert (guide / "surface.mjs").is_file() and (guide / "app-folder.mjs").is_file()  # they ship together
    home = tmp_path / "home"
    env = {"PATH": os.environ["PATH"], "HOME": str(home), "USERPROFILE": str(home)}
    if system == "darwin":
        app = home / "Library/Application Support/Fire"
    elif system == "win32":
        app, env["LOCALAPPDATA"] = tmp_path / "local/Fire", str(tmp_path / "local")
    else:
        app, env["XDG_DATA_HOME"] = tmp_path / "xdg/Fire", str(tmp_path / "xdg")
    app.mkdir(parents=True)
    (app / "port").write_text(f"{port}\n")
    (app / "agent-token").write_text(TOKEN + "\n")
    stand_in = tmp_path / "system.mjs"  # Node on that system
    stand_in.write_text(f"Object.defineProperty(process, 'platform', {{ value: {system!r} }});\n")
    run = subprocess.run(["node", "--import", stand_in.as_uri(), "surface.mjs", "state"], cwd=guide, env=env,
                         capture_output=True, text=True, timeout=30)
    assert run.returncode == 0, run.stderr
    assert json.loads(run.stdout) == {"doors": ["fire"], "door": "fire"}
    assert seen == [("/api/surface", f"Bearer {TOKEN}")]


@pytest.mark.skipif(shutil.which("node") is None, reason="needs Node")
def test_fire_dir_still_wins(tmp_path, engine):
    port, seen = engine
    guide = ConnectFolder.assemble(tmp_path / "data").install(f"http://127.0.0.1:{port}")
    app = tmp_path / "elsewhere"
    app.mkdir()
    (app / "port").write_text(str(port))
    (app / "agent-token").write_text(TOKEN)
    run = subprocess.run(["node", "surface.mjs", "state"], cwd=guide, capture_output=True, text=True, timeout=30,
                         env={"PATH": os.environ["PATH"], "HOME": str(tmp_path / "nohome"), "FIRE_DIR": str(app)})
    assert run.returncode == 0, run.stderr
    assert seen == [("/api/surface", f"Bearer {TOKEN}")]
