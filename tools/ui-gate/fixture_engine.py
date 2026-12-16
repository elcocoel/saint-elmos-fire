"""UI gate fixture engine: a real Fire engine on
fixture chats, no Orca, no models. One engine serves the baseline and the candidate page alike.

    <engine root>/.venv/bin/python fixture_engine.py <engine root> <web dist> <port> [made-theme.json ...]

<engine root> is a repo checkout or export whose engine/ is served (the live export, for the before and the after
alike); <web dist> is the page. One project with a coordinator and four workers (Orca's own records, a fixture
orchestration store), every state a row can show (working, background, blocked, waiting, failed, done, idle), a
second workspace, an earlier chat, a second project with an unheard reply, and each chat's own context fullness.
Every time is fixed (the tree's capturedAt), so two runs draw the same pixels.
"""
import asyncio
import copy
import os
import shutil
import sqlite3
import sys
import tempfile
from pathlib import Path

ROOT = Path(sys.argv[1]).resolve()
WEB = Path(sys.argv[2]).resolve()
PORT = int(sys.argv[3])
sys.path[:0] = [str(ROOT / "engine/tests"), str(ROOT / "engine")]
sys.path.append(str(ROOT / "tools"))
from engine_env import fence  # noqa: E402
fence()  # live, keep and the installed Orca off before the engine reads them (tools/engine_env.py)
HOME = tempfile.mkdtemp(prefix="ui-gate-home-")
os.environ["FIRE_DIR"] = HOME
os.environ["FIRE_LIBRARY"] = "off"
os.environ["FIRE_ORCA_RUNTIME"] = str(Path(HOME) / "no-orca/orca-runtime.json")
os.environ["FIRE_ORCA_APPS"] = str(Path(HOME) / "no-orca/Orca.app")
CREW_DB = Path(HOME) / "orchestration.db"
os.environ["FIRE_ORCA_ORCHESTRATION_DB"] = str(CREW_DB)

from conftest import FakeOrcaChat, FakeResources, FakeStack  # noqa: E402
from fire_engine import app as routes  # noqa: E402
from fire_engine.heard import HeardMarks  # noqa: E402
from fire_engine.lane import ChatLane  # noqa: E402
from fire_engine.orca_chat import ChatInfo, build_tree, options_view  # noqa: E402
import uvicorn  # noqa: E402

NOW = 1794785437832
MIN, HOUR, DAY = 60_000, 3_600_000, 86_400_000
WS_MAIN = "r1::/tmp/fire"
WS_SHIP = "r1::/tmp/fire-ship"
WS_SES = "r2::/tmp/saint-elmo"

# id, title, agent, workspace, state, working mode, outcome, age, context % (None: the chat reports none)
CHATS = [
    ("claude_coord", "fire coordinator", "claude", WS_MAIN, "working", None, None, 0, 64),
    ("claude_side", "Ship round A: side panel", "claude", WS_MAIN, "working", None, None, 1 * MIN, 22),
    ("claude_msgs", "Ship round B: messages", "claude", WS_MAIN, "blocked", None, None, 3 * MIN, 41),
    ("claude_tabs", "Ship round C: tabs and panes", "claude", WS_MAIN, "waiting", None, None, 6 * MIN, 93),
    ("codex_gate", "Gate: composer pixels", "codex", WS_MAIN, "done", None, "failure", 12 * MIN, 78),
    ("codex_lint", "Lint sweep", "codex", WS_MAIN, "done", None, "success", 40 * MIN, 35),
    ("claude_notes", "Sam's notes", "claude", WS_MAIN, "done", None, "success", 2 * HOUR, 9),
    ("opencode_voice", "Voice tests", "opencode", WS_MAIN, "idle", None, None, 5 * HOUR, None),
    ("claude_art", "Setup page art", "claude", WS_MAIN, "done", None, "success", 2 * DAY, 52),
    ("codex_second", "Second app e2e", "codex", WS_SHIP, "working", "monitoring", None, 20 * MIN, 14),
    ("claude_tokens", "Theme factory", "claude", WS_SES, "done", None, "success", 25 * MIN, 27),
]
WORKERS = ["claude_side", "claude_msgs", "claude_tabs", "codex_gate"]
UNHEARD = {"claude_tokens"}
# A reply with code in it, for the "code" scene: every code colour a theme has, then added and removed lines.
CODE_REPLY = """The lamp now dims itself:

```ts
// Someone is reading, so stay bright.
export class Lamp implements Light {
  level: number = 0.8;

  dim(room: Room): string {
    const quiet = room.people === 0 && !room.reading;
    return quiet ? "low" : this.describe(`${this.level * 100}%`);
  }
}
```

```diff
- if (room.dark) return "on";
+ if (room.reading) return "bright";
```"""
FLIPS: dict[str, str] = {}  # a chat's state changed at run time (POST /test-fixture/state)
IDS = [c[0] for c in CHATS]
CONTEXT = {c[0]: c[8] for c in CHATS}
WINDOW = {"claude": 1_000_000, "codex": 400_000, "opencode": 200_000}
MODELS = {"claude": ("opus", "Opus 5.5"), "codex": ("gpt-5.6", "GPT-5.6"), "opencode": ("big-pickle", "Big Pickle")}


def crew_store() -> None:
    db = sqlite3.connect(CREW_DB)
    db.executescript("""
        create table runs (id text, objective text, coordinator_orca_session_id text, updated_at text);
        create table tasks (id text, run_id text, task_title text);
        create table dispatch_contexts (id text, run_id text, task_id text, status text, assignee_handle text,
            creator_orca_session_id text, assignee_orca_session_id text, created_at text);
        create table messages (id text, from_handle text, to_handle text, type text, created_at text);
    """)
    db.execute("insert into runs values ('run_ship', 'Ship round', 'claude_coord', '2026-11-20 21:00:00')")
    for i, worker in enumerate(WORKERS):
        db.execute("insert into tasks values (?, 'run_ship', ?)", (f"task_{i}", dict((c[0], c[1]) for c in CHATS)[worker]))
        db.execute("insert into dispatch_contexts values (?, 'run_ship', ?, 'dispatched', ?, 'claude_coord', ?, ?)",
                   (f"ctx_{i}", f"task_{i}", f"worker_{i}", worker, f"2026-11-20 21:0{i}:00"))
    db.commit()
    db.close()


class PanelChat(FakeOrcaChat):
    def __init__(self):
        super().__init__(chats=[ChatInfo(c[0], c[1], c[2], c[3].split("::")[1], c[4], True) for c in CHATS])
        reply = ("Three workers are on the ship round: the side panel, the messages, and tabs and panes. "
                 "Each sends a preview first; nothing is built before the user has looked.")
        self.records = {key: {"items": [], "working": False} for key in IDS}
        self.records["claude_coord"] = {"working": False, "items": [
            {"itemId": "u1", "revision": 0, "sequence": 1,
             "body": {"kind": "message", "role": "user", "blocks": [{"type": "text", "text": "Where are we with the ship round?"}]}},
            {"itemId": "a1", "revision": 0, "sequence": 2,
             "body": {"kind": "message", "role": "assistant", "blocks": [{"type": "text", "text": reply}]}},
        ]}

        self.records["claude_notes"] = {"working": False, "items": [
            {"itemId": "a1", "revision": 0, "sequence": 1,
             "body": {"kind": "message", "role": "assistant", "blocks": [{"type": "text", "text": CODE_REPLY}]}},
        ]}

    async def history(self, session_id, limit=30):
        page = copy.deepcopy(self.records.get(session_id, {"items": [], "working": False}))
        listed = {c[0]: c[4] for c in CHATS}.get(session_id)
        page["working"] = FLIPS.get(session_id, listed) == "working"  # the lane's own working fact follows the fixture state
        return page

    async def home_outline(self, session_id):
        return {"entries": []}

    async def list_tree(self, *, allowed=None, selected=None):
        snapshots = {}
        for sid, title, agent, ws, state, mode, outcome, age, _ctx in CHATS:
            state = FLIPS.get(sid, state)
            status = {"state": state, "mainAgent": {"stateStartedAt": NOW - age, "outcome": outcome}}
            if mode:
                status["workingMode"] = mode
            snapshots.setdefault(ws, []).append({"type": "agent-session", "sessionId": sid, "title": title, "agent": agent,
                                                 "chatStatus": status})
        worktrees = [
            {"id": WS_MAIN, "repoId": "r1", "projectId": "repo:r1", "displayName": "main"},
            {"id": WS_SHIP, "repoId": "r1", "projectId": "repo:r1", "displayName": "ship-round"},
            {"id": WS_SES, "repoId": "r2", "projectId": "repo:r2", "displayName": "main"},
        ]
        repos = [{"id": "r1", "path": "/tmp/fire", "displayName": "fire"},
                 {"id": "r2", "path": "/tmp/saint-elmo", "displayName": "Garden"}]
        return build_tree([{"worktree": ws, "tabs": tabs} for ws, tabs in snapshots.items()], worktrees, repos,
                          allowed=allowed, selected=selected, captured_at=NOW)

    async def chat_options(self, session_id):
        agent = session_id.split("_", 1)[0]
        model, label = MODELS.get(agent, ("m", "Model"))
        raw = {"current": {"model": model, "effort": "high"},
               "models": [{"id": model, "label": label, "efforts": [{"value": "high"}]}]}
        pct = CONTEXT.get(session_id)
        if pct is not None:
            window = WINDOW.get(agent, 200_000)
            # Orca's report as its schema has it (agent-session-context-usage-schema.ts): model, categories, capturedAt.
            raw["contextUsage"] = {"current": {"used": {"kind": "report", "model": model, "usedTokens": window * pct // 100,
                                                        "windowTokens": window, "percentage": pct, "categories": [],
                                                        "capturedAt": NOW}}}
        return options_view(session_id, raw)


class FixedHeard(HeardMarks):
    def annotate(self, tree):
        tree = super().annotate(tree)

        def walk(node):
            if isinstance(node, dict):
                for chat in node.get("chats") or []:
                    if chat.get("sessionId") in UNHEARD:
                        chat["unheard"] = True
                for key in ("projects", "workspaces", "children"):
                    for child in node.get(key) or []:
                        walk(child)

        walk(tree)
        return tree


if __name__ == "__main__":
    crew_store()
    fixture = PanelChat()
    lane = ChatLane(fixture, allowed=set(IDS))
    routes.resolve_stack = lambda _: FakeStack()
    state = Path(os.environ.get("FIRE_STATE") or tempfile.mkdtemp(prefix="ui-gate-state-"))
    os.environ.setdefault("FIRE_STATE", str(state))
    # The test package clears FIRE_DIR, so this engine reads made themes from its state folder.
    (state / "themes").mkdir(parents=True, exist_ok=True)
    for theme in sys.argv[4:]:
        shutil.copy(theme, state / "themes")
    class Flips:
        def mount(self, app):
            @app.post("/test-fixture/state/{chat}/{to}")
            async def flip(chat: str, to: str):
                FLIPS[chat] = to
                return {"ok": True}

            @app.post("/test-fixture/reset")
            async def reset():
                FLIPS.clear()
                return {"ok": True}

    guard, _ = routes.create_app(port=PORT, resources=FakeResources(), lane=lane, warm=False, web_dist=WEB,
                                 heard=FixedHeard(state), modules=[Flips()])
    print("Fixture ready", flush=True)
    uvicorn.run(guard, host="127.0.0.1", port=PORT, log_level="warning")
