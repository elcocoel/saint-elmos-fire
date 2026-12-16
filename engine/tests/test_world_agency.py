"""Every write in the world's catalog says whether an agent may run it: agency true (the agent's), agency
true with confirm human (the user confirms in Fire; until Fire can ask, agents are told to ask their user), or agency
false (the user's own), with its rule in world/agency-rules.json; userOnly (the owner's own session) is refused to agents
too. A new write can't arrive unmarked."""

from __future__ import annotations

import json

from fastapi.testclient import TestClient

from conftest import THROWAWAY, FakeResources
from fire_engine import world_routes
from fire_engine.app import create_app
from fire_engine.chat_voices import ChatVoices
from fire_engine.lane import ChatLane

BASE = "http://127.0.0.1:8848"
ORIGIN = {"Origin": BASE}
RULES = json.loads((world_routes.FAMILIES.parent / "agency-rules.json").read_text())["rules"]


def _writes():
    for path in sorted(world_routes.FAMILIES.glob("*.json")):
        for entry in json.loads(path.read_text()).get("commands") or []:
            if entry.get("effect") in ("write", "destructive"):
                yield path.stem, entry


def _class(entry) -> str | None:
    if entry.get("userOnly") is True:
        return None if entry.get("agency") is True else "user"
    if entry.get("agency") is True:
        return "confirm" if entry.get("confirm") == "human" else "agent"
    return "user" if entry.get("agency") is False else None


def test_every_write_is_marked_once_and_its_rule_agrees():
    unmarked = [f"{family}/{e['name']}" for family, e in _writes() if _class(e) is None]
    assert unmarked == [], f"writes that don't say agency true or false (or userOnly): {unmarked}"
    wrong = [f"{e['name']} ({e['agencyRule']})" for _f, e in _writes()
             if "agencyRule" in e and (e["agencyRule"] not in RULES or RULES[e["agencyRule"]]["class"] != _class(e))]
    assert wrong == [], f"marks that disagree with their rule: {wrong}"


def test_the_open_calls_stay_the_users_own_and_the_decided_ones_hold():
    entries = {e["name"]: e for _f, e in _writes()}
    for name in ("chats.send", "agents.launch", "automations.runNow", "orchestration.send", "workers.start", "git.push",
                 "github.mergePR", "accounts.consumeCodexResetCredit", "terminals.send", "computer.click"):
        assert _class(entries[name]) == "user", name
    assert _class(entries["homes.disconnect"]) == "confirm" and _class(entries["homes.connect"]) == "agent"
    assert _class(entries["files.write"]) == "agent" and _class(entries["files.delete"]) == "confirm"
    reads = {e["name"]: e for p in world_routes.FAMILIES.glob("*.json") for e in json.loads(p.read_text()).get("commands") or []}
    assert reads["chats.sendRecorded"]["effect"] == "read" and "agency" not in reads["chats.sendRecorded"]


class _NoOrca:
    async def list_chats(self):
        return []

    async def close(self):
        return None


def test_an_agent_is_told_why_and_to_ask_its_user(tmp_path):
    guard, _app = create_app(port=8848, lane=ChatLane(_NoOrca(), allowed={THROWAWAY}), resources=FakeResources(),
                             warm=False, name="fire", chat_voices=ChatVoices(tmp_path))
    client = TestClient(guard, base_url=BASE, raise_server_exceptions=False)
    agent = {**ORIGIN, "Authorization": "Bearer x"}  # the routes know an agent by this header (no token on this engine)
    target = {"home": "orca", "kind": "chat", "id": "c1"}
    sent = client.post("/api/commands", headers=agent, json={"operation": "invoke", "action": "chats.send", "target": target,
                                                              "arguments": {"text": "hi"}}).json()
    assert sent["code"] == "action_unavailable" and sent["message"].startswith("Your user's own: Speaks into an agent's chat")
    assert sent["message"].endswith("Ask your user to do it in Fire.")
    closed = client.post("/api/commands", headers=agent, json={"operation": "invoke", "action": "chats.close", "target": target}).json()
    assert closed["code"] == "action_unavailable" and closed["message"] == world_routes.CONFIRM_REFUSAL
    listed = {c["name"]: c for c in client.post("/api/commands", headers=agent, json={"operation": "discover"}).json()["result"]["commands"]}
    assert listed["files.write"]["support"]["state"] == "supported"
    assert listed["git.push"]["support"] == {"state": "denied", "reason": "Your user's own: " + RULES["R1"]["words"]
                                             + " Ask your user to do it in Fire."}
    assert listed["chats.close"]["support"]["reason"] == world_routes.CONFIRM_REFUSAL
    # The user's own page: none of it is refused for being an agent's.
    own = client.post("/api/commands", headers=ORIGIN, json={"operation": "discover"}).json()["result"]["commands"]
    assert all(c["support"]["state"] == "supported" for c in own if c["name"] in ("git.push", "chats.close", "chats.send"))
