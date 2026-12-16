"""Seed a scratch HOME with synthetic agent-session history shaped like a heavy user's (Orca's vault reads it):
N Claude Code transcripts under ~/.claude/projects, spread over a few project folders, each a short user/assistant
exchange of made-up text. Never real data. Run inside a scratch world (tools/scratch-orca.sh run ...) or with --home.

    python tools/ui-gate/perf_seed.py --count 2000 [--home <scratch HOME>]
"""
import argparse
import json
import os
import random
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path

WORDS = ("panel rail chat pane split composer voice model token theme build test world record session list scroll "
         "render frame layout style tree folder branch commit review fix measure budget idle poll stream").split()


def sentence(rng: random.Random, n: int) -> str:
    return " ".join(rng.choice(WORDS) for _ in range(n)).capitalize() + "."


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--count", type=int, default=2000)
    ap.add_argument("--home", default=os.environ.get("HOME"))
    ap.add_argument("--projects", type=int, default=12)
    a = ap.parse_args()
    home = Path(a.home)
    if "scratch" not in str(home) and "perf-world" not in str(home) and ".gate" not in str(home):
        raise SystemExit(f"perf_seed: {home} does not look like a scratch HOME; refusing")
    rng = random.Random(7)
    now = datetime.now(timezone.utc)
    cwds = [str(home / "work" / f"project-{i}") for i in range(a.projects)]
    for cwd in cwds:
        Path(cwd).mkdir(parents=True, exist_ok=True)
    for i in range(a.count):
        cwd = rng.choice(cwds)
        folder = home / ".claude/projects" / cwd.replace("/", "-")
        folder.mkdir(parents=True, exist_ok=True)
        sid = str(uuid.UUID(int=rng.getrandbits(128)))
        t = now - timedelta(minutes=rng.randint(5, 60 * 24 * 60))
        lines, parent = [], None
        for turn in range(rng.randint(1, 6)):
            for role in ("user", "assistant"):
                u = str(uuid.UUID(int=rng.getrandbits(128)))
                t += timedelta(seconds=rng.randint(5, 300))
                text = sentence(rng, rng.randint(6, 40))
                message = ({"role": "user", "content": text} if role == "user" else
                           {"role": "assistant", "model": "claude-sonnet-5-5", "type": "message",
                            "content": [{"type": "text", "text": text}]})
                lines.append({"parentUuid": parent, "isSidechain": False, "type": role, "message": message, "uuid": u,
                              "timestamp": t.isoformat().replace("+00:00", "Z"), "userType": "external",
                              "entrypoint": "cli", "cwd": cwd, "sessionId": sid, "version": "2.1.318", "gitBranch": "main"})
                parent = u
        (folder / f"{sid}.jsonl").write_text("".join(json.dumps(l) + "\n" for l in lines))
    print(f"perf_seed: {a.count} sessions in {home / '.claude/projects'}")


if __name__ == "__main__":
    main()
