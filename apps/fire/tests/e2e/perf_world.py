"""The perf check's world, inside a scratch Orca world (tools/scratch-orca.sh run ...): an engine with Fire's live
connection on, N chats in the scratch repo's checkout (the Codex test double), Orca worktrees with chats of their own
(--worktrees, --per) and chats with long transcripts (--long), then a command with PERF_BASE, PERF_CHATS, PERF_LONG and
PERF_STREAM in its environment (tools/ui-gate/perf.mjs); every chat closed and the engine stopped at the end.
PERF_STREAM is a command (JSON) that starts a long streamed reply in the chats given after it: --stream-to a,b,c.

    tools/scratch-orca.sh run .venv/bin/python apps/fire/tests/e2e/perf_world.py --chats 12 -- node tools/ui-gate/perf.mjs --out <dir>
    tools/scratch-orca.sh run .venv/bin/python apps/fire/tests/e2e/perf_world.py --chats 3 --serve   # keep it up until SIGTERM
    ... perf_world.py --chats 12 --long 1 --serve --ready <file>   # and say where it is (test_perf.py drives the browsers outside)
    ... perf_world.py --words 2400 --stream-to a,b   # start a long streamed reply in these chats, then exit

Modelled on walk_world.py. The world's history (Orca's vault) is seeded by tools/ui-gate/perf_seed.py before `up`.
"""
import argparse
import asyncio
import json
import os
import random
import signal
import socket
import subprocess
import sys
import tempfile
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[4]
sys.path.append(str(ROOT / "tools"))
from engine_env import engine_env  # noqa: E402  (its engine never starts the installed Orca)
sys.path.insert(0, str(Path(__file__).parent))
from walk_world import in_folder, tree  # noqa: E402

WORDS = ("the panel rail chat pane split composer voice model token theme build test world record session list scroll "
         "render frame layout style tree folder branch commit review fix measure budget idle poll stream and of to "
         "a is that it with for on as this").split()


def long_text(rng: random.Random, words: int) -> str:
    """Made-up prose in sentences and paragraphs, as a long reply reads."""
    out, line = [], []
    for _ in range(words):
        line.append(rng.choice(WORDS))
        if len(line) > 14 and rng.random() < 0.2:
            out.append(" ".join(line).capitalize() + ".")
            line = []
        if out and len(out) % 6 == 0 and not line:
            out.append("\n\n")
    return " ".join(out + [" ".join(line)]).replace(" \n\n ", "\n\n")


def send(chats: list[str], words: int, seed: int | None = None) -> None:
    """A long reply in each chat at once: the Codex test double streams back exactly the text it is asked for."""
    sys.path.insert(0, str(ROOT / "engine"))
    from fire_engine.orca_chat import OrcaChat
    rng = random.Random(seed)

    async def go():
        orca = OrcaChat()
        await asyncio.gather(*[orca.send(chat, "Reply with exactly this text: " + long_text(rng, words)) for chat in chats])
    asyncio.run(go())


def chat_states(base: str) -> dict[str, str]:
    states = {}
    for project in tree(base).get("projects") or []:
        stack = list(project.get("workspaces") or [])
        while stack:
            workspace = stack.pop()
            stack.extend(workspace.get("children") or [])
            for chat in workspace.get("chats") or []:
                states[chat.get("sessionId")] = chat.get("state")
    return states


def worktree_chats(cli: str, repo: str, count: int, per: int) -> list[str]:
    """Orca worktrees, each with `per` chats of its own, as a heavy user's panel holds them."""
    from concurrent.futures import ThreadPoolExecutor

    def make(i: int) -> list[str]:
        done = subprocess.run([cli, "worktree", "create", "--name", f"perf-w{i:02d}", "--repo", f"path:{repo}", "--setup", "skip",
                               "--json"], capture_output=True, text=True, timeout=180)
        try:
            made = json.loads(done.stdout).get("result", {})
        except ValueError:
            return []
        path = (made.get("worktree") or {}).get("path") or made.get("path")
        chats = []
        for _ in range(per if path else 0):
            launched = subprocess.run([cli, "agent", "launch", "--agent", "codex", "--surface", "chat", "--worktree", f"path:{path}",
                                       "--json", "--model", "gpt-5.6-luna", "--effort", "low"], capture_output=True, text=True, timeout=180)
            try:
                result = json.loads(launched.stdout)
                chat = ((result.get("result", result)).get("outcome") or {}).get("sessionId")
            except ValueError:
                chat = None
            if chat:
                chats.append(chat)
        return chats
    with ThreadPoolExecutor(6) as pool:
        return [chat for made in pool.map(make, range(count)) for chat in made]


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--chats", type=int, default=3)
    ap.add_argument("--serve", action="store_true")
    ap.add_argument("--worktrees", type=int, default=0, help="Orca worktrees, each with --per chats")
    ap.add_argument("--per", type=int, default=2)
    ap.add_argument("--long", type=int, default=0, help="chats with long transcripts (four replies of 600 words)")
    ap.add_argument("--stream-to", default="", help="only start a long streamed reply in these chats, then exit")
    ap.add_argument("--words", type=int, default=2400)
    ap.add_argument("--ready", default="", help="with --serve: write the world (base, chats, long) here as JSON once it is up")
    ap.add_argument("--history", type=int, default=0, help="wait until Orca's vault lists this many sessions")
    ap.add_argument("command", nargs=argparse.REMAINDER)
    a = ap.parse_args()
    command = a.command[1:] if a.command[:1] == ["--"] else a.command
    if a.stream_to:
        send([chat for chat in a.stream_to.split(",") if chat], a.words)
        return 0
    if os.environ.get("FIRE_E2E_CODEX_FIXTURE") != "1" or not os.environ.get("ORCA_USER_DATA_PATH"):
        print("perf: not a scratch world with the Codex test double")
        return 2
    folder = str(Path(os.environ["FIRE_E2E_WORKSPACE"]).parents[2])
    import e2e_chats
    e2e_chats.WORKSPACE = folder
    e2e_chats.chats_from_plus()  # the walk's "+" starts chats
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        port = probe.getsockname()[1]
    state = Path(tempfile.mkdtemp(prefix="perf-"))
    env = {**os.environ, "FIRE_STATE": str(state), "FIRE_NO_OPEN": "1", "FIRE_LIBRARY": "off"}
    for name in ("FIRE_PORT", "FIRE_ALLOWED_CHATS", "FIRE_E2E_WORKSPACE"):
        env.pop(name, None)
    base = f"http://127.0.0.1:{port}/"
    proc = subprocess.Popen([str(ROOT / ".venv/bin/python"), "-m", "fire_engine", "--door", f"fire={port}", "--no-warm"],
                            cwd=ROOT / "engine", stdout=open(state / "engine.log", "wb"), stderr=subprocess.STDOUT,
                            env=engine_env(env), start_new_session=True)
    stop = {"now": False}
    signal.signal(signal.SIGTERM, lambda *_: stop.__setitem__("now", True))
    try:
        deadline = time.monotonic() + 90
        while True:
            try:
                if tree(base).get("live") is True:
                    break
            except Exception:
                pass
            if proc.poll() is not None or time.monotonic() > deadline:
                print(f"perf: the live engine did not start; see {state / 'engine.log'}")
                return 1
            time.sleep(0.5)
        deadline = time.monotonic() + 240
        while a.history:  # the vault scans the seeded history in the background; measure Agents only once it is in
            try:
                import json, urllib.request
                with urllib.request.urlopen(base + "api/world?home=orca&kind=vaultRecord", timeout=30) as response:
                    if len(json.loads(response.read()).get("entities") or []) >= a.history:
                        break
            except Exception:
                pass
            if time.monotonic() > deadline:
                print(f"perf: the vault never listed {a.history} sessions")
                return 1
            time.sleep(3)
        others = worktree_chats(e2e_chats.ORCA_CLI, folder, a.worktrees, a.per) if a.worktrees else []
        chats = [e2e_chats.launch(**e2e_chats.MAIN) for _ in range(a.chats)]
        long = [e2e_chats.launch(**e2e_chats.MAIN) for _ in range(a.long)]
        deadline = time.monotonic() + 120
        while len(set(in_folder(tree(base), folder)[0]) & set(chats + long)) < len(chats + long):
            if time.monotonic() > deadline:
                print("perf: the panel never held the chats")
                return 1
            time.sleep(0.5)
        for turn in range(4 if long else 0):  # each long chat: four replies of 600 words, one turn at a time
            send(long, 600, seed=turn)
            time.sleep(3)
            deadline = time.monotonic() + 240
            while any(chat_states(base).get(chat) == "working" for chat in long) and time.monotonic() < deadline:
                time.sleep(1)
        print(f"perf: base {base} chats {','.join(chats)} long {','.join(long)} in worktrees {len(others)} engine pid {proc.pid} "
              f"log {state / 'engine.log'}", flush=True)
        if a.ready:
            Path(a.ready).write_text(json.dumps({"base": base, "chats": chats, "long": long, "worktreeChats": len(others),
                                                 "enginePid": proc.pid, "engineLog": str(state / "engine.log")}))
        if a.serve:
            while not stop["now"] and proc.poll() is None:
                time.sleep(0.5)
            return 0
        run_env = {**os.environ, "PERF_BASE": base, "PERF_CHATS": ",".join(chats), "PERF_LONG": ",".join(long),
                   "PERF_ENGINE_PID": str(proc.pid),
                   "PERF_STREAM": json.dumps([sys.executable, str(Path(__file__).resolve()), "--words", str(a.words), "--stream-to"])}
        return subprocess.run(command, env=run_env, timeout=2100).returncode
    finally:
        try:
            for chat in in_folder(tree(base), folder)[0]:
                e2e_chats.close(chat)
        except Exception as error:
            print(f"perf: could not list the chats to close ({error})")
        os.killpg(proc.pid, signal.SIGTERM)
        try:
            proc.wait(timeout=20)
        except subprocess.TimeoutExpired:
            os.killpg(proc.pid, signal.SIGKILL)
            proc.wait()


if __name__ == "__main__":
    sys.exit(main())
