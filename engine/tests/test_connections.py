"""The connection library: Codex and Claude Code ship with Fire, found if
present, connected in one click, their bridges run from engine/connections/ on the engine's own Python. A user's two
live connections move over without loss. No tokens: each shipped bridge runs against a fake app (tests/fake_apps/)."""

from __future__ import annotations

import asyncio
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
from pathlib import Path

import pytest

from fire_engine import connection_features
from fire_engine.connections import AVAILABLE, LIBRARY_DIR, SHIPPED, Library, Shipped
from fire_engine.homes.supervisor import Homes

FAKES = Path(__file__).resolve().parent / "fake_apps"
# The maintainers' own names and the traces of their machines, kept in a private file (tools/check-generic.mjs reads it
# too); without it, only the generic traces are looked for.
_PRIVATE = Path(__file__).resolve().parents[2] / "tools" / "generic.private.json"
_PRIVATE_WORDS = json.loads(_PRIVATE.read_text()).get("words", []) if _PRIVATE.is_file() else []
PERSONAL = re.compile("|".join([r"/Users/", r"\.nvm/versions", r"gpt-\d", *_PRIVATE_WORDS]))


@pytest.fixture
def root(monkeypatch):
    # A short folder: a bridge's unix socket path must stay under 104 bytes.
    path = Path(tempfile.mkdtemp(prefix="me-", dir="/tmp"))
    os.chmod(path, 0o700)
    codex = path / ".codex"
    codex.mkdir()
    # The bridge and its fake app inherit only these test settings. A test can
    # still give its recipe a different scratch Orca profile to exercise precedence.
    monkeypatch.setenv("CODEX_HOME", str(codex))
    monkeypatch.setenv("FIRE_ORCA_RUNTIME", str(_scratch_orca(path / "orca-own", {"agentPermissionDefault": "own"})))
    yield path
    shutil.rmtree(path, ignore_errors=True)


def _program(root: Path, name: str, fake: str) -> str:
    """A fake app's program, as the bridge runs it: an executable file."""
    path = root / "bin" / name
    path.parent.mkdir(exist_ok=True)
    path.write_text(f"#!{sys.executable}\nimport runpy, sys\nsys.argv[0] = {str(FAKES / fake)!r}\n"
                    f"runpy.run_path({str(FAKES / fake)!r}, run_name='__main__')\n")
    path.chmod(0o700)
    return str(path)


def _shipped(home_id: str, program: str | None, *, here: bool = True) -> dict[str, Shipped]:
    real = SHIPPED[home_id]
    return {home_id: Shipped(real.id, real.name, real.agent, real.program_env, lambda: program, lambda: here,
                             real.missing)}


async def _until(predicate, timeout_s: float, what: str):
    deadline = time.monotonic() + timeout_s
    while time.monotonic() < deadline:
        value = predicate()
        if value:
            return value
        await asyncio.sleep(0.2)
    raise AssertionError(f"timed out waiting for {what}")


def _log(path: Path) -> list[dict]:
    return [json.loads(line) for line in path.read_text().splitlines()] if path.exists() else []


def _chats(homes: Homes, home_id: str) -> list[str]:
    tree = homes.tree(home_id) or {"projects": []}
    return [c["sessionId"] for p in tree["projects"] for w in p["workspaces"] for c in w["chats"]]


async def _new_chat(homes: Homes, home_id: str, folder: Path | None = None, agent: str | None = None) -> str:
    """New chat, as Fire's button starts it: in the place the tree names for an app with no chat yet, unless told where."""
    from fire_engine.homes.layers import Layers

    layers = Layers(homes)
    place = f"{home_id}~{folder}" if folder else homes.tree(home_id)["start"]["worktreeId"]
    agent = agent or (await layers.agents(place))[0]
    models = (await layers.models(place, agent))["models"]
    assert models and models[0]["efforts"], "New chat offers the models and their efforts before any chat is open"
    started = await layers.start(place, agent, model=None, effort=None)
    assert started["ok"] and started["sessionId"] in _chats(homes, home_id), "the new chat is in the list"
    return started["sessionId"]


def _with_env(root: Path, home_id: str, **env: str) -> None:
    """The test's own additions to the recipe the library wrote (a home folder of its own, the fake's log)."""
    path = root / "homes" / f"{home_id}.json"
    entry = json.loads(path.read_text())
    entry["recipe"]["env"].update(env)
    path.write_text(json.dumps(entry))


# ── found if present, one click ────────────────────────────────────────────────────────────────────────────────


def test_an_app_on_this_mac_is_offered_and_connects_in_one_click(root):
    library = Library(root, shipped=_shipped("codex", "/fake/codex"), python="/fake/python")
    assert library.rows() == [{"id": "codex", "name": "Codex", "agent": "codex", "state": "available",
                               "reason": AVAILABLE, "switchedOn": [], "notOffered": {}, "setupChat": False,
                               "builtIn": True}]
    status, body = library.connect("codex")
    assert (status, body) == (200, {"ok": True, "id": "codex", "name": "Codex"})
    entry_file = root / "homes" / "codex.json"
    assert entry_file.stat().st_mode & 0o077 == 0, "owner-only, so the watcher runs it"
    entry = json.loads(entry_file.read_text())
    assert entry == {"name": "Codex", "agent": "codex", "library": "codex", "recipe": {
        "command": ["/fake/python", str(LIBRARY_DIR / "codex" / "bridge.py")], "cwd": str(root / "state" / "codex"),
        "log": str(root / "logs" / "codex.log"), "env": {"PYTHONDONTWRITEBYTECODE": "1", "CODEX_CLI": "/fake/codex"}}}
    assert library.rows() == [], "connected: no longer offered"
    entry_file.unlink()  # Disconnect removes the entry, as for any app
    assert [r["id"] for r in library.rows()] == ["codex"], "and the + card offers it again"


def test_no_claude_cli_says_so_plainly(root):
    library = Library(root, shipped=_shipped("claude-code", None, here=True))  # the Claude app, no CLI
    (row,) = library.rows()
    assert row["state"] == "available" and "needs its command-line tool, claude" in row["reason"]
    status, body = library.connect("claude-code")
    assert status == 409 and body["error"] == SHIPPED["claude-code"].missing
    assert not (root / "homes" / "claude-code.json").exists()
    assert Library(root, shipped=_shipped("claude-code", None, here=False)).rows() == [], "not on this Mac: not offered"


def test_the_library_can_be_switched_off_for_tests(root, monkeypatch):
    monkeypatch.setenv("FIRE_LIBRARY", "off")
    assert Library(root).rows() == [] and "codex" not in Library(root)


# ── a user's two live connections move over ──────────────────────────────────────────────────────────────────────


def _legacy(root: Path, home_id: str, recipe: dict, **entry) -> Path:
    bridge = root / "bridges" / home_id
    bridge.mkdir(parents=True, exist_ok=True)
    (bridge / "bridge.py").write_text("# an agent's bridge\n")
    homes = root / "homes"
    homes.mkdir(mode=0o700, exist_ok=True)
    path = homes / f"{home_id}.json"
    path.write_text(json.dumps({"name": home_id, "recipe": recipe, **entry}))
    path.chmod(0o600)
    return bridge


def test_live_connections_move_over_without_loss(root):
    codex = root / "bridges" / "codex"
    _legacy(root, "codex", {"command": [str(codex / ".venv/bin/python"), str(codex / "bridge.py")], "cwd": str(codex),
                            "log": str(codex / "bridge.log"), "env": {"PYTHONDONTWRITEBYTECODE": "1"}},
            agent="codex", setup={"chat": "the-setup-chat"}, talk={"chat": "codex-talk"}, grants={"see": True})
    claude = _legacy(root, "claude-code", {"command": [str(root / "bridges/claude-code/.venv/bin/python"), "bridge.py"],
                                           "cwd": str(root / "bridges/claude-code"),
                                           "env": {"CLAUDE_CODE_CLI": "/bin/echo"}},
                     agent="claude", setup={"chat": "local_abc"}, talk={"chat": "talk"})
    (claude / "state").mkdir()
    (claude / "state" / "hosted.json").write_text('[{"sid": "talk", "cliSession": "ab10"}]')
    # the old Claude Code bridge, still running from its folder
    old = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(60)"], cwd=claude)
    (root / "homes" / "claude-code.live.json").write_text(json.dumps({"pid": old.pid, "url": "ws+unix:/x", "token": "t"}))
    _legacy(root, "hermes", {"command": ["python3", "bridge.py"], "cwd": str(root / "bridges" / "hermes")})
    library = Library(root, shipped={**_shipped("codex", "/fake/codex"), **_shipped("claude-code", "/fake/claude")},
                      python="/fake/python")
    try:
        moved = asyncio.run(library.move_over())
        assert moved == ["codex", "claude-code"]
        entry = json.loads((root / "homes" / "codex.json").read_text())
        assert entry["recipe"] == library.recipe("codex", "/fake/codex")
        assert (entry["setup"], entry["talk"], entry["grants"], entry["agent"]) == (
            {"chat": "the-setup-chat"}, {"chat": "codex-talk"}, {"see": True}, "codex"), "everything else kept"
        entry = json.loads((root / "homes" / "claude-code.json").read_text())
        assert entry["recipe"]["command"] == ["/fake/python", str(LIBRARY_DIR / "claude-code" / "bridge.py")]
        assert entry["recipe"]["env"]["CLAUDE_CODE_CLI"] == "/bin/echo", "the program it already used"
        assert (entry["setup"], entry["talk"]) == ({"chat": "local_abc"}, {"chat": "talk"})
        assert json.loads((root / "state" / "claude-code" / "hosted.json").read_text())[0]["cliSession"] == "ab10"
        assert old.wait(timeout=10) is not None, "the old bridge was stopped, so the shipped one starts"
        assert (claude / "state" / "hosted.json").exists() and (claude / "bridge.py").exists(), "its folder untouched"
        assert json.loads((root / "homes" / "hermes.json").read_text())["recipe"]["command"] == ["python3", "bridge.py"]
        assert asyncio.run(library.move_over()) == [], "once"
        # a shipped entry follows this install (its Python moved): the recipe is written again
        asyncio.run(Library(root, shipped=_shipped("codex", "/fake/codex"), python="/other/python").move_over())
        assert json.loads((root / "homes" / "codex.json").read_text())["recipe"]["command"][0] == "/other/python"
    finally:
        if old.poll() is None:
            old.kill()


# ── the shipped bridges, against fake apps (no tokens) ─────────────────────────────────────────────────────────


def test_the_shipped_codex_bridge_starts_against_a_fake_codex_and_answers(root):
    from fire_engine.homes.chat import HomesChat

    from fire_engine.homes.layers import Layers

    fake_log = root / "codex-calls.jsonl"
    (root / "workspaces-of-mine").mkdir()
    library = Library(root, shipped=_shipped("codex", _program(root, "codex", "fake_codex.py")))

    async def run():
        homes = Homes(root, root / "engine-state", tick_s=0.2)
        await homes.start()
        try:
            assert library.connect("codex")[0] == 200
            _with_env(root, "codex", FAKE_LOG=str(fake_log), HOME=str(root))
            await _until(lambda: homes.connected("codex"), 60, "Codex connected")
            row = {h["id"]: h for h in homes.listing()}["codex"]
            features = connection_features.load(LIBRARY_DIR / "codex" / "features.json")
            assert set(connection_features.offers(features)["capabilities"]) <= set(row["switchedOn"]), "what its bridge declares is on"
            assert "reveal" in row["notOffered"]
            await _until(lambda: "codex~thread-from-the-app" in _chats(homes, "codex"), 20, "the app's own chat")
            assert _chats(homes, "codex") == ["codex~thread-from-the-app"], "the person's own chats only"
            assert not any(m.get("method") == "thread/start" for m in _log(fake_log)), "connecting starts no thread"
            place = homes.tree("codex")["start"]["worktreeId"]
            model = (await Layers(homes).models(place, "codex"))["models"][0]
            assert model["efforts"] and model["defaultEffort"], "New chat offers the efforts before any chat is open"
            first = await _new_chat(homes, "codex", root / "workspaces-of-mine")
            options = await HomesChat(object(), homes).chat_options(first)
            assert [c["label"] for c in options["permission"]["choices"]] == [
                "Read only", "Ask for approval", "Approve for me", "Full access"], "Orca's chip, in Codex Desktop's words"
            assert [s["key"] for s in options["settings"]] == ["mode", "speed"], "and the rest Codex reports"
            assert options["permission"]["value"] == "ask", "what Codex itself applied (no Orca, no saved mode here)"
            receipt = await HomesChat(object(), homes).send(first, "hello there")
            assert receipt.ok, receipt.error
            await _until(lambda: any(m.get("method") == "turn/start" for m in _log(fake_log)), 20, "the turn")
            # A chat another app starts for a mission: it writes inside the mission's folders, nowhere else
            mission, attached = root / "store" / "a-mission", root / "attached"
            mission.mkdir(parents=True)
            attached.mkdir()
            client = homes.homes["codex"].link.client
            await client.request("createSession", {"channel": "ahp-session:/mission-chat",
                                                   "workingDirectories": [attached.as_uri()],
                                                   "x-saint-elmo/writableRoots": [mission.as_uri(), attached.as_uri()]})
            await client.request("createSession", {"channel": "ahp-session:/plain-chat",
                                                   "workingDirectories": [attached.as_uri()]})
        finally:
            await homes.close()

    asyncio.run(asyncio.wait_for(run(), 120))
    calls = _log(fake_log)
    starts = [m["params"] for m in calls if m.get("method") == "thread/start"]
    assert starts and all(p["model"] == "fake-big" for p in starts), "Codex's own default model, not a fixed name"
    assert all(not PERSONAL.search(p["developerInstructions"]) for p in starts), "no one's personal rules in the chats it starts"
    by_folder = {p["cwd"]: p for p in starts}
    first = by_folder[str((root / "workspaces-of-mine").resolve())]
    assert "sandbox" not in first and "approvalPolicy" not in first, "the user's own Codex settings decide"
    assert len(starts) == 3, "the three chats asked for, no other"
    mission_start, plain = [p for p in starts if p["cwd"] == str((root / "attached").resolve())]
    assert mission_start["sandbox"] == "workspace-write"
    assert mission_start["config"]["sandbox_workspace_write.writable_roots"] == [
        str((root / "store" / "a-mission").resolve()), str((root / "attached").resolve())], "its folders, nowhere else"
    assert "sandbox_workspace_write.exclude_slash_tmp" not in mission_start["config"], "Codex's own /tmp, writable"
    assert "sandbox" not in plain and "config" not in plain, "any other new chat: the user's own settings"
    turn = next(m["params"] for m in calls if m.get("method") == "turn/start")
    assert turn["input"][0]["text"] == "hello there" and turn["model"] == "fake-big"
    assert (root / "state" / "codex" / "hosted.json").exists(), "its state in the Fire folder"
    assert (root / "logs" / "codex.log").exists()


def test_the_codex_apps_own_chat_is_the_same_chat_here_and_continues(root):
    """An app's own chat is the same chat in Fire. A send resumes that very thread, runs the turn on it,
    then lets it go (Codex allows one writer at a time); when another program holds it, Codex's own words show."""
    from fire_engine.homes.chat import HomesChat

    fake_log = root / "codex-calls.jsonl"
    library = Library(root, shipped=_shipped("codex", _program(root, "codex", "fake_codex.py")))

    async def run():
        homes = Homes(root, root / "engine-state", tick_s=0.2)
        await homes.start()
        try:
            assert library.connect("codex")[0] == 200
            _with_env(root, "codex", FAKE_LOG=str(fake_log), HOME=str(root))
            await _until(lambda: homes.connected("codex"), 60, "Codex connected")
            await _until(lambda: "codex~thread-from-the-app" in _chats(homes, "codex"), 20, "the app's own chat")
            lane = HomesChat(object(), homes)
            receipt = await lane.send("codex~thread-from-the-app", "carry on")
            assert receipt.ok, receipt.error
            order = lambda: [m["method"] for m in _log(fake_log)
                             if m.get("method") in ("thread/resume", "turn/start", "thread/unsubscribe")
                             and (m.get("params") or {}).get("threadId") == "thread-from-the-app"]
            await _until(lambda: order()[-3:] == ["thread/resume", "turn/start", "thread/unsubscribe"], 20,
                         "the turn on that thread, then the thread let go")
        finally:
            await homes.close()

    asyncio.run(asyncio.wait_for(run(), 120))
    calls = [m for m in _log(fake_log) if m.get("method") in ("thread/resume", "turn/start", "thread/unsubscribe")
             and (m.get("params") or {}).get("threadId") == "thread-from-the-app"]
    assert [m["method"] for m in calls][-3:] == ["thread/resume", "turn/start", "thread/unsubscribe"]
    assert calls[-2]["params"]["input"][0]["text"] == "carry on", "into that same thread, no copy"


def test_a_codex_chat_held_by_another_program_says_so_in_codexs_words(root):
    from fire_engine.homes.chat import HomesChat

    library = Library(root, shipped=_shipped("codex", _program(root, "codex", "fake_codex.py")))

    async def run():
        homes = Homes(root, root / "engine-state", tick_s=0.2)
        await homes.start()
        try:
            assert library.connect("codex")[0] == 200
            _with_env(root, "codex", HOME=str(root), FAKE_CODEX_HELD="thread-from-the-app")
            await _until(lambda: homes.connected("codex"), 60, "Codex connected")
            await _until(lambda: "codex~thread-from-the-app" in _chats(homes, "codex"), 20, "the app's own chat")
            receipt = await HomesChat(object(), homes).send("codex~thread-from-the-app", "carry on")
            assert not receipt.ok and "active writer" in str(receipt.error), receipt
        finally:
            await homes.close()

    asyncio.run(asyncio.wait_for(run(), 120))


@pytest.mark.parametrize("model", ["fake-small", "from-my-own-provider"])  # Codex lists only its own
def test_codex_chats_start_on_the_users_own_codex_model_and_effort(root, model):
    """As Codex itself: the config's model and reasoning effort, not the model list's default or a fixed 'low'."""
    from fire_engine.homes.chat import HomesChat

    fake_log = root / "codex-calls.jsonl"
    library = Library(root, shipped=_shipped("codex", _program(root, "codex", "fake_codex.py")))

    async def run():
        homes = Homes(root, root / "engine-state", tick_s=0.2)
        await homes.start()
        try:
            assert library.connect("codex")[0] == 200
            _with_env(root, "codex", FAKE_LOG=str(fake_log), HOME=str(root),
                      FAKE_CODEX_CONFIG=json.dumps({"model": model, "model_reasoning_effort": "high"}))
            await _until(lambda: homes.connected("codex"), 60, "Codex connected")
            assert (await HomesChat(object(), homes).send(await _new_chat(homes, "codex", root), "hello")).ok
            await _until(lambda: any(m.get("method") == "turn/start" for m in _log(fake_log)), 20, "the turn")
        finally:
            await homes.close()

    asyncio.run(asyncio.wait_for(run(), 120))
    turn = next(m["params"] for m in _log(fake_log) if m.get("method") == "turn/start")
    assert (turn["model"], turn["effort"]) == (model, "high")


def test_claude_code_chats_start_on_the_users_own_permission_default(root):
    """As Claude Code itself: permissions.defaultMode from the user's settings, the project's overriding it; a mode
    the bridge leaves out (bypassPermissions) reads as default; the new-chat dialog's choice and the chat's own
    setting still decide."""
    from fire_engine.homes.chat import HomesChat

    (root / ".claude").mkdir()
    (root / ".claude" / "settings.json").write_text(json.dumps({"permissions": {"defaultMode": "acceptEdits"}}))
    project, wild = root / "project", root / "wild"
    (project / ".claude").mkdir(parents=True)
    (project / ".claude" / "settings.json").write_text(json.dumps({"permissions": {"defaultMode": "auto"}}))
    (project / ".claude" / "settings.local.json").write_text(json.dumps({"permissions": {"defaultMode": "plan"}}))
    (wild / ".claude").mkdir(parents=True)
    (wild / ".claude" / "settings.json").write_text(json.dumps({"permissions": {"defaultMode": "bypassPermissions"}}))
    library = Library(root, shipped=_shipped("claude-code", _program(root, "claude", "fake_claude.py")))

    async def run():
        homes = Homes(root, root / "engine-state", tick_s=0.2)
        await homes.start()
        try:
            assert library.connect("claude-code")[0] == 200
            _with_env(root, "claude-code", FAKE_LOG=str(root / "calls.jsonl"), HOME=str(root))
            home = await _until(lambda: homes.connected("claude-code"), 60, "Claude Code connected")
            client = home.link.client
            for sid, folder, config in [("in-project", project, None), ("in-wild", wild, None),
                                        ("own", root, None), ("chosen", project, {"permissions": "ask"})]:
                await client.request("createSession", {"channel": f"ahp-session:/{sid}",
                                                       "workingDirectories": [folder.as_uri()],
                                                       **({"config": config} if config else {})})
            await _until(lambda: "claude-code~chosen" in _chats(homes, "claude-code"), 20, "the new chats")
            lane = HomesChat(object(), homes)
            value = lambda chat: lane.chat_options(f"claude-code~{chat}")
            assert (await value("own"))["permission"]["value"] == "acceptEdits", "the user's own default"
            assert (await value("in-project"))["permission"]["value"] == "plan", "the project's local settings win"
            assert (await value("in-wild"))["permission"]["value"] == "default", "a mode this bridge leaves out"
            assert (await value("chosen"))["permission"]["value"] == "ask", "the new-chat dialog's choice"
        finally:
            await homes.close()

    asyncio.run(asyncio.wait_for(run(), 120))


def test_fire_closed_in_the_middle_of_claudes_answer_keeps_the_message_and_the_queue(root):
    from fire_engine.homes.chat import HomesChat

    library = Library(root, shipped=_shipped("claude-code", _program(root, "claude", "fake_claude.py")))
    chat = "claude-code~cut"

    homes_began = []

    async def fire(play, *, first=False):
        homes_began.append(time.time() * 1000)
        homes = Homes(root, root / "engine-state", tick_s=0.2)
        await homes.start()
        try:
            if first:
                assert library.connect("claude-code")[0] == 200
                _with_env(root, "claude-code", FAKE_LOG=str(root / "calls.jsonl"), HOME=str(root),
                          CLAUDE_CONFIG_DIR=str(root / ".claude"), FAKE_CLAUDE_TRANSCRIPTS="1")
            home = await _until(lambda: homes.connected("claude-code"), 60, "Claude Code connected")
            await play(homes, HomesChat(object(), homes), home.link.client)
        finally:
            await homes.close()

    async def page_with(chats, words):
        async with asyncio.timeout(20):
            while words not in json.dumps(page := await chats.history(chat, 0)):
                await asyncio.sleep(0.1)
        return page

    async def before(homes, chats, client):
        await client.request("createSession", {"channel": "ahp-session:/cut", "workingDirectories": [root.as_uri()]})
        await _until(lambda: chat in _chats(homes, "claude-code"), 20, "the new chat")
        assert (await chats.send(chat, "Count to ten")).ok
        await page_with(chats, "One, two, three")
        assert (await chats.send(chat, "next", queue=True)).queued

    async def after(homes, chats, _client):
        opened = homes_began[-1]
        await _until(lambda: chat in _chats(homes, "claude-code"), 20, "the chat again")
        page = await page_with(chats, "Count to ten")
        turns = [item["body"] for item in page["items"] if item["body"]["kind"] == "turn"]
        assert [(turn["state"], turn["outcome"]) for turn in turns] == [("interrupted", "cancellation")]
        assert len(page["queuedMessages"]) == 1 and page["queuePause"], "nothing goes by itself"
        row = next(row for p in homes.tree("claude-code")["projects"] for w in p["workspaces"] for row in w["chats"] if row["sessionId"] == chat)
        assert row["lastActiveAt"] < opened, "the list says when it was used, not when Fire opened"
        await chats.queued_message(chat, "resume", "")
        assert not (await page_with(chats, "ok: next"))["queuedMessages"]

    async def run():
        await fire(before, first=True)
        await fire(after)

    asyncio.run(asyncio.wait_for(run(), 120))


def test_a_claude_code_terminal_session_is_the_same_chat_here_followed_and_continued(root):
    """A terminal session is listed, followed live from Claude Code's transcript, and a send continues
    that very session (--resume); what the terminal writes after shows too, Fire's own lines once."""
    import re as _re
    from fire_engine.homes.chat import HomesChat

    session, folder = "0f6f2f43-55b4-4c4f-8a4b-6f0c5f1b9d22", root / "work"
    folder.mkdir()
    transcript = root / ".claude" / "projects" / _re.sub(r"[^A-Za-z0-9]", "-", str(folder)) / f"{session}.jsonl"
    transcript.parent.mkdir(parents=True)

    def line(kind, uid, text, entrypoint="cli"):
        message = ({"role": "user", "content": text} if kind == "user" else
                   {"role": "assistant", "content": [{"type": "text", "text": text}], "stop_reason": "end_turn"})
        return json.dumps({"type": kind, "uuid": uid, "timestamp": "2026-11-24T10:00:00Z", "entrypoint": entrypoint,
                           "cwd": str(folder), "sessionId": session, "message": message}) + "\n"

    transcript.write_text(line("user", "u1", "from the terminal") + line("assistant", "a1", "terminal reply")
                          + json.dumps({"type": "ai-title", "aiTitle": "A terminal chat", "sessionId": session}) + "\n")
    fake_log = root / "calls.jsonl"
    library = Library(root, shipped=_shipped("claude-code", _program(root, "claude", "fake_claude.py")))

    async def run():
        homes = Homes(root, root / "engine-state", tick_s=0.2)
        await homes.start()
        try:
            assert library.connect("claude-code")[0] == 200
            _with_env(root, "claude-code", FAKE_LOG=str(fake_log), HOME=str(root))
            home = await _until(lambda: homes.connected("claude-code"), 60, "Claude Code connected")
            chat = f"claude-code~{session}"
            await _until(lambda: chat in _chats(homes, "claude-code"), 20, "the terminal session listed")
            client = home.link.client
            state = await client.subscribe(f"ahp-chat:/{session}")
            assert state["interactivity"] == "full" and state["turns"][0]["message"]["text"] == "from the terminal"
            assert (await HomesChat(object(), homes).send(chat, "and from Fire")).ok
            await _until(lambda: any(m.get("type") == "user" and "and from Fire" in json.dumps(m) for m in _log(fake_log)),
                         20, "Fire's turn")
            # Fire's own line in the transcript (as Claude Code writes it) shows once; the terminal's next turn shows
            with transcript.open("a") as fh:
                fh.write(line("user", "u2", "and from Fire", entrypoint="sdk-py"))
                fh.write(line("user", "u3", "terminal again") + line("assistant", "a3", "again reply"))

            async def texts():
                return [t["message"]["text"] for t in (await client.subscribe(f"ahp-chat:/{session}"))["turns"]]
            async with asyncio.timeout(20):
                while "terminal again" not in await texts():
                    await asyncio.sleep(0.1)
            assert (await texts()).count("and from Fire") == 1
        finally:
            await homes.close()

    asyncio.run(asyncio.wait_for(run(), 120))
    argv = [m["argv"] for m in _log(fake_log) if "argv" in m and any(a.startswith("--resume=") for a in m["argv"])]
    assert argv and f"--resume={session}" in argv[-1], "that very session, no copy"


def test_the_shipped_claude_code_bridge_starts_against_a_fake_claude_and_answers(root):
    from fire_engine.homes.chat import HomesChat
    from fire_engine.homes.layers import Layers

    fake_log = root / "claude-calls.jsonl"
    library = Library(root, shipped=_shipped("claude-code", _program(root, "claude", "fake_claude.py")))

    async def run():
        homes = Homes(root, root / "engine-state", tick_s=0.2)
        await homes.start()
        try:
            assert library.connect("claude-code")[0] == 200
            _with_env(root, "claude-code", FAKE_LOG=str(fake_log), HOME=str(root),
                      CLAUDE_CONFIG_DIR=str(root / "profile"), CLAUDE_CODE_OAUTH_TOKEN="fixture",
                      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC="1", CLAUDE_CODE_SESSION_ID="parent")
            home = await _until(lambda: homes.connected("claude-code"), 60, "Claude Code connected")
            assert home.link.client.profile.get("userWritesOnly") is True
            row = {h["id"]: h for h in homes.listing()}["claude-code"]
            assert {"start", "steer", "questions", "files"} <= set(row["switchedOn"])
            chats = _chats(homes, "claude-code")
            assert chats == [], "connecting makes no chat"
            assert not [p for p in (root / "profile").rglob("*.jsonl")] and _hosted(root) == []
            place = homes.tree("claude-code")["start"]["worktreeId"]
            models = (await Layers(homes).models(place, "claude"))["models"]
            assert [m["id"] for m in models] == ["default", "haiku", "fake-opus"]
            assert models[0]["efforts"] and models[0]["defaultEffort"] == "default"
            first = await _new_chat(homes, "claude-code")
            options = await HomesChat(object(), homes).chat_options(first)
            assert [c["value"] for c in options["permission"]["choices"]] == ["ask", "default", "acceptEdits", "plan", "auto"]
            assert options["permission"]["editable"] is True and options["settings"] == []
            receipt = await HomesChat(object(), homes).send(first, "hello there")
            assert receipt.ok, receipt.error
            await _until(lambda: any(m.get("type") == "user" for m in _log(fake_log)), 20, "the turn")
            return first
        finally:
            await homes.close()

    first = asyncio.run(asyncio.wait_for(run(), 120))
    calls = _log(fake_log)
    started = [m for m in calls if "argv" in m]
    assert started, "Claude Code was started (once for its models, then for the new chat's turn)"
    argv = started[-1]["argv"]
    assert argv[:3] == ["--output-format", "stream-json", "--verbose"] and argv[-2:] == ["--input-format", "stream-json"]
    assert "--include-partial-messages" in argv and ["--permission-prompt-tool", "stdio"] == argv[
        argv.index("--permission-prompt-tool"):argv.index("--permission-prompt-tool") + 2]
    assert started[-1]["env"]["CLAUDE_CODE_ENTRYPOINT"] == "sdk-py", "its chats aren't listed as the Claude app's"
    assert started[-1]["env"]["CLAUDE_AGENT_SDK_VERSION"] == "0.2.185"
    assert "CLAUDECODE" not in {k for k, v in started[-1]["env"].items() if v}
    assert started[-1]["env"]["CLAUDE_CONFIG_DIR"] == str(root / "profile")
    assert started[-1]["env"]["hasOAuth"]
    assert started[-1]["env"]["CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC"] == "1"
    assert started[-1]["env"]["CLAUDE_CODE_SESSION_ID"] is None
    user = next(m for m in calls if m.get("type") == "user")
    assert "hello there" in json.dumps(user["message"])
    assert len(started) == 2 and not any(m.get("type") == "user" for m in calls[:calls.index(started[1])])
    assert [f"claude-code~{row['sid']}" for row in _hosted(root)] == [first], "its state in the Fire folder"


def _hosted(root: Path) -> list[dict]:
    return json.loads((root / "state" / "claude-code" / "hosted.json").read_text())


# ── the chats an earlier version made by itself ────────────────────────────────────────────────────────────────


def _earlier(root: Path, home_id: str, program: str, **env: str) -> Library:
    """An install an earlier version connected: its entry, and the state folder for the test to fill."""
    library = Library(root, shipped=_shipped(home_id, program))
    (root / "state" / home_id).mkdir(parents=True)
    assert library.connect(home_id)[0] == 200
    _with_env(root, home_id, FAKE_LOG=str(root / "calls.jsonl"), HOME=str(root), **env)
    return library


async def _opened(root: Path, home_id: str, then):
    homes = Homes(root, root / "engine-state", tick_s=0.2)
    await homes.start()
    try:
        await _until(lambda: homes.connected(home_id), 60, "connected")
        return await then(homes)
    finally:
        await homes.close()


TURN = {"id": "t1", "message": {"text": "Plan my week"}, "state": "complete",
        "responseParts": [{"kind": "markdown", "id": "p1", "content": "Sure."}]}


@pytest.mark.parametrize("proof", ["fire", "codex", "renamed", "closed"])
def test_a_used_talk_to_codex_chat_survives_the_update(root, proof):
    """Used: a message Fire kept, one only Codex knows of, a name of its own, or closed by the person."""
    from fire_engine.homes.chat import HomesChat

    _earlier(root, "codex", _program(root, "codex", "fake_codex.py"),
             FAKE_CODEX_PREVIEWS=json.dumps({"thread-talk": "Plan my week" if proof == "codex" else ""}))
    state = root / "state" / "codex"
    (state / "hosted.json").write_text(json.dumps({"codex-check": "thread-check", "codex-talk": "thread-talk"}))
    if proof == "fire":
        (state / "history-codex-talk.json").write_text(json.dumps({
            "resource": "ahp-chat:/codex-talk", "title": "Talk to Codex", "status": 1, "modifiedAt": "2026-12-01T10:00:00Z",
            "turns": [TURN]}))
    if proof in ("renamed", "closed"):
        (state / "chat-info.json").write_text(json.dumps({"codex-talk": {
            "title": "Weekly plan" if proof == "renamed" else "Talk to Codex", "folder": str(root), "archived": proof == "closed",
            "config": {"model": "fake-small", "effort": "low", "permissions": "ask", "mode": "default", "speed": "standard"}}}))

    async def then(homes):
        assert "codex~codex-talk" in _chats(homes, "codex") and "codex~codex-check" not in _chats(homes, "codex")
        if proof == "fire":
            client = homes.homes["codex"].link.client
            await client.subscribe("ahp-chat:/codex-talk")
            assert client.states["ahp-chat:/codex-talk"]["turns"][0]["message"]["text"] == "Plan my week"
        if proof != "closed":
            assert (await HomesChat(object(), homes).send("codex~codex-talk", "and more")).ok
            await _until(lambda: any(m.get("method") == "turn/start" for m in _log(root / "calls.jsonl")), 20, "the turn")

    for _ in range(2):  # the update, and the start after it
        asyncio.run(asyncio.wait_for(_opened(root, "codex", then), 120))
    calls = _log(root / "calls.jsonl")
    assert not any(m.get("method") in ("thread/start", "thread/archive", "thread/delete") for m in calls)
    assert all(m["params"]["threadId"] == "thread-talk" for m in calls if m.get("method") == "turn/start"), "the same thread"


def test_a_used_codex_chat_codex_no_longer_has_keeps_its_messages_and_asks_before_a_new_one(root):
    """Two chats, one whose thread Codex lost: it keeps its messages, says so once, and starts nothing by itself."""
    from fire_engine.homes.chat import HomesChat, page_of

    _earlier(root, "codex", _program(root, "codex", "fake_codex.py"), FAKE_CODEX_EMPTY="thread-lost")
    state = root / "state" / "codex"
    config = {"model": "fake-small", "effort": "low", "permissions": "ask", "mode": "default", "speed": "standard"}
    (state / "hosted.json").write_text(json.dumps({"week": "thread-lost", "other": "thread-other"}))
    (state / "chat-info.json").write_text(json.dumps({
        cid: {"title": cid, "folder": str(root), "archived": False, "config": config} for cid in ("week", "other")}))
    for cid in ("week", "other"):
        (state / f"history-{cid}.json").write_text(json.dumps({
            "resource": f"ahp-chat:/{cid}", "title": cid, "status": 1, "modifiedAt": "2026-12-01T10:00:00Z", "turns": [TURN]}))
    said = "Codex no longer has this conversation. Your messages stay here. To start a new one, send a message."

    def asked(method):
        return [m["params"] for m in _log(root / "calls.jsonl") if m.get("method") == method]

    async def week(homes):
        client = homes.homes["codex"].link.client
        await client.subscribe("ahp-chat:/week")
        return client, lambda: client.states["ahp-chat:/week"]

    async def only_says_so(homes):
        _, now = await week(homes)
        assert [t["message"]["text"] for t in now()["turns"]] == ["Plan my week", said], "the old messages, then one line"
        assert asked("thread/start") == [], "no new thread behind the old messages"
        assert (await HomesChat(object(), homes).send("codex~other", "hello")).ok
        await _until(lambda: asked("turn/start"), 20, "the other chat works")

    for _ in range(2):  # said once, however often Fire starts
        asyncio.run(asyncio.wait_for(_opened(root, "codex", only_says_so), 120))
    assert json.loads((state / "hosted.json").read_text())["week"] == "thread-lost"
    before = len(asked("turn/start"))

    async def chooses(homes):
        client, now = await week(homes)
        chat = HomesChat(object(), homes)

        async def choose(words, option):
            assert (await chat.send("codex~week", words)).ok
            card = lambda: next((i for i in page_of(now())["items"] if i["itemId"] in page_of(now())["actionablePromptIds"]), None)  # noqa: E731
            await _until(card, 20, "the choice")
            body = card()["body"]
            assert body["title"] == "Codex no longer has this conversation. Start a new one?"
            assert [o["label"] for o in body["options"]] == ["Start a new one", "Not now"]
            assert len(asked("turn/start")) == before, "nothing goes before the choice"
            active = now()["activeTurn"]
            call = next(p["toolCall"] for p in active["responseParts"] if p["kind"] == "toolCall")
            await client.dispatch("ahp-chat:/week", {"type": "chat/toolCallConfirmed", "turnId": active["id"],
                                                     "toolCallId": call["toolCallId"], "approved": option == "new",
                                                     "confirmed": "user-action", "selectedOptionId": option})
            await _until(lambda: not now().get("activeTurn"), 20, "the turn's end")

        await choose("not this", "no")
        assert asked("thread/start") == []
        assert now()["turns"][-1]["responseParts"][-1]["error"]["message"] == \
            "Codex no longer has this conversation. Your message was not sent."
        await choose("and Sunday", "new")
        assert len(asked("thread/start")) == 1 and asked("thread/start")[0]["model"] == "fake-small", "its own settings"
        assert asked("turn/start")[-1]["threadId"] != "thread-lost"
        assert asked("turn/start")[-1]["input"][0]["text"] == "and Sunday"
        assert now()["turns"][0]["message"]["text"] == "Plan my week"

    asyncio.run(asyncio.wait_for(_opened(root, "codex", chooses), 120))
    new = json.loads((state / "hosted.json").read_text())["week"]
    assert new != "thread-lost"

    async def goes_on(homes):
        assert (await HomesChat(object(), homes).send("codex~week", "more")).ok
        await _until(lambda: asked("turn/start")[-1]["input"][0]["text"] == "more", 20, "the turn")
        assert asked("turn/start")[-1]["threadId"] == new

    asyncio.run(asyncio.wait_for(_opened(root, "codex", goes_on), 120))
    assert len(asked("thread/start")) == 1


def test_a_codex_chat_codex_no_longer_has_still_closes_and_reopens(root):
    _earlier(root, "codex", _program(root, "codex", "fake_codex.py"), FAKE_CODEX_EMPTY="thread-lost")
    state = root / "state" / "codex"
    (state / "hosted.json").write_text(json.dumps({"week": "thread-lost"}))
    (state / "chat-info.json").write_text(json.dumps({"week": {"title": "week", "folder": str(root), "archived": False, "config": {
        "model": "fake-small", "effort": "low", "permissions": "ask", "mode": "default", "speed": "standard"}}}))
    (state / "history-week.json").write_text(json.dumps({
        "resource": "ahp-chat:/week", "title": "week", "status": 1, "modifiedAt": "2026-12-01T10:00:00Z", "turns": [TURN]}))

    async def closes(homes):
        await homes.homes["codex"].link.client.request("x-saint-elmo/close", {"channel": "ahp-session:/week"})

    async def reopens(homes):  # started while closed: the reopening is what finds it gone
        client = homes.homes["codex"].link.client
        await client.request("x-saint-elmo/reopen", {"channel": "ahp-session:/week"})
        await client.subscribe("ahp-chat:/week")
        turns = client.states["ahp-chat:/week"]["turns"]
        assert [t["id"] for t in turns] == ["t1", "lost-thread-lost"]

    asyncio.run(asyncio.wait_for(_opened(root, "codex", closes), 120))
    asyncio.run(asyncio.wait_for(_opened(root, "codex", reopens), 120))
    assert not any(m.get("method") == "thread/start" for m in _log(root / "calls.jsonl"))


@pytest.mark.parametrize("in_codex", ["listed", "no rollout"])
def test_an_unused_talk_to_codex_chat_is_no_longer_listed_and_stays_in_codex(root, in_codex):
    _earlier(root, "codex", _program(root, "codex", "fake_codex.py"), **(
        {"FAKE_CODEX_PREVIEWS": json.dumps({"thread-talk": ""})} if in_codex == "listed" else {"FAKE_CODEX_EMPTY": "thread-talk"}))
    (root / "state/codex/hosted.json").write_text(json.dumps({"codex-check": "thread-check", "codex-talk": "thread-talk"}))

    async def then(homes):
        await _until(lambda: _chats(homes, "codex"), 20, "the app's own chat")
        await asyncio.sleep(1)  # and after Codex's own list was read again
        assert _chats(homes, "codex") == ["codex~thread-from-the-app"]
        await _new_chat(homes, "codex", root)

    asyncio.run(asyncio.wait_for(_opened(root, "codex", then), 120))
    calls = _log(root / "calls.jsonl")
    assert not any(m.get("method") in ("thread/archive", "thread/delete", "turn/start") for m in calls), "nothing done to it in Codex"
    assert len([m for m in calls if m.get("method") == "thread/start"]) == 1, "the New chat alone"
    if in_codex == "listed":  # the person writes in it in Codex itself: it is theirs, and shows
        _with_env(root, "codex", FAKE_CODEX_PREVIEWS=json.dumps({"thread-talk": "Written in Codex"}))

        async def shown(homes):
            await _until(lambda: "codex~thread-talk" in _chats(homes, "codex"), 20, "the chat, used now")
        asyncio.run(asyncio.wait_for(_opened(root, "codex", shown), 120))


@pytest.mark.parametrize("proof", ["history", "transcript", "renamed", "closed", None])
def test_a_talk_to_claude_chat_stays_only_where_it_was_used(root, proof):
    _earlier(root, "claude-code", _program(root, "claude", "fake_claude.py"), CLAUDE_CONFIG_DIR=str(root / "profile"))
    session = "ab10bbda-0000-4000-8000-000000000001"
    (root / "state/claude-code/hosted.json").write_text(json.dumps([{
        "sid": "talk", "title": "Weekly plan" if proof == "renamed" else "Talk to Claude", "folder": str(root), "cliSession": session,
        "settings": {"model": "default", "effort": "default", "permissions": "default"},
        "hasHistory": proof == "history", "closed": proof == "closed"}]))
    kept = root / "profile" / "projects" / str(root.resolve()).replace("/", "-").replace("_", "-") / f"{session}.jsonl"
    if proof in ("history", "transcript"):
        kept.parent.mkdir(parents=True)
        kept.write_text(json.dumps({"type": "user", "uuid": "u1", "sessionId": session, "timestamp": "2026-12-01T10:00:00Z",
                                    "entrypoint": "sdk-py", "message": {"role": "user", "content": "Plan my week"}}) + "\n")

    new = []

    async def then(homes):
        assert ("claude-code~talk" in _chats(homes, "claude-code")) is (proof is not None)
        new.append((await _new_chat(homes, "claude-code", root)).partition("~")[2])

    asyncio.run(asyncio.wait_for(_opened(root, "claude-code", then), 120))
    assert [row["sid"] for row in _hosted(root)] == (["talk"] if proof else []) + new
    assert kept.exists() is (proof in ("history", "transcript"))


def _client_module():
    """claude_cli.py, imported from the shipped folder without writing bytecode there."""
    folder = str(LIBRARY_DIR / "claude-code")
    before, sys.dont_write_bytecode = sys.dont_write_bytecode, True
    sys.path.insert(0, folder)
    try:
        import claude_cli
    finally:
        sys.path.remove(folder)
        sys.dont_write_bytecode = before
    return claude_cli


def test_the_stream_json_client_speaks_claude_codes_protocol(root):
    cli = _client_module()
    fake_log = root / "client.jsonl"
    asked: list = []

    async def can_use_tool(name, tool_input, ctx):
        asked.append((name, tool_input, ctx.tool_use_id, [s.to_dict() for s in ctx.suggestions]))
        return cli.PermissionResultAllow(updated_permissions=ctx.suggestions)

    async def hook(input_data, tool_use_id, context):
        return {"hookSpecificOutput": {"hookEventName": "PreToolUse", "permissionDecision": "ask"}, "continue_": True}

    async def run():
        options = cli.ClaudeAgentOptions(
            cwd=str(root), cli_path=_program(root, "claude", "fake_claude.py"), model="haiku",
            permission_mode="default", session_id="s-1", include_partial_messages=True, can_use_tool=can_use_tool,
            hooks={"PreToolUse": [cli.HookMatcher(matcher="Bash", hooks=[hook])]}, setting_sources=[],
            effort="low", client_app="fire-test/1", env={"FAKE_LOG": str(fake_log)})
        client = cli.ClaudeSDKClient(options)
        await client.connect()
        info = await client.get_server_info()
        assert [m["value"] for m in info["models"]] == ["default", "haiku", "fake-opus"]
        messages = client.receive_messages()

        async def turn(text: str) -> list:
            async def one():
                yield {"type": "user", "message": {"role": "user", "content": text}, "parent_tool_use_id": None,
                       "uuid": "u-" + text}

            await client.query(one(), session_id="s-1")
            out = []
            async for message in messages:
                out.append(message)
                if isinstance(message, cli.ResultMessage):
                    return out
            return out

        got = await turn("hello")
        kinds = [type(m).__name__ for m in got]
        assert kinds[0] == "StreamEvent" and kinds[-2:] == ["AssistantMessage", "ResultMessage"]
        assert [b.text for b in got[-2].content if isinstance(b, cli.TextBlock)] == ["ok: hello"]
        result = got[-1]
        assert (result.is_error, result.user_message_uuids, result.model_usage["fake-opus"]["contextWindow"]) == (
            False, ["u-hello"], 200000)

        got = await turn("ask")
        said = [b.text for b in got[-2].content if isinstance(b, cli.TextBlock)][0]
        assert '"permissionDecision": "ask"' in said and '"continue": true' in said, "the hook's answer, CLI names"
        assert '"behavior": "allow"' in said and '"toolName": "Bash"' in said, "the permission, with its rules"
        assert asked == [("Bash", {"command": "ls"}, "tu-1", [
            {"type": "addRules", "destination": "session", "rules": [{"toolName": "Bash", "ruleContent": "ls"}],
             "behavior": "allow"}])]
        await client.set_model("fake-opus")
        await client.set_permission_mode("plan")
        await client.interrupt()
        await client.disconnect()

    asyncio.run(asyncio.wait_for(run(), 60))
    calls = _log(fake_log)
    argv = next(m["argv"] for m in calls if "argv" in m)
    assert "--system-prompt" not in argv, "Claude Code's own system prompt, as in Claude Code itself"
    assert argv == ["--output-format", "stream-json", "--verbose", "--model", "haiku",
                    "--permission-prompt-tool", "stdio", "--permission-mode", "default", "--session-id=s-1",
                    "--include-partial-messages", "--setting-sources=", "--effort", "low",
                    "--input-format", "stream-json"], "the SDK's command line for these options"
    env = next(m["env"] for m in calls if "env" in m)
    assert env["CLAUDE_AGENT_SDK_CLIENT_APP"] == "fire-test/1"
    controls = [m["request"]["subtype"] for m in calls if m.get("type") == "control_request"]
    assert controls == ["initialize", "set_model", "set_permission_mode", "interrupt"]
    initialize = next(m["request"] for m in calls if m.get("type") == "control_request")
    assert initialize["hooks"] == {"PreToolUse": [{"matcher": "Bash", "hookCallbackIds": ["hook_0"]}]}

    with pytest.raises(cli.CLIError, match="isn't on this computer"):
        cli.build_command(cli.ClaudeAgentOptions())


def test_claude_codes_extra_folders_go_on_its_command_line():
    # Fire's guides folder: the first chat reads it without a permission prompt (clean install).
    cli = _client_module()
    argv = cli.build_command(cli.ClaudeAgentOptions(cli_path="claude", add_dirs=["/data/connect", "/a b"]))
    assert argv[-4:] == ["--add-dir=/data/connect", "--add-dir=/a b", "--input-format", "stream-json"]
    assert "--add-dir" not in " ".join(cli.build_command(cli.ClaudeAgentOptions(cli_path="claude")))


# ── wired into the watcher: the "+" card, Disconnect, and the move at engine start ────────────────────────────


def test_the_plus_card_connects_a_shipped_app_and_disconnect_offers_it_again(root, monkeypatch):
    monkeypatch.setenv("HOME", str(root))
    library = Library(root, shipped=_shipped("codex", _program(root, "codex", "fake_codex.py")))

    async def run():
        homes = Homes(root, root / "engine-state", tick_s=0.2, library=library)
        await homes.start()
        try:
            rows = {h["id"]: h for h in homes.listing()}
            assert rows["codex"]["state"] == "available", "found on this Mac: on the + card"
            assert homes.connect("codex")[0] == 200, "one click"
            await _until(lambda: homes.connected("codex"), 60, "Codex connected")
            assert [h["state"] for h in homes.listing() if h["id"] == "codex"] == ["connected"], "one row"
            assert homes.disconnect("codex")[0] == 200
            assert [h["state"] for h in homes.listing() if h["id"] == "codex"] == ["available"], "offered again at once"
            await _until(lambda: "codex" not in homes.homes, 20, "Codex to leave")
            assert homes.connect("codex")[0] == 200
            await _until(lambda: homes.connected("codex"), 60, "Codex connected again")
        finally:
            await homes.close()

    asyncio.run(asyncio.wait_for(run(), 150))


def test_live_connections_move_over_at_engine_start_with_their_chats(root, monkeypatch):
    """A user's two, as they are on that machine: entries running agent-built bridges, their state where those bridges kept
    it, both chats used. At engine start the shipped bridges take over: the same Codex thread, the same Claude Code session."""
    from fire_engine.homes.chat import HomesChat

    fake_log = root / "calls.jsonl"
    monkeypatch.setenv("HOME", str(root))
    monkeypatch.setenv("FAKE_LOG", str(fake_log))
    codex, claude = _program(root, "codex", "fake_codex.py"), _program(root, "claude", "fake_claude.py")
    legacy = root / "bridges" / "codex"
    _legacy(root, "codex", {"command": [str(legacy / ".venv/bin/python"), str(legacy / "bridge.py")],
                            "cwd": str(legacy), "log": str(legacy / "bridge.log")},
            agent="codex", setup={"chat": "setup-thread"}, talk={"chat": "codex-talk"})
    (root / "state" / "codex").mkdir(parents=True)
    (root / "state" / "codex" / "hosted.json").write_text(json.dumps({"codex-check": "thread-check-1",
                                                                       "codex-talk": "thread-talk-1"}))
    (root / "state" / "codex" / "chat-info.json").write_text(json.dumps({"codex-talk": {
        "title": "Talk to Codex", "folder": str(root), "archived": False,
        "config": {"model": "fake-small", "effort": "low", "permissions": "untrusted", "mode": "default",
                   "speed": "standard"}}}))
    old = _legacy(root, "claude-code", {"command": [str(root / "bridges/claude-code/.venv/bin/python"), "bridge.py"],
                                        "cwd": str(root / "bridges" / "claude-code"),
                                        "env": {"CLAUDE_CODE_CLI": claude}}, agent="claude", talk={"chat": "talk"})
    (old / "state").mkdir()
    (old / "state" / "hosted.json").write_text(json.dumps([{
        "sid": "talk", "title": "Talk to Claude", "folder": str(root), "cliSession": "ab10bbda-0000-4000-8000-000000000001",
        "settings": {"model": "default", "effort": "default", "permissions": "default"}, "hasHistory": True}]))
    (root / "state" / "codex" / "history-codex-talk.json").write_text(json.dumps({
        "resource": "ahp-chat:/codex-talk", "title": "Talk to Codex", "status": 1, "modifiedAt": "2026-12-01T10:00:00Z", "turns": [TURN]}))
    library = Library(root, shipped={**_shipped("codex", codex), **_shipped("claude-code", claude)})

    async def run():
        homes = Homes(root, root / "engine-state", tick_s=0.2, library=library)
        await homes.start()
        try:
            await _until(lambda: homes.connected("codex") and homes.connected("claude-code"), 90, "both connected")
            assert "codex~codex-talk" in _chats(homes, "codex") and "claude-code~talk" in _chats(homes, "claude-code")
            receipt = await HomesChat(object(), homes).send("claude-code~talk", "hello")
            assert receipt.ok, receipt.error
            await _until(lambda: any(m.get("type") == "user" for m in _log(fake_log)), 20, "the turn")
        finally:
            await homes.close()

    asyncio.run(asyncio.wait_for(run(), 150))
    calls = _log(fake_log)
    resumed = {m["params"]["threadId"] for m in calls if m.get("method") == "thread/resume"}
    assert resumed == {"thread-talk-1"}, "the same Codex thread, resumed"
    talk = next(m["params"] for m in calls if m.get("method") == "thread/resume" and m["params"]["threadId"] == "thread-talk-1")
    assert talk["model"] == "fake-small", "on the model its own settings saved"
    assert not any(m.get("method") == "thread/start" for m in calls), "no new Codex chats in their place"
    argv = [m["argv"] for m in calls if "argv" in m]
    assert any("--session-id=ab10bbda-0000-4000-8000-000000000001" in a or
               "--resume=ab10bbda-0000-4000-8000-000000000001" in a for a in argv), "the same Claude Code session"
    for home_id in ("codex", "claude-code"):
        entry = json.loads((root / "homes" / f"{home_id}.json").read_text())
        assert entry["library"] == home_id and entry["recipe"]["command"][1] == str(LIBRARY_DIR / home_id / "bridge.py")
    assert json.loads((root / "homes" / "codex.json").read_text())["setup"] == {"chat": "setup-thread"}


# ── one list, answered by every connection ─────────────────────────────────────────────────────────────────────

CONTRACT = json.loads((LIBRARY_DIR.parents[1] / "packages" / "saint-elmo-contract" / "contract.json").read_text())
FEATURES = sorted(path.parent / "features.json" for path in LIBRARY_DIR.glob("*/bridge.py"))


def unanswered(path: Path) -> list[str]:
    """What is wrong with a connection's features.json: a name with no answer or one the contract doesn't have, an
    ``app-cant`` that doesn't say where and when it was seen, a gap with no reason."""
    raw = json.loads(path.read_text())
    wrong = [f"{name}: not a section" for name in raw if name not in (*connection_features.SECTIONS, "told", "apps", "messageBox", "notPlayed", "helperChats", "halfwayInFiles")]
    for app in (None, *(raw.get("apps") or {})):
        found = connection_features.load(path, app=app)
        for section in connection_features.SECTIONS:
            names, wanted = found[section], CONTRACT[section]
            wrong += [f"{name}: no answer" for name in wanted if name not in names]
            wrong += [f"{name}: not one of the contract's {section}" for name in names if name not in wanted]
            for name, (answer, said) in names.items():
                if answer == "app-cant":
                    said = said if isinstance(said, dict) else {}
                    wrong += [f"{name}: app-cant without its {part}" for part in ("reason", "interface", "version", "checked")
                              if not str(said.get(part) or "").strip()]
                    if not re.fullmatch(r"20\d\d-[01]\d-[0-3]\d", str(said.get("checked"))):
                        wrong.append(f"{name}: app-cant without a date")
                    if "not known" in str(said.get("reason")).lower():
                        wrong.append(f"{name}: not known is not-built, never app-cant")
                elif answer == "not-built" and not (isinstance(said, str) and said.strip()):
                    wrong.append(f"{name}: not-built without a reason")
        wrong += [f"{name}: told, but it is offered or no capability" for name in found["told"]
                  if found["capabilities"].get(name, ("yes",))[0] == "yes"]
    return wrong


@pytest.mark.parametrize("path", FEATURES, ids=lambda path: path.parent.name)
def test_every_connection_answers_every_behaviour(path):
    assert path.is_file(), "a connection says what it offers in its features.json"
    assert unanswered(path) == []


def test_a_blank_and_an_app_cant_without_its_proof_fail(tmp_path):
    good = json.loads((LIBRARY_DIR / "gemini-cli" / "features.json").read_text())
    path = tmp_path / "features.json"

    def wrong(change):
        changed = json.loads(json.dumps(good))
        change(changed)
        path.write_text(json.dumps(changed))
        return unanswered(path)

    assert wrong(lambda f: None) == []
    assert wrong(lambda f: f["behaviours"]["yes"].remove("order")) == ["order: no answer"]
    assert wrong(lambda f: f["capabilities"]["yes"].append("teleport")) == ["teleport: not one of the contract's capabilities"]
    for part in ("interface", "version", "checked"):
        assert f"steer: app-cant without its {part}" in wrong(lambda f: f["capabilities"]["app-cant"]["steer"].pop(part))
    assert wrong(lambda f: f["capabilities"]["app-cant"].update(steer="It can't.")), "a bare reason is no proof"
    assert wrong(lambda f: f["behaviours"]["not-built"].update(goal="")) == ["goal: not-built without a reason"]
    with pytest.raises(ValueError, match="two answers"):
        wrong(lambda f: f["capabilities"]["yes"].append("steer"))


def test_the_contract_names_each_behaviour_once():
    names = [name for section in connection_features.SECTIONS for name in CONTRACT[section]]
    assert len(names) == len(set(names))


def test_what_the_app_says_wins_over_the_file_and_a_difference_is_named():
    gemini = connection_features.load(LIBRARY_DIR / "gemini-cli" / "features.json")
    assert "steer" not in connection_features.offers(gemini, {"steer": False})["capabilities"]
    assert "steer" in connection_features.offers(gemini, {"steer": True})["capabilities"], "an app that got better"
    assert connection_features.mismatches(gemini, {"steer": True, "resume": True}) == [
        "steer: the app says it has it, and features.json says app-cant"]
    opencode = connection_features.load(LIBRARY_DIR / "opencode" / "features.json")
    assert "steer" not in connection_features.offers(opencode, {"steer": False})["capabilities"], "an older OpenCode"
    assert connection_features.mismatches(opencode, {"steer": False}) == [
        "steer: the app says it does not have it, and features.json says yes"]


def test_the_page_is_told_only_the_reasons_it_was_told_before():
    """A reason on the page greys a row or adds a line (offers.ts, ConnectCard.tsx): a new one is a choice, never a side effect."""
    told = {path.parent.name: list(connection_features.offers(connection_features.load(path))["notOffered"]) for path in FEATURES}
    assert {name: names for name, names in told.items() if names} == {
        "claude-code": ["items"], "codex": ["reveal"], "hermes": ["continue"],
        "nod": ["start", "steer", "queueEdit", "rename", "olderHistory"]}
    # The line under the message box is 14rem wide (native-chat.css, .fm-where-part): more words than this are cut.
    line = "Read-only here. " + connection_features.offers(connection_features.load(LIBRARY_DIR / "hermes" / "features.json"))["notOffered"]["continue"]
    assert line == "Read-only here. Hermes runs it elsewhere." and len(line) <= 42


# ── a clean install ────────────────────────────────────────────────────────────────────────────────────────────


def test_the_shipped_bridges_hold_nothing_of_one_mac():
    """Only what a clean install needs: no one's paths, ids, models or rules; no logs, state, locks or venvs."""
    files = [p for p in LIBRARY_DIR.rglob("*") if p.is_file() and "__pycache__" not in p.parts]
    names = sorted(str(p.relative_to(LIBRARY_DIR)) for p in files)
    assert names == [
        "acp/agents.json", "acp/bridge.py", "acp/features.json",
        "claude-code/MAPPING.md", "claude-code/bridge.py", "claude-code/claude_cli.py",
        "claude-code/claude_mcp.py", "claude-code/claude_sections.py", "claude-code/claude_settings.py", "claude-code/claude_usage.py", "claude-code/claude_world.py", "claude-code/features.json",
        "claude-code/file_changes.py", "claude-code/transcript.py",
        "codex/MAPPING.md", "codex/background.py", "codex/base.py", "codex/bridge.py", "codex/codex_usage.py", "codex/features.json",
        "codex/files.py", "codex/lifecycle.py", "codex/native.py", "codex/navigation.py", "codex/permissions.py",
        "codex/queue_control.py", "codex/rows.py", "codex/section_settings.py", "codex/world.py",
        "copilot/bridge.py", "copilot/copilot_settings.py", "copilot/diff.py", "copilot/features.json", "copilot/mcp.py", "copilot/sections.json", "copilot/timeline.py", "copilot/world.py",
        "gemini-cli/bridge.py", "gemini-cli/features.json", "gemini-cli/gemini_inventory.py", "gemini-cli/gemini_mcp.py", "gemini-cli/gemini_schema.mjs",
        "gemini-cli/gemini_schema.py", "gemini-cli/gemini_sections.py",
        "gemini-cli/gemini_settings.py", "gemini-cli/sections.json", "gemini-cli/store.py",
        "goose/bridge.py", "goose/features.json", "goose/pages.json", "goose/sections.json",
        "hermes/bridge.py", "hermes/capability_api.py", "hermes/catalogue.py", "hermes/cron_api.py", "hermes/desktop_api.py",
        "hermes/features.json", "hermes/gateway_client.py",
        "hermes/hermes_mcp.py", "hermes/hermes_schema.py", "hermes/hermes_settings.py", "hermes/hermes_usage.py", "hermes/kanban_api.py", "hermes/live_chats.py", "hermes/mcp_api.py", "hermes/native_python.py", "hermes/sections.json", "hermes/world.py",
        "nod/MAPPING.md", "nod/apps.py", "nod/bridge.py", "nod/channels.py", "nod/features.json", "nod/ideas.py", "nod/native.py",
        "nod/projection.py", "nod/rules.py", "nod/scheduled.py", "nod/sections.json", "nod/settings.py",
        "nod/timing.py", "nod/usage.py",
        "opencode/bridge.py", "opencode/chat_forms.py", "opencode/features.json", "opencode/mcp.py", "opencode/native.py",
        "opencode/preferences.py", "opencode/sections.json", "opencode/server_chats.py", "opencode/server_client.py",
        "opencode/world.py", "orca/inspect.cjs", "orca/mcp.py", "orca/mcp_inspection.cjs",
        "pi/bridge.py", "pi/features.json", "pi/mcp.py", "pi/pi_native.py", "pi/pi_rpc.py", "pi/pi_schema.py", "pi/pi_world.py", "pi/sections.json",
    ]
    personal = PERSONAL
    for path in files:
        text = path.read_text()
        assert not personal.search(text), f"{path.relative_to(LIBRARY_DIR)}: {personal.search(text).group(0)}"
    size = sum(p.stat().st_size for p in files)
    assert size < 1_400_000, f"{size} bytes"


@pytest.mark.parametrize("home_id", ["hermes", "cursor", "opencode"])
def test_acp_home_connects_lists_an_existing_chat_and_can_start_a_new_one(root, home_id):
    from fire_engine.connection_setup import ConnectionSetup
    from fire_engine.homes.chat import HomesChat

    assert home_id in SHIPPED
    library = Library(root, shipped=_shipped(home_id, _program(root, home_id, "fake_acp.py")))

    async def run():
        homes = Homes(root, root / "engine-state", tick_s=0.05, library=library)
        setup = ConnectionSetup(homes)
        await homes.start()
        try:
            row = next(row for row in await setup.listing() if row["id"] == home_id)
            assert row["action"] == "connect"
            assert (await setup.act(home_id, "connect"))[0] == 200
            home = await _until(lambda: homes.connected(home_id), 10, "ACP connected")
            client = home.link.client
            prior = next(row for row in home.link.sessions.values() if row["title"] == "Desktop chat")
            session = await client.subscribe(prior["resource"])
            prior_chat = session["defaultChat"]
            snapshot = await client.subscribe(prior_chat)
            assert snapshot["turns"][0]["responseParts"][0]["content"] == "Earlier answer"

            await client.request("createSession", {"channel": "ahp-session:/new-test", "workingDirectories": [root.as_uri()]})
            receipt = await HomesChat(object(), homes).send(f"{home_id}~new-test", "new question")
            assert receipt.ok, receipt.error
            async def snapshot_turn():
                state = await client.subscribe("ahp-chat:/new-test")
                return state.get("turns") or []
            async with asyncio.timeout(5):
                while not (turns := await snapshot_turn()):
                    await asyncio.sleep(0.05)
            assert turns[0]["responseParts"][0]["content"] == "Reply to new question"
            if home_id == "opencode":
                lane = HomesChat(object(), homes)
                assert (await lane.send("opencode~new-test", "ask permission")).ok
                async with asyncio.timeout(3):
                    while True:
                        state = await client.subscribe("ahp-chat:/new-test")
                        turn = state.get("activeTurn") or {}
                        if any((part.get("toolCall") or {}).get("status") == "pending-confirmation"
                               for part in turn.get("responseParts", [])):
                            break
                        await asyncio.sleep(0.05)
                assert len(state["turns"]) == 1
                queued = await lane.send("opencode~new-test", "queued question", queue=True)
                assert queued.ok and queued.queued
                await lane.respond_approval("opencode~new-test", f"{turn['id']}:tool:approval", 0, "no")
                async with asyncio.timeout(3):
                    while len(turns := await snapshot_turn()) < 3:
                        await asyncio.sleep(0.05)
                assert turns[1]["responseParts"][-1]["content"] == "Reply to ask permission"
                assert turns[2]["responseParts"][-1]["content"] == "Reply to queued question"
            # the app's reasoning shows, as a Claude Code chat's does
            before = len(await snapshot_turn())
            assert (await HomesChat(object(), homes).send(f"{home_id}~new-test", "think first")).ok
            async with asyncio.timeout(5):
                while len(turns := await snapshot_turn()) <= before:
                    await asyncio.sleep(0.05)
            assert [(p["kind"], p["content"]) for p in turns[-1]["responseParts"]] == [
                ("reasoning", "Let me see. Done."), ("markdown", "Reply to think first")]
        finally:
            await setup.close()
            await homes.close()

    asyncio.run(asyncio.wait_for(run(), 20))


@pytest.mark.parametrize("opens_once", [False, True])
def test_an_acp_apps_threads_are_followed_new_ones_and_changes_made_in_the_app(root, opens_once):
    """The same chat, live in both places, also for an app that opens a thread only once (Copilot). ACP sends nothing for writes made in the app itself, so its
    thread list is read again: a thread made there later shows, and one it changed while open here loads again."""
    store = root / "store.json"
    store.write_text(json.dumps({"sessions": [{"sessionId": "mine", "title": "Mine", "cwd": str(root), "updatedAt": "1"}],
                                 "history": {"mine": [["first", "first answer"]]}}))
    bridges = root / "library"
    adapter = bridges / "opencode" / "bridge.py"
    adapter.parent.mkdir(parents=True)
    adapter.write_text(f"import runpy, sys\nsys.path.insert(0, {str(LIBRARY_DIR.parent)!r})\n"
                       f"sys.path.insert(0, {str(LIBRARY_DIR / 'opencode')!r})\n"
                       "from saint_elmo_kit import chat_list\nchat_list.EVERY_S = 0.1\n"
                       f"runpy.run_path({str(LIBRARY_DIR / 'opencode/bridge.py')!r}, run_name='__main__')\n")
    library = Library(root, shipped=_shipped("opencode", _program(root, "opencode", "fake_acp.py")), library_dir=bridges)

    async def run():
        from fire_engine.connection_setup import ConnectionSetup

        homes = Homes(root, root / "engine-state", tick_s=0.05, library=library)
        setup = ConnectionSetup(homes)
        await homes.start()
        try:
            assert (await setup.act("opencode", "connect"))[0] == 200
            _with_env(root, "opencode", FAKE_ACP_STORE=str(store), **({"FAKE_ACP_CLOSE": "1"} if opens_once else {}))
            home = await _until(lambda: homes.connected("opencode"), 10, "ACP connected")
            client = home.link.client
            row = await _until(lambda: next((r for r in home.link.sessions.values() if r["title"] == "Mine"), None),
                               10, "the app's thread")
            session = await client.subscribe(row["resource"])
            channel = session["defaultChat"]

            async def texts():
                return [t["message"]["text"] for t in (await client.subscribe(channel)).get("turns") or []]
            async with asyncio.timeout(5):
                while await texts() != ["first"]:
                    await asyncio.sleep(0.05)
            # the app itself: a new thread, and a turn written in "mine" from its own window
            store.write_text(json.dumps({
                "sessions": [{"sessionId": "mine", "title": "Mine", "cwd": str(root), "updatedAt": "2"},
                             {"sessionId": "later", "title": "Made later", "cwd": str(root), "updatedAt": "2"}],
                "history": {"mine": [["first", "first answer"], ["from the app", "its answer"]]}}))
            await _until(lambda: any(r["title"] == "Made later" for r in home.link.sessions.values()), 15,
                         "the thread made in the app later")
            async with asyncio.timeout(15):
                while await texts() != ["first", "from the app"]:
                    await asyncio.sleep(0.1)
        finally:
            await setup.close()
            await homes.close()

    asyncio.run(asyncio.wait_for(run(), 60))


def test_a_chat_an_app_marks_as_changed_when_it_is_only_opened_is_read_once(root, monkeypatch):
    """Goose moves a chat's "updatedAt" with every opening. Taken for another program's change, Fire's own reading made it read
    the chat again at every look at the list, for as long as it ran."""
    monkeypatch.setenv("FIRE_ACP_TRY", "goose")
    store, spoken = root / "store.json", "2026-12-01T10:00:00Z"
    store.write_text(json.dumps({"sessions": [{"sessionId": "mine", "title": "Mine", "cwd": str(root), "updatedAt": "1",
                                               "_meta": {"lastMessageAt": spoken}}], "history": {"mine": [["first", "first answer"]]}}))
    bridges = root / "library"
    adapter = bridges / "goose" / "bridge.py"
    adapter.parent.mkdir(parents=True)
    adapter.write_text(f"import runpy, sys\nsys.path.insert(0, {str(LIBRARY_DIR.parent)!r})\n"
                       "from saint_elmo_kit import chat_list\nchat_list.EVERY_S = 0.1\n"
                       f"runpy.run_path({str(LIBRARY_DIR / 'goose/bridge.py')!r}, run_name='__main__')\n")
    library = Library(root, shipped=_shipped("goose", _program(root, "goose", "fake_acp.py")), library_dir=bridges)

    async def run():
        homes = Homes(root, root / "engine-state", tick_s=0.05, library=library)
        await homes.start()
        try:
            assert library.connect("goose")[0] == 200
            _with_env(root, "goose", FAKE_ACP_STORE=str(store), FAKE_ACP_TOUCHES="1")
            home = await _until(lambda: homes.connected("goose"), 30, "goose connected")
            row = await _until(lambda: next((r for r in home.link.sessions.values() if r["title"] == "Mine"), None), 10, "the app's thread")
            assert row["modifiedAt"] == spoken, "the time of its last message, not of its last opening"
            session = await home.link.client.subscribe(row["resource"])
            assert (await home.link.client.subscribe(session["defaultChat"]))["turns"]
            await asyncio.sleep(1.5)  # many looks at the list
            assert json.loads(store.read_text())["sessions"][0]["updatedAt"] == "11", "opened once, by the user"
        finally:
            await homes.close()

    asyncio.run(asyncio.wait_for(run(), 60))


def test_library_preserves_custom_hermes_gateway_recipe(root):
    assert "hermes" in SHIPPED
    library = Library(root)
    bridge = root / "bridges/hermes/bridge.py"
    entry = {"name": "My Hermes", "setup": {"chat": "desktop-chat"},
             "recipe": {"command": [sys.executable, str(bridge)]}}
    library._write("hermes", entry)
    assert asyncio.run(library.move_over()) == []
    assert library._entry("hermes") == entry


@pytest.mark.parametrize("system,relative", [
    ("darwin", "Contents/Resources/opencode-cli"),
    ("win32", "resources/opencode-cli.exe"),
    ("linux", "resources/opencode-cli"),
])
def test_opencode_desktop_sidecar_is_a_built_in_offer(root, monkeypatch, system, relative):
    from fire_engine import connections
    from fire_engine.connection_setup import ConnectionSetup

    bundle = root / "OpenCode"
    sidecar = bundle / relative
    sidecar.parent.mkdir(parents=True)
    sidecar.touch(mode=0o700)
    monkeypatch.setattr(connections.sys, "platform", system)
    monkeypatch.setattr(connections, "_which", lambda name: None)
    monkeypatch.setattr(connections.desktop, "registered_app", lambda name: bundle if name == "opencode" else None)
    library = Library(root, shipped={"opencode": SHIPPED["opencode"]})
    homes = Homes(root, root / "state", library=library)
    row, = [row for row in asyncio.run(ConnectionSetup(homes).listing()) if row["id"] == "opencode"]
    assert row["action"] == "connect"
    assert connections.find_opencode() == str(sidecar)


def test_cursor_editor_only_installs_after_its_button_and_resumes(root, monkeypatch):
    from fire_engine import connection_setup

    cli = None
    installed = []

    async def install(key):
        nonlocal cli
        assert key == "cursor"
        installed.append(key)
        cli = _program(root, "cursor-agent", "fake_acp.py")

    monkeypatch.setattr(connection_setup, "vendor_install", install)
    library = Library(root, shipped=_shipped("cursor", None))
    app = SHIPPED["cursor"]
    library.shipped["cursor"] = Shipped(app.id, app.name, app.agent, app.program_env, lambda: cli, lambda: True, app.missing)
    setup = connection_setup.ConnectionSetup(Homes(root, root / "engine-state", library=library))

    async def run():
        row = next(row for row in await setup.listing() if row["id"] == "cursor")
        assert row["action"] == "install"
        assert (await setup.connect("cursor"))[0] == 200
        assert not installed
        assert (await setup.act("cursor", "install"))[0] == 200
        await setup.jobs["cursor"]
        assert installed == ["cursor"]
        await setup.resume("cursor")
        assert library._entry("cursor")["recipe"]["env"]["CURSOR_CLI"] == cli

    asyncio.run(asyncio.wait_for(run(), 8))


def test_unconfigured_hermes_advertises_setup_without_registering_home(root, monkeypatch):
    from fire_engine.connection_setup import ConnectionSetup

    monkeypatch.setenv("FAKE_ACP_HERMES_SETUP", "1")
    library = Library(root, shipped=_shipped("hermes", _program(root, "hermes", "fake_acp.py")))
    setup = ConnectionSetup(Homes(root, root / "engine-state", library=library))

    async def run():
        assert (await setup.act("hermes", "connect"))[0] == 200
        row = next(row for row in await setup.listing() if row["id"] == "hermes")
        assert row["action"] == "sign-in"
        assert not library._entry("hermes")

    asyncio.run(asyncio.wait_for(run(), 8))


def test_missing_hermes_acp_can_be_enabled_by_its_own_button(root, monkeypatch):
    from fire_engine import connection_setup

    monkeypatch.setenv("FAKE_ACP_HERMES_MISSING", "1")
    calls = []

    async def vendor(*args, **kwargs):
        calls.append(list(args[1:]))
        monkeypatch.delenv("FAKE_ACP_HERMES_MISSING")
        return 0, "", ""

    monkeypatch.setattr(connection_setup, "command", vendor)
    library = Library(root, shipped=_shipped("hermes", _program(root, "hermes", "fake_acp.py")))
    setup = connection_setup.ConnectionSetup(Homes(root, root / "engine-state", library=library))

    async def run():
        assert (await setup.act("hermes", "connect"))[0] == 200
        row = next(row for row in await setup.listing() if row["id"] == "hermes")
        assert row["action"] == "enable-hermes-acp"
        assert calls == []
        assert (await setup.act("hermes", "enable-hermes-acp"))[0] == 200
        await setup.jobs["hermes"]
        assert calls == [["pm", "install", "--extra", "acp"]]
        assert library._entry("hermes")["library"] == "hermes"

    asyncio.run(asyncio.wait_for(run(), 8))


def test_a_codex_mission_chat_keeps_its_folders_after_a_restart_and_takes_attachments(root):
    """A mission chat's writable roots reach Codex beside Fire's window tools (both
    are ``config`` overrides; the window's once replaced the roots), at the start and at every resume after the bridge
    restarts. Its composer offers attachments: the bridge's own store, then each file named to Codex as its app does,
    an image also as localImage."""
    import base64
    from fire_engine.homes.chat import HomesChat
    from fire_engine.homes.layers import Layers

    fake_log = root / "codex-calls.jsonl"
    library = Library(root, shipped=_shipped("codex", _program(root, "codex", "fake_codex.py")))
    mission, room = root / "store" / "a-mission", root / "room"
    mission.mkdir(parents=True)
    room.mkdir()
    png = base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==")
    stored = {}
    resolved = lambda path: str(Path(path).resolve())

    async def connected():
        homes = Homes(root, root / "engine-state", tick_s=0.2)
        await homes.start()
        await _until(lambda: homes.connected("codex"), 60, "Codex connected")
        return homes

    async def upload(layers, name, data):
        start = await layers.upload("Start", "codex~mission-chat", {"name": name, "byteLength": len(data)})
        await layers.upload("Append", "codex~mission-chat", {"uploadId": start["uploadId"], "offset": 0,
                                                             "contentBase64": base64.b64encode(data).decode()})
        return await layers.upload("Commit", "codex~mission-chat", {"uploadId": start["uploadId"]})

    async def run():
        homes = Homes(root, root / "engine-state", tick_s=0.2)
        await homes.start()
        try:
            assert library.connect("codex")[0] == 200
            _with_env(root, "codex", FAKE_LOG=str(fake_log), HOME=str(root), FIRE_SURFACE_URL="http://127.0.0.1:9")
            await _until(lambda: homes.connected("codex"), 60, "Codex connected")
            assert "attachmentUpload" in {h["id"]: h for h in homes.listing()}["codex"]["switchedOn"], "the composer's +"
            await homes.homes["codex"].link.client.request("createSession", {
                "channel": "ahp-session:/mission-chat", "workingDirectories": [room.as_uri()],
                "x-saint-elmo/writableRoots": [mission.as_uri()]})
            await _until(lambda: "codex~mission-chat" in _chats(homes, "codex"), 20, "the mission chat")
            layers = Layers(homes)
            image = await upload(layers, "dot.png", png)
            notes = await upload(layers, "notes.txt", b"hello notes")
            stored.update(image=resolved(image["path"]), notes=resolved(notes["path"]))
            lane = HomesChat(object(), homes)
            lane.layers = layers
            receipt = await lane.send("codex~mission-chat", "look at these", attachments=[
                {"path": image["path"], "name": "dot.png", "mimeType": "image/png"}, {"path": notes["path"], "name": "notes.txt"}])
            assert receipt.ok, receipt.error
            await _until(lambda: any(m.get("method") == "turn/start" for m in _log(fake_log)), 20, "the turn")
        finally:
            await homes.close()
        homes = await connected()  # the engine restarted: the bridge starts again and resumes the chat
        try:
            await _until(lambda: "codex~mission-chat" in _chats(homes, "codex"), 20, "the mission chat again")
        finally:
            await homes.close()

    asyncio.run(asyncio.wait_for(run(), 180))
    calls = _log(fake_log)
    roots = [str(room.resolve()), str(mission.resolve())]
    start = next(m["params"] for m in calls if m.get("method") == "thread/start" and m["params"]["cwd"] == str(room.resolve()))
    thread = None
    for params in [start] + [m["params"] for m in calls if m.get("method") == "thread/resume"
                             and m["params"].get("cwd") == str(room.resolve())]:
        assert params["sandbox"] == "workspace-write"
        assert params["config"]["sandbox_workspace_write.writable_roots"] == roots, "the mission's folders, kept"
        assert not any("exclude" in k for k in params["config"]), "/tmp and $TMPDIR as Codex has them"
        assert any(k.startswith("mcp_servers.") for k in params["config"]), "and Fire's window tools, both"
        thread = params.get("threadId", thread)
    assert thread, "the chat was resumed after the restart, with its folders"
    info = json.loads((root / "state" / "codex" / "chat-info.json").read_text())
    assert info["mission-chat"]["writable"] == roots
    turn = next(m["params"] for m in calls if m.get("method") == "turn/start")
    assert turn["input"][0]["text"] == "look at these"
    named = turn["input"][1]["text"]
    assert named.startswith("# Files mentioned by the user:") and f"## dot.png: {stored['image']}\nImage attachment: true" in named
    assert f"## notes.txt: {stored['notes']}" in named
    assert {"type": "localImage", "path": stored["image"]} in turn["input"], "the image itself, as Codex takes it"
    assert Path(stored["image"]).read_bytes() == png and str(root.resolve() / "attachments" / "codex") in stored["image"]


def _scratch_orca(folder: Path, settings: dict) -> Path:
    """A scratch Orca data folder (never the user's): profile index, the active profile's settings document."""
    import sqlite3
    (folder / "profiles" / "p1").mkdir(parents=True)
    (folder / "orca-profile-index.json").write_text(json.dumps({"activeProfileId": "p1"}))
    with sqlite3.connect(folder / "profiles" / "p1" / "profile-state.db") as conn:
        conn.execute("create table profile_state_documents (domain text primary key, payload text)")
        conn.execute("insert into profile_state_documents values ('settings', ?)", (json.dumps(settings),))
    return folder / "orca-runtime.json"


def test_codex_chats_start_from_the_users_own_permissions_and_missions_only_widen_them(root):
    """Orca's Full access for Codex is the default (no sandbox, approval never, no fixed reviewer); a mission
    chat keeps it (its folders add nothing); Fire's pin wins over Orca; the Permissions control changes the sandbox
    and the approvals together, Approve for me with Codex's own reviewer."""
    from fire_engine.homes.chat import HomesChat

    fake_log = root / "codex-calls.jsonl"
    library = Library(root, shipped=_shipped("codex", _program(root, "codex", "fake_codex.py")))
    runtime = _scratch_orca(root / "orca", {"agentPermissionDefault": "full-access"})
    mission, room = root / "store" / "m", root / "room"
    mission.mkdir(parents=True)
    room.mkdir()

    async def run():
        homes = Homes(root, root / "engine-state", tick_s=0.2)
        await homes.start()
        try:
            assert library.connect("codex")[0] == 200
            _with_env(root, "codex", FAKE_LOG=str(fake_log), HOME=str(root), FIRE_ORCA_RUNTIME=str(runtime))
            await _until(lambda: homes.connected("codex"), 60, "Codex connected")
            client = homes.homes["codex"].link.client
            await client.request("createSession", {"channel": "ahp-session:/full-mission", "workingDirectories": [room.as_uri()],
                                                   "x-saint-elmo/writableRoots": [mission.as_uri()]})
            await client.request("createSession", {"channel": "ahp-session:/pinned", "workingDirectories": [room.as_uri()],
                                                   "config": {"permissions": "ask"},
                                                   "x-saint-elmo/writableRoots": [mission.as_uri()]})
            await _until(lambda: "codex~full-mission" in _chats(homes, "codex"), 20, "the mission chat")
            lane = HomesChat(object(), homes)
            options = await lane.chat_options("codex~full-mission")
            assert options["permission"]["value"] == "full-access", "the chip shows the user's Full access"
            receipt = await lane.send("codex~full-mission", "go")
            assert receipt.ok, receipt.error
            await _until(lambda: any(m.get("method") == "turn/start" for m in _log(fake_log)), 20, "the turn")
            await lane.set_chat_option("codex~full-mission", "permissionMode", "auto")
            await _until(lambda: any(m.get("method") == "thread/settings/update" for m in _log(fake_log)), 20, "the change")
        finally:
            await homes.close()

    asyncio.run(asyncio.wait_for(run(), 120))
    calls = _log(fake_log)
    starts = {p["cwd"]: p for p in (m["params"] for m in calls if m.get("method") == "thread/start")}
    mission_starts = [m["params"] for m in calls if m.get("method") == "thread/start" and m["params"]["cwd"] == str(room.resolve())]
    full, pinned = mission_starts
    assert (full["sandbox"], full["approvalPolicy"]) == ("danger-full-access", "never"), "the mission narrows nothing"
    assert "sandbox_workspace_write.writable_roots" not in (full.get("config") or {})
    assert pinned["sandbox"] == "workspace-write", "Fire's pin (read only) first, widened by the mission's folders"
    assert pinned["config"]["sandbox_workspace_write.writable_roots"] == [str(room.resolve()), str(mission.resolve())]
    turn = next(m["params"] for m in calls if m.get("method") == "turn/start")
    assert (turn["approvalPolicy"], turn["approvalsReviewer"]) == ("never", "user")
    update = next(m["params"] for m in calls if m.get("method") == "thread/settings/update")
    assert (update["approvalPolicy"], update["approvalsReviewer"]) == ("on-request", "auto_review"), "Approve for me"
    assert update["sandboxPolicy"]["type"] == "workspaceWrite", "the sandbox changes with it"
    assert str(mission.resolve()) in update["sandboxPolicy"]["writableRoots"], "the mission's folders still added"


def test_an_app_taken_off_the_machine_says_so_and_asks_to_be_installed(root, monkeypatch):
    from fire_engine.connection_setup import ConnectionSetup

    monkeypatch.setenv("FIRE_ACP_TRY", "all")
    program = Path(_program(root, "copilot", "recorded_acp.py"))
    (root / "script.json").write_text(json.dumps({"initialize": {"protocolVersion": 1, "agentCapabilities": {}}, "launch": ["--acp"]}))

    async def run():
        library = Library(root, shipped=_shipped("copilot", str(program)))
        assert library.connect("copilot")[0] == 200
        program.unlink()
        homes = Homes(root, root / "engine-state", tick_s=0.05, library=Library(root, shipped=_shipped("copilot", None)))
        await homes.start()
        try:
            def said():
                row = next((row for row in ConnectionSetup(homes).rows(homes.listing()) if row["id"] == "copilot"), None)
                return row if row and row["state"] == "unreachable" else None
            row = await _until(said, 30, "Copilot missing")
            assert (row["action"], row["reason"]) == ("install", "GitHub Copilot isn’t on this computer. Install it to bring its chats back.")
        finally:
            await homes.close()

    asyncio.run(asyncio.wait_for(run(), 60))
