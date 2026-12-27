"""Fire's own behaviours, for every app Fire connects: each one works in the app's chat, or the app's features.json says why
it doesn't.

The behaviours are in ``app_behaviours.json``; the apps are found by ``every_connection.py``, so a new connection is asked
all of them without a line here. This half plays each app's recording (or fake) through Fire's own bridge, over the routes the
page calls, with no Orca (``REAL_ACP_APPS``: the real app against the made-up model, real_acp_apps.py). What a user sees and presses is asked by apps/fire/tests/e2e/test_app_behaviours_page.py.
"""
from __future__ import annotations

import asyncio
import base64
import contextlib
import json
import struct
from pathlib import Path

import httpx
import pytest

import every_connection
import real_acp_apps
from conftest import FakeResources
from fire_engine.app import create_app
from fire_engine.connections import Library
from fire_engine.heard import HeardMarks
from fire_engine.homes.chat import HomesChat
from fire_engine.homes.layers import Layers
from fire_engine.homes.supervisor import Homes
from fire_engine.lane import ChatLane
from fire_engine.voice_pipeline import consume_pending_control_interaction
from test_acp_bridge import _new_chat
from test_acp_recordings import NOTES, made_up_model
from test_connections import _shipped, _until, _with_env, root  # noqa: F401 - root is a fixture
from test_layers import BASE, ORIGIN, PORT, _NoOrca

TURNS = ("WAVE2_A_COMMAND_OUTPUT", "WAVE2_A_FILE_CHANGE")


class Play:
    """One chat of one app, and Fire's routes as the page has them."""

    def __init__(self, app: str, client, lane, homes, chat: str, work) -> None:
        self.app, self.client, self.lane, self.homes, self.chat, self.work = app, client, lane, homes, chat, work
        self.said: list[dict] = []  # the chat's items, after its turns

    async def get(self, path: str, /, **params):
        return await self.client.get(f"/api/chats/{self.chat}/{path}", params=params)

    async def post(self, path: str, /, **body):
        return await self.client.post(f"/api/chats/{self.chat}/{path}", json=body)

    def messages(self) -> list[tuple[str, str]]:
        return [(row["body"]["role"], "".join(b["text"] for b in row["body"]["blocks"])) for row in self.said
                if row["body"]["kind"] == "message" and row["body"]["role"] in ("user", "assistant")]

    async def turn(self, words: str) -> None:
        chats = self.lane._chat
        before = len((await chats.history(self.chat, 0))["items"])
        assert (await chats.send(self.chat, words)).ok
        for _ in range(300):
            page = await chats.history(self.chat, 0)
            waiting = next((i for i in page["items"] if i["body"]["kind"] == "approval" and i["itemId"] in page["actionablePromptIds"]), None)
            if waiting is not None:
                once = next(o["id"] for o in waiting["body"]["options"] if o["kind"] == "approve" and "always" not in o["id"])
                await chats.respond_approval(self.chat, waiting["itemId"], waiting["revision"], once)
            elif not page["working"] and len(page["items"]) > before + 1:
                self.said = page["items"]
                return
            await asyncio.sleep(0.1)
        raise AssertionError(f"{self.app}'s turn never ended: {json.dumps(page['items'])[-800:]}")


async def find(play: Play) -> bool | str:
    """What the find bar reads: the chat's messages with their words and their place, back to the first in pages."""
    found, before = [], max(item["sequence"] for item in play.said) + 1
    while True:
        page = (await play.get("history", before=before, limit=3)).json()
        found = [*page["items"], *found]
        if not page["hasOlder"]:
            break
        if page["oldestSequence"] >= before:
            return "the older pages don't go back"
        before = page["oldestSequence"]
    messages = [(row["role"], row["text"]) for row in found if row["kind"] == "message" and row["itemId"] and row["role"] in ("user", "assistant")]
    said = play.messages()
    assert [words for role, words in said if role == "user"] == list(TURNS) and len(said) > len(TURNS), said
    return messages == said or f"the chat says {said}, and its pages have {messages}"


def bitmap(side: int = 8) -> bytes:
    """A small BMP: a picture no agent is given as one."""
    rows = (b"\xe0\x5f\x1f" * side + b"\0" * (-3 * side % 4)) * side
    return b"BM" + struct.pack("<IHHI", 54 + len(rows), 0, 0, 54) + struct.pack("<IiiHHIIiiII", 40, side, side, 1, 24, 0, len(rows), 2835, 2835, 0, 0) + rows


async def convert_files(play: Play) -> bool | str:
    """The file goes into the app's own store, and so does the PNG made of it. Nothing but this chat's uploads is read."""
    data = bitmap()
    started = await play.post("attachments/start", name="scan.bmp", byteLength=len(data))
    if started.status_code != 200:
        return f"no attachment: {started.text}"
    upload = started.json()["uploadId"]
    await play.post("attachments/append", uploadId=upload, offset=0, contentBase64=base64.b64encode(data).decode())
    stored = (await play.post("attachments/commit", uploadId=upload)).json()["path"]
    beside = play.work / "beside.bmp"
    beside.write_bytes(data)
    for other in (beside, f"{stored}/../{Path(stored).name}", "/etc/hosts"):
        assert (await play.post("attachments/convert", path=str(other), name="scan.bmp")).status_code == 404, f"{other} is no upload of this chat"
    made = await play.post("attachments/convert", path=stored, name="scan.bmp")
    if made.status_code != 200:
        return made.text
    said = made.json()
    seen = await play.get("image", path=said["path"])
    assert Path(stored).read_bytes() == data, "the file the user attached stays as it was"
    sent = play.lane.layers.attachment_blocks(play.chat, [{"path": said["path"], "name": said["name"]}])
    got = (said["name"], seen.content[:4], [(block["label"], block["displayKind"]) for block in sent])
    return got == ("scan.png", b"\x89PNG", [("scan.png", "image")]) or f"{said} reads as {seen.content[:40]!r} and goes as {sent}"


async def commands(play: Play) -> bool | str:
    """The list row says the chat has a "/" list, and the route gives it. An app without one is never asked."""
    rows = [chat for p in play.homes.tree(play.app)["projects"] for w in p["workspaces"] for chat in w["chats"]]
    if not next(row for row in rows if row["sessionId"] == play.chat).get("composerPrompts"):
        return "its bridge gives no list"
    answer = await play.get("commands")
    listed = answer.json().get("commands") or []
    assert (await play.client.get(f"/api/chats/{play.chat}/commands", headers={"authorization": "Bearer agent"})).status_code in (401, 403)
    return bool(listed) and all(row["name"] and "/" not in row["name"][:1] and "description" in row for row in listed) or answer.text


async def search(play: Play) -> bool | str:
    """By name, by words and by pattern, in the chat's own folder. A link in it that leads out is not followed."""
    (play.work / "notes" / "needle.md").write_text("one\nA Needle in the hay\n")
    (play.work / "needles.txt").write_text("needles\n")
    (play.work.parent / "outside.md").write_text("a needle outside\n")
    if not (link := play.work / "needle-out.md").is_symlink():
        link.symlink_to(play.work.parent / "outside.md")
    if (answer := await play.get("files/list")).status_code != 200:
        return answer.text

    async def found(mode: str, query: str, **options) -> list:
        said = (await play.get("files/search", mode=mode, query=query, **options)).json()
        return [(row["path"], row.get("line"), row.get("column")) for row in said["items"]]

    listed = [row["path"] for row in answer.json()["items"]]
    assert {"needles.txt", "notes/first.md", "notes/needle.md"} <= set(listed) and "needle-out.md" not in listed, listed
    recent = [row["path"] for row in (await play.get("files/list", recent=["notes/second.md", "../outside.md", "gone.md"])).json()["items"]]
    assert recent[0] == "notes/second.md" and sorted(recent) == sorted(listed)
    assert await found("paths", "NEEDLE") == [("notes/needle.md", None, None), ("needles.txt", None, None)][::1 if len("notes/needle.md") < len("needles.txt") else -1]
    assert {path for path, *_ in await found("markdown", "")} == {path for path in listed if path.endswith(".md")}
    assert sorted(await found("content", "needle")) == [("needles.txt", 1, 1), ("notes/needle.md", 2, 3)]
    assert await found("content", "Needle", caseSensitive=True) == [("notes/needle.md", 2, 3)]
    assert await found("content", "needle", wholeWord=True) == [("notes/needle.md", 2, 3)]
    assert await found("content", "ne+dles$", useRegex=True) == [("needles.txt", 1, 1)]
    assert await found("content", "needle", includePattern="*.txt") == [("needles.txt", 1, 1)]
    assert await found("content", "needle", excludePattern="notes/**") == [("needles.txt", 1, 1)]
    return True


async def message_tools(play: Play) -> bool | str:
    """The page copies and folds the words it holds, so the engine must give them whole, each in a row of its own."""
    words = "Keep every line of this\n" + "\n".join(f"line {n} of a long message" for n in range(1, 400))
    await play.turn(words)
    rows = (await play.get("history", before=max(item["sequence"] for item in play.said) + 1, limit=50)).json()["items"]
    held = [row["text"] for row in rows if row["kind"] == "message" and row["role"] == "user" and row["itemId"]]
    return held[-1] == words or f"{len(words)} letters were sent, and the chat holds {len(held[-1])}"


async def unheard_replies(play: Play) -> bool | str:
    """The list row says a reply waits to be heard, when it ended out of view with the voice on, until its chat is opened."""
    marks = HeardMarks(play.work.parent / "heard")
    marks.watch(play.lane)
    play.homes.summary_listeners.add(marks.home_changed)

    def dot() -> bool:
        tree = marks.annotate(play.homes.tree(play.app), play.app)
        return next(chat["unheard"] for p in tree["projects"] for w in p["workspaces"] for chat in w["chats"] if chat["sessionId"] == play.chat)

    await play.turn("Say something while the voice is off")
    assert dot() is False, "nothing waits when the voice was off"
    marks.voice_opened()
    await asyncio.sleep(0.01)
    await play.turn("Say something out of view")
    if not await _soon(dot):
        return "a reply that ended out of view has no dot"
    chat = await play.lane.select(play.chat)
    finished = play.lane.latest_finished_turn()
    assert finished and marks.pending(chat.session_id, finished[1]), "opening the chat finds the reply to speak"
    assert dot() is False
    marks.voice_closed()
    return True


async def spoken_answers(play: Play) -> bool | str:
    """The app asks; the words "yes" and "no" choose what allows once and what refuses once, by the voice's own function."""
    chats, chosen, picked = play.lane._chat, {}, []
    answer = chats.respond_approval

    async def respond(chat, item, revision, option):
        picked.append(option)
        return await answer(chat, item, revision, option)

    chats.respond_approval = respond
    for words in ("no", "yes"):  # in this order: a yes makes the file, and Copilot asks about a new file only
        before = len((await chats.history(play.chat, 0))["items"])
        assert (await chats.send(play.chat, "WAVE2_A_FILE_APPROVAL")).ok
        for _ in range(100):  # the voice reads the approval from the lane, which follows the chat
            waiting = await play.lane.pending_approvals_in(play.chat)
            page = await chats.history(play.chat, 0)
            if waiting:
                break
            if not page["working"] and len(page["items"]) > before + 1:
                return "it asks before no tool"
            await asyncio.sleep(0.05)
        options = next(item for item in page["items"] if item["itemId"] == waiting[0].item_id)["body"]["options"]
        said = await consume_pending_control_interaction(play.lane, words, session_id=play.chat)
        if not said["delivered"]:
            return f"{words!r}: {said['text']}"
        assert said["text"] == {"yes": "Approved.", "no": "Denied."}[words]
        chosen[words] = next(option for option in options if option["id"] == picked[-1])
        print(play.app, words, "->", chosen[words], "of", [option["id"] for option in options])
        for _ in range(100):
            if not (await chats.history(play.chat, 0))["working"]:
                break
            await asyncio.sleep(0.05)
        else:
            raise AssertionError(f"{play.app} didn't go on after a spoken {words}")
    assert [chosen[words]["kind"] for words in ("yes", "no")] == ["approve", "deny"], chosen
    assert not any(word in f"{o['id']} {o['label']} {o.get('acpKind')}".lower() for o in chosen.values() for word in ("always", "session")), chosen
    return True


async def _soon(true) -> bool:
    for _ in range(40):
        if true():
            return True
        await asyncio.sleep(0.05)
    return False


LOOK = {"find": find, "convertFiles": convert_files, "commands": commands, "search": search, "messageTools": message_tools,
        "unheardReplies": unheard_replies, "spokenAnswers": spoken_answers}


@contextlib.asynccontextmanager
async def door(homes: Homes):
    lane = ChatLane(HomesChat(_NoOrca(), homes), allowed=None)
    lane.layers = lane._chat.layers = Layers(homes)
    guard, _app = create_app(port=PORT, lane=lane, resources=FakeResources(), warm=False)
    try:
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=guard), base_url=BASE, headers=ORIGIN) as client:
            yield client, lane
    finally:
        await lane.close()


def test_every_behaviour_is_asked():
    assert set(LOOK) == set(every_connection.BEHAVIOURS)


def test_a_gap_names_the_app_and_a_reason_that_is_no_longer_true_does_too():
    said = {"capabilities": {}, "behaviours": {"find": ("yes", None), "goal": ("not-built", "Not known."), "rewind": ("not-built", "It has no points.")}}
    assert every_connection.missing("new-app", {"find": True, "rewind": "nothing there"}, said) == []
    assert every_connection.missing("new-app", {"find": "no messages"}, said) == ["new-app: find is missing: no messages"]
    assert every_connection.missing("new-app", {"goal": "none"}, said) == ["new-app: goal is missing, and features.json doesn't say why: none"]
    assert every_connection.missing("new-app", {"other": "none"}, said) == ["new-app: other is missing, and features.json doesn't say why: none"]
    assert every_connection.missing("new-app", {"rewind": True}, said) == ["new-app: rewind works, and features.json says it doesn't"]


@pytest.mark.parametrize("app", every_connection.apps())
def test_a_yes_nobody_has_run_says_so(app):
    said = every_connection.features(app)
    unplayed = {name for name in every_connection.BEHAVIOURS if said["behaviours"].get(name, ("",))[0] == "yes"
                or said["capabilities"].get(name, ("",))[0] == "yes"} if said["messageBox"].get("notPlayed") else set()
    assert set(said["notPlayed"]) == unplayed, f"{app}: features.json's notPlayed names what nobody has run, and nothing else"
    assert all(why.strip() for why in said["notPlayed"].values())


@pytest.mark.parametrize("played", every_connection.programs())
def test_every_app_has_fires_own_behaviours_or_says_why_not(root, played, monkeypatch):  # noqa: F811
    app = every_connection.home_of(played)
    monkeypatch.setenv("FIRE_ACP_TRY", "all")
    if not_played := every_connection.features(played)["messageBox"].get("notPlayed"):
        pytest.skip(f"{app}: {not_played}")
    work = root / "work"
    (work / "notes").mkdir(parents=True)
    for name in NOTES:
        (work / "notes" / name).write_text("")

    async def scenario(program, env):
        library = Library(root, shipped=_shipped(app, str(program)))
        homes = Homes(root, root / "engine-state", tick_s=0.05, library=library)
        await homes.start()
        try:
            assert library.connect(app)[0] == 200
            _with_env(root, app, **env)
            await _until(lambda: homes.connected(app), 60, f"{app} connected")
            async with door(homes) as (client, lane):
                play = Play(app, client, lane, homes, await _new_chat(homes, app, work), work)
                for words in TURNS:
                    await play.turn(words)
                return {name: await look(play) for name, look in LOOK.items()}
        finally:
            await homes.close()

    try:
        with made_up_model(work, root / "model.jsonl") as model:
            seen = asyncio.run(asyncio.wait_for(scenario(*every_connection.install(played, root / "app", work, model)), 120))
    finally:
        real_acp_apps.close(root / "app")
    print(json.dumps(seen, indent=1))
    assert every_connection.missing(played, seen) == []
