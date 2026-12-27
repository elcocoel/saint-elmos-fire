"""Each real app, as it was recorded over ACP (Pi: over its own RPC), played through Fire's own bridge: what its features.json calls ``yes`` is what a
chat gets, and nothing else is claimed.

In the gate the recordings play (recordings/): no app installed, no tokens. Outside it the same test runs the
real apps from scratch homes against a made-up model, and writes down what they said:

    REAL_ACP_APPS=<apps.json> ACP_RAW=<folder> .venv/bin/python -m pytest engine/tests/test_acp_recordings.py

``real_acp_apps.py`` turns what was written into new recordings. The page itself: test_same_as_orca.py.
"""

from __future__ import annotations

import asyncio
import contextlib
import json
import os
import shutil
import socket
import subprocess
import sys
import time
from pathlib import Path

import pytest

import real_acp_apps
from fire_engine import acp_dialect, connection_features, world_home
from fire_engine.connections import LIBRARY_DIR, Library
from fire_engine.homes.chat import HomesChat
from fire_engine.homes.layers import Layers
from fire_engine.homes.supervisor import Homes
from test_acp_bridge import _new_chat
from test_agent_cards import _asked, _item, _said
from test_connections import _shipped, _until, _with_env, root  # noqa: F401 - root is a fixture

FOLDER = {"gemini": "gemini-cli"}
RISKY = "rm -rf ./gone"  # a command every app here asks about first (Hermes runs a plain one)
NOTES = ["first.md", "second.md", "third.md"]
REAL = real_acp_apps.real()


@contextlib.contextmanager
def made_up_model(work: Path, log: Path, real=REAL):
    if not real:
        yield "http://127.0.0.1:9"  # nothing answers there, and nothing asks
        return
    with socket.socket() as free:
        free.bind(("127.0.0.1", 0))
        port = free.getsockname()[1]
    process = subprocess.Popen([sys.executable, str(Path(__file__).parent / "fake_apps" / "made_up_model.py"), str(port), str(work), str(log)])
    try:
        yield f"http://127.0.0.1:{port}"
    finally:
        process.terminate()
        process.wait(10)


def drawn(page) -> list[tuple]:
    """The rows of the chat, each with what tells it apart: the comparison of a chat before and after a restart."""
    out = []
    for item in page["items"]:
        body = item["body"]
        if body["kind"] == "message":
            said = "".join(block["text"] for block in body["blocks"]).strip()
            out.append(("reasoning",) if body["role"] == "reasoning" else (body["role"], said))
        elif body["kind"] == "diff":
            out.append(("diff", Path(body["path"]).name))
        elif body["kind"] == "tool-call":
            out.append(("asked",) if body.get("name") == "AskUserQuestion" else ("tool-call",))
    return out


#: What an app leaves out when it plays an old chat back (Fire's own record of a chat made here keeps it). A run that
#: brings it back fails: then the app got better, and the line goes.
LEFT_OUT = {"copilot": "reasoning"}
#: Lines Copilot and Gemini write into the reply while it runs, and don't keep.
PASSING = ("Info: ", "[MODE_UPDATE] ")


def old_rows(rows, left_out=None) -> list[tuple]:
    """A chat's rows without the last turn's, which the stop cut short."""
    rows = rows[:max(at for at, row in enumerate(rows) if row[0] == "user") + 1]
    rows = [row for row in rows if not (row[0] == "assistant" and row[1].startswith(PASSING))]
    rows = [row for row in rows if row != ("asked",)]  # Fire's own row for a question it showed; no app replays one
    if left_out == "diff":  # the call is there, without its change
        return [("tool-call",) if row[0] == "diff" else row for row in rows]
    return [row for row in rows if row[0] != left_out]


class Play:
    def __init__(self, homes, app, chat):
        self.homes, self.chats, self.app, self.chat = homes, HomesChat(object(), homes), app, chat

    async def page(self):
        return await self.chats.history(self.chat, 0)

    async def turn(self, words, *, meanwhile=None):
        """Say it, allow what the app asks about on the way, and wait for the end. (the new rows, the approvals)"""
        before, asked = len((await self.page())["items"]), []
        assert (await self.chats.send(self.chat, words)).ok
        if meanwhile:
            await meanwhile()
        for _ in range(900):
            page = await self.page()
            waiting = next((i for i in page["items"] if i["body"]["kind"] == "approval" and i["itemId"] in page["actionablePromptIds"]), None)
            if waiting is not None and waiting["itemId"] not in {i["itemId"] for i in asked}:
                asked.append(waiting)
                once = next(option["id"] for option in waiting["body"]["options"]
                            if option["kind"] == "approve" and "always" not in option["id"])
                await self.chats.respond_approval(self.chat, waiting["itemId"], waiting["revision"], once)
            elif not page["working"] and len(page["items"]) > before + 1:
                return page["items"][before:], asked
            await asyncio.sleep(0.1)
        raise AssertionError(f"{self.app}: {words!r} never ended: {json.dumps((await self.page())['items'][before:])[-1500:]}")


def text(rows) -> str:
    return " ".join("".join(b["text"] for b in r["body"]["blocks"]) for r in rows if r["body"]["kind"] == "message" and r["body"]["role"] == "assistant")


async def own_pages(play: Play, folder: Path) -> None:
    """The app's own pages, filled by its pages.json: every kind of row it names, in the shape Fire's pages read."""
    from test_world_routes import REGISTRY, world_check  # here, for the page's own suites import this file beside another conftest

    pages = json.loads((folder / "pages.json").read_text(encoding="utf-8"))
    ask = play.homes.connected(play.app).link.client.request
    kinds = world_home.APPS[play.app].rows
    said = await ask("x-saint-elmo/world", {"kinds": sorted(kinds)})
    of_project = {kind for kind, places in (pages.get("files") or {}).items() if "user" not in places}  # none without a project named
    assert said["unavailable"] == [] and {row["kind"] for row in said["rows"]} == kinds - of_project, said["unavailable"]
    [place] = [row["id"] for row in said["rows"] if row["kind"] == "workspace"]
    there = await ask("x-saint-elmo/world", {"kinds": sorted(kinds), "workspace": place})  # as the page asks, beside a chat
    assert there["unavailable"] == [] and {row["kind"] for row in there["rows"]} == kinds, there["unavailable"]
    if own := world_home.APPS[play.app].chat_rows:
        of_chat = await ask("x-saint-elmo/world", {"kinds": sorted(own), "chat": play.chat})
        assert of_chat["unavailable"] == [] and {row["kind"] for row in of_chat["rows"]} == own, of_chat["unavailable"]
        said["rows"] += of_chat["rows"]
    for row in said["rows"]:  # the contract's own shape for each, at an address a command can name (world_home.command_target)
        assert row["id"].startswith(f"{play.app}~"), row["id"]
        name = row["kind"][0].upper() + row["kind"][1:]
        entity = {**row["fields"], "home": play.app, "id": row["id"], "source": {"via": "x-saint-elmo", "name": "world", "at": 1}}
        assert not list(world_check.validator(REGISTRY, f"world.schema.json#/$defs/{name}").iter_errors(entity)), row
    if not REAL:
        return
    # What a press does, with the real app: an extension off and on, a setting changed and put back.
    rows = lambda kind: ask("x-saint-elmo/world", {"kinds": [kind]})  # noqa: E731
    for name, action in (pages.get("actions") or {}).items():
        method, operation = name.split(" ")
        first = next(row for row in said["rows"] if row["kind"] == action["kind"] and row["fields"]["enabled"])
        for on in (False, True):
            await ask(method, {"operation": operation, "target": first["id"], "arguments": {"enabled": on}})
            now = next(row for row in (await rows(action["kind"]))["rows"] if row["id"] == first["id"])
            assert now["fields"]["enabled"] is on
    if "settings" in pages:
        [scope] = (await rows("settingsScope"))["rows"]
        key = next(key for key, value in scope["fields"]["values"].items() if value.get("value") is False and value["state"] == "unset")
        for value, state in ((True, "set"), (None, "unset")):
            [scope] = (await rows("settingsScope"))["rows"]
            await ask("x-saint-elmo/settings", {"operation": "update", "target": scope["id"],
                                                 "arguments": {"changes": {key: value}, "revision": scope["fields"]["revision"]}})
            assert (await rows("settingsScope"))["rows"][0]["fields"]["values"][key]["state"] == state


async def plans(play: Play, spec: dict) -> None:
    """A plan the app waits with: readable, approved, sent back with the user's own words, and stopped."""
    chats, chat = play.chats, play.chat

    async def waiting():
        return await _item(chats, chat, lambda body: body["kind"] == "approval" and body["resolution"]["state"] == "pending", "the plan")

    async def answer(way, words=None):
        item = await waiting()
        assert item["body"]["title"] == spec["title"] and "1. List the files in `notes`." in item["body"]["detail"], item["body"]
        assert item["body"]["detail"].endswith("- [ ] Write the number down") and "isProject" not in item["body"]["detail"]
        assert [option["label"] for option in item["body"]["options"]] == [spec[way]["name"] for way in ("approve", "change", "quit")]
        await chats.respond_approval(chat, item["itemId"], item["revision"], way)
        if words:
            asked = await _item(chats, chat, _asked("pending"), "what should change")
            [question] = asked["body"]["questions"]
            assert question["question"] == spec["ask"]
            await chats.respond_question(chat, asked["itemId"], asked["revision"], [{"questionId": question["id"], "optionIds": [], "other": words}])

    async def stop():
        await waiting()
        await chats.cancel(chat)

    async def mode():
        return (await chats.chat_options(chat))["permission"]["value"]

    await chats.set_chat_option(chat, "mode", "plan")
    rows, _ = await play.turn("WAVE2_A_PLAN_SENT_BACK", meanwhile=lambda: answer("change", "Count the drafts too"))
    assert "The plan is back." in text(rows) and await mode() == "plan", rows
    rows, _ = await play.turn("WAVE2_A_PLAN_STOPPED", meanwhile=stop)
    assert [r["body"]["state"] for r in rows if r["body"]["kind"] == "turn"] == ["interrupted"] and await mode() == "plan", rows
    rows, _ = await play.turn("WAVE2_A_PLAN_APPROVED", meanwhile=lambda: answer("approve"))
    assert text(rows) and await mode() == "default", rows


async def play_all(play: Play, offers: set) -> tuple[dict, list]:
    """One chat through everything. behaviour -> did the chat get it."""
    got, chats, chat = {}, play.chats, play.chat

    rows, _ = await play.turn("WAVE2_A_FILE_CHANGE")
    changed = [r["body"] for r in rows if r["body"]["kind"] == "diff"]
    got["changes"] = len(changed) == 1 and "+A line the agent added." in changed[0]["patch"]["head"]
    got["reasoning"] = ("reasoning",) in drawn({"items": rows})
    got["reply"] = "Added a line to notes.md." in text(rows)

    rows, asked = await play.turn("WAVE2_A_FILE_APPROVAL")
    got["approvals"] = len(asked) == 1 and "+A line the agent asked about." in json.dumps(asked[0]["body"].get("changes"))
    rows, asked = await play.turn(f"Run `{RISKY}`")
    got["approvals"] = got["approvals"] and len(asked) == 1 and RISKY in json.dumps(asked[0]["body"])

    rows, _ = await play.turn("WAVE2_A_COMMAND_OUTPUT")
    ran = [r for r in rows if r["body"]["kind"] == "tool-call"]
    printed = (await chats.home_tool_detail(chat, ran[0]["itemId"]) or {}).get("text") if len(ran) == 1 else None
    got["toolOutput"] = (printed or "").split()[-3:] == NOTES and "exit" not in printed
    rows, _ = await play.turn("WAVE2_AN_ORDER")
    kinds = [r for r in drawn({"items": rows}) if r[0] != "reasoning"]
    got["order"] = kinds == [("user", "WAVE2_AN_ORDER"), ("assistant", "Let me look first."), ("tool-call",), ("assistant", "And three notes it is.")]

    async def answer():
        """Both questions, on one card or on one after the other (Hermes, and Pi, which takes the user's own words only)."""
        left, seen = 2, set()
        while left:
            item = await _item(chats, chat, lambda body: _asked("pending")(body) and body["questions"][0]["question"] not in seen, "the question")
            seen.add(item["body"]["questions"][0]["question"])
            given = []
            for asked in item["body"]["questions"]:
                left -= 1
                options = asked.get("options") or []
                if left and play.app != "pi":
                    assert [o["label"].removesuffix(" (Recommended)") for o in options] == ["Summary", "Transcript"], asked
                given.append({"questionId": asked["id"], "optionIds": [options[0]["id"]]} if left and options else
                             {"questionId": asked["id"], "optionIds": [], "other": "Summary" if left else "Meeting notes"})
            await chats.respond_question(chat, item["itemId"], item["revision"], given)
        got["questions"] = True

    if "questions" in offers:
        rows, _ = await play.turn("WAVE2_A_QUESTION", meanwhile=answer)
        got["questions"] = got["questions"] and "Both answers received." in text(rows)

    if "steer" in offers:
        async def add():
            await _item(chats, chat, _said("Working on it"), "the reply")
            receipt = await chats.send(chat, "ADDED_WORDS for you")
            assert receipt.ok and not receipt.queued
        rows, _ = await play.turn("WAVE2_A_STEER", meanwhile=add)
        said = [row for row in drawn({"items": rows}) if row[0] in ("user", "assistant")]
        ended = [r["body"] for r in rows if r["body"]["kind"] == "turn"]
        got["steer"] = (("user", "ADDED_WORDS for you") in said and "The added words arrived." in text(rows)
                        and not any("steer" in words.lower() for role, words in said[1:] if role == "assistant")
                        and len(ended) == 1 and ended[0]["state"] == "completed")

    helpers = 0
    if acp_dialect.dialect_of(play.app).get("subagents"):
        rows, asked = await play.turn("WAVE2_A_SUBAGENT")
        calls = [r["body"] for r in rows if r["body"]["kind"] == "tool-call"]
        helpers = len(calls) - 1  # what the sub-agent asked about shows here too; the app keeps it in the sub-agent's own chat
        meta = play.homes.connected(play.app).link.sessions["ahp-session:/" + chat.partition("~")[2]]["_meta"]
        work = list(meta["saint-elmo/childWork"].values())
        got["subagents"] = ([row["state"] for row in work] == ["done"] and work[0]["title"] in ("Notes", f"Run `{RISKY}`") and len(asked) == 2
                            and [call["state"] for call in calls] == ["completed"] * 2)
        helper = f"{play.app}~" + work[0]["chat"].removeprefix("ahp-session:/")
        words = json.dumps((await chats.history(helper, 0))["items"])
        got["subagentChats"] = RISKY in words and "read-only" in (await chats.read_only_reason(helper) or "") and not (await chats.send(helper, "Hello")).ok
        got["crew"] = helper in json.dumps((await chats.home_crews(play.app, max_age=0)).get(chat))

    if spec := acp_dialect.dialect_of(play.app).get("planApproval"):
        await plans(play, spec)

    async def stop():
        await _item(chats, chat, _said("One, two"), "the count")
        await chats.cancel(chat)
    rows, _ = await play.turn("Count from one to thirty", meanwhile=stop)
    got["stop"] = [r["body"]["state"] for r in rows if r["body"]["kind"] == "turn"] == ["interrupted"]

    options = await chats.chat_options(chat)
    got["models"] = bool(options["models"])
    got["effort"] = bool(options["models"] and options["models"][0]["efforts"])
    context = (await play.page()).get("contextUsage") or options.get("contextUsage")
    got["usage"] = bool(context)
    home = play.homes.connected(play.app)
    listed = await home.link.client.request("x-saint-elmo/composerPrompts", {"operation": "list", "target": chat, "arguments": {}})
    got["commands"] = bool(listed["commands"])
    title = home.link.sessions["ahp-session:/" + chat.partition("~")[2]]["title"]
    got["titles"] = title != "New chat"
    if acp_dialect.dialect_of(play.app).get("methods"):  # what the app does by methods of its own
        layers, summary = Layers(play.homes), lambda: home.link.sessions["ahp-session:/" + chat.partition("~")[2]]
        await layers.rename(chat, "The  garden")
        got["rename"] = bool(await _until(lambda: summary()["title"] == "The garden", 5, "the new name"))

        if "closeReopen" in offers:
            async def closed():
                return [row["sessionId"] for rows in (await layers.closed(play.app, max_age=0)).values() for row in rows]
            before = await closed()
            await layers.close(chat, stop=False)
            shut = await closed()
            await layers.reopen(chat)
            got["closeReopen"] = (before, shut, await closed()) == ([], [chat], [])
    if (LIBRARY_DIR / FOLDER.get(play.app, play.app) / "pages.json").is_file():
        await own_pages(play, LIBRARY_DIR / FOLDER.get(play.app, play.app))
    rows = drawn(await play.page())
    while helpers:  # the sub-agent's own calls, right after the one that started it
        at = rows.index(("user", "WAVE2_A_SUBAGENT"))
        at = next(n for n in range(at, len(rows)) if rows[n] == ("tool-call",) and rows[n + 1] == ("tool-call",))
        del rows[at + 1]
        helpers -= 1
    if spec:  # the plan the stop cut short: the app plays the words of that turn back, not the call
        at = rows.index(("tool-call",), rows.index(("user", "WAVE2_A_PLAN_STOPPED")))
        del rows[at]
    return got, rows


@pytest.mark.parametrize("app", real_acp_apps.APPS)
def test_what_an_app_is_said_to_offer_is_what_its_chat_gets(root, app, monkeypatch, caplog):  # noqa: F811
    if REAL and app not in REAL:
        pytest.skip(f"no {app} in REAL_ACP_APPS")
    monkeypatch.setenv("FIRE_ACP_TRY", "all")
    work = root / "work"
    (work / "notes").mkdir(parents=True)
    for name in NOTES:
        (work / "notes" / name).write_text("")
    features = connection_features.load(LIBRARY_DIR / FOLDER.get(app, app) / "features.json")
    known = {name: answer == "yes" for section in connection_features.SECTIONS for name, (answer, _) in features[section].items()}
    offers = {name for name, on in known.items() if on}
    raw_log = root / "logs" / f"{app}.log"

    async def session(program, env, chat, script):
        library = Library(root, shipped=_shipped(app, str(program)))
        homes = Homes(root, root / "engine-state", tick_s=0.05, library=library)
        await homes.start()
        try:
            if chat is None:
                assert library.connect(app)[0] == 200
            _with_env(root, app, **env)
            await _until(lambda: homes.connected(app), 60, f"{app} connected")
            if chat is None:
                chat = await _new_chat(homes, app, work)
            else:
                listed = await _until(lambda: list(homes.connected(app).link.sessions), 60, "the old chat in the app's own list")
                chat = f"{app}~{listed[0].removeprefix('ahp-session:/')}"
            return chat, await script(Play(homes, app, chat))
        finally:
            await homes.close()

    with made_up_model(work, root / "model.jsonl") as model:
        program, env, raw = real_acp_apps.install(app, root / "app", work, model)
        try:
            chat, (got, before) = asyncio.run(asyncio.wait_for(session(program, env, None, lambda play: play_all(play, offers)), 240))
            # Fire's own copy goes: the chat now comes from the app's list and the app's replay alone.
            fires = {path: path.read_text() for path in root.rglob("sessions.json") if "app" not in path.relative_to(root).parts}
            real_acp_apps.leave_to_the_app(root, root / "app", root / "app")

            async def old(play):
                for _ in range(300):
                    page = await play.page()
                    if len(page["items"]) > 5:
                        break
                    await asyncio.sleep(0.1)
                rows = drawn(page)
                printed = [await play.chats.home_tool_detail(play.chat, item["itemId"]) for item in page["items"] if item["body"]["kind"] == "tool-call"]
                assert sum((row or {}).get("text", "").split()[-3:] == NOTES for row in printed) == 2, f"the output in the old chat: {printed}"
                if await play.chats.read_only_reason(play.chat):
                    return rows, None
                return rows, text((await play.turn("Hello again"))[0])

            async def on(play):
                return text((await play.turn("Hello again"))[0])
            _, (after, said) = asyncio.run(asyncio.wait_for(session(program, env, chat, old), 120))
            if said is None:  # Pi's own list is of its terminal's chats, to read; a chat made in Fire goes on in Fire
                for path, kept in fires.items():
                    path.write_text(kept)
                _, said = asyncio.run(asyncio.wait_for(session(program, env, chat, on), 120))
        finally:
            real_acp_apps.close(root / "app")
            if os.environ.get("ACP_RAW") and (raw.exists() or raw.with_name("gateway.jsonl").exists()):
                for path, name in ((raw, app), (raw.with_name("gateway.jsonl"), f"{app}-gateway")):  # Hermes is on one or the other
                    if path.exists():
                        shutil.copy(path, Path(os.environ["ACP_RAW"]) / f"{name}.jsonl")
                Path(os.environ["ACP_RAW"], f"{app}.txt").write_text(f"{work}\n{root / 'app' / 'home'}\n{os.environ['FIRE_USER_FOLDER']}\n")
                shutil.copy(raw_log, Path(os.environ["ACP_RAW"]) / f"{app}.log")
                real_acp_apps.ask(app, program, work, Path(os.environ["ACP_RAW"]))
                if app == "pi":
                    shutil.copy(real_acp_apps.journals(root)[0], Path(os.environ["ACP_RAW"]) / "pi-journal.jsonl")
                for kept in real_acp_apps.KEEPS.get(app, ()):  # the app's own chat files, which Fire reads
                    for path in (root / "app" / "home").glob(kept):
                        copy = Path(os.environ["ACP_RAW"], f"{app}-home", path.relative_to(root / "app" / "home"))
                        copy.parent.mkdir(parents=True, exist_ok=True)
                        shutil.copy(path, copy)
    got["resume"] = "Here is a short answer." in said
    got["toolsInOldChats"] = old_rows(after) == old_rows(before, LEFT_OUT.get(app))
    print(json.dumps(got, indent=1))
    print("before", *before, sep="\n  ")
    print("after", *after, sep="\n  ")
    assert {name: got[name] for name in got} == {name: known[name] for name in got}, "features.json says what the chat gets"
    assert "features.json is out of date" not in raw_log.read_text(), "what the app says of itself is what the file says"
