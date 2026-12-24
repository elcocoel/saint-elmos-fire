"""Fire without Orca: a Mac with no Orca at all starts clean, and another app's chat works.

* starts ``python -m fire_engine --door fire=<port>`` (FIRE_NO_ORCA_PORT, default 8872) with Orca's runtime file and
  app bundle pointed at nothing (FIRE_ORCA_RUNTIME, FIRE_ORCA_APPS), the shipped connections off
  (FIRE_LIBRARY), a scratch Fire folder with the
  guide's toy app registered (the Python skeleton, "Echo": no agent, no tokens), a temp FIRE_STATE and Fire's
  build (FIRE_WEB_DIST), and waits for Echo to pass Fire's own check;
* runs ``no_orca_e2e.mjs``: no console error and no failed request; no Orca anywhere (the rail, Open in Orca, the usage
  strip, the "+" card); Echo picked by default; its chat opens from the panel and a typed turn comes back.
* every layer for any app: a second app, the contract's fixture home in full mode
  (every layer passes Fire's check), and ``layers_e2e.mjs`` on it: its controls show (Stop and close, attach)
  where Echo's (the core, with a new chat and the model choice, which are core) don't; a new chat, close and reopen, a hand-off, rename, a file read, an attachment,
  and the usage strip, all through the app and none through Orca.

No Orca chat is launched and Orca is never asked anything, so this suite runs on any Mac, Orca or not.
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
sys.path.append(str(ROOT / "tools"))
from engine_env import engine_env  # noqa: E402  (its engine never starts the installed Orca)
SKELETON = ROOT / "packages/saint-elmo-contract/connect/examples/skeleton-py"
PORT = int(os.environ.get("FIRE_NO_ORCA_PORT", "8872"))
BASE = f"http://127.0.0.1:{PORT}"
GRANTS = ["see", "drive", "answer", "settings", "manage", "files", "edit"]


def _port_free(port: int) -> bool:
    with socket.socket() as probe:
        return probe.connect_ex(("127.0.0.1", port)) != 0


def _register(root: Path) -> None:
    """What the guide has an agent do, for the toy app: its bridge folder, then its entry (owner-only)."""
    homes = root / "homes"
    homes.mkdir(mode=0o700, exist_ok=True)
    bridge = root / "bridges" / "echo"
    shutil.copytree(SKELETON, bridge, dirs_exist_ok=True)
    (root / "scratch" / "echo").mkdir(parents=True, exist_ok=True)
    entry = {"id": "echo", "name": "Echo", "agent": "echo", "profile": "saint-elmo/1.0", "protocolVersions": ["1.1.0"],
             "recipe": {"command": [str(ROOT / ".venv/bin/python"), "bridge.py"], "cwd": str(bridge),
                        "log": str(bridge / "bridge.log"), "env": {"PYTHONPATH": str(ROOT / "engine")}},
             "check": {"folder": str(root / "scratch" / "echo"), "chat": "check", "model": "echo-small", "permission": "ask"},
             "grants": GRANTS, "grantText": "- show my projects, workspaces and chats, and follow them live"}
    fd = os.open(homes / "echo.json", os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w") as handle:
        json.dump(entry, handle)


def _register_fixture(root: Path) -> None:
    """The second app: the fixture home in full mode, run by Fire from its recipe, its check folder its own."""
    folder = root / "scratch" / "fx"
    folder.mkdir(parents=True, exist_ok=True)
    entry = {"id": "fx", "name": "Fixture", "agent": "fixture", "profile": "saint-elmo/1.0", "protocolVersions": ["1.1.0"],
             "recipe": {"command": [str(ROOT / ".venv/bin/python"), "-m", "saint_elmo_kit.fixture_home", "--folder", str(folder),
                                    "--mode", "full", "--id", "fx", "--delta-ms", "30"],
                        "cwd": str(ROOT / "engine"), "log": str(root / "fx-bridge.log")},
             "check": {"folder": str(folder), "chat": "fixture-check", "model": "fixture-small", "permission": "ask"},
             "grants": GRANTS, "grantText": "all five lines"}
    fd = os.open(root / "homes" / "fx.json", os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w") as handle:
        json.dump(entry, handle)


def _get(path: str, secret: str | None = None):
    request = urllib.request.Request(f"{BASE}{path}", headers={"Cookie": f"fire_session={secret}"} if secret else {})
    with urllib.request.urlopen(request, timeout=5) as response:
        return json.loads(response.read())


@pytest.fixture(scope="module")
def engine(tmp_path_factory):
    yield from run_engine(tmp_path_factory, ["-m", "fire_engine"])


def run_engine(tmp_path_factory, entry: list[str], secret: str | None = None):
    """The engine of this suite, started as ``.venv/bin/python <entry> --door fire=<port>``; yields, then stops it.
    ``secret``: the session secret an installed Fire's shell gives it, so it tells the user's page from an agent."""
    if shutil.which("node") is None:
        pytest.skip("needs Node (Fire's check and the browser script)")
    web_dist = Path(os.environ.get("FIRE_WEB_DIST") or APP / "dist")
    web_dist = web_dist if web_dist.is_absolute() else ROOT / web_dist
    if not (web_dist / "index.html").is_file():
        pytest.skip(f"{web_dist} is not built")
    if not _port_free(PORT):
        pytest.fail(f"port {PORT} is busy; stop whatever holds it (lsof -nP -iTCP:{PORT} -sTCP:LISTEN)")
    root = tmp_path_factory.mktemp("no-orca-e2e")
    state, log = root / "state", root / "engine.log"
    state.mkdir()
    # A short folder: the toy bridge's unix socket path must stay under 104 bytes.
    folder = Path(tempfile.mkdtemp(prefix="noorca-", dir="/tmp"))
    os.chmod(folder, 0o700)
    nowhere = root / "no-orca"  # Orca's runtime file and app bundle: neither exists
    env = {**os.environ, "HF_HUB_OFFLINE": "1", "TRANSFORMERS_OFFLINE": "1", "FIRE_STATE": str(state),
           "FIRE_NO_OPEN": "1", "FIRE_WEB_DIST": str(web_dist), "FIRE_DIR": str(folder),
           "FIRE_ORCA_RUNTIME": str(nowhere / "orca-runtime.json"), "FIRE_ORCA_APPS": str(nowhere / "Orca.app"),
           # and none of the shipped connections either (fire_engine/connections.py): a clean Mac, whatever this one has
           "FIRE_LIBRARY": "off"}
    for key in ("FIRE_PORT", "FIRE_ALLOWED_CHATS"):
        env.pop(key, None)
    if secret:
        env["FIRE_SESSION_SECRET"] = secret
    with open(log, "wb") as sink:
        proc = subprocess.Popen([str(ROOT / ".venv/bin/python"), *entry, "--door", f"fire={PORT}"],
                                cwd=ROOT / "engine", stdout=sink, stderr=subprocess.STDOUT, env=engine_env(env, world=False), start_new_session=True)
    try:
        deadline = time.monotonic() + 60
        while True:
            try:
                _get("/api/health", secret)
                break
            except Exception:
                pass
            if proc.poll() is not None or time.monotonic() > deadline:
                raise RuntimeError(f"the engine did not come up; see {log}")
            time.sleep(0.3)
        _register(folder)
        deadline = time.monotonic() + 240
        while True:
            homes = {h["id"]: h for h in _get("/api/homes", secret)["homes"]}
            if homes.get("echo", {}).get("state") == "connected":
                break
            if proc.poll() is not None or time.monotonic() > deadline:
                raise RuntimeError(f"Echo did not connect ({homes.get('echo')}); see {log}")
            time.sleep(0.5)
        _register_fixture(folder)
        deadline = time.monotonic() + 300
        while True:
            homes = {h["id"]: h for h in _get("/api/homes", secret)["homes"]}
            if homes.get("fx", {}).get("state") == "connected":
                break
            if proc.poll() is not None or time.monotonic() > deadline:
                raise RuntimeError(f"the fixture home did not connect ({homes.get('fx')}); see {log}")
            time.sleep(0.5)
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


def test_the_engine_knows_no_orca(engine):
    """Orca isn't on this Mac: it's listed nowhere, its reads answer empty, its meter is off."""
    assert [h["id"] for h in _get("/api/homes")["homes"]] == ["echo", "fx"]
    tree = _get("/api/tree")
    assert tree["projects"] == [] and tree["connected"] is False
    usage = _get("/api/usage")  # Orca's meter is off; the fixture app offers its own
    assert usage["ok"] is True and "fixture" in usage["rateLimits"]
    assert "echo~hello" in [c["sessionId"] for c in _get("/api/chats")["chats"]]
    on = {h["id"]: set(h.get("switchedOn") or []) for h in _get("/api/homes")["homes"]}
    assert {"start", "closeReopen", "handoff", "files", "attachmentUpload", "rename", "accountUsage"} <= on["fx"]
    # A new chat and the model choice are core, so the toy offers both, and nothing past the core
    assert {"start", "models"} <= on["echo"], "a new chat and the model choice are core: the toy offers both"
    assert not {"closeReopen", "handoff", "files", "attachments"} & on["echo"], "the toy offers nothing past the core"


def test_the_page_runs_on_another_app_without_orca(engine):
    result = subprocess.run(["node", "--max-old-space-size=512", str(HERE / "no_orca_e2e.mjs"), BASE],
                            capture_output=True, text=True, timeout=240)
    print(result.stdout + result.stderr)
    assert result.returncode == 0, "no-Orca checks failed (see output above)"


def test_every_layer_works_on_another_app_without_orca(engine):
    result = subprocess.run(["node", "--max-old-space-size=512", str(HERE / "layers_e2e.mjs"), BASE, str(engine["folder"] / "scratch" / "fx")],
                            capture_output=True, text=True, timeout=240)
    print(result.stdout + result.stderr)
    assert result.returncode == 0, "layer checks failed (see output above)"


def test_the_message_box_keeps_the_cursor_in_every_app(engine):
    result = subprocess.run(["node", "--max-old-space-size=512", str(HERE / "box_cursor_e2e.mjs"), BASE],
                            capture_output=True, text=True, timeout=300)
    print(result.stdout + result.stderr)
    assert result.returncode == 0, "message box checks failed (see output above)"


def test_orca_was_never_asked_anything(engine):
    """Every Orca call stops at the switch (fire_engine/orca_home.py): nothing tried Orca's socket or runtime file."""
    text = engine["log"].read_text(errors="replace")
    assert "Orca runtime file not found" not in text and "Orca runtime socket error" not in text


if __name__ == "__main__":  # pragma: no cover
    sys.exit(pytest.main([__file__, "-q"]))
