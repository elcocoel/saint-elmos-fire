"""The agents' door to the engine's world commands (fire_engine/world_relay.py): through POST /api/surface, a world
command an agent may run runs in the engine (even with no window open), one the engine keeps from agents is refused
with its reason, and discover with ``world`` lists the first and not the second; a page name still goes to the page."""

from __future__ import annotations

from fastapi.testclient import TestClient

from conftest import THROWAWAY, FakeResources
from fire_engine.app import create_app
from fire_engine.chat_voices import ChatVoices
from fire_engine.lane import ChatLane
from fire_engine.surface import SurfaceRelay

BASE = "http://127.0.0.1:8848"
ORIGIN = {"Origin": BASE}  # what the window tools send where the engine has no agent token (a scratch or dev engine)


class _NoOrca:
    async def list_chats(self):
        return []

    async def close(self):
        return None


def _client(tmp_path):
    lane = ChatLane(_NoOrca(), allowed={THROWAWAY})
    guard, _app = create_app(port=8848, lane=lane, resources=FakeResources(), warm=False, name="fire",
                             chat_voices=ChatVoices(tmp_path), surface=SurfaceRelay(doors=["fire"]))
    return TestClient(guard, base_url=BASE)


def test_an_agent_reads_a_world_command_with_no_window_open(tmp_path):
    client = _client(tmp_path)
    answer = client.post("/api/surface", headers=ORIGIN, json={"operation": "invoke", "action": "agents.registered"}).json()
    # It reached the engine's own handler, which answers from the app (no Orca in this test: "unavailable"), not the
    # page ("no page open") nor the agents' refusal.
    assert answer["door"] == "fire" and answer.get("code") not in ("surface_unavailable", "action_unavailable"), answer
    assert answer.get("ok") or answer.get("code") == "not_supported", answer


def test_what_the_engine_keeps_from_agents_is_refused_even_without_a_token(tmp_path):
    client = _client(tmp_path)
    answer = client.post("/api/surface", headers=ORIGIN, json={
        "operation": "invoke", "action": "agents.launch", "arguments": {"target": {"home": "orca", "kind": "workspace", "id": "w"}}}).json()
    assert answer["ok"] is False and answer["code"] == "action_unavailable", answer
    # The same call from the user's own page is not refused for being an agent's (it fails later, on its own merits).
    own = client.post("/api/commands", headers=ORIGIN, json={
        "operation": "invoke", "action": "agents.launch", "target": {"home": "orca", "kind": "workspace", "id": "w"}}).json()
    assert own.get("code") != "action_unavailable", own


def test_discover_lists_the_world_commands_an_agent_may_run(tmp_path):
    client = _client(tmp_path)
    answer = client.post("/api/surface", headers=ORIGIN, json={"operation": "discover", "world": True}).json()
    assert answer["ok"] is True and answer["result"]["page"] is False
    names = {a["name"] for a in answer["result"]["actions"]}
    assert "agents.registered" in names and "agents.launch" not in names
    assert all(a.get("world") for a in answer["result"]["actions"])
    one = next(a for a in answer["result"]["actions"] if a["name"] == "agents.registered")
    assert one["description"].startswith("Reads") and one["family"] == "agents"
    family = client.post("/api/surface", headers=ORIGIN, json={"operation": "discover", "family": "agents"}).json()
    assert {a["family"] for a in family["result"]["actions"]} == {"agents"}
    # Without `world`, discover is the page's alone, as before (no page here).
    assert client.post("/api/surface", headers=ORIGIN, json={"operation": "discover"}).json()["code"] == "surface_unavailable"


def test_a_name_only_the_page_has_still_goes_to_the_page(tmp_path):
    client = _client(tmp_path)
    answer = client.post("/api/surface", headers=ORIGIN, json={"operation": "invoke", "action": "layout.toggle"}).json()
    assert answer["code"] == "surface_unavailable"


def test_an_agents_call_stays_an_agents_in_every_route_it_reaches_without_a_token_too(tmp_path):
    """The routes know an agent by its authorization header: an agent's call through this door carries the mark on an
    engine without a token too, so a route's own agent rule holds (here: only a user starts an agent in a folder)."""
    client = _client(tmp_path)
    answer = client.post("/api/surface", headers=ORIGIN, json={
        "operation": "invoke", "action": "chats.start",
        "arguments": {"target": {"home": "orca", "kind": "workspace", "id": "folder:/somewhere"}, "worktree": "folder:/somewhere",
                      "agent": "codex"}}).json()
    assert answer["ok"] is False and "Only a user can start an agent in a folder workspace" in str(answer), answer
    # The user's own page, the same call: not refused for being an agent's (it goes on to start, and fails without Orca).
    own_page = TestClient(client.app, base_url=BASE, raise_server_exceptions=False)
    own = own_page.post("/api/commands", headers=ORIGIN, json={
        "operation": "invoke", "action": "chats.start", "target": {"home": "orca", "kind": "workspace", "id": "folder:/somewhere"},
        "arguments": {"worktree": "folder:/somewhere", "agent": "codex"}})
    assert "Only a user can start" not in own.text, own.text


def test_commands_md_lists_every_command_once_with_whether_an_agent_may_run_it(tmp_path):
    """/connect/COMMANDS.md, written from the catalog: each command once, under its family, as an agent's to run, the
    user's to confirm, or the user's own; in the guide's folder (served on every door) and installed with it."""
    import re

    from fire_engine import world_relay, world_routes
    from fire_engine.homes.connect import ConnectFolder

    page = world_relay.commands_page()
    catalog = world_routes.load_commands()
    twice = [name for name in catalog if page.count(f"`{name}`") != 1]
    assert twice == [], f"not on the page exactly once: {twice[:10]}"
    runnable = set(re.findall(r"^- `([^`]+)`:", page, flags=re.M))
    assert {"chats.rename", "agents.registered", "panes.split"} <= runnable
    assert not runnable & {"chats.send", "git.push", "agents.launch", "automations.runNow", "voice.dictate"}
    for name in ("chats.send", "git.push", "voice.dictate"):
        assert f"`{name}`" in page.split("## " + catalog[name]["family"], 1)[1].split("\n## ", 1)[0]
    assert "chats.close`: removes or ends; target `chat`; the user confirms it in Fire (for now, ask your user to do it)." in page

    folder = ConnectFolder.assemble(tmp_path / "mini")
    assert folder.render("COMMANDS.md", "http://127.0.0.1:8848").decode() == page
    assert "COMMANDS.md" in folder.render("files.txt", "x").decode().split()
    installed = folder.install("http://127.0.0.1:8848")
    assert (installed / "COMMANDS.md").read_text() == page


def test_the_page_gets_the_engines_names_only(tmp_path):
    """The page's own list of what the engine runs (packages/surface/src/world-commands.ts): names, small, never the
    window's own (the page holds those)."""
    client = _client(tmp_path)
    answer = client.post("/api/commands", headers=ORIGIN, json={"operation": "discover", "names": True})
    names = answer.json()["result"]["names"]
    assert "chats.setOption" in names and "agents.registered" in names
    assert "layout.toggle" not in names and "panes.split" not in names
    assert len(answer.content) < 64 * 1024, len(answer.content)
