"""Hermes' chats on Hermes' own gateway, through Fire's own bridge: what its ACP doesn't carry, a lost connection, and the
gateway itself left alone or ended.

In the gate a made-up gateway answers (fake_apps/made_up_gateway.py), with turns a real Hermes had
(recordings/hermes-gateway.json). Outside it the same tests run the real app from a scratch home against a made-up model:

    REAL_ACP_APPS=<apps.json> .venv/bin/python -m pytest engine/tests/test_hermes_gateway.py
"""
from __future__ import annotations

import asyncio
import base64
import contextlib
import json
import os
import shutil
import signal
import sqlite3
import subprocess
import time
import uuid
from pathlib import Path

import pytest
import websockets

import real_acp_apps
from fire_engine import connection_features, window_mcp
from fire_engine.chat_lifecycle import CloseNeedsConfirm
from fire_engine.connections import LIBRARY_DIR, SHIPPED, Library
from fire_engine.homes.chat import HomesChat
from fire_engine.homes.layers import Layers
from fire_engine.homes.supervisor import Homes
from fire_engine.orca_chat import OrcaCallError
from fire_engine.queue_routes import body_fingerprint
from test_acp_bridge import _new_chat
from test_acp_groups import PNG
from test_acp_recordings import NOTES, REAL, RISKY, Play, drawn, made_up_model, play_all, text
from test_agent_cards import _asked, _item, _said
from test_connections import _shipped, _until, _with_env, root  # noqa: F401 - root is a fixture

pytestmark = pytest.mark.skipif(bool(REAL) and "hermes" not in REAL, reason="no hermes in REAL_ACP_APPS")


class Fire:
    """One run of Fire's engine part with Hermes connected."""

    def __init__(self, world, homes):
        self.world, self.homes = world, homes
        self.chats, self.layers = HomesChat(object(), homes), Layers(homes)
        self.chats.layers = self.layers

    async def new(self):
        return await _new_chat(self.homes, "hermes", self.world.work)

    async def rows(self, chat):
        return drawn(await self.chats.history(chat, 0))

    async def said(self, chat):
        return [row for row in await self.rows(chat) if row[0] in ("user", "assistant")]

    async def idle(self, chat, seconds=30):
        for _ in range(int(seconds * 20)):
            page = await self.chats.history(chat, 0)
            if not page["working"] and not page["queuedMessages"]:
                return page
            await asyncio.sleep(0.05)
        raise AssertionError(f"still working: {json.dumps(page)[-2000:]}")

    async def say(self, chat, words, **more):
        receipt = await self.chats.send(chat, words, **more)
        assert receipt.ok, receipt.error
        return receipt

    async def turn(self, chat, words, **more):
        """Say it, allow what Hermes asks about on the way, and wait for the end."""
        before = len((await self.chats.history(chat, 0))["items"])
        await self.say(chat, words, **more)
        for _ in range(600):
            page = await self.chats.history(chat, 0)
            if not page["working"] and not page["queuedMessages"]:
                return page["items"][before:]
            if card := next((item for item in page["items"] if item["itemId"] in page["actionablePromptIds"]), None):
                with contextlib.suppress(OrcaCallError):  # answered a moment ago
                    await self.chats.respond_approval(chat, card["itemId"], card["revision"], "allow_once")
            await asyncio.sleep(0.05)
        raise AssertionError(f"never ended: {json.dumps(page)[-2000:]}")

    async def picture(self, chat):
        started = await self.layers.upload("Start", chat, {"name": "dot.png", "byteLength": len(PNG)})
        await self.layers.upload("Append", chat, {"uploadId": started["uploadId"], "offset": 0, "contentBase64": base64.b64encode(PNG).decode()})
        return (await self.layers.upload("Commit", chat, {"uploadId": started["uploadId"]}))["path"]

    async def queue(self, chat):
        page = await self.chats.history(chat, 1)
        return [card["body"]["blocks"][0]["text"] for card in page["queuedMessages"]]

    async def queued(self, chat, *words):
        """The queue reads like this, as soon as Hermes has said so."""
        for _ in range(100):
            if (found := await self.queue(chat)) == list(words):
                return
            await asyncio.sleep(0.05)
        raise AssertionError(f"the queue: {found}, not {list(words)}")

    def summary(self, chat):
        return self.homes.connected("hermes").link.sessions["ahp-session:/" + chat.partition("~")[2]]

    async def listed(self, title, seconds=15):
        """A chat Hermes has, by its name."""
        def find():
            return next((f"hermes~{uri.removeprefix('ahp-session:/')}" for uri, row in self.homes.connected("hermes").link.sessions.items()
                         if row.get("title") == title), None)
        return await _until(find, seconds, f"the chat {title!r} in the list")


class World:
    def __init__(self, root, model):
        self.root, self.work = root, root / "work"
        self.program, self.env, _ = real_acp_apps.install("hermes", root / "app", self.work, model)
        self.home = root / "app" / "home" / "hermes"
        self.first = True

    def acp_only(self):
        """The same Hermes as one from before the gateway: it knows no ``gateway attach``."""
        path = self.program.with_name("hermes-before")
        path.write_text(f"#!/bin/sh\ncase \" $* \" in *\" gateway \"*) echo \"hermes: invalid choice: 'gateway'\" >&2; exit 2 ;; esac\n"
                        f"exec '{self.program}' \"$@\"\n")
        path.chmod(0o700)
        return path

    @contextlib.asynccontextmanager
    async def fire(self, program=None):
        library = Library(self.root, shipped=_shipped("hermes", str(program or self.program)))
        homes = Homes(self.root, self.root / "engine-state", tick_s=0.05, library=library)
        await homes.start()
        try:
            if self.first:
                assert library.connect("hermes")[0] == 200
                self.first = False
            _with_env(self.root, "hermes", **{SHIPPED["hermes"].program_env: str(program or self.program)}, **self.env)
            await _until(lambda: homes.connected("hermes"), 60, "Hermes connected")
            yield Fire(self, homes)
        finally:
            await homes.close()

    def attach(self, *flags):
        done = subprocess.run([str(self.program), "gateway", "attach", "--json", *flags], capture_output=True, text=True, timeout=60)
        return json.loads(done.stdout.strip().splitlines()[-1])

    def gateway(self):
        """The process number of the gateway of this scratch home, while it runs."""
        with contextlib.suppress(OSError, ValueError, KeyError, TypeError):
            pid = int(json.loads((self.home / "gateway_state.json").read_text())["pid"])
            os.kill(pid, 0)
            return pid
        return None

    def cut(self):
        """Every connection to the gateway is lost, once."""
        flag = self.root / "app" / "gateway.jsonl.cut"
        flag.touch()
        time.sleep(0.3)
        flag.unlink()

    def impatient(self, seconds):
        """Hermes waits this long for the user's answer, instead of 90 seconds for a question and 300 for an approval."""
        settings = self.home / "config.yaml"
        if settings.exists():
            text = settings.read_text().replace("approvals:\n", f"agent:\n  clarify_timeout: {seconds}\napprovals:\n  timeout: {seconds}\n")
            settings.write_text(text)
        else:  # the made-up one
            self.home.mkdir(parents=True, exist_ok=True)
            (self.home / "waits").write_text(str(seconds))

    def hold(self, *words):
        """The made-up gateway holds back every message with one of these in it; none: it lets all go. The real one goes on."""
        if not REAL:
            file = self.home / "held"
            file.with_suffix(".new").write_text(json.dumps(words))
            file.with_suffix(".new").replace(file)

    def asked(self, method):
        """What Fire asked of the gateway by this name."""
        return [message["params"] for who, message in self.frames() if who == "fire" and message.get("method") == method]

    def frames(self):
        """What went over the gateway: (who, message), in order."""
        lines = (self.root / "app" / "gateway.jsonl").read_text().splitlines()
        return [(row["from"], row["message"]) for row in map(json.loads, lines)]

    def store(self):
        return sqlite3.connect(self.home / "state.db", timeout=10)


class Other:
    """Another program on Hermes' gateway: the user's own terminal, as far as Hermes and Fire can tell."""

    def __init__(self, world):
        self.world, self.events, self.waiting = world, [], {}

    async def __aenter__(self):
        at = await asyncio.to_thread(self.world.attach, "--start")
        self.socket = await websockets.connect(at["url"], subprotocols=at["protocols"], max_size=64 << 20, ping_interval=None, proxy=None)
        self.reader = asyncio.create_task(self.read())
        await self.call("client.capabilities", server_requests=True)
        return self

    async def __aexit__(self, *_):
        self.reader.cancel()
        await self.socket.close()

    async def read(self):
        async for frame in self.socket:
            for line in frame.splitlines():
                message = json.loads(line)
                if message.get("method") == "event":
                    self.events.append(message["params"])
                elif message.get("id") in self.waiting:
                    self.waiting.pop(message["id"]).set_result(message)

    async def call(self, method, **params):
        ident = uuid.uuid4().hex
        self.waiting[ident] = answer = asyncio.get_running_loop().create_future()
        await self.socket.send(json.dumps({"jsonrpc": "2.0", "id": ident, "method": method, "params": params}))
        message = await asyncio.wait_for(answer, 30)
        assert "result" in message, message
        return message["result"]

    async def new(self, folder):
        return (await self.call("session.create", request_id=uuid.uuid4().hex, source="tui", cwd=str(folder)))["session_id"]

    async def say(self, session, words):
        return (await self.call("prompt.submit", session_id=session, text=words, submission_id=uuid.uuid4().hex))["admission_id"]

    async def done(self, number):
        for _ in range(600):
            if any(e["type"] == "message.complete" and e.get("admission_id") == number for e in self.events):
                return
            await asyncio.sleep(0.05)
        raise AssertionError("the turn in the other program never ended")


@pytest.fixture
def world(root, request):  # noqa: F811
    work = root / "work"
    (work / "notes").mkdir(parents=True)
    for name in NOTES:
        (work / "notes" / name).write_text("")
    with made_up_model(work, root / "model.jsonl") as model:
        found = World(root, model)
        try:
            yield found
        finally:
            real_acp_apps.close(root / "app")
            if os.environ.get("ACP_RAW"):
                name = request.node.name.removeprefix("test_")
                for path in (root / "app" / "gateway.jsonl", root / "logs" / "hermes.log"):
                    if path.exists():
                        shutil.copy(path, Path(os.environ["ACP_RAW"], f"hermes-{name}{path.suffix}"))


def native(world, chat):
    """Hermes' own id of a chat Fire made."""
    return next(saved["vendor"] for path in world.root.rglob("sessions.json")
                for key, saved in json.loads(path.read_text()).items() if key == chat.partition("~")[2])


def run(script, seconds=150):
    asyncio.run(asyncio.wait_for(script, seconds))


def test_the_queue_is_edited_moved_and_emptied_and_runs_in_that_order(world):
    async def script():
        async with world.fire() as fire:
            chat = await fire.new()
            await fire.say(chat, "WAVE2_A_STEER")
            await _item(fire.chats, chat, _said("Working on it"), "the reply")
            cards = {}
            for words in ("first", "second", "third"):
                cards[words] = (await fire.say(chat, words, queue=True)).queued["messageId"]
            await fire.queued(chat, "first", "second", "third")
            page = await fire.chats.history(chat, 1)

            async def write(action, card, **fields):
                await asyncio.sleep(0.3)
                return (await fire.chats.queued_message(chat, action, cards[card], fields))["value"]["status"]
            print_of = body_fingerprint(chat, page["queuedMessages"][1]["body"])
            held = (await fire.chats.queued_message(chat, "edit-hold", cards["second"], {
                "editId": "e", "action": "acquire", "expectedBodyFingerprint": print_of}))["value"]
            assert held == {"status": "held", "fingerprint": print_of}
            assert await write("update", "second", text="second, edited", expectedBodyFingerprint=print_of) == "updated"
            await fire.queued(chat, "first", "second, edited", "third")  # in its place
            assert await write("update", "second", text="again", expectedBodyFingerprint=print_of) == "changed"
            assert await write("move", "third", beforeMessageId=cards["first"]) == "moved"
            await fire.queued(chat, "third", "first", "second, edited")
            await asyncio.sleep(0.3)
            await fire.chats.queued_message(chat, "delete", cards["first"])
            await fire.queued(chat, "third", "second, edited")
            await fire.idle(chat)
            # Hermes answers the messages that wait together in one turn
            assert (await fire.said(chat))[2:] == [("user", "third"), ("user", "second, edited"), ("assistant", "Here is a short answer.")]
            assert await write("update", "first", text="too late", expectedBodyFingerprint=print_of) == "gone"
    run(script())


def test_a_stop_holds_the_queue_until_the_user_goes_on(world):
    async def script():
        async with world.fire() as fire:
            chat = await fire.new()
            await fire.say(chat, "Count from one to thirty")
            await _item(fire.chats, chat, _said("One, two"), "the count")
            await fire.say(chat, "after the stop", queue=True)
            await fire.queued(chat, "after the stop")
            await fire.chats.cancel(chat)
            await asyncio.sleep(1)
            page = await fire.chats.history(chat, 0)
            assert not page["working"] and page["queuePause"] and await fire.queue(chat) == ["after the stop"], page["queuePause"]
            await fire.chats.queued_message(chat, "resume", "")
            await fire.idle(chat)
            assert [row for row in await fire.said(chat)][-2:] == [("user", "after the stop"), ("assistant", "Here is a short answer.")]
    run(script())


def test_a_stop_right_after_a_picture_was_queued_holds_the_queue(world):
    """The picture is still on its way to Hermes when the user presses Stop, and its words go after it."""
    async def script():
        async with world.fire() as fire:
            chat = await fire.new()
            await fire.say(chat, "Count from one to thirty")
            await _item(fire.chats, chat, _said("One, two"), "the count")
            path = await fire.picture(chat)
            world.hold("image.attach_bytes")
            await fire.say(chat, "after the stop", queue=True, attachments=[{"path": path, "name": "dot.png"}])
            await _until(lambda: world.asked("image.attach_bytes"), 60, "the picture on its way")
            stopping = asyncio.create_task(fire.chats.cancel(chat))
            with contextlib.suppress(AssertionError):  # only when Fire is wrong
                await _until(lambda: world.asked("session.interrupt"), 3, "the fault")
            world.hold()
            await stopping
            await _until(lambda: world.asked("prompt.submit")[1:], 60, "its words")
            for _ in range(600):
                page = await fire.chats.history(chat, 0)
                if not page["working"] and page["queuePause"]:
                    break
                await asyncio.sleep(0.05)
            assert not page["working"] and page["queuePause"] and await fire.queue(chat) == ["after the stop"], page["queuePause"]
            assert [row for row in await fire.said(chat) if row[0] == "user"] == [("user", "Count from one to thirty")]
            await fire.chats.queued_message(chat, "resume", "")
            await _item(fire.chats, chat, _said("Here is a short answer."), "the answer")
            items = (await fire.idle(chat))["items"]
            assert text(items).count("Here is a short answer.") == 1
            assert [item["body"]["role"] for item in items if item["body"].get("role") == "user"] == ["user", "user"], "each of them once"
            assert len({sent["submission_id"] for sent in world.asked("prompt.submit")}) == 2
    run(script())


def test_a_message_sent_from_a_held_queue_is_said_once(world):
    async def script():
        async with world.fire() as fire:
            chat = await fire.new()
            await fire.say(chat, "Count from one to thirty")
            await _item(fire.chats, chat, _said("One, two"), "the count")
            cards = {words: (await fire.say(chat, words, queue=True)).queued["messageId"] for words in ("first", "second")}
            await fire.queued(chat, "first", "second")
            await fire.chats.cancel(chat)
            await asyncio.sleep(1)
            await fire.chats.queued_message(chat, "send", cards["second"])
            await fire.idle(chat)
            said = [words for who, words in await fire.said(chat) if who == "user"][1:]
            assert said == ["second", "first"], said
    run(script())


def test_a_chat_is_renamed_closed_and_opened_again(world):
    async def script():
        async with world.fire() as fire:
            chat, other = await fire.new(), await fire.new()
            for one in (chat, other):
                await fire.turn(one, "Hello")
            await fire.layers.rename(chat, "The notes")
            await _until(lambda: fire.summary(chat)["title"] == "The notes", 10, "the new name")
            with pytest.raises(OrcaCallError, match="Another Hermes chat is already called “The notes”"):
                await fire.layers.rename(other, "The notes")
            assert fire.summary(other)["title"] != "The notes"
            await fire.layers.rename(chat, "The notes")  # its own name again is no clash

            assert (await fire.layers.close(chat, stop=False))["ok"]

            opened, closed = await open_and_closed(fire)
            assert (chat in opened, other in opened, closed) == (False, True, {chat})
            await fire.layers.reopen(chat)
            opened, closed = await open_and_closed(fire)
            assert chat in opened and not closed
            await fire.turn(chat, "Hello again")

            await fire.say(chat, "Count from one to thirty")
            await _item(fire.chats, chat, _said("One, two"), "the count")
            with pytest.raises(CloseNeedsConfirm):
                await fire.layers.close(chat, stop=False)
            assert (await fire.layers.close(chat, stop=True))["stopped"]
        async with world.fire() as fire:  # Hermes keeps it: closed it stays
            await fire.listed("The notes")
            for _ in range(50):
                if (closed := (await open_and_closed(fire))[1]) == {chat}:
                    break
                await asyncio.sleep(0.1)
            assert closed == {chat}
    run(script())


async def open_and_closed(fire):
    tree = await fire.layers.fill_tree("hermes", fire.homes.tree("hermes"), max_age=0)
    places = [place for project in tree["projects"] for place in project["workspaces"]]
    return ({row["sessionId"] for place in places for row in place["chats"]},
            {row["sessionId"] for place in places for row in place.get("closed") or []})


def test_a_chat_open_in_hermes_own_terminal_is_followed_as_it_goes(world):
    async def script():
        async with world.fire() as fire, Other(world) as terminal:
            session = await terminal.new(world.work)
            await terminal.done(await terminal.say(session, "Hello"))
            await terminal.call("session.mutate", session_id=session, request_id="n", operation="rename", payload={"title": "From the terminal"},
                                **{k: v for k, v in (await fences(terminal, session)).items()})
            chat = await fire.listed("From the terminal")
            await fire.chats.history(chat, 0)
            await until_said(fire, chat, [("user", "Hello"), ("assistant", "Here is a short answer.")])

            slow = await terminal.say(session, "WAVE2_A_STEER")
            await _item(fire.chats, chat, _said("Working on it"), "the reply, while it is being written")
            assert (await fire.chats.history(chat, 0))["working"]
            await terminal.say(session, "typed in the terminal")
            await fire.queued(chat, "typed in the terminal")
            await fire.say(chat, "typed in Fire", queue=True)
            await fire.queued(chat, "typed in the terminal", "typed in Fire")
            await terminal.done(slow)
            await fire.idle(chat)
            assert [row[1] for row in await fire.said(chat) if row[0] == "user"] == ["Hello", "WAVE2_A_STEER", "typed in the terminal", "typed in Fire"]
            assert await doubles(fire, chat) == []

            await terminal.say(session, f"Run `{RISKY}`")  # asked there, answered here
            card = await _item(fire.chats, chat, lambda body: body["kind"] == "approval" and body["resolution"]["state"] == "pending", "the approval")
            await fire.chats.respond_approval(chat, card["itemId"], card["revision"], "allow_once")
            await fire.idle(chat)
            assert text((await fire.chats.history(chat, 0))["items"]).endswith("Done.")
    run(script())


async def fences(terminal, session):
    snapshot = await terminal.call("session.resume", session_id=session, omit_messages=True)
    return {"expected_revision": snapshot["revision"], "expected_generation": snapshot["execution_generation"]}


async def until_said(fire, chat, rows):
    for _ in range(600):
        if (said := await fire.said(chat)) == rows:
            return
        await asyncio.sleep(0.05)
    raise AssertionError(said)


async def doubles(fire, chat):
    """Words of the slow reply that are there twice, or missing."""
    slow = " ".join(["Working on it slowly."] * 8)
    return [row for row in await fire.said(chat) if row[0] == "assistant" and "Working" in row[1] and row[1] != slow]


def test_a_chat_begun_past_the_gateway_is_in_the_list_while_fire_is_connected(world):
    """Another Hermes program writes in the store itself: the gateway says nothing of it, and Fire's connection to it hides nothing."""
    async def script():
        async with world.fire() as fire:
            await fire.turn(await fire.new(), "Hello")
            for number in (1, 2):  # the second in the pause after the first was read
                await asyncio.sleep(3 if number == 1 else 0.5)  # nothing Fire did itself is still to be read
                told = len([1 for _, message in world.frames() if "sessions.changed" in json.dumps(message)])
                with contextlib.closing(world.store()) as store, store:
                    store.execute("INSERT INTO sessions (id, source, title, started_at, message_count) VALUES (?, 'cli', ?, ?, 2)",
                                  (f"past{number}", f"Past the gateway {number}", time.time()))
                await fire.listed(f"Past the gateway {number}")
                assert told == len([1 for _, message in world.frames() if "sessions.changed" in json.dumps(message)])
    run(script())


def test_a_question_answered_in_another_program_closes_its_card(world):
    async def script():
        async with world.fire() as fire, Other(world) as terminal:
            chat = await fire.new()
            await fire.say(chat, "WAVE2_A_QUESTION")
            await _item(fire.chats, chat, _asked("pending"), "the question")
            session = native(world, chat)
            for _ in range(2):
                for _ in range(100):
                    if prompts := (await terminal.call("session.resume", session_id=session, omit_messages=True)).get("prompts"):
                        break
                    await asyncio.sleep(0.05)
                await terminal.call("clarify.respond", session_id=session, prompt_id=prompts[0]["prompt_id"],
                                    execution_generation=prompts[0]["execution_generation"], answer="Summary")
                await asyncio.sleep(0.3)
            page = await fire.idle(chat)
            assert not page["actionablePromptIds"] and "Both answers received." in text(page["items"])
    run(script())


def test_fires_window_goes_with_every_chat_and_hermes_still_asks(world):
    """Fire gives each chat its window as a tool, at an address that is new each time Fire starts."""
    def window(port):
        world.env[window_mcp.URL_ENV] = f"http://127.0.0.1:{port}"

    async def tools(chat):
        async with Other(world) as terminal:
            return (await terminal.call("session.info", session_id=native(world, chat)))["enabled_toolsets"]

    async def asked(fire, chat):
        await fire.say(chat, "WAVE2_A_QUESTION")
        for part in ("", "heading"):
            card = await _item(fire.chats, chat, lambda body: _asked("pending")(body) and part in body["questions"][0]["question"], "the question")
            await fire.chats.respond_question(chat, card["itemId"], card["revision"], None)
        await fire.idle(chat)

    async def script():
        window(9)
        async with world.fire() as fire:
            chat = await fire.new()
            await asked(fire, chat)
            before = await tools(chat)
            assert "clarify" in before and [name for name in before if "fire_window" in name], before
        window(10)
        async with world.fire() as fire:
            assert text(await fire.turn(chat, "Hello again")) == "Here is a short answer."
            assert [name for name in await tools(chat) if "fire_window" in name]
            given = [row["params"] for who, row in world.frames() if row.get("method") == "session.mutate" and row["params"]["operation"] == "editor_mcp"]
            assert given and all('"http://127.0.0.1:10"' in json.dumps(row) for row in given), "the window at its new address"
            await asked(fire, chat)
    run(script())


def test_a_card_nobody_answers_closes_when_hermes_gives_up(world):
    world.impatient(3)

    async def script():
        async with world.fire() as fire:
            chat = await fire.new()
            for words, pending in ((f"Run `{RISKY}`", lambda body: body["kind"] == "approval" and body["resolution"]["state"] == "pending"),
                                   ("WAVE2_A_QUESTION", _asked("pending"))):
                await fire.say(chat, words)
                await _item(fire.chats, chat, pending, "the card")
                page = await fire.idle(chat, 40)
                assert not page["actionablePromptIds"]
                assert not any(pending(item["body"]) for item in page["items"]), "the card is closed"
            assert text(await fire.turn(chat, "Hello")) == "Here is a short answer."
    run(script())


def test_the_ring_gets_hermes_own_count_after_a_turn(world):
    async def script():
        async with world.fire() as fire:
            chat = await fire.new()
            await fire.turn(chat, "Hello")

            def counted():
                return (fire.summary(chat).get("_meta") or {}).get("saint-elmo/context")
            said = await _until(counted, 15, "Hermes' own count of the context")
            used = (await fire.chats.chat_options(chat))["contextUsage"]["current"]["used"]
            assert used["kind"] == "report" and used["usedTokens"] == said["usedTokens"] > 0
            assert used["windowTokens"] and [part["name"] for part in used["categories"]]
    run(script())


def test_a_picture_goes_with_the_words(world):
    async def script():
        async with world.fire() as fire:
            chat = await fire.new()
            path = await fire.picture(chat)
            rows = await fire.turn(chat, "Hello, look at this", attachments=[{"path": path, "name": "dot.png"}])
            assert text(rows) == "Here is a short answer."
        asked = [message for who, message in world.frames() if who == "fire"]
        assert [base64.b64decode(m["params"]["content_base64"]) for m in asked if m["method"] == "image.attach_bytes"] == [PNG]
        [sent] = [m["params"] for m in asked if m["method"] == "prompt.submit"]
        assert [one["mime"] for one in sent["attachments"]] == ["image/png"] and Path(sent["attachments"][0]["path"]).read_bytes() == PNG
    run(script())


@pytest.mark.skipif(not REAL, reason="the made-up Hermes has one profile")
def test_each_profile_has_its_own_chats_on_the_one_gateway(world):
    done = subprocess.run([str(world.program), "profile", "create", "second", "--clone"], capture_output=True, text=True, timeout=60)
    assert done.returncode == 0, done.stderr

    async def script():
        async with world.fire() as fire:
            chats = {}
            for profile in ("default", "second"):
                chats[profile] = (await fire.layers.start(f"hermes~group/{profile}", "hermes", model=None, effort=None))["sessionId"]
                await fire.turn(chats[profile], "Hello")
                await fire.layers.rename(chats[profile], f"In {profile}")
            for profile, folder in (("default", world.home), ("second", world.home / "profiles" / "second")):
                with contextlib.closing(sqlite3.connect(folder / "state.db")) as store:
                    titles = {title for title, in store.execute("SELECT title FROM sessions WHERE message_count > 0 AND source != 'subagent'")}
                assert titles == {f"In {profile}"}
    run(script())


def test_a_lost_connection_neither_loses_nor_doubles_words(world):
    async def script():
        async with world.fire() as fire:
            chat = await fire.new()
            await fire.say(chat, "WAVE2_A_STEER")
            await _item(fire.chats, chat, _said("Working on it"), "the reply")
            await fire.say(chat, "in the queue", queue=True)
            for _ in range(2):
                await asyncio.sleep(0.7)
                await asyncio.to_thread(world.cut)
            await fire.idle(chat)
            assert [row[1] for row in await fire.said(chat) if row[0] == "user"] == ["WAVE2_A_STEER", "in the queue"]
            assert await doubles(fire, chat) == []
            await asyncio.to_thread(world.cut)  # and with nothing running, the next words find their way
            assert text(await fire.turn(chat, "Hello")) == "Here is a short answer."

            await fire.say(chat, "WAVE2_A_QUESTION")
            await _item(fire.chats, chat, _asked("pending"), "the question")
            await asyncio.to_thread(world.cut)
            await asyncio.sleep(2)
            card = await _item(fire.chats, chat, _asked("pending"), "the question, asked again")
            await fire.chats.respond_question(chat, card["itemId"], card["revision"], None)
            card = await _item(fire.chats, chat, lambda body: _asked("pending")(body) and "heading" in body["questions"][0]["question"], "the second question")
            await fire.chats.respond_question(chat, card["itemId"], card["revision"], None)
            await fire.idle(chat)
    run(script())


@pytest.mark.parametrize("lost_again", [False, True])
def test_words_said_while_a_lost_connection_is_taken_up_are_all_there_once(monkeypatch, lost_again):
    """Hermes goes on talking between everything Fire asks; and the connection can go again in the middle of it."""
    monkeypatch.syspath_prepend(str(LIBRARY_DIR / "hermes"))
    import gateway_client

    async def script():
        client, chat, events, shown = gateway_client.HermesClient(), gateway_client.Attached("one", epoch="e", followed=True), [], []
        client.attached["one"], client.on_update = chat, lambda update: shown.append(update["update"]["content"]["text"])
        here, fails = [False], [lost_again]

        def say():
            number = len(events) + 1
            events.append({"type": "message.delta", "session_id": "one", "replay_epoch": "e", "seq": number,
                           "payload": {"text": f"{number} ", "turn_id": "t", "segment": 0}})
            if here[0]:
                client.event(events[-1])

        async def rpc(method, *, timeout=0, **asked):
            say()
            if method == "session.resume":
                here[0] = True
                answer = {"session_id": "one", "replay_epoch": "e", "last_sequence": len(events)}
            elif method == "session.events.since":
                if fails.pop() if fails else False:
                    say()
                    here[0] = False
                    raise gateway_client.ConnectionLost
                answer = {"events": events[asked["last_sequence"]:], "last_sequence": len(events), "replay_epoch": "e"}
            else:
                answer = {}
            say()
            return answer
        client.rpc, here[0] = rpc, True
        say()
        here[0] = False
        say()
        await client.rejoin_all()
        if lost_again:
            await client.rejoin_all()
        say()
        assert "".join(shown).split() == [str(number) for number in range(1, len(events) + 1)]
    asyncio.run(script())


#: What Python's ``str.splitlines`` takes for a line's end and JSON doesn't: Hermes sends them as they are, inside a string.
IN_TEXT = pytest.mark.parametrize("sign", ["\u2028", "\u2029", "\x85", " "], ids=["U+2028", "U+2029", "U+0085", "space"])


def over_a_socket(monkeypatch, frames, asks=()):
    """What a client hears and is answered when a gateway sends these frames, on a real WebSocket. A frame is its text,
    or the pieces of bytes it goes in; the first question is answered with the frame numbered "1"."""
    monkeypatch.syspath_prepend(str(LIBRARY_DIR / "hermes"))
    import gateway_client

    async def script():
        async def gateway(socket):
            if asks:
                await socket.recv()
            for frame in frames:
                await (socket.send(frame) if isinstance(frame, str) else socket.send(frame, text=True))
            await socket.wait_closed()
        client, heard = gateway_client.HermesClient(), []
        client.event = heard.append
        async with websockets.serve(gateway, "127.0.0.1", 0) as server:
            port = server.sockets[0].getsockname()[1]
            async with websockets.connect(f"ws://127.0.0.1:{port}", proxy=None) as client.socket:
                client.socket_task = client.spawn(client.read(client.socket))
                answers = [await client.rpc(method, timeout=2) for method in asks]
                with contextlib.suppress(AssertionError):
                    await _until(lambda: any(event["type"] == "last" for event in heard), 2, "the last event")
                client.closing = True
            await client.socket_task
        return heard, answers
    return asyncio.run(script())


def gateway_says(kind, text):
    return json.dumps({"jsonrpc": "2.0", "method": "event", "params": {"type": kind, "payload": {"text": text}}}, ensure_ascii=False)


@IN_TEXT
def test_an_event_with_a_line_break_of_unicode_in_its_words_arrives_as_it_was_sent(monkeypatch, sign):
    words = f"One{sign}two, caf\u00e9."
    heard, _ = over_a_socket(monkeypatch, [gateway_says("message.delta", words), gateway_says("last", "")])
    assert [event["payload"]["text"] for event in heard] == [words, ""]


@IN_TEXT
def test_an_answer_with_a_line_break_of_unicode_in_it_reaches_who_asked(monkeypatch, sign):
    words = f"One{sign}two"
    answer = json.dumps({"jsonrpc": "2.0", "id": "1", "result": {"text": words}}, ensure_ascii=False)
    _, answers = over_a_socket(monkeypatch, [answer, gateway_says("last", "")], ["session.resume"])
    assert answers == [{"text": words}]


@IN_TEXT
@pytest.mark.parametrize("end", ["\n", "\r\n"], ids=["LF", "CRLF"])
def test_lines_in_one_frame_are_told_apart_also_when_it_comes_in_pieces(monkeypatch, sign, end):
    words = [f"One{sign}two", f"three{sign}"]
    frame = "".join(said + end for said in (gateway_says("message.delta", words[0]), gateway_says("message.delta", words[1]),
                                            gateway_says("last", ""))).encode()
    inside = frame.index(sign.encode()) + 1  # in the middle of the character, where it has more than one byte
    heard, _ = over_a_socket(monkeypatch, [[frame[:9], frame[9:inside], frame[inside:-1], frame[-1:]]])
    assert [event["payload"]["text"] for event in heard] == [*words, ""]


def test_what_fire_cannot_ask_the_user_gets_a_no_at_once(monkeypatch):
    monkeypatch.syspath_prepend(str(LIBRARY_DIR / "hermes"))
    import gateway_client

    async def script():
        async def gateway(socket):
            await socket.send(json.dumps({"jsonrpc": "2.0", "id": "srq-1", "method": "sudo", "params": {"session_id": "one", "command": "sudo ls"}}))
            said.append(json.loads(await asyncio.wait_for(socket.recv(), 2)))
            await socket.close()
        client, said = gateway_client.HermesClient(), []
        async with websockets.serve(gateway, "127.0.0.1", 0) as server:
            async with websockets.connect(f"ws://127.0.0.1:{server.sockets[0].getsockname()[1]}", proxy=None) as client.socket:
                client.closing = True
                await client.read(client.socket)
        return said
    assert [(answer["id"], answer["error"]["code"]) for answer in asyncio.run(script())] == [("srq-1", -32601)]


@pytest.mark.parametrize("numbered", [True, False])
@pytest.mark.parametrize("opens", ["\n\n", ""])
def test_what_hermes_adds_to_its_reply_at_the_end_keeps_its_own_paragraph(monkeypatch, opens, numbered):
    """A model opens its reply with empty lines; Hermes counts them as it writes and leaves them out of the whole reply."""
    monkeypatch.syspath_prepend(str(LIBRARY_DIR / "hermes"))
    import gateway_client

    async def script():
        client, chat, shown = gateway_client.HermesClient(), gateway_client.Attached("one", epoch="e", followed=True), []
        client.attached["one"] = chat
        client.on_turn, client.on_update = lambda *_: False, lambda update: shown.append(update["update"].get("content", {}).get("text", ""))
        offset, whole = 0, "Added a line.\n\nNot every edit landed."
        client.event({"type": "message.start", "session_id": "one", "admission_id": "a", "payload": {}})
        for piece in (opens + "Added ", "a ", "line."):
            client.event({"type": "message.delta", "session_id": "one", "admission_id": "a",
                          "payload": {"text": piece, "turn_id": "t", "segment": 0, **({"offset": offset} if numbered else {})}})
            offset += len(piece)
        client.event({"type": "message.complete", "session_id": "one", "admission_id": "a",
                      "payload": {"text": whole, "outcome": "completed"}})
        assert "".join(shown) == whole
    asyncio.run(script())


def test_a_gateway_that_died_is_started_again_and_the_chat_goes_on(world):
    async def script():
        async with world.fire() as fire:
            chat = await fire.new()
            await fire.turn(chat, "Hello")
            await fire.say(chat, "Count from one to thirty")
            await _item(fire.chats, chat, _said("One, two"), "the count")
            os.kill(world.gateway(), signal.SIGKILL)
            page = await fire.idle(chat, 60)
            ended = [item["body"] for item in page["items"] if item["body"]["kind"] == "turn"]
            assert ended[-1]["state"] != "running", ended
            assert text(await fire.turn(chat, "Hello again")) == "Here is a short answer."
            print(await fire.rows(chat))
    run(script())


def test_a_helper_has_its_own_chat_under_the_one_it_works_for(world):
    async def script():
        async with world.fire() as fire:
            chat = await fire.new()
            await fire.turn(chat, "WAVE2_A_DELEGATE")
            helper = await fire.listed("Subagent: HELPER counts the notes")
            work = (await _until(lambda: (fire.summary(chat).get("_meta") or {}).get("saint-elmo/childWork"), 20, "the helper's row"))
            assert ["ahp-session:/" + helper.partition("~")[2]] == [row.get("chat") for row in work.values()]
            crew = (await fire.chats.home_crews("hermes", max_age=0))
            assert helper in json.dumps(crew.get(chat)), crew
            rows = {c["sessionId"]: c.get("under") for p in fire.homes.tree("hermes")["projects"] for w in p["workspaces"] for c in w["chats"]}
            assert (rows[chat], rows[helper]) == (None, chat), "its row is under that chat, and never by itself"
            assert await fire.chats.read_only_reason(helper)
            for _ in range(100):
                said = await fire.said(helper)
                if len(said) > 1:
                    break
                await asyncio.sleep(0.1)
            assert said[0][0] == "user" and "HELPER counts the notes" in said[0][1] and said[-1] == ("assistant", "Here is a short answer.")
            assert not (await fire.chats.send(helper, "Hello")).ok
            for _ in range(200):  # Hermes tells its agent that the helper is done: a line of its own, not the user's words
                if notes := [row for row in await fire.rows(chat) if row[0] == "system"]:
                    break
                await asyncio.sleep(0.05)
            await fire.idle(chat)
            assert notes == [("system", "Subagent Task Completed: HELPER counts the notes")]
            assert [row for row in await fire.rows(chat) if row[0] == "user"] == [("user", "WAVE2_A_DELEGATE")]
            rows = await fire.rows(chat)
        async with world.fire() as fire:  # read from Hermes again, both of them
            assert (await fire.rows(chat))[:len(rows)] == rows
            assert await fire.listed("Subagent: HELPER counts the notes") == helper
            await until_said(fire, helper, said)
    run(script())


def test_a_chat_with_a_messaging_app_is_only_read(world):
    async def script():
        async with world.fire() as fire:
            await fire.turn(await fire.new(), "Hello")  # Hermes makes its store with its first chat
        now = time.time()
        with contextlib.closing(world.store()) as store, store:
            store.execute("INSERT INTO sessions (id, source, title, started_at, message_count, user_id) VALUES ('tg1', 'telegram', 'With a friend', ?, 2, 'made-up')", (now,))
            store.executemany("INSERT INTO messages (session_id, role, content, timestamp) VALUES ('tg1', ?, ?, ?)",
                              [("user", "Are you there?", now), ("assistant", "I am.", now)])
        async with world.fire() as fire:
            chat = await fire.listed("With a friend")
            await until_said(fire, chat, [("user", "Are you there?"), ("assistant", "I am.")])
            assert await fire.chats.read_only_reason(chat)
            assert not (await fire.chats.send(chat, "Hello")).ok
            for change in (fire.layers.close(chat, stop=True), fire.layers.rename(chat, "Mine")):
                with pytest.raises(OrcaCallError):
                    await change
            with contextlib.closing(world.store()) as store:
                assert store.execute("SELECT source, title, message_count FROM sessions WHERE id = 'tg1'").fetchone() == ("telegram", "With a friend", 2)
    run(script())


def test_a_chat_made_over_acp_goes_on_over_the_gateway(world):
    async def script():
        async with world.fire(world.acp_only()) as fire:
            chat = await fire.new()
            await fire.turn(chat, "WAVE2_A_FILE_CHANGE")
            await fire.chats.set_chat_option(chat, "model", (await fire.chats.chat_options(chat))["models"][-1]["id"])
            await fire.turn(chat, "Hello")
            before, title = await fire.rows(chat), fire.summary(chat)["title"]
            chosen = settings(await fire.chats.chat_options(chat))
        async with world.fire() as fire:
            assert fire.summary(chat)["title"] == title
            assert await fire.rows(chat) == before
            assert text(await fire.turn(chat, "Hello again")) == "Here is a short answer."
            assert settings(await fire.chats.chat_options(chat)) == chosen
            assert (await fire.rows(chat))[:len(before)] == before
            assert world.gateway()
    run(script())


def test_a_hermes_without_the_gateway_has_all_it_had_over_acp(world):
    features = connection_features.load(LIBRARY_DIR / "hermes" / "features.json")
    known = {name: answer == "yes" for section in connection_features.SECTIONS for name, (answer, _) in features[section].items()}

    async def script():
        async with world.fire(world.acp_only()) as fire:
            chat = await fire.new()
            got, _ = await play_all(Play(fire.homes, "hermes", chat), {name for name, on in known.items() if on and name != "questions"})
            assert world.gateway() is None or REAL  # its ACP has one of its own
            offered = fire.homes.connected("hermes").link.client.profile
            assert not {"queueEdit", "rename", "closeReopen", "crew"} & set(json.dumps(offered).split('"')), offered
            assert not (known.keys() & got.keys()) - {name for name in got if got[name] == known[name]}, got
    run(script())


def settings(options):
    return {"model": options.get("model"), "effort": options.get("effort"), "settings": {row["key"]: row.get("value") for row in options.get("settings") or []}}


def test_what_fire_started_ends_with_fire_and_the_users_own_stays(world):
    async def script():
        async with world.fire() as fire:
            assert world.gateway() is None, "opening Fire starts nothing"
            chat = await fire.new()
            await fire.turn(chat, "Hello")
            assert world.gateway()
            await fire.say(chat, "Count from one to thirty")  # still going when Fire closes
            await _item(fire.chats, chat, _said("One, two"), "the count")
        await _until(lambda: world.gateway() is None, 15, "the gateway Fire started to end")
        async with Other(world) as terminal:
            session = await terminal.new(world.work)
            theirs = world.gateway()
            async with world.fire() as fire:
                await fire.turn(await fire.new(), "Hello")
            await asyncio.sleep(1)
            assert world.gateway() == theirs
            await terminal.done(await terminal.say(session, "Hello"))
        async with world.fire() as fire:  # started by Fire, and then the user's terminal came too
            chat = await fire.new()
            async with Other(world):
                mine = world.gateway()
                await fire.turn(chat, "Hello")
                await fire.homes.close()
                await asyncio.sleep(1)
                assert world.gateway() == mine
    run(script())


def test_an_attached_files_path_is_this_systems_own(monkeypatch):
    from types import SimpleNamespace

    from connections.hermes import gateway_client
    from fire_engine import desktop_paths

    chat, block = SimpleNamespace(id="c"), {"type": "resource_link", "name": "a.txt", "uri": "file:///C:/work/a%20b.txt"}
    monkeypatch.setattr(gateway_client, "path_from_uri", desktop_paths.from_uri)
    owner = next(value for value in vars(gateway_client).values() if isinstance(value, type) and "content" in vars(value))
    words, _ = asyncio.run(owner.content(SimpleNamespace(), chat, [block]))
    assert words == "[Attached file: a.txt](C:/work/a b.txt)"
