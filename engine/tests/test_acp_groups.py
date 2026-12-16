"""One map, not one build per app, in the shared ACP bridge:

* an app that keeps several agents of its own (Hermes' profiles, the row's ``groups``) runs one ACP process per group,
  and each group is a workspace in the panel, as Orca's worktrees are: its threads under it, its + starting a chat on
  that group's process with that group's own default model; a group that leaves the app's list leaves the panel, and
  Fire's own chats in it stay readable;
* Fire's attachments go as ACP content blocks: an image block when the app's ``promptCapabilities.image`` says it takes
  images, else a resource_link, for every app."""

from __future__ import annotations

import asyncio
import base64
import json
import os
from pathlib import Path

from fire_engine.connections import Library
from fire_engine.homes.supervisor import Homes

from test_connections import _program, _shipped, _until, root  # noqa: F401  (the fixture and helpers)

PROFILES = [{"id": "default", "model": "m-default", "active": True}, {"id": "inanna", "model": "m-fast"}]
#: A profile with no thread its ACP server lists (on this machine: inanna and fire, whose threads are CLI/TUI ones).
EMPTY = {"id": "quiet", "model": "m-deep"}
PNG = base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==")


async def _connected(root, homes):
    from fire_engine.connection_setup import ConnectionSetup

    setup = ConnectionSetup(homes)
    await homes.start()
    assert (await setup.act("hermes", "connect"))[0] == 200
    home = await _until(lambda: homes.connected("hermes"), 15, "connected")
    return setup, home


async def _reply(client, lane, session, text, count):
    channel = (await client.subscribe(session.replace("hermes~", "ahp-session:/", 1)))["defaultChat"]
    assert (await lane.send(session, text)).ok
    async with asyncio.timeout(10):
        while len(turns := (await client.subscribe(channel)).get("turns") or []) < count or \
                (await client.subscribe(channel)).get("activeTurn"):
            await asyncio.sleep(0.05)
    return turns[-1]["responseParts"][-1]["content"]


def test_each_hermes_profile_is_a_workspace_with_its_threads_and_its_own_new_chats(root, monkeypatch):
    from fire_engine.homes.chat import HomesChat
    from fire_engine.homes.layers import Layers

    starts = root / "starts"
    monkeypatch.setenv("FAKE_ACP_PROFILES", json.dumps([*PROFILES, EMPTY]))
    monkeypatch.setenv("FAKE_ACP_NO_THREADS", "quiet")
    monkeypatch.setenv("FAKE_ACP_STARTS", str(starts))
    library = Library(root, shipped=_shipped("hermes", _program(root, "hermes", "fake_acp.py")))

    async def run():
        homes = Homes(root, root / "engine-state", tick_s=0.05, library=library)
        setup, home = await _connected(root, homes)
        try:
            # every profile's process started (hermes -p <id> acp), one after the other, the app's default first
            assert starts.read_text().split() == ["default", "inanna", "quiet"]
            tree = await _until(lambda: (t := homes.tree("hermes")) and sum(
                len(w["chats"]) for p in t["projects"] for w in p["workspaces"]) == 2 and t, 10, "both threads")
            [project] = tree["projects"]
            assert project["name"] == "Profiles"
            workspaces = {w["name"]: w for w in project["workspaces"]}
            assert set(workspaces) == {"default", "inanna", "quiet"}
            assert workspaces["inanna"]["id"] == "hermes~group/inanna"
            assert [c["title"] for c in workspaces["inanna"]["chats"]] == ["inanna thread"]
            # a profile with no thread yet still has its row (kept), so its + can start the first one
            assert workspaces["quiet"]["chats"] == [] and workspaces["quiet"]["keep"] is True

            layers = Layers(homes)
            lane = HomesChat(object(), homes)
            lane.layers = layers
            # the + on a profile's row: a chat on that profile's own process
            started = await layers.start("hermes~group/inanna", "hermes", model=None, effort=None)
            assert await _reply(home.link.client, lane, started["sessionId"], "which profile", 1) == "profile:inanna"
            other = await layers.start("hermes~group/default", "hermes", model=None, effort=None)
            assert await _reply(home.link.client, lane, other["sessionId"], "which profile", 1) == "profile:default"
            # the dialog's models for a profile: its own default
            models = await layers.models("hermes~group/quiet", "hermes")
            assert [m["id"] for m in models["models"] if m["isDefault"]] == ["m-default"]  # what its process reported
            quiet = await layers.start("hermes~group/quiet", "hermes", model=None, effort=None)
            assert await _reply(home.link.client, lane, quiet["sessionId"], "which profile", 1) == "profile:quiet"
            # its chip offers that profile's process's models; a switch is that chat's alone
            assert (await lane.chat_options(quiet["sessionId"]))["model"] == "m-default"
            assert (await lane.set_chat_option(quiet["sessionId"], "model", "m-deep"))["ok"]
            assert await _reply(home.link.client, lane, quiet["sessionId"], "which model", 2) == "model:m-deep"
            # a listed thread continues on its own profile
            thread = workspaces["inanna"]["chats"][0]["sessionId"]
            assert await _reply(home.link.client, lane, thread, "which profile", 2) == "profile:inanna"
            tree = homes.tree("hermes")
            names = {w["name"]: len(w["chats"]) for p in tree["projects"] for w in p["workspaces"]}
            assert names == {"default": 2, "inanna": 2, "quiet": 1}
        finally:
            await setup.close()
            await homes.close()

    asyncio.run(asyncio.wait_for(run(), 60))
    saved = json.loads((root / "state" / "hermes" / "sessions.json").read_text())
    assert sorted(row.get("lane", "") for row in saved.values()) == ["default", "inanna", "quiet"]


def test_a_profile_added_later_appears_and_a_deleted_one_goes_its_own_chats_kept(root, monkeypatch):
    """The bridge follows the app's own list: in-process, so the test sets the pace."""
    from fire_engine import acp_home
    from fire_engine.acp_home import AcpHome

    monkeypatch.setenv("FAKE_ACP_PROFILES", json.dumps(PROFILES))
    program = _program(root, "hermes", "fake_acp.py")

    class Host:
        def __init__(self):
            self.states, self.requests, self.sessions = {}, {}, {}
        def add_channel(self, channel, state): self.states[channel] = state
        def remove_channel(self, channel): self.states.pop(channel, None)
        def emit(self, channel, action): return action
        def add_session(self, summary): self.sessions[summary["resource"]] = summary
        def remove_session(self, resource): self.sessions.pop(resource, None)
        def update_session(self, resource, changes): pass

    async def start(group):
        client = acp_home.AcpClient()
        await client.start(program, dict(os.environ), agent="hermes", args=["-p", group["id"], "acp"])
        return client

    listing = [PROFILES[0]]

    async def run():
        host = Host()
        home = AcpHome(host, await start(PROFILES[0]), "hermes", root / "sessions.json", group=PROFILES[0])
        follow = None
        try:
            await home.start()
            assert {s["_meta"]["saint-elmo/tree"]["workspaceName"] for s in host.sessions.values()} == {"default"}
            follow = asyncio.create_task(home.follow_groups(start, lambda: asyncio.sleep(0, list(listing)), 0.05))
            listing.append(PROFILES[1])
            await _until(lambda: "inanna" in {s["_meta"]["saint-elmo/tree"]["workspaceName"]
                                               for s in host.sessions.values()}, 10, "the new profile's thread")
            # a chat Fire started in it is saved, and stays readable when the profile goes
            await home.create_session(None, {"channel": "ahp-session:/mine", "workingDirectories": [root.as_uri()],
                                             "x-saint-elmo/workspace": "group/inanna"})
            listing.pop()
            await _until(lambda: not home.lanes["inanna"].alive, 10, "the profile retired")
            left = {s["resource"] for s in host.sessions.values()}
            assert "ahp-session:/mine" in left and "ahp-session:/acp-inanna.inanna-thread" not in left
            assert "group/inanna" not in home.root_agents()[0]["_meta"]["saint-elmo/workspaces"]
            await home.load(home.chats["ahp-chat:/mine"])  # opening it doesn't fail: its kept turns show
        finally:
            if follow:
                follow.cancel()
            for lane in home.lanes.values():
                await lane.client.close()

    asyncio.run(asyncio.wait_for(run(), 40))


def _blocks(root, monkeypatch, *, images: bool):
    from fire_engine.homes.chat import HomesChat
    from fire_engine.homes.layers import Layers

    prompts = root / "prompts"
    monkeypatch.setenv("FAKE_ACP_PROMPTS", str(prompts))
    if images:
        monkeypatch.setenv("FAKE_ACP_IMAGES", "1")
    library = Library(root, shipped=_shipped("hermes", _program(root, "hermes", "fake_acp.py")))
    work = root / "work"
    work.mkdir()
    (work / "notes.txt").write_text("hello")

    async def run():
        homes = Homes(root, root / "engine-state", tick_s=0.05, library=library)
        setup, home = await _connected(root, homes)
        try:
            assert {"attachments", "attachmentUpload"} <= set(home.link.client.profile["capabilities"])
            layers = Layers(homes)
            lane = HomesChat(object(), homes)
            lane.layers = layers
            await home.link.client.request("createSession", {"channel": "ahp-session:/a",
                                                              "workingDirectories": [work.as_uri()]})
            await _until(lambda: "ahp-session:/a" in home.link.sessions, 5, "the chat")
            # an upload into the bridge's own store, as the composer's chip does it
            started = await layers.upload("Start", "hermes~a", {"name": "dot.png", "byteLength": len(PNG)})
            await layers.upload("Append", "hermes~a", {"uploadId": started["uploadId"], "offset": 0,
                                                        "contentBase64": base64.b64encode(PNG).decode()})
            committed = await layers.upload("Commit", "hermes~a", {"uploadId": started["uploadId"]})
            assert (await layers.read_attachment("hermes~a", committed["path"]))["content"] == base64.b64encode(PNG).decode()
            receipt = await lane.send("hermes~a", "look", attachments=[
                {"path": committed["path"], "name": "dot.png"}, {"path": str(work / "notes.txt"), "name": "notes.txt"}])
            assert receipt.ok, receipt.error
            await _until(lambda: prompts.exists() and prompts.read_text().strip(), 10, "the prompt")
        finally:
            await setup.close()
            await homes.close()

    asyncio.run(asyncio.wait_for(run(), 40))
    return json.loads(prompts.read_text().splitlines()[0])


def test_attachments_go_as_image_blocks_when_the_app_takes_images(root, monkeypatch):
    text, image, link = _blocks(root, monkeypatch, images=True)
    assert text == {"type": "text", "text": "look"}
    assert image["type"] == "image" and image["mimeType"] == "image/png" and image["data"] == len(base64.b64encode(PNG))
    assert link == {"type": "resource_link", "uri": link["uri"], "name": "notes.txt", "mimeType": "text/plain", "size": 5}
    assert Path(link["uri"].removeprefix("file://")).name == "notes.txt"


def test_attachments_go_as_resource_links_when_it_does_not(root, monkeypatch):
    text, image, link = _blocks(root, monkeypatch, images=False)
    assert text["type"] == "text"
    assert image["type"] == "resource_link" and image["name"] == "dot.png" and image["mimeType"] == "image/png"
    assert link["type"] == "resource_link"


def test_resource_read_serves_only_the_store_and_the_chats_folders(root):
    from fire_engine.acp_home import AcpHome, Chat
    from saint_elmo_kit.host import RpcError
    import pytest

    class Host:
        states, requests = {}, {}
        def add_channel(self, channel, state): self.states[channel] = state
        def emit(self, channel, action): return action
        def add_session(self, summary): pass

    class Client:
        capabilities = {}
        on_update = on_permission = None

    home = AcpHome(Host(), Client(), "hermes", root / "state" / "sessions.json")
    (root / "work").mkdir()
    (root / "work" / "a.txt").write_text("a")
    home.add(Chat("c", "v", root / "work", "Chat"))

    async def read(path):
        return await home.resource_read(None, {"uri": Path(path).as_uri(), "encoding": "utf-8"})

    assert asyncio.run(read(root / "work" / "a.txt"))["data"] == "a"
    with pytest.raises(RpcError):
        asyncio.run(read("/etc/hosts"))


def test_a_message_of_files_alone_is_sendable_and_has_no_empty_text_block(root):
    from fire_engine.acp_home import AcpHome

    (root / "a.txt").write_text("a")
    message = {"text": "", "attachments": [{"type": "resource", "uri": (root / "a.txt").as_uri(), "label": "a.txt"}]}
    assert AcpHome._sendable(message)
    assert [b["type"] for b in asyncio.run(AcpHome.prompt_blocks(message, images=True))] == ["resource_link"]
    assert not AcpHome._sendable({"text": " "})
    assert not AcpHome._sendable({"text": "x", "attachments": [{"uri": "https://example.com/a"}]})
