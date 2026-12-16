"""The themes the user makes, end to end on the real engine, Fire's page and another app's: the window's actions and
themes driven the way a connected agent drives them (POST /api/surface).

* starts ``first_run_engine.py --door fire=<port> --door <other>=<port+1> --no-warm`` (FIRE_THEMES_PORT, default 8920):
  the real engine on a scratch Fire folder, Orca pointed at nothing, Echo (the guide's toy app: no agent, no
  tokens) connected; Fire's build (FIRE_WEB_DIST) and that of the first
  app in this checkout that keeps a door (apps/<app>/door/door.json; skipped without one);
* runs ``themes_e2e.mjs``: a theme switched and undone; a Coca-Cola theme made (nudged, kept, on screen), seen in
  the other app's theme menu, made metallic (the material layer on), undone (the last version back), still there on a reload;
  a hundred chats started in one call and undone in one; three more laid out with the first by explicit
  id in a 2 × 2 grid, with an overlapping focus call, one undo;
  the theme removed everywhere; no console error and no failed request on either page.

No Orca chat is launched and no model is loaded. The user's setup is never touched: every folder is a scratch one.
"""

from __future__ import annotations

import json
import os
import re
import shutil
import signal
import socket
import stat
import subprocess
import tempfile
import time
import urllib.request
from pathlib import Path

import pytest

HERE = Path(__file__).resolve().parent
APP = HERE.parents[1]  # apps/fire
ROOT = APP.parents[1]  # the repo root
SKELETON = ROOT / "packages/saint-elmo-contract/connect/examples/skeleton-py"
PORT = int(os.environ.get("FIRE_THEMES_PORT", "8920"))
BASE = f"http://127.0.0.1:{PORT}"
OTHER_PORT = int(os.environ.get("FIRE_THEMES_OTHER_PORT", PORT + 1))
OTHER = f"http://127.0.0.1:{OTHER_PORT}"
MAC = {"chip": "Apple M4", "memoryGb": 16, "languages": ["en-US"]}


def _port_free(port: int) -> bool:
    with socket.socket() as probe:
        return probe.connect_ex(("127.0.0.1", port)) != 0


def _call(path: str, body: dict | None = None):
    data = None if body is None else json.dumps(body).encode()
    request = urllib.request.Request(f"{BASE}{path}", data=data, headers={"Origin": BASE, "Content-Type": "application/json"},
                                     method="GET" if body is None else "POST")
    with urllib.request.urlopen(request, timeout=10) as response:
        return json.loads(response.read())


def _built(variable: str, default: Path) -> Path:
    dist = Path(os.environ.get(variable) or default)
    dist = dist if dist.is_absolute() else ROOT / dist
    if not (dist / "index.html").is_file():
        pytest.skip(f"{dist} is not built")
    return dist


@pytest.fixture(scope="module")
def engine(tmp_path_factory):
    if shutil.which("node") is None:
        pytest.skip("needs Node (the browser script)")
    fire_dist = _built("FIRE_WEB_DIST", APP / "dist")
    other = next(iter(sorted(ROOT.glob("apps/*/door/door.json"))), None)
    if other is None:
        pytest.skip("needs a second app with a door in this checkout (apps/<app>/door/door.json)")
    door = json.loads(other.read_text())
    other_env = door.get("page_env") or f"FIRE_{door['name'].upper()}_WEB_DIST"
    other_dist = _built(other_env, ROOT / door["page"])
    for port in (PORT, OTHER_PORT):
        if not _port_free(port):
            pytest.fail(f"port {port} is busy; stop whatever holds it (lsof -nP -iTCP:{port} -sTCP:LISTEN)")
    root = tmp_path_factory.mktemp("themes-e2e")
    state, log, library = root / "state", root / "engine.log", root / "library"
    state.mkdir()
    (root / "home").mkdir()
    shutil.copytree(SKELETON, library / "echo")
    folder = Path(tempfile.mkdtemp(prefix="themes-", dir="/tmp"))  # short: the toy bridge's socket path stays < 104 bytes
    os.chmod(folder, 0o700)
    nowhere = root / "no-orca"
    env = {**os.environ, "HF_HUB_OFFLINE": "1", "TRANSFORMERS_OFFLINE": "1", "FIRE_STATE": str(state),
           "FIRE_NO_OPEN": "1", "FIRE_WEB_DIST": str(fire_dist), other_env: str(other_dist),
           "FIRE_DIR": str(folder), "FIRE_ORCA_RUNTIME": str(nowhere / "orca-runtime.json"),
           "FIRE_ORCA_APPS": str(nowhere / "Orca.app"), "FIRE_TEST_LIBRARY": str(library),
           "FIRE_TEST_MAC": json.dumps(MAC), "FIRE_TEST_DOWNLOAD_S": "2"}
    for key in ("FIRE_PORT", "FIRE_ALLOWED_CHATS", "FIRE_LIBRARY"):
        env.pop(key, None)
    with open(log, "wb") as sink:
        proc = subprocess.Popen([str(ROOT / ".venv/bin/python"), str(HERE / "first_run_engine.py"), "--door", f"fire={PORT}",
                                 "--door", f"{door['name']}={OTHER_PORT}", "--no-warm"], cwd=ROOT / "engine", stdout=sink,
                                stderr=subprocess.STDOUT, env=env, start_new_session=True)
    try:
        deadline = time.monotonic() + 60
        while True:
            try:
                _call("/api/health")
                break
            except Exception:
                pass
            if proc.poll() is not None or time.monotonic() > deadline:
                raise RuntimeError(f"the engine did not come up; see {log}")
            time.sleep(0.3)
        assert _call("/api/tree").get("connected") is False, "this engine must not reach Orca"
        _call("/api/homes/echo/connect", {})
        deadline = time.monotonic() + 30
        while {h["id"]: h["state"] for h in _call("/api/homes")["homes"]}.get("echo") != "connected":
            if time.monotonic() > deadline:
                raise RuntimeError(f"Echo did not connect; see {log}")
            time.sleep(0.3)
        yield {"log": log, "folder": folder, "root": root}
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


def test_the_themes_end_to_end(engine):
    shots = os.environ.get("FIRE_THEMES_SHOTS") or str(engine["root"] / "shots")
    result = subprocess.run(["node", "--max-old-space-size=768", str(HERE / "themes_e2e.mjs"), BASE, OTHER, shots],
                            capture_output=True, text=True, timeout=600)
    print(result.stdout + result.stderr)
    assert result.returncode == 0, "theme checks failed (see output above)"
    # Echo's home tree does not project the engine's hidden chats yet; verify the source of truth rather than its
    # incomplete read-back. Each of the hundred bulk-started chats was hidden by the one undo; fixture teardown
    # removes all scratch chats (Echo does not offer close/reopen).
    log = engine["log"].read_text()
    started = re.findall(r"start: (echo~\S+) \(echo\)", log)[:100]
    assert len(started) == 100
    for chat in started:
        assert f"hide: {chat} in fire" in log


def test_a_made_theme_is_one_owner_only_file_per_user_and_the_shipped_ones_never_change(engine):
    """After it: the theme was removed at the end, so the folder holds no file; while it lived, its file was the user's
    alone (the e2e checked it through the engine), and the roster's five are as shipped."""
    folder = engine["folder"] / "themes"
    assert stat.S_IMODE(os.stat(folder).st_mode) == 0o700
    assert sorted(p.name for p in folder.glob("*.json")) == []
    assert not any((folder / f"{roster}.json").exists() for roster in ("pitch", "saint-elmo", "constellation", "meridian", "brush-legacy"))
