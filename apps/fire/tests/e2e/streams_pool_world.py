"""Inside the stream pool suite's own scratch Orca world (test_streams_pool.py brings it up): an engine with Fire's live
connection on and four chats in the scratch repo's checkout. It writes ``{base, chats}`` to <handoff> and holds them until
<handoff>.stop appears: the browsers run outside the world's fence (WebKit can't start inside it), headless, against this
engine. Then every chat is closed and the engine stopped. Run as
``tools/scratch-orca.sh run .venv/bin/python apps/fire/tests/e2e/streams_pool_world.py <handoff>``.
"""
import json
import os
import signal
import socket
import subprocess
import sys
import tempfile
import time
import urllib.request
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[3]
sys.path.append(str(ROOT / "tools"))
from engine_env import engine_env  # noqa: E402  (its engine never starts the installed Orca)
sys.path.insert(0, str(HERE))
CHATS = 4  # the selected one and three beside it


def tree(base: str) -> dict:
    with urllib.request.urlopen(base + "api/tree", timeout=5) as response:
        return json.loads(response.read())


def chats_in(snapshot: dict, folder: str) -> list[str]:
    found = []
    def visit(workspace):
        if workspace["id"].split("::")[-1].rstrip("/") == folder:
            found.extend(c["sessionId"] for c in workspace.get("chats", []))
        for child in workspace.get("children", []):
            visit(child)
    for project in snapshot.get("projects", []):
        for workspace in project.get("workspaces", []):
            visit(workspace)
    return found


def main(handoff: Path) -> int:
    if os.environ.get("FIRE_E2E_CODEX_FIXTURE") != "1" or not os.environ.get("ORCA_USER_DATA_PATH"):
        print("streams: not a scratch world with the Codex test double (test_streams_pool.py brings one up)")
        return 2
    folder = str(Path(os.environ["FIRE_E2E_WORKSPACE"]).parents[2])  # <repo>/.claude/worktrees/fire-e2e -> <repo>
    import e2e_chats
    e2e_chats.WORKSPACE = folder  # the scratch repo's own checkout: an ordinary workspace, its chats listed
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        port = probe.getsockname()[1]
    state = Path(tempfile.mkdtemp(prefix="streams-"))
    env = {**os.environ, "FIRE_STATE": str(state), "FIRE_NO_OPEN": "1", "FIRE_LIBRARY": "off"}
    for name in ("FIRE_PORT", "FIRE_ALLOWED_CHATS", "FIRE_E2E_WORKSPACE"):
        env.pop(name, None)
    base = f"http://127.0.0.1:{port}/"
    proc = subprocess.Popen([str(ROOT / ".venv/bin/python"), "-m", "fire_engine", "--door", f"fire={port}", "--no-warm"],
                            cwd=ROOT / "engine", stdout=open(state / "engine.log", "wb"), stderr=subprocess.STDOUT,
                            env=engine_env(env), start_new_session=True)
    chats: list[str] = []
    try:
        deadline = time.monotonic() + 90
        while True:
            try:
                if tree(base).get("live") is True:
                    break
            except Exception:
                pass
            if proc.poll() is not None or time.monotonic() > deadline:
                print(f"streams: the live engine did not start; see {state / 'engine.log'}")
                return 1
            time.sleep(0.5)
        chats = [e2e_chats.launch(**e2e_chats.MAIN) for _ in range(CHATS)]
        deadline = time.monotonic() + 60
        while not set(chats) <= set(chats_in(tree(base), folder)):
            if time.monotonic() > deadline:
                print(f"streams: the panel never listed the chats {chats}")
                return 1
            time.sleep(0.5)
        written = handoff.with_suffix(".part")
        written.write_text(json.dumps({"base": base, "chats": chats}))
        written.rename(handoff)
        stop, deadline = handoff.with_name(handoff.name + ".stop"), time.monotonic() + 1200
        while not stop.exists() and proc.poll() is None and time.monotonic() < deadline:
            time.sleep(0.5)
        log = (state / "engine.log").read_text(errors="replace")
        print(f"streams: engine log: {log.count('orca live: connected')} 'orca live: connected', "
              f"{log.count('POST /api/turn')} POST /api/turn, {log.count('/hide HTTP')} hide; {state / 'engine.log'}")
        return 0 if stop.exists() else 1
    finally:
        for chat in chats:
            e2e_chats.close(chat)
        os.killpg(proc.pid, signal.SIGTERM)
        try:
            proc.wait(timeout=20)
        except subprocess.TimeoutExpired:
            os.killpg(proc.pid, signal.SIGKILL)
            proc.wait()


if __name__ == "__main__":
    sys.exit(main(Path(sys.argv[1])))
