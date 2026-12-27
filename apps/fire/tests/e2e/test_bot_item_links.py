"""A link to a bot's item, `[title](item:<n>)`, on an item as large as a busy bot's, on a scratch Orca: well over a hundred
events, pictures of 1 to 10 MB, an open question at its end. A click must show the
item, not the bot's page. Real clicks in the bundled WebKit; every case ends on what the user sees.

    FIRE_WEB_DIST=<dir>      the built page to run (default apps/fire/dist)
    BOT_ITEMS_KEEP=1         keep the world afterwards; BOT_ITEMS_ONLY=<name> runs only the checks starting so on it
    BOT_ITEMS_SHOTS=<dir>    where the screens go (default the world's shots folder)
"""
from __future__ import annotations

import hashlib
import json
import os
import shutil
import signal
import socket
import subprocess
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.request
import zlib
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[3]
SCRATCH = ROOT / "tools/scratch-orca.sh"
LABELS = json.loads((ROOT / "packages/orca-bots/src/generated/labels.json").read_text())
BOT, COMMENTS, PICTURES = "Coordinator", 130, (1, 3, 9)  # the pictures' sizes in MB


def _png(megabytes: int) -> bytes:
    """A picture that doesn't compress, so its file is as large as a real screenshot's."""
    def chunk(kind: bytes, body: bytes) -> bytes:
        return len(body).to_bytes(4, "big") + kind + body + zlib.crc32(kind + body).to_bytes(4, "big")
    width, height = 1600, megabytes * 1_000_000 // 4800
    rows = b"".join(b"\x00" + os.urandom(width * 3) for _ in range(height))
    return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", width.to_bytes(4, "big") + height.to_bytes(4, "big") + b"\x08\x02\x00\x00\x00")
            + chunk(b"IDAT", zlib.compress(rows, 0)) + chunk(b"IEND", b""))


def _ports(count: int) -> list[int]:
    found = []
    for _ in range(count):
        with socket.socket() as probe:
            probe.bind(("127.0.0.1", 0))
            found.append(probe.getsockname()[1])
    return found


def test_bot_item_links():
    import pytest
    if not Path("/Applications/Orca.app").exists():  # ui-gate-ok: the copy the scratch world runs
        pytest.skip("needs an Orca to copy for the scratch world (tools/scratch-orca.sh runs only the copy)")
    dist = Path(os.environ.get("FIRE_WEB_DIST") or ROOT / "apps/fire/dist").resolve()
    if not (dist / "index.html").is_file():
        pytest.skip(f"{dist} is not built")
    world = ROOT / ".gate/bot-item-links/world"  # git-ignored; new each run
    shots = Path(os.environ.get("BOT_ITEMS_SHOTS") or world / "shots")
    env = {**os.environ, "SCRATCH_ORCA_DIR": str(world), "SCRATCH_ORCA_CODEX": "fixture"}
    env.pop("SCRATCH_ORCA_CODEX_AUTH", None)
    only = os.environ.get("BOT_ITEMS_ONLY") if (world / "state.json").is_file() else None
    if not only:
        subprocess.run([str(SCRATCH), "down"], env=env, capture_output=True, timeout=120)
        shutil.rmtree(world, ignore_errors=True)
    driver = None
    try:
        up = subprocess.run([str(SCRATCH), "up"], env=env, capture_output=True, text=True, timeout=300)
        assert up.returncode == 0, f"the scratch Orca did not come up:\n{(up.stdout + up.stderr)[-2000:]}"
        shots.mkdir(parents=True, exist_ok=True)
        engine_port, driver_port = _ports(2)
        browsers = os.environ.get("PLAYWRIGHT_BROWSERS_PATH") or str(Path.home() / "Library/Caches/ms-playwright")
        # WebKit can't start inside the fence: the headless page runs out here, driven from inside over loopback.
        driver = subprocess.Popen(["node", str(HERE / "bot_settings_page.mjs"), f"http://127.0.0.1:{engine_port}", str(shots),
                                   "--listen", str(driver_port)], cwd=ROOT,
                                  env={**os.environ, "PLAYWRIGHT_BROWSERS_PATH": browsers, "BOT_PAGE_BROWSER": "webkit"})
        cli = world / "app/Orca.app/Contents/Resources/bin/orca"
        run = subprocess.run([str(SCRATCH), "run", "env", f"FIRE_WEB_DIST={dist}", f"BOT_ITEMS_CLI={cli}",
                              f"BOT_ITEMS_ONLY={only or ''}", f"BOT_ITEMS_PORT={engine_port}", f"BOT_PAGE_DRIVER={driver_port}",
                              str(ROOT / ".venv/bin/python"), str(Path(__file__)), "inside", str(shots)],
                             env=env, capture_output=True, text=True, timeout=1500)
        print(run.stdout + run.stderr)
        assert run.returncode == 0, "a bot's item links failed (see output above)"
    finally:
        if driver is not None and driver.poll() is None:
            driver.terminate()
            try:
                driver.wait(timeout=20)
            except subprocess.TimeoutExpired:
                driver.kill()
        if not os.environ.get("BOT_ITEMS_KEEP"):
            subprocess.run([str(SCRATCH), "down"], env=env, capture_output=True, timeout=120)
            shutil.rmtree(world, ignore_errors=True)


def main(shots: Path) -> int:
    if not os.environ.get("ORCA_USER_DATA_PATH") or not os.environ.get("BOT_ITEMS_CLI"):
        print("bot item links: not a scratch world (test_bot_item_links.py brings one up)")
        return 2
    sys.path[:0] = [str(ROOT / "tools"), str(ROOT / "engine"), str(HERE)]
    from engine_env import engine_env  # noqa: E402  (its engine never starts the installed Orca)
    import e2e_chats  # noqa: E402
    import test_bot_settings as kit  # noqa: E402  (its Page driver and until)
    from fire_engine.orca_chat import OrcaChat  # noqa: E402

    def orca(method: str, params: dict | None = None):
        return e2e_chats._run(lambda: OrcaChat()._result(method, params or {}))

    def as_bot(chat: str, *args: str) -> dict:
        done = subprocess.run([os.environ["BOT_ITEMS_CLI"], *args, "--json"], capture_output=True, text=True, timeout=180,
                              env={**os.environ, "ORCA_AGENT_SESSION_ID": chat})
        try:
            answer = json.loads(done.stdout)
        except ValueError:
            answer = {}
        assert answer.get("ok"), f"orca {' '.join(args[:3])}: {done.stdout[-600:]} {done.stderr[-300:]}"
        return answer.get("result") or {}

    port = int(os.environ["BOT_ITEMS_PORT"])
    base = f"http://127.0.0.1:{port}"
    state = Path(tempfile.mkdtemp(prefix="bot-items-"))
    env = {**os.environ, "FIRE_STATE": str(state), "FIRE_NO_OPEN": "1", "FIRE_LIBRARY": "off"}
    for name in ("FIRE_PORT", "FIRE_ALLOWED_CHATS", "FIRE_E2E_WORKSPACE", "BOT_ITEMS_CLI", "BOT_ITEMS_PORT", "BOT_PAGE_DRIVER"):
        env.pop(name, None)
    engine = subprocess.Popen([str(ROOT / ".venv/bin/python"), "-m", "fire_engine", "--door", f"fire={port}", "--no-warm"],
                              cwd=ROOT / "engine", stdout=open(state / "engine.log", "wb"), stderr=subprocess.STDOUT,
                              env=engine_env(env), start_new_session=True)

    def http(path: str):
        try:
            with urllib.request.urlopen(base + path, timeout=60) as response:
                return response.status, json.loads(response.read() or b"null")
        except urllib.error.HTTPError as exc:
            return exc.code, json.loads(exc.read() or b"null")

    until = kit.until
    only = os.environ.get("BOT_ITEMS_ONLY") or None
    results: list[tuple[str, bool]] = []
    page = None

    def check(name: str, step):
        if only and not name.startswith(only):
            return
        try:
            step()
            results.append((name, True))
            print(f"PASS {name}", flush=True)
        except Exception as exc:  # noqa: BLE001 - every step runs; the run fails at the end
            results.append((name, False))
            print(f"FAIL {name}: {str(exc)[:800]}", flush=True)
            try:
                page("shot", name=f"fail-{name.split(':')[0].replace(' ', '-')}.png")
            except Exception:  # noqa: BLE001
                pass

    def the_bot() -> dict | None:
        return next((b for b in orca("bots.list")["bots"] if b["name"] == BOT and b.get("chatSessionId")), None)

    def history(chat: str) -> str:
        return json.dumps(orca("agentSession.history", {"sessionId": chat, "direction": "tail", "limit": 50}))

    kept = ROOT / ".gate/bot-item-links/world/made.json"
    try:
        until(lambda: engine.poll() is None and http("/api/tree")[1].get("live") is True
              or (engine.poll() is not None and kit._raise(f"the engine ended; see {state / 'engine.log'}")),
              "the engine's live connection to Orca", 90)
        page = kit.Page(base, shots)
        page("goto", url="/")
        page("wait", sel="[data-bots-add]", timeout=30_000)

        if not the_bot():
            page("click", sel="[data-bots-add]")
            page("click", sel="[data-bots-add-item=bot]")
            page("wait", sel="[data-new-bot]")
            page("fill", sel="[data-new-bot-name]", value=BOT, blur=False)
            page("fill", sel="[data-new-bot-purpose]", value="Runs the work and says what it needs.", blur=False)
            until(lambda: (page("text", sel="[data-new-bot-agent]") or "").strip() == LABELS["bots.new.chatDefault"], "Orca's agents are read")
            page("click", sel="[data-new-bot-agent]")
            page("click", sel="[data-new-bot-agent-menu] .fm-agent-rail-tab[aria-label=Codex]")
            page("click", sel="[data-new-bot-agent]")
            page("click", sel="[data-new-bot-create]")
        bot = until(the_bot, "the bot and its Home Chat", 90)
        home = bot["chatSessionId"]
        if kept.is_file():
            made = json.loads(kept.read_text())
        else:
            for n in range(1, 4):
                as_bot(home, "bot", "item", "add", "--title", f"Small job {n}", "--status", "in-progress")
            item = as_bot(home, "bot", "item", "add", "--title", "First stable release", "--status", "in-progress")["item"]
            number = str(item["number"])
            work = Path(tempfile.mkdtemp(prefix="bot-items-pictures-"))
            for n in range(COMMENTS):
                as_bot(home, "bot", "item", "comment", number, "--text", f"Progress note {n + 1}. " + "What was done and what is next. " * 6)
            for size in PICTURES:
                picture = work / f"screen-{size}mb.png"
                picture.write_bytes(_png(size))
                as_bot(home, "bot", "item", "comment", number, "--text", f"The screen at {size} MB.", "--file", str(picture))
            as_bot(home, "bot", "item", "set", number, "--status", "needs-you", "--comment", "Everything above is ready.",
                   "--ask", "Publish it now?", "--option", "Publish", "--option", "Wait")
            made = {"uid": item["uid"], "number": item["number"]}
            kept.write_text(json.dumps(made))
        uid, number = made["uid"], made["number"]
        box = f"[data-bot-page='{bot['id']}']"
        group = f"[data-window-group]:has([data-bot-page-toggle='{bot['id']}'])"
        view = f"{group} {box} [data-bot-item='{uid}']"
        link = f"{group} a[data-bot-item-link='{number}']"

        def say(words: str):
            """The bot's answer in the chat in front, `words` with its links (the test double repeats them)."""
            composer = f"{group} .se-composer-textarea"
            page("wait", sel=composer)
            page("fill", sel=composer, value=f"reply with exactly: {words}", blur=False)
            page("click", sel=f"{group} .se-composer-send")

        def open_home():
            page("click", sel=f"[data-bot-id='{bot['id']}']")
            page("wait", sel=f"{group} .se-composer-textarea")
            page_open(True)
            page("click", sel=f"{group} {box} [data-bot-tab=chats]")
            page("click", sel=f"{group} {box} [data-bot-chat='{home}']")
            until(lambda: page("count", sel=f"{group} [data-tab-id='{home}'][data-active='true']"), "the Home Chat is in front", 30)

        def page_open(on: bool):
            if bool(page("count", sel=f"{group} {box}")) != on:
                page("click", sel=f"{group} [data-bot-page-toggle='{bot['id']}']")
            until(lambda: bool(page("count", sel=f"{group} {box}")) == on, f"the bot's page is {'open' if on else 'closed'}")

        def opens(shot: str):
            """The item is open, and stays: a busy bot's page is read again and again."""
            until(lambda: page("count", sel=view), "the item opens on the bot's page", 20)
            until(lambda: "First stable release" in (page("text", sel=f"{view} .fm-bot-item-title") or ""), "its header names it", 20)
            time.sleep(1.5)
            page("shot", name=shot)
            assert page("count", sel=view), "the item stays open"

        def in_sight(sel: str) -> bool:
            """Any part of `sel` inside the item's own scrolling area, so on the screen."""
            return bool(page("eval", js=f"""(() => {{
              const scroll = document.querySelector({json.dumps(view + ' .fm-bot-item-scroll')});
              const node = document.querySelector({json.dumps(sel)});
              if (!scroll || !node) return false;
              const a = scroll.getBoundingClientRect(), b = node.getBoundingClientRect();
              return b.height > 0 && b.top < a.bottom - 8 && b.bottom > a.top + 8; }})()"""))

        open_home()
        if f"(item:{number})" not in history(home):
            say(f"See [First stable release](item:{number}) and [a lost one](item:9999).")
        until(lambda: page("count", sel=link), "the transcript draws the link", 60)

        def page_closed():
            page_open(False)
            page("click", sel=link)
            opens("1-page-closed.png")
        check("closed: the link opens the item with the bot's page closed", page_closed)

        def page_shown():
            page_open(True)
            if page("count", sel=f"{view} [data-item-back]"):
                page("click", sel=f"{view} [data-item-back]")
            page("click", sel=link)
            opens("2-page-open.png")
        check("open: with the page on its list", page_shown)

        def other_tab():
            page("click", sel=f"{group} {box} [data-bot-tab=chats]")
            page("click", sel=link)
            opens("3-other-tab.png")
        check("tab: with the page on another tab", other_tab)

        def again():
            page("click", sel=link)
            page("click", sel=link)
            opens("4-twice.png")
        check("twice: the same link clicked twice more", again)

        reads = f"/api/bots/{bot['id']}/items/"

        def back_to_list():
            page_open(True)
            if page("count", sel=f"{group} {box} [data-item-back]"):
                page("click", sel=f"{group} {box} [data-item-back]")

        def slow():
            """A read slower than the bot's own changes: each change reads the page, and the open item, again."""
            back_to_list()
            page("slow", url=reads, ms=2500)
            stop = threading.Event()

            def busy():
                while not stop.is_set():
                    as_bot(home, "bot", "item", "comment", "1", "--text", "Still going.")
            writer = threading.Thread(target=busy)
            writer.start()
            try:
                page("click", sel=link)
                time.sleep(0.8)
                page("shot", name="5a-slow-at-once.png")
                assert page("count", sel=f"{group} {box} [data-item-loading]"), "the page says at once that it is opening the item"
                opens("5b-slow.png")
            finally:
                stop.set()
                writer.join()
                page("slow", url=reads)
        check("slow: a slow read on a busy bot", slow)

        def failed():
            back_to_list()
            page("slow", url=reads, status=503)
            try:
                page("click", sel=link)
                until(lambda: "This didn’t load" in (page("text", sel=f"{group} {box}") or ""), "an item that can't be read says so")
                page("shot", name="6-failed.png")
            finally:
                page("slow", url=reads)
            page("click", sel=f"{group} {box} [data-item-retry]")
            opens("6b-tried-again.png")
        check("failed: a failed read says so, and Try again opens it", failed)

        def lost():
            page("click", sel=f"{group} a[data-bot-item-link='9999']")
            until(lambda: page("count", sel=f"{group} {box} [data-bot-item-missing]"), "an item Orca doesn't have says so")
            page("shot", name="7-lost.png")
        check("lost: an item Orca doesn't have says so", lost)

        def beside():
            """The bot in one group, a workspace in the other, the workspace's group in front."""
            page("click", sel="text=main")
            until(lambda: page("count", sel="[data-window-group]") == 2, "the workspace has a group of its own")
            page("shot", name="8a-beside.png")
            page("click", sel=link)
            opens("8b-beside.png")
        check("beside: the bot's group beside another that is in front", beside)

        def newest():
            page("click", sel=link)
            opens("9-question.png")
            until(lambda: in_sight(f"{view} [data-item-question]"), "the open question is what the user sees first")
            assert in_sight(f"{view} .fm-bot-item-title"), "under the item's title"
            count = page("count", sel=f"{view} [data-item-event]")
            page("click", sel=f"{view} [data-item-earlier]")
            until(lambda: page("count", sel=f"{view} [data-item-event]") > count, "Show earlier brings earlier events")
        check("newest: the open question shows first, the rest a step up", newest)

        def pictures():
            page("click", sel=link)
            opens("10-question.png")
            for size in PICTURES:
                thumb = f"{view} [aria-label='View image: screen-{size}mb.png']"
                until(lambda: page("count", sel=f"{view} [title='screen-{size}mb.png']"), f"the {size} MB picture is on its comment")
                page("eval", js=f"""document.querySelector({json.dumps(view)}).querySelector("[title='screen-{size}mb.png']").scrollIntoView({{ block: 'center' }})""")
                until(lambda: page("eval", js=f"""(() => {{ const img = document.querySelector({json.dumps(thumb + ' img')});
                  return !!img && img.complete && img.naturalWidth === 1600; }})()"""), f"the {size} MB picture shows", 30)
                page("shot", name=f"11-picture-{size}mb.png")
                page("click", sel=thumb)
                until(lambda: page("eval", js="""[...document.querySelectorAll('[role=dialog] img')]
                  .some((img) => img.complete && img.naturalWidth === 1600 && img.getBoundingClientRect().width > 600)"""),
                      f"the {size} MB picture opens large", 30)
                page("shot", name=f"12-picture-{size}mb-large.png")
                page("press", key="Escape")
                until(lambda: not page("count", sel="[role=dialog] img"), "Escape closes it")
                assert page("count", sel=view), "back on the item"
        check("pictures: each comment's picture shows and opens large", pictures)

        def own_comment():
            page("click", sel=link)
            opens("13-question.png")
            page("eval", js=f"(() => {{ const box = document.querySelector({json.dumps(view + ' .fm-bot-item-scroll')}); box.scrollTop = box.scrollHeight; }})()")
            time.sleep(0.5)
            words = f"Seen it {int(time.time())}"
            as_bot(home, "bot", "item", "comment", str(number), "--text", words)
            until(lambda: words in (page("text", sel=f"{view} .fm-bot-item-activity") or ""), "a new comment shows", 20)
            until(lambda: in_sight(f"{view} .fm-bot-item-activity > :last-child"), "and is in view while the user is at the end")
            page("shot", name="13-new-comment.png")
        check("arrives: a comment that comes in shows at the end", own_comment)

        def side_chat():
            """A link in another of the bot's chats, with the page in the bot's settings."""
            request = urllib.request.Request(f"{base}/api/bots/{bot['id']}/chats", data=b"{}", method="POST",
                                             headers={"content-type": "application/json", "origin": base})
            with urllib.request.urlopen(request, timeout=60) as response:
                side = json.loads(response.read())["sessionId"]
            page_open(True)
            page("click", sel=f"{group} {box} [data-bot-tab=chats]")
            page("click", sel=f"{group} {box} [data-bot-chat='{side}']", timeout=30_000)
            until(lambda: page("count", sel=f"{group} [data-tab-id='{side}'][data-active='true']"), "the side chat is in front", 30)
            say(f"Again: [the release](item:{number}).")
            until(lambda: history(side).count(f"(item:{number})") >= 2, "the side chat answered with the link", 60)
            page("click", sel=f"{group} {box} [data-bot-tab=home]")
            page("click", sel=f"{group} {box} [data-bot-panel-gear]")
            page("wait", sel="[data-bot-settings]")
            page("click", sel=f"{link}:has-text('the release')")
            opens("15-side-chat.png")
            assert not page("count", sel="[data-bot-settings]"), "the settings gave way to the item"
        check("side: from a side chat, with the page in its settings", side_chat)

        def in_chat():
            """A reply's own pictures: by a path in the bot's folder, by a full path, and in the chat's scratch folder."""
            folder = Path(next(w["folderPath"] for w in orca("folderWorkspace.list")["folderWorkspaces"] if w["id"] == bot["folderWorkspaceId"]))
            # Where Orca keeps the chat's ORCA_CHAT_SCRATCH_DIR.
            scratch = Path(os.environ["ORCA_USER_DATA_PATH"]) / "chat-scratch" / hashlib.sha256(home.encode()).hexdigest()[:32]
            scratch.mkdir(parents=True, exist_ok=True)
            stamp = int(time.time())
            places = {f"relative{stamp}": folder / f"a{stamp}.png", f"full{stamp}": folder / f"b{stamp}.png",
                      f"scratch{stamp}": scratch / f"c{stamp}.png"}
            for path in places.values():
                path.write_bytes(_png(2))
            open_home()
            for name, path in places.items():
                words = path.name if name.startswith("relative") else str(path).replace(" ", "%20")
                say(f"![{name}]({words})")
                until(lambda: history(home).count(f"![{name}]") >= 2, "the bot answered with its picture", 60)
                # The user's words hold it too: the bot's answer is the last.
                drawn = f"""[...document.querySelectorAll("{group} [aria-label='View image: {name}']")].at(-1)"""
                until(lambda: page("eval", js=f"{drawn}?.querySelector('img')?.naturalWidth === 1600"), f"{name} shows in the reply", 30)
                page("eval", js=f"{drawn}.setAttribute('data-e2e-picture', '')")
                page("click", sel="[data-e2e-picture]")
                until(lambda: page("eval", js="""[...document.querySelectorAll('[role=dialog] img')]
                  .some((img) => img.complete && img.naturalWidth === 1600 && img.getBoundingClientRect().width > 600)"""), f"{name} opens large", 30)
                page("shot", name=f"14-chat-{name[:-len(str(stamp))]}.png")
                page("press", key="Escape")
                until(lambda: not page("count", sel="[role=dialog] img"), "Escape closes it")
                page("eval", js="document.querySelector('[data-e2e-picture]')?.removeAttribute('data-e2e-picture')")
        check("chat: a reply's own pictures show and open large", in_chat)

        def file_link():
            """A link to a file by its path in the bot's folder: a click opens the file beside the chat."""
            folder = Path(next(w["folderPath"] for w in orca("folderWorkspace.list")["folderWorkspaces"] if w["id"] == bot["folderWorkspaceId"]))
            stamp = int(time.time())
            (folder / "notes").mkdir(exist_ok=True)
            (folder / f"notes/plan{stamp}.md").write_text(f"# The plan\n\nShip the release {stamp}.\n")
            open_home()
            say(f"[the plan {stamp}](notes/plan{stamp}.md)")
            until(lambda: history(home).count(f"(notes/plan{stamp}.md)") >= 2, "the bot answered with its link", 60)
            words = f"""[...document.querySelectorAll("{group} a, {group} [role=link]")].filter((node) => node.textContent === 'the plan {stamp}')"""
            until(lambda: page("eval", js=f"{words}.length >= 2"), "the transcript draws the link", 30)
            page("eval", js=f"{words}.at(-1).setAttribute('data-e2e-file', '')")
            page("click", sel="[data-e2e-file]")
            try:
                until(lambda: f"Ship the release {stamp}." in (page("text", sel=f"[data-file-viewer$='notes/plan{stamp}.md']") or ""),
                      "the file opens, and shows what it holds", 20)
            finally:
                page("shot", name="16-chat-file.png")
        check("file: a link to a file in the bot's folder opens it", file_link)

        def one_button():
            """The page's one button, at the end of the tab row: the same corner open and closed, on every device, and on a
            phone, where the page stands over the chat, it opens the page and goes back."""
            button = "[data-bot-page-toggle]:visible"  # a split pane's copy is not drawn
            at = """[...document.querySelectorAll('[data-bot-page-toggle]')].filter((b) => b.getClientRects().length).map((b) => {
              const r = b.getBoundingClientRect(), row = b.closest('.fm-bot-tabs, [data-tab-group-strip-id]').getBoundingClientRect();
              return { right: Math.round(innerWidth - r.right), top: r.top, width: r.width, height: r.height, row: row.height, turned: getComputedStyle(b.querySelector('svg')).transform }; })"""
            for name, size in (("mac", None), ("ipad-sideways", (1194, 834)), ("ipad-upright", (834, 1194)), ("iphone", (393, 852)), ("small-iphone", (320, 568))):
                press = "click" if size is None else "tap"
                if size:
                    page("device", width=size[0], height=size[1])
                page("goto", url="/")
                phone = bool(size) and min(size) < 600
                if phone:
                    page("tap", sel=".fm-phone-sheet-button")
                    time.sleep(0.6)
                else:
                    until(lambda: page("count", sel=f"[data-bot-id='{bot['id']}'], [aria-label='Show panel']"), f"{name}: the window is drawn", 30)
                    if page("count", sel="[aria-label='Show panel']"):
                        page(press, sel="[aria-label='Show panel']")
                page("wait", sel=f"[data-bot-id='{bot['id']}']")
                page(press, sel=f"[data-bot-id='{bot['id']}']")
                page("wait", sel=button)
                time.sleep(1)
                if bool(page("count", sel=box)):
                    assert not phone, "a phone shows the chat first"
                    page(press, sel=button)
                until(lambda: not page("count", sel=box), f"{name}: the page is closed")
                shut = page("eval", js=at)
                page("shot", name=f"button-{name}-closed.png")
                page(press, sel=button)
                until(lambda: page("count", sel=box), f"{name}: the button opens the page")
                time.sleep(0.5)
                shown = page("eval", js=at)
                page("shot", name=f"button-{name}-open.png")
                assert len(shut) == len(shown) == 1, f"{name}: one button: {shut} {shown}"
                assert abs(shut[0]["right"] - shown[0]["right"]) <= 2, f"{name}: the same corner: {shut} {shown}"
                assert {now["turned"] for now in (*shut, *shown)} == {"matrix(-1, 0, 0, 1, 0, 0)"}, f"{name}: the icon's bar is on the page's side: {shut} {shown}"
                if size:
                    for now in (*shut, *shown):
                        assert now["width"] == 44 and now["height"] >= now["row"] - 2, f"{name}: 44 wide, as tall as its row: {now}"
                if phone:
                    wide = page("eval", js="[document.querySelector('.fm-bot-group-surface').getBoundingClientRect().width, document.documentElement.scrollWidth, innerWidth]")
                    assert wide[0] == wide[1] == wide[2], f"{name}: the page takes the phone's width: {wide}"
                    through = page("eval", js="""[...Array(innerWidth / 8 | 0).keys()].flatMap((x) => [...Array((innerHeight - 60) / 8 | 0).keys()].map((y) => document.elementFromPoint(x * 8 + 4, y * 8 + 4)))
                      .filter((el) => el && !el.closest('.fm-bot-group-surface, .fm-phone-sheet-button')).map((el) => String(el.className))""")
                    assert not through, f"{name}: nothing of the chat shows through the page: {sorted(set(through))[:5]}"
                page(press, sel=button)
                until(lambda: not page("count", sel=box), f"{name}: the same button goes back")
                if phone:
                    page("tap", sel=button)
                    page("tap", sel=f"{box} [data-bot-tab=chats]")
                    page("wait", sel=f"{box} input")
                    words = page("eval", js=f"[...document.querySelectorAll({json.dumps(box + ' input')})].map((el) => parseFloat(getComputedStyle(el).fontSize))")
                    assert min(words) >= 16, f"{name}: iOS zooms in on a field with words under 16: {words}"
                    page("tap", sel=f"{box} [data-bot-chat='{home}']")
                    until(lambda: not page("count", sel=box), f"{name}: a chat picked on the page comes to the front")
        check("button: one button, the same corner on every device, and back again", one_button)
    finally:
        if page is not None:
            page.close()
        if engine.poll() is None:
            os.killpg(engine.pid, signal.SIGTERM)
            try:
                engine.wait(timeout=30)
            except subprocess.TimeoutExpired:
                os.killpg(engine.pid, signal.SIGKILL)
        print((state / "engine.log").read_text(errors="replace")[-1500:] if only else "")
    failed = [name for name, ok in results if not ok]
    print(f"{len(results) - len(failed)} of {len(results)} passed")
    return 1 if failed or not results else 0


if __name__ == "__main__":
    sys.exit(main(Path(sys.argv[2])) if len(sys.argv) > 2 and sys.argv[1] == "inside" else 2)
