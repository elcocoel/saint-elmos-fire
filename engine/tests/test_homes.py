"""The homes (Fire contract, app-agnostic), Fire as a receiver: all of the
responsibility is on the agent on the other side, with no rules and no energy spent on checking. An entry plus a reachable bridge means the app is shown, with
whatever its bridge offers; nothing is checked, gated or refused; what a bridge sends back when something doesn't work
is shown plainly. On a generic test home: the Python skeleton's toy echo app. No real app is involved."""

from __future__ import annotations

import asyncio
import json
import logging
import os
import shutil
import signal
import socket
import stat
import subprocess
import sys
import tempfile
import time
from pathlib import Path

import pytest

from fire_engine.homes.connect import PACKAGE, ConnectFolder
from fire_engine.homes.supervisor import CORE_GRANTS, Homes, chat_id, offered, split_chat_id

REPO = Path(__file__).resolve().parents[2]
SKELETON = PACKAGE / "connect" / "examples" / "skeleton-py"
NODE = shutil.which("node")


@pytest.fixture
def root():
    # A short folder: the bridge's unix socket path must stay under 104 bytes.
    path = Path(tempfile.mkdtemp(prefix="me-", dir="/tmp"))
    os.chmod(path, 0o700)
    yield path
    shutil.rmtree(path, ignore_errors=True)


async def _until(predicate, timeout_s: float, what: str):
    deadline = time.monotonic() + timeout_s
    while time.monotonic() < deadline:
        value = predicate()
        if value:
            return value
        await asyncio.sleep(0.2)
    raise AssertionError(f"timed out waiting for {what}")


def _bridge(root: Path, home_id: str = "echo") -> Path:
    bridge = root / "bridges" / home_id
    shutil.copytree(SKELETON, bridge, dirs_exist_ok=True)
    return bridge


def _recipe(bridge: Path) -> dict:
    return {"command": [sys.executable, "bridge.py"], "cwd": str(bridge), "log": str(bridge / "bridge.log"),
            "env": {"PYTHONPATH": str(REPO / "engine")}}


def _entry(root: Path, entry: dict, home_id: str = "echo", mode: int = 0o600) -> Path:
    homes = root / "homes"
    homes.mkdir(mode=0o700, exist_ok=True)
    path = homes / f"{home_id}.json"
    path.write_text(json.dumps(entry))
    os.chmod(path, mode)
    return path


def _register(root: Path, home_id: str = "echo") -> Path:
    """The toy app's entry, as an agent might write it: where its bridge is, and a test chat for its own self-test."""
    (root / "scratch" / home_id).mkdir(parents=True, exist_ok=True)
    return _entry(root, {"id": home_id, "name": "Echo", "agent": "echo", "recipe": _recipe(_bridge(root, home_id)),
                         "check": {"folder": str(root / "scratch" / home_id), "chat": "check", "model": "echo-small",
                                   "permission": "ask"}}, home_id)


def _row(homes: Homes, home_id: str = "echo") -> dict:
    return {h["id"]: h for h in homes.listing()}[home_id]


def _alive(pid: int) -> bool:
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    return True


def _live_pid(root: Path, home_id: str = "echo") -> int | None:
    try:
        return json.loads((root / "homes" / f"{home_id}.live.json").read_text()).get("pid")
    except (OSError, ValueError):
        return None


# ── the guide's folder ───────────────────────────────────────────────────────


def test_the_guide_folder_is_assembled_and_filled_in(root):
    folder = ConnectFolder.assemble(root)
    for rel in ("START.md", "GUIDE.md", "TUNNEL.md", "llms.txt", "templates/MAPPING.md", "examples/orca/MAPPING.md",
                "examples/skeleton-py/bridge.py", "examples/skeleton-ts/bridge.ts", "examples/skeleton-ts/host.ts",
                "contract.json", "check.mjs", "schema/registry.schema.json", "kit-py/saint_elmo_kit/host.py",
                "kit-py/saint_elmo_kit/registry.py", "examples/frames/handshake.json"):
        assert rel in folder.files, rel
    assert any(rel.startswith("ahp-1.1.0/") for rel in folder.files)
    assert not any("__pycache__" in rel or rel.endswith(".pyc") for rel in folder.files)
    start = folder.render("START.md", "http://127.0.0.1:8884").decode()
    assert "{{address}}" not in start and "http://127.0.0.1:8884/connect/GUIDE.md" in start
    # A test engine's folder replaces ~/.fire everywhere in the words, so no agent writes in the real one.
    assert "~/.fire" not in start and f"{root}/connect/GUIDE.md" in start
    assert "~/.fire" not in folder.render("GUIDE.md", "http://127.0.0.1:8884").decode()
    assert folder.render("check.mjs", "x") == (PACKAGE / "check.mjs").read_bytes()  # code is never rewritten
    sample = json.loads(folder.render("examples/skeleton-py/home.sample.json", "x"))
    assert sample["recipe"]["cwd"] == f"{root}/bridges/myapp"  # the placeholder home becomes the real folder
    listed = folder.render("files.txt", "x").decode().split()
    assert {"GUIDE.md", "world/families/chats.json", "world/orca-1.4.301/catalog.md", "kit-py/saint_elmo_kit/host.py"} <= set(listed)
    assert folder.is_folder("examples/skeleton-py/") and not folder.is_folder("GUIDE.md")


def test_a_windows_root_keeps_the_shipped_json_examples_valid(root):
    from pathlib import PureWindowsPath

    class WindowsRoot:  # what ConnectFolder reads of a Windows Path: its text, and where it resolves
        home = PureWindowsPath("C:\\Users\\Ana Núñez\\.fire")

        def __str__(self):
            return str(self.home)

        def resolve(self):
            return root

    folder = ConnectFolder.assemble(root)
    folder.root = WindowsRoot()
    home = str(WindowsRoot.home)
    assert "\\" in home and " " in home and "ú" in home
    for name in ("skeleton-py", "skeleton-ts"):
        sample = json.loads(folder.render(f"examples/{name}/home.sample.json", "x"))  # still parses
        assert sample["recipe"]["cwd"] == f"{home}/bridges/myapp"  # and names the real folder
        assert sample["recipe"]["log"] == f"{home}/bridges/myapp/bridge.log"
        assert sample["check"]["folder"] == f"{home}/scratch/myapp"
    # The words (instructions, shell text) keep the advertised root exactly as it is.
    assert f"{home}/connect/GUIDE.md" in folder.render("START.md", "http://127.0.0.1:8884").decode()
    assert f"{home}/bridges/myapp" in folder.render("GUIDE.md", "x").decode()


def test_the_guide_folder_installs_owner_only(root):
    folder = ConnectFolder.assemble(root)
    target = folder.install("http://127.0.0.1:8884")
    (target / "stray.txt").write_text("left by someone")
    target = folder.install("http://127.0.0.1:8884")  # replaced as a whole at every start
    assert not (target / "stray.txt").exists()
    for path in [target, *target.rglob("*")]:
        mode = stat.S_IMODE(path.stat().st_mode)
        assert mode == (0o700 if path.is_dir() else 0o600), (path, oct(mode))
    assert "http://127.0.0.1:8884/connect/GUIDE.md" in (target / "START.md").read_text()


def test_what_is_on_is_what_the_bridge_declares():
    assert offered(None) == list(CORE_GRANTS), "a plain AHP host offers the core"
    assert offered({"profile": "saint-elmo/1.0"}) == list(CORE_GRANTS)
    assert offered({"capabilities": ["start", "models", "see"]}) == [*CORE_GRANTS, "start", "models"]
    assert offered({"capabilities": "start"}) == list(CORE_GRANTS)


def test_chat_ids_round_trip():
    assert chat_id("echo", "ahp-session:/t-1") == "echo~t-1"
    assert split_chat_id("echo~t-1") == ("echo", "ahp-session:/t-1")
    odd = chat_id("echo", "ahp-session:/folder/with space")
    assert "/" not in odd and " " not in odd
    assert split_chat_id(odd) == ("echo", "ahp-session:/folder/with space")
    assert split_chat_id("codex_72d8ecbc_7b13") is None  # Orca's ids stay bare
    assert split_chat_id("Not~valid") is None


# ── an entry and a bridge ────────────────────────────────────────────────────


def test_an_entry_and_a_reachable_bridge_is_shown_with_what_it_offers(root):
    """No name, no grants, no profile, no check chat: just where the bridge is. It's shown, its chats are in the panel,
    and what its bridge declares is on; Fire never runs a check. Deleting the entry stops the bridge it started."""
    from fire_engine.homes.chat import HomesChat

    async def run():
        homes = Homes(root, root / "state", tick_s=0.2)
        await homes.start()
        try:
            entry = _entry(root, {"recipe": _recipe(_bridge(root))})
            await _until(lambda: homes.connected("echo"), 60, "connected")
            row = _row(homes)
            assert (row["name"], row["agent"], row["state"]) == ("echo", "echo", "connected")
            assert set(CORE_GRANTS) <= set(row["switchedOn"])
            assert {"usage", "statusWords", "agentRef", "start", "models"} <= set(row["switchedOn"])  # its own profile
            assert row["notOffered"]["reveal"] == "Not mapped yet in this bridge."  # in its own words
            assert "steps" not in row and "checking" not in row
            tree = homes.tree("echo")
            chats = [c for p in tree["projects"] for w in p["workspaces"] for c in w["chats"]]
            assert "echo~hello" in [c["sessionId"] for c in chats]
            assert {h["id"]: h for h in homes.listing()}["orca"]["state"] == "connected"
            receipt = await HomesChat(object(), homes).send("echo~hello", "hello")
            assert receipt.ok, receipt.error
            await asyncio.sleep(1)
            assert not list((root / "homes").glob("echo.check*")), "Fire never runs a check"
            assert not (root / "state" / "homes.json").exists(), "and keeps no record of one"

            pid = _live_pid(root)
            entry.unlink()
            await _until(lambda: "echo" not in homes.homes, 10, "the app to leave")
            await _until(lambda: not (root / "homes" / "echo.live.json").exists(), 10, "the bridge to stop")
            # The bridge is told to stop; it may take a moment to exit on a slow machine (GitHub's runners).
            await _until(lambda: not _alive(pid), 5, "the bridge's process to exit")
            with pytest.raises(ProcessLookupError):
                os.kill(pid, 0)
            assert [h["id"] for h in homes.listing()] == ["orca"]
        finally:
            await homes.close()

    asyncio.run(asyncio.wait_for(run(), 120))


@pytest.mark.skipif(sys.platform.startswith("linux"), reason="Linux tells no start time that a corrected clock leaves alone")
def test_a_live_file_whose_number_another_program_has_now_starts_a_new_bridge(root):
    """The bridge was ended before it could remove its live file, and its number went to another program: Fire called the
    closed address for as long as that program ran, and the app stayed unreachable."""
    async def go():
        _register(root)
        other = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(120)"])
        with socket.socket() as closed:
            closed.bind(("127.0.0.1", 0))
            port = closed.getsockname()[1]
        live = root / "homes" / "echo.live.json"
        live.write_text(json.dumps({"url": f"ws://127.0.0.1:{port}", "token": "t" * 64, "pid": other.pid,
                                    "startedAt": "2026-01-01T00:00:00Z"}))
        os.chmod(live, 0o600)
        homes = Homes(root, tick_s=0.2)
        await homes.start()
        try:
            await _until(lambda: homes.connected("echo"), 20, "a new bridge")
            assert _live_pid(root) not in (None, other.pid) and other.poll() is None, "the other program is left alone"
        finally:
            await homes.close()
            other.kill()
            other.wait()
    asyncio.run(go())


def test_nothing_is_gated_or_refused(root):
    """No modes to keep beyond the user's own, no fields to fill, no reserved ids: an entry is read as it is."""
    async def run():
        homes = Homes(root, root / "state", tick_s=0.2)
        await homes.start()
        try:
            os.chmod(root / "homes", 0o755)
            _entry(root, {"name": "Orca's other app", "recipe": _recipe(_bridge(root, "orca"))}, home_id="orca", mode=0o644)
            await _until(lambda: homes.homes.get("orca") and homes.homes["orca"].state == "connected", 60, "connected")
            assert homes.homes["orca"].entry["name"] == "Orca's other app"
        finally:
            await homes.close()

    asyncio.run(asyncio.wait_for(run(), 120))


def test_a_recipe_another_account_could_change_is_not_run(root):
    """The user's own precaution: a recipe in an entry other accounts on this Mac can write is not run, and the card
    says why."""
    async def run():
        homes = Homes(root, root / "state", tick_s=0.2)
        await homes.start()
        try:
            _entry(root, {"recipe": _recipe(_bridge(root))}, mode=0o666)
            await _until(lambda: homes.homes.get("echo") and "isn’t private" in homes.homes["echo"].reason, 10, "why")
            assert _row(homes)["state"] == "waiting" and homes.homes["echo"].proc is None
            os.chmod(root / "homes" / "echo.json", 0o644)
            await _until(lambda: homes.connected("echo"), 60, "connected once it's the user's alone")
        finally:
            await homes.close()

    asyncio.run(asyncio.wait_for(run(), 120))


def test_what_comes_back_shows_as_the_apps_last_error(root):
    """When something doesn't work, the user sees what the bridge sent back, plainly, on the app's card."""
    async def run():
        homes = Homes(root, root / "state", tick_s=0.2)
        await homes.start()
        try:
            _entry(root, {"recipe": _recipe(_bridge(root))})
            await _until(lambda: homes.connected("echo"), 60, "connected")
            client = homes.homes["echo"].link.client
            await client.subscribe("ahp-session:/hello")
            await client.subscribe("ahp-chat:/hello")
            await client.dispatch("ahp-chat:/hello", {"type": "chat/turnCancelled", "turnId": "none", "duration": 0})
            await _until(lambda: (_row(homes).get("lastError") or {}).get("text"), 10, "the bridge's answer")
            assert "No running turn." in _row(homes)["lastError"]["text"]
            homes.note_error("echo", "the outline came back empty: " + "ab" * 32)
            assert _row(homes)["lastError"]["text"] == "the outline came back empty: …"  # a token-like run never shows
        finally:
            await homes.close()

    asyncio.run(asyncio.wait_for(run(), 120))


def test_an_app_whose_bridge_cant_be_reached_says_why(root, caplog):
    """No bridge yet, or one that doesn't start: the app's name and the next step, in plain words, and nothing else
    happens. What went wrong exactly (the last error line of its log) is in Fire's log; a long hex run, which could be a
    token, is in neither."""
    caplog.set_level(logging.INFO)

    async def run():
        homes = Homes(root, root / "state", tick_s=0.2)
        await homes.start()
        try:
            _entry(root, {"name": "Later"}, home_id="later")
            await _until(lambda: homes.homes.get("later") and homes.homes["later"].state == "waiting", 10, "waiting")
            assert _row(homes, "later")["reason"] == \
                "Later’s connection isn’t finished. Ask its agent"
            crash = root / "crash.py"
            crash.write_text("import sys\nprint('starting')\nprint('Traceback (most recent call last):', file=sys.stderr)\n"
                             "print('ImportError: no module named app_sdk ' + 'ab' * 32, file=sys.stderr)\nsys.exit(1)\n")
            _entry(root, {"recipe": {"command": [sys.executable, str(crash)], "cwd": str(root), "log": str(root / "crash.log")}},
                   home_id="crash")
            await _until(lambda: homes.homes.get("crash") and homes.homes["crash"].state == "unreachable", 30, "unreachable")
            reason = _row(homes, "crash")["reason"]
            assert reason.endswith(" didn’t start. Press its icon"), reason
            assert "exited with code 1: ImportError: no module named app_sdk …" in caplog.text  # not the later stdout
            assert "ab" * 32 not in caplog.text
        finally:
            await homes.close()

    asyncio.run(asyncio.wait_for(run(), 120))


def test_a_bridge_its_agent_runs_itself_is_shown_too(root):
    """No recipe: the agent runs its own bridge and its live file says where it is."""
    async def run():
        bridge = _bridge(root)
        _entry(root, {"name": "Echo"})
        env = {**os.environ, "PYTHONPATH": str(REPO / "engine"), "SAINT_ELMO_HOME_ID": "echo",
               "SAINT_ELMO_HOMES": str(root / "homes"), "SAINT_ELMO_LIVE_FILE": str(root / "homes" / "echo.live.json")}
        proc = subprocess.Popen([sys.executable, "bridge.py"], cwd=bridge, env=env, stdout=subprocess.DEVNULL,
                                stderr=subprocess.DEVNULL, start_new_session=True)
        homes = Homes(root, root / "state", tick_s=0.2)
        await homes.start()
        try:
            await _until(lambda: homes.connected("echo"), 60, "connected")
            assert homes.homes["echo"].proc is None, "Fire started nothing"
        finally:
            await homes.close()
            os.killpg(proc.pid, signal.SIGTERM)
            proc.wait(10)

    asyncio.run(asyncio.wait_for(run(), 120))


def test_a_save_restarts_nothing_and_a_stopped_bridge_is_started_again(root):
    """No fingerprints and no re-checks: a save changes nothing Fire does. A bridge Fire started from its
    recipe that stops (its agent stopping it to take a change) is started again."""
    async def run():
        homes = Homes(root, root / "state", tick_s=0.2)
        await homes.start()
        try:
            bridge = _bridge(root)
            _entry(root, {"recipe": _recipe(bridge)})
            await _until(lambda: homes.connected("echo"), 60, "connected")
            pid = _live_pid(root)
            (bridge / "bridge.py").write_text((bridge / "bridge.py").read_text() + "\n# a change\n")
            await asyncio.sleep(3)
            assert _live_pid(root) == pid and homes.connected("echo"), "a save restarts nothing"
            os.killpg(pid, signal.SIGTERM)
            await _until(lambda: _live_pid(root) not in (None, pid) and homes.connected("echo"), 60, "started again")
        finally:
            await homes.close()

    asyncio.run(asyncio.wait_for(run(), 150))


def test_the_agents_own_chat_shows_on_its_card(root):
    """An entry may name the agent's own chat (setup.chat): the card shows it, as it goes."""
    async def run():
        homes = Homes(root, root / "state", tick_s=0.2)
        await homes.start()
        try:
            _entry(root, {"name": "Echo", "recipe": _recipe(_bridge(root)), "setup": {"chat": "mine"}})
            await _until(lambda: homes.connected("echo") and homes.homes["echo"].setup_session, 60, "its own chat")
            assert _row(homes)["setupChat"] is True
            chat = await homes.setup_chat("echo")
            assert chat["title"] == "Your own chat" and chat["messages"] == []
        finally:
            await homes.close()

    asyncio.run(asyncio.wait_for(run(), 120))


@pytest.mark.skipif(NODE is None, reason="the self-test needs Node 22")
def test_the_agents_own_self_test_and_fire_take_turns(root):
    """check.mjs is the agent's, if it wants one: run while Fire starts the bridge too, they take turns (<id>.lock),
    so neither starts a second bridge on the other's socket; the self-test passes and the app is connected."""
    async def run():
        homes = Homes(root, root / "state", tick_s=0.2)
        await homes.start()
        try:
            _register(root)
            agent = await asyncio.create_subprocess_exec(
                NODE, "--max-old-space-size=512", str(PACKAGE / "check.mjs"), "echo", "--homes", str(root / "homes"),
                stdout=subprocess.PIPE, stderr=subprocess.PIPE)
            out, err = await asyncio.wait_for(agent.communicate(), 200)
            assert agent.returncode == 0, (out + err).decode()
            await _until(lambda: homes.connected("echo"), 60, "connected")
            assert not (root / "homes" / "echo.lock").exists()
        finally:
            await homes.close()

    asyncio.run(asyncio.wait_for(run(), 300))


# ── the doors ────────────────────────────────────────────────────────────────


def test_with_homes_off_every_door_still_answers_api_homes_with_orca_alone(tmp_path, monkeypatch):
    """No FIRE_DIR (every e2e engine): /api/homes answers Orca alone on each door, as a live engine with no other
    home does, so the page never logs a 404 for it; the guide and the watcher stay off."""
    from fastapi.testclient import TestClient

    from conftest import FakeOrcaChat, FakeResources
    from fire_engine.doors import Door, Engine
    from fire_engine.homes.supervisor import ORCA

    monkeypatch.delenv("FIRE_DIR", raising=False)
    monkeypatch.delenv("FIRE_MCP_CONNECTORS", raising=False)
    page = tmp_path / "page"
    page.mkdir()
    (page / "index.html").write_text("<!doctype html><title>page</title>")
    doors = [Door("fire", "fire", 8884, page), Door("myapp", "myapp", 8885, page)]
    engine = Engine(doors, resources=FakeResources(), orca=FakeOrcaChat(), allowed=set(), warm=False)
    assert engine.homes is None
    with TestClient(engine, base_url="http://127.0.0.1:8884") as client:
        for base in ("http://127.0.0.1:8884", "http://127.0.0.1:8885"):
            answer = client.get(f"{base}/api/homes")
            assert answer.status_code == 200 and answer.json() == {"homes": [{
                **ORCA, "settings": {"commandLine": True, "mcpRegistration": True},
            }]}
            assert client.get(f"{base}/connect/").status_code == 404  # no guide served while homes are off


def test_an_engine_with_no_fire_dir_answers_that_nobody_set_it_up_from_outside(tmp_path, monkeypatch):
    """No FIRE_DIR (a source checkout's run.sh): the page asks /api/first-run/outside at every load and meets no 404."""
    from fastapi.testclient import TestClient

    from conftest import FakeOrcaChat, FakeResources
    from fire_engine.doors import Door, Engine

    monkeypatch.delenv("FIRE_DIR", raising=False)
    page = tmp_path / "page"
    page.mkdir()
    (page / "index.html").write_text("<!doctype html><title>page</title>")
    doors = [Door("fire", "fire", 8884, page), Door("myapp", "myapp", 8885, page)]
    engine = Engine(doors, resources=FakeResources(), orca=FakeOrcaChat(), allowed=set(), warm=False)
    assert engine.homes is None
    with TestClient(engine, base_url="http://127.0.0.1:8884") as client:
        for base in ("http://127.0.0.1:8884", "http://127.0.0.1:8885"):
            answer = client.get(f"{base}/api/first-run/outside")
            assert (answer.status_code, answer.json()) == (200, {"state": "none"})


def test_setup_suggests_detected_apps_without_marking_them_connected(tmp_path, monkeypatch):
    from fire_engine import connections

    (tmp_path / "Hermes.app").mkdir()
    (tmp_path / "Cursor.app").mkdir()
    monkeypatch.setattr(connections, "APP_DIRS", (tmp_path,))
    monkeypatch.setattr(connections, "_which", lambda name: None)
    assert connections.bridge_suggestions([{"id": "hermes", "agent": "hermes"}]) == [
        {"id": "cursor", "name": "Grok Build", "agent": "cursor"}
    ]


def test_api_homes_carries_the_setup_message_with_each_doors_address(root, monkeypatch):
    """The rail's "+" card shows the setup message: START.md's message, word for word, between its two rules, with the
    door's own address and this engine's Fire folder filled in. Its first line says it works only from an agent
    running on this Mac, and what to do from a cloud or remote mode."""
    from fastapi.testclient import TestClient

    from conftest import FakeOrcaChat, FakeResources
    from fire_engine.doors import Door, Engine

    monkeypatch.setenv("FIRE_DIR", str(root))
    page = root / "page"
    page.mkdir()
    (page / "index.html").write_text("<!doctype html><title>page</title>")
    engine = Engine([Door("fire", "fire", 8884, page), Door("myapp", "myapp", 8885, page)], resources=FakeResources(),
                    orca=FakeOrcaChat(), allowed=set(), warm=False)
    with TestClient(engine, base_url="http://127.0.0.1:8884") as client:
        for port in (8884, 8885):
            setup = client.get(f"http://127.0.0.1:{port}/api/homes").json()["setup"]
            message = setup["message"]
            first = message.splitlines()[0]
            assert first.startswith("Connect yourself to Fire.") and "this computer" in first and "running locally" in first
            assert "switch yourself into local mode" in first and "carry on" in first
            assert f"http://127.0.0.1:{port}/connect/GUIDE.md" in message and f"{root}/connect/GUIDE.md" in message
            assert "---" not in message and "{{address}}" not in message
            assert len(message.split()) < 140, "a few lines"
            assert setup["guide"] == f"http://127.0.0.1:{port}/connect/GUIDE.md"


def _fake_connected(homes, home_id: str, sessions: dict, *, profile: dict | None = None, states: dict | None = None):
    """A connected home without a bridge: its session list, its profile, and a client that records what the engine
    sends."""
    from types import SimpleNamespace

    from fire_engine.homes.supervisor import Home

    sent: list = []

    async def dispatch(channel, action):
        sent.append((channel, action))
        return len(sent)

    async def subscribe(channel, **params):
        return client.states.get(channel, {})

    def echo_of(seq):
        return [{"action": sent[seq - 1][1]}] if 0 < seq <= len(sent) else []

    async def wait_for(predicate, _timeout):
        return predicate(client)

    client = SimpleNamespace(states=states or {}, profile=profile, dispatch=dispatch, subscribe=subscribe,
                             echo_of=echo_of, wait_for=wait_for)
    home = Home(home_id, entry={"id": home_id, "name": home_id.title(), "agent": home_id}, state="connected")
    home.link = SimpleNamespace(sessions=sessions, client=client, room=200, sought={})
    homes.homes[home_id] = home
    return sent


def test_a_big_homes_tree_shows_its_newest_chats_with_short_titles(root):
    """A home can list thousands of chats with whole first messages as titles: the panel gets the newest 200, each
    title its first line, at most 100 characters, and a count of the rest."""
    from fire_engine.homes.supervisor import TITLE_MAX, TREE_MAX_CHATS

    homes = Homes(root, root / "state")
    sessions = {f"ahp-session:/t{i}": {
        "resource": f"ahp-session:/t{i}", "provider": "big", "status": 1, "modifiedAt": 1_795_000_000_000 + i * 1000,
        "title": f"System instructions:   you are worker {i}, {'and more ' * 80}\nsecond line",
        "workingDirectories": [f"file:///Users/someone/code/p{i % 7}"]} for i in range(300)}
    sessions["ahp-session:/check"] = {"resource": "ahp-session:/check", "provider": "big", "status": 1,
                                      "modifiedAt": 1_796_000_000_000, "title": "check", "_meta": {"saint-elmo/check": True},
                                      "workingDirectories": ["file:///tmp/check"]}
    _fake_connected(homes, "big", sessions)
    tree = homes.tree("big")
    rows = [c for p in tree["projects"] for w in p["workspaces"] for c in w["chats"]]
    assert len(rows) == TREE_MAX_CHATS == 200 and tree["more"] == 100
    assert {int(r["sessionId"].split("~t")[1]) for r in rows} == set(range(100, 300)), "the newest are kept"
    assert all(len(r["title"]) <= TITLE_MAX and "\n" not in r["title"] and "  " not in r["title"] for r in rows)
    assert rows[0]["title"].startswith("System instructions: you are worker") and rows[0]["title"].endswith("…")
    assert not any(r["sessionId"] == "big~check" for r in rows), "a chat its bridge marks as its test chat"
    for i in range(300, 550):  # closed ones, all newer: they have a place of their own
        sessions[f"ahp-session:/t{i}"] = {**sessions["ahp-session:/t0"], "resource": f"ahp-session:/t{i}", "status": 1 | 64,
                                          "modifiedAt": 1_795_000_000_000 + i * 1000}
    rows = [c for p in homes.tree("big")["projects"] for w in p["workspaces"] for c in w["chats"]]
    assert {int(r["sessionId"].split("~t")[1]) for r in rows} == {*range(100, 300), *range(350, 550)}
    small = Homes(root, root / "state2")
    _fake_connected(small, "few", {"ahp-session:/a": {"resource": "ahp-session:/a", "provider": "few", "status": 1,
                                                      "title": "Fix the login form", "workingDirectories": ["file:///x"]}})
    assert "more" not in small.tree("few")


def test_every_chat_is_written_to_but_one_its_bridge_marks_read_only(root):
    """No rule of ours about other writers: every chat a bridge lists is written to, whatever its profile says, except
    a chat the bridge itself marks read-only, which is said in words; nothing is sent there."""
    from fire_engine.homes.chat import HomesChat

    def session(sid: str) -> dict:
        return {"resource": f"ahp-session:/{sid}", "provider": "x", "status": 1, "title": sid, "workingDirectories": ["file:///x"]}

    def states(sid: str, interactivity: str = "full") -> dict:
        return {f"ahp-session:/{sid}": {"defaultChat": f"ahp-chat:/{sid}"},
                f"ahp-chat:/{sid}": {"interactivity": interactivity, "turns": [], "status": 1}}

    async def run():
        for profile in (None, {"profile": "saint-elmo/1.0", "dialect": {"otherWriters": "unknown"}}):
            homes = Homes(root, root / "state")
            sent = _fake_connected(homes, "app", {"ahp-session:/t1": session("t1"), "ahp-session:/ro": session("ro")},
                                   profile=profile, states={**states("t1"), **states("ro", "read-only")})
            chat = HomesChat(object(), homes)
            assert (await chat.send("app~t1", "hello")).ok
            refused = await chat.send("app~ro", "hello")
            assert not refused.ok and "Read-only" in refused.error
            assert [c for c, _ in sent] == ["ahp-chat:/t1"]

    asyncio.run(run())


def test_disconnect_removes_an_apps_entry(root, monkeypatch):
    """POST /api/homes/<id>/disconnect (the rail's right-click, and apps.disconnect by voice) removes the app's entry,
    so the watcher stops its bridge and it leaves the panel. (Orca, built in, has no entry: its switch goes off, in
    test_orca_home.py.)"""
    from fastapi.testclient import TestClient

    from conftest import FakeOrcaChat, FakeResources
    from fire_engine.doors import Door, Engine

    monkeypatch.setenv("FIRE_DIR", str(root))
    page = root / "page"
    page.mkdir()
    (page / "index.html").write_text("<!doctype html><title>page</title>")
    engine = Engine([Door("fire", "fire", 8884, page)], resources=FakeResources(), orca=FakeOrcaChat(), allowed=set(),
                    warm=False)
    base = "http://127.0.0.1:8884"
    with TestClient(engine, base_url=base) as client:
        entry = _entry(root, {"name": "My App"}, home_id="myapp")
        post = lambda path: client.post(f"{base}{path}", headers={"Origin": base})  # noqa: E731
        assert client.post(f"{base}/api/homes/myapp/disconnect").status_code == 403, "a page elsewhere can't do it"
        assert post("/api/homes/nobody/disconnect").status_code == 404
        assert post("/api/homes/..%2Fx/disconnect").status_code != 200  # refused before any route (405), or by it
        answer = post("/api/homes/myapp/disconnect")
        assert answer.status_code == 200 and answer.json() == {"ok": True, "id": "myapp", "name": "My App"}
        assert not entry.exists()


def test_disconnect_takes_the_app_off_at_once(root):
    async def run():
        _entry(root, {"name": "Echo"})
        homes = Homes(root, root / "state", tick_s=30)  # a slow tick: only the wake makes it quick
        await homes.start()
        try:
            await _until(lambda: homes.homes.get("echo"), 5, "read")
            assert homes.disconnect("echo")[0] == 200
            assert "echo" not in [h["id"] for h in homes.listing()]
            started = time.monotonic()
            await _until(lambda: "echo" not in homes.homes, 3, "the watcher, woken")
            assert time.monotonic() - started < 3
        finally:
            await homes.close()

    asyncio.run(asyncio.wait_for(run(), 60))


def test_registry_write_and_owned_process_exit_wake_the_supervisor(root):
    async def run():
        homes = Homes(root, tick_s=120)
        await homes.start()
        try:
            entry = _register(root)
            await _until(lambda: homes.connected("echo"), 6, "the registry file and bridge ready")
            first = _live_pid(root)
            assert first is not None
            os.kill(first, signal.SIGKILL)
            await _until(lambda: homes.connected("echo") and _live_pid(root) not in (None, first),
                         9, "the child exit and bounded restart")
            entry.unlink()
            await _until(lambda: "echo" not in homes.homes, 6, "the registry deletion")
        finally:
            await homes.close()

    asyncio.run(asyncio.wait_for(run(), 40))


def test_a_bridge_on_its_way_out_never_removes_the_next_ones_socket(root):
    """Two bridges on one socket path, one after the other (an agent's self-test bridge, then Fire's): the first
    one's close leaves the second one's socket in place."""
    from saint_elmo_kit.host import Host

    async def run():
        path = root / "h.sock"
        first = Host(token="a" * 64, server_info={"name": "first", "version": "0"})
        second = Host(token="b" * 64, server_info={"name": "second", "version": "0"})
        await first.serve_unix(path)
        await second.serve_unix(path)  # binds the same path afresh
        await first.close()
        assert path.exists(), "the first bridge removed the second one's socket"
        await second.close()
        assert not path.exists()

    asyncio.run(asyncio.wait_for(run(), 20))


def test_connected_bridge_declares_its_own_rail_sections(tmp_path, monkeypatch):
    from fire_engine import orca_live

    homes = Homes(tmp_path)
    search = {"id": "find", "label": "Find", "icon": "search", "view": "search"}
    scripts = {"id": "scripts", "label": "Scripts", "icon": "not-in-fire-yet", "headerIcon": "files", "view": "scripts"}
    _fake_connected(homes, "other", {}, profile={"sections": [search, {"id": "missing"}, search, scripts]})
    other = homes.homes["other"]

    for live in (None, object()):  # an app's pages are its own: Orca's live connection has no say in them
        monkeypatch.setattr(orca_live, "hub", lambda live=live: live)
        assert other.as_json()["sections"] == [search, scripts]
    other.state = "unreachable"
    assert "sections" not in other.as_json()


def test_each_chat_row_names_the_folder_it_runs_in(root):
    """A chat's working folder rides on its row (a door scoped to one folder shows its chats by it), also where the
    panel's workspace is a group of the app's own and not a folder; a row with no folder has none."""
    homes = Homes(root, root / "state")
    _fake_connected(homes, "grouped", {
        "ahp-session:/a": {"resource": "ahp-session:/a", "provider": "grouped", "status": 1, "title": "a",
                           "workingDirectories": ["file:///srv/work/desk"],
                           "_meta": {"saint-elmo/tree": {"workspace": "group/p", "workspaceName": "p"}}},
        "ahp-session:/b": {"resource": "ahp-session:/b", "provider": "grouped", "status": 1, "title": "b",
                           "_meta": {"saint-elmo/tree": {"workspace": "group/p", "workspaceName": "p"}}},
    })
    rows = {c["sessionId"]: c for p in homes.tree("grouped")["projects"] for w in p["workspaces"] for c in w["chats"]}
    assert rows["grouped~a"]["folder"] == "/srv/work/desk"
    assert "folder" not in rows["grouped~b"]
