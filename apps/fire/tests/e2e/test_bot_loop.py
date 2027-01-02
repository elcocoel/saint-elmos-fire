"""The whole bot loop from Fire, as Orca 1.4.310 runs it, on a scratch Orca, with three made-up bots.

A coordinator that improves over time, a plant seller and a book finder are each made through
Fire's New bot (headless Chromium, bot_settings_page.mjs). Then, per bot: its instructions and memory are edited in
Fire and Orca's files hold them; the user chats in its Home Chat from Fire's composer and the agent answers; the bot
writes its items, asks the user a Needs you question and starts a worker the way a bot does, with Orca's own CLI run
from its chat (ORCA_AGENT_SESSION_ID); Fire shows the items, the count, the question and the worker; the user answers
in Fire and Orca hands the answer to the bot; the item shows its links as chips and its arrows step to the next item; the
user manages the item from its header; a new Home Chat still has the memory and the instructions.

The bot's side runs Orca's CLI because the scratch world's Codex double answers without running commands: the calls
are the ones a bot's agent makes, from the bot's own chat. Nothing touches the user's Orca or Fire.

    FIRE_WEB_DIST=<dir>    the built page to run (default apps/fire/dist)
    BOT_LOOP_KEEP=1        keep the world afterwards (for a look)
    BOT_LOOP_SHOTS=<dir>   where the screens go (default the world's shots folder)
    BOT_PAGE_BROWSER=webkit  drive the bundled WebKit instead of Chromium
    BOT_LOOP_ONLY=<name>   only the checks whose name starts so, on the world a BOT_LOOP_KEEP run left (its bots and
                           workers); a world that isn't there is made in full first
"""
from __future__ import annotations

import datetime
import json
import os
import re
import shutil
import signal
import socket
import subprocess
import sys
import tempfile
import time
import urllib.request
import zlib
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[3]
SCRATCH = ROOT / "tools/scratch-orca.sh"
LABELS = json.loads((ROOT / "packages/orca-bots/src/generated/labels.json").read_text())

# Three made-up bots: name, what it is for, what it remembers, an item it takes on, the question it asks, a worker.
BOTS = [
    {"name": "Conductor", "purpose": "Coordinate my other bots and get better at it every week.",
     "soul": "Plan the week with the user. Keep each bot on one job.", "fact": "Weekly review is on Friday morning",
     "item": "Plan this week's work", "ask": "Which goal comes first this week?", "options": ["Sell the fern", "Pick the books"],
     "ask2": "Who reviews the plan?", "options2": ["The user", "Scout"], "worker": "Weekly plan draft"},
    {"name": "Seller", "purpose": "Sell plants online for a fair price.",
     "soul": "Write short, honest listings. Never go under the floor price.", "fact": "Buyers prefer pickup on weekends",
     "item": "Price the fern", "ask": "Lowest price for the fern?", "options": ["200", "250"],
     "worker": "Fern listing draft"},
    {"name": "Scout", "purpose": "Find books for a reading club, and draft the invitations.",
     "soul": "Look for short novels. Send the user only the best three.", "fact": "The club meets on Thursdays",
     "item": "Shortlist books for this quarter", "ask": "Add the short stories too?", "options": ["Yes", "No"],
     "worker": "Book shortlist"},
]


# ── outside the fence: pytest brings the world up, runs the loop inside it, takes it down ───────────────────────────

def _png() -> bytes:
    """A small picture (an 8 by 8 square), as a bot attaches one to a comment."""
    def chunk(kind: bytes, body: bytes) -> bytes:
        return len(body).to_bytes(4, "big") + kind + body + zlib.crc32(kind + body).to_bytes(4, "big")
    rows = b"".join(b"\x00" + b"\xd0\x60\x30" * 8 for _ in range(8))
    return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", (8).to_bytes(4, "big") * 2 + b"\x08\x02\x00\x00\x00")
            + chunk(b"IDAT", zlib.compress(rows)) + chunk(b"IEND", b""))


def test_bot_loop():
    import pytest
    if not Path("/Applications/Orca.app").exists():  # ui-gate-ok: the copy the scratch world runs
        pytest.skip("needs an Orca to copy for the scratch world (tools/scratch-orca.sh runs only the copy)")
    dist = Path(os.environ.get("FIRE_WEB_DIST") or ROOT / "apps/fire/dist").resolve()
    if not (dist / "index.html").is_file():
        pytest.skip(f"{dist} is not built")
    world = ROOT / ".gate/bot-loop-e2e/world"  # git-ignored; new each run
    shots = Path(os.environ.get("BOT_LOOP_SHOTS") or world / "shots")
    env = {**os.environ, "SCRATCH_ORCA_DIR": str(world), "SCRATCH_ORCA_CODEX": "fixture"}
    env.pop("SCRATCH_ORCA_CODEX_AUTH", None)
    only = os.environ.get("BOT_LOOP_ONLY") if (world / "state.json").is_file() else None
    if not only:
        subprocess.run([str(SCRATCH), "down"], env=env, capture_output=True, timeout=120)
        shutil.rmtree(world, ignore_errors=True)
    driver = None
    try:
        up = subprocess.run([str(SCRATCH), "up"], env=env, capture_output=True, text=True, timeout=300)
        assert up.returncode == 0, f"the scratch Orca did not come up:\n{(up.stdout + up.stderr)[-2000:]}"
        browsers = os.environ.get("PLAYWRIGHT_BROWSERS_PATH") or str(Path.home() / "Library/Caches/ms-playwright")
        cli = world / "app/Orca.app/Contents/Resources/bin/orca"  # the copy's own CLI, as a bot's chat runs it
        inside = []
        if os.environ.get("BOT_PAGE_BROWSER") == "webkit":
            # WebKit can't start inside the fence (it needs the services the fence denies): the headless page runs out
            # here, on the scratch engine's port, and the loop inside drives it over one loopback connection.
            ports = []
            for _ in range(2):
                with socket.socket() as probe:
                    probe.bind(("127.0.0.1", 0))
                    ports.append(probe.getsockname()[1])
            shots.mkdir(parents=True, exist_ok=True)
            driver = subprocess.Popen(["node", str(HERE / "bot_settings_page.mjs"), f"http://127.0.0.1:{ports[0]}", str(shots),
                                       "--listen", str(ports[1])], cwd=ROOT,
                                      env={**os.environ, "PLAYWRIGHT_BROWSERS_PATH": browsers, "BOT_PAGE_BROWSER": "webkit"})
            inside = [f"BOT_LOOP_PORT={ports[0]}", f"BOT_PAGE_DRIVER={ports[1]}"]
        run = subprocess.run([str(SCRATCH), "run", "env", f"FIRE_WEB_DIST={dist}", f"PLAYWRIGHT_BROWSERS_PATH={browsers}",
                              f"BOT_LOOP_ORCA_CLI={cli}", f"BOT_LOOP_ONLY={only or ''}", *inside,
                              str(ROOT / ".venv/bin/python"), str(Path(__file__)), "inside", str(shots)],
                             env=env, capture_output=True, text=True, timeout=1500)
        print(run.stdout + run.stderr)
        assert run.returncode == 0, "the bot loop failed (see output above)"
    finally:
        if driver is not None and driver.poll() is None:
            driver.terminate()
            try:
                driver.wait(timeout=20)
            except subprocess.TimeoutExpired:
                driver.kill()
        if not os.environ.get("BOT_LOOP_KEEP"):
            subprocess.run([str(SCRATCH), "down"], env=env, capture_output=True, timeout=120)
            shutil.rmtree(world, ignore_errors=True)


# ── inside the fence ──────────────────────────────────────────────────────────────────────────────────────────────

def main(shots: Path) -> int:
    if not os.environ.get("ORCA_USER_DATA_PATH") or not os.environ.get("BOT_LOOP_ORCA_CLI"):
        print("bot loop: not a scratch world (test_bot_loop.py brings one up)")
        return 2
    sys.path.insert(0, str(ROOT / "tools"))
    sys.path.insert(0, str(ROOT / "engine"))
    sys.path.insert(0, str(HERE))
    from engine_env import engine_env  # noqa: E402  (its engine never starts the installed Orca)
    import e2e_chats  # noqa: E402
    import test_bot_settings as kit  # noqa: E402  (its Page driver and until; its own test is not collected here)
    from fire_engine.orca_chat import OrcaChat  # noqa: E402

    def orca(method: str, params: dict | None = None):
        return e2e_chats._run(lambda: OrcaChat()._result(method, params or {}))

    def as_bot(chat: str, *args: str) -> dict:
        """Orca's CLI from the bot's chat: what the bot's agent runs (its session names the bot)."""
        env = {**os.environ, "ORCA_AGENT_SESSION_ID": chat}
        done = subprocess.run([os.environ["BOT_LOOP_ORCA_CLI"], *args, "--json"], env=env, capture_output=True, text=True,
                              timeout=180)
        try:
            answer = json.loads(done.stdout)
        except ValueError:
            answer = {}
        assert answer.get("ok"), f"orca {' '.join(args[:3])}: {done.stdout[-600:]} {done.stderr[-300:]}"
        return answer.get("result") or {}

    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        port = int(os.environ.get("BOT_LOOP_PORT") or probe.getsockname()[1])
    state = Path(tempfile.mkdtemp(prefix="bot-loop-"))
    env = {**os.environ, "FIRE_STATE": str(state), "FIRE_NO_OPEN": "1", "FIRE_LIBRARY": "off"}
    for name in ("FIRE_PORT", "FIRE_ALLOWED_CHATS", "FIRE_E2E_WORKSPACE", "BOT_LOOP_ORCA_CLI", "BOT_LOOP_PORT", "BOT_PAGE_DRIVER"):
        env.pop(name, None)
    base = f"http://127.0.0.1:{port}"
    engine = subprocess.Popen([str(ROOT / ".venv/bin/python"), "-m", "fire_engine", "--door", f"fire={port}", "--no-warm"],
                              cwd=ROOT / "engine", stdout=open(state / "engine.log", "wb"), stderr=subprocess.STDOUT,
                              env=engine_env(env), start_new_session=True)

    def http(method: str, path: str, body=None):
        data = json.dumps(body).encode() if body is not None else None
        request = urllib.request.Request(base + path, data=data, method=method,
                                         headers={"content-type": "application/json", "origin": base})
        try:
            with urllib.request.urlopen(request, timeout=60) as response:
                return response.status, json.loads(response.read() or b"null")
        except urllib.error.HTTPError as exc:
            return exc.code, json.loads(exc.read() or b"null")

    def bots() -> dict:
        return {b["name"]: b for b in orca("bots.list")["bots"]}

    until = kit.until
    results: list[tuple[str, bool, str]] = []
    page = None
    only = os.environ.get("BOT_LOOP_ONLY") or None

    def check(name: str, step):
        if only and not name.startswith(only):
            return
        try:
            step()
            results.append((name, True, ""))
            print(f"PASS {name}", flush=True)
        except Exception as exc:  # noqa: BLE001 - every step runs; the run fails at the end
            results.append((name, False, str(exc)))
            print(f"FAIL {name}: {str(exc)[:800]}", flush=True)
            try:
                page("shot", name=f"fail-{name.split(':')[0].replace(' ', '-')}.png")
            except Exception:  # noqa: BLE001
                pass

    def history(chat: str) -> str:
        return json.dumps(orca("agentSession.history", {"sessionId": chat, "direction": "tail", "limit": 50}))

    def read_file(bot: dict, path: str) -> str:
        try:
            return orca("files.read", {"worktree": f"id:folder:{bot['folderWorkspaceId']}", "relativePath": path}).get("content") or ""
        except Exception:  # noqa: BLE001 - not there yet
            return ""

    def panel(bot_id: str) -> str:
        return f"[data-bot-page='{bot_id}']"

    def itemsview_header(view: str) -> str:
        return " ".join((page("text", sel=f"{view} .fm-bot-item-title") or "").split())

    def open_bot(bot_id: str, tab: str = "home"):
        page("click", sel=f"[data-bot-id='{bot_id}']")
        page("wait", sel=panel(bot_id))
        while page("count", sel="[data-bot-settings]"):
            page("click", sel="[data-settings-leave]")
        page("click", sel=f"{panel(bot_id)} [data-bot-tab={tab}]")

    def open_settings(bot_id: str, page_id: str):
        open_bot(bot_id)
        page("click", sel=f"{panel(bot_id)} [data-bot-panel-gear]")
        page("wait", sel="[data-bot-settings]")
        page("click", sel=f"[data-setting='{page_id}'] .fm-settings-open")
        until(lambda: page("attr", sel="[data-bot-settings]", name="data-bot-settings") == page_id, f"the {page_id} page is open")

    def fresh(keep: dict | None = None):
        # A window as a build kept it: Fire's panes and bot pages forgotten, then `keep` written, then a load.
        page("eval", js="""(() => { for (const key of Object.keys(localStorage)) {
          if (key.startsWith('fire.split-layout') || key.startsWith('fire.bot-pa')) localStorage.removeItem(key); } })()""")
        for key, value in (keep or {}).items():
            page("eval", js=f"localStorage.setItem({json.dumps(key)}, {json.dumps(value)})")
        page("goto", url="/")
        page("wait", sel="[data-bots-add]", timeout=30_000)

    def alone(bot_id: str):
        """The bot's page in a window that isn't shared out among every chat the checks before opened: an open adds a
        group and never replaces one, and five groups leave each bot's page about 100px."""
        fresh()
        open_bot(bot_id)

    made: dict[str, dict] = {}
    try:
        e2e_chats.close(e2e_chats.launch("codex"))  # a new Orca starts its chat host, and with it its live streams, on its first chat
        until(lambda: engine.poll() is None and http("GET", "/api/tree")[1].get("live") is True
              or (engine.poll() is not None and kit._raise(f"the engine ended; see {state / 'engine.log'}")),
              "the engine's live connection to Orca", 90)
        page = kit.Page(base, shots)
        page("goto", url="/")
        page("wait", sel="[data-bots-add]", timeout=30_000)

        # ── make: each bot through Fire's New bot, on the agent the scratch world answers with ──
        for spec in BOTS:
            def create(spec=spec):
                page("click", sel="[data-bots-add]")
                page("click", sel="[data-bots-add-item=bot]")
                page("wait", sel="[data-new-bot]")
                page("fill", sel="[data-new-bot-name]", value=spec["name"], blur=False)
                page("fill", sel="[data-new-bot-purpose]", value=spec["purpose"], blur=False)
                # WebKit's innerText ends the button's words with a line break (its chevron); Chromium's doesn't.
                until(lambda: (page("text", sel="[data-new-bot-agent]") or "").strip() == LABELS["bots.new.chatDefault"],
                      "Orca's agents are read")
                page("click", sel="[data-new-bot-agent]")
                page("click", sel="[data-new-bot-agent-menu] .fm-agent-rail-tab[aria-label=Codex]")
                page("click", sel="[data-new-bot-agent]")
                page("gone", sel="[data-new-bot-agent-menu]")
                page("click", sel="[data-new-bot-create]")
                bot = until(lambda: bots().get(spec["name"]), f"Orca lists {spec['name']}", 60)
                page("gone", sel="[data-new-bot]")
                bot = until(lambda: (lambda b: b if b.get("chatSessionId") else None)(bots()[spec["name"]]),
                            f"{spec['name']}'s Home Chat is open", 60)
                assert bot["agent"] == "codex", bot["agent"]
                until(lambda: spec["purpose"] in read_file(bot, "SOUL.md"), f"{spec['name']}'s SOUL.md has its purpose")
                made[spec["name"]] = bot
                page("shot", name=f"1-made-{spec['name']}.png")
            check(f"make {spec['name']}: New bot in Fire, Orca holds it with its Home Chat", create)

        # ── edit: instructions and memory in Fire, in Orca's files ──
        for spec in BOTS:
            def edit(spec=spec):
                bot = made[spec["name"]]
                open_settings(bot["id"], "soul")
                page("click", sel="[data-soul-edit-start]")
                page("fill", sel="[data-soul-edit]", value=f"# {spec['name']}\n\n{spec['purpose']}\n\n{spec['soul']}", blur=False)
                page("click", sel="[data-soul-save] [type=submit]")
                until(lambda: spec["soul"] in read_file(bot, "SOUL.md"), "Orca's SOUL.md has the instructions written in Fire")
                page("click", sel="[data-settings-leave]")
                open_settings(bot["id"], "memory")
                page("fill", sel="[data-memory-add]", value=spec["fact"], enter=True)
                until(lambda: spec["fact"] in read_file(bot, "MEMORY.md"), "Orca's MEMORY.md has the fact added in Fire")
                page("shot", name=f"2-memory-{spec['name']}.png")
            check(f"edit {spec['name']}: instructions and memory from Fire", edit)

        # ── chat: the user writes in the Home Chat from Fire's composer, and the agent answers ──
        for spec in BOTS:
            def chat(spec=spec):
                bot = made[spec["name"]]
                home = bot["chatSessionId"]
                open_bot(bot["id"], "chats")
                page("click", sel=f"{panel(bot['id'])} [data-bot-chat='{home}']")
                said = f"Hello {spec['name']}, what is first today?"
                replies = history(home).count("Here is a short answer")
                page("wait", sel=".se-composer-textarea")
                page("fill", sel=".se-composer-textarea", value=said, blur=False)
                page("click", sel=".se-composer-send")
                until(lambda: said in history(home), "Orca's Home Chat has the user's words", 60)
                until(lambda: history(home).count("Here is a short answer") > replies, "the bot answered in its Home Chat", 90)
                until(lambda: page("count", sel=f"text={said}"), "Fire's transcript shows the user's words")
                page("shot", name=f"3-chat-{spec['name']}.png")
            check(f"chat {spec['name']}: the Home Chat from Fire's composer", chat)

        # ── work: the bot writes its items, asks the user, starts a worker; Fire shows all of it ──
        for spec in BOTS:
            def work(spec=spec):
                bot = made[spec["name"]]
                home = bot["chatSessionId"]
                doing = as_bot(home, "bot", "item", "add", "--title", spec["item"], "--status", "in-progress")["item"]
                asking = as_bot(home, "bot", "item", "add", "--title", spec["ask"].rstrip("?"))["item"]
                ask = ["bot", "item", "set", str(asking["number"]), "--status", "needs-you", "--comment", "One thing to settle first.",
                       "--ask", spec["ask"]]
                for option in spec["options"]:
                    ask += ["--option", option]
                if spec.get("ask2"):  # a second question in the same ask: Fire shows them as steps
                    ask += ["--ask", spec["ask2"], *[flag for option in spec["options2"] for flag in ("--option", option)]]
                as_bot(home, *ask)
                started = as_bot(home, "orchestration", "worker-start", "--spec", f"{spec['worker']}.", "--task-title", spec["worker"],
                                 "--agent", "codex", "--worktree", "new-top-level", "--repo", "name:repo",
                                 "--name", spec["worker"].lower().replace(" ", "-"), "--item", str(doing["number"]))
                assert started.get("dispatchId"), started
                spec["doing"], spec["asking"], spec["dispatch"] = doing["uid"], asking["uid"], started["dispatchId"]
                spec["asking_number"] = asking["number"]
                open_bot(bot["id"], "home")
                until(lambda: page("count", sel=f"{panel(bot['id'])} [data-group=needs_you] [data-item='{asking['uid']}']"),
                      "Fire lists the question under Needs you")
                assert page("count", sel=f"{panel(bot['id'])} [data-item='{doing['uid']}']"), "Fire lists the item in progress"
                until(lambda: "1 needs you" in (page("attr", sel=f"{panel(bot['id'])} [data-bot-tab=home]", name="aria-label") or ""),
                      "the Home tab counts what needs the user")
                # New since the user last looked: the bot's rows carry Orca's dot, and showing the list moves the
                # user's seen mark in Orca (bots.items.owner.opened), as Orca's own list does.
                until(lambda: page("count", sel=f"{panel(bot['id'])} [data-item='{doing['uid']}'] [data-unseen]")
                      and page("count", sel=f"{panel(bot['id'])} [data-item='{asking['uid']}'] [data-unseen]"),
                      "the bot's new rows carry a dot")
                until(lambda: (bots()[spec["name"]].get("itemsSeen") or 0) > 0, "Orca holds the user's seen mark, moved by Fire")
                page("shot", name=f"4-items-{spec['name']}.png")
                page("click", sel=f"{panel(bot['id'])} [data-bot-tab=chats]")
                until(lambda: page("count", sel=f"{panel(bot['id'])} [data-worker='worker:{started['dispatchId']}']"),
                      "Fire lists the worker under the Home Chat that started it")
                page("shot", name=f"5-worker-{spec['name']}.png")
            check(f"work {spec['name']}: items, a Needs you question and a worker, as the bot writes them", work)

        # ── workers: the worker's row under the Home Chat opens the worker's own chat (Orca's BotChatTreeWorkerRow) ──
        for spec in BOTS:
            def worker(spec=spec):
                bot = made[spec["name"]]
                home, key = bot["chatSessionId"], f"worker:{spec['dispatch']}"

                def worker_chat():
                    # The Home Chat's crew (GET /api/crew, from Orca's orchestration store): the worker it manages.
                    managing = ((http("GET", "/api/crew")[1].get("chats") or {}).get(home) or {}).get("sections", {})
                    return next((row["openTarget"]["sessionId"] for row in managing.get("managing") or []
                                 if (row.get("task") or {}).get("title") == spec["worker"]), None)
                chat = until(worker_chat, "Orca's store names the worker's chat, managed by the Home Chat", 60)
                spec["worker_chat"] = chat
                alone(bot["id"])
                open_bot(bot["id"], "chats")
                row = f"{panel(bot['id'])} [data-worker='{key}']"
                until(lambda: page("count", sel=f"{row} [data-worker-open='{key}']"), "the worker's row opens a chat", 60)
                page("click", sel=f"{row} [data-worker-open='{key}']")
                until(lambda: page("count", sel=f"[data-tab-id='{chat}'][data-active='true']"),
                      "Fire shows the worker's own chat, in front")
                page("shot", name=f"6-worker-chat-{spec['name']}.png")
            check(f"worker {spec['name']}: its row in Chats opens the worker's chat", worker)

        # ── answer: the user opens the item in Fire, sees the question and answers it (a quick reply, their own words,
        #    or the row's Comment…); Orca hands the answer to the bot, naming the question, and moves the item on ──
        ways = {"Conductor": "quick reply", "Seller": "own words", "Scout": "row comment"}
        for spec in BOTS:
            def answer(spec=spec):
                bot = made[spec["name"]]
                way, words = ways[spec["name"]], spec["options"][-1]
                alone(bot["id"])
                row = f"{panel(bot['id'])} [data-item='{spec['asking']}']"
                if way == "row comment":
                    page("hover", sel=row)
                    page("click", sel=f"{row} [data-row-menu='{spec['asking']}']")
                    page("click", sel="[data-row-menu-item=comment]")
                    page("fill", sel=f"{row} [data-item-comment]", value=words, enter=True)
                else:
                    page("click", sel=f"{row} [data-item-open]")
                    view = f"{panel(bot['id'])} [data-bot-item='{spec['asking']}']"
                    page("wait", sel=f"{view} [data-item-question]")
                    text = page("text", sel=f"{view} [data-item-question]")
                    assert spec["ask"] in text and all(option in text for option in spec["options"]), text
                    assert LABELS["bots.items.ask.suggested"] not in text, "no reply is suggested when the bot names none"
                    assert itemsview_header(view) == f"#{spec['asking_number']} {spec['ask'].rstrip('?')}", itemsview_header(view)
                    page("shot", name=f"6-question-{spec['name']}.png")
                    if way == "quick reply" and spec.get("ask2"):
                        # Steps (BotItemQuestionStep): the first pick folds its line and the box replies to the next;
                        # the pick that fills the last line sends both as one comment, "Question → answer" each.
                        page("click", sel=f"{view} [data-quick-reply='{words}']")
                        until(lambda: page("count", sel=f"{view} [data-item-folded]"), "the first answer folds to its line")
                        assert spec["ask2"] in (page("text", sel=f"{view} [data-item-replying]") or ""), "the box replies to the next"
                        assert "1 of 2" in (page("text", sel=f"{view} [data-item-steps]") or "")
                        page("shot", name=f"6b-steps-{spec['name']}.png")
                        second = spec["options2"][-1]
                        page("click", sel=f"{view} [data-quick-reply='{second}']")
                        words = f"{spec['ask']} → {words}\n{spec['ask2']} → {second}"
                    elif way == "quick reply":
                        page("click", sel=f"{view} [data-quick-reply='{words}']")
                    else:
                        words = f"{words}, and keep the receipt"
                        page("fill", sel=f"{view} [data-item-other]", value=words, enter=True)
                shown = lambda: orca("bots.items.show", {"item": spec["asking"], "botId": bot["id"]})  # noqa: E731
                until(lambda: any(e.get("kind") == "commented" and (e.get("data") or {}).get("text") == words
                                  for e in shown().get("events") or []), "Orca has the user's answer on the item", 30)
                until(lambda: shown().get("item", {}).get("status") == "working", "the answer moved the item to In progress", 30)
                if way != "row comment":
                    view = f"{panel(bot['id'])} [data-bot-item='{spec['asking']}']"
                    until(lambda: page("count", sel=f"{view} [data-item-question]") == 0, "the question is answered in Fire's item view")
                    until(lambda: all(line in (page("text", sel=view) or "") for line in words.split("\n")),
                          "Fire's Activity shows the answer")
                    page("shot", name=f"7-answered-{spec['name']}.png")
                    page("click", sel=f"{view} [data-item-back]")
                until(lambda: not page("count", sel=f"{panel(bot['id'])} [data-group=needs_you]"), "nothing needs the user in Fire")
            check(f"answer {spec['name']}: the user answers in Fire ({ways[spec['name']]}), the bot gets it", answer)

        # ── links: the item's links as Orca's chips under its header (BotItemLinkChips): the worker, a page and a file the
        #    bot linked; the worker's chip opens its chat. ↑ ↓ step to the other item in the group (BotItemStepper) ──
        for spec in BOTS:
            def links(spec=spec):
                bot = made[spec["name"]]
                home, uid = bot["chatSessionId"], spec["doing"]
                number = orca("bots.items.show", {"item": uid, "botId": bot["id"]})["item"]["number"]
                page_url, file = f"https://example.com/{spec['name'].lower()}-listing", f"notes/{spec['name'].lower()}.md"
                as_bot(home, "bot", "item", "link", str(number), page_url, file)
                alone(bot["id"])
                page("click", sel=f"{panel(bot['id'])} [data-item='{uid}'] [data-item-open]")
                view = f"{panel(bot['id'])} [data-bot-item='{uid}']"
                until(lambda: page("count", sel=f"{view} [data-item-chip=web]") and page("count", sel=f"{view} [data-item-chip=file]"),
                      "Fire shows the page and the file the bot linked as chips")
                assert page("count", sel=f"{view} [data-item-chip=worker]"), "the worker's chip"
                assert f"{spec['name'].lower()}.md" in (page("text", sel=f"{view} [data-item-chip=file]") or "")
                assert f"example.com/{spec['name'].lower()}-listing" in (page("text", sel=f"{view} [data-item-chip=web]") or "")
                page("shot", name=f"7a-links-{spec['name']}.png")
                # The answered question joined it In progress: the arrows step between the two.
                until(lambda: (page("text", sel=f"{view} [data-item-place]") or "").endswith("/ 2"), "the place says which of two")
                first = (page("text", sel=f"{view} [data-item-place]") or "").startswith("1")
                page("click", sel=f"{view} [data-item-step={'next' if first else 'previous'}]")
                other = f"{panel(bot['id'])} [data-bot-item='{spec['asking']}']"
                until(lambda: page("count", sel=f"{other} [data-item-place]"), "the arrow opens the other item")
                page("click", sel=f"{other} [data-item-step={'previous' if first else 'next'}]")
                until(lambda: page("count", sel=f"{view} [data-item-chip=worker]"), "and back")
                page("click", sel=f"{view} [data-item-chip=worker]")
                until(lambda: page("count", sel=f"[data-tab-id='{spec['worker_chat']}'][data-active='true']"),
                      "the worker's chip opens the worker's chat in front")
                # The worker's chat in front shows the bot's page afresh, on Home's list.
                open_bot(bot["id"], "home")
                if page("count", sel=f"{panel(bot['id'])} [data-item-back]"):
                    page("click", sel=f"{panel(bot['id'])} [data-item-back]")
            check(f"links {spec['name']}: the item's links as chips, the worker's opens its chat; the arrows step", links)

        # ── manage: the item's header from Fire, as Orca's (BotItemHeader, BotItemAssigneeRow, BotItemChatLink): Waiting with
        #    what it waits on, a snooze, the user taking it; Orca's record says so, and the Chat row opens the chat ──
        manages = {"Conductor": "waiting", "Seller": "snooze", "Scout": "take it"}
        for spec in BOTS:
            def manage(spec=spec):
                bot = made[spec["name"]]
                way, uid = manages[spec["name"]], spec["doing"]
                shown = lambda: orca("bots.items.show", {"item": uid, "botId": bot["id"]})["item"]  # noqa: E731
                alone(bot["id"])
                view = f"{panel(bot['id'])} [data-bot-item='{uid}']"
                page("click", sel=f"{panel(bot['id'])} [data-item='{uid}'] [data-item-open]")
                page("wait", sel=f"{view} [data-item-menu=status]")
                if way == "waiting":
                    page("click", sel=f"{view} [data-item-menu=status]")
                    page("click", sel=f"{view} [data-item-menu-pick=waiting]")
                    page("fill", sel=f"{view} [data-item-wait] input", value="The editor's notes", blur=False)
                    page("click", sel=f"{view} [data-item-wait-set]")
                    until(lambda: shown().get("status") == "waiting" and (shown().get("wait") or {}).get("text") == "The editor's notes",
                          "Orca holds it Waiting on what the user said")
                    until(lambda: "Waiting" in (page("text", sel=f"{view} [data-item-menu=status]") or ""), "Fire's header says Waiting")
                    until(lambda: "The editor's notes" in (page("text", sel=f"{view} [data-item-wait-card]") or ""),
                          "Activity ends with the Waiting card, what it waits on")
                elif way == "snooze":
                    page("click", sel=f"{view} [data-item-menu=status]")
                    page("click", sel=f"{view} [data-item-menu-pick=snooze-tomorrow]")
                    until(lambda: (shown().get("snoozedUntil") or 0) > time.time() * 1000, "Orca holds it snoozed until tomorrow")
                    until(lambda: page("count", sel=f"{view} [data-item-snoozed]"), "Fire's header says until when")
                else:
                    page("click", sel=f"{view} [data-item-menu=assignee]")
                    page("click", sel=f"{view} [data-item-menu-pick=owner]")
                    until(lambda: (shown().get("assignee") or {}).get("kind") == "owner", "Orca has the user acting on it")
                    until(lambda: "You" in (page("text", sel=f"{view} [data-item-menu=assignee]") or ""), "Fire's Assignee says You")
                    page("click", sel=f"{view} [data-item-chat]")
                    until(lambda: page("count", sel=f"[data-tab-id='{bot['chatSessionId']}'][data-active='true']"),
                          "the Chat row opens the item's chat in front")
                page("shot", name=f"7b-manage-{spec['name']}.png")
                open_bot(bot["id"], "home")
                page("click", sel=f"{panel(bot['id'])} [data-item-back]")
            check(f"manage {spec['name']}: the item's header from Fire ({manages[spec['name']]}), Orca's record says so", manage)

        # ── stop: the worker's row says how long it has run, counting, as Orca's BotChatTreeWorkerRow; Stop on the row
        #    stops it as the user (Orca's workerDockStop, for the Home Chat that started it); Orca's record says it ended ──
        for spec in BOTS:
            def stop(spec=spec):
                bot = made[spec["name"]]
                key = f"worker:{spec['dispatch']}"

                def tree_worker():
                    tree = orca("bots.chatTree", {"botId": bot["id"]})
                    return next((w for c in tree.get("chats") or [] for w in (c.get("running") or []) + (c.get("finished") or [])
                                 if w.get("dispatchId") == spec["dispatch"]), None)
                assert (tree_worker() or {}).get("state") in ("running", "needs-you", "asking-bot", "unreachable"), tree_worker()
                alone(bot["id"])
                open_bot(bot["id"], "chats")
                row = f"{panel(bot['id'])} [data-worker='{key}']"
                page("wait", sel=row)
                if not page("count", sel=f"{row} [data-worker-meta]"):  # an idle worker says Idle in its place
                    first = until(lambda: page("text", sel=f"{row} [data-worker-time]"), "the row says how long it has run")
                    assert re.fullmatch(r"\d+s|\d+m \d+s|\d+h \d+m \d+s", first.strip()), first
                    until(lambda: page("text", sel=f"{row} [data-worker-time]") != first, "and counts while it runs")
                page("hover", sel=row)
                page("click", sel=f"{row} [data-worker-stop='{key}']")
                until(lambda: (tree_worker() or {}).get("state") in ("done", "failed"), "Orca's record says the worker ended", 60)
                until(lambda: page("count", sel=f"{row}[data-settled]"), "Fire's row reads settled", 30)
                assert not page("count", sel=f"{row} [data-worker-stop]"), "a settled worker offers no Stop"
                assert not page("count", sel=f"{row} [data-worker-stop-problem]"), page("text", sel=f"{row} [data-worker-stop-problem]")
                page("shot", name=f"7c-stopped-{spec['name']}.png")
            check(f"stop {spec['name']}: the worker's row counts its time, and Stop ends it in Orca", stop)

        # ── improve: the bot remembers on its own; a new Home Chat keeps the memory and the instructions ──
        for spec in BOTS:
            def improve(spec=spec):
                bot = made[spec["name"]]
                learned = f"{spec['name']} learned: answers come faster in the morning"
                orca("bots.memory.edit", {"callerSessionId": bot["chatSessionId"], "botId": bot["id"], "text": learned})
                until(lambda: learned in read_file(bot, "MEMORY.md"), "the bot's own fact is in its memory")
                was = bot["chatSessionId"]
                alone(bot["id"])
                page("click", sel=f"[data-window-group]:has({panel(bot['id'])}) [data-tab-new-button]")
                page("click", sel=f"[data-bot-menu='{bot['id']}'] [data-new-home-chat]")
                page("click", sel="[role=dialog] button, [role=alertdialog] button", text="New Home Chat")
                fresh = until(lambda: (lambda c: c if c and c != was else None)(bots()[spec["name"]].get("chatSessionId")),
                              "Orca has a new Home Chat", 60)
                memory, soul = read_file(bot, "MEMORY.md"), read_file(bot, "SOUL.md")
                assert spec["fact"] in memory and learned in memory, "the memory outlives the chat"
                assert spec["soul"] in soul, "the instructions outlive the chat"
                open_settings(bot["id"], "memory")
                until(lambda: page("count", sel=f"[data-memory-forget='{learned}']"), "Fire shows what the bot learned")
                made[spec["name"]] = {**bot, "chatSessionId": fresh}
                page("shot", name=f"8-memory-{spec['name']}.png")
            check(f"improve {spec['name']}: memory and instructions outlive the chat", improve)

        if only:  # a kept world: its bots as Orca has them
            made.update(bots())

        # ── side chat: for each agent of the bot's + menu, a side chat closed while empty (its ×: Fire hides it, Orca keeps
        #    it open) and asked for again. Orca hands the same empty chat out, and it comes in front in the pane, empty,
        #    with its message box, and stays: asked for once more, and after a reload ──
        def side_chat():
            bot = made["Seller"]
            group = f"[data-window-group]:has({panel(bot['id'])})"
            menu = f"[data-bot-menu='{bot['id']}']"
            alone(bot["id"])

            def front() -> str | None:
                return page("attr", sel=f"{group} [data-tab-id][aria-selected=true]", name="data-tab-id")

            def ask(agent: str, same: str | None = None) -> str:
                """New <agent> Chat in the bot's + menu: another chat comes in front, or the `same` one, and is there to stay."""
                others = {bot["chatSessionId"], front()}
                page("click", sel=f"{group} [data-tab-new-button]")
                page("click", sel=f"{menu} [role=menuitem][data-agent='{agent}']")
                chat = until(lambda: (lambda id: id if id and (id == same if same else id not in others) else None)(front()),
                             f"the new {agent} chat is in front", 40)
                stays(chat, f"the new {agent} chat")
                return chat

            def stays(chat: str, what: str):
                for _ in range(8):  # longer than a read of the tree, which is what took it away
                    time.sleep(0.5)
                    assert front() == chat, f"{what} stays in front, not {front()}"
                page("wait", sel=f"{group} .se-composer-textarea")
                assert not page("value", sel=f"{group} .se-composer-textarea"), f"{what} is empty"

            page("click", sel=f"{group} [data-tab-new-button]")
            offered = [choice["agent"] for choice in orca("bots.agentChoices", {"botId": bot["id"]})["newChatAgents"]]
            until(lambda: page("count", sel=f"{menu} [role=menuitem][data-agent]") == len(offered), f"the menu lists {offered}", 30)
            page("press", key="Escape")
            agents = [agent for agent in ("claude", "codex") if agent in offered]
            print(f"side chat: {', '.join(agents)}", flush=True)
            for agent in agents:
                first = ask(agent)
                page("click", sel=f"[data-tab-id='{first}'] [data-tab-close-button]")
                page("gone", sel=f"[data-tab-id='{first}']")
                ask(agent, same=first)  # Orca hands its open, empty chat out again
                page("shot", name=f"8b-side-chat-{agent}.png")
                ask(agent, same=first)
                page("goto", url="/")
                until(lambda: front() == first, f"after a reload the {agent} chat is in front", 30)
                stays(first, f"after a reload the {agent} chat")
        check("side chat: one closed while empty and asked for again comes back in front and stays", side_chat)

        # ── item: the rest of Orca's item view (BotItemView and its pieces). The bot asks two questions in one comment that
        #    carries a picture and a file, the first pick-several (--multi), and links a file and a wait. In Fire: the
        #    comment's picture and file card; keys 1–n check the rows and ⌘↓ steps the focus; Next folds the line; a
        #    reload keeps the held pick; the key that fills the last line sends both, as Orca's one comment. Then ⌘⌥↓ ↑
        #    step to the next item and back, the file chip opens the file in the bot's group, the wait chip's card cancels
        #    the wait in Orca, Pick a time… snoozes to a day and time from the calendar, and files attached in the box go
        #    with a comment as Orca's images and @paths ──
        def item():
            bot = made["Seller"]
            home, box = bot["chatSessionId"], panel(bot["id"])
            work = state / "item-files"
            work.mkdir(exist_ok=True)
            png = work / "floor-plan.png"
            png.write_bytes(_png())
            notes = work / "measurements.txt"
            notes.write_text("Fern 40 x 30\n")
            added = as_bot(home, "bot", "item", "add", "--title", "Stage the rooms")["item"]
            uid, number = added["uid"], str(added["number"])
            as_bot(home, "bot", "item", "set", number, "--status", "needs-you", "--comment", "Plans attached.",
                   "--file", str(png), "--file", str(notes),
                   "--ask", "Which rooms?", "--option", "Kitchen", "--option", "Hall", "--option", "Garden", "--multi",
                   "--ask", "When?", "--option", "Today", "--option", "Tomorrow")
            as_bot(home, "bot", "item", "link", number, "SOUL.md")
            # Another item In progress, where the answered one goes: ⌘⌥↓ ↑ step between them.
            as_bot(home, "bot", "item", "add", "--title", "Price the fern", "--status", "in-progress")
            by = (datetime.datetime.now().astimezone() + datetime.timedelta(hours=3)).isoformat(timespec="seconds")
            as_bot(home, "automations", "create", "--name", "The buyer's reply", "--bot", bot["name"], "--once", "--by", by,
                   "--prompt", "Read the buyer's reply", "--item", number)
            shown = lambda: orca("bots.items.show", {"item": uid, "botId": bot["id"]})  # noqa: E731
            view = f"{box} [data-bot-item='{uid}']"

            def open_item():
                open_bot(bot["id"], "home")
                if page("count", sel=f"{box} [data-item-back]"):
                    page("click", sel=f"{box} [data-item-back]")
                page("click", sel=f"{box} [data-item='{uid}'] [data-item-open]")
                page("wait", sel=f"{view} [data-item-steps]")
            alone(bot["id"])
            open_item()
            # The comment's picture, read through the engine, and its file as chat's card. Under the questions, it is read
            # once it is scrolled to.
            until(lambda: page("count", sel=f"{view} [data-image-strip] img"), "the comment has its picture")
            page("eval", js=f"""document.querySelector("{view} [data-image-strip] img").scrollIntoView({{ block: 'center' }})""")
            until(lambda: page("eval", js=f"""[...document.querySelectorAll("{view} [data-image-strip] img")]
              .some((img) => img.complete && img.naturalWidth > 0)"""), "the comment's picture shows")
            until(lambda: "measurements.txt" in (page("text", sel=f"{view} [data-text-attachment]") or ""), "and its file's card")
            # Keys: the digits check the pick-several rows, ⌘↓ steps the focus through them.
            page("eval", js=f"document.querySelector({json.dumps(view)}).focus()")
            page("press", key="1")
            page("press", key="3")
            pressed = lambda name: page("attr", sel=f"{view} [data-quick-reply='{name}']", name="aria-pressed")  # noqa: E731
            until(lambda: pressed("Kitchen") == "true" and pressed("Garden") == "true" and pressed("Hall") == "false",
                  "1 and 3 check Kitchen and Garden")
            page("press", key="ControlOrMeta+ArrowDown")
            focused = lambda: page("eval", js="document.activeElement?.getAttribute('data-quick-reply')")  # noqa: E731
            until(lambda: focused() == "Kitchen", "⌘↓ focuses the first row")
            page("press", key="ControlOrMeta+ArrowDown")
            until(lambda: focused() == "Hall", "and the next")
            page("shot", name="12a-item-multi.png")
            page("click", sel=f"{view} [data-item-multi-send]")
            until(lambda: "Kitchen, Garden" in (page("text", sel=f"{view} [data-item-folded]") or ""), "Next folds the line")
            # A reload keeps the held pick (Orca keeps them across a restart).
            page("goto", url="/")
            page("wait", sel="[data-bots-add]", timeout=30_000)
            open_item()
            until(lambda: "Kitchen, Garden" in (page("text", sel=f"{view} [data-item-folded]") or ""), "the held pick outlived the reload")
            assert "When?" in (page("text", sel=f"{view} [data-item-step-line]") or ""), "the next line is open"
            page("eval", js=f"document.querySelector({json.dumps(view)}).focus()")
            page("press", key="2")
            sent = lambda: [(e.get("data") or {}).get("text") or "" for e in shown().get("events") or []  # noqa: E731
                            if e.get("kind") == "commented"]
            until(lambda: any("Kitchen, Garden" in text and "Tomorrow" in text for text in sent()),
                  "the key that fills the last line sends both, one comment", 30)
            until(lambda: not page("count", sel=f"{view} [data-item-question]"), "the question is answered in Fire")
            assert not page("eval", js=f"""Object.keys(localStorage).some((key) => key.startsWith('fire.bot-item-answers:') && key.includes({json.dumps(uid)}))"""), \
                "nothing held stays once sent"
            # ⌘⌥↓ ↑ step to another item in its group and back: opened again from In progress, where the answer moved it.
            page("click", sel=f"{view} [data-item-back]")
            page("click", sel=f"{box} [data-group=working] [data-item='{uid}'] [data-item-open]")
            until(lambda: not (page("text", sel=f"{view} [data-item-place]") or "/ 1").endswith("/ 1"),
                  "the answered item has a place among others In progress")
            first = (page("text", sel=f"{view} [data-item-place]") or "").startswith("1")
            page("eval", js=f"document.querySelector({json.dumps(view)}).focus()")
            page("press", key=f"ControlOrMeta+Alt+{'ArrowDown' if first else 'ArrowUp'}")
            until(lambda: not page("count", sel=view) and page("count", sel=f"{box} [data-bot-item]"), "⌘⌥ steps to the other item")
            page("eval", js=f"document.querySelector({json.dumps(box + ' [data-bot-item]')}).focus()")
            page("press", key=f"ControlOrMeta+Alt+{'ArrowUp' if first else 'ArrowDown'}")
            until(lambda: page("count", sel=view), "and back")
            # The file chip opens the file in the bot's group.
            page("click", sel=f"{view} [data-item-chip=file]")
            until(lambda: page("count", sel=f"[data-window-group]:has([data-bot-group='{bot['id']}']) [data-tab-id]", text="SOUL.md"),
                  "the file chip opens SOUL.md in the bot's group")
            # The wait chip's card: what it waits for, until when; Cancel deletes the wait in Orca.
            open_item_again = lambda: page("count", sel=view) or open_item()  # noqa: E731
            open_item_again()
            wait_id = next(link["ref"] for link in shown()["item"].get("links") or [] if link.get("kind") == "automation")
            waits = lambda: [a for a in as_bot(home, "automations", "list").get("automations") or []  # noqa: E731
                             if a.get("id") == wait_id]
            assert waits(), "Orca holds the wait"
            until(lambda: page("count", sel=f"{view} [data-item-chip=automation]"), "the wait's chip")
            page("click", sel=f"{view} [data-item-chip=automation]")
            until(lambda: page("count", sel=f"{view} [data-item-wait-cancel]"), "its card offers Cancel")
            page("shot", name="12b-item-wait-card.png")
            page("click", sel=f"{view} [data-item-wait-cancel]")
            until(lambda: not waits(), "Cancel deletes the wait in Orca", 30)
            # Pick a time…: the day after tomorrow on the calendar, 10:00 AM; Orca holds that wake time.
            day = datetime.date.today() + datetime.timedelta(days=2)
            page("click", sel=f"{view} [data-item-menu=status]")
            page("click", sel=f"{view} [data-item-menu-pick=snooze-pick]")
            page("wait", sel=f"{view} [data-item-snooze-pick] [data-month-calendar]")
            if not page("count", sel=f"{view} [data-day='{day.year}-{day.month - 1}-{day.day}']:not([disabled])"):
                page("click", sel=f"{view} [data-month-step=next]")
            page("click", sel=f"{view} [data-day='{day.year}-{day.month - 1}-{day.day}']")
            page("click", sel=f"{view} [data-item-menu=snooze-time]")
            page("click", sel=f"{view} [data-item-menu-pick=time-600]")
            page("shot", name="12c-item-pick-a-time.png")
            page("click", sel=f"{view} [data-item-snooze-set]")
            wake = int(datetime.datetime.combine(day, datetime.time(10, 0)).timestamp() * 1000)
            until(lambda: shown()["item"].get("snoozedUntil") == wake, f"Orca holds it snoozed until {day} 10:00", 30)
            until(lambda: page("count", sel=f"{view} [data-item-snoozed]"), "Fire's header says until when")
            # Files attached in the box go with the comment: the picture as Orca's image, the text file as an @path.
            page("file", sel=f"{view} [data-item-attach-input]", path=[str(png), str(notes)])
            until(lambda: page("count", sel=f"{view} [data-item-attached=stored]") == 2, "both files are stored for the item's chat", 30)
            page("fill", sel=f"{view} [data-item-comment-box]", value="Photos of the hall", blur=False)
            page("click", sel=f"{view} [data-item-comment-send]")

            def with_files():
                for event in shown().get("events") or []:
                    data = event.get("data") or {}
                    if event.get("kind") == "commented" and (data.get("text") or "").startswith("Photos of the hall"):
                        return event
                return None
            event = until(with_files, "Orca has the comment", 30)
            images = (event.get("data") or {}).get("images") or []
            assert [i.get("name") for i in images] == ["floor-plan.png"], f"the picture is the comment's image: {images}"
            assert "@" in event["data"]["text"] and "measurements.txt" in event["data"]["text"], event["data"]["text"]
            comment = f"{view} [data-item-event='{event['id']}']"
            until(lambda: page("eval", js=f"""[...document.querySelectorAll("{comment} [data-image-strip] img")]
              .some((img) => img.complete && img.naturalWidth > 0)"""), "Fire shows the comment's picture")
            until(lambda: "measurements.txt" in (page("text", sel=f"{comment} [data-text-attachment]") or ""), "and its file")
            page("shot", name="12d-item-files.png")
        check("item: Orca's item view, its picks, keys, held answers, chips, Pick a time and files", item)

        # ── worker card: a worker's row has Orca's hover card (WorkerActivityDetails): its agent, chat, workspace and
        #    branch, the branch read from the workspace when Orca's record names none (Orca reads its store, Fire Orca's
        #    worktree list); a search's hit names the branch on line 2. (A terminal worker's row opens its terminal, from
        #    its Dispatch's terminal or its pane: the engine's and the page's tests hold it. The scratch Codex double runs
        #    as Python, so Orca, which checks a terminal's foreground process, refuses worker-start --terminal here.) ──
        def worker_card():
            bot = made["Seller"]
            box = panel(bot["id"])
            tree = orca("bots.chatTree", {"botId": bot["id"]})
            chat, worker = next((c, w) for c in tree.get("chats") or [] for w in (c.get("running") or []) + (c.get("finished") or [])
                                if w.get("worktreeId") and w.get("dispatchId"))
            chat_title = "Home Chat" if chat.get("origin") == "home" else chat.get("title")
            worktree = next(w for w in orca("worktree.list", {})["worktrees"] if w["id"] == worker["worktreeId"])
            branch = (worker.get("branch") or worktree["branch"]).removeprefix("refs/heads/")
            key = worker["key"]
            open_bot(bot["id"], "chats")
            row = f"{box} [data-worker='{key}']"
            page("wait", sel=row)
            page("hover", sel=f"{row} .fm-bot-row-title")
            card = f"[data-worker-card='{key}']"
            until(lambda: page("count", sel=card), "its hover card shows")
            words = " ".join((page("text", sel=card) or "").split())
            assert f"Workspace {worktree['displayName']}" in words and f"Branch {branch}" in words and f"Chat {chat_title}" in words, words
            page("shot", name="13a-worker-card.png")
            page("fill", sel=f"{box} .fm-bot-search input", value=worker["title"], blur=False)
            until(lambda: branch in (page("text", sel=f"{box} [data-worker-hits] [data-worker='{key}'] [data-worker-line]") or ""),
                  "a search's hit names the branch on line 2")
            page("shot", name="13b-worker-hit.png")
            page("fill", sel=f"{box} .fm-bot-search input", value="", blur=False)
        check("worker card: a worker's hover card says its chat, workspace and branch; a search's hit names the branch", worker_card)

        # ── item link: the bot answers in its Home Chat with a link to an item, `[title](item:<n>)`, the way Orca's bots
        #    link their items. A click opens that item in the bot's item view on its page, in its own group, and the
        #    window stays: it never loads again.
        #    An `orca://` link in the same reply is plain, as in Orca, and doesn't reload either ──
        def item_link():
            bot = made["Seller"]
            home, box = bot["chatSessionId"], panel(bot["id"])
            title = f"Book the van {int(time.time()) % 100000}"  # its own words, on a kept world too
            added = as_bot(home, "bot", "item", "add", "--title", title)["item"]
            uid, number = added["uid"], added["number"]
            said = (f"reply with exactly: Next is [{title}](item:{number}). "
                    f"See [the bot in Orca](orca://bot/{bot['id']}).")
            open_bot(bot["id"], "chats")
            page("click", sel=f"{box} [data-bot-chat='{home}']")
            group = f"[data-window-group]:has([data-bot-group='{bot['id']}'])"
            composer = f"{group} .se-composer-textarea"
            page("wait", sel=composer)
            page("fill", sel=composer, value=said, blur=False)
            page("click", sel=f"{group} .se-composer-send")
            # The user's words hold the link too: the bot's answer is the second.
            until(lambda: history(home).count(f"(item:{number})") >= 2, "the bot answered with the item's link", 90)
            link = f"{group} a:has-text('{title}')"
            until(lambda: page("count", sel=link), "Fire's transcript draws the link")
            open_bot(bot["id"], "chats")  # the page on another tab: the link brings it back to Home
            page("eval", js="window.__fireStayed = location.href")
            page("click", sel=f"{group} a:has-text('the bot in Orca')")
            page("click", sel=link)
            view = f"{group} {box} [data-bot-item='{uid}']"
            until(lambda: page("count", sel=view), "the item opens in the bot's item view, in the bot's group")
            until(lambda: itemsview_header(view) == f"#{number} {title}", f"its header says #{number} {title}")
            assert page("eval", js="window.__fireStayed === location.href"), "the window never loaded again"
            assert page("attr", sel=link, name="href") is None, "the item link has no address to go to"
            assert page("attr", sel=f"{group} a:has-text('the bot in Orca')", name="href") is None, "nor the orca:// one"
            page("shot", name="14-item-link.png")
        check("item link: a bot's [title](item:<n>) in its Home Chat opens the item in its group, the window stays", item_link)

        # ── groups: a bot's page lives in the bot's own group, as Orca draws a bot's page in its own window. Opened from the
        #    sidebar it takes the focused group; Open Beside gives it a group of its own; each group draws its own bot's
        #    page. A page closed in one group stays closed there alone, and the chat takes the room; a window restored on a
        #    bot's home from a build before groups (only the shown workspace kept) still draws the bot's page ──
        def groups():
            seller, scout, conductor = made["Seller"], made["Scout"], made["Conductor"]

            def page_in_group(bot: dict) -> str:
                # The group (fm-window-group) around this bot's page, by the name its header says; "" when none.
                return page("eval", js=f"""(() => {{
                  const page = document.querySelector("[data-bot-group='{bot['id']}'] [data-bot-page]");
                  const group = page && page.closest('[data-window-group]');
                  return group ? group.querySelector('.fm-window-group-name').textContent : '';
                }})()""") or ""


            fresh()
            page("click", sel=f"[data-bot-id='{seller['id']}']")
            until(lambda: page_in_group(seller) == "Seller", "opened from the sidebar, Seller's page is in Seller's group")
            page("shot", name="9a-group-sidebar.png")
            page("eval", js=f"document.querySelector(\"[aria-label='More for Scout']\").click()")
            page("click", sel="[data-bot-row-menu] [data-open-beside]")
            until(lambda: page_in_group(scout) == "Scout", "Open Beside: Scout's page is in Scout's own group")
            assert page_in_group(seller) == "Seller", "and Seller's stays in Seller's"
            assert page("count", sel="[data-window-group]") == 2, "two groups"
            page("shot", name="9b-group-beside.png")
            # Scout's page closed: Seller's stays open, also after a reload, and Scout's chat takes the group's room.
            page("click", sel=f"[data-bot-group='{scout['id']}'] .fm-bot-page-button")
            page("goto", url="/")
            until(lambda: page_in_group(seller) == "Seller", "after a reload Seller's page is open")
            assert not page("count", sel=f"[data-bot-group='{scout['id']}'] [data-bot-page]"), "Scout's stays closed"
            assert not page("count", sel=f"[data-bot-group='{scout['id']}']"), "a closed page leaves nothing, not a rail or a strip"
            assert not page("count", sel=".fm-bot-group-rail"), "no bot sidebar of its own beside the page"
            page("shot", name="9c-group-closed-one.png")
            # Kept as builds before groups kept it: the shown workspace only, here Conductor's home (the voice last on
            # Conductor's chat, which a load opens again).
            page("click", sel=f"[data-bot-id='{conductor['id']}']")
            until(lambda: page_in_group(conductor) == "Conductor", "Conductor opened")
            fresh({"fire.split-layout.workspace": f"folder:{conductor['folderWorkspaceId']}"})
            until(lambda: page_in_group(conductor) == "Conductor", "a window restored on a bot's home draws the bot's page")
            page("shot", name="9d-group-restored.png")
        check("groups: each bot's page in its own group, from the sidebar and Open Beside; closed alone; restored", groups)

        # ── follow: what a bot's page opens lands in the bot's own group. A press on the page makes its group the focused
        #    one first, as a click in Orca's bot window makes that window the current one, so a file opened from Scout's
        #    Files (its SOUL.md) while Seller's group had focus opens beside Scout's chat, not in Seller's (or the leftmost) group ──
        def follow():
            seller, scout = made["Seller"], made["Scout"]
            assert read_file(scout, "SOUL.md"), "Scout has its SOUL.md"

            def focused() -> str:
                return page("eval", js="""(() => {
                  const group = document.querySelector('[data-window-group][data-focused]');
                  return group ? group.querySelector('.fm-window-group-name').textContent : '';
                })()""") or ""

            def tab_in(name: str, text: str) -> bool:
                return bool(page("eval", js=f"""(() => [...document.querySelectorAll('[data-window-group]')]
                  .filter((group) => group.querySelector('.fm-window-group-name').textContent === {json.dumps(name)})
                  .some((group) => [...group.querySelectorAll('[data-tab-id]')].some((tab) => tab.textContent.includes({json.dumps(text)}))))()"""))

            fresh()
            page("click", sel=f"[data-bot-id='{seller['id']}']")
            page("wait", sel=f"[data-bot-group='{seller['id']}'] [data-bot-page]")
            page("eval", js="document.querySelector(\"[aria-label='More for Scout']\").click()")
            page("click", sel="[data-bot-row-menu] [data-open-beside]")
            page("wait", sel=f"[data-bot-group='{scout['id']}'] [data-bot-page]")
            page("click", sel="[data-window-group]:has([data-bot-group='%s']) .fm-window-group-name" % seller["id"])
            until(lambda: focused() == "Seller", "Seller's group has focus")
            page("click", sel=f"[data-bot-group='{scout['id']}'] [data-bot-tab=files]")
            page("click", sel=f"[data-bot-group='{scout['id']}'] .fm-explorer-row:has-text('SOUL.md')", timeout=20_000)
            until(lambda: tab_in("Scout", "SOUL.md"), "the file opens in Scout's group")
            assert not tab_in("Seller", "SOUL.md"), "not in Seller's group"
            assert focused() == "Scout", "and Scout's group has focus"
            page("shot", name="11-follow-file.png")
        check("follow: what a bot's page opens lands in the bot's own group", follow)

        # ── a window kept by an older version: a floor from before groups restored
        #    whole into a bot's group, three panes of three workspaces under the bot's one name (the bot's chats; a worker's
        #    chat in one worktree; another in a second worktree), the page closed the old way. On load each workspace takes
        #    its own named group, the bot's page sits in the bot's group alone with no rail and no empty column, the page's
        #    toggle on the group's name closes it to nothing and opens it again, and every divider and the page's edge
        #    resize and are kept ──
        def kept_window():
            conductor = bots()["Conductor"]
            home_ws = f"folder:{conductor['folderWorkspaceId']}"
            names: dict[str, str] = {}
            where: dict[str, str] = {}
            others: dict[str, str] = {}

            def walk(workspaces):
                for ws in workspaces:
                    names[ws["id"]] = ws["name"]
                    for chat in ws.get("chats") or []:
                        where[chat["sessionId"]] = ws["id"]
                    walk(ws.get("children") or [])

            def read_tree():
                for project in http("GET", "/api/tree")[1].get("projects") or []:
                    walk(project["workspaces"])
                for chat, ws in where.items():
                    if not ws.startswith("folder:") and ws not in others.values():
                        others[chat] = ws
                return len(others) >= 2
            until(lambda: read_tree() or any("::" in ws for ws in names), "the tree lists the worktrees", 30)
            if not read_tree():
                # A kept world whose workers' chats are gone (its terminals ended with the machine): the user opens a
                # chat in two worktrees, as Orca's New chat does there.
                for ws in [w for w in names if not w.startswith("folder:") and "::" in w][:2]:
                    done = subprocess.run([os.environ["BOT_LOOP_ORCA_CLI"], "agent", "launch", "--agent", "codex", "--surface", "chat",
                                           "--worktree", f"path:{ws.split('::', 1)[1]}", "--json"], capture_output=True, text=True, timeout=180)
                    assert done.returncode == 0, f"a chat in {ws}: {done.stdout[-400:]} {done.stderr[-300:]}"
            until(read_tree, "two worktrees with a chat each", 60)
            home = conductor["chatSessionId"]
            bot_tabs = [home, *[c for c, ws in where.items() if ws == home_ws and c != home][:1]]
            (a, a_ws), (b, b_ws) = list(others.items())[:2]

            def pane(pid: str, tabs: list[str], bot: str | None = None) -> dict:
                return {"id": pid, "activeTabId": tabs[0], "tabOrder": tabs, "recentTabIds": tabs[::-1], **({"bot": bot} if bot else {})}
            kept = {"groups": {"p1": pane("p1", bot_tabs, conductor["id"]), "p2": pane("p2", [a]), "p3": pane("p3", [b])},
                    "layout": {"type": "split", "direction": "horizontal", "first": {"type": "leaf", "groupId": "p1"},
                               "second": {"type": "split", "direction": "horizontal", "first": {"type": "leaf", "groupId": "p2"},
                                          "second": {"type": "leaf", "groupId": "p3"}, "ratio": 0.5}, "ratio": 0.46},
                    "focusedGroupId": "p2"}
            fresh({"fire.split-layout.groups": json.dumps({"main": {"kind": "bot", "botId": conductor["id"], "homeWorkspaceKey": home_ws},
                                                            "windows": [], "layout": {"type": "leaf", "groupId": "main"}, "focused": "main"}),
                   "fire.split-layout.workspace": home_ws, f"fire.split-layout.ws:{home_ws}": json.dumps(kept),
                   "fire.bot-panel.closed": "1"})
            page("wait", sel=f"[data-tab-id='{b}']", timeout=30_000)
            time.sleep(3)  # the tree read and whatever it moves
            page("shot", name="10a-kept-window.png")
            groups_now = lambda: page("eval", js="""[...document.querySelectorAll('[data-window-group]')].map((group) => [
              group.querySelector('.fm-window-group-name')?.textContent ?? '',
              [...group.querySelectorAll('[data-tab-id]')].map((tab) => tab.getAttribute('data-tab-id'))])""") or []
            until(lambda: len(groups_now()) == 3, f"one group per workspace, three ({groups_now()})")
            named = {tab: name for name, tabs in groups_now() for tab in tabs}
            assert named.get(home) == "Conductor", f"the bot's chats in Conductor's group: {groups_now()}"
            assert names[a_ws] in named.get(a, "") and named[a] != "Conductor", f"{a_ws}'s chat under its own name: {groups_now()}"
            assert names[b_ws] in named.get(b, "") and named[b] != "Conductor", f"{b_ws}'s chat under its own name: {groups_now()}"
            assert page("count", sel=f"[data-tab-id='{a}'][data-active='true']"), "the voice's chat stays in front"
            pages = page("eval", js="""[...document.querySelectorAll('.fm-bot-group-page')].map((el) =>
              el.closest('[data-window-group]')?.querySelector('.fm-window-group-name')?.textContent)""")
            assert pages == ["Conductor"], f"one bot page, in Conductor's group: {pages}"
            assert not page("count", sel=".fm-bot-group-rail"), "no bot sidebar of its own"
            assert not page("eval", js="[...document.querySelectorAll('.fm-bot-group-surface')].some((el) => !el.querySelector('.fm-bot-group-page'))"), \
                "no empty column"
            page("shot", name="10b-kept-window-healed.png")
            surface = f"[data-bot-group='{conductor['id']}']"
            width = lambda sel: page("eval", js=f"document.querySelector({json.dumps(sel)})?.getBoundingClientRect().width ?? 0")  # noqa: E731
            # The toggle on the group's name: closed, nothing of the page stays and the chat has the group; open again.
            page("click", sel=f"[data-bot-page-toggle='{conductor['id']}']")
            until(lambda: not page("count", sel=surface), "the toggle closes the page to nothing")
            group = page("eval", js=f"""(() => {{ const g = [...document.querySelectorAll('[data-window-group]')].find((el) =>
              el.querySelector('.fm-window-group-name')?.textContent === 'Conductor'); const body = g.querySelector('.fm-window-group-body');
              const panes = g.querySelector('.fm-panes'); return [body.getBoundingClientRect().width, panes.getBoundingClientRect().width]; }})()""")
            assert abs(group[0] - group[1]) <= 2, f"the chat takes the whole group: {group}"
            page("shot", name="10c-kept-window-page-closed.png")
            page("click", sel=f"[data-bot-page-toggle='{conductor['id']}']")
            until(lambda: page("count", sel=f"{surface} [data-bot-page]"), "the toggle opens it again")
            # Bot settings… from the bot's row opens in the bot's own group; the toggle closes it, nothing stays.
            page("eval", js="document.querySelector(\"[aria-label='More for Conductor']\").click()")
            page("click", sel=f"[data-bot-row-menu='{conductor['id']}'] [data-bot-menu-item=settings]")
            until(lambda: page("count", sel=f"{surface} [data-bot-settings]"), "the bot's settings show in its group")
            assert page("count", sel="[data-bot-settings]") == 1, "and nowhere else"
            page("shot", name="10c-kept-window-settings.png")
            page("click", sel=f"[data-bot-page-toggle='{conductor['id']}']")
            until(lambda: not page("count", sel=surface) and not page("count", sel="[data-bot-settings]"),
                  "the toggle closes the settings with the page, nothing left")
            page("click", sel=f"[data-bot-page-toggle='{conductor['id']}']")
            until(lambda: page("count", sel=f"{surface} [data-bot-page]") and not page("count", sel="[data-bot-settings]"),
                  "opened again, the page is back on its own tab")
            # Every divider resizes: between groups, and the page's edge; both kept after a reload. In a window with room for
            # it: at 1440 the three groups are all at their panes' minimum, the row scrolls and nothing can give way
            # (window-group-frame.css). Two groups with one at its minimum: group_dividers_e2e.mjs.
            page("size", width=1920, height=960)
            time.sleep(0.5)
            first = "[data-window-group]"
            before = width(first)
            page("pull", sel=".fm-window-groups .tab-group-split-resize-handle", dx=160)
            until(lambda: abs(width(first) - (before + 160)) <= 12, f"the divider between groups moves ({before} -> {width(first)})")
            page_before = width(surface)
            page("pull", sel=f"{surface} [data-bot-page-sash]", dx=60)
            until(lambda: abs(width(surface) - (page_before - 60)) <= 6, f"the page's edge moves ({page_before} -> {width(surface)})")
            moved = (width(first), width(surface))
            page("goto", url="/")
            until(lambda: page("count", sel=f"{surface} [data-bot-page]"), "after a reload the page is back")
            until(lambda: abs(width(first) - moved[0]) <= 4 and abs(width(surface) - moved[1]) <= 4,
                  f"both sizes are kept ({moved} -> {(width(first), width(surface))})")
            assert len(groups_now()) == 3, "the three groups are kept"
            page("shot", name="10d-kept-window-resized.png")
            page("size", width=1440, height=960)
        check("kept window: a bot's group holding three workspaces heals into a named group each, the page in its own", kept_window)

        # ── the same window, focused: the focused group's outline: --group-line, as thin as the status strip's rule over the
        #    composer, over everything in the group (name tab, tab bars, panes, the bot's page, the composer), unbroken on all
        #    four sides; the panes don't move when focus does. Each group focused in turn, light and dark, with close-ups
        #    of the corners and of where the line crosses the name tab and a tab bar ──
        def kept_window_focused():
            def facts() -> dict:
                return page("eval", js="""(() => {
                  const box = (el) => { const r = el.getBoundingClientRect(); return [r.x, r.y, r.width, r.height].map((v) => Math.round(v * 100) / 100); };
                  const groups = [...document.querySelectorAll('[data-window-group]')];
                  const focused = groups.filter((g) => g.hasAttribute('data-focused'));
                  const outlines = [...document.querySelectorAll('.fm-window-group-outline')].filter((line) => getComputedStyle(line).display !== 'none');
                  // Every pane's box, and the pieces around them, by what they are.
                  const panes = {};
                  for (const g of groups) {
                    const key = g.getAttribute('data-window-group');
                    panes[key + ' head'] = box(g.querySelector('.fm-window-group-head'));
                    panes[key + ' body'] = box(g.querySelector('.fm-window-group-body'));
                    for (const p of g.querySelectorAll('[data-tab-group-id]')) panes[key + ' pane ' + p.getAttribute('data-tab-group-id')] = box(p);
                    for (const p of g.querySelectorAll('.fm-bot-group-page')) panes[key + ' page'] = box(p);
                    for (const p of g.querySelectorAll('[role=tablist]')) panes[key + ' tabs ' + (p.closest('[data-tab-group-id]')?.getAttribute('data-tab-group-id') ?? '')] = box(p);
                  }
                  const out = { groups: groups.length, focused: focused.map((g) => g.getAttribute('data-window-group')), outlines: outlines.length, panes };
                  const outline = outlines[0];
                  if (!outline) return out;
                  const group = outline.closest('[data-window-group]');
                  out.outlineIn = group.getAttribute('data-window-group');
                  out.outlineBox = box(outline);
                  out.groupBox = box(group);
                  const style = getComputedStyle(outline);
                  out.width = ['Top', 'Right', 'Bottom', 'Left'].map((s) => style['border' + s + 'Width']);
                  out.colour = ['Top', 'Right', 'Bottom', 'Left'].map((s) => style['border' + s + 'Color']);
                  out.events = style.pointerEvents;
                  // What the tokens say: the status strip's rule for its width (composer-fit.css), --group-line for its colour.
                  const probe = document.createElement('div');
                  probe.style.cssText = 'position:absolute;border-top:calc(var(--s1) / 8) solid var(--group-line)';
                  group.appendChild(probe);
                  out.stroke = getComputedStyle(probe).borderTopWidth;
                  out.line = getComputedStyle(probe).borderTopColor;
                  probe.remove();
                  // Topmost along each edge and at each corner: hit-testable for a moment, the outline must be what is hit.
                  outline.style.pointerEvents = 'auto';
                  const r = outline.getBoundingClientRect();
                  const half = parseFloat(out.stroke) / 2;
                  const missed = [];
                  const at = (x, y, where) => { const hit = document.elementFromPoint(x, y); if (hit !== outline) missed.push(where + ' ' + Math.round(x) + ',' + Math.round(y) + ' ' + (hit ? hit.tagName + '.' + hit.className : 'nothing')); };
                  for (let i = 0; i <= 24; i += 1) {
                    const fx = r.left + half + (r.width - 2 * half) * i / 24, fy = r.top + half + (r.height - 2 * half) * i / 24;
                    at(fx, r.top + half, 'top'); at(fx, r.bottom - half, 'bottom'); at(r.left + half, fy, 'left'); at(r.right - half, fy, 'right');
                  }
                  // Where the line crosses the name tab and each tab bar, on both sides.
                  const head = group.querySelector('.fm-window-group-head').getBoundingClientRect();
                  at(r.left + half, head.top + head.height / 2, 'name tab left'); at(r.right - half, head.top + head.height / 2, 'name tab right');
                  for (const bar of group.querySelectorAll('[role=tablist]')) {
                    const b = bar.getBoundingClientRect();
                    if (b.left - r.left < 2) at(r.left + half, b.top + b.height / 2, 'tab bar left');
                    if (r.right - b.right < 2) at(r.right - half, b.top + b.height / 2, 'tab bar right');
                  }
                  outline.style.pointerEvents = '';
                  out.missed = missed;
                  out.head = [head.x, head.y, head.width, head.height];
                  const bar = group.querySelector('[role=tablist]');
                  out.bar = bar ? box(bar) : null;
                  return out;
                })()""")

            def close_ups(prefix: str, f: dict):
                x, y, w, h = f["groupBox"]
                n = 64
                vw, vh = page("eval", js="[innerWidth, innerHeight]")
                clip = lambda cx, cy: {"x": min(max(0, cx - n / 2), vw - n), "y": min(max(0, cy - n / 2), vh - n),  # noqa: E731
                                       "width": n, "height": n}
                for name, cx, cy in (("corner-top-left", x, y), ("corner-top-right", x + w, y), ("corner-bottom-left", x, y + h),
                                     ("corner-bottom-right", x + w, y + h)):
                    page("shot", name=f"{prefix}-{name}.png", clip=clip(cx, cy))
                hy = f["head"][1] + f["head"][3] / 2
                page("shot", name=f"{prefix}-name-tab-left.png", clip=clip(x, hy))
                page("shot", name=f"{prefix}-name-tab-right.png", clip=clip(x + w, hy))
                if f.get("bar"):
                    by = f["bar"][1] + f["bar"][3] / 2
                    page("shot", name=f"{prefix}-tab-bar-left.png", clip=clip(x, by))
                    page("shot", name=f"{prefix}-tab-bar-right.png", clip=clip(x + w, by))

            # A window that holds the three groups whole: in a narrower one the row scrolls to the group that takes focus.
            page("size", width=1920, height=960)
            time.sleep(0.5)
            keys = page("eval", js="[...document.querySelectorAll('[data-window-group]')].map((g) => g.getAttribute('data-window-group'))")
            assert len(keys) == 3, f"three groups: {keys}"
            strips = page("eval", js="[...document.querySelectorAll('.fm-window-group-head')].map((head) => [head.offsetHeight, [...head.querySelectorAll('button')].map((b) => b.className.includes('fm-window-group-close'))])")
            assert strips == [[24, [True]]] * 3, f"every group's strip is 24 tall and holds its X alone, the first group's too: {strips}"
            assert page("count", sel=".fm-bot-group-page") == 1, "the bot's group has its page open"
            # A finger on a page whose group is not in front: iPadOS drops the click when the window is redrawn as the finger
            # lands, so the group comes to the front with the click. A mouse's press brings it at once.
            owner = page("eval", js="document.querySelector('.fm-bot-group-page').closest('[data-window-group]').getAttribute('data-window-group')")
            for pointer, after_press in (("touch", False), ("mouse", True)):
                page("click", sel=f"[data-window-group='{next(key for key in keys if key != owner)}'] .fm-window-group-name")
                until(lambda: facts().get("focused") != [owner], "another group is in front")
                page("eval", js=f"document.querySelector('.fm-bot-group-page').dispatchEvent(new PointerEvent('pointerdown', {{ bubbles: true, pointerType: '{pointer}' }}))")
                time.sleep(0.3)
                assert (facts().get("focused") == [owner]) is after_press, f"{pointer}: the group in front after the press: {facts().get('focused')}"
                page("eval", js="document.querySelector('.fm-bot-group-page').click()")
                until(lambda: facts().get("focused") == [owner], f"{pointer}: the click brings the bot's group to the front")
            modes = page("eval", js="document.documentElement.getAttribute('data-constellation-mode')")
            baseline = None
            for mode in ("light", "dark"):
                page("eval", js=f"document.documentElement.setAttribute('data-constellation-mode', '{mode}')")
                for key in keys:
                    page("click", sel=f"[data-window-group='{key}'] .fm-window-group-name")
                    # A hovered or pressed strip is taller (the group's handle): let go of it, and the focus stays.
                    page("press", key="Escape")
                    page("hover", sel="[data-bots-add]")
                    until(lambda: (facts().get("focused") or [None]) == [key], f"{key} is the focused group")
                    time.sleep(0.4)
                    f = facts()
                    assert f["outlines"] == 1 and f["outlineIn"] == key, f"one outline, on {key}: {f['outlines']} on {f.get('outlineIn')}"
                    assert all(abs(a - b) <= 0.05 for a, b in zip(f["outlineBox"], f["groupBox"])), \
                        f"the outline's box is the group's: {f['outlineBox']} vs {f['groupBox']}"
                    assert set(f["width"]) == {f["stroke"]}, f"as thin as the status strip's rule on every side: {f['width']} vs {f['stroke']}"
                    assert set(f["colour"]) == {f["line"]}, f"in the group line's colour on every side: {f['colour']} vs {f['line']}"
                    assert f["events"] == "none", "the outline takes no pointer"
                    assert not f["missed"], f"topmost along every edge, corner, name tab and tab bar: {f['missed'][:8]}"
                    if baseline is None:
                        baseline = f["panes"]
                    moved = {k: (baseline.get(k), v) for k, v in f["panes"].items() if baseline.get(k) != v}
                    assert not moved and set(baseline) == set(f["panes"]), f"nothing moves when {key} takes focus: {moved}"
                    tag = f"11-outline-{mode}-{keys.index(key) + 1}-{'bot' if page('count', sel=f'[data-window-group={json.dumps(key)}] .fm-bot-group-page') else 'workspace'}"
                    page("shot", name=f"{tag}.png")
                    close_ups(tag, f)
            # The pointer on another group's name strip: the same line around that one too, nothing moves in the panes; gone after.
            lined = "[...document.querySelectorAll('.fm-window-group-outline')].filter((line) => getComputedStyle(line).display !== 'none').map((line) => line.closest('[data-window-group]').getAttribute('data-window-group'))"
            page("hover", sel=f"[data-window-group='{keys[0]}'] .fm-window-group-name")
            until(lambda: page("eval", js=lined) == [keys[0], keys[-1]], "a group's line shows while its strip is pointed at")
            page("shot", name="11-outline-hovered.png")
            page("hover", sel="[data-bots-add]")
            until(lambda: page("eval", js=lined) == [keys[-1]], "and goes with the pointer")
            # A bot's settings from its row's menu, by hand: the menu goes from under the pointer, and the row's hover card
            # must not stay behind over the line.
            page("hover", sel=".fm-sidebody .fm-row--workspace", text="Conductor")
            page("click", sel="[aria-label='More for Conductor']")
            page("click", sel="[data-bot-menu-item=settings]")
            page("hover", sel=f"[data-window-group='{keys[-1]}'] .fm-window-group-name")
            time.sleep(1)  # the card's own delay, and more
            assert not page("count", sel=".fm-bot-hover"), "the bot's hover card goes when the pointer has left its row"
            page("shot", name="11-outline-after-settings.png")
            page("eval", js=f"document.documentElement.setAttribute('data-constellation-mode', {json.dumps(modes)})")
            page("size", width=1440, height=960)
        check("kept window, focused: the focused group's outline is one thin line over everything, taking no room", kept_window_focused)

        # ── the same window, with what opens over it: the line is over its group's own content and under every panel and menu
        #    opened from the rail (Connect an agent, an app's menu), the side panel (a chat's menu) and a tab (its menu, the +
        #    beside it), light and dark ──
        def panel_over_line():
            page("offer", home={"id": "made-up", "name": "Made-up app", "agent": "pi", "state": "available", "builtIn": True})
            page("goto", url="/")
            page("wait", sel="[data-connect-trigger]", timeout=30_000)
            until(lambda: page("count", sel="[data-window-group]") == 3, "the three groups are back")
            first, second = page("eval", js="[...document.querySelectorAll('[data-window-group]')].map((g) => g.getAttribute('data-window-group'))")[:2]
            group = lambda key: f"[data-window-group='{key}']"  # noqa: E731
            # Everywhere the panel and the focused group's line cross, the panel is what is hit, the line hit-testable for
            # that moment. `crossings`: how many such points there are; `under`: those where the line is on top.
            over = lambda sel: page("eval", js=f"""(() => {{  // noqa: E731
              const line = document.querySelector('[data-window-group][data-focused] > .fm-window-group-outline');
              const panel = [...document.querySelectorAll({json.dumps(sel)})].find((el) => el.getClientRects().length);
              if (!line || !panel) return {{ line: !!line, panel: !!panel }};
              const l = line.getBoundingClientRect(), p = panel.getBoundingClientRect(), half = parseFloat(getComputedStyle(line).borderLeftWidth) / 2;
              line.style.pointerEvents = 'auto';
              const under = []; let crossings = 0;
              const at = (x, y) => {{
                if (x < p.left + 12 || x > p.right - 12 || y < p.top + 12 || y > p.bottom - 12) return;
                crossings += 1;
                const hit = document.elementFromPoint(x, y);
                if (!panel.contains(hit)) under.push([Math.round(x), Math.round(y), hit ? String(hit.className) : 'nothing']);
              }};
              for (let i = 0; i <= 400; i += 1) {{
                const x = l.left + half + (l.width - 2 * half) * i / 400, y = l.top + half + (l.height - 2 * half) * i / 400;
                at(x, l.top + half); at(x, l.bottom - half); at(l.left + half, y); at(l.right - half, y);
              }}
              line.style.pointerEvents = '';
              return {{ line: true, panel: true, crossings, under }};
            }})()""")
            # A right-click on `sel`, `inset` px in from the right edge of `edge`: its menu opens across the line there.
            menu = lambda sel, edge=None, inset=8: page("eval", js=f"""(() => {{  // noqa: E731
              const el = document.querySelector({json.dumps(sel)}), r = el.getBoundingClientRect();
              const x = document.querySelector({json.dumps(edge or sel)}).getBoundingClientRect().right - {inset};
              el.dispatchEvent(new MouseEvent('contextmenu', {{ bubbles: true, cancelable: true, button: 2, clientX: x, clientY: r.top + 8 }})); }})()""")
            # What is opened, the group focused (its line is the one crossed), and how.
            opened = [
                ("connect", first, lambda: page("click", sel="[data-connect-trigger]"), "[role=dialog][aria-label='Connect an agent']"),
                ("app-menu", first, lambda: menu(".fm-rail [data-home='orca']"), ".fm-rail .fm-home-menu"),
                ("chat-menu", first, lambda: menu(".fm-sidebar [data-session-id]", ".fm-sidebar", 40), ".fm-chat-menu"),
                ("tab-menu", first, lambda: menu(f"{group(first)} [data-tab-id]", group(first), 60), "[role=menu]"),
                ("tab-new", second, lambda: page("click", sel=f"{group(second)} [aria-label='New tab']"), ".fm-tab-new-menu"),
            ]
            mode_was = page("eval", js="document.documentElement.getAttribute('data-constellation-mode')")
            wrong = []
            for mode in ("light", "dark"):
                page("eval", js=f"document.documentElement.setAttribute('data-constellation-mode', '{mode}')")
                for name, key, press, sel in opened:
                    page("click", sel=f"{group(key)} .fm-window-group-name")
                    page("press", key="Escape")
                    press()
                    until(lambda: over(sel).get("panel"), f"{name} is open")
                    time.sleep(0.3)
                    seen = over(sel)
                    page("shot", name=f"12-over-line-{mode}-{name}.png")
                    # No crossing would prove nothing.
                    if seen.get("under") or not seen.get("crossings"):
                        wrong.append((mode, name, seen.get("crossings"), (seen.get("under") or [])[:2]))
                    page("press", key="Escape")
            page("eval", js=f"document.documentElement.setAttribute('data-constellation-mode', {json.dumps(mode_was)})")
            page("offer")
            assert not wrong, f"the line is over an open panel: {wrong}"
        check("kept window, panels: what opens from the rail, the side panel or a tab lies over the focused group's line", panel_over_line)

        # ── the same window, emptied: the last chat of a group closed from its tab's ×, the group closes and its room goes to its
        #    neighbours, as Orca's window closes with its last tab; the leftmost (main) group too; also after a reload ──
        def emptied():
            groups_now = lambda: page("eval", js="""[...document.querySelectorAll('[data-window-group]')].map((group) => [
              group.querySelector('.fm-window-group-name')?.textContent ?? '',
              [...group.querySelectorAll('[data-tab-id]')].map((tab) => tab.getAttribute('data-tab-id'))])""") or []  # noqa: E731
            until(lambda: len(groups_now()) == 3, f"three groups to start ({groups_now()})")
            page("shot", name="11a-groups-before.png")

            def close_all(name: str):
                # Every tab of the group so named, each from its own × (the real close path), until none is left.
                for _ in range(8):
                    tabs = next((t for n, t in groups_now() if n == name), [])
                    if not tabs:
                        return
                    page("eval", js=f"""document.querySelector("[data-tab-id='{tabs[0]}'] [data-tab-close-button]")?.click()""")
                    # A pinned tab (a bot's Home) asks first: the user presses Close Tab.
                    time.sleep(0.5)
                    page("eval", js="""[...document.querySelectorAll('[role=dialog] button, [role=alertdialog] button')]
                      .find((b) => b.textContent.trim() === 'Close Tab')?.click()""")
                    until(lambda t=tabs[0]: not page("count", sel=f"[data-tab-id='{t}']"), f"tab {tabs[0]} closed", 15)
            # The leftmost group: its last chat closed, the group goes and the next takes its room.
            left = groups_now()[0]
            close_all(left[0])
            time.sleep(1)
            page("shot", name="11b-left-group-emptied.png")
            until(lambda: len(groups_now()) == 2, f"the emptied leftmost group closed ({groups_now()})")
            assert left[0] not in [name for name, _ in groups_now()], f"{left[0]} is gone: {groups_now()}"
            assert not page("eval", js="/Choose a chat|Want to start a chat/.test(document.querySelector('.fm-window-groups')?.textContent ?? '')"), \
                "no empty group left saying Choose a chat or showing the welcome"
            # A group beside: the same.
            close_all(groups_now()[1][0])
            until(lambda: len(groups_now()) == 1, f"the emptied group beside closed ({groups_now()})")
            whole = page("eval", js="""(() => { const all = document.querySelector('.fm-window-groups')?.getBoundingClientRect().width ?? 0;
              const one = document.querySelector('[data-window-group]')?.getBoundingClientRect().width ?? 0; return [all, one]; })()""")
            assert abs(whole[0] - whole[1]) <= 2, f"the group left has the whole room: {whole}"
            page("goto", url="/")
            page("wait", sel="[data-window-group]", timeout=30_000)
            time.sleep(3)  # the tree read and whatever it moves
            assert len(groups_now()) == 1, f"after a reload the closed groups stay closed ({groups_now()})"
            page("shot", name="11c-groups-after-reload.png")
        check("kept window, emptied: a group whose last chat closes closes, its room to its neighbours, after a reload too", emptied)

        errors = page("errors")
        results.append(("the page threw nothing", not errors, str(errors[:5])))
        if errors:
            print(f"FAIL the page threw: {errors[:5]}")
    finally:
        if page is not None:
            page.close()
        os.killpg(engine.pid, signal.SIGTERM)
        try:
            engine.wait(timeout=20)
        except subprocess.TimeoutExpired:
            os.killpg(engine.pid, signal.SIGKILL)
            engine.wait()
    failed = [name for name, ok, _ in results if not ok]
    print(f"bot loop: {len(results) - len(failed)} of {len(results)} passed; engine log {state / 'engine.log'}")
    return 1 if failed or not results else 0


if __name__ == "__main__" and len(sys.argv) > 2 and sys.argv[1] == "inside":
    sys.exit(main(Path(sys.argv[2])))
