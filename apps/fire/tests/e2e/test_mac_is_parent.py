"""Who takes from whom, on a scratch Orca world of its own (mac_is_parent_e2e.mjs): the Mac from nobody, a paired iPad
from the Mac, a paired iPhone from the Mac or the iPad, whichever was used last, and nothing from the iPhone; another app on the Mac (a door in its data folder) from the Mac.

pytest brings a new world up (tools/scratch-orca.sh, under .gate/mac-is-parent-e2e/world) with a phone door on this
machine's loopback, a chat in each of two workspaces (main, voice-lab) and a bot (Scout) with its Home chat and three
side chats, pairs an iPad and an iPhone with the phone door as Fire for iPhone and iPad does, and drives the four pages
from out here in headless Chromium, or in WebKit with MAC_IS_PARENT_ENGINE=webkit. Whole-window screenshots go to MAC_IS_PARENT_SHOTS (default: the suite's shots folder). The world is taken down at
the end unless MAC_IS_PARENT_KEEP is set.
"""
from __future__ import annotations

import json
import os
import shutil
import socket
import subprocess
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[3]
SCRATCH = ROOT / "tools/scratch-orca.sh"
sys.path.insert(0, str(ROOT / "engine/tools"))


def _post(port: int, path: str, body: dict) -> dict:
    base = f"http://127.0.0.1:{port}"
    request = urllib.request.Request(base + path, data=json.dumps(body).encode(), method="POST",
                                     headers={"content-type": "application/json", "origin": base})
    with urllib.request.urlopen(request, timeout=60) as response:
        answer = json.loads(response.read() or b"null")
    assert answer.get("ok"), f"{path}: {answer}"
    return answer


def test_mac_is_parent():
    import pytest
    if not Path("/Applications/Orca.app").exists():  # ui-gate-ok: the copy the scratch world runs
        pytest.skip("needs an Orca to copy for the scratch world (tools/scratch-orca.sh runs only the copy)")
    dist = Path(os.environ.get("FIRE_WEB_DIST") or ROOT / "apps/fire/dist").resolve()
    if not (dist / "index.html").is_file():
        pytest.skip(f"{dist} is not built")
    import phone_pair_check as phone

    base = ROOT / ".gate/mac-is-parent-e2e"  # git-ignored; the world is new each run
    world = base / "world"
    shots = Path(os.environ.get("MAC_IS_PARENT_SHOTS") or base / "shots")
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        phone_port = probe.getsockname()[1]
    env = {**os.environ, "SCRATCH_ORCA_DIR": str(world), "SCRATCH_ORCA_CODEX": "fixture",
           "SCRATCH_ORCA_PHONE_PORT": str(phone_port)}
    env.pop("SCRATCH_ORCA_CODEX_AUTH", None)
    subprocess.run([str(SCRATCH), "down"], env=env, capture_output=True, timeout=120)
    shutil.rmtree(world, ignore_errors=True)
    try:
        up = subprocess.run([str(SCRATCH), "up"], env=env, capture_output=True, text=True, timeout=300)
        assert up.returncode == 0, f"the scratch Orca did not come up:\n{(up.stdout + up.stderr)[-2000:]}"
        cli = world / "app/Orca.app/Contents/Resources/bin/orca"  # the copy's own CLI
        chat = ["--agent", "codex", "--prompt", "Say hi", "--surface", "chat", "--json"]
        for name, args in (("main", ["agent", "launch", "--worktree", f"path:{world / 'repo'}", *chat]),
                           ("voice-lab", ["worktree", "create", "--name", "voice-lab", "--repo", f"path:{world / 'repo'}",
                                          "--setup", "skip", *chat])):
            made = subprocess.run([str(SCRATCH), "run", str(cli), *args], env=env, capture_output=True, text=True, timeout=180)
            assert made.returncode == 0, f"could not give {name} its chat:\n{(made.stdout + made.stderr)[-2000:]}"
        port = json.loads((world / "state.json").read_text())["engine_port"]
        deadline = time.monotonic() + 60
        while True:
            try:
                bot = _post(port, "/api/bots", {"method": "bots.create", "params": {"name": "Scout"}})["result"]["bot"]["id"]
                break
            except urllib.error.HTTPError as exc:  # 503: the engine's connection to the new Orca is not up yet
                if exc.code != 503 or time.monotonic() > deadline:
                    raise
                time.sleep(1)
        _post(port, f"/api/bots/{bot}/settings", {"method": "bots.chat.open", "params": {}})
        side: list[str] = []
        deadline = time.monotonic() + 60
        while len(side) < 3:
            # Orca answers with the empty side chat still open, so each gets a message before the next is started.
            made = _post(port, f"/api/bots/{bot}/chats", {"agent": "codex"})["sessionId"]
            if made not in side:
                side.append(made)
                _post(port, "/api/turn", {"text": "Say hi", "sessionId": made, "resend": True})
            assert time.monotonic() < deadline, f"Orca started only {side}"
            time.sleep(0.5)
        tokens = {}
        for name in ("iPad", "iPhone"):  # the names iOS gives Fire for iPhone and iPad
            code = phone.parse(_post(port, "/api/phone/pair", {})["url"])
            status, paired = phone.pair(code, name=name, device_id=f"scratch-{name.lower()}")
            assert status == 200 and paired["ok"], paired
            tokens[name.lower()] = paired["token"]
        # Two other apps on this Mac: doors in the world's data folder (its FIRE_DIR), on Fire's build, the second one
        # limited to a folder of its own.
        doors = world / "state/doors"
        doors.mkdir(exist_ok=True)
        module = base / "limited_door.py"
        module.write_text("class Limited:\n    name = 'limited'\n    desk_folder = '/nowhere'\n"
                          "    def mount(self, app): pass\n\ndef make(engine): return Limited()\n")
        ports = {}
        for name, more in (("desk", {}), ("limited", {"module": str(module)})):
            with socket.socket() as probe:
                probe.bind(("127.0.0.1", 0))
                ports[name] = probe.getsockname()[1]
            (doors / f"{name}.tmp").write_text(json.dumps({"port": ports[name], "page": str(dist), **more}))
            (doors / f"{name}.tmp").replace(doors / f"{name}.json")
            deadline = time.monotonic() + 30
            while True:
                with socket.socket() as probe:
                    if probe.connect_ex(("127.0.0.1", ports[name])) == 0:
                        break
                assert time.monotonic() < deadline, f"the {name} door did not open"
                time.sleep(0.5)
        facts = {"mac": f"http://127.0.0.1:{port}/", "app": f"http://127.0.0.1:{ports['desk']}/",
                 "limited": f"http://127.0.0.1:{ports['limited']}/", "door": f"https://127.0.0.1:{phone_port}/",
                 "tokens": tokens, "side": side}
        if os.environ.get("MAC_IS_PARENT_KEEP"):
            (base / "facts.json").write_text(json.dumps(facts))
        browsers = os.environ.get("PLAYWRIGHT_BROWSERS_PATH") or str(Path.home() / "Library/Caches/ms-playwright")
        run = subprocess.run(["node", "--max-old-space-size=768", str(HERE / "mac_is_parent_e2e.mjs"), str(shots)],
                             cwd=ROOT, env={**os.environ, "PLAYWRIGHT_BROWSERS_PATH": browsers}, input=json.dumps(facts),
                             capture_output=True, text=True, timeout=600)
        print(run.stdout + run.stderr)
        assert run.returncode == 0, "a device took from the wrong place (see output above)"
    finally:
        if not os.environ.get("MAC_IS_PARENT_KEEP"):
            subprocess.run([str(SCRATCH), "down"], env=env, capture_output=True, timeout=120)
            shutil.rmtree(world, ignore_errors=True)
