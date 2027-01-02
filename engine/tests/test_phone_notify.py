"""Notifications on a paired phone with Fire closed there (fire_engine/phone_notify.py): made-up phones, chats, clock and
server. Nothing here reaches Apple or Fire's own server."""

from __future__ import annotations

import asyncio
import json
import re
from pathlib import Path

import pytest

from fire_engine import phone_notify
from fire_engine.at_computer import Used
from fire_engine.phone_door import PhoneDoor, PhoneSettings
from fire_engine.phone_notify import AWAY_S, EXPIRES_S, GAP_S, LOCKED_S, PhoneNotify, workspace_hidden

ADDRESS, OTHER = "ab" * 32, "cd" * 32
START = 1_800_000_000.0
ROOT = Path(__file__).resolve().parents[2]


class World:
    """One computer, its phones and a clock that only moves when told."""

    def __init__(self, folder, *, on=("phone",)) -> None:
        self.now, self.touched, self.locked = START, START, False
        self.states, self.trees, self.screen, self.talks = {}, {}, set(), False
        self.settings = {"enabled": False}  # the computer's own switch is off: the phone has its own
        self.sent, self.says = [], 200
        self.door = PhoneDoor(folder, settings=PhoneSettings(), name="Scratch", clock=lambda: self.now)
        for device in ("phone", "pad"):
            self.door.devices.setdefault(device, {"id": device, "name": device, "token_sha256": device, "paired_at": 1})
        self.notify = self.engine()
        for device in on:
            self.door.set_notify(device, ADDRESS if device == "phone" else OTHER)

    def engine(self) -> PhoneNotify:
        async def tree(home):
            return self.trees.get(home)

        def post(body):
            self.sent.append(body)
            return self.says

        return PhoneNotify(self.door, state=lambda item: self.states.get(item.chat, "idle"), tree=tree,
                           settings=lambda: self.settings, on_screen=lambda: self.screen, talking=lambda: self.talks,
                           clock=lambda: self.now, used=lambda: Used(self.now - self.touched, self.locked), post=post)

    def wrote(self, chat="a", door="fire") -> None:
        if door == "fire":
            self.touched = self.now
        self.notify.wrote(chat, door)

    def happens(self, kind="finished", chat="a", **facts) -> None:
        if kind == "needsInput":
            self.states[chat] = "blocked"
        self.notify.happened({"kind": kind, "home": "orca", "chat": chat, "at": int(self.now * 1000), "hidden": False,
                              "host": "local", "title": "A secret plan", "question": "May I?", **facts})

    async def passes(self, seconds: float) -> None:
        for _ in range(int(seconds // 5)):
            self.now += 5
            await self.notify.look()

    @property
    def kinds(self) -> list[str]:
        return [body["kind"] for body in self.sent]


@pytest.fixture
def world(tmp_path, monkeypatch):
    monkeypatch.setenv("FIRE_NOTIFY_URL", "http://127.0.0.1:9/")
    return World(tmp_path)


def run(story):
    asyncio.run(story)


def test_nothing_is_kept_or_sent_before_a_phone_turns_it_on(tmp_path):
    async def story():
        w = World(tmp_path, on=())
        w.wrote()
        w.happens()
        w.happens("needsInput", "b")
        assert w.notify._task is None and not w.notify.policies and not w.notify.asked
        await w.passes(AWAY_S * 2)
        assert not w.sent and not w.notify.path.exists()

    run(story())


def test_the_answer_to_the_person_once_they_are_away(world):
    async def story():
        world.wrote()
        await world.passes(60)
        world.happens()
        await world.passes(AWAY_S - 90)
        assert not world.sent  # not away yet
        await world.passes(120)
        assert world.kinds == ["finished"]
        # The address, a number and a kind: no words, no names, no chat.
        assert set(world.sent[0]) == {"to", "number", "kind"} and world.sent[0]["to"] == ADDRESS
        number = world.sent[0]["number"]
        assert world.notify.open(number, "phone") == {"home": "orca", "chat": "a"}
        assert world.notify.open(number, "pad") is None and world.notify.open("0" * 32, "phone") is None
        world.happens()  # an agent wrote to this chat and it answered that
        await world.passes(AWAY_S)
        assert len(world.sent) == 1

    run(story())


def test_a_locked_screen_is_away_sooner(world):
    async def story():
        world.wrote()
        world.locked = True
        await world.passes(10)
        world.happens()
        await world.passes(LOCKED_S + 40)
        assert world.kinds == ["finished"]

    run(story())


def test_a_computer_that_does_not_say_has_the_person_at_it_until_it_is_locked(world):
    async def story():
        locked = False
        world.notify.used = lambda: Used(None, locked)
        world.wrote()
        world.happens()
        await world.passes(AWAY_S * 2)
        assert not world.sent
        locked = True
        world.wrote()
        await world.passes(5)
        world.happens()
        await world.passes(LOCKED_S * 2)
        assert world.kinds == ["finished"]

    run(story())


def test_helpers_and_chats_between_agents_send_nothing_but_their_questions_do(world):
    async def story():
        await world.passes(AWAY_S)
        world.happens(chat="worker")
        world.happens("error", "worker")
        await world.passes(AWAY_S)
        assert not world.sent
        world.happens("needsInput", "worker")
        await world.passes(60)
        assert world.kinds == ["needs-you"]

    run(story())


def test_coming_back_or_opening_the_chat_sends_nothing(world):
    async def story():
        world.wrote()
        await world.passes(10)
        world.happens()
        await world.passes(300)
        world.touched = world.now
        await world.passes(AWAY_S * 2)
        assert not world.sent
        world.wrote()
        await world.passes(10)
        world.happens()
        world.screen = {"a"}
        world.door._connected = {"phone"}
        await world.passes(AWAY_S * 2)
        world.door._connected, world.screen = set(), set()
        await world.passes(AWAY_S)
        assert not world.sent

    run(story())


def test_a_chat_on_a_phone_that_was_put_away_is_not_looked_at(world):
    async def story():
        world.touched = world.now - 3600
        world.wrote(door="phone")
        world.door._connected, world.screen = {"phone"}, {"a"}  # the line of an app put away stays open a while
        world.notify.put_away.add("phone")
        await world.passes(5)
        world.happens()
        await world.passes(60)
        assert world.kinds == ["finished"]
        world.door.set_notify("phone", None)
        assert not world.notify.put_away

    run(story())


def test_nothing_during_a_voice_conversation_on_the_phone(world):
    async def story():
        world.wrote(door="phone")
        world.touched = world.now - 3600
        world.door._connected, world.talks = {"phone"}, True
        await world.passes(5)
        world.happens()
        await world.passes(600)
        assert not world.sent
        world.talks = False
        await world.passes(60)
        assert world.kinds == ["finished"]

    run(story())


def test_a_message_sent_from_the_phone_is_nobody_at_the_computer(world):
    async def story():
        world.touched = world.now - 3600
        world.wrote(door="phone")
        await world.passes(5)
        world.happens()
        await world.passes(60)
        assert world.kinds == ["finished"]

    run(story())


def test_several_chats_become_one_and_needs_you_goes_first(world):
    async def story():
        for chat in "abc":
            world.wrote(chat)
        world.touched = world.now - 3600
        world.notify.here = float("-inf")
        await world.passes(5)
        world.happens(chat="a")
        world.happens(chat="b")
        await world.passes(10)
        world.happens("needsInput", "c")
        await world.passes(120)
        assert world.kinds == ["needs-you"]
        assert world.notify.open(world.sent[0]["number"], "phone")["chat"] == "c"

    run(story())


def test_finished_keeps_its_distance_and_a_chat_keeps_its_number(world):
    async def story():
        world.touched = world.now - 3600
        world.wrote("a", "phone")
        await world.passes(5)
        world.happens(chat="a")
        await world.passes(60)
        first = world.now
        world.wrote("a", "phone")
        world.wrote("b", "phone")
        await world.passes(5)
        world.happens(chat="b")
        world.happens(chat="a")
        await world.passes(60)
        assert len(world.sent) == 1
        await world.passes(GAP_S)
        assert len(world.sent) == 2 and world.now - first >= GAP_S
        world.wrote("a", "phone")
        await world.passes(5)
        world.happens(chat="a")
        await world.passes(GAP_S + 60)
        assert world.sent[-1]["number"] == world.sent[0]["number"]  # the phone puts the newer over the older

    run(story())


def test_a_chat_that_works_on_isnt_finished_and_an_answered_question_is_gone(world):
    async def story():
        world.touched = world.now - 3600
        world.wrote("a", "phone")
        await world.passes(5)
        world.happens(chat="a")
        world.states["a"] = "working"
        world.happens("needsInput", "b")
        world.states["b"] = "working"
        await world.passes(600)
        assert not world.sent
        world.states["a"] = "idle"
        await world.passes(60)
        assert world.kinds == ["finished"]

    run(story())


@pytest.mark.parametrize("settings, facts, sent", [
    ({"finished": False}, {}, False), ({"apps": {"orca": False}}, {}, False), ({"hosts": {"local": False}}, {}, False),
    ({}, {"hidden": True}, False), ({"notifyHidden": True}, {"hidden": True}, True), ({"needsInput": False}, {}, True),
])
def test_the_switches_of_the_computer_count(world, settings, facts, sent):
    async def story():
        world.settings = {**world.settings, **settings}
        world.touched = world.now - 3600
        world.wrote("a", "phone")
        await world.passes(5)
        world.happens(**facts)
        await world.passes(120)
        assert bool(world.sent) is sent

    run(story())


def test_a_workspace_out_of_the_list():
    def tree(row=None, **preferences):
        return {"projects": [{"repo": "r", "workspaces": [{"children": [{"chats": [{"sessionId": "a"}], **(row or {})}]}]}],
                "sidebar": {"preferences": preferences}}

    assert not workspace_hidden(tree(), "a") and not workspace_hidden(None, "a") and not workspace_hidden(tree(), "b")
    assert workspace_hidden(tree({"archived": True}), "a") and workspace_hidden(tree({"chats": [], "hidden": [
        {"sessionId": "a"}]}), "a")
    assert workspace_hidden(tree({"automation": True}, hideAutomationGeneratedWorkspaces=True), "a")
    assert not workspace_hidden(tree({"automation": True}), "a")
    assert workspace_hidden(tree(filterRepoIds=["other"]), "a") and not workspace_hidden(tree(filterRepoIds=["r"]), "a")


def test_too_late_is_never(world):
    async def story():
        world.wrote()
        await world.passes(5)
        world.happens()
        world.states["a"] = "working"
        await world.passes(EXPIRES_S + 10)
        world.states["a"] = "idle"
        await world.passes(AWAY_S)
        assert not world.sent

    run(story())


def test_a_dead_address_is_forgotten_and_a_failed_send_not_repeated(world):
    async def story():
        world.touched = world.now - 3600
        world.says = 502
        world.happens("needsInput", "a")
        await world.passes(600)
        assert len(world.sent) == 1 and world.notify.addresses()
        world.says = 410
        world.happens("needsInput", "b")
        await world.passes(60)
        assert len(world.sent) == 2 and not world.notify.addresses()
        assert ADDRESS not in world.door.devices_path.read_text() and not world.notify.path.exists()
        world.happens("needsInput", "c")
        await world.passes(600)
        assert len(world.sent) == 2

    run(story())


def test_off_and_removed_leave_nothing_and_on_survives_a_restart(world):
    async def story():
        world.door.set_notify("pad", OTHER)
        world.touched = world.now - 3600
        world.happens("needsInput", "a")
        await world.passes(60)
        assert {body["to"] for body in world.sent} == {ADDRESS, OTHER}
        number = next(body["number"] for body in world.sent if body["to"] == ADDRESS)
        world.door = PhoneDoor(world.door.folder, settings=PhoneSettings(), name="Scratch", clock=lambda: world.now)
        world.notify = world.engine()
        assert world.notify.open(number, "phone")["chat"] == "a"
        assert all("notify" not in row for row in world.door.listed())
        world.happens("needsInput", "b")
        world.door.set_notify("phone", None)
        assert world.notify.open(number, "phone") is None and set(world.notify.policies) == {"pad"}
        world.door.revoke("pad")
        assert not world.notify.addresses() and not world.notify.path.exists()
        saved = world.door.devices_path.read_text()
        assert ADDRESS not in saved and OTHER not in saved
        before = len(world.sent)
        await world.passes(600)
        assert len(world.sent) == before

    run(story())


def test_a_phone_turned_off_while_anothers_goes_out_gets_nothing(world):
    async def story():
        world.door.set_notify("pad", OTHER)
        world.touched = world.now - 3600
        send = world.notify.post

        def post(body):
            world.door.devices["pad"].pop("notify", None)
            return send(body)

        world.notify.post = post
        world.happens("needsInput", "a")
        await world.passes(60)
        assert [body["to"] for body in world.sent] == [ADDRESS]

    run(story())


def test_no_address_or_chat_in_the_log(world, caplog):
    async def story():
        world.touched = world.now - 3600
        world.happens("needsInput", "a-chat-id")
        await world.passes(60)
        assert world.sent

    with caplog.at_level("DEBUG"):
        run(story())
    said = "\n".join(record.getMessage() for record in caplog.records if record.name.startswith("fire_engine"))
    assert "needs-you" in said and ADDRESS not in said and "a-chat-id" not in said


def test_without_a_server_nothing_is_offered(monkeypatch):
    monkeypatch.setenv("FIRE_NOTIFY_URL", "")
    assert phone_notify.server() == "" and phone_notify._post({}) == 0


def test_fires_own_server_is_the_one_in_services(monkeypatch):
    monkeypatch.delenv("FIRE_NOTIFY_URL")
    name = re.search(r'"name": "([a-z-]+)"', (ROOT / "services/notify/wrangler.jsonc").read_text())[1]
    assert re.fullmatch(rf"https://{name}\.[a-z-]+\.workers\.dev/", phone_notify.server())


def test_a_made_up_server_gets_exactly_three_things(monkeypatch):
    import http.server
    import threading

    got = []

    class Server(http.server.BaseHTTPRequestHandler):
        def do_POST(self):
            got.append((dict(self.headers), json.loads(self.rfile.read(int(self.headers["Content-Length"])))))
            self.send_response(410)
            self.end_headers()

        def log_message(self, *args):
            pass

    server = http.server.HTTPServer(("127.0.0.1", 0), Server)
    threading.Thread(target=server.handle_request, daemon=True).start()
    monkeypatch.setenv("FIRE_NOTIFY_URL", f"http://127.0.0.1:{server.server_port}/")
    body = {"to": ADDRESS, "number": "0" * 32, "kind": "finished"}
    assert phone_notify._post(body) == 410
    server.server_close()
    assert got[0][1] == body and got[0][0]["User-Agent"] == "Fire"
    assert phone_notify._post(body) == 0  # nobody there
