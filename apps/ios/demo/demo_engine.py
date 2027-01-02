"""What the demo in Fire for iPhone and iPad is recorded from (record.mjs): Fire's own engine beside made-up apps, whose
chats are the story in story.json. The app itself never runs any of this.

    python demo_engine.py --engine <empty scratch folder> <port>    the engine and the seven made-up apps, until it is stopped
    python demo_engine.py --chats                                   every chat, step by step, as JSON
    python demo_engine.py --voice                                   the replies as sound files in voice/ (only after new words)

No agent, no app of this machine and no sound: the engine sees a made-up Orca and made-up bridges (saint_elmo_kit's own
fixture), a voice that is silence, and a home folder of its own. It refuses a folder that holds anything else.
"""
import asyncio
import json
import os
import signal
import sqlite3
import subprocess
import sys
import time
import uuid
from datetime import datetime, timezone
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[2]
sys.path[:0] = [str(ROOT / "engine/tests"), str(ROOT / "engine"), str(ROOT / "tools")]
STORY = json.loads((HERE / "story.json").read_text())
APPS = {app["id"]: app for app in STORY["apps"]}
#: The moment the demo is opened, wherever a time is written: demo.js moves every time by what has passed since.
OPENED = 1_800_000_000
MARK = ".fire-demo"


def iso(seconds: float) -> str:
    return datetime.fromtimestamp(seconds, timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.000Z")


def native(key: str) -> str:
    """An Orca chat's id: Orca's are uuids."""
    return str(uuid.uuid5(uuid.NAMESPACE_URL, f"fire-demo-{key}"))


def chat_name(chat: dict) -> str:
    return native(chat["id"]) if chat["app"] == "orca" else f"{chat['app']}~{chat['id']}"


def of(app: str) -> list[dict]:
    return [chat for chat in STORY["chats"] if chat["app"] == app]


def models(agent: str) -> list[dict]:
    return STORY["models"][STORY["runsOn"].get(agent, agent)]


# ── a chat as it stands: a contract chat's state ─────────────────────────────


def call(ident: str, step: dict, status: str = "completed", **more) -> dict:
    done = {"pastTenseMessage": step["name"], "success": True, "content": []} if status == "completed" else {}
    return {"kind": "toolCall", "toolCall": {
        "status": status, "toolCallId": ident, "toolName": step["name"], "displayName": step["name"],
        "invocationMessage": step["name"], "toolInput": json.dumps(step["input"], ensure_ascii=False),
        "confirmed": "not-needed", **done, **more}}


def message(words: str, folder: str, images=()) -> dict:
    return {"text": words, "origin": {"kind": "user"}, "attachments": [
        {"uri": f"file://{folder}/{name}", "displayKind": "image", "label": name} for name in images]}


def turn(chat: dict, number: int, one: dict, folder: str, parts: list, ended: str | None = None) -> dict:
    began = OPENED - 60 * one["mins"]
    end = {"state": ended, "duration": one.get("secs", 0) * 1000} if ended else {}
    return {"id": f"{chat['id']}-{number}", "message": message(one["you"], folder, one.get("images", ())), "usage": None,
            "startedAt": iso(began), "responseParts": parts, **end}


def words(said: str, ident: str = "answer") -> dict:
    return {"kind": "markdown", "id": ident, "content": said}


def opening(chat: dict, folder: str, parts: list | None = None, ended: str | None = None) -> dict:
    """The chat's state: its earlier turns, and the one it is on with these parts."""
    before = [turn(chat, n, one, folder, [words(one["says"])], "complete") for n, one in enumerate(chat.get("before", []))]
    if "you" not in chat:
        return {"turns": before}
    now = turn(chat, len(before), chat, folder, first(chat) if parts is None else parts, ended)
    return {"turns": [*before, now]} if ended else {"turns": before, "activeTurn": now}


def steps(chat: dict, rows: list[dict], start: int = 0, running: bool = True) -> list[dict]:
    """The rows of an agent's steps: all done but the last, while it runs."""
    return [call(f"step-{start + n}", row, "running" if running and n == len(rows) - 1 else "completed")
            for n, row in enumerate(rows)]


ASKED = [{"id": "once", "label": "Allow once", "kind": "approve"}, {"id": "always", "label": "Always allow", "kind": "approve"},
         {"id": "reject", "label": "Reject", "kind": "deny"}]  # Orca's own three


def question(chat: dict) -> dict:
    asks = chat["asks"]
    return {"id": "ask", "questions": [{"id": "which", "kind": "single-select", "message": asks["question"],
                                       "options": [{"id": f"o{n}", "label": one["label"]} for n, one in enumerate(asks["options"])]}]}


def first(chat: dict) -> list[dict]:
    shown = chat["steps"][:chat["shown"]]
    if "asks" in chat:
        return [*steps(chat, shown, running=False), {"kind": "inputRequest", "request": question(chat)}]
    if "wants" in chat:
        return [*steps(chat, shown, running=False), call("ask", chat["wants"]["step"], "pending-confirmation", options=ASKED)]
    return steps(chat, shown)


def then(chat: dict) -> list[list[dict]]:
    """What its turn holds after each step that comes while one watches, the last with its closing words."""
    rows = chat["steps"]
    return [steps(chat, rows[:n]) for n in range(chat["shown"] + 1, len(rows) + 1)]


# ── the chats step by step, in the form Fire's page takes them ───────────────


def chats() -> list[dict]:
    from engine_env import fence
    fence(world=False)
    from fire_engine.homes.chat import page_of
    from fire_engine.lane import view_item

    def stands(chat: dict, state: dict) -> dict:
        page = page_of(state, 0)
        active = state.get("activeTurn")
        items = page["items"]
        for item in items:
            if active and item["itemId"] == active["id"]:
                item["body"]["requestedAt"] = item["body"]["startedAt"]
        return {"items": [view_item(item) for item in items], "working": page["working"],
                "actionable": page["actionablePromptIds"], "turn": active["id"] if active else None}

    def changes(chat: dict, was: dict, states: list[dict]) -> list[dict]:
        out = []
        for state in states:
            now = stands(chat, state)
            known = {item["itemId"]: item for item in was["items"]}
            out.append({"items": [item for item in now["items"] if known.get(item["itemId"]) != item],
                        "gone": [ident for ident in known if ident not in {item["itemId"] for item in now["items"]}],
                        **{key: now[key] for key in ("working", "actionable", "turn")}})
            was = now
        return out

    made = []
    for chat in STORY["chats"]:
        folder = "/Demo/fire" if chat["app"] == "orca" else f"/Demo/{APPS[chat['app']]['folder']}"
        whole = lambda parts, ended=None: opening(chat, folder, parts, ended)  # noqa: E731
        now = stands(chat, opening(chat, folder))
        one = {"id": chat["id"], "sessionId": chat_name(chat), "app": chat["app"], "every": chat.get("every", 20), **now}
        done = [] if "you" not in chat else steps(chat, chat["steps"], running=False)
        last = lambda said: [whole([*done, words(said)], "complete")]  # noqa: E731
        if chat.get("goesOn"):  # the same steps once more, and again: each as it runs and as it is done
            count = len(chat["steps"])
            rows = [stands(chat, whole([*done, *steps(chat, [row], count + n)]))["items"][-1] for n, row in enumerate(chat["steps"])]
            over = [stands(chat, whole([*done, *steps(chat, [row], count + n, running=False)]))["items"][-1]
                    for n, row in enumerate(chat["steps"])]
            one["round"] = [{"runs": a, "done": b} for a, b in zip(rows, over)]
        elif "asks" in chat:
            asked, answers = question(chat), {}
            answered = [*steps(chat, chat["steps"][:chat["shown"]], running=False),
                        {"kind": "inputRequest", "request": asked, "response": "accept"}]
            for n, option in enumerate(chat["asks"]["options"]):
                more, start = option["steps"], len(chat["steps"])
                going = [whole([*answered, *steps(chat, more[:k], start)]) for k in range(1, len(more) + 1)]
                answers[f"o{n}"] = changes(chat, now, [*going, whole([*answered, *steps(chat, more, start, running=False), words(option["says"])], "complete")])
            refused = [*answered[:-1], {**answered[-1], "response": "cancel"}]
            one.update(answers=answers, stops=changes(chat, now, [whole(refused, "cancelled")])[0])
        elif "wants" in chat:
            before, step = steps(chat, chat["steps"][:chat["shown"]], running=False), chat["wants"]["step"]
            said = lambda choice, status, **more: [*before, call("ask", step, status, options=ASKED, confirmed="user-action", selectedOption=choice, **more)]  # noqa: E731
            one["choices"] = {}
            for choice in ASKED:
                states = [whole(said(choice, "cancelled", reason="denied"), "cancelled")] if choice["kind"] == "deny" else \
                    [whole(said(choice, "running")), whole([*said(choice, "completed"), words(chat["wants"]["says"])], "complete")]
                one["choices"][choice["id"]] = changes(chat, now, states)
            one["stops"] = one["choices"]["reject"][-1]
        elif "you" in chat:
            one["then"] = changes(chat, now, [*(whole(parts) for parts in then(chat)), *last(chat["says"])])
        if "when" in chat:  # the others are done: Orca's update from them, and the coordinator's last words
            when, by_id = chat["when"], {other["id"]: other for other in of("orca")}
            number, at = len(chat["before"]), OPENED * 1000
            senders = [{"party": {"address": by_id[key]["id"], "terminalHandle": None, "orcaSessionId": native(key)},
                        "name": by_id[key]["title"], "agent": by_id[key]["agent"], "relation": "worker"} for key in when["done"]]
            told = {"id": f"{chat['id']}-{number}", "message": {"text": when["mail"], "origin": {"kind": "user"}}, "usage": None, "startedAt": iso(OPENED)}
            states = [{"turns": opening(chat, folder)["turns"], "activeTurn": {**told, "responseParts": []}},
                      {"turns": [*opening(chat, folder)["turns"], {**told, "responseParts": [words(when["says"])], "state": "complete", "duration": 4000}]}]
            one["after"] = {"done": [native(key) for key in when["done"]], "then": changes(chat, now, states)}
            for stage in one["after"]["then"]:
                for item in stage["items"]:
                    if item["itemId"].endswith(":user"):
                        item["orca"]["body"]["from"] = {"kind": "agent", "senders": senders, "orchestration": {
                            "message": "mail-notice", "mailbox": one["sessionId"], "dispatchId": None, "messages": []}}
        made.append(one)
    return made


# ── what is said aloud ───────────────────────────────────────────────────────


def voice() -> None:
    """Every reply of the story, a sound file for each phrase as Fire cuts and speaks it, in the voice Fire's store pictures
    name. It is rendered to files: no sound device is opened. FIRE_KITTEN_PYTHON and HF_HUB_CACHE say where the voice is."""
    from engine_env import fence
    fence(world=False)
    from fire_engine import voice_engines
    from fire_engine.speech_log import canonical_phrases, speakable
    from fire_engine.speech_text import prepare
    ada = "kitten:en.ada"
    kitten = voice_engines.ENGINES["kitten"]
    row = next(one for one in kitten.catalog() if one["id"] == ada)
    said = {STORY["typed"]: []}

    def look(value) -> None:
        if isinstance(value, dict):
            if value.get("kind") == "message" and value.get("role") == "assistant" and value.get("text"):
                said.setdefault(value["text"], [])
            for one in value.values():
                look(one)
        elif isinstance(value, list):
            for one in value:
                look(one)
    look(chats())
    out = HERE / "voice"
    out.mkdir(exist_ok=True)
    for old in out.glob("*.ogg"):
        old.unlink()
    tts, files = kitten.make_tts(), {}
    for text, phrases in said.items():
        for phrase in canonical_phrases(text):
            if not speakable(phrase):
                continue
            if phrase not in files:
                files[phrase] = f"voice/{len(files) + 1:02d}.ogg"
                (HERE / files[phrase]).write_bytes(tts.render_bytes(prepare(phrase), ada, "en"))
            phrases.append({"text": phrase, "file": files[phrase]})
    tts.close()
    kept = {"voice": {**row, "lang": "en", "engine": "kitten", "clones": False}, "said": said}
    (out / "voice.json").write_text(json.dumps(kept, ensure_ascii=False, indent=1) + "\n")
    print(len(files), "phrases")


# ── the made-up apps ─────────────────────────────────────────────────────────


async def home(ident: str, scratch: Path) -> None:
    """One app on the rail: the kit's fixture bridge under that app's id, name and agent, with the story's chats."""
    from saint_elmo_kit import fixture_home, registry
    from saint_elmo_kit.host import Host
    app, homes = APPS[ident], scratch / "fire/homes"
    offered = models(app["agent"])
    schema = fixture_home.CONFIG_SCHEMA["properties"]
    efforts = offered[0].get("efforts") or []
    schema["model"].update(enum=[m["id"] for m in offered], enumLabels=[m["label"] for m in offered], default=offered[0]["id"])
    if efforts:
        schema["effort"].update(enum=[e["value"] for e in efforts], enumLabels=[e["label"] for e in efforts], default="high")
    else:
        schema.pop("effort")
    fixture_home.MODEL, fixture_home.PROVIDER = offered[0]["id"], app["agent"]

    class App(fixture_home.FixtureHome):
        def _workspace_id(self, folder):
            return folder.name

        async def x_where(self, conn, params):
            return {**await super().x_where(conn, params), "machine": STORY["computer"]}

        async def x_account_usage(self, conn, params):
            shape = fixture_home.shape
            return shape.account(shape.limits(app["agent"], name=app["name"], weekly=shape.window(20, shape.WEEK_MINUTES)))

    folder = scratch / "work" / app["folder"]
    folder.mkdir(parents=True, exist_ok=True)
    profile = App.profile(ident)
    profile = {**profile, "home": {"id": ident, "name": app["name"], "agent": app["agent"], "version": "1.0.0"},
               "notOffered": {}, "capabilities": [c for c in fixture_home.FULL_CAPABILITIES if c != "crew"]}
    registry.ensure_private_dir(homes)
    registry.write_private_json(homes / f"{ident}.json", {"name": app["name"], "agent": app["agent"]})
    registry.clear_stale_live(homes, ident)
    token = registry.new_token()
    host = Host(token=token, server_info={"name": ident, "version": "1.0.0"}, profile=profile)
    bridge = App(host, folder, home_id=ident)
    host.states[fixture_home.ROOT]["agents"] = [{"provider": app["agent"], "displayName": app["name"], "models": [
        {"id": m["id"], "provider": app["agent"], "name": m["label"]} for m in offered]}]
    for chat in list(bridge.chats.values()):
        bridge.remove_chat(chat)
    for one in reversed(of(ident)):
        chat = fixture_home.Chat(one["id"], one["title"], bridge.folder)
        bridge.add_chat(chat)
        now = opening(one, str(bridge.folder))["activeTurn"]
        host.emit(chat.chat, {"type": "chat/turnStarted", "turnId": now["id"], "message": now["message"], "startedAt": iso(time.time() - 60 * one["mins"])})
        bridge._sync_status(chat)
        host.states[chat.chat]["config"]["values"]["effort"] = "high" if efforts else None
    url = await host.serve_unix(registry.socket_path_for(homes, ident))
    registry.write_live(homes, ident, url=url, token=token, home_version="1.0.0")
    stop = asyncio.Event()
    for one in (signal.SIGTERM, signal.SIGINT):
        asyncio.get_running_loop().add_signal_handler(one, stop.set)
    await stop.wait()
    registry.remove_live(homes, ident)
    await host.close()


# ── the engine with a made-up Orca ───────────────────────────────────────────


def crew_store(path: Path) -> None:
    """Who runs whom, as Orca records it."""
    store = sqlite3.connect(path)
    store.executescript("""create table runs (id text, objective text, coordinator_orca_session_id text, updated_at text);
        create table tasks (id text, run_id text, task_title text);
        create table dispatch_contexts (id text, run_id text, task_id text, status text, assignee_handle text,
          creator_orca_session_id text, assignee_orca_session_id text, created_at text);
        create table messages (id text, from_handle text, to_handle text, type text, created_at text);""")
    titles = {chat["id"]: chat["title"] for chat in of("orca")}
    store.execute("insert into runs values ('r', '', ?, '2026-12-30 09:00:00')", (native("lead"),))
    for n, key in enumerate(STORY["runs"]):
        store.execute("insert into tasks values (?, 'r', ?)", (key, titles[key]))
        store.execute("insert into dispatch_contexts values (?, 'r', ?, 'dispatched', ?, ?, ?, ?)",
                      (key, key, "w_" + key, native("lead"), native(key), f"2026-12-30 09:{n:02d}:00"))
    store.commit()
    store.close()


def serve(scratch: Path) -> None:
    kept = dict(os.environ)
    from engine_env import fence
    fence(world=False)
    from conftest import FakeOrcaChat
    os.environ.clear()
    os.environ.update(kept)  # conftest makes a world for the unit tests; this engine keeps its own
    fence(world=False)
    from fire_engine import models_on_machine, orca_chat, orca_home
    from fire_engine.homes.chat import page_of
    from saint_elmo_kit import usage as shape
    models_on_machine.Models._process_rows = lambda self, *a, **k: []
    site, began = str((scratch / "work/fire").resolve()), time.time()
    mine = {native(chat["id"]): chat for chat in of("orca")}
    key = f"r1::{site}"
    tree = {"id": key, "repoId": "r1", "projectId": "repo:r1", "displayName": "main", "path": site,
            "branch": "refs/heads/main", "isMainWorktree": True}
    repo = {"id": "r1", "path": site, "displayName": STORY["project"], "kind": "git"}
    state = lambda chat: "waiting" if "asks" in chat else "blocked" if "wants" in chat else "working" if "you" in chat else "done"  # noqa: E731

    class Orca(FakeOrcaChat):
        def __init__(self, *_a, **_k):
            super().__init__(chats=[orca_chat.ChatInfo(ident, chat["title"], chat["agent"], "main", state(chat), True) for ident, chat in mine.items()])
            self.rpc = self

        async def call(self, method=None, params=None, *_a, **_k):
            agent = (params or {}).get("agent")
            return {"ok": True, "result": {
                "accounts.list": lambda: shape.account(shape.limits("claude", weekly=shape.window(34, shape.WEEK_MINUTES)),
                                                       shape.limits("codex", weekly=shape.window(20, shape.WEEK_MINUTES))),
                "agentSession.agents": lambda: {"agents": [{"agent": one} for one in STORY["newChat"]]},
                "preflight.detectAgents": lambda: STORY["newChat"],
                "agentSession.modelCatalog": lambda: {"models": models(agent)},
                "settings.get": lambda: {"settings": {"agentDefaultSurface": "chat"}},
                "settings.getAgentLaunch": lambda: {"settings": {"defaultTuiAgent": "claude"}},
            }.get(method, lambda: {"entries": [], "items": [], "sessions": []})()}

        async def list_tree(self, *, allowed=None, selected=None, **_k):
            tabs = [{"type": "agent-session", "sessionId": ident, "title": chat["title"], "agent": chat["agent"],
                     "chatStatus": {"state": state(chat), "mainAgent": {"stateStartedAt": int((began - 60 * chat["mins"]) * 1000),
                                                                      **({"outcome": "success"} if state(chat) == "done" else {})}}}
                    for ident, chat in mine.items()]
            return orca_chat.build_tree([{"worktree": key, "tabs": tabs}], [tree], [repo], allowed=allowed, selected=selected,
                                        captured_at=int(time.time() * 1000))

        async def history(self, session_id, limit=30):
            return {"fence": 1, **page_of(opening(mine[session_id], site), limit)}

        async def chat_options(self, session_id):
            offered = models(mine[session_id]["agent"])
            return orca_chat.options_view(session_id, {
                "current": {"model": offered[0]["id"], **({"effort": "high"} if offered[0].get("efforts") else {})}, "models": offered,
                "contextUsage": {"current": {"used": {"kind": "report", "usedTokens": 24000, "windowTokens": 200000, "percentage": 12}}}},
                mine[session_id]["agent"])

        async def chat_where(self, session_id):
            return orca_chat.where_view(session_id, key, [tree], [repo], STORY["computer"])

        async def home_outline(self, session_id):
            return {"entries": []}

        async def outline(self, session_id, *_a, **_k):
            return {"entries": []}

        async def chat_worktree(self, _session):
            return key

        def invalidate_model_catalogs(self):
            pass

        def invalidate_sidebar(self):
            pass

    class Home(orca_home.OrcaHome):
        heard = False

        def _is_present(self):
            return True

        async def _probe(self):
            Home.heard = True
            return True

        async def follow_unpaired(self):
            while True:
                await self.refresh(force=True)
                await asyncio.sleep(1)

    orca_chat.OrcaChat, orca_home.OrcaHome = Orca, Home
    orca_home._kept = lambda: None if Home.heard else "starting"
    voice = ROOT / "apps/fire/tests/e2e/made_up_voice_engine.py"  # each phrase a short silent clip, no sound device
    exec(compile(voice.read_text(), str(voice), "exec"), {"__name__": "__main__", "__file__": str(voice)})


def start(scratch: Path, port: int) -> int:
    """The engine and the apps in one group of processes, in a home folder of their own."""
    from engine_env import engine_env
    scratch.mkdir(parents=True, exist_ok=True, mode=0o700)
    if any(scratch.iterdir()):
        sys.exit("The demo's engine runs in an empty scratch folder.")
    if str(scratch.resolve()).startswith(str(Path.home().resolve() / "Library")):
        sys.exit("The demo's engine never runs among this machine's own apps.")
    (scratch / MARK).touch()
    for name in ("fire/homes", "state", "home", "work/fire"):
        (scratch / name).mkdir(parents=True, mode=0o700)
    (scratch / "state/first_run.json").write_text(json.dumps({"need": ["en"], "nice": []}))
    crew_store(scratch / "crew.db")
    env = engine_env({"PATH": "/usr/bin:/bin:/usr/sbin:/sbin", "HOME": str(scratch / "home"), "LANG": "en_US.UTF-8", "TMPDIR": os.environ.get("TMPDIR", "/tmp")},
                     world=False, FIRE_STATE=str(scratch / "state"), FIRE_DIR=str(scratch / "fire"),
                     FIRE_WEB_DIST=str(ROOT / "apps/fire/dist"), FIRE_NO_OPEN="1", FIRE_LIBRARY="off", FIRE_SCRATCH="1", FIRE_EDITION="alpha",
                     FIRE_ORCA_ORCHESTRATION_DB=str(scratch / "crew.db"), HF_HUB_OFFLINE="1", TRANSFORMERS_OFFLINE="1",
                     FIRE_MODELS=str(scratch / "models"), PYTHONDONTWRITEBYTECODE="1")
    me = [sys.executable, str(Path(__file__).resolve())]
    children = [subprocess.Popen([*me, "--home", ident, str(scratch)], env=env) for ident in APPS]
    time.sleep(2)
    children.append(subprocess.Popen([*me, "--serve", str(scratch), "--door", f"fire={port}", "--no-warm"], cwd=ROOT / "engine", env=env))

    def end(*_):
        for child in children:
            child.terminate()
    signal.signal(signal.SIGTERM, end)
    signal.signal(signal.SIGINT, end)
    code = children[-1].wait()
    end()
    for child in children:
        child.wait()
    return code


if __name__ == "__main__":
    mode = sys.argv[1] if len(sys.argv) > 1 else ""
    if mode == "--chats":
        print(json.dumps(chats(), ensure_ascii=False))
    elif mode == "--voice":
        voice()
    elif mode == "--engine":
        sys.exit(start(Path(sys.argv[2]), int(sys.argv[3])))
    elif mode in ("--home", "--serve"):
        folder = Path(sys.argv[3] if mode == "--home" else sys.argv[2])
        if not (folder / MARK).exists() or not os.environ.get("HOME", "").startswith(str(folder)):
            sys.exit("Only the demo's own engine starts this (--engine).")
        if mode == "--home":
            asyncio.run(home(sys.argv[2], folder))
        else:
            del sys.argv[1:3]
            serve(folder)
    else:
        sys.exit(__doc__)
