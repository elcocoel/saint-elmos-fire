"""A bot's settings and operations, both ways, on a scratch Orca (packages/orca-bots/rows.json: a row is `done` when
this suite names it as `row <n>`).

For each row Fire's page makes the change the way the user does (headless Chromium, bot_settings_page.mjs) and Orca's
own read says it took (bots.list, settings.get, files.read, … over Orca's runtime socket); then Orca changes it and
Fire's page follows (Orca's botsChanged). Orca's socket counts a caller as an agent and refuses the owner's own keys
(permissionMode, members, setHostMcpServers): for those, "Orca changes it" goes over Orca's pairing as the person,
through the engine's owner route, which is what Orca's phone and remote windows do. Then the guard: a press an agent
makes through Fire's window (the relay's controls.activate) and a call bearing an agent's token are refused, and
Orca is unchanged.

The scratch world is its own (tools/scratch-orca.sh, the Codex test double), brought up and removed here. Nothing
touches the user's Orca or Fire. Rows the scratch Orca can't exercise are said in the output (items and suggestions
are written only by the bot itself; sharing needs Orca Cloud; connectors need sign-ins).

    FIRE_WEB_DIST=<dir>    the built page to run (default apps/fire/dist)
    BOT_SETTINGS_KEEP=1    keep the world afterwards (for a look)
    BOT_SETTINGS_ONLY=row 35,row 41   only those rows (and the ones that make the bot); the run then fails, as partial
"""
from __future__ import annotations

import json
import os
import shutil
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
SCRATCH = ROOT / "tools/scratch-orca.sh"
LABELS = json.loads((ROOT / "packages/orca-bots/src/generated/labels.json").read_text())
LABELS |= json.loads((ROOT / "packages/orca-bots/src/kept-words.json").read_text())["words"]


# ── outside the fence: pytest brings the world up, runs the round trip inside it, takes it down ─────────────────────

def test_bot_settings_round_trip():
    import pytest
    if not Path("/Applications/Orca.app").exists():  # ui-gate-ok: the copy the scratch world runs
        pytest.skip("needs an Orca to copy for the scratch world (tools/scratch-orca.sh runs only the copy)")
    dist = Path(os.environ.get("FIRE_WEB_DIST") or ROOT / "apps/fire/dist").resolve()
    if not (dist / "index.html").is_file():
        pytest.skip(f"{dist} is not built")
    world = ROOT / ".gate/bot-settings/world"  # git-ignored; new each run
    env = {**os.environ, "SCRATCH_ORCA_DIR": str(world), "SCRATCH_ORCA_CODEX": "fixture"}
    env.pop("SCRATCH_ORCA_CODEX_AUTH", None)
    subprocess.run([str(SCRATCH), "down"], env=env, capture_output=True, timeout=120)
    shutil.rmtree(world, ignore_errors=True)
    try:
        up = subprocess.run([str(SCRATCH), "up"], env=env, capture_output=True, text=True, timeout=300)
        assert up.returncode == 0, f"the scratch Orca did not come up:\n{(up.stdout + up.stderr)[-2000:]}"
        browsers = os.environ.get("PLAYWRIGHT_BROWSERS_PATH") or str(Path.home() / "Library/Caches/ms-playwright")
        run = subprocess.run([str(SCRATCH), "run", "env", f"FIRE_WEB_DIST={dist}", f"PLAYWRIGHT_BROWSERS_PATH={browsers}",
                              str(ROOT / ".venv/bin/python"),
                              str(Path(__file__)), "inside", str(world / "shots")],
                             env=env, capture_output=True, text=True, timeout=1500)
        print(run.stdout + run.stderr)
        assert run.returncode == 0, "bot settings round trip failed (see output above)"
    finally:
        if not os.environ.get("BOT_SETTINGS_KEEP"):
            subprocess.run([str(SCRATCH), "down"], env=env, capture_output=True, timeout=120)
            shutil.rmtree(world, ignore_errors=True)


# ── inside the fence ──────────────────────────────────────────────────────────────────────────────────────────────

class Page:
    """Fire's page, headless (bot_settings_page.mjs): one command, one answer."""

    def __init__(self, base: str, shots: Path):
        shots.mkdir(parents=True, exist_ok=True)
        driver = os.environ.get("BOT_PAGE_DRIVER")
        if driver:
            # The page runs outside the fence (WebKit can't start inside it), listening on this loopback port.
            conn = None
            for _ in range(100):
                try:
                    conn = socket.create_connection(("127.0.0.1", int(driver)), timeout=600)
                    break
                except OSError:
                    time.sleep(0.2)
            assert conn, f"no page driver on port {driver}"
            self.proc = None
            self.conn = conn
            self.reader, self.writer = conn.makefile("r"), conn.makefile("w")
        else:
            self.proc = subprocess.Popen(["node", str(HERE / "bot_settings_page.mjs"), base, str(shots)], stdin=subprocess.PIPE,
                                         stdout=subprocess.PIPE, text=True, cwd=ROOT)
            self.reader, self.writer = self.proc.stdout, self.proc.stdin

    def __call__(self, op: str, **args):
        self.writer.write(json.dumps({"op": op, **args}) + "\n")
        self.writer.flush()
        answer = json.loads(self.reader.readline() or '{"ok": false, "error": "the page driver ended"}')
        if not answer["ok"]:
            raise AssertionError(f"page {op} {args}: {answer['error']}")
        return answer["value"]

    def close(self):
        try:
            self.writer.write('{"op": "quit"}\n')
            self.writer.flush()
            if self.proc:
                self.proc.wait(timeout=30)
            else:
                self.reader.readline()  # the driver closes its side once its browser is closed
                self.conn.close()
        except Exception:  # noqa: BLE001 - a driver already gone
            if self.proc:
                self.proc.kill()


class ToolServer:
    """An MCP server for row 26 on this machine's loopback: Orca asks a URL tool for its sign-in when it is added and
    refuses one it can't reach. It answers initialize, and no sign-in."""

    def __init__(self):
        from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
        import threading

        class Answer(BaseHTTPRequestHandler):
            def _answer(self):
                self.rfile.read(int(self.headers.get("content-length") or 0))
                if self.path.startswith("/.well-known/"):
                    self.send_response(404)
                    self.end_headers()
                    return
                body = json.dumps({"jsonrpc": "2.0", "id": 1, "result": {"protocolVersion": "2025-06-18", "capabilities": {},
                                                                         "serverInfo": {"name": "scratch", "version": "1"}}}).encode()
                self.send_response(200)
                self.send_header("content-type", "application/json")
                self.send_header("content-length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            do_GET = do_POST = _answer

            def log_message(self, *args):
                pass

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Answer)
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.url = f"http://127.0.0.1:{self.server.server_address[1]}/mcp"

    def close(self):
        self.server.shutdown()
        self.server.server_close()


def _raise(message: str):
    raise RuntimeError(message)


def until(read, what: str, timeout: float = 20.0):
    """``read()`` until it answers something true; its last answer, else AssertionError naming ``what``."""
    deadline, last = time.monotonic() + timeout, None
    while time.monotonic() < deadline:
        try:
            last = read()
        except Exception as exc:  # noqa: BLE001 - not up yet, not there yet
            last = exc
        else:
            if last:
                return last
        time.sleep(0.3)
    raise AssertionError(f"{what} (last: {last!r})")


def main(shots: Path) -> int:
    if not os.environ.get("ORCA_USER_DATA_PATH"):
        print("bot settings: not a scratch world (test_bot_settings.py brings one up)")
        return 2
    sys.path.insert(0, str(ROOT / "tools"))
    sys.path.insert(0, str(ROOT / "engine"))
    sys.path.insert(0, str(HERE))
    from engine_env import engine_env  # noqa: E402  (its engine never starts the installed Orca)
    import e2e_chats  # noqa: E402
    from fire_engine.orca_chat import OrcaChat  # noqa: E402

    def orca(method: str, params: dict | None = None):
        return e2e_chats._run(lambda: OrcaChat()._result(method, params or {}))

    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        port = probe.getsockname()[1]
    state = Path(tempfile.mkdtemp(prefix="bot-settings-"))
    env = {**os.environ, "FIRE_STATE": str(state), "FIRE_NO_OPEN": "1", "FIRE_LIBRARY": "off"}
    for name in ("FIRE_PORT", "FIRE_ALLOWED_CHATS", "FIRE_E2E_WORKSPACE"):
        env.pop(name, None)
    base = f"http://127.0.0.1:{port}"
    engine = subprocess.Popen([str(ROOT / ".venv/bin/python"), "-m", "fire_engine", "--door", f"fire={port}", "--no-warm"],
                              cwd=ROOT / "engine", stdout=open(state / "engine.log", "wb"), stderr=subprocess.STDOUT,
                              env=engine_env(env), start_new_session=True)

    def http(method: str, path: str, body=None, headers: dict | None = None):
        data = json.dumps(body).encode() if body is not None else None
        request = urllib.request.Request(base + path, data=data, method=method,
                                         headers={"content-type": "application/json", "origin": base, **(headers or {})})
        try:
            with urllib.request.urlopen(request, timeout=30) as response:
                return response.status, json.loads(response.read() or b"null")
        except urllib.error.HTTPError as exc:
            return exc.code, json.loads(exc.read() or b"null")

    def owner(bot_id: str | None, method: str, params: dict):
        """Orca's change as the person, over Orca's pairing (the engine's owner route): for the keys Orca's socket
        refuses an agent."""
        status, answer = http("POST", f"/api/bots/{bot_id}/settings" if bot_id else "/api/bots", {"method": method, "params": params})
        assert status == 200 and answer.get("ok"), f"{method}: {status} {answer}"
        return answer.get("result")

    results: list[tuple[str, bool, str]] = []
    tool_server = ToolServer()
    tool_url = tool_server.url

    only = [word.strip() for word in os.environ.get("BOT_SETTINGS_ONLY", "").split(",") if word.strip()]

    def check(name: str, step):
        if only and not any(name.startswith(f"{word}:") or name.startswith(f"{word} ") for word in only + ["row 32", "row 33", "row 34"]):
            return
        try:
            step()
            results.append((name, True, ""))
            print(f"PASS {name}", flush=True)
        except Exception as exc:  # noqa: BLE001 - every row runs; the run fails at the end
            results.append((name, False, str(exc)))
            print(f"FAIL {name}: {str(exc)[:600]}", flush=True)
            try:
                page("shot", name=f"{name.split(':')[0].replace(' ', '-')}.png")
            except Exception:  # noqa: BLE001
                pass

    page = None
    try:
        e2e_chats.close(e2e_chats.launch("codex"))  # a new Orca starts its chat host, and with it its live streams, on its first chat
        until(lambda: engine.poll() is None and http("GET", "/api/tree")[1].get("live") is True
              or (engine.poll() is not None and _raise(f"the engine ended; see {state / 'engine.log'}")),
              "the engine's live connection to Orca", 90)
        page = Page(base, shots)
        page("goto", url="/")
        try:
            page("wait", sel="[data-bots-add]", timeout=30_000)
        except AssertionError:
            print("the Bots section's +: /api/bots-settings answers", http("GET", "/api/bots-settings"), page("shot", name="start.png"))
            raise

        def bots():
            return {b["name"]: b for b in orca("bots.list")["bots"]}

        def rec(bot_id: str) -> dict:
            return next(b for b in orca("bots.list")["bots"] if b["id"] == bot_id)

        made: dict[str, str] = {}
        for name, stray in bots().items():  # a kept world's leftovers from an earlier run
            if name in ("Ranger", "Spare"):
                owner(stray["id"], "bots.delete", {})

        # ── creating and opening a bot ──
        def row32():
            page("click", sel="[data-bots-add]")
            page("click", sel="[data-bots-add-item=bot]")
            page("fill", sel="[data-new-bot-name]", value="Ranger", blur=False)
            until(lambda: page("text", sel="[data-new-bot-agent]") == LABELS["bots.new.chatDefault"], "Orca's agents are read")
            page("click", sel="[data-new-bot-create]")  # New bot as Orca's (test_bot_create.py walks every step)
            made["id"] = until(lambda: bots().get("Ranger", {}).get("id"), "Orca lists the bot Fire made")
            page("wait", sel=f"[data-bot-id='{made['id']}']")
        check("row 32: create a bot from the Bots section's +", row32)
        bot_id = made["id"]
        sel_settings = "[data-bot-settings]"

        def row33():
            page("click", sel=f"[data-bot-id='{bot_id}']")
            page("wait", sel=f"[data-bot-page='{bot_id}']")
        check("row 33: a bot row opens the bot", row33)

        def row34():
            page("hover", sel=f"[data-bot-id='{bot_id}']")
            page("click", sel=f"[data-bot-hover='{bot_id}'] button")
            until(lambda: rec(bot_id).get("chatSessionId"), "Orca has the bot's Home Chat")
        check("row 34: Open Home Chat (Orca makes it for a bot never opened)", row34)

        def open_settings(page_id: str = "root"):
            if not page("count", sel=sel_settings):
                page("click", sel=f"[data-bot-page='{bot_id}'] [data-bot-panel-gear]")
            page("wait", sel=sel_settings)
            while page("attr", sel=sel_settings, name="data-bot-settings") != "root":
                page("click", sel="[data-settings-leave]")
            if page_id != "root":
                page("click", sel=f"[data-setting='{page_id}'] .fm-settings-open")
            until(lambda: page("attr", sel=sel_settings, name="data-bot-settings") == page_id, f"the {page_id} page is open")

        def switch_in(scope: str, title: str | None = None) -> str:
            return f"{scope} [role=switch]" if title is None else f"{scope} [data-setting-switch='{title}']"

        def checked(sel: str) -> bool:
            return page("attr", sel=sel, name="aria-checked") == "true"

        # ── the card ──
        def row1():
            open_settings()
            page("fill", sel="[data-bot-name]", value="Ranger Two", enter=True)
            until(lambda: rec(bot_id)["name"] == "Ranger Two", "Orca has the new name")
            page("eval", js="document.activeElement?.blur()")  # a field being typed in keeps its words
            orca("bots.update", {"botId": bot_id, "updates": {"name": "Ranger"}})
            until(lambda: page("value", sel="[data-bot-name]") == "Ranger", "Fire shows Orca's name")
        check("row 1: name", row1)

        def row2():
            page("click", sel="[data-bot-picture-button]")
            mascots = page("eval", js="[...document.querySelectorAll('[data-mascot]')].map(n => n.dataset.mascot)")
            page("click", sel=f"[data-mascot='{mascots[1]}']")
            until(lambda: rec(bot_id).get("avatar") == f"mascot:{mascots[1]}", "Orca has the mascot")
            orca("bots.update", {"botId": bot_id, "updates": {"avatar": f"mascot:{mascots[0]}"}})
            until(lambda: checked(f"[data-mascot='{mascots[0]}']"), "Fire shows Orca's mascot")
        check("row 2: picture", row2)

        def row3():
            colors = page("eval", js="[...document.querySelectorAll('[data-color]')].map(n => n.dataset.color)")
            page("click", sel=f"[data-color='{colors[2]}']")
            until(lambda: rec(bot_id).get("avatarColor") == colors[2], "Orca has the color")
            orca("bots.update", {"botId": bot_id, "updates": {"avatarColor": None}})
            until(lambda: not checked(f"[data-color='{colors[2]}']"), "Fire shows Orca's default color")
        check("row 3: picture color", row3)

        def row4():
            outfits = page("eval", js="[...document.querySelectorAll('[data-outfit]')].map(n => n.dataset.outfit).filter(Boolean)")
            page("click", sel=f"[data-outfit='{outfits[0]}']")
            until(lambda: rec(bot_id).get("avatarOutfit") == outfits[0], "Orca has the outfit")
            orca("bots.update", {"botId": bot_id, "updates": {"avatarOutfit": None}})
            until(lambda: checked("[data-outfit='']"), "Fire shows no outfit, as Orca")
            page("click", sel="[data-bot-picture-button]")
        check("row 4: outfit", row4)

        def row5():
            page("click", sel="[data-bot-share]")
            until(lambda: page("attr", sel=sel_settings, name="data-bot-settings") == "sharing", "Share opens Sharing")
            page("click", sel="[data-settings-leave]")
        check("row 5: Share in the header", row5)

        def shown(row: str) -> str:
            return (page("text", sel=f"[data-setting='{row}'] [aria-haspopup=menu]") or "").strip()

        def choose_in(row: str, key: str, default: str, read, write):
            """Pick another of the row's choices in Fire; Orca has it. Orca puts the first back; Fire shows it."""
            was, name = read().get(key) or default, shown(row)
            page("click", sel=f"[data-setting='{row}'] [aria-haspopup=menu]")
            others = page("eval", js="[...document.querySelectorAll('[role=menuitemradio][aria-checked=false]:not(:disabled)')].map(n => n.innerText.trim())")
            assert others, f"{row} offers one choice only"
            page("click", sel="[role=menuitemradio][aria-checked=false]:not(:disabled)")
            until(lambda: (read().get(key) or default) != was, f"Orca has another {key}")
            until(lambda: shown(row) == others[0], f"Fire shows the {key} it picked")
            write({key: was})
            until(lambda: shown(row) == name, f"Fire shows Orca's {key} {was}")

        # ── Agent ──
        def row6():
            open_settings("agent")
            choose_in("agent", "agent", "codex", lambda: rec(bot_id),
                      lambda change: orca("bots.update", {"botId": bot_id, "updates": {**change, "launch": None}}))
        check("row 6: agent", row6)

        def row7():
            # Codex: the scratch world's own agent, whose models Orca can check.
            orca("bots.update", {"botId": bot_id, "updates": {"agent": "codex", "launch": None}})
            orca("bots.update", {"botId": bot_id, "updates": {"launch": {"model": "gpt-6-luna"}}})
            page("wait", sel="[data-launch-reset]")
            page("click", sel="[data-launch-reset]")
            until(lambda: not rec(bot_id).get("launch"), "Orca's launch is reset")
            page("gone", sel="[data-launch-reset]")
        check("row 7: model and options (Orca's launch, reset from Fire)", row7)

        def row8():
            open_settings("permissions")
            page("click", sel="[data-choice='ask']")
            until(lambda: rec(bot_id).get("permissionMode") == "ask", "Orca has the permission")
            owner(bot_id, "bots.update", {"updates": {"permissionMode": "auto"}})
            until(lambda: checked("[data-choice='auto']"), "Fire shows Orca's permission")
        check("row 8: permissions", row8)

        def row9():
            open_settings("computer")
            path = orca("worktree.show", {"worktree": f"id:folder:{rec(bot_id)['folderWorkspaceId']}", "matchFolderWorkspaces": True})["worktree"]["path"]
            until(lambda: path in (page("text", sel=sel_settings) or ""), "Fire shows the folder Orca has")
        check("row 9: computer", row9)

        def root_switch(row: str, on_in_orca, back, what: str):
            """Once Fire shows the switch as Orca has it, Fire flips it and Orca has it flipped; Orca puts it back and
            Fire shows it back."""
            open_settings()
            sel = switch_in(f"[data-setting='{row}']")
            until(lambda: checked(sel) == on_in_orca(), f"Fire shows Orca's {what}")
            was = checked(sel)
            page("click", sel=sel)
            until(lambda: on_in_orca() != was, f"Orca has {what} flipped")
            until(lambda: checked(sel) != was, f"Fire shows {what} flipped")
            back()
            until(lambda: checked(sel) == was, f"Fire shows Orca's {what} back")

        check("row 10: active", lambda: root_switch(
            "active", lambda: rec(bot_id).get("paused") is not True,
            lambda: orca("bots.update", {"botId": bot_id, "updates": {"paused": False}}), "paused"))

        def row11():
            open_settings()
            repo = orca("repo.list")["repos"][0]
            page("click", sel="[data-setting='project'] button")
            page("click", sel="[role=menuitemradio], [role=menuitem]", text=repo.get("displayName") or repo["name"])
            until(lambda: rec(bot_id).get("projectId") == repo["id"], "Orca has the project")
            owner(bot_id, "bots.update", {"updates": {"projectId": None}})  # Orca keeps a bot's project for its owner
            until(lambda: LABELS["bots.settingsView.standaloneBot"] in (page("text", sel="[data-setting='project']") or ""),
                  "Fire shows Orca's standalone")
        check("row 11: project", row11)

        def look() -> dict:
            return rec(bot_id).get("lookAround") or {}

        def row12():
            open_settings()
            on = checked(switch_in("[data-setting='look-around']"))
            page("click", sel=switch_in("[data-setting='look-around']"))
            until(lambda: (look().get("on", True) is True) != on, "Orca has Look around switched")
            orca("bots.update", {"botId": bot_id, "updates": {"lookAround": {"on": True}}})
            until(lambda: checked(switch_in("[data-setting='look-around']")), "Fire shows Orca's Look around on")
        check("row 12: Look around on", row12)

        def row13():
            open_settings("look-around")
            choose_in("look-around-every", "every", "every-4h", look,
                      lambda change: orca("bots.update", {"botId": bot_id, "updates": {"lookAround": change}}))
        check("row 13: Look around how often", row13)

        def row14():
            title = LABELS["settings.bots.lookAround.weekdaysOnly"]
            was = checked(switch_in(sel_settings, title))
            page("click", sel=switch_in(sel_settings, title))
            until(lambda: (look().get("weekdaysOnly") is True) != was, "Orca has weekdays only")
            orca("bots.update", {"botId": bot_id, "updates": {"lookAround": {"weekdaysOnly": was}}})
            until(lambda: checked(switch_in(sel_settings, title)) == was, "Fire shows Orca's weekdays only")
        check("row 14: weekdays only", row14)

        def row15():
            page("fill", sel="[data-look-focus]", value="the release notes")
            until(lambda: look().get("focus") == "the release notes", "Orca has what to look for")
            orca("bots.update", {"botId": bot_id, "updates": {"lookAround": {"focus": "open pull requests"}}})
            until(lambda: page("value", sel="[data-look-focus]") == "open pull requests", "Fire shows Orca's focus")
        check("row 15: look for", row15)

        def no_refusal():
            time.sleep(1.5)
            refused = page("text", sel="[data-bot-refused]")
            assert not refused, f"Orca refused: {refused}"

        def row16():
            page("click", sel="[data-look-now]")
            no_refusal()
        check("row 16: Look now (Orca takes it)", row16)

        def reopen():
            page("goto", url="/")
            page("click", sel=f"[data-bot-id='{bot_id}']", timeout=30_000)
            open_settings()

        def tidy() -> dict:
            return (orca("bots.tidyUp.get", {"botId": bot_id}).get("tidyUp") or {}).get("setting") or {}

        def row17():
            open_settings()
            was = checked(switch_in("[data-setting='tidy-up']"))
            page("click", sel=switch_in("[data-setting='tidy-up']"))
            until(lambda: (tidy().get("on", True) is True) != was, "Orca has memory upkeep switched")
            orca("bots.update", {"botId": bot_id, "updates": {"tidyUp": {"on": True}}})
            until(lambda: checked(switch_in("[data-setting='tidy-up']")), "Fire shows Orca's upkeep on")
        check("row 17: memory upkeep on", row17)

        def row18_19():
            open_settings("tidy-up")
            for row, key, default in (("tidy-up-every", "every", "night"), ("tidy-up-at", "at", "03:00")):
                choose_in(row, key, default, tidy, lambda change: orca("bots.update", {"botId": bot_id, "updates": {"tidyUp": change}}))
        check("row 18 and row 19: upkeep how often and at", row18_19)

        def row20():
            page("click", sel="[data-tidy-now]")
            no_refusal()
        check("row 20: Tidy now (Orca takes it; Undo needs a finished run)", row20)

        def row21():
            open_settings()
            page("click", sel="[data-setting='items-stale'] button")
            page("click", sel="[role=menuitemradio], [role=menuitem]", text=LABELS["bots.settingsView.itemsStale.never"])
            until(lambda: rec(bot_id).get("itemsStale") == "never", "Orca has stale after")
            orca("bots.update", {"botId": bot_id, "updates": {"itemsStale": 5}})
            until(lambda: "5" in (page("text", sel="[data-setting='items-stale']") or ""), "Fire shows Orca's stale after")
        check("row 21: items stale after", row21)

        home = lambda: f"id:folder:{rec(bot_id)['folderWorkspaceId']}"  # noqa: E731

        def read_file(path: str) -> str:
            try:
                return orca("files.read", {"worktree": home(), "relativePath": path}).get("content") or ""
            except Exception:  # noqa: BLE001 - not there yet
                return ""

        def row22():
            open_settings("soul")
            page("click", sel="[data-soul-edit-start]")
            page("fill", sel="[data-soul-edit]", value="# Ranger\n\nCalm and brief.", blur=False)
            page("click", sel="[data-soul-save] [type=submit]")
            until(lambda: "Calm and brief." in read_file("SOUL.md"), "Orca's SOUL.md has Fire's words")
            owner(bot_id, "files.write", {"worktree": home(), "relativePath": "SOUL.md", "content": "# Ranger\n\nCurious."})  # as Orca's window
            page("click", sel="[data-settings-leave]")
            open_settings("soul")
            until(lambda: "Curious." in (page("text", sel="[data-soul]") or ""), "Fire shows Orca's soul")
        check("row 22: soul", row22)

        def row23():
            open_settings("memory")
            page("fill", sel="[data-memory-add]", value="Ships on Fridays", enter=True)
            until(lambda: "Ships on Fridays" in read_file("MEMORY.md"), "Orca's memory has the fact")
            page("click", sel="[data-memory-forget='Ships on Fridays']")
            until(lambda: "Ships on Fridays" not in read_file("MEMORY.md"), "Orca forgot the fact")
        check("row 23: memory", row23)

        def row24():
            open_settings("connectors")
            assert page("count", sel=sel_settings) == 1
        check("row 24: connectors (read; adding one needs a sign-in: opens Orca)", row24)

        def row25():
            owner(bot_id, "bots.update", {"updates": {"addMembers": [{"id": "U0SCRATCH", "name": "Ana", "source": "slack", "workspaceId": "T0SCRATCH"}]}})
            until(lambda: any(m.get("id") == "U0SCRATCH" for m in rec(bot_id).get("members") or []), "Orca has the person")
            open_settings("who-can-ask")
            page("click", sel="[data-member-remove='U0SCRATCH']")
            until(lambda: not any(m.get("id") == "U0SCRATCH" for m in rec(bot_id).get("members") or []), "Orca removed the person")
        check("row 25: who can ask", row25)

        def tools() -> dict:
            return orca("bots.tools.list", {"botId": bot_id})

        def row26():
            open_settings("tools")
            page("click", sel="[data-tool-add]")
            page("fill", sel="[data-tool-name]", value="scratch-docs", blur=False)
            page("fill", sel="[data-tool-url]", value=tool_url, blur=False)
            page("click", sel="[data-tool-save] [type=submit]")
            until(lambda: "scratch-docs" in json.dumps(tools()), "Orca lists the tool")
            page("click", sel="[data-tool-remove='scratch-docs']")
            until(lambda: "scratch-docs" not in json.dumps(tools().get("own") or []), "Orca removed the tool")
        check("row 26: tools", row26)

        def row27():
            repo = orca("repo.list")["repos"][0]
            open_settings("skills")
            page("click", sel=f"{sel_settings} [role=switch]")
            until(lambda: repo["id"] in (rec(bot_id).get("skillProjects") or []), "Orca has the skills project")
            orca("bots.update", {"botId": bot_id, "updates": {"skillProjects": []}})
            until(lambda: not checked(f"{sel_settings} [role=switch]"), "Fire shows Orca's none")
        check("row 27: skills", row27)

        def row28():
            open_settings("sharing")
            assert page("count", sel="[data-share-stop]") == 0
        check("row 28: sharing (no links; sharing needs Orca Cloud: opens Orca)", row28)

        def muted() -> bool:
            ui = orca("ui.get")
            ui = ui.get("ui", ui)
            return (ui.get("notificationsMutedByWorktree") or {}).get(f"folder:{rec(bot_id)['folderWorkspaceId']}") is True

        check("row 29: mute notifications", lambda: root_switch(
            "mute", muted,
            lambda: (orca("ui.setWorkspaceNotificationMuted", {"worktreeId": f"folder:{rec(bot_id)['folderWorkspaceId']}", "muted": False}),
                     reopen()),  # Orca sends no event for a mute: its other windows see it when they read again
            "the mute"))

        check("row 30: notifications (task complete)", lambda: root_switch(
            "notify-taskComplete", lambda: rec(bot_id)["notifications"]["taskComplete"] is True,
            lambda: orca("bots.update", {"botId": bot_id, "updates": {"notifications": {**rec(bot_id)["notifications"], "taskComplete": True}}}),
            "task complete off"))

        # ── the guard: an agent's press and an agent's call change nothing ──
        def guard():
            open_settings()
            sel = switch_in("[data-setting='active']")
            was = rec(bot_id).get("paused") is True
            status, listed = http("POST", "/api/surface", {"operation": "invoke", "action": "controls.find", "arguments": {"selector": sel}})
            handle = (((listed or {}).get("result") or {}).get("controls") or [{}])[0].get("handle")
            assert handle, f"the relay finds the switch ({status} {listed})"
            status, pressed = http("POST", "/api/surface", {"operation": "invoke", "action": "controls.activate", "arguments": {"handle": handle}})
            time.sleep(2)
            assert (rec(bot_id).get("paused") is True) == was, f"an agent's press changed Orca ({pressed})"
            status, called = http("POST", f"/api/bots/{bot_id}/settings", {"method": "bots.update", "params": {"updates": {"paused": not was}}},
                                  headers={"authorization": "Bearer an-agent"})
            assert status == 403, f"an agent's call was not refused ({status} {called})"
            status, invoked = http("POST", "/api/surface", {"operation": "invoke", "action": "bots.change",
                                                             "arguments": {"botId": bot_id, "method": "bots.update", "params": {"updates": {"paused": not was}}}})
            assert not (invoked or {}).get("ok"), f"the relay ran bots.change for an agent ({invoked})"
            time.sleep(1)
            assert (rec(bot_id).get("paused") is True) == was, "Orca changed"
        check("guard: an agent's press, call or command changes no bot", guard)

        # ── operating it ──
        def press_menu(data: str):
            page("hover", sel=f"*:has(> .fm-ws-actions > [data-row-menu='{data}'])")
            page("click", sel=f"[data-row-menu='{data}']")

        def chat_tree() -> list:
            return orca("bots.chatTree", {"botId": bot_id}).get("chats") or []

        def row37():
            side = orca("bots.session.start", {"botId": bot_id}).get("sessionId")
            assert side, "Orca started a side chat"
            page("click", sel="[data-settings-leave]") if page("count", sel=sel_settings) else None
            while page("count", sel=sel_settings):
                page("click", sel="[data-settings-leave]")
            page("click", sel=f"[data-bot-page='{bot_id}'] [data-bot-tab=chats]")
            page("wait", sel=f"[data-bot-chat='{side}']")
            press_menu(side)
            page("click", sel="[data-row-menu-item=delete]")
            until(lambda: side not in [c.get("chatId") for c in chat_tree()], "Orca deleted the side chat")
            home_chat = rec(bot_id)["chatSessionId"]
            assert page("count", sel=f"[data-row-menu='{home_chat}']") == 0, "the live Home Chat has no Delete"
        check("row 37: delete a side chat, never the live Home Chat", row37)

        def row38():
            page("fill", sel=f"[data-bot-page='{bot_id}'] input[type=search]", value="Home", blur=False)
            until(lambda: page("count", sel=f"[data-bot-page='{bot_id}'] [data-bot-chat]") >= 1, "the search finds Home Chat")
            page("fill", sel=f"[data-bot-page='{bot_id}'] input[type=search]", value="", blur=False)
        check("row 38: chats search (workers: the Codex double starts none)", row38)

        def row39_40():
            status, answer = http("POST", f"/api/bots/{bot_id}/settings", {"method": "bots.items.owner.status", "params": {"items": ["1"], "status": "done"}})
            assert status in (200, 409), f"{status} {answer}"
            status, answer = http("POST", f"/api/bots/{bot_id}/settings", {"method": "bots.upNext.seen", "params": {}})
            assert status == 200 and answer.get("ok"), f"{status} {answer}"
        check("row 39 and row 40: items and Up next reach Orca (only the bot writes items and suggestions)", row39_40)

        def automations() -> list:
            activity = orca("bots.activity", {"botId": bot_id}).get("activity") or {}
            return [row.get("automation") or {} for row in activity.get("automations") or []]

        def row41():
            made_auto = orca("automation.create", {"name": "Morning digest", "prompt": "Say what changed.", "agentId": rec(bot_id)["agent"],
                                                    "bot": {"botId": bot_id, "runsIn": "new", "resultsTo": "chat"},
                                                    "rrule": "FREQ=DAILY", "dtstart": int(time.time() * 1000) + 86_400_000})["automation"]["id"]
            page("click", sel=f"[data-bot-page='{bot_id}'] [data-bot-tab=home]")
            until(lambda: page("count", sel=f"[data-row-menu='{made_auto}']"), "Fire lists Orca's new automation")
            press_menu(made_auto)
            page("click", sel="[data-row-menu-item=pause]")
            until(lambda: any(a.get("id") == made_auto and a.get("enabled") is False for a in automations()), "Orca paused it")
            auto_row = f".fm-bot-row:has([data-row-menu='{made_auto}'])"
            until(lambda: page("count", sel=f"{auto_row}[data-off]"), "Fire shows it paused")
            orca("automation.update", {"id": made_auto, "updates": {"enabled": True}})
            until(lambda: page("count", sel=auto_row) and not page("count", sel=f"{auto_row}[data-off]"), "Fire shows Orca's resume")
            press_menu(made_auto)
            page("click", sel="[data-row-menu-item=delete]")
            until(lambda: all(a.get("id") != made_auto for a in automations()), "Orca deleted it")
        check("row 41: automations (pause, Orca resumes, delete)", row41)

        def row35_36():
            chats = len(chat_tree())
            page("click", sel="[data-tab-new-button]")
            agent = rec(bot_id)["agent"]
            page("click", sel=f"[data-bot-menu='{bot_id}'] > button[data-agent='{agent}']")  # not New Home Chat's avatar
            home = rec(bot_id)["chatSessionId"]
            until(lambda: len(chat_tree()) > chats or any(c.get("chatId") != home for c in chat_tree()),
                  "Orca has a side chat from the + menu (it reuses an empty one)")
            home_was = rec(bot_id)["chatSessionId"]
            page("click", sel="[data-tab-new-button]")
            page("click", sel=f"[data-bot-menu='{bot_id}'] [data-new-home-chat]")
            page("click", sel="[role=dialog] button, [role=alertdialog] button", text="New Home Chat")
            until(lambda: rec(bot_id).get("chatSessionId") not in (None, home_was), "Orca has a new Home Chat")
        check("row 35 and row 36: New Home Chat (asked first) and a side chat, from the + menu", row35_36)

        def row42():
            page("hover", sel=f"[data-bot-id='{bot_id}']")
            page("click", sel=f"[aria-label='More for Ranger']")
            page("click", sel="[data-bot-menu-item=pause]")
            until(lambda: rec(bot_id).get("paused") is True, "Orca paused the bot from its row menu")
            orca("bots.update", {"botId": bot_id, "updates": {"paused": False}})
            page("hover", sel=f"[data-bot-id='{bot_id}']")
            page("click", sel=f"[aria-label='More for Ranger']")
            until(lambda: page("text", sel="[data-bot-menu-item=pause]") == LABELS["bots.row.pause"], "the menu says Pause again")
            page("click", sel=f"[aria-label='More for Ranger']")
        check("row 42: the row menu", row42)

        def row43():
            if "Spare" not in bots():
                owner(None, "bots.create", {"name": "Spare"})
            spare = until(lambda: bots().get("Spare", {}).get("id"), "Orca has a second bot")
            page("wait", sel=f"[data-bot-id='{spare}']")
            order = lambda: page("eval", js="[...document.querySelectorAll('[data-bot-id]')].map(n => n.dataset.botId)")  # noqa: E731
            first, second = order()[:2]
            page("drag", sel=f".fm-row-wrap:has(> [data-bot-id='{second}'])", to=f".fm-row-wrap:has(> [data-bot-id='{first}'])")
            until(lambda: isinstance(rec(second).get("sidebarOrder"), int) and isinstance(rec(first).get("sidebarOrder"), int)
                  and rec(second)["sidebarOrder"] < rec(first)["sidebarOrder"], "Orca saved the new order")
            orca("bots.update", {"botId": first, "updates": {"sidebarOrder": 0}})
            orca("bots.update", {"botId": second, "updates": {"sidebarOrder": 1}})
            until(lambda: order()[:2] == [first, second], "Fire shows Orca's order")
            made["spare"] = spare
        check("row 43: reorder bots by drag", row43)

        def row44_45():
            assert page("count", sel=f"[data-bot-page='{bot_id}'] [data-bot-tab=people]") == 0, "no People tab on a bot shared with no one"
            page("click", sel=f"[data-bot-page='{bot_id}'] [data-bot-tab=files]")
            until(lambda: page("attr", sel=f"[data-bot-page='{bot_id}']", name="data-bot-tab") == "files", "the Files tab")
            page("click", sel=f"[data-bot-page='{bot_id}'] [data-bot-tab=home]")
        check("row 44 and row 45: People (only on a shared bot) and Files", row44_45)

        def row47():
            page("click", sel="[data-bots-add]")
            page("click", sel="[data-bots-add-item=group]")
            page("fill", sel="[data-bots-form-name]", value="Crew", blur=False)
            page("click", sel=f"[data-bots-form-bot='{bot_id}']")
            page("click", sel="[data-bots-form-save]")
            groups = lambda: orca("bots.groups.list").get("groups") or []  # noqa: E731
            room = until(lambda: next((g for g in groups() if g.get("name") == "Crew"), None), "Orca has the room")
            page("wait", sel=f"[data-group-room='{room['id']}']")
            page("hover", sel=f"[data-group-room='{room['id']}']")
            page("click", sel=f"[data-group-room='{room['id']}'] [aria-haspopup=menu]")
            page("click", sel="[data-group-menu=delete]")
            until(lambda: all(g.get("id") != room["id"] for g in groups()), "Orca deleted the room")
        check("row 47: group rooms (new, delete; a room's chat opens Orca)", row47)

        def row46():
            workspaces = page("eval", js="[...document.querySelectorAll('[data-workspace-key]')].map(n => n.dataset.workspaceKey)")
            assert workspaces, "a workspace to hand over"
            page("hover", sel=f"[data-workspace-key='{workspaces[0]}']")
            page("click", sel=f".fm-row-wrap:has([data-workspace-key='{workspaces[0]}']) [aria-haspopup=menu]")
            page("click", sel="[data-hand-to-bot]")
            page("click", sel=f"[data-hand-to-bot-pick='{bot_id}']")
            page("fill", sel="[data-hand-to-bot-goal]", value="keep it tidy", blur=False)
            page("click", sel="[data-hand-to-bot-save]")
            until(lambda: len(chat_tree()) >= 2, "Orca started the bot's chat for the workspace it took over")
        check("row 46: Hand to bot…", row46)

        # ── Settings › Bots ──
        def settings_get() -> dict:
            got = orca("settings.get")
            return got.get("settings", got)

        def open_bots_settings():
            if not page("count", sel="[data-bots-account]"):
                page("goto", url="/?settings=Orca")
                page("click", sel=".fm-settings-page-links .fm-overlay-item", text="Bots", timeout=30_000)
            page("wait", sel="[data-bots-account]")

        def row48():
            open_bots_settings()
            label = LABELS["settings.bots.enable"]
            page("click", sel=f"[role=switch][aria-label='{label}']")
            until(lambda: orca("bots.list").get("botsEnabled") is False, "Orca's bots are off")
            page("wait", sel=f"[role=switch][aria-label='{label}'][aria-checked=false]")
            orca("settings.update", {"botsEnabled": True})
            page("wait", sel=f"[role=switch][aria-label='{label}'][aria-checked=true]")
            page("wait", sel="[data-bots-account]")
        check("row 48: Enable bots", row48)

        def row49():
            assert page("count", sel=f"[role=switch][aria-label='{LABELS['settings.bots.askRemoveAccess']}']") == 0
        check("row 49: Ask before removing access (only with Orca Cloud team sharing, as Orca)", row49)

        def row50():
            label = LABELS["components.settings.workspaceCleanup.rules.botWorkspaces"]
            policy = settings_get().get("workspaceCleanupPolicy") or {}
            assert "botWorkspaces" in policy, "the scratch Orca has the bot rule"
            was = policy["botWorkspaces"].get("enabled") is True
            page("click", sel=f"[role=switch][aria-label='{label}']")
            until(lambda: (settings_get()["workspaceCleanupPolicy"]["botWorkspaces"].get("enabled") is True) != was, "Orca has the bot rule switched")
            orca("settings.update", {"workspaceCleanupPolicy": {**settings_get()["workspaceCleanupPolicy"], "botWorkspaces": {"enabled": was}}})
            until(lambda: checked(f"[role=switch][aria-label='{label}']") == was, "Fire shows Orca's bot rule")
        check("row 50: automatic cleanup's bot rule", row50)

        def row51():
            for account in ("slack", "linear", "github", "google", "composio"):
                assert page("count", sel=f"[data-bots-account='{account}']") == 1, account
        check("row 51: per-account connectors (sign-ins and the Composio key open Orca)", row51)

        def row31():
            spare = made.get("spare") or bots().get("Spare", {}).get("id")
            assert spare, "a bot to delete"
            page("goto", url="/")
            page("wait", sel=f"[data-bot-id='{spare}']", timeout=30_000)
            until(lambda: page("hover", sel=f"[data-bot-id='{spare}']") or page("count", sel="[aria-label='More for Spare']"),
                  "the row's … shows on hover")
            page("click", sel="[aria-label='More for Spare']")
            page("click", sel="[data-bot-menu-item=delete]")
            page("click", sel="[data-bot-delete-confirm] [type=submit]")
            until(lambda: "Spare" not in bots(), "Orca deleted the bot")
        check("row 31: delete bot", row31)

        errors = page("errors")
        results.append(("the page threw nothing", not errors, str(errors[:5])))
        if errors:
            print(f"FAIL the page threw: {errors[:5]}")
    finally:
        tool_server.close()
        if page is not None:
            page.close()
        os.killpg(engine.pid, signal.SIGTERM)
        try:
            engine.wait(timeout=20)
        except subprocess.TimeoutExpired:
            os.killpg(engine.pid, signal.SIGKILL)
            engine.wait()
    failed = [name for name, ok, _ in results if not ok]
    print(f"bot settings: {len(results) - len(failed)} of {len(results)} passed; engine log {state / 'engine.log'}")
    return 1 if failed or not results or only else 0


if __name__ == "__main__" and len(sys.argv) > 2 and sys.argv[1] == "inside":
    sys.exit(main(Path(sys.argv[2])))
