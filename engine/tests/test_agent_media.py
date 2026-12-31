"""The markdown images a chat's words name, as Orca routes and resolves them,
and the image route serving them. Fake Orca chat; no Orca."""

from __future__ import annotations

import os

import pytest
from fastapi.testclient import TestClient

from conftest import THROWAWAY, FakeResources, run
from fire_engine.app import create_app
from fire_engine.lane import ChatLane
from fire_engine.named_paths import (NamedPaths, clean_ref, item_paths, item_refs, markdown_image_destinations,
                                   resolve_ref, workspace_folder)
from test_attachment_routes import BASE, PNG, PORT, AttachChat, store  # noqa: F401 - store is a fixture

REPLY = ("Here it is: ![square](docs/shots/square.png) and ![home](~/Pictures/a%20b.png \"title\"), "
         "![abs](/tmp/Fire/out/my%20shot.png?raw=1#L2), ![spaced](</tmp/Fire/out/two words.png>), "
         "![web](https://example.com/x.png), ![data](data:image/png;base64,AAAA), ![frag](#top), "
         "![up](../outside.png), ![ref][logo] and a link [notes](docs/notes.md).\n\n"
         "[logo]: ./assets/logo.png\n")

MEDIA_PAGE = {"working": False, "fence": 1, "items": [
    {"itemId": "a1", "sequence": 1, "revision": 1,
     "body": {"kind": "message", "role": "assistant", "blocks": [{"type": "text", "text": REPLY}]}},
    {"itemId": "t1", "sequence": 2, "revision": 1,
     "body": {"kind": "tool-call", "name": "Read", "state": "completed",
              "input": {"file_path": "/tmp/Fire/out/read me.png"}}},
]}


@pytest.fixture
def served(store):  # noqa: F811 - the shared store fixture, by name
    chat = AttachChat([MEDIA_PAGE])
    lane = ChatLane(chat, allowed={THROWAWAY})
    guard, _app = create_app(port=PORT, lane=lane, resources=FakeResources(), warm=False)
    with TestClient(guard, base_url=BASE) as client:
        yield client, chat


def test_markdown_image_destinations_route_as_orca_does():
    found = list(markdown_image_destinations(REPLY))
    # The query and fragment go and %XX is decoded (routeNativeChatHref); web, data and fragment-only ones are not paths.
    assert found == ["docs/shots/square.png", "~/Pictures/a b.png", "/tmp/Fire/out/my shot.png",
                     "/tmp/Fire/out/two words.png", "../outside.png", "./assets/logo.png"]
    # A link is not an image; text without markdown names none.
    assert "docs/notes.md" not in found and list(markdown_image_destinations("plain /a/b.png words")) == []


def test_relative_refs_are_kept_as_written_and_dot_dot_is_refused():
    assert item_refs(MEDIA_PAGE["items"][0]) == {"docs/shots/square.png", "~/Pictures/a b.png", "assets/logo.png"}
    assert {"/tmp/Fire/out/my shot.png", "/tmp/Fire/out/two words.png"} <= item_paths(MEDIA_PAGE["items"][0])
    for bad in ("../x.png", "a/../../x.png", "/abs.png", "~other/x.png", "https://h/x.png", "", "a\x00.png", "."):
        assert clean_ref(bad) is None, bad
    assert clean_ref("./a//b.png") == "a/b.png" and clean_ref("~/./p.png") == "~/p.png"


def test_a_ref_resolves_under_the_workspace_folder_or_home():
    assert workspace_folder("r1::/tmp/Fire") == "/tmp/Fire"
    assert workspace_folder("r1::/tmp/Fire::workspace:9f") == "/tmp/Fire"
    assert workspace_folder("folder-only") is None
    assert resolve_ref("docs/shots/square.png", "r1::/tmp/Fire") == "/tmp/Fire/docs/shots/square.png"
    assert resolve_ref("~/Pictures/a b.png", "r1::/tmp/Fire") == os.path.expanduser("~/Pictures/a b.png")
    assert resolve_ref("../x.png", "r1::/tmp/Fire") is None and resolve_ref("a.png", "nokey") is None


def test_named_refs_reindex_with_the_history():
    class History:
        def __init__(self):
            self.rows = [dict(MEDIA_PAGE["items"][1])]

        async def items(self, session_id):
            return list(self.rows)

    history = History()
    named = NamedPaths(history)
    assert run(named.names(THROWAWAY, "/tmp/Fire/out/read me.png"))  # a Read tool's input, as since A2
    assert not run(named.names_ref(THROWAWAY, "docs/shots/square.png"))
    history.rows.append(dict(MEDIA_PAGE["items"][0]))
    assert run(named.names_ref(THROWAWAY, "docs/shots/square.png"))
    assert run(named.names_ref(THROWAWAY, "./docs/shots/square.png"))  # the same destination, normalised
    assert not run(named.names_ref(THROWAWAY, "docs/other.png"))


def test_a_picture_named_before_does_not_wait_for_the_history():
    class History:
        reads = 0

        async def items(self, session_id):
            self.reads += 1
            return [dict(row) for row in MEDIA_PAGE["items"][:2]]

    history = History()
    named = NamedPaths(history)
    assert run(named.names(THROWAWAY, "/tmp/Fire/out/read me.png"))
    read = history.reads
    for _ in range(3):
        assert run(named.names(THROWAWAY, "/tmp/Fire/out/read me.png"))
        assert run(named.names_ref(THROWAWAY, "docs/shots/square.png"))
    assert history.reads == read


def test_the_image_route_serves_a_named_markdown_image_resolved_as_orca_does(served):
    client, chat = served
    cases = {
        "docs/shots/square.png": "/tmp/Fire/docs/shots/square.png",
        "assets/logo.png": "/tmp/Fire/assets/logo.png",           # a reference definition's ./assets/logo.png
        "~/Pictures/a b.png": os.path.expanduser("~/Pictures/a b.png"),
        "/tmp/Fire/out/my shot.png": "/tmp/Fire/out/my shot.png",  # decoded from my%20shot.png
        "/tmp/Fire/out/read me.png": "/tmp/Fire/out/read me.png",  # a Read tool's image
    }
    for path, resolved in cases.items():
        response = client.get(f"/api/chats/{THROWAWAY}/image", params={"path": path})
        assert response.status_code == 200 and response.content == PNG, path
        assert response.headers["cache-control"] == "private, no-cache"
        assert response.headers["cross-origin-resource-policy"] == "same-origin"
    assert [c[2] for c in chat.calls if c[0] == "chat-image"] == list(cases.values())
    assert {c[1] for c in chat.calls if c[0] == "chat-image"} == {"r1::/tmp/Fire"}


def test_the_image_route_serves_a_picture_whose_path_has_a_space(store):  # noqa: F811
    text = ("![a](/tmp/Fire/Application Support/x/chart (1).png) ![b](docs/my shots/C#/b.png) ![c](~/My Pictures/c.png) "
            "![d](https://example.com/my shots/d.png)")
    chat = AttachChat([{"working": False, "fence": 1, "items": [
        {"itemId": "a1", "sequence": 1, "revision": 1,
         "body": {"kind": "message", "role": "assistant", "blocks": [{"type": "text", "text": text}]}}]}])
    guard, _app = create_app(port=PORT, lane=ChatLane(chat, allowed={THROWAWAY}), resources=FakeResources(), warm=False)
    with TestClient(guard, base_url=BASE) as client:
        get = lambda path: client.get(f"/api/chats/{THROWAWAY}/image", params={"path": path}).status_code  # noqa: E731
        assert [get(p) for p in ("/tmp/Fire/Application Support/x/chart (1).png", "docs/my shots/C#/b.png", "~/My Pictures/c.png")] == [200] * 3
        assert [get(p) for p in ("/tmp/Fire/Application Support/x/other.png", "https://example.com/my shots/d.png", "docs/my.png")] == [404] * 3


def test_the_image_route_refuses_what_the_chat_does_not_name(served):
    client, chat = served
    for path in ("docs/other.png",          # never named
                 "../outside.png",          # named, but a .. never resolves
                 "docs/notes.md",           # a link's target, and not an image
                 "docs/shots/square.txt",
                 "https://example.com/x.png"):
        response = client.get(f"/api/chats/{THROWAWAY}/image", params={"path": path})
        assert response.status_code == 404, path
    chat.worktree = None
    assert client.get(f"/api/chats/{THROWAWAY}/image", params={"path": "docs/shots/square.png"}).status_code == 404
    assert [c for c in chat.calls if c[0] == "chat-image"] == []
