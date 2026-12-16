"""Inside the walk's own scratch Orca world (test_walk.py brings it up): an engine with Fire's live connection on, the
walk's three chats in the scratch repo's checkout, then tools/ui-gate/walk.mjs; every chat closed and the engine
stopped at the end. Run as ``tools/scratch-orca.sh run .venv/bin/python apps/fire/tests/e2e/walk_world.py <out> [--approve]``.

The world is new each run, so the panel holds exactly the walk's chats: it stops, without walking, on anything else
(another chat or a closed one in that checkout), or if the world's Codex is not the test double.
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

ROOT = Path(__file__).resolve().parents[4]
sys.path.append(str(ROOT / "tools"))
from engine_env import engine_env  # noqa: E402  (its engine never starts the installed Orca)
sys.path.insert(0, str(Path(__file__).parent))
WALK = ROOT / "tools/ui-gate/walk.mjs"


def tree(base: str) -> dict:
    with urllib.request.urlopen(base + "api/tree", timeout=5) as response:
        return json.loads(response.read())


def in_folder(snapshot: dict, folder: str) -> tuple[list[str], list[str]]:
    """The open chats and the closed ones of the workspace at ``folder``."""
    open_, closed = [], []
    def visit(workspace):
        if workspace["id"].split("::")[-1].rstrip("/") == folder:
            open_.extend(c["sessionId"] for c in workspace.get("chats", []) + workspace.get("hidden", []))
            closed.extend(c.get("sessionId", "?") for c in workspace.get("closed", []))
        for child in workspace.get("children", []):
            visit(child)
    for project in snapshot.get("projects", []):
        for workspace in project.get("workspaces", []):
            visit(workspace)
    return open_, closed


def main(out: str, approve: bool) -> int:
    if os.environ.get("FIRE_E2E_CODEX_FIXTURE") != "1" or not os.environ.get("ORCA_USER_DATA_PATH"):
        print("walk: not a scratch world with the Codex test double (test_walk.py brings one up)")
        return 2
    folder = str(Path(os.environ["FIRE_E2E_WORKSPACE"]).parents[2])  # <repo>/.claude/worktrees/fire-e2e -> <repo>
    import e2e_chats
    e2e_chats.WORKSPACE = folder  # the scratch repo's own checkout: a workspace Orca shows, so the pane's + works
    e2e_chats.chats_from_plus()  # the walk's "+" starts chats
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        port = probe.getsockname()[1]
    state = Path(tempfile.mkdtemp(prefix="walk-"))
    env = {**os.environ, "FIRE_STATE": str(state), "FIRE_NO_OPEN": "1", "FIRE_LIBRARY": "off"}
    for name in ("FIRE_PORT", "FIRE_ALLOWED_CHATS", "FIRE_E2E_WORKSPACE"):
        env.pop(name, None)  # the checkout is an ordinary workspace to this engine, every chat in it allowed
    base = f"http://127.0.0.1:{port}/"
    proc = subprocess.Popen([str(ROOT / ".venv/bin/python"), "-m", "fire_engine", "--door", f"fire={port}", "--no-warm"],
                            cwd=ROOT / "engine", stdout=open(state / "engine.log", "wb"), stderr=subprocess.STDOUT,
                            env=engine_env(env), start_new_session=True)
    try:
        deadline = time.monotonic() + 90
        while True:
            try:
                if tree(base).get("live") is True:
                    break
            except Exception:
                pass
            if proc.poll() is not None or time.monotonic() > deadline:
                print(f"walk: the live engine did not start; see {state / 'engine.log'}")
                return 1
            time.sleep(0.5)
        open_, closed = in_folder(tree(base), folder)
        if open_ or closed:
            print(f"walk: the world is not new: {len(open_)} open and {len(closed)} closed chats in {folder} before the walk")
            return 1
        chats = [e2e_chats.launch(**e2e_chats.MAIN) for _ in range(3)]
        deadline = time.monotonic() + 60
        while sorted(in_folder(tree(base), folder)[0]) != sorted(chats):
            if time.monotonic() > deadline:
                print(f"walk: the panel never held exactly the walk's chats {chats}")
                return 1
            time.sleep(0.5)
        command = ["node", "--max-old-space-size=1024", str(WALK), "--base", base, "--chats", ",".join(chats), "--out", out]
        return subprocess.run(command + (["--approve"] if approve else []), timeout=660).returncode
    finally:
        try:
            for chat in in_folder(tree(base), folder)[0]:  # the walk's three and the one it started
                e2e_chats.close(chat)
        except Exception as error:
            print(f"walk: could not list the chats to close ({error}); the world goes down with them")
        os.killpg(proc.pid, signal.SIGTERM)
        try:
            proc.wait(timeout=20)
        except subprocess.TimeoutExpired:
            os.killpg(proc.pid, signal.SIGKILL)
            proc.wait()


if __name__ == "__main__":
    sys.exit(main(sys.argv[1], "--approve" in sys.argv[2:]))
