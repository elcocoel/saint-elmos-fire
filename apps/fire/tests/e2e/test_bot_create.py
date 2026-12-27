"""New bot from Fire, step for step as Orca 1.4.309's New bot, on a scratch Orca.

Fire's page goes through New bot the way the user does (headless Chromium, bot_settings_page.mjs): the + menu, the
empty dialog's check, the picture (another mascot, a color, an outfit), Identity, the agent with a model, an effort,
Fast and a permission, a project, then Create. Orca's own read (bots.list) must then hold the bot as Orca's New bot
would have made it for the same answers: the test sends the params Orca's NewBotDialog.handleSubmit sends for those
answers over Orca's pairing as the person, and the two bots must match in every field but their ids, names and paths.
Then the guard: an agent's press, call or window command makes no bot.

The scratch world is its own (tools/scratch-orca.sh, the Codex test double), brought up and removed here. Nothing
touches the user's Orca or Fire. Screens go to the world's shots folder (BOT_CREATE_SHOTS to keep them elsewhere).

    FIRE_WEB_DIST=<dir>    the built page to run (default apps/fire/dist)
    BOT_CREATE_KEEP=1      keep the world afterwards (for a look)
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

# What two bots made from the same answers may differ in: who they are and where they live.
OWN = {"id", "name", "folder", "folderWorkspaceId", "chatSessionId", "createdAt", "updatedAt", "order", "firstRun",
       "revision", "homeWorkspaceId", "lastActiveAt", "workspaceId", "sessionIds", "chatStartedAt"}


# ── outside the fence: pytest brings the world up, runs the flow inside it, takes it down ───────────────────────────

def test_new_bot_like_orca():
    import pytest
    if not Path("/Applications/Orca.app").exists():  # ui-gate-ok: the copy the scratch world runs
        pytest.skip("needs an Orca to copy for the scratch world (tools/scratch-orca.sh runs only the copy)")
    dist = Path(os.environ.get("FIRE_WEB_DIST") or ROOT / "apps/fire/dist").resolve()
    if not (dist / "index.html").is_file():
        pytest.skip(f"{dist} is not built")
    world = ROOT / ".gate/bot-create-e2e/world"  # git-ignored; new each run
    shots = Path(os.environ.get("BOT_CREATE_SHOTS") or world / "shots")
    env = {**os.environ, "SCRATCH_ORCA_DIR": str(world), "SCRATCH_ORCA_CODEX": "fixture"}
    env.pop("SCRATCH_ORCA_CODEX_AUTH", None)
    subprocess.run([str(SCRATCH), "down"], env=env, capture_output=True, timeout=120)
    shutil.rmtree(world, ignore_errors=True)
    try:
        up = subprocess.run([str(SCRATCH), "up"], env=env, capture_output=True, text=True, timeout=300)
        assert up.returncode == 0, f"the scratch Orca did not come up:\n{(up.stdout + up.stderr)[-2000:]}"
        browsers = os.environ.get("PLAYWRIGHT_BROWSERS_PATH") or str(Path.home() / "Library/Caches/ms-playwright")
        run = subprocess.run([str(SCRATCH), "run", "env", f"FIRE_WEB_DIST={dist}", f"PLAYWRIGHT_BROWSERS_PATH={browsers}",
                              str(ROOT / ".venv/bin/python"), str(Path(__file__)), "inside", str(shots)],
                             env=env, capture_output=True, text=True, timeout=900)
        print(run.stdout + run.stderr)
        assert run.returncode == 0, "New bot from Fire failed (see output above)"
    finally:
        if not os.environ.get("BOT_CREATE_KEEP"):
            subprocess.run([str(SCRATCH), "down"], env=env, capture_output=True, timeout=120)
            shutil.rmtree(world, ignore_errors=True)


# ── inside the fence ──────────────────────────────────────────────────────────────────────────────────────────────

def main(shots: Path) -> int:
    if not os.environ.get("ORCA_USER_DATA_PATH"):
        print("new bot: not a scratch world (test_bot_create.py brings one up)")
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

    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        port = probe.getsockname()[1]
    state = Path(tempfile.mkdtemp(prefix="bot-create-"))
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
            with urllib.request.urlopen(request, timeout=60) as response:
                return response.status, json.loads(response.read() or b"null")
        except urllib.error.HTTPError as exc:
            return exc.code, json.loads(exc.read() or b"null")

    def bots():
        return {b["name"]: b for b in orca("bots.list")["bots"]}

    until = kit.until
    results: list[tuple[str, bool, str]] = []
    page = None

    def check(name: str, step):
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

    answers: dict = {}
    try:
        e2e_chats.close(e2e_chats.launch("codex"))  # a new Orca starts its chat host, and with it its live streams, on its first chat
        until(lambda: engine.poll() is None and http("GET", "/api/tree")[1].get("live") is True
              or (engine.poll() is not None and kit._raise(f"the engine ended; see {state / 'engine.log'}")),
              "the engine's live connection to Orca", 90)
        for name, stray in bots().items():  # a kept world's leftovers
            if name.startswith("Atlas"):
                http("POST", f"/api/bots/{stray['id']}/settings", {"method": "bots.delete", "params": {}})
        page = kit.Page(base, shots)
        page("goto", url="/")
        try:
            page("wait", sel="[data-bots-add]", timeout=30_000)
        except AssertionError:
            print("the Bots section's +: /api/bots-settings answers", http("GET", "/api/bots-settings"), page("shot", name="start.png"))
            raise

        def step_menu():
            page("click", sel="[data-bots-add]")
            assert page("text", sel="[data-bots-add-item=bot]") == LABELS["bots.section.newBot"]
            group = page("attr", sel="[data-bots-add-item=group]", name="disabled")
            assert group is not None, "New group needs two bots, as Orca's"
            page("shot", name="fire-1-menu.png")
            page("click", sel="[data-bots-add-item=bot]")
            page("wait", sel="[data-new-bot]")
            until(lambda: page("text", sel="[data-new-bot-agent]") == LABELS["bots.new.chatDefault"], "Chat default once Orca's agents are read")
            assert page("value", sel="[data-new-bot-name]") == ""
            assert page("attr", sel="[data-new-bot-purpose]", name="placeholder") == LABELS["bots.new.purposePlaceholder"]
            assert page("text", sel="[data-new-bot-host]").startswith("Local "), "the host is named as Orca names it"
            page("shot", name="fire-2-empty.png")
        check("step 1: + › New bot opens New bot on its defaults", step_menu)

        def step_check():
            page("click", sel="[data-new-bot-create]")
            page("wait", sel="[data-new-bot-name][aria-invalid=true]")
            assert LABELS["bots.new.validation.addName"] in page("text", sel="[data-new-bot]")
            assert "Atlas" not in bots()
            page("shot", name="fire-3-add-a-name.png")
        check("step 2: Create with no name says Add a name and makes nothing", step_check)

        def step_picture():
            page("fill", sel="[data-new-bot-name]", value="Atlas", blur=False)
            page("fill", sel="[data-new-bot-purpose]", value="Triage new bugs and post a daily summary.", blur=False)
            page("click", sel="[data-new-bot-picture]")
            page("click", sel="[data-new-bot-mascot-step='1']")
            answers["mascot"] = page("attr", sel="[data-new-bot-mascot]", name="data-new-bot-mascot")
            page("click", sel="[data-new-bot-color='#c9b8e8']")
            page("click", sel="[data-new-bot-outfits]")
            page("click", sel="[data-new-bot-outfit=tie]")
            page("shot", name="fire-4-picture.png")
            page("click", sel="[data-new-bot-picture]")
            page("gone", sel="[data-new-bot-picker]")
        check("step 3: name, identity, and the picture's mascot, color and outfit", step_picture)

        def step_agent():
            page("click", sel="[data-new-bot-agent]")
            menu = "[data-new-bot-agent-menu]"
            page("wait", sel=f"{menu} .fm-model-item", timeout=60_000)
            models = page("eval", js=f"[...document.querySelectorAll('{menu} .fm-model-item')].map(n => n.title)")
            answers["model"] = models[1] if len(models) > 1 else models[0]
            page("click", sel=f"{menu} .fm-model-item[title='{answers['model']}']")

            def choose(title, wanted):
                """The value picked in one of the model's selects on its row, or None where the model has no such select."""
                return page("eval", js=f"""(() => {{
                  const select = document.querySelector("{menu} select[aria-label='{title}']");
                  if (!select) return null;
                  const values = [...select.options].map(option => option.value);
                  const value = values.includes('{wanted}') ? '{wanted}' : values.find(Boolean);
                  Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(select, value);
                  select.dispatchEvent(new Event('change', {{ bubbles: true }}));
                  return value;
                }})()""")
            answers["effort"] = choose("Effort", "high")
            answers["fast"] = choose("Speed", "true") == "true"
            page("click", sel="[data-new-bot-permission]")
            page("click", sel="[data-new-bot-permission-choice=auto]")
            page("shot", name="fire-5-agent.png")
            page("click", sel="[data-new-bot-agent]")
            page("gone", sel="[data-new-bot-agent-menu]")
            assert " · " in page("text", sel="[data-new-bot-agent]"), "the field names the agent and its model"
        check("step 4: the agent's model, effort, Fast and permission", step_agent)

        def step_project():
            page("click", sel="[data-new-bot-project]")
            page("wait", sel="[data-new-bot-project-menu]")
            assert LABELS["bots.new.projectStandalone"] in page("text", sel="[data-new-bot-project-menu]")
            choices = page("eval", js="[...document.querySelectorAll('[data-new-bot-project-choice]')].map(n => n.dataset.newBotProjectChoice).filter(Boolean)")
            assert choices, "the scratch Orca's project is offered"
            answers["project"] = choices[0]
            page("shot", name="fire-6-project.png")
            page("click", sel=f"[data-new-bot-project-choice='{answers['project']}']")
            page("wait", sel=f"[data-new-bot-project-chip='{answers['project']}']")
            page("shot", name="fire-7-filled.png")
        check("step 5: Link to a project", step_project)

        def step_guard():
            before = set(bots())
            status, listed = http("POST", "/api/surface", {"operation": "invoke", "action": "controls.find",
                                                           "arguments": {"selector": "[data-new-bot-create]"}})
            handle = (((listed or {}).get("result") or {}).get("controls") or [{}])[0].get("handle")
            if handle:
                http("POST", "/api/surface", {"operation": "invoke", "action": "controls.activate", "arguments": {"handle": handle}})
            status, called = http("POST", "/api/bots", {"method": "bots.create", "params": {"name": "Atlas agent"}},
                                  headers={"authorization": "Bearer an-agent"})
            assert status == 403, f"an agent's call was not refused ({status} {called})"
            status, invoked = http("POST", "/api/surface", {"operation": "invoke", "action": "bots.change",
                                                             "arguments": {"botId": None, "method": "bots.create", "params": {"name": "Atlas agent"}}})
            assert not (invoked or {}).get("ok"), f"the relay ran bots.change for an agent ({invoked})"
            time.sleep(2)
            assert set(bots()) == before, "an agent made a bot"
        check("guard: an agent's press, call or command makes no bot", step_guard)

        def step_create():
            page("click", sel="[data-new-bot-create]")
            made = until(lambda: bots().get("Atlas"), "Orca lists the bot Fire made", 60)
            page("gone", sel="[data-new-bot]")
            page("wait", sel=f"[data-bot-id='{made['id']}']")
            answers["fire"] = made
            time.sleep(2)
            page("shot", name="fire-8-created.png")
        check("step 6: Create makes the bot and opens it", step_create)

        def step_same():
            fire = answers["fire"]
            launch = {"model": answers["model"],
                      **({"options": {**({"effort": answers["effort"]} if answers["effort"] else {}),
                                      **({"fastMode": "true"} if answers["fast"] else {})}}
                         if answers["effort"] or answers["fast"] else {})}
            # NewBotDialog.handleSubmit for the same answers: proposalCreateParams({name, purpose}, agent) (name, agent,
            # seed), then the agent's setup, the picture's fields and the project.
            params = {"name": "Atlas Orca", "agent": fire["agent"], "seed": {"purpose": "Triage new bugs and post a daily summary."},
                      "launch": launch, "permissionMode": "auto", "avatar": f"mascot:{answers['mascot']}",
                      "avatarColor": "#c9b8e8", "avatarOutfit": "tie", "projectId": answers["project"]}
            status, answer = http("POST", "/api/bots", {"method": "bots.create", "params": params})
            assert status == 200 and answer.get("ok"), f"Orca's own create: {status} {answer}"
            made = until(lambda: bots().get("Atlas Orca"), "Orca lists its own bot")
            # Then Orca's openCreatedBot opens its Home chat (openBotHomeTab: bots.chat.open), as Fire did for Atlas.
            status, answer = http("POST", f"/api/bots/{made['id']}/settings", {"method": "bots.chat.open", "params": {}})
            assert status == 200 and answer.get("ok"), f"Orca's Home chat: {status} {answer}"
            orcas = until(lambda: (lambda b: b if b.get("chatAgent") else None)(bots().get("Atlas Orca", {})), "Orca opened its bot's Home")
            differ = sorted(key for key in set(fire) | set(orcas) if key not in OWN and fire.get(key) != orcas.get(key))
            print("fire's bot:", json.dumps({k: v for k, v in fire.items() if k not in OWN}, sort_keys=True))
            print("orca's bot:", json.dumps({k: v for k, v in orcas.items() if k not in OWN}, sort_keys=True))
            assert not differ, "they differ in " + ", ".join(f"{k}: fire {fire.get(k)!r} orca {orcas.get(k)!r}" for k in differ)
            assert fire["launch"] == launch and fire.get("permissionMode") == "auto" and fire.get("projectId") == answers["project"]
        check("step 7: Orca holds the bot as its own New bot makes it for the same answers", step_same)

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
    print(f"new bot: {len(results) - len(failed)} of {len(results)} passed; engine log {state / 'engine.log'}")
    return 1 if failed or not results else 0


if __name__ == "__main__" and len(sys.argv) > 2 and sys.argv[1] == "inside":
    sys.exit(main(Path(sys.argv[2])))
