"""A Pi chat in Fire, through the shipped bridge and a fake Pi that sends what Pi 1.11.0 sends: what a turn shows, words
steered into it, the context, effort, a title and an extension's question, and the same chat read back from Pi's recording."""

from __future__ import annotations

import asyncio
import json

import pytest

from fire_engine.homes.chat import HomesChat
from fire_engine.homes.layers import Layers
from fire_engine.homes.supervisor import Homes
from fire_engine.orca_chat import OptionRefused, OrcaCallError
from test_connections import Library, _chats, _log, _program, _shipped, _until, _with_env, root  # noqa: F401


class Fire:
    def __init__(self, root, homes):  # noqa: F811
        self.root, self.homes, self.lane, self.layers = root, homes, HomesChat(object(), homes), Layers(homes)
        self.lane.layers = self.layers

    async def chat(self, **options):
        place = self.homes.tree("pi")["start"]["worktreeId"]
        await self.until(lambda: self.efforts(place), "Pi's models")
        return (await self.layers.start(place, "pi", model=options.get("model"), effort=options.get("effort")))["sessionId"]

    async def efforts(self, place):
        models = (await self.layers.models(place, "pi"))["models"]
        return models and [effort["value"] for effort in models[0]["efforts"]]

    async def until(self, check, what):
        for _ in range(150):
            if value := await check():
                return value
            await asyncio.sleep(0.1)
        raise AssertionError(f"timed out waiting for {what}")

    async def ended(self, chat):
        async def page():
            page = await self.lane.history(chat)
            return page if page["items"] and not page["working"] else None
        return await self.until(page, "the turn's end")

    async def say(self, chat, text):
        receipt = await self.lane.send(chat, text)
        assert receipt.ok, receipt.error
        return rows(await self.ended(chat))

    async def working(self, chat, text, shows):
        """Send, and wait until the running turn shows ``shows``."""
        assert (await self.lane.send(chat, text)).ok

        async def page():
            page = await self.lane.history(chat)
            return page if shows in json.dumps(rows(page)) else None
        return await self.until(page, shows)

    def asked(self, kind):
        return [frame for frame in _log(self.root / "pi-calls.jsonl") if frame["type"] == kind]


def rows(page):
    out = []
    for body in (item["body"] for item in page["items"]):
        if body["kind"] == "message":
            out.append((body["role"], body["blocks"][0]["text"]))
        elif body["kind"] == "tool-call":
            out.append((body["name"], body["state"], body["input"], body.get("outputChars")))
        elif body["kind"] == "diff":
            out.append(("diff", body["path"], body["patch"]["head"]))
        elif body["kind"] != "turn":
            out.append((body["kind"], json.dumps(body)))
    return out


@pytest.fixture
def pi(root, monkeypatch):  # noqa: F811
    monkeypatch.setenv("PI_CODING_AGENT_DIR", str(root / "pi"))
    monkeypatch.delenv("PI_CODING_AGENT_SESSION_DIR", raising=False)
    library = Library(root, shipped=_shipped("pi", _program(root, "pi", "fake_pi.py")))

    def run(then):
        async def go():
            homes = Homes(root, root / "engine-state", tick_s=0.1)
            await homes.start()
            try:
                if not (root / "homes" / "pi.json").exists():
                    assert library.connect("pi")[0] == 200
                    _with_env(root, "pi", HOME=str(root), FAKE_LOG=str(root / "pi-calls.jsonl"))
                await _until(lambda: homes.connected("pi"), 60, "Pi connected")
                return await then(Fire(root, homes))
            finally:
                await homes.close()
        return asyncio.run(asyncio.wait_for(go(), 90))
    return run


CALL = {"edit": ("diff", "notes.md", "@@ -4 +4 @@\n-old\n+new\n"),
        "write": ("diff", "new.txt", "@@ -0,0 +1 @@\n+hello\n"),
        "bash": ("bash", "completed", "printf one", 3),
        "edit-fails": ("edit", "failed", json.dumps({"path": "notes.md"}), 9)}


def test_a_turn_shows_what_each_call_ran_printed_and_changed(pi):
    async def turns(fire):
        chat = await fire.chat()
        return [(await fire.say(chat, words))[-4:] for words in CALL]

    assert pi(turns) == [[("user", words), ("reasoning", "Hmm."), call, ("assistant", "Done at medium.")]
                         for words, call in CALL.items()]


def test_the_context_is_pis_own_count(pi):
    async def context(fire):
        chat = await fire.chat()
        await fire.say(chat, "hello")
        return (await fire.lane.chat_options(chat))["context"]

    shown = pi(context)
    assert (shown["usedTokens"], shown["windowTokens"]) == (160, 1000)


def test_words_steered_into_a_turn_show_where_pi_took_them_in(pi):
    async def steer(fire):
        chat = await fire.chat()
        await fire.working(chat, "wait", "Working.")
        receipt = await fire.lane.send(chat, "also this")
        assert receipt.ok and receipt.queued is None, receipt
        page = await fire.ended(chat)
        assert receipt.user_item_id in {item["itemId"] for item in page["items"]}, "the sender's row is the turn's row"
        return rows(page), page["queuedMessages"], fire.asked("abort")

    said, queued, stopped = pi(steer)
    assert [row for row in said if row[0] in ("user", "assistant")] == [
        ("user", "wait"), ("assistant", "Working."), ("user", "also this"), ("assistant", "Done at medium.")]
    assert queued == [] and stopped == [], "the turn never stopped"


def test_words_pi_does_not_take_wait_as_a_queued_message(pi):
    async def steer(fire):
        chat = await fire.chat()
        await fire.working(chat, "wait", "Working.")
        assert (await fire.lane.send(chat, "/compact now")).ok
        async def waiting():
            return (await fire.lane.history(chat))["queuedMessages"]
        kept = await fire.until(waiting, "the queued card")
        await fire.lane.cancel(chat)
        await fire.ended(chat)
        return [card["body"]["blocks"][0]["text"] for card in kept], len(await waiting())

    assert pi(steer) == (["/compact now"], 1)


def test_what_waits_is_still_there_when_fire_starts_again(pi):
    async def queue(fire):
        chat = await fire.chat()
        await fire.working(chat, "wait", "Working.")
        assert (await fire.lane.send(chat, "next", queue=True)).queued
        return chat

    chat = pi(queue)

    async def again(fire):
        page = await fire.lane.history(chat, 0)
        return [card["body"]["blocks"][0]["text"] for card in page["queuedMessages"]], page["queuePause"]

    assert pi(again) == (["next"], {"reason": "stopped"})


def test_effort_is_pis_thinking_level_for_the_chats_model(pi):
    async def effort(fire):
        chat = await fire.chat(effort="high")
        first = (await fire.say(chat, "one"))[-1]
        await fire.lane.set_chat_option(chat, "effort", "low")
        second = (await fire.say(chat, "two"))[-1]
        levels = (await fire.lane.chat_options(chat))["models"][0]["effortOptions"]
        await fire.lane.set_chat_option(chat, "model", "fake/plain")
        options = await fire.lane.chat_options(chat)
        with pytest.raises(OptionRefused):
            await fire.lane.set_chat_option(chat, "effort", "low")
        return first, second, [level["label"] for level in levels], options["effort"], options["models"][0]["efforts"]

    assert pi(effort) == (("assistant", "Done at high."), ("assistant", "Done at low."),
                          ["Off", "Low", "Medium", "High", "Extra high"], None, [])


def test_a_new_title_reaches_pis_own_session(pi, root):  # noqa: F811
    async def rename(fire):
        chat = await fire.chat()
        await fire.layers.rename(chat, "Before the first turn")
        assert fire.asked("set_session_name") == [], "an empty chat has nothing to name yet"
        await fire.say(chat, "hello")
        await fire.layers.rename(chat, "After it")
        with pytest.raises(OrcaCallError, match="title"):
            await fire.layers.rename(chat, "  ")
        titles = [c["title"] for p in fire.homes.tree("pi")["projects"] for w in p["workspaces"] for c in w["chats"]]
        return titles, [frame["name"] for frame in fire.asked("set_session_name")]

    assert pi(rename) == (["After it"], ["Before the first turn", "After it"])
    [recording] = (root / "state" / "pi" / "native").glob("*/*.jsonl")
    assert '"name": "After it"' in recording.read_text().splitlines()[-1]


@pytest.mark.parametrize(("answers", "got"), [
    ([{"questionId": "answer", "optionIds": [], "other": "fix/typed"}], "Got 'fix/typed'"),
    ([{"questionId": "answer", "optionIds": [], "other": ""}], "Got ''"), (None, "Got cancelled")])
def test_an_extensions_input_is_a_question_the_user_answers(pi, answers, got):
    async def ask(fire):
        chat = await fire.chat()
        page = await fire.working(chat, "/ask", "Name it?")
        [item] = [item for item in page["items"] if item["body"]["kind"] == "question"]
        [question] = item["body"]["questions"]
        assert question["question"] == "Name it?"
        assert question["freeTextInput"] == {"allowEmpty": True, "placeholder": "fix/login"}, "an example, never the answer itself"
        await fire.lane.respond_question(chat, item["itemId"], item["revision"], answers)
        return rows(await fire.ended(chat))[-1]

    assert pi(ask) == ("assistant", got)


def test_an_extensions_editor_is_a_question_with_several_lines(pi):
    async def edit(fire):
        chat = await fire.chat()
        page = await fire.working(chat, "/edit", "Edit the note")
        [item] = [item for item in page["items"] if item["body"]["kind"] == "question"]
        assert item["body"]["questions"][0]["freeTextInput"] == {"allowEmpty": True, "multiline": True, "initialValue": "First line\nSecond line"}
        await fire.lane.respond_question(chat, item["itemId"], item["revision"], [
            {"questionId": "answer", "optionIds": [], "other": "First line\nAnother\n"}])
        return rows(await fire.ended(chat))[-1]

    assert pi(edit) == ("assistant", "Got 'First line\\nAnother\\n'"), "its line breaks arrive"


def test_a_failed_turn_says_why(pi):
    async def fail(fire):
        return (await fire.say(await fire.chat(), "fail"))[-1]

    kind, said = pi(fail)
    assert kind == "status" and "The model is gone." in said


def test_pi_without_an_account_says_where_to_sign_in(pi):
    async def send(fire):
        return (await fire.say(await fire.chat(), "no key"))[-1]

    kind, said = pi(send)
    assert kind == "status" and '"No API key found for the selected model. Open Pi in a terminal and use /login."' in said


def test_stop_ends_a_waiting_question(pi):
    async def stop(fire):
        chat = await fire.chat()
        await fire.working(chat, "/ask", "Name it?")
        await fire.lane.cancel(chat)
        page = await fire.ended(chat)
        return [item["body"]["resolution"]["state"] for item in page["items"] if item["body"]["kind"] == "question"]

    assert pi(stop) == ["resolved"]


def test_stop_ends_a_tool_that_goes_on_asking(pi):
    async def stop(fire):
        chat = await fire.chat()
        await fire.working(chat, "ask twice", "First?")
        await fire.lane.cancel(chat)
        page = await asyncio.wait_for(fire.ended(chat), 10)
        return [question["question"] for item in page["items"] if item["body"]["kind"] == "question" for question in item["body"]["questions"]]

    assert pi(stop) == ["First?"], "the turn is over, and nothing more is asked"


def test_an_old_chat_reads_the_same_from_pis_recording(pi, root):  # noqa: F811
    async def live(fire):
        chat = await fire.chat(effort="high")
        for words in (*CALL, "shorten"):
            await fire.say(chat, words)
        await fire.working(chat, "wait", "Working.")
        assert (await fire.lane.send(chat, "also this")).ok
        said = rows(await fire.ended(chat))
        await fire.layers.rename(chat, "Old notes")
        return said

    said = pi(live)
    [recording] = (root / "state" / "pi" / "native").glob("*/*.jsonl")
    own = root / "pi" / "sessions" / "work"
    own.mkdir(parents=True)
    text = recording.read_text().replace(recording.stem, "from-pi")
    (own / "from-pi.jsonl").write_text(text)

    async def old(fire):
        chat = "pi~native-from-pi"
        await _until(lambda: chat in _chats(fire.homes, "pi"), 20, "Pi's own chat")
        page = await fire.lane.history(chat, 0)
        options = await fire.lane.chat_options(chat)
        with (own / "from-pi.jsonl").open("a") as journal:  # Pi goes on with it in its own window
            last = json.loads(text.splitlines()[-1])["id"]
            journal.write(json.dumps({"type": "message", "id": "later", "parentId": last, "timestamp": "2026-12-01T11:00:00Z",
                                      "message": {"role": "user", "content": "Written in Pi"}}) + "\n")

        async def more():
            now = rows(await fire.lane.history(chat, 0))
            return now if ("user", "Written in Pi") in now else None
        return rows(page), options["effort"], options["context"]["usedTokens"], await fire.until(more, "the new message")

    read, effort, used, later = pi(old)
    slow = ("bash", "cancelled", "", None)  # the fake's waiting call never got a result
    assert [row for row in read if row != slow] == said
    assert ("status", json.dumps({"kind": "status", "type": "text", "text": "Compacted from 125,020 tokens",
                                  "presentation": "compaction"})) in read
    assert (effort, used) == ("high", 150)
    assert later == [*read, ("user", "Written in Pi")], "a message written in Pi shows after the others"


def test_a_chat_of_pis_own_goes_on_in_a_copy_and_its_own_file_stays_as_it_was(pi, root):  # noqa: F811
    own = root / "pi" / "sessions" / "work"
    own.mkdir(parents=True)
    stamp = "2026-11-01T10:00:00.000Z"
    said = [("user", [{"type": "text", "text": "Plan the tides"}]), ("assistant", [{"type": "text", "text": "Here is the plan."}])]
    (own / "from-pi.jsonl").write_text("".join(json.dumps(row) + "\n" for row in [
        {"type": "session", "version": 3, "id": "from-pi", "timestamp": stamp, "cwd": str(root)},
        *({"type": "message", "id": str(at), "parentId": str(at - 1) if at else None, "timestamp": stamp, "message": {
            "role": role, "content": content, **({"provider": "fake", "model": "one", "stopReason": "stop"} if role == "assistant" else {})}}
          for at, (role, content) in enumerate(said))]))
    before, source = (own / "from-pi.jsonl").read_bytes(), "pi~native-from-pi"

    async def carry(fire):
        await _until(lambda: source in _chats(fire.homes, "pi"), 20, "Pi's own chat")
        with pytest.raises(OrcaCallError, match="Write in it to carry it on here"):
            await fire.layers.rename(source, "Mine")
        copy = await fire.layers.carry_on(source)
        assert copy["title"] == "Plan the tides"
        assert (await fire.lane.send(copy["sessionId"], "hello")).ok
        return copy["sessionId"], rows(await fire.ended(copy["sessionId"]))

    copy, went = pi(carry)
    assert went[:2] == [("user", "Plan the tides"), ("assistant", "Here is the plan.")] and went[2] == ("user", "hello") and len(went) > 3
    assert (own / "from-pi.jsonl").read_bytes() == before

    async def again(fire):
        await _until(lambda: copy in _chats(fire.homes, "pi"), 20, "the copy")
        return (await fire.lane.chat_where(copy))["continues"], rows(await fire.lane.history(copy, 0))

    continues, kept = pi(again)
    assert continues["sessionId"] == source and kept == went, "it says what it carries on after a restart too"


def test_a_turn_fire_could_not_save_comes_back_from_the_recording(pi, root):  # noqa: F811
    async def live(fire):
        chat = await fire.chat()
        await fire.say(chat, "hello")
        await fire.working(chat, "wait", "Working.")
        assert (await fire.lane.send(chat, "also this")).ok
        await fire.ended(chat)
        return chat, rows(await fire.lane.history(chat))

    chat, said = pi(live)
    state = root / "state" / "pi" / "sessions.json"
    saved = json.loads(state.read_text())
    [entry] = saved.values()
    entry["turns"].pop()
    state.write_text(json.dumps(saved))

    async def again(fire):
        await _until(lambda: chat in _chats(fire.homes, "pi"), 20, "the chat")
        return [row for row in rows(await fire.lane.history(chat)) if row[0] in ("user", "assistant")]

    assert pi(again) == said
    assert pi(again) == said, "and once only"
