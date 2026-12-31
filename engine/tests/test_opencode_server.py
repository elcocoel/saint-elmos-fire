"""OpenCode's chats over its own server: the whole of ``test_acp_recordings.py`` again, and what its ACP doesn't carry.

In the gate the app is ``fake_apps/recorded_opencode.py``: a server that behaves as OpenCode's does and says what the real
one was recorded saying (recordings/opencode/<version>.json). The same tests run on the real app, from a scratch home and
against a made-up model, and write down what it said:

    REAL_OPENCODE=<{"2.6.7": "/scratch/opencode", ...}.json> OPENCODE_RAW=<folder> .venv/bin/python -m pytest engine/tests/test_opencode_server.py
"""
from __future__ import annotations

import asyncio
import contextlib
import json
import os
import signal
import socket
import subprocess
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from types import SimpleNamespace

import pytest

import opencode_worlds
from conftest import own_port
from fire_engine import connection_features
from fire_engine.connections import LIBRARY_DIR, Library
from fire_engine.homes.layers import Layers
from fire_engine.homes.supervisor import Homes
from test_acp_bridge import _new_chat
from test_acp_recordings import NOTES, Play, drawn, made_up_model, old_rows, play_all, text
from test_agent_cards import _asked, _item, _said
from test_image_shrink import screenshot_png
from test_connections import _shipped, _until, _with_env, root  # noqa: F401 - root is a fixture

APP = "opencode"
FEATURES = LIBRARY_DIR / APP / "features.json"


class World:
    """One user's machine: OpenCode in a scratch home, the made-up model, and Fire, started as often as a test needs."""

    def __init__(self, root, version):  # noqa: F811
        self.root, self.version = root, version
        self.work, self.home = root / "work", root / "app" / "home"
        (self.work / "notes").mkdir(parents=True)
        for name in NOTES:
            (self.work / "notes" / name).write_text("")
        self.homes = self.library = None
        self.processes = []

    def install(self, model, **settings):
        self.program, self.env, self.launched = opencode_worlds.install(self.version, self.root / "app", self.work, model, **settings)

    async def fire(self):
        self.library = Library(self.root, shipped=_shipped(APP, str(self.program)))
        self.homes = Homes(self.root, self.root / "engine-state", tick_s=0.05, library=self.library)
        await self.homes.start()
        if not (self.root / "homes" / f"{APP}.json").exists():
            assert self.library.connect(APP)[0] == 200
        _with_env(self.root, APP, **self.env)
        await _until(lambda: self.homes.connected(APP), 60, "OpenCode connected")
        return self

    async def quit(self):
        homes, self.homes = self.homes, None
        if homes:
            await homes.close()

    async def new(self):
        return Play(self.homes, APP, await _new_chat(self.homes, APP, self.work))

    def play(self, chat):
        return Play(self.homes, APP, chat)

    @property
    def sessions(self):
        return self.homes.connected(APP).link.sessions

    def row(self, chat):
        return self.sessions["ahp-session:/" + chat.partition("~")[2]]

    async def listed(self, vendor):
        """The chat of one of the app's own sessions, once Fire lists it."""
        def found():
            return next((f"{APP}~{key.removeprefix('ahp-session:/')}" for key, row in self.sessions.items()
                         if (row.get("_meta") or {}).get("saint-elmo/agentRef", {}).get("id") == vendor), None)
        return await _until(found, 60, f"the session {vendor} in the list")

    def vendor(self, chat):
        return self.row(chat)["_meta"]["saint-elmo/agentRef"]["id"]

    async def service(self):
        """The background service the user's own OpenCode windows start and share."""
        port = own_port()  # or two at once (or the one of whoever runs this) would meet on one port
        process = subprocess.Popen([str(self.program), "serve", "--service", "--port", str(port)], cwd=self.work, env={**os.environ, **self.env},
                                   stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        self.processes.append(process)
        note = self.home / ".local/state/opencode/service.json"
        await _until(note.exists, 60, "the user's service")
        from native import Native
        said = json.loads(note.read_text())
        window = Native(said["url"], said.get("password") or "")
        await _until(lambda: self.alive(said["pid"]), 60, "the service's process")
        return window, said["pid"]

    def pieces(self, most):
        """The recorded app's turns say this many pieces of text and wait there; None: they go on. The real one goes on."""
        file = self.home / ".recorded-opencode-pieces"
        if most is None:
            return file.unlink()
        file.with_suffix(".new").write_text(str(most))
        file.with_suffix(".new").replace(file)

    async def has(self, chat, *words):
        """The app itself has these waiting. The page shows them before they are there."""
        if opencode_worlds.REAL:
            return await asyncio.sleep(1)

        def there():
            waiting = json.loads((self.home / ".recorded-opencode.json").read_text())["inbox"][self.vendor(chat)]
            return [item["payload"].get("text") for item in waiting] == list(words)
        await _until(there, 60, f"{words} in the app")

    async def told(self, chat, words, times):
        """The app itself has said these words so often, also when Fire hasn't heard it yet."""
        def said():
            messages = json.loads((self.home / ".recorded-opencode.json").read_text())["messages"][self.vendor(chat)]
            return json.dumps(messages).count(words) >= times
        if not opencode_worlds.REAL:
            await _until(said, 60, f"{words} {times} times in the app")

    def hold(self, *words):
        """The recorded app holds back every request, event and step with one of these in it; none: it lets all go. The
        real one goes on."""
        file = self.home / ".recorded-opencode-held"
        file.with_suffix(".new").write_text(json.dumps(words))
        file.with_suffix(".new").replace(file)

    def log(self, *words):
        """The lines of the recorded app's log with all of these in them."""
        file = self.home / ".recorded-opencode-log"
        return [line for line in (file.read_text().splitlines() if file.exists() else ()) if all(word in line for word in words)]

    async def logged(self, *words):
        if not opencode_worlds.REAL:
            await _until(lambda: self.log(*words), 60, f"{words} in the app's log")

    async def chance(self, *words):
        """A second for what only happens when Fire is wrong. Right, it never does, and the test goes on without it."""
        with contextlib.suppress(AssertionError):
            await _until(lambda: self.log(*words), 1, "the fault")

    @staticmethod
    def alive(pid):
        try:
            os.kill(pid, 0)
        except ProcessLookupError:
            return False
        return True

    def servers(self):
        """The servers Fire started in this world that still run."""
        return [int(pid) for pid in self.launched.with_name("pids").read_text().split() if self.alive(int(pid))]

    def close(self):
        for process in self.processes:
            if process.poll() is None:
                process.terminate()
                process.wait(10)


@pytest.fixture(params=opencode_worlds.FULL)
def world(root, request, monkeypatch):  # noqa: F811
    monkeypatch.syspath_prepend(str(LIBRARY_DIR / APP))
    made = World(root, request.param)
    with made_up_model(made.work, root / "model.jsonl", real=opencode_worlds.REAL) as model:
        made.install(model)
        try:
            yield made
        finally:
            made.close()


def run(world, script, limit=300):
    async def whole():
        try:
            return await script()
        except BaseException:
            print((world.root / "logs" / f"{APP}.log").read_text()[-6000:])  # the connection's own side of it
            raise
        finally:
            await world.quit()
    answer = asyncio.run(asyncio.wait_for(whole(), limit))
    log = (world.root / "logs" / f"{APP}.log").read_text()
    assert "Traceback" not in log, log[-6000:]
    return answer


def says(page):
    return [row for row in drawn(page) if row[0] in ("user", "assistant")]


def queued(page):
    return ["".join(block["text"] for block in card["body"]["blocks"]) for card in page["queuedMessages"]]


async def until_page(play, right, what, tries=1200):
    for _ in range(tries):
        page = await play.page()
        if right(page):
            return page
        await asyncio.sleep(0.05)
    raise AssertionError(f"never saw {what}: {drawn(page)[-8:]} queued {queued(page)} pause {page['queuePause']}")


def idle(page):
    return not page["working"]


def through(last):
    """The queue is through: its last message had its turn. Between two of them the page can be idle with nothing waiting."""
    return lambda page: idle(page) and not queued(page) and says(page)[-2:-1] == [("user", last)]


@pytest.mark.parametrize("world", opencode_worlds.VERSIONS, indirect=True)
def test_a_chat_gets_over_the_server_all_it_got_over_acp(world):
    features = connection_features.load(FEATURES)
    known = {name: answer == "yes" for section in connection_features.SECTIONS for name, (answer, _) in features[section].items()}

    async def first():
        await world.fire()
        play = await world.new()
        got, before = await play_all(play, {name for name, on in known.items() if on})
        return play.chat, got, before

    async def again():
        await world.fire()
        chat = await _until(lambda: next(iter(world.sessions), None), 30, "the old chat in the app's own list")
        play = world.play(f"{APP}~{chat.removeprefix('ahp-session:/')}")
        page = await until_page(play, lambda page: len(page["items"]) > 5, "the old chat")
        return drawn(page), text((await play.turn("Hello again"))[0])

    _, got, before = run(world, first)
    for path in world.root.rglob("sessions.json"):
        path.unlink()  # Fire's own copy goes: the chat comes from the app alone
    after, said = run(world, again)
    got["resume"] = "Here is a short answer." in said
    got["toolsInOldChats"] = old_rows(after) == old_rows(before)
    assert {name: got[name] for name in got} == {name: known[name] for name in got}, "features.json says what the chat gets"
    assert "acp" not in world.launched.read_text().split(), "it never needed ACP"
    assert not world.servers(), "Fire closed: its server is gone"
    assert "features.json is out of date" not in (world.root / "logs" / f"{APP}.log").read_text()


def test_an_approval_refused_ends_the_turn_and_one_for_always_is_not_asked_again(world):
    async def script():
        await world.fire()
        play = await world.new()

        async def risky(option):
            assert (await play.chats.send(play.chat, "Run `rm -rf ./gone`")).ok
            page = await until_page(play, lambda page: idle(page) or page["actionablePromptIds"], "the approval")
            if option:
                asked = next(item for item in page["items"] if item["itemId"] in page["actionablePromptIds"])
                await play.chats.respond_approval(play.chat, asked["itemId"], asked["revision"], option)
            page = await until_page(play, idle, "the end")
            return [item["body"]["state"] for item in page["items"] if item["body"]["kind"] == "turn"]
        assert await risky("reject") == ["interrupted"]
        assert await risky("always") == ["interrupted", "completed"]
        assert await risky(None) == ["interrupted", "completed", "completed"]
        assert (await play.chats.send(play.chat, "WAVE2_A_FILE_APPROVAL")).ok
        await until_page(play, lambda page: page["actionablePromptIds"], "the approval")
        await play.chats.cancel(play.chat)
        page = await until_page(play, idle, "the stop")
        assert not page["actionablePromptIds"], "a stopped turn asks nothing"
        assert "Here is a short answer." in text((await play.turn("Hello"))[0])
    run(world, script)


def test_the_words_beside_a_no_reach_opencode_and_stay_in_the_chat(world):
    """OpenCode takes them with the refusal (``message``): the call fails with them and the turn goes on. They are still
    there when the chat comes from the app alone."""
    words = "Move it to the archive"

    async def script():
        await world.fire()
        play = await world.new()
        assert (await play.chats.send(play.chat, "Run `rm -rf ./gone`")).ok
        page = await until_page(play, lambda page: page["actionablePromptIds"], "the approval")
        asked = next(item for item in page["items"] if item["itemId"] in page["actionablePromptIds"])
        assert asked["body"]["declineFeedback"] is True
        assert [choice["id"] for choice in asked["body"]["options"] if choice.get("words")] == ["reject"], "only the no takes words"
        await play.chats.respond_approval(play.chat, asked["itemId"], asked["revision"], "reject", words=words)
        page = await until_page(play, idle, "the end")
        assert [item["body"]["state"] for item in page["items"] if item["body"]["kind"] == "turn"] == ["completed"], "it goes on"
        return play.chat, kept(page)

    async def again():
        await world.fire()
        chat = await _until(lambda: next(iter(world.sessions), None), 30, "the old chat in the app's own list")
        play = world.play(f"{APP}~{chat.removeprefix('ahp-session:/')}")
        return kept(await until_page(play, lambda page: len(page["items"]) > 3, "the old chat"))

    def kept(page):
        return [(item["body"]["detail"] or item["body"]["title"], item["body"]["resolution"]) for item in page["items"] if item["body"]["kind"] == "approval"]
    _, live = run(world, script)
    assert live == [("rm -rf ./gone", {"state": "resolved", "selectedOptionId": "reject", "feedback": words})]
    if opencode_worlds.REAL:
        assert f"The user said no: {words}" in (world.root / "model.jsonl").read_text(), "the model read them"
    for path in world.root.rglob("sessions.json"):
        path.unlink()
    assert run(world, again) == live


@pytest.mark.skipif(not hasattr(signal, "SIGSTOP"), reason="a program can't be held still here")
def test_a_server_that_is_held_up_turns_none_of_fires_requests_away(world):
    """A busy computer lets the server wait its turn: what Fire asks meanwhile waits too, as with the real OpenCode."""
    async def script():
        window, pid = await world.service()
        os.kill(pid, signal.SIGSTOP)
        try:
            asked = [asyncio.create_task(window.ask("GET", "/api/info")) for _ in range(32)]  # as many threads as Fire asks with
            await asyncio.sleep(1)
        finally:
            os.kill(pid, signal.SIGCONT)
        assert [answer["pid"] for answer in await asyncio.gather(*asked)] == [pid] * 32

    async def whole():
        asyncio.get_running_loop().set_default_executor(ThreadPoolExecutor(32))
        await script()
    asyncio.run(asyncio.wait_for(whole(), 60))


def test_a_version_whose_server_lacks_something_a_chat_needs_keeps_acp(monkeypatch):
    monkeypatch.syspath_prepend(str(LIBRARY_DIR / APP))
    import server_client
    for version in opencode_worlds.VERSIONS:
        path = opencode_worlds.RECORDINGS / f"{version}.json"
        routes = {route: set(methods) for route, methods in json.loads(path.read_text(encoding="utf-8"))["routes"].items()}
        assert server_client.offers_chats(routes), version
        for route in server_client.NEEDED:
            assert not server_client.offers_chats({**routes, route: set()}), route


def test_a_turn_that_begins_while_its_chat_is_read_is_the_running_one(monkeypatch):
    monkeypatch.syspath_prepend(str(LIBRARY_DIR / APP))
    import server_client

    class Server:
        actives = [{}, {"ses_1": {}}]

        async def ask(self, method, path, **query):
            if path.endswith("/active"):
                return {"data": self.actives.pop(0)}
            return {"data": [{"id": "msg_1", "type": "user"}] if path.endswith("/message") else []}

    client = server_client.ServerClient("opencode")
    client.server = Server()
    read = asyncio.run(client.read(server_client.Thread(client, "ses_1", "/")))
    assert read["running"] and server_client._split(read["messages"], read["running"]) == ([], read["messages"])


def test_a_message_still_on_its_way_while_its_chat_is_read_goes_once(monkeypatch):
    """A busy computer: the chat was read before the app had the message. That says nothing about it, so it isn't sent again
    (a second /compact is an error in OpenCode). One the connection lost goes again, under the same id."""
    monkeypatch.syspath_prepend(str(LIBRARY_DIR / APP))
    import server_client
    from native import NativeError

    class Home:
        def queue_shown(self, thread):
            pass

    class Server:
        sent, reads = [], 0

        async def ask(self, method, path, body=None, **query):
            if method == "POST":
                self.sent.append(body["id"])
                if len(self.sent) == 1:
                    await self.lost.wait()
                    raise NativeError("the connection went")
                return {"data": body}
            self.reads += path.endswith("/active")
            return {"data": {} if path.endswith(("/active", "/ses_1")) else []}

    async def script():
        client, server = server_client.ServerClient("opencode"), Server()
        client.server, client.home, server.lost = server, Home(), asyncio.Event()
        thread = client.threads["ses_1"] = server_client.Thread(client, "ses_1", "/")
        thread.first = {"running": False, "session": {}, "inbox": [], "permission": [], "form": [], "messages": []}
        run = thread.run = server_client.Run("msg_1", own=True, begun=False)
        run.send = lambda: client.later(client._post(thread, run, "compact", {"id": "msg_1"}))
        run.send()
        await asyncio.sleep(0)
        thread.follow()
        thread.read_again()
        await _until(lambda: server.reads >= 2 or len(server.sent) > 1, 10, "the chat read twice")
        assert server.sent == ["msg_1"], "it was sent again while it was on its way"
        server.lost.set()
        await _until(lambda: len(server.sent) == 2, 10, "sent again after the connection went")
        assert server.sent == ["msg_1", "msg_1"] and thread.run is run
        thread.close()
    asyncio.run(script())


def test_a_stopped_turn_isnt_over_while_its_message_is_on_its_way_also_when_its_chat_is_read(monkeypatch):
    """That nothing runs yet doesn't say it won't: the turn is over once the stop has gone after the message."""
    monkeypatch.syspath_prepend(str(LIBRARY_DIR / APP))
    import server_client

    class Home:
        def queue_shown(self, thread):
            pass

        async def turn_over(self, thread):
            pass

    class Server:
        asked, reads = [], 0

        async def ask(self, method, path, body=None, **query):
            if method != "GET":
                self.asked.append((method, path.rpartition("/")[2]))
                if path.endswith("/prompt"):
                    await self.arrives.wait()
                return {"data": body}
            self.reads += path.endswith("/active")
            return {"data": {} if path.endswith(("/active", "/ses_1")) else []}

    async def script():
        client, server = server_client.ServerClient("opencode"), Server()
        client.server, client.home, server.arrives = server, Home(), asyncio.Event()
        thread = client.threads["ses_1"] = server_client.Thread(client, "ses_1", "/")
        thread.first = {"running": False, "session": {}, "inbox": [], "permission": [], "form": [], "messages": []}
        run = thread.run = server_client.Run("msg_1", own=True, begun=False)
        run.send = lambda: client.later(client._post(thread, run, "prompt", {"id": "msg_1"}))
        run.send()
        await asyncio.sleep(0)
        await client.send(method="session/cancel", params={"sessionId": "ses_1"})
        thread.follow()
        thread.read_again()
        await _until(lambda: server.reads >= 2 or thread.run is None, 10, "the chat read twice")
        assert thread.run is run and server.asked == [("POST", "prompt")], "it was over, or stopped, before it was there"
        server.arrives.set()
        assert await asyncio.wait_for(run.over, 10) == {"stopReason": "cancelled"}
        await _until(lambda: len(server.asked) == 4, 10, "the whole stop")
        assert server.asked == [("POST", "prompt"), ("POST", "interrupt"), ("DELETE", "msg_1"), ("POST", "interrupt")]
        thread.close()
    asyncio.run(script())


def test_a_turn_that_was_read_to_its_end_isnt_shown_again_by_what_was_heard_meanwhile(monkeypatch):
    """A slow read has the whole turn; its events waited for that read and come after it."""
    monkeypatch.syspath_prepend(str(LIBRARY_DIR / APP))
    import server_client

    class Home:
        def queue_shown(self, thread):
            pass

        def turn_began(self, thread, item):
            return True

        async def turn_over(self, thread):
            pass

    async def script():
        client, said = server_client.ServerClient("opencode"), []
        client.home, client.on_update = Home(), lambda update: said.append(update["update"]["content"]["text"])
        thread = client.threads["ses_1"] = server_client.Thread(client, "ses_1", "/")
        about = {"sessionID": "ses_1", "assistantMessageID": "msg_2", "ordinal": 0}
        for kind, data in (("step.started", about), ("text.started", about), ("text.delta", {**about, "delta": "A short"}),
                           ("text.ended", {**about, "text": "A short answer."}), ("execution.succeeded", {"sessionID": "ses_1"})):
            thread.heard({"id": "evt_3", "type": f"session.{kind}", "data": data})
        thread.first = {"running": False, "session": {}, "inbox": [], "permission": [], "form": [], "known": True, "messages": [
            {"id": "msg_1", "type": "user", "text": "Hello"},
            {"id": "msg_2", "type": "assistant", "finish": "stop", "content": [{"type": "text", "text": "A short answer."}]},
            {"id": "msg_3", "type": "idle", "outcome": "succeeded"}]}
        thread.follow()
        await _until(lambda: thread.queue.empty() and not thread.lock.locked(), 10, "everything heard")
        assert said == ["A short answer."] and thread.run is None
        thread.close()
    asyncio.run(script())


def test_a_turn_that_ends_while_its_chat_is_opened_is_there_once(monkeypatch):
    monkeypatch.syspath_prepend(str(LIBRARY_DIR / APP))
    import server_client

    class Home:
        def seen(self, sid):
            return None

        def settings_are(self, thread, catalog):
            pass

        def queue_shown(self, thread):
            pass

    class Server:
        async def ask(self, method, path, body=None, **query):
            if path.endswith("/message"):  # the turn begins and ends before this is answered
                thread, about = self.client.threads["ses_1"], {"sessionID": "ses_1", "assistantMessageID": "msg_2", "ordinal": 0}
                for kind, data in (("inbox.delivered", {"sessionID": "ses_1", "inboxID": "msg_1"}), ("step.started", about),
                                   ("text.started", about), ("text.ended", {**about, "text": "A short answer."}),
                                   ("execution.succeeded", {"sessionID": "ses_1"})):
                    thread.heard({"id": "evt_3", "type": f"session.{kind}", "data": data})
                return {"data": [{"id": "msg_3", "type": "idle", "outcome": "succeeded"},
                                 {"id": "msg_2", "type": "assistant", "content": [{"type": "text", "text": "A short answer."}]},
                                 {"id": "msg_1", "type": "user", "text": "Hello"}]}
            return {"data": {"location": {"directory": "/"}} if path.endswith("/ses_1") else {} if path.endswith("/active") else []}

    async def script():
        client, said = server_client.ServerClient("opencode"), []
        client.server, client.home = Server(), Home()
        client.server.client = client
        client.catalogs["/"] = server_client.forms.Catalog([], None, [], [], [], [])
        client.on_update = lambda update: said.append(update["update"])
        await client._load({"sessionId": "ses_1", "cwd": "/"})
        thread = client.threads["ses_1"]
        thread.follow()
        await _until(lambda: thread.queue.empty() and not thread.lock.locked(), 10, "everything heard")
        assert [row["content"]["text"] for row in said if "content" in row] == ["Hello", "A short answer."] and thread.run is None
        thread.close()
    asyncio.run(script())


# ── the queue: the app's own ──


async def queue(play, *words):
    for each in words:
        receipt = await play.chats.send(play.chat, each, queue=True)
        assert receipt.ok and receipt.queued, receipt
    return await until_page(play, lambda page: queued(page)[-len(words):] == list(words), "the queue")


WAYS = ("queued", "added to the turn", "sent now")


@pytest.mark.parametrize("way", WAYS)
def test_a_stop_right_after_words_were_sent_holds_the_queue(world, way):
    """The words are still on their way to the app when the user presses Stop."""
    async def script():
        await world.fire()
        play = await world.new()
        assert (await play.chats.send(play.chat, "Count from one to thirty")).ok
        await _item(play.chats, play.chat, _said("One, two"), "the count")
        both = ["First of all", "ADDED_WORDS for you"]
        page = await queue(play, *both[:2 if way == "sent now" else 1])
        await world.has(play.chat, *both[:2 if way == "sent now" else 1])
        late = ("PATCH", '"steer"') if way == "sent now" else ("POST", "ADDED_WORDS")
        world.hold(late[1])
        if way == "sent now":
            await play.chats.queued_message(play.chat, "send", page["queuedMessages"][1]["messageId"])
        else:
            assert (await play.chats.send(play.chat, both[1], queue=way == "queued")).ok
        await world.logged("hears", *late)
        stopping = asyncio.create_task(play.chats.cancel(play.chat))
        await world.chance("answers", "/interrupt")
        world.hold()
        await stopping
        await world.logged("answers", *late)
        page = await until_page(play, lambda page: idle(page) and page["queuePause"], "the pause")
        await world.logged("answers", "/interrupt")
        assert len(world.log("wakes")) <= 1, "nothing began after the stop"
        page = await until_page(play, lambda page: idle(page) and queued(page) == both, "all of it waiting")
        assert page["queuePause"] == {"reason": "cancelled"}
        assert [row for row in says(page) if row[0] == "user"] == [("user", "Count from one to thirty")]
        await play.chats.queued_message(play.chat, "resume", page["queuedMessages"][0]["messageId"])
        # the real app takes both into one turn, the recorded one gives each its own
        page = await until_page(play, lambda page: idle(page) and not queued(page) and says(page)[-1][0] == "assistant"
                                and {("user", words) for words in both} <= set(says(page)), "the end of the queue")
        assert len([row for row in says(page) if row[0] == "user"]) == 3, "each of them once"
    run(world, script)


def test_a_message_sent_right_after_another_was_removed_never_waits_again(world):
    """The app's word of the removal comes after the user pressed send, and before the app has taken that in."""
    async def script():
        await world.fire()
        play = await world.new()
        world.pieces(4)
        assert (await play.chats.send(play.chat, "WAVE2_A_STEER")).ok
        await _item(play.chats, play.chat, _said("Working on it"), "the reply")
        page = await queue(play, "First of all", "Not this one", "ADDED_WORDS for you", "Last of all")
        await world.has(play.chat, "First of all", "Not this one", "ADDED_WORDS for you", "Last of all")
        await heard(world, play, 2)
        cards = [card["messageId"] for card in page["queuedMessages"]]
        world.hold("event session.inbox.cancelled", "PATCH")
        await play.chats.queued_message(play.chat, "delete", cards[1])
        await until_page(play, lambda page: queued(page) == ["First of all", "ADDED_WORDS for you", "Last of all"], "one less")
        await play.chats.queued_message(play.chat, "send", cards[2])
        await until_page(play, lambda page: queued(page) == ["First of all", "Last of all"], "it left the queue")
        await world.logged("hears", "PATCH")
        world.hold("PATCH")
        await heard(world, play, 3)
        assert queued(await play.page()) == ["First of all", "Last of all"], "it was sent"
        world.hold()
        await world.logged("answers", "PATCH")
        await heard(world, play, 4)
        assert queued(await play.page()) == ["First of all", "Last of all"], "it was sent"
        world.pieces(None)
        page = await until_page(play, through("Last of all"), "the end of the queue")
        assert [row[1] for row in says(page) if row[0] == "user"] == ["WAVE2_A_STEER", "ADDED_WORDS for you", "First of all", "Last of all"]
    run(world, script)


@pytest.mark.parametrize("moment", ["still on its way", "just begun"])
def test_a_stop_right_after_the_first_message_stops_the_turn(world, moment):
    """The message hasn't reached the app yet, or the app has begun it and Fire hasn't heard so."""
    async def script():
        await world.fire()
        play = await world.new()
        world.hold('"text": "Count from one' if moment == "still on its way" else "event session.inbox.delivered")
        assert (await play.chats.send(play.chat, "Count from one to thirty")).ok
        await world.logged("hears" if moment == "still on its way" else "answers", "POST", "Count from one")
        if moment == "just begun":
            await world.logged("wakes")
            await world.has(play.chat)
        await until_page(play, lambda page: not idle(page), "the turn")
        stopping = asyncio.create_task(play.chats.cancel(play.chat))
        await world.chance("answers", "/interrupt")
        world.hold()
        await stopping
        page = await until_page(play, idle, "the stop")
        assert [row for row in says(page) if row[0] == "user"] == [("user", "Count from one to thirty")]
        assert (await play.chats.send(play.chat, "Hello")).ok
        page = await until_page(play, through("Hello"), "the next turn")
        assert len([row for row in says(page) if row[0] == "user"]) == 2, "each of them once"
    run(world, script)


def test_a_removed_message_never_waits_again(world):
    """The app's word that it has the message comes after the user removed it, and before its word of the removal."""
    async def script():
        await world.fire()
        play = await world.new()
        world.pieces(4)
        assert (await play.chats.send(play.chat, "WAVE2_A_STEER")).ok
        await _item(play.chats, play.chat, _said("Working on it"), "the reply")
        world.hold("event session.inbox.enqueued")
        page = await queue(play, "First of all", "Not this one", "Last of all")
        await world.has(play.chat, "First of all", "Not this one", "Last of all")
        world.pieces(8)
        await world.told(play.chat, "slowly.", 2)
        await play.chats.queued_message(play.chat, "delete", page["queuedMessages"][1]["messageId"])
        await until_page(play, lambda page: queued(page) == ["First of all", "Last of all"], "one less")
        world.hold("event session.inbox.cancelled")
        await heard(world, play, 2)
        assert queued(await play.page()) == ["First of all", "Last of all"], "it was removed"
        world.hold()
        await heard(world, play, 3)
        assert queued(await play.page()) == ["First of all", "Last of all"], "it was removed"
        world.pieces(None)
        page = await until_page(play, through("Last of all"), "the end of the queue")
        assert [row[1] for row in says(page) if row[0] == "user"] == ["WAVE2_A_STEER", "First of all", "Last of all"]
    run(world, script)


def test_a_message_sent_right_after_a_stop_isnt_stopped_by_it(world):
    """The stop took back a message that hadn't begun, and its second half is still on its way as the user sends the next."""
    async def script():
        await world.fire()
        play = await world.new()
        world.hold("begins", "DELETE")
        assert (await play.chats.send(play.chat, "Count from one to thirty")).ok
        await world.logged("wakes")
        stopping = asyncio.create_task(play.chats.cancel(play.chat))
        await world.logged("hears", "DELETE")
        world.hold("begins", "/interrupt")
        await world.logged("answers", "DELETE")
        world.pieces(1)
        world.hold("/interrupt")
        await stopping
        await until_page(play, idle, "the stop")
        await world.logged("hears", "/interrupt")
        await world.told(play.chat, '"type": "idle"', 1)  # the app found nothing to run
        assert (await play.chats.send(play.chat, "Hello")).ok
        await world.chance("answers", "POST", "Hello")
        if world.log("answers", "POST", "Hello"):
            await _until(lambda: len(world.log("wakes")) == 2, 60, "its turn")
        world.hold()
        await world.logged("answers", "/interrupt")
        await world.logged("answers", "POST", "Hello")
        world.pieces(None)
        page = await until_page(play, through("Hello"), "the next turn")
        assert text(page["items"]).endswith("Here is a short answer."), drawn(page)
    run(world, script)


def test_the_queue_goes_on_with_the_next_right_after_its_first_was_removed(world):
    """The user removes the first of a stopped queue and resumes before the app's word of the removal is there."""
    async def script():
        await world.fire()
        play = await world.new()
        assert (await play.chats.send(play.chat, "Count from one to thirty")).ok
        await _item(play.chats, play.chat, _said("One, two"), "the count")
        await queue(play, "Not this one", "First of all", "Last of all")
        await world.has(play.chat, "Not this one", "First of all", "Last of all")
        await play.chats.cancel(play.chat)
        page = await until_page(play, lambda page: idle(page) and page["queuePause"], "the pause")
        world.hold("event session.inbox.cancelled")
        await play.chats.queued_message(play.chat, "delete", page["queuedMessages"][0]["messageId"])
        page = await until_page(play, lambda page: queued(page) == ["First of all", "Last of all"], "one less")
        await play.chats.queued_message(play.chat, "resume", page["queuedMessages"][0]["messageId"])
        world.hold()
        page = await until_page(play, through("Last of all"), "the end of the queue")
        assert [row[1] for row in says(page) if row[0] == "user"] == ["Count from one to thirty", "First of all", "Last of all"]
    run(world, script)


# ── one action right after another: neither overtakes the other on its way to the app ──

COUNT = "Count from one to thirty"
HELD = pytest.mark.skipif(bool(opencode_worlds.REAL), reason="the real app can't be held at the bad moment")


async def stopped_queue(world, play, *words):
    """A turn the user stopped, and these waiting behind it."""
    assert (await play.chats.send(play.chat, COUNT)).ok
    await _item(play.chats, play.chat, _said("One, two"), "the count")
    await queue(play, *words)
    await world.has(play.chat, *words)
    await play.chats.cancel(play.chat)
    return await until_page(play, lambda page: idle(page) and page["queuePause"], "the pause")


def asked(page):
    return [row[1] for row in says(page) if row[0] == "user"]


@HELD
@pytest.mark.parametrize("way", ["queued", "added to the turn"])
@pytest.mark.parametrize("first", ["Hello", "/review Hello"], ids=["words", "a command"])
def test_words_sent_right_after_the_first_message_go_after_it(world, first, way):
    async def script():
        await world.fire()
        play = await world.new()
        world.hold('"text": "Hello"')
        assert (await play.chats.send(play.chat, first)).ok
        await world.logged("hears", "POST", '"text": "Hello"')
        assert (await play.chats.send(play.chat, "ADDED_WORDS for you", queue=way == "queued")).ok
        await world.chance("answers", "POST", "ADDED_WORDS")
        assert not world.log("hears", "POST", "ADDED_WORDS"), "they went first"
        world.hold()
        page = await until_page(play, lambda page: idle(page) and not queued(page) and len(asked(page)) == 2, "both")
        assert asked(page) == [first, "ADDED_WORDS for you"]
    run(world, script)


def test_a_command_may_take_longer_than_any_other_request(monkeypatch):
    """The app answers it once the shell lines in it are through."""
    monkeypatch.syspath_prepend(str(LIBRARY_DIR / APP))
    import server_client
    from native import Native
    monkeypatch.setitem(Native.ask.__kwdefaults__, "timeout", 0.3)

    async def script():
        async def answers(reader, writer):
            await reader.readuntil(b"\r\n\r\n")
            await asyncio.sleep(1)
            writer.write(b"HTTP/1.1 204 No Content\r\n\r\n")
            writer.close()
        async with await asyncio.start_server(answers, "127.0.0.1", 0) as server:
            client = server_client.ServerClient("opencode")
            client.server = Native(f"http://127.0.0.1:{server.sockets[0].getsockname()[1]}", "")
            run = server_client.Run(None, own=True, begun=False)
            assert await client._post(server_client.Thread(client, "ses_1", "/"), run, "command", {}) is None
            assert run.sent
    asyncio.run(script())


@HELD
def test_a_stop_ends_a_command_whose_shell_line_still_runs(world):
    async def script():
        await world.fire()
        play = await world.new()
        world.hold('"name": "review"')
        assert (await play.chats.send(play.chat, f"/review {COUNT}")).ok
        await world.logged("hears", '"name": "review"')
        await play.chats.send(play.chat, "Hello", queue=True)
        await until_page(play, lambda page: queued(page) == ["Hello"], "the queue")
        await asyncio.wait_for(play.chats.cancel(play.chat), 10)
        page = await until_page(play, lambda page: idle(page) and page["queuePause"], "the pause", 200)
        assert page["queuePause"] == {"reason": "cancelled"} and queued(page) == ["Hello"]
        await world.logged("drops", '"name": "review"')
        world.hold()
        await world.has(play.chat, "Hello")
        assert not world.log("wakes"), "nothing began after the stop"
        await play.chats.queued_message(play.chat, "resume", page["queuedMessages"][0]["messageId"])
        page = await until_page(play, through("Hello"), "the queue")
        assert asked(page) == [f"/review {COUNT}", "Hello"]
    run(world, script)


@HELD
def test_a_stop_before_the_first_message_is_ready_to_go_stops_it(world):
    """Its picture is still being made smaller."""
    async def script():
        await world.fire()
        play = await world.new()
        play.chats.layers = Layers(world.homes)
        (world.work / "big.png").write_bytes(screenshot_png(1.0))
        sending = asyncio.create_task(play.chats.send(play.chat, COUNT, attachments=[{"path": str(world.work / "big.png"), "name": "big.png"}]))
        await until_page(play, lambda page: not idle(page), "the turn")
        assert not world.log("hears", "POST", "Count from")
        await play.chats.cancel(play.chat)
        await sending
        await until_page(play, idle, "the stop", 200)
        assert not world.log("wakes"), "it went all the same"
        assert (await play.chats.send(play.chat, "Hello")).ok
        await until_page(play, lambda page: idle(page) and text(page["items"]).endswith("Here is a short answer."), "the next turn")
    run(world, script)


@HELD
def test_a_stop_right_after_a_message_in_a_stopped_queue_leaves_what_waits(world):
    async def script():
        await world.fire()
        play = await world.new()
        await stopped_queue(world, play, "Hello")
        world.hold("begins", "DELETE")
        assert (await play.chats.send(play.chat, "ADDED_WORDS for you")).ok
        await _until(lambda: len(world.log("wakes")) == 2, 60, "it woke the chat")
        stopping = asyncio.create_task(play.chats.cancel(play.chat))
        await world.logged("hears", "DELETE")
        world.hold("begins", "/interrupt")
        await world.logged("answers", "DELETE")
        world.hold("/interrupt")
        await asyncio.sleep(0.3)
        world.hold()
        await stopping
        page = await until_page(play, lambda page: idle(page) and page["queuePause"], "the pause", 200)
        assert queued(page) == ["Hello"] and "Hello" not in asked(page)
    run(world, script)


@HELD
def test_a_stop_goes_through_when_the_connection_breaks_as_it_takes_the_message_back(world):
    async def script():
        await world.fire()
        play = await world.new()
        world.hold("begins")
        world.pieces(2)
        assert (await play.chats.send(play.chat, COUNT)).ok
        await world.logged("wakes")
        (world.home / ".recorded-opencode-cut").write_text("DELETE")
        stopping = asyncio.create_task(play.chats.cancel(play.chat))
        await world.logged("cuts", "DELETE")
        world.hold()
        await world.chance("answers", "/interrupt")
        assert world.log("answers", "/interrupt"), "the stop was lost"
        await stopping
        await until_page(play, idle, "the stop")
    run(world, script)


@HELD
def test_a_queue_resumed_right_after_a_second_stop_isnt_stopped_by_it(world):
    """The first stop was through, but Fire hadn't heard so, as the user pressed again."""
    async def script():
        await world.fire()
        play = await world.new()
        assert (await play.chats.send(play.chat, COUNT)).ok
        await _item(play.chats, play.chat, _said("One, two"), "the count")
        await queue(play, "Hello")
        await world.has(play.chat, "Hello")
        world.hold("event session.execution.interrupted")
        stops = [asyncio.create_task(play.chats.cancel(play.chat))]
        await world.logged("answers", "/interrupt")
        world.hold("event session.execution.interrupted", "/interrupt")
        await asyncio.sleep(0.2)
        stops.append(asyncio.create_task(play.chats.cancel(play.chat)))
        await _until(lambda: len(world.log("hears", "/interrupt")) == 2, 60, "the second stop")
        world.hold("/interrupt")
        page = await until_page(play, lambda page: idle(page) and page["queuePause"], "the pause")
        world.pieces(1)
        resuming = asyncio.create_task(play.chats.queued_message(play.chat, "resume", page["queuedMessages"][0]["messageId"]))
        await world.chance("wakes", "wakes")
        with contextlib.suppress(AssertionError):
            await _until(lambda: len(world.log("wakes")) == 2, 1, "it went on")
        world.hold()
        await asyncio.gather(resuming, *stops, return_exceptions=True)
        await _until(lambda: len(world.log("answers", "/interrupt")) == 2, 60, "the second stop")
        world.pieces(None)
        page = await until_page(play, through("Hello"), "the queue")
        assert text(page["items"]).endswith("Here is a short answer."), drawn(page)
    run(world, script)


@HELD
def test_a_message_sent_right_after_the_queue_was_resumed_goes_after_its_first(world):
    async def script():
        await world.fire()
        play = await world.new()
        page = await stopped_queue(world, play, "Hello")
        world.hold("PATCH")
        resuming = asyncio.create_task(play.chats.queued_message(play.chat, "resume", page["queuedMessages"][0]["messageId"]))
        await world.logged("hears", "PATCH")
        assert (await play.chats.send(play.chat, "ADDED_WORDS for you")).ok
        await world.chance("answers", "POST", "ADDED_WORDS")
        assert not world.log("hears", "POST", "ADDED_WORDS"), "it went first"
        world.hold()
        await resuming
        page = await until_page(play, lambda page: idle(page) and not queued(page) and len(says(page)) >= 6, "both")
        assert sorted(asked(page)) == sorted([COUNT, "Hello", "ADDED_WORDS for you"])
    run(world, script)


@HELD
def test_a_queue_resumed_twice_goes_on_once(world):
    async def script():
        await world.fire()
        play = await world.new()
        page = await stopped_queue(world, play, "Hello", "Last of all")
        world.hold("event session.inbox")
        for _ in range(2):
            await play.chats.queued_message(play.chat, "resume", page["queuedMessages"][0]["messageId"])
            await _until(lambda: len(world.log("wakes")) == 2, 60, "it went on")
            await world.told(play.chat, "Here is a short answer.", 1)
        world.hold()
        page = await until_page(play, through("Last of all"), "the queue")
        assert asked(page) == [COUNT, "Hello", "Last of all"]
    run(world, script)


@HELD
@pytest.mark.parametrize("order", ["removed, then resumed", "resumed, then removed"])
def test_the_first_of_a_stopped_queue_removed_as_the_queue_goes_on(world, order):
    """Whichever the user did first counts, also when it is slow to arrive."""
    async def script():
        await world.fire()
        play = await world.new()
        page = await stopped_queue(world, play, "Hello", "Last of all")
        card, removed = page["queuedMessages"][0]["messageId"], order.startswith("removed")
        late, soon = ("DELETE", "PATCH") if removed else ("PATCH", "DELETE")
        world.hold(late)
        first = asyncio.create_task(play.chats.queued_message(play.chat, "delete" if removed else "resume", card))
        await world.logged("hears", late)
        second = asyncio.create_task(play.chats.queued_message(play.chat, "resume" if removed else "delete", card))
        await world.chance("answers", soon)
        assert not world.log("hears", soon), "it went first"
        world.hold(soon)
        await until_page(play, lambda page: "Hello" not in queued(page), "the first")
        world.hold()
        await asyncio.gather(first, second)
        page = await until_page(play, through("Last of all"), "the queue")
        assert asked(page) == [COUNT, *([] if removed else ["Hello"]), "Last of all"]
    run(world, script)


@HELD
def test_a_message_sent_right_after_the_first_that_waits_was_removed_doesnt_bring_it_back(world):
    async def script():
        await world.fire()
        play = await world.new()
        page = await stopped_queue(world, play, "Not this one")
        world.hold("DELETE")
        removing = asyncio.create_task(play.chats.queued_message(play.chat, "delete", page["queuedMessages"][0]["messageId"]))
        await world.logged("hears", "DELETE")
        sending = asyncio.create_task(play.chats.send(play.chat, "Hello"))
        await world.chance("answers", "POST", "Hello")
        world.hold()
        await asyncio.gather(removing, sending)
        page = await until_page(play, through("Hello"), "the next turn")
        assert asked(page) == [COUNT, "Hello"]
    run(world, script)


@HELD
def test_a_message_removed_before_it_went_to_the_app_never_goes(world):
    """It was queued as the turn's own message was still on its way."""
    async def script():
        await world.fire()
        play = await world.new()
        world.hold('"text": "Hello"')
        assert (await play.chats.send(play.chat, "Hello")).ok
        await world.logged("hears", "POST", '"text": "Hello"')
        page = await queue(play, "Not this one", "Last of all")
        await play.chats.queued_message(play.chat, "delete", page["queuedMessages"][0]["messageId"])
        await until_page(play, lambda page: queued(page) == ["Last of all"], "one less")
        world.hold()
        page = await until_page(play, through("Last of all"), "the queue")
        assert asked(page) == ["Hello", "Last of all"] and not world.log("Not this one")
    run(world, script)


def test_a_stop_the_app_never_answers_holds_the_next_message_up_for_a_moment_only(monkeypatch):
    """And that one goes, under the same id, also when the app doesn't answer it at first either."""
    monkeypatch.syspath_prepend(str(LIBRARY_DIR / APP))
    import server_client
    from native import NativeError
    assert server_client.STOP_S == 30
    monkeypatch.setattr(server_client, "STOP_S", 0.5)

    class Home:
        def queue_shown(self, thread):
            pass

    class Server:
        asked = []

        async def ask(self, method, path, body=None, **query):
            if method != "GET":
                self.asked.append((path.rpartition("/")[2], (body or {}).get("id")))
                if path.endswith("/interrupt"):
                    await asyncio.Event().wait()
                if len(self.asked) == 2:
                    raise NativeError("no answer in time")
                return {"data": body}
            return {"data": {} if path.endswith(("/active", "/ses_1")) else []}

    async def script():
        client, server = server_client.ServerClient("opencode"), Server()
        client.server, client.home = server, Home()
        client.connected.set()
        thread = client.threads["ses_1"] = server_client.Thread(client, "ses_1", "/")
        thread.first = {"running": False, "session": {}, "inbox": [], "permission": [], "form": [], "messages": []}
        thread.follow()
        client.later(client._interrupt(thread, server_client.Run("msg_0", own=True)))
        await _until(lambda: server.asked, 10, "the stop")
        run = thread.run = server_client.Run("msg_1", own=True, begun=False)
        run.send = lambda: client.later(client._post(thread, run, "prompt", {"id": "msg_1"}))
        run.send()
        await asyncio.sleep(0.2)
        assert server.asked == [("interrupt", None)], "the stop goes first"
        await _until(lambda: len(server.asked) == 3, 10, "the message")
        assert server.asked == [("interrupt", None), ("prompt", "msg_1"), ("prompt", "msg_1")] and thread.run is run
        thread.close()
    asyncio.run(script())


def test_a_message_sent_while_a_frozen_app_is_stopped_waits_and_goes_when_the_user_says(world):
    async def script():
        await world.fire()
        play = await world.new()
        assert (await play.chats.send(play.chat, COUNT)).ok
        await _item(play.chats, play.chat, _said("One, two"), "the count")
        frozen = world.servers()
        for pid in frozen:
            os.kill(pid, signal.SIGSTOP)
        try:
            stopping = asyncio.create_task(play.chats.cancel(play.chat))
            await asyncio.sleep(0.3)
            page = await queue(play, "Hello")
            await asyncio.sleep(1)
            page = await play.page()
            assert not idle(page) and queued(page) == ["Hello"], "it works on, and the message waits"
        finally:
            for pid in frozen:
                os.kill(pid, signal.SIGCONT)
        await stopping
        page = await until_page(play, lambda page: idle(page) and page["queuePause"], "the pause")
        assert queued(page) == ["Hello"] and page["queuePause"] == {"reason": "cancelled"}
        await play.chats.queued_message(play.chat, "resume", page["queuedMessages"][0]["messageId"])
        page = await until_page(play, through("Hello"), "the queue")
        assert asked(page) == [COUNT, "Hello"]
    run(world, script)


def test_a_goal_is_told_as_opencodes_acp_tells_it_and_its_command_changes_it(monkeypatch):
    """The server says it in an event, and answers for a chat that is opened; /goal pause begins no turn to wait for, and the turn
    of a goal that is given begins with OpenCode's own words, and ends."""
    monkeypatch.syspath_prepend(str(LIBRARY_DIR / APP))
    import server_client
    asked, told = [], []
    goal = {"id": "g1", "objective": "Count", "status": "active", "rounds": 0, "maxRounds": 50}

    class Server:
        async def ask(self, method, path, body=None, timeout=30, **query):
            asked.append((path, body))
            return {"output": goal} if path.startswith("/api/rpc/") else None

    async def script():
        client = server_client.ServerClient("opencode")
        client.server, client.on_update = Server(), lambda params: told.append(params["update"]["_meta"])
        client.home = SimpleNamespace(queue_shown=lambda thread: None, stopped=lambda thread: False, first_is_there=lambda thread: None,
                                      turn_over=lambda thread: asyncio.sleep(0))
        client.catalog = lambda folder: asyncio.sleep(0, SimpleNamespace(commands=[{"name": "goal"}], skills=[]))
        thread = client.threads["ses_1"] = server_client.Thread(client, "ses_1", "/")
        thread.first = {"running": False, "session": {}, "inbox": [], "permission": [], "form": [], "messages": []}
        thread.follow()
        await client.tell_goal(thread)
        client._heard({"type": "rpc.opencode.goal.changed", "data": {"sessionID": "ses_1", "goal": {**goal, "status": "paused"}}})
        client._heard({"type": "rpc.opencode.goal.changed", "data": {"sessionID": "ses_1", "goal": None}})
        await client.change_goal(thread, "resume")
        ended = [await asyncio.wait_for(client._prompt({"sessionId": "ses_1", "prompt": [{"type": "text", "text": "/goal pause"}]}), 5)]
        given = asyncio.ensure_future(client._prompt({"sessionId": "ses_1", "prompt": [{"type": "text", "text": "/goal Count"}]}))
        await asyncio.sleep(0.05)
        for kind, data in (("inbox.enqueued", {"inboxID": "msg_1", "item": {"type": "synthetic", "delivery": "steer", "payload": {"text": "A goal is now active."}}}),
                           ("inbox.delivered", {"inboxID": "msg_1"}), ("execution.succeeded", {})):
            client._heard({"id": f"evt_{kind}", "type": f"session.{kind}", "data": {"sessionID": "ses_1", **data}})
        ended.append(await asyncio.wait_for(given, 5))
        thread.close()
        return ended
    assert asyncio.run(script()) == [{"stopReason": "end_turn"}] * 2
    assert told == [{"opencode/goal": one} for one in (goal, {**goal, "status": "paused"}, None)]
    assert [body["input"] for path, body in asked if path.endswith("opencode.goal/get")] == [{"sessionID": "ses_1"}]
    assert [body["text"] for path, body in asked if path.endswith("/command")] == ["resume", "pause", "Count"]


def test_a_queue_resumed_as_the_app_says_what_waits_goes_on(monkeypatch):
    """The user goes on just before Fire hears that the message, told to wait, is there."""
    monkeypatch.syspath_prepend(str(LIBRARY_DIR / APP))
    import server_client
    from server_chats import ServerChats
    asked, page = [], {"id": "page_1", "message": {"text": "Hello"}}

    class Server:
        async def ask(self, method, path, body=None, **query):
            asked.append((method, path.rpartition("/")[2], body))
            return {"data": body}

    class Chats(ServerChats):
        def __init__(self, chat, client):
            self.chats, self.server, self.host = {"chat": chat}, client, SimpleNamespace(spawn=client.later)

        def thread_of(self, chat):
            return self.server.threads["ses_1"]

        def queued(self, chat):
            return [page]

        def queue_shown(self, thread):
            pass

    async def script():
        client = server_client.ServerClient("opencode")
        client.server, client.home = Server(), (home := Chats(SimpleNamespace(task=None, stopped=False), client))
        thread = client.threads["ses_1"] = server_client.Thread(client, "ses_1", "/")
        thread.first = {"running": False, "session": {}, "inbox": [], "permission": [], "form": [], "messages": []}
        thread.follow()
        await asyncio.sleep(0.1)
        thread.pages["msg_1"], thread.paused = "page_1", "cancelled"
        async with thread.lock:
            item = {"type": "user", "payload": {"text": "Hello"}, "delivery": "queue"}
            thread.queue.put_nowait({"type": "session.inbox.enqueued", "data": {"inboxID": "msg_1", "item": item}})
            await asyncio.sleep(0.1)
            resuming = asyncio.create_task(home.resume_queue(None, {"channel": "chat"}))
            await asyncio.sleep(0.1)
        await resuming
        await asyncio.sleep(0.2)
        assert asked == [("PATCH", "msg_1", {"delivery": "steer"})], "nothing wakes the chat"
        thread.close()
    asyncio.run(script())


@HELD
def test_a_stopped_queue_can_still_be_resumed_after_a_command_that_never_began(world):
    """The app didn't take the first, and the user stopped the second."""
    async def script():
        await world.fire()
        play = await world.new()
        await stopped_queue(world, play, "Hello")
        (world.home / ".recorded-opencode-cut").write_text('"name": "review"')
        assert (await play.chats.send(play.chat, "/review one")).ok
        await world.logged("cuts", "/command")
        page = await until_page(play, lambda page: idle(page) and page["queuePause"], "the pause", 200)
        (world.home / ".recorded-opencode-cut").unlink()
        world.hold('"name": "review"')
        assert (await play.chats.send(play.chat, "/review two")).ok
        await _until(lambda: world.log("hears", '"text": "two"'), 60, "the second")
        await asyncio.wait_for(play.chats.cancel(play.chat), 10)
        page = await until_page(play, lambda page: idle(page) and page["queuePause"], "the pause", 200)
        world.hold()
        await play.chats.queued_message(play.chat, "resume", page["queuedMessages"][0]["messageId"])
        page = await until_page(play, through("Hello"), "the queue")
        assert asked(page) == [COUNT, "/review one", "/review two", "Hello"]
    run(world, script)


@HELD
def test_a_stop_of_the_next_turn_goes_too_while_the_last_one_is_on_its_way(world):
    async def script():
        await world.fire()
        play = await world.new()
        world.hold("begins", "DELETE")
        assert (await play.chats.send(play.chat, "Hello")).ok
        await world.logged("wakes")
        stops = [asyncio.create_task(play.chats.cancel(play.chat))]
        await world.logged("hears", "DELETE")
        world.hold("/interrupt")
        await until_page(play, idle, "the stop")
        assert (await play.chats.send(play.chat, COUNT)).ok
        await until_page(play, lambda page: not idle(page), "the next turn")
        await asyncio.sleep(0.5)
        stops.append(asyncio.create_task(play.chats.cancel(play.chat)))
        await asyncio.sleep(0.5)
        world.hold()
        await asyncio.gather(*stops)
        page = await until_page(play, idle, "the stop", 200)
        assert "ten. One" not in text(page["items"]), "it ran to its end"
    run(world, script)


@HELD
def test_a_message_removed_right_after_a_stop_never_goes(world):
    async def script():
        await world.fire()
        play = await world.new()
        assert (await play.chats.send(play.chat, COUNT)).ok
        await _item(play.chats, play.chat, _said("One, two"), "the count")
        page = await queue(play, "Not this one", "Hello")
        await world.has(play.chat, "Not this one", "Hello")
        world.hold("/interrupt")
        stopping = asyncio.create_task(play.chats.cancel(play.chat))
        await world.logged("hears", "/interrupt")
        removing = asyncio.create_task(play.chats.queued_message(play.chat, "delete", page["queuedMessages"][0]["messageId"]))
        await world.chance("answers", "DELETE")
        world.hold()
        await asyncio.gather(stopping, removing)
        page = await until_page(play, lambda page: idle(page) and page["queuePause"] and queued(page) == ["Hello"], "the pause")
        await play.chats.queued_message(play.chat, "resume", page["queuedMessages"][0]["messageId"])
        page = await until_page(play, through("Hello"), "the queue")
        assert asked(page) == [COUNT, "Hello"]
    run(world, script)


@HELD
def test_a_queue_resumed_right_after_a_message_was_sent_goes_on_after_it(world):
    """The message has a picture that is still being made smaller."""
    async def script():
        await world.fire()
        play = await world.new()
        play.chats.layers = Layers(world.homes)
        (world.work / "big.png").write_bytes(screenshot_png(1.0))
        page = await stopped_queue(world, play, "Hello")
        sending = asyncio.create_task(play.chats.send(play.chat, "ADDED_WORDS for you", attachments=[{"path": str(world.work / "big.png"), "name": "big.png"}]))
        shown = await until_page(play, lambda page: not idle(page), "the turn")
        assert not world.log("hears", "POST", "ADDED_WORDS") and shown["queuePause"] is None
        await play.chats.queued_message(play.chat, "resume", page["queuedMessages"][0]["messageId"])
        await sending
        await until_page(play, lambda page: idle(page) and not queued(page) and text(page["items"]).endswith("Here is a short answer."), "both")
        went = [line for line in world.log("hears") if "ADDED_WORDS" in line or "PATCH" in line]
        assert "ADDED_WORDS" in went[0], "the queue went first"
    run(world, script)


async def heard(world, play, times):
    """Fire has heard all the app said of its queue so far: the reply's next words, said after that, are on the page."""
    world.pieces(4 * times)
    await until_page(play, lambda page: text(page["items"]).count("slowly.") >= times, "the reply's next words")


def test_the_queue_is_the_apps_own_a_message_can_leave_it_or_go_into_the_turn(world):
    async def script():
        await world.fire()
        play = await world.new()
        world.pieces(4)  # its first words, and the turn goes no further until all is done to its queue
        assert (await play.chats.send(play.chat, "WAVE2_A_STEER")).ok
        await _item(play.chats, play.chat, _said("Working on it"), "the reply")
        page = await queue(play, "First of all", "Not this one", "ADDED_WORDS for you", "Last of all")
        assert page["queuePause"] is None
        cards = {"".join(block["text"] for block in card["body"]["blocks"]): card["messageId"] for card in page["queuedMessages"]}
        await play.chats.queued_message(play.chat, "delete", cards["Not this one"])
        await until_page(play, lambda page: queued(page) == ["First of all", "ADDED_WORDS for you", "Last of all"], "one less")
        await play.chats.queued_message(play.chat, "send", cards["ADDED_WORDS for you"])
        await until_page(play, lambda page: queued(page) == ["First of all", "Last of all"], "it left the queue")
        world.pieces(None)
        page = await until_page(play, through("Last of all"), "the end of the queue")
        assert says(page) == [("user", "WAVE2_A_STEER"), ("assistant", ("Working on it slowly. " * 8).strip()), ("user", "ADDED_WORDS for you"),
                              ("assistant", "The added words arrived."), ("user", "First of all"), ("assistant", "Here is a short answer."),
                              ("user", "Last of all"), ("assistant", "Here is a short answer.")]
        ended = [item["body"]["state"] for item in page["items"] if item["body"]["kind"] == "turn"]
        assert ended == ["completed"] * 3, "each message of the queue is a turn of its own"
    run(world, script)


@pytest.mark.parametrize("stop", (True, False), ids=("stopped", "Fire closed in the turn"))
def test_a_queue_waits_in_the_app_for_the_user_also_after_fire_closed(world, stop):
    async def stopped():
        await world.fire()
        play = await world.new()
        assert (await play.chats.send(play.chat, "Count from one to thirty")).ok
        await _item(play.chats, play.chat, _said("One, two"), "the count")
        await queue(play, "First of all", "Last of all")
        if not stop:
            await world.has(play.chat, "First of all", "Last of all")  # what never reached the app isn't there afterwards
            return play.chat
        await play.chats.cancel(play.chat)
        page = await until_page(play, idle, "the stop")
        page = await until_page(play, lambda page: page["queuePause"], "the pause")
        assert queued(page) == ["First of all", "Last of all"] and page["queuePause"] == {"reason": "cancelled"}
        return play.chat

    async def later():
        await world.fire()
        play = world.play(chat)
        page = await until_page(play, lambda page: queued(page) == ["First of all", "Last of all"] and page["queuePause"], "the queue the app kept")
        assert idle(page)
        await play.chats.queued_message(play.chat, "resume", page["queuedMessages"][0]["messageId"])
        page = await until_page(play, through("Last of all"), "the end of the queue")
        assert says(page)[-4:] == [("user", "First of all"), ("assistant", "Here is a short answer."),
                                   ("user", "Last of all"), ("assistant", "Here is a short answer.")]
        assert page["queuePause"] is None
    chat = run(world, stopped)
    run(world, later)


def test_words_the_stopped_turn_never_took_in_wait_and_go_when_the_user_says(world):
    async def script():
        await world.fire()
        play = await world.new()
        assert (await play.chats.send(play.chat, "Count from one to thirty")).ok
        await _item(play.chats, play.chat, _said("One, two"), "the count")
        assert not (await play.chats.send(play.chat, "ADDED_WORDS for you")).queued
        assert ("user", "ADDED_WORDS for you") not in drawn(await play.page()), "the app hasn't taken them in yet"
        await play.chats.cancel(play.chat)
        page = await until_page(play, lambda page: idle(page) and page["queuePause"], "the pause")
        assert queued(page) == ["ADDED_WORDS for you"]
        await play.chats.queued_message(play.chat, "resume", page["queuedMessages"][0]["messageId"])
        page = await until_page(play, through("ADDED_WORDS for you"), "the end")
        assert says(page)[-2:] == [("user", "ADDED_WORDS for you"), ("assistant", "The added words arrived.")]
        assert [row for row in says(page) if row[0] == "user"] == [("user", "Count from one to thirty"), ("user", "ADDED_WORDS for you")]
    run(world, script)


def test_a_command_waits_its_turn_and_words_after_it_wait_too(world):
    async def script():
        await world.fire()
        play = await world.new()
        world.pieces(4)  # the turn lasts until all three wait
        assert (await play.chats.send(play.chat, "WAVE2_A_STEER")).ok
        await _item(play.chats, play.chat, _said("Working on it"), "the reply")
        await queue(play, "First of all", "/compact", "Last of all")
        world.pieces(None)
        page = await until_page(play, through("Last of all"), "the end of the queue")
        assert [row for row in says(page) if row[0] == "user"] == [
            ("user", "WAVE2_A_STEER"), ("user", "First of all"), ("user", "/compact"), ("user", "Last of all")]
    run(world, script)


def test_a_shortened_chat_says_so_once_also_after_a_restart(world):
    if not opencode_worlds.REAL:  # the recorded summary is one OpenCode refuses: here it takes it
        recording = json.loads((opencode_worlds.RECORDINGS / f"{world.version}.json").read_text())
        step = recording["turns"]["/compact"][-1]
        step["type"], ident = "session.compaction.ended", step["data"]["inputID"]
        step["data"] = {"sessionID": "{session}", "reason": "manual", "text": "## Objective", "messageID": ident}
        (world.root / "shortened.json").write_text(json.dumps(recording))
        world.program.write_text(world.program.read_text().replace(
            str(opencode_worlds.RECORDINGS / f"{world.version}.json"), str(world.root / "shortened.json")))

    def notices(page):
        return [item["body"] for item in page["items"] if item["body"]["kind"] == "status"]

    async def script():
        await world.fire()
        play = await world.new()
        await play.turn("Hello")
        await play.turn("/compact")
        shown = [{"kind": "status", "type": "text", "text": "Compaction", "presentation": "compaction"}]
        assert notices(await play.page()) == shown
        vendor = world.vendor(play.chat)
        await world.quit()
        for copy in world.root.glob("state/**/sessions.json"):
            copy.unlink()  # so the chat comes from the app
        await world.fire()
        page = await world.play(await world.listed(vendor)).page()
        assert notices(page) == shown and "continued" not in json.dumps(page["items"])
    run(world, script)


# ── a name, by the shared form ──


def test_a_name_given_in_fire_is_the_apps_own_and_one_given_there_is_fires(world):
    async def script():
        await world.fire()
        play = await world.new()
        await play.turn("Hello")
        assert (await Layers(world.homes).rename(play.chat, "Notes for Monday"))["ok"]
        await _until(lambda: world.row(play.chat)["title"] == "Notes for Monday", 60, "the name in Fire's list")
        return play.chat, world.vendor(play.chat)

    async def elsewhere():
        window, _ = await world.service()
        path = f"/api/session/{vendor}"
        assert (await window.get(path))["data"]["title"] == "Notes for Monday"
        await world.fire()
        play = world.play(chat)
        await play.page()
        await window.rename_session(path, "Notes for Tuesday")
        await _until(lambda: world.row(chat)["title"] == "Notes for Tuesday", 60, "the name given in the app")
    chat, vendor = run(world, script)
    run(world, elsewhere)


# ── a sub-agent's own chat ──


def test_a_sub_agent_has_its_own_chat_and_asks_there_and_what_it_brings_back_goes_on(world):
    async def script():
        await world.fire()
        rows_seen = set()

        def seen(*_):
            tree = world.homes.tree(APP) or {"projects": []}
            rows_seen.update(c["sessionId"] for p in tree["projects"] for w in p["workspaces"] for c in w["chats"])
        world.homes.tree_listeners.add(seen)
        play = await world.new()
        assert (await play.chats.send(play.chat, "WAVE2_A_SUBAGENT")).ok
        rows = await _until(lambda: (world.row(play.chat).get("_meta") or {}).get("saint-elmo/childWork"), 60, "the sub-agent's row")
        (vendor, row), = rows.items()
        assert row["chat"], "the row opens the sub-agent's chat"
        child = world.play(await world.listed(vendor))
        page = await until_page(child, lambda page: page["actionablePromptIds"], "its approval in its own chat")
        asked = next(item for item in page["items"] if item["itemId"] in page["actionablePromptIds"])
        assert "rm -rf ./gone" in json.dumps(asked["body"])
        once = next(option["id"] for option in asked["body"]["options"] if option["kind"] == "approve" and "always" not in option["id"])
        await child.chats.respond_approval(child.chat, asked["itemId"], asked["revision"], once)
        page = await until_page(child, idle, "the end of the sub-agent")
        assert drawn(page)[-1] == ("assistant", "Done.") or ("assistant", "Done.") in drawn(page)
        page = await until_page(play, lambda page: idle(page) and "Here is a short answer." in text(page["items"]), "what came of it")
        words = [row[1] for row in says(page) if row[0] == "assistant"]
        assert words == ["The sub-agent is on it.", "Here is a short answer."], "the sub-agent's own words stay in its own chat"
        seen()
        assert play.chat in rows_seen and child.chat not in rows_seen, "and it was never a row of the list"
    run(world, script)


@pytest.mark.parametrize("choice", ["approve", "stop"])
def test_what_a_sub_agent_asks_after_the_turn_that_started_it_shows_in_the_chat_the_user_is_in(world, choice):
    async def script():
        await world.fire()
        play = await world.new()
        assert (await play.chats.send(play.chat, "WAVE2_A_SUBAGENT")).ok
        page = await until_page(play, lambda page: page["actionablePromptIds"], "its approval here")
        asked = next(item for item in page["items"] if item["itemId"] in page["actionablePromptIds"])
        assert "rm -rf ./gone" in json.dumps(asked["body"])
        if choice == "stop":  # as a no: the sub-agent doesn't wait for an answer nobody sees the question of
            await play.chats.cancel(play.chat)
            return await until_page(play, idle, "the end of it")
        once = next(option["id"] for option in asked["body"]["options"] if option["kind"] == "approve" and "always" not in option["id"])
        await play.chats.respond_approval(play.chat, asked["itemId"], asked["revision"], once)
        page = await until_page(play, lambda page: idle(page) and "Here is a short answer." in text(page["items"]), "what came of it")
        assert [row[1] for row in says(page) if row[0] == "assistant"] == ["The sub-agent is on it.", "Here is a short answer."]
    run(world, script)


def test_a_connected_servers_form_or_page_is_asked_in_the_chat_that_works_in_its_folder(monkeypatch):
    """OpenCode 2.7.0 names no chat for one, only the folder. The user's answer goes back to it there."""
    monkeypatch.syspath_prepend(str(LIBRARY_DIR / APP))
    from server_client import ServerClient

    async def script():
        shown, sent = [], []

        class Server:
            async def ask(self, method, path, body=None, **query):
                sent.append((method, path, body, query))

        def thread(sid, folder, run):
            it = SimpleNamespace(id=sid, folder=folder, run=run, tools={})
            it.heard = lambda event: client.ask(it, "form", event["data"])
            return it

        async def question(_method, params):
            shown.append((params["sessionId"], params["message"], params.get("url"), params["fireHelper"]))
            return {"action": "accept", "content": {"name": "Ada"}}
        client = ServerClient("opencode")
        client.server = client.own = Server()
        client.on_question = question
        client.threads = {sid: thread(sid, folder, run) for sid, folder, run in (
            ("works", "/w", object()), ("rests", "/w", None), ("elsewhere", "/v", object()), ("has-a-helper", "/x", None))}

        async def asks(ident, folder, field):
            client._heard({"type": "form.created", "location": {"directory": folder}, "data": {"form": {
                "id": ident, "sessionID": "global", "title": "asks is requesting input", "fields": [field],
                "metadata": {"kind": "mcp-elicitation", "server": "asks", "message": "Who is it for?"}}}})
            await asyncio.gather(*client.tasks)
        await asks("frm_1", "/w", {"key": "name", "type": "string", "required": True})
        await asks("frm_2", "/w", {"key": "url", "type": "external", "url": "https://notes.example/in"})
        client.knows_child("helper", "has-a-helper", "help")
        client._heard({"type": "session.execution.started", "data": {"sessionID": "helper"}})
        await asks("frm_3", "/x", {"key": "name", "type": "string"})
        assert shown == [("works", "Who is it for?", None, False), ("works", "Who is it for?", "https://notes.example/in", False),
                         ("has-a-helper", "Who is it for?", None, True)]
        assert sent == [("POST", f"/api/session/global/form/{ident}/reply", {"answer": answer}, {"location[directory]": folder})
                        for ident, answer, folder in (("frm_1", {"name": "Ada"}, "/w"), ("frm_2", {"url": True}, "/w"), ("frm_3", {"name": "Ada"}, "/x"))]
    asyncio.run(script())


def test_a_sub_agents_chat_opened_as_it_asks_shows_the_command(world):
    """Fire reads the chat while its call begins: the call without its command, and the approval that comes just after. The
    app's word of the command is still on its way."""
    async def script():
        await world.fire()
        play = await world.new()
        world.hold('"input": {"command"', "/permission")
        assert (await play.chats.send(play.chat, "WAVE2_A_SUBAGENT")).ok
        rows = await _until(lambda: (world.row(play.chat).get("_meta") or {}).get("saint-elmo/childWork"), 60, "the sub-agent's row")
        (vendor, _), = rows.items()
        await world.logged("holds", vendor)
        child = world.play(await world.listed(vendor))
        opening = asyncio.create_task(child.page())
        await world.logged("hears", vendor, "/permission")
        await world.chance("answers", vendor, "/message")
        world.hold("/permission", "event session.tool.called")
        await world.logged("asks", vendor)
        world.hold("event session.tool.called")
        await opening
        page = await until_page(child, lambda page: page["actionablePromptIds"], "its approval in its own chat")
        asked = next(item for item in page["items"] if item["itemId"] in page["actionablePromptIds"])
        assert "rm -rf ./gone" in json.dumps(asked["body"]), asked["body"]
        world.hold()
        once = next(option["id"] for option in asked["body"]["options"] if option["kind"] == "approve" and "always" not in option["id"])
        await child.chats.respond_approval(child.chat, asked["itemId"], asked["revision"], once)
        await until_page(child, idle, "the end of the sub-agent")
    run(world, script)


# ── the same chat in the user's own OpenCode ──


async def said_there(window, vendor, words, **more):
    await window.ask("POST", f"/api/session/{vendor}/prompt", {"text": words, **more})


async def made_there(world, window):
    return (await window.ask("POST", "/api/session", {"location": {"directory": str(world.work)}}))["data"]["id"]


def test_a_chat_open_in_the_users_own_opencode_is_live_in_fire_and_the_other_way_round(world):
    async def script():
        window, pid = await world.service()
        vendor = await made_there(world, window)
        await said_there(window, vendor, "Hello from the terminal")
        await world.fire()
        play = world.play(await world.listed(vendor))
        page = await until_page(play, lambda page: idle(page) and len(says(page)) == 2, "what was said before Fire came")
        world.pieces(4)
        await said_there(window, vendor, "WAVE2_A_STEER")
        for times in range(1, 5):
            world.pieces(4 * times)
            await until_page(play, lambda page: page["working"] and text(page["items"][-2:]).count("slowly") >= times, "the words as they come")
        await said_there(window, vendor, "ADDED_WORDS for you", delivery="steer")
        await said_there(window, vendor, "Queued in the terminal", delivery="queue")
        page = await until_page(play, lambda page: queued(page) == ["Queued in the terminal"], "its queue")
        world.pieces(None)
        page = await until_page(play, through("Queued in the terminal"), "the end")
        assert says(page) == [("user", "Hello from the terminal"), ("assistant", "Here is a short answer."), ("user", "WAVE2_A_STEER"),
                              ("assistant", ("Working on it slowly. " * 8).strip()), ("user", "ADDED_WORDS for you"),
                              ("assistant", "The added words arrived."), ("user", "Queued in the terminal"), ("assistant", "Here is a short answer.")]
        rows, _ = await play.turn("And from Fire")
        assert "Here is a short answer." in text(rows)
        there = (await window.get(f"/api/session/{vendor}/message", limit=5))["data"]
        assert "And from Fire" in [message.get("text") for message in there]
        assert (await play.chats.send(play.chat, "Count from one to thirty")).ok
        await _item(play.chats, play.chat, _said("One, two"), "the count")
        await world.quit()
        assert World.alive(pid), "the user's own server is left alone"
        for _ in range(600):
            if vendor not in (running := (await window.get("/api/session/active"))["data"]):
                break
            await asyncio.sleep(0.1)
        assert vendor not in running, "and the turn Fire started there has stopped"
        assert not world.servers()
    run(world, script)


def test_a_chat_begun_in_the_users_own_opencode_while_fire_runs_is_whole_and_live(world):
    async def script():
        window, _ = await world.service()
        await world.fire()
        vendor = await made_there(world, window)
        await said_there(window, vendor, "Hello from the terminal")  # Fire opens it in the middle of these words
        play = world.play(await world.listed(vendor))
        await asyncio.sleep(1)
        world.pieces(4)
        await said_there(window, vendor, "WAVE2_A_STEER")
        await until_page(play, lambda page: page["working"] and "Working" in text(page["items"][-2:]), "the words as they come")
        world.pieces(None)
        page = await until_page(play, idle, "the end")
        assert says(page) == [("user", "Hello from the terminal"), ("assistant", "Here is a short answer."),
                              ("user", "WAVE2_A_STEER"), ("assistant", ("Working on it slowly. " * 8).strip())]
    run(world, script)


def test_a_question_asked_before_fire_came_is_still_there_and_one_answered_in_the_app_closes(world):
    async def script():
        window, _ = await world.service()
        vendor = await made_there(world, window)
        await said_there(window, vendor, "WAVE2_A_QUESTION")
        form = await waiting_there(window, vendor, "form")
        await world.fire()
        play = world.play(await world.listed(vendor))
        item = await _item(play.chats, play.chat, _asked("pending"), "the question")
        first, second = item["body"]["questions"]
        await play.chats.respond_question(play.chat, item["itemId"], item["revision"], [
            {"questionId": first["id"], "optionIds": [first["options"][0]["id"]]}, {"questionId": second["id"], "optionIds": [], "other": "Meeting notes"}])
        page = await until_page(play, idle, "the end")
        assert "Both answers received." in text(page["items"])

        await said_there(window, vendor, "WAVE2_A_QUESTION")
        form = await waiting_there(window, vendor, "form")
        await until_page(play, lambda page: page["actionablePromptIds"], "the second question")
        keys = [field["key"] for field in form["fields"]]
        await window.ask("POST", f"/api/session/{vendor}/form/{form['id']}/reply", {"answer": {keys[0]: "Transcript", keys[1]: "My own heading"}})
        page = await until_page(play, idle, "the end")
        asked = [item["body"] for item in page["items"] if item["body"]["kind"] == "question"]
        assert [body["resolution"]["state"] for body in asked] == ["resolved", "resolved"] and not page["actionablePromptIds"]

        await said_there(window, vendor, "Run `rm -rf ./gone`")
        asked = await waiting_there(window, vendor, "permission")
        await until_page(play, lambda page: page["actionablePromptIds"], "the approval")
        await window.ask("POST", f"/api/session/{vendor}/permission/{asked['id']}/reply", {"decision": "once"})
        page = await until_page(play, idle, "the end")
        assert not page["actionablePromptIds"] and text(page["items"]).endswith("Done.")
    run(world, script)


async def waiting_there(window, vendor, kind):
    for _ in range(1200):
        found = (await window.get(f"/api/session/{vendor}/{kind}"))["data"]
        if found:
            return found[0]
        await asyncio.sleep(0.05)
    raise AssertionError(f"OpenCode never asked ({kind})")


def test_a_service_the_user_starts_later_is_joined_and_one_that_ends_is_left(world):
    async def script():
        await world.fire()
        play = await world.new()
        await play.turn("Hello")
        window, pid = await world.service()
        vendor = world.vendor(play.chat)
        log, joined = world.root / "logs" / f"{APP}.log", f"http://127.0.0.1:{window.port}/api/event"
        await _until(lambda: joined in log.read_text(), 60, "Fire on the user's service")  # it looks every five seconds
        await said_there(window, vendor, "Hello from the terminal")
        await until_page(play, lambda page: idle(page) and ("user", "Hello from the terminal") in drawn(page), "the words from there")
        assert (await play.chats.send(play.chat, "Count from one to thirty")).ok
        await _item(play.chats, play.chat, _said("One, two"), "the count")
        assert (await play.chats.send(play.chat, "Afterwards", queue=True)).ok
        await until_page(play, queued, "the waiting message")
        await world.has(play.chat, "Afterwards")
        os.kill(pid, signal.SIGKILL)
        page = await until_page(play, lambda page: idle(page) and page["queuePause"], "the turn that lost its server")
        assert queued(page) == ["Afterwards"]
        assert [item["body"]["state"] for item in page["items"] if item["body"]["kind"] == "turn"][-1] in ("failed", "error", "interrupted")
        await play.chats.queued_message(play.chat, "resume", page["queuedMessages"][0]["messageId"])
        page = await until_page(play, lambda page: idle(page) and not queued(page) and "Afterwards" in str(says(page)), "it goes on")
        assert says(page)[-2:] == [("user", "Afterwards"), ("assistant", "Here is a short answer.")]
    run(world, script)


# ── a connection that drops ──


def test_a_drop_in_the_middle_of_the_words_loses_and_doubles_none(world):
    async def script():
        _, pid = await world.service()
        said = json.loads((world.home / ".local/state/opencode/service.json").read_text())
        wire = Wire(int(said["url"].rstrip("/").rpartition(":")[2]))
        await wire.open()
        # Fire reads its own copy of the note: the service ends when somebody else writes in the real one.
        note = world.root / "beside" / "opencode" / "service.json"
        note.parent.mkdir(parents=True)
        note.write_text(json.dumps({**said, "url": f"http://127.0.0.1:{wire.port}"}))
        world.env["XDG_STATE_HOME"] = str(note.parent.parent)
        await world.fire()
        play = await world.new()
        assert (await play.chats.send(play.chat, "WAVE2_A_STEER")).ok
        await _item(play.chats, play.chat, _said("Working on it"), "the reply")
        assert (await play.chats.send(play.chat, "Last of all", queue=True)).ok
        for _ in range(2):
            wire.cut()
            await asyncio.sleep(0.8)
            await wire.open()
            await asyncio.sleep(0.7)
        page = await until_page(play, lambda page: idle(page) and not queued(page) and len(says(page)) > 3, "the end")
        assert says(page) == [("user", "WAVE2_A_STEER"), ("assistant", ("Working on it slowly. " * 8).strip()),
                              ("user", "Last of all"), ("assistant", "Here is a short answer.")]
        rows, _ = await play.turn("WAVE2_AN_ORDER")
        assert [row for row in drawn({"items": rows}) if row[0] != "reasoning"] == [
            ("user", "WAVE2_AN_ORDER"), ("assistant", "Let me look first."), ("tool-call",), ("assistant", "And three notes it is.")]
        wire.cut()
    run(world, script)


class Wire:
    """The line between Fire and a server, to cut and mend."""

    def __init__(self, to):
        self.to, self.port, self.server, self.ends = to, 0, None, set()

    async def open(self):
        self.server = await asyncio.start_server(self.carry, "127.0.0.1", self.port)
        self.port = self.server.sockets[0].getsockname()[1]

    async def carry(self, reader, writer):
        try:
            there, back = await asyncio.open_connection("127.0.0.1", self.to)
        except OSError:
            return writer.close()
        self.ends |= {writer, back}

        async def along(source, sink):
            with contextlib.suppress(OSError):
                while data := await source.read(65536):
                    sink.write(data)
                    await sink.drain()
            with contextlib.suppress(OSError, RuntimeError):
                sink.write_eof()
        await asyncio.gather(along(reader, back), along(there, writer))
        for end in (writer, back):
            end.close()
            self.ends.discard(end)

    def cut(self):
        self.server.close()
        for end in list(self.ends):
            end.transport.abort()


# ── a line break of Unicode in the words ──


#: What Python's ``str.splitlines`` takes for a line's end and an event stream doesn't: OpenCode sends them as they are.
IN_TEXT = pytest.mark.parametrize("sign", ["\u2028", "\u2029", "\x85", " "], ids=["U+2028", "U+2029", "U+0085", "space"])


def streamed(monkeypatch, pieces):
    """The events Fire's client reads from a server that sends its stream in these pieces, each on its own."""
    monkeypatch.syspath_prepend(str(LIBRARY_DIR / APP))
    from native import Native, NativeError

    async def answer(reader, writer):
        await reader.readuntil(b"\r\n\r\n")
        writer.get_extra_info("socket").setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
        writer.write(b"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\n")
        for piece in pieces:
            await writer.drain()
            await asyncio.sleep(0.002)
            writer.write(piece)
        await writer.drain()
        writer.close()

    async def script():
        async with await asyncio.start_server(answer, "127.0.0.1", 0) as server:
            client, heard = Native(f"http://127.0.0.1:{server.sockets[0].getsockname()[1]}", "scratch"), []
            with contextlib.suppress(NativeError):
                async for event in client.events():
                    heard.append(event)
            return heard
    assert (heard := asyncio.run(asyncio.wait_for(script(), 120)))[0] is None
    return heard[1:]


def an_event(words):
    return {"type": "session.text.delta", "data": {"delta": words}}


@IN_TEXT
@pytest.mark.parametrize("end", ["\n", "\r\n", "\r"], ids=["LF", "CRLF", "CR"])
def test_an_event_with_a_line_break_of_unicode_in_it_arrives_as_it_was_sent_wherever_the_network_cuts_it(monkeypatch, sign, end):
    event = an_event(f"One{sign}two, caf\u00e9.")
    sent = f"event: message{end}data: {json.dumps(event, ensure_ascii=False)}{end}{end}".encode()
    pieces = [piece for at in range(1, len(sent)) for piece in (sent[:at], sent[at:])]
    assert streamed(monkeypatch, [sent, *pieces]) == [event] * len(sent)


@pytest.mark.parametrize("end", ["\n", "\r\n", "\r"], ids=["LF", "CRLF", "CR"])
def test_the_stream_is_read_by_the_rules_of_event_streams(monkeypatch, end):
    """A comment and other fields say nothing, an event's data can be on several lines, and one cut off at the end is none."""
    first, second = an_event("One"), an_event("Two")
    lines = [": still here", "", "id: 1", "retry: 10", 'data: {"type": "session.text.delta",', 'data:"data": {"delta": "One"}}', "",
             "data: not JSON", "", f"data:{json.dumps(second)}", "", f"data: {json.dumps(first)}"]
    sent = "\ufeff".encode() + end.join(lines).encode()
    assert streamed(monkeypatch, [sent]) == streamed(monkeypatch, [bytes([byte]) for byte in sent]) == [first, second]


@pytest.mark.skipif(bool(opencode_worlds.REAL), reason="the made-up model doesn't write them")
@IN_TEXT
def test_a_chat_shows_the_words_and_the_output_that_have_one_in_them(world, sign):
    """The recorded server, writing its JSON as the real one does: such a character as itself, not as an escape."""
    fake, recording = Path(__file__).parent / "fake_apps" / "recorded_opencode.py", opencode_worlds.RECORDINGS / f"{world.version}.json"
    said = json.loads(recording.read_text(encoding="utf-8"))
    changed = json.dumps(said["turns"], ensure_ascii=False).replace("is a short answer.", f"is{sign}a short answer.").replace("second.md", f"second{sign}md")
    here, raw = world.root / "said.json", world.root / "raw.py"
    here.write_text(json.dumps({**said, "turns": json.loads(changed)}), encoding="utf-8")
    raw.write_text(f"import functools, json, runpy, sys\nsys.path.insert(0, {str(fake.parent)!r})\n"
                   f"json.dumps = functools.partial(json.dumps, ensure_ascii=False)\nrunpy.run_path({str(fake)!r}, run_name='__main__')\n")
    program = world.program.read_text(encoding="utf-8")
    assert str(fake) in program and str(recording) in program
    world.program.write_text(program.replace(str(fake), str(raw)).replace(str(recording), str(here)), encoding="utf-8")

    async def script():
        await world.fire()
        play = await world.new()
        answer, _ = await play.turn("Hello")
        ran, _ = await play.turn("WAVE2_A_COMMAND_OUTPUT")
        [call] = [row for row in ran if row["body"]["kind"] == "tool-call"]
        return text(answer), call["body"]["state"], await play.chats.home_tool_detail(play.chat, call["itemId"])
    answer = run(world, script)
    assert answer == (f"Here is{sign}a short answer.", "completed", {"text": f"first.md\nsecond{sign}md\nthird.md", "partial": False})


# ── a chat made over ACP ──


def test_a_chat_made_over_acp_keeps_everything_and_goes_on_and_acp_takes_over_again_where_the_server_carries_none(world):
    only = world.program.with_name("acp-only")

    async def before():
        await world.fire()
        play = await world.new()
        await play.turn("WAVE2_A_FILE_CHANGE")
        await play.chats.set_chat_option(play.chat, "model", "fake/fake-2")
        await play.turn("WAVE2_A_COMMAND_OUTPUT")
        return play.chat, drawn(await play.page()), await play.chats.chat_options(play.chat), world.row(play.chat)["title"]

    async def after():
        await world.fire()
        play = world.play(chat)
        assert drawn(await play.page()) == rows
        options = await play.chats.chat_options(chat)
        assert options["model"] == was["model"] and [m["id"] for m in options["models"]] == [m["id"] for m in was["models"]]
        assert options["model"] == "fake/fake-2", options
        assert world.row(chat)["title"] == title or title == "New chat"  # 2.3.2's ACP never told the app's name for it
        more, _ = await play.turn("Hello again")
        assert "Here is a short answer." in text(more)
        return drawn(await play.page())
    only.touch()
    chat, rows, was, title = run(world, before)
    assert "acp" in world.launched.read_text().split()
    world.launched.write_text("")
    only.unlink()
    rows = run(world, after)
    assert "acp" not in world.launched.read_text().split(), "the same chat, over the server"
    only.touch()
    rows = run(world, after)
    only.unlink()
    run(world, after)
