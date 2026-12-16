"""A terminal agent in Fire, Orca's way, on a scratch Orca (terminal_agent_e2e.mjs says what it checks).

It brings up its own new scratch Orca world (tools/scratch-orca.sh, the Codex test double), starts a structured chat
and, per browser, a terminal agent from Fire (a "+" row whose agent opens in a terminal, as Orca's "Open agents as" says: surface 'terminal'),
runs the checks in Chromium inside the world's fence and in WebKit (Fire's Mac window is a WKWebView) outside it, then
takes the world down and removes it. The screenshots stay in .gate/terminal-agent/shots.

    FIRE_WEB_DIST=<dir>              the built page to run (default apps/fire/dist)
    FIRE_TERMINAL_BROWSERS=<list>    chromium,webkit (default both)
"""
import json
import os
import shutil
import subprocess
import time
import urllib.request
from pathlib import Path

import pytest

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[3]
SCRATCH = ROOT / "tools/scratch-orca.sh"


#: A "+" row that opens in a terminal starts Orca's default agent here: the world's is the Codex double, never a real CLI.
DEFAULT_AGENT = """
import asyncio, sys
sys.path.insert(0, sys.argv[1])
from fire_engine.orca_rpc import OrcaRpc
frame = asyncio.run(OrcaRpc(sys.argv[2]).call("settings.update", {"defaultTuiAgent": "codex"}))
sys.exit(0 if frame.get("ok") else 1)
"""


def _post(base, path, body):
    request = urllib.request.Request(base + path, data=json.dumps(body).encode(), method="POST",
                                     headers={"Content-Type": "application/json", "Origin": base})
    with urllib.request.urlopen(request, timeout=90) as response:
        return json.loads(response.read())


def _tree(base):
    with urllib.request.urlopen(base + "/api/tree", timeout=30) as response:
        return json.loads(response.read())


def _chats(tree):
    for project in tree.get("projects") or []:
        for workspace in project.get("workspaces") or []:
            yield from workspace.get("chats") or []


def test_terminal_agent():
    if not Path("/Applications/Orca.app").exists():
        pytest.skip("needs an Orca to copy for the scratch world (tools/scratch-orca.sh runs only the copy)")
    dist = Path(os.environ.get("FIRE_WEB_DIST") or ROOT / "apps/fire/dist").resolve()
    if not (dist / "index.html").is_file():
        pytest.skip(f"{dist} is not built")
    gate = ROOT / ".gate/terminal-agent"
    world, shots = gate / "world", gate / "shots"
    env = {**os.environ, "SCRATCH_ORCA_DIR": str(world), "SCRATCH_ORCA_CODEX": "fixture", "FIRE_WEB_DIST": str(dist),
           }
    env.pop("SCRATCH_ORCA_CODEX_AUTH", None)
    subprocess.run([str(SCRATCH), "down"], env=env, capture_output=True, timeout=120)  # one a killed run left
    shutil.rmtree(world, ignore_errors=True)
    shutil.rmtree(shots, ignore_errors=True)
    browsers = [b for b in (os.environ.get("FIRE_TERMINAL_BROWSERS") or "chromium,webkit").split(",") if b]
    failed = []
    try:
        up = subprocess.run([str(SCRATCH), "up"], env=env, capture_output=True, text=True, timeout=300)
        assert up.returncode == 0, f"the scratch Orca did not come up:\n{(up.stdout + up.stderr)[-2000:]}"
        base = f"http://127.0.0.1:{json.loads((world / 'state.json').read_text())['engine_port']}"
        runtime = world / "home/Library/Application Support/orca/orca-runtime.json"
        default = subprocess.run([str(SCRATCH), "run", str(ROOT / ".venv/bin/python"), "-I", "-c", DEFAULT_AGENT,
                                  str(ROOT / "engine"), str(runtime)], env=env, capture_output=True, text=True, timeout=60)
        assert default.returncode == 0, default.stdout + default.stderr
        workspace = next(w for p in _tree(base)["projects"] for w in p["workspaces"] if not w.get("unregistered"))["id"]
        chat = _post(base, "/api/workspaces/start", {"worktree": workspace, "agent": "codex", "prompt": "Say hello"})
        assert chat.get("ok") and not chat.get("terminal"), f"a chat Fire starts is a chat: {chat}"
        agents = {}
        for browser in browsers:  # each browser drives its own agent, so it reads only what it typed
            agent = _post(base, "/api/workspaces/start", {"worktree": workspace, "agent": "codex", "prompt": "capital of france",
                                                          "terminal": True})
            assert agent.get("ok") and agent.get("terminal") and agent["sessionId"].startswith("agent:orca:term_"), \
                f"a terminal agent starts the CLI in a terminal: {agent}"
            agents[browser] = agent["sessionId"]
        deadline = time.monotonic() + 30
        while time.monotonic() < deadline:
            listed = {c["sessionId"]: c for c in _chats(_tree(base))}
            if all(listed.get(ident, {}).get("terminalAgent", {}).get("transcript") for ident in agents.values()):
                break
            time.sleep(0.5)
        else:
            pytest.fail("the terminal agents were never listed with their transcripts")
        script = str(HERE / "terminal_agent_e2e.mjs")
        args = [script, base, None, None, chat["sessionId"]]
        if "chromium" in browsers:
            args[2], args[3] = str(shots / "chromium"), agents["chromium"]
            # Step 2's voice: a fake mic's clip (Kokoro, made here, offline from the machine's own model cache): the
            # spoken words go into the agent's PTY, its reply is spoken, and the interjection barges in.
            clips = gate / "clips"
            made = subprocess.run([str(ROOT / ".venv/bin/python"), str(HERE / "make_clips.py"), str(clips)], cwd=ROOT / "engine",
                                  env={k: v for k, v in os.environ.items() if k != "HF_HOME"}, capture_output=True, text=True,
                                  timeout=600)
            voice = [str(clips / "barge.wav")] if made.returncode == 0 else []
            if not voice:
                print("no voice clips (make_clips.py):", made.stderr[-600:])
                failed.append("voice clips")
            result = subprocess.run([str(SCRATCH), "run", "node", "--max-old-space-size=1024", *args, *voice],
                                    env=env, capture_output=True, text=True, timeout=600)
            print(result.stdout + result.stderr)
            if result.returncode:
                failed.append("chromium")
        if "webkit" in browsers:
            home = world / "browsers"
            (home / "tmp").mkdir(parents=True, exist_ok=True)
            browser_env = {"PATH": os.environ["PATH"], "HOME": str(home), "TMPDIR": str(home / "tmp"), "TERMINAL_BROWSER": "webkit",
                           "PLAYWRIGHT_BROWSERS_PATH": os.environ.get("PLAYWRIGHT_BROWSERS_PATH")
                           or str(Path.home() / "Library/Caches/ms-playwright")}
            args[2], args[3] = str(shots / "webkit"), agents["webkit"]
            result = subprocess.run(["node", "--max-old-space-size=1024", *args], env=browser_env, capture_output=True,
                                    text=True, timeout=600)
            print(result.stdout + result.stderr)
            if result.returncode:
                failed.append("webkit")
    finally:
        subprocess.run([str(SCRATCH), "down"], env=env, capture_output=True, timeout=120)
        shutil.rmtree(world, ignore_errors=True)
    assert not failed, f"terminal agent checks failed in {', '.join(failed)} (see output above)"
