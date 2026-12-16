"""An agent operates Fire's open page through the engine's relay.

* makes the fake-mic clips (make_clips.py) and starts ``python -m fire_engine --door fire=<port>``
  (FIRE_AGENCY_PORT, default 8864) with the run's two fresh hidden test chats allowed (e2e_chats.py), a temp
  FIRE_STATE and Fire's build (FIRE_WEB_DIST), and waits for the speech models;
* runs ``agency_e2e.mjs``: discover, rename, open, hide (still open in Orca), undo, split, undo, the voice box, a
  busy Stop and close that asks the user and refuses the agent's click on the confirm, and then the user's spoken
  answer: "Go ahead." on the mic stops and closes the busy chat.

The main chat gets two short turns (the busy closes) and is closed by the spoken answer at the end.

Who runs whom: the engine reads a fixture Orca orchestration store (FIRE_ORCA_ORCHESTRATION_DB) in which the main
chat started the second one, as `orca orchestration worker-start` records it, so the panel's nesting and the crew
actions are checked on the real page without writing to Orca's own store.
"""

from __future__ import annotations

import json
import os
import shutil
import sqlite3
import signal
import socket
import subprocess
import sys
import time
import urllib.request
from pathlib import Path

import pytest

HERE = Path(__file__).resolve().parent
APP = HERE.parents[1]  # apps/fire
ROOT = APP.parents[1]  # the repo root
sys.path.append(str(ROOT / "tools"))
from engine_env import engine_env  # noqa: E402  (its engine never starts the installed Orca)
PORT = int(os.environ.get("FIRE_AGENCY_PORT", "8864"))
BASE = f"http://127.0.0.1:{PORT}"
from e2e_chats import NO_TEST_ORCA, ORCA_RUNTIME, main_chat, second_chat  # the run's fresh Codex and Claude chats, or the FIRE_E2E_* overrides


def _port_free(port: int) -> bool:
    with socket.socket() as probe:
        return probe.connect_ex(("127.0.0.1", port)) != 0


def _crew_fixture(path: Path, *, coordinator: str, worker: str) -> None:
    """Orca's three records for one Run: its coordinator chat, and one dispatch that chat started."""
    db = sqlite3.connect(path)
    db.executescript("""
        create table runs (id text, objective text, coordinator_orca_session_id text, updated_at text);
        create table tasks (id text, run_id text, task_title text);
        create table dispatch_contexts (id text, run_id text, task_id text, status text, assignee_handle text,
            creator_orca_session_id text, assignee_orca_session_id text, created_at text);
        create table messages (id text, from_handle text, to_handle text, type text, created_at text);
    """)
    db.execute("insert into runs values ('run_e2e', 'Agency e2e run', ?, '2026-11-19 10:00:00')", (coordinator,))
    db.execute("insert into tasks values ('task_e2e', 'run_e2e', 'Agency e2e task')")
    db.execute("insert into dispatch_contexts values ('ctx_e2e', 'run_e2e', 'task_e2e', 'dispatched', 'structworker_e2e', ?, ?,"
               " '2026-11-19 10:01:00')", (coordinator, worker))
    db.commit()
    db.close()


@pytest.fixture(scope="module")
def engine(tmp_path_factory):
    if not ORCA_RUNTIME.exists():
        pytest.skip(NO_TEST_ORCA)
    web_dist = Path(os.environ.get("FIRE_WEB_DIST") or APP / "dist")
    web_dist = web_dist if web_dist.is_absolute() else ROOT / web_dist
    if not (web_dist / "index.html").is_file():
        pytest.skip(f"{web_dist} is not built")
    if not _port_free(PORT):
        pytest.fail(f"port {PORT} is busy; stop whatever holds it (lsof -nP -iTCP:{PORT} -sTCP:LISTEN)")
    root = tmp_path_factory.mktemp("agency-e2e")
    state, log, clips = root / "state", root / "engine.log", root / "clips"
    state.mkdir()
    subprocess.run([str(ROOT / ".venv/bin/python"), str(HERE / "make_clips.py"), str(clips)], check=True, timeout=300,
                   capture_output=True)
    chats = [main_chat(), second_chat()]  # launched once, after the skips above
    orca_crew = root / "orchestration.db"
    _crew_fixture(orca_crew, coordinator=chats[0], worker=chats[1])
    env = {**os.environ, "HF_HUB_OFFLINE": "1", "TRANSFORMERS_OFFLINE": "1", "FIRE_STATE": str(state), "FIRE_NO_OPEN": "1",
           "FIRE_ALLOWED_CHATS": ",".join(chats), "FIRE_WEB_DIST": str(web_dist),
           "FIRE_ORCA_ORCHESTRATION_DB": str(orca_crew)}
    env.pop("FIRE_PORT", None)
    with open(log, "wb") as sink:
        proc = subprocess.Popen([str(ROOT / ".venv/bin/python"), "-m", "fire_engine", "--door", f"fire={PORT}"],
                                cwd=ROOT / "engine", stdout=sink, stderr=subprocess.STDOUT, env=engine_env(env), start_new_session=True)
    try:
        deadline = time.monotonic() + 180
        while True:
            try:
                with urllib.request.urlopen(f"{BASE}/api/health", timeout=5) as response:
                    health = json.loads(response.read())
                if "kokoro" in health["warm"]:
                    break
            except Exception:
                pass
            if proc.poll() is not None or time.monotonic() > deadline:
                raise RuntimeError(f"the engine did not come up warm; see {log}")
            time.sleep(0.5)
        if not health["orca"]["reachable"]:
            pytest.skip("Orca is not reachable")
        yield {"chats": chats, "log": log, "clips": clips}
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


def _remove_projects(output: str) -> None:
    """The new-folder steps' scratch project out of Orca again (repo.rm keeps the folder, retires its chat)."""
    import asyncio

    sys.path.insert(0, str(ROOT / "engine"))
    from fire_engine.orca_rpc import OrcaRpc

    folders = [line.split(": ", 1)[1].strip() for line in output.splitlines() if line.startswith("new-folder-project: ")]

    async def remove():
        rpc = OrcaRpc()
        for folder in folders:
            try:
                await rpc.call("repo.rm", {"repo": f"path:{folder}"}, timeout_s=20.0)
            except Exception as exc:  # cleanup: say it, never fail the run on it
                print(f"agency e2e: couldn't remove the scratch project {folder}: {exc}")
            shutil.rmtree(folder, ignore_errors=True)

    if folders:
        asyncio.run(remove())


def test_an_agent_operates_the_page(engine):
    result = subprocess.run(["node", "--max-old-space-size=512", str(HERE / "agency_e2e.mjs"), BASE, *engine["chats"],
                             str(engine["clips"])], capture_output=True, text=True, timeout=480)
    print(result.stdout + result.stderr)
    _remove_projects(result.stdout)
    assert result.returncode == 0, "agency checks failed (see output above)"


def test_hiding_sent_nothing_to_orca(engine):
    """Hiding is the engine's alone: the log shows the hide and no close of the hidden chat."""
    text = engine["log"].read_text(errors="replace")
    assert f"hide: {engine['chats'][1]} in fire" in text
    assert f"close: {engine['chats'][1]}" not in text


def test_the_spoken_answer_closed_the_asked_chat(engine):
    text = engine["log"].read_text(errors="replace")
    assert f"close ask: stopped and closed {engine['chats'][0]} (spoken)" in text
