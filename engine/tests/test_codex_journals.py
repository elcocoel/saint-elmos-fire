"""Codex keeps a chat in one file, hundreds of megabytes for a long one. What only looks for a chat (who runs whom, asked for every
listed chat at each start; where it is) reads none of those files, and what shows a chat reads its file beside the event loop, so the
rest of the connection never waits for it. The bridge here is the real one, and writes down every file it opens."""
from __future__ import annotations

import asyncio
import importlib
import json
import sys
from pathlib import Path

import pytest

from fire_engine.connections import LIBRARY_DIR, Library
from fire_engine.homes.chat import HomesChat
from fire_engine.homes.supervisor import Homes
from saint_elmo_kit.ahp_reducers import reduce
from test_codex_helper_chats import Threads, _titles
from test_connections import _program, _shipped, _until, _with_env, root  # noqa: F401 - root is a fixture

CHATS, BIG = 40, 3_000_000
WATCH = """import os,sys,threading
def seen(event,args):
    following=getattr(os,'O_EVTONLY',0)  # opened only to be told of changes: nothing is read
    if event=='open' and isinstance(args[0],(str,os.PathLike)) and '/sessions/' in str(args[0]) and not (args[2] or 0)&following:
        with_=os.open(os.environ['OPENED'],os.O_WRONLY|os.O_APPEND|os.O_CREAT,0o600)
        os.write(with_,(('loop ' if threading.current_thread() is threading.main_thread() else 'thread ')+os.path.basename(args[0])+chr(10)).encode());os.close(with_)
if any('connections/codex' in word for word in sys.orig_argv):sys.addaudithook(seen)
"""


def _event(at, **payload):
    return json.dumps({"timestamp": f"2026-12-01T10:00:{at % 60:02}Z", "type": "event_msg", "payload": payload}) + "\n"


def _turn(name, said="Hello", answer="Hi."):
    item = lambda kind, **more: {"type": "item_completed", "turn_id": name, "item": {"type": kind, "id": f"{name}-{kind}", **more}}  # noqa: E731
    return "".join(_event(n, **row) for n, row in enumerate([
        {"type": "task_started", "turn_id": name}, item("UserMessage", content=[{"type": "text", "text": said}]),
        item("Reasoning", summary_text=["**Reading**"], raw_content=[]),
        item("CommandExecution", command=["ls"], aggregated_output="a\nb", status="completed"),
        item("AgentMessage", content=[{"type": "Text", "text": answer}]),
        {"type": "token_count", "info": {"last_token_usage": {"input_tokens": 9, "output_tokens": 1, "total_tokens": 10}, "model_context_window": 40}},
        {"type": "task_complete", "turn_id": name}]))


def test_looking_for_a_chat_reads_no_file_and_showing_one_never_holds_the_rest(root):  # noqa: F811
    threads, opened, site = Threads(root), root / "opened", root / "site"
    site.mkdir()
    (site / "sitecustomize.py").write_text(WATCH)
    sent_to_the_model = json.dumps({"type": "response_item", "payload": {"text": "x" * BIG}}) + "\n"
    for n in range(CHATS):
        ident = threads.begin(f"Chat {n}", at=n)
        with Path(threads.rows[0]["path"]).open("a") as journal:
            journal.write(_turn("one") + sent_to_the_model + "".join(_turn(f"turn-{i}", answer=f"Answer {i}") for i in range(300)))
    chat, file = "codex~" + ident, Path(threads.rows[0]["path"])
    library = Library(root, shipped=_shipped("codex", _program(root, "codex", "fake_codex.py")))
    assert library.connect("codex")[0] == 200
    _with_env(root, "codex", HOME=str(root), FAKE_CODEX_THREADS=str(threads.file), PYTHONPATH=str(site), OPENED=str(opened))

    def reads():
        rows = [line.split() for line in opened.read_text().splitlines()] if opened.exists() else []
        opened.write_text("")
        return rows

    async def said(lane):
        return [item["body"]["blocks"][0]["text"] for item in (await lane.history(chat))["items"]
                if item["body"]["kind"] == "message" and item["body"]["role"] == "assistant"]

    async def run():
        homes = Homes(root, root / "engine-state", tick_s=0.05)
        await homes.start()
        try:
            await _until(lambda: homes.connected("codex") and len(_titles(homes)) == CHATS, 30, "the chats")
            assert reads(), "what it opens is seen: each file's first line says whose chat it is"
            while await asyncio.sleep(0.5, True) and reads():
                pass
            link, lane = homes.connected("codex").link, HomesChat(object(), homes)
            channels = [f"ahp-session:/{row['id']}" for row in threads.rows]
            for channel in channels:
                assert (await link.client.request("x-saint-elmo/crew", {"channel": channel.replace("session", "chat")}))["status"] == "ok"
                await link.client.request("x-saint-elmo/where", {"channel": channel.replace("session", "chat")})
            await lane.home_crews("codex")
            assert reads() == [], "nobody asked for a chat's messages"

            async def shown(last):
                for _ in range(200):
                    if (texts := await said(lane)) and texts[-1] == last:
                        return texts
                    await asyncio.sleep(0.05)
                raise AssertionError(texts[-2:])

            await shown("Answer 299")
            assert {(where, name) for where, name in reads()} == {("thread", file.name)}, "that chat's file alone, beside the event loop"
            with file.open("a") as journal:
                journal.write(_turn("later", answer="And later"))
            await shown("And later")
            assert ("loop", file.name) not in {(where, name) for where, name in reads()}
        finally:
            await homes.close()

    asyncio.run(asyncio.wait_for(run(), 90))


@pytest.fixture
def journal(monkeypatch):
    """The bridge's own module, as the bridge imports it."""
    monkeypatch.syspath_prepend(str(LIBRARY_DIR / "codex"))
    before = {name: sys.modules.pop(name, None) for name in ("journal", "asks", "recorded", "notices", "permissions")}
    yield importlib.import_module("journal")
    for name, module in before.items():
        sys.modules.pop(name, None)
        if module is not None:
            sys.modules[name] = module


@pytest.mark.parametrize("piece", [10_000_000, 1500])
@pytest.mark.parametrize("change", ["grown", "another file"])
def test_turns_put_together_at_once_are_the_turns_told_one_by_one(journal, tmp_path, monkeypatch, piece, change):
    monkeypatch.setattr(journal, "PIECE", piece)
    file, words = tmp_path / "rollout.jsonl", (lambda item: item["type"], lambda item: item.get("aggregatedOutput") or "", lambda item: "\n".join(item["summary_text"]))
    chat = type("Chat", (), {})()
    begun = {"status": 1, "modifiedAt": "2026-12-01T09:00:00Z", "turns": [], "title": "A chat"}
    old = "".join([_turn("one"), _event(1, type="task_started", turn_id="two"), _event(2, type="user_message", message="Again"),
                   _event(3, type="agent_reasoning", text="Hm."), _event(4, type="agent_message", message="So."),
                   _event(5, type="turn_aborted"), "not json event_msg\n", _event(6, type="user_message", message="Not answered yet"),
                   _event(7, type="agent_message", message="Half")])
    file.write_text(old)

    def read(state, offset, inode, by_book):
        last = False
        while not last:
            events, offset, last, inode, anew = journal.piece(file, offset, inode)
            book = journal.Book(state)
            if anew:
                book.empty()
                state = reduce("chat", state, {"type": "chat/truncated"}) if not by_book else state
            for start, event in events:
                active = book.active() if by_book else (state.get("activeTurn") or {}).get("id")
                for action in journal.told(start, event, active, chat, words):
                    if by_book:
                        book.add(action)
                    else:
                        state = reduce("chat", state, action)
            if by_book:
                state = book.into(state, anew)
        return state, offset, inode

    ends = []
    for by_book in (True, False):
        file.write_text(old)
        chat.__dict__.clear()
        state, offset, inode = read(begun, 0, None, by_book)
        if change == "grown":
            with file.open("a") as more:
                more.write(_event(8, type="agent_message", message="and whole") + _event(9, type="task_complete") + _turn("three") + '{"half a line')
        else:
            file.write_text(_turn("other"))
        ends.append(read(state, offset, inode, by_book)[0])
    book, told = ends
    assert [turn["message"]["text"] for turn in book["turns"]] == (["Hello", "Again", "Not answered yet", "Hello"] if change == "grown" else ["Hello"])
    for state in ends:
        state.pop("modifiedAt")
    assert book == told
