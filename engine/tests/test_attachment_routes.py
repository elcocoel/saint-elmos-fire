"""The engine's routes (upload pass-through, image and text reads, /api/turn and the voice
socket carrying attachments) and the "history names this path" rule. Fake Orca chat; no Orca."""

from __future__ import annotations

import base64

import pytest
from fastapi.testclient import TestClient

from conftest import THROWAWAY, FakeOrcaChat, FakeResources, run
from fire_engine import attachments as att, orca_chat
from fire_engine.app import create_app
from fire_engine.lane import ChatLane
from fire_engine.named_paths import NamedPaths, clean, item_paths, paths_in_text
from fire_engine.orca_chat import OrcaCallError
from fire_engine.orca_chat import SendReceipt
from test_pipeline import Harness

PORT = 8848
BASE = f"http://127.0.0.1:{PORT}"
ORIGIN = {"Origin": BASE}
OTHER = "opencode_00000000_0000_0000_0000_000000000000"
UID = "0123abcd-4567-89ef-0123-456789abcdef"
PNG = base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYPj/HwADAgH/UPgVUQAAAABJRU5ErkJggg==")


class AttachChat(FakeOrcaChat):
    """FakeOrcaChat plus Orca's attachment calls, recorded."""

    def __init__(self, *args, **kwargs) -> None:
        super().__init__(*args, **kwargs)
        self.calls: list[tuple] = []
        self.attached: list[list | None] = []  # each send's attachments
        self.refuse: str | None = None
        self.worktree: str | None = "r1::/tmp/Fire"

    async def send(self, session_id: str, text: str, *, queue: bool = False, attachments=None) -> SendReceipt:
        self.attached.append(attachments)
        return await super().send(session_id, text, queue=queue)

    async def _call(self, name, *args):
        self.calls.append((name, *args))
        if self.refuse:
            raise OrcaCallError(self.refuse)

    async def upload_start(self, session_id, name, byte_length):
        await self._call("start", session_id, name, byte_length)
        return {"uploadId": UID}

    async def upload_append(self, upload_id, offset, content):
        await self._call("append", upload_id, offset, len(content))
        return {"receivedBytes": offset + att.base64_decoded_byte_length(content)}

    async def upload_commit(self, upload_id):
        await self._call("commit", upload_id)
        return {"path": f"{att.store_root()}/{UID}/shot.png", "name": "shot.png", "byteLength": len(PNG)}

    async def upload_abort(self, upload_id):
        await self._call("abort", upload_id)
        return {"aborted": True}

    async def read_attachment(self, path):
        await self._call("read", path)
        return {"content": base64.b64encode(PNG).decode(), "mimeType": "image/png", "isBinary": True, "isImage": True}

    async def read_text_chunk(self, path, offset, length, expected_snapshot=None):
        await self._call("text", path, offset, length, expected_snapshot)
        return {"size": 5, "snapshot": "a" * 64, "contentBase64": "aGVsbG8=", "bytesRead": 5, "eof": True}

    async def chat_worktree(self, session_id):
        return self.worktree

    async def read_chat_image(self, worktree, path):
        await self._call("chat-image", worktree, path)
        return {"content": base64.b64encode(PNG).decode(), "mimeType": "image/png", "isBinary": True, "isImage": True}

    async def read_visual(self, session_id, file):
        await self._call("visual", session_id, file)
        return {"html": "<h1>Chart</h1>"} if file == "chart.html" else None


NAMED_PAGE = {"working": False, "fence": 1, "items": [
    {"itemId": "u1", "sequence": 1, "revision": 1,
     "body": {"kind": "message", "role": "user", "blocks": [{"type": "text", "text": "see /tmp/Fire/out/shot.png."}]}},
    {"itemId": "t1", "sequence": 2, "revision": 1,
     "body": {"kind": "tool-call", "name": "Read", "input": {"file_path": "/tmp/Fire/with space.png"},
              "output": "also /tmp/printed-only.png"}},
]}


@pytest.fixture
def store(tmp_path, monkeypatch):
    root = tmp_path / att.STORE_DIR_NAME
    (root / UID).mkdir(parents=True)
    monkeypatch.setenv("FIRE_ORCA_ATTACHMENTS", str(root))
    return root


@pytest.fixture
def served(store):
    chat = AttachChat([NAMED_PAGE])
    lane = ChatLane(chat, allowed={THROWAWAY})
    guard, app = create_app(port=PORT, lane=lane, resources=FakeResources(), warm=False)
    with TestClient(guard, base_url=BASE) as client:
        yield client, chat, lane


def _url(chat: str, step: str) -> str:
    return f"/api/chats/{chat}/attachments/{step}"


def test_old_shell_visual_frame_is_static_sandboxed_and_only_for_its_own_door(served):
    client, chat, _ = served
    response = client.get("/api/visual-frame", params={"file": "never.html"})
    assert response.status_code == 200 and not chat.calls and "never.html" not in response.text
    csp = response.headers["content-security-policy"]
    assert "sandbox allow-scripts;" in csp and "frame-ancestors 'self'" in csp and "default-src 'none'" in csp
    assert "location.origin" in response.text


def test_visual_is_json_only_for_an_allowed_chat_and_a_bare_filename(served):
    client, chat, _ = served
    url = f"/api/chats/{THROWAWAY}/visual"
    assert client.get(url.replace(THROWAWAY, OTHER), params={"file": "chart.html"}).status_code == 403
    for bad in ("../chart.html", "/other/chart.html", "sub\\chart.html", "file.txt"):
        assert client.get(url, params={"file": bad}).status_code == 404
    assert not chat.calls
    response = client.get(url, params={"file": "chart.html"})
    assert response.json() == {"html": "<h1>Chart</h1>"}
    assert response.headers["cache-control"] == "no-store"
    assert chat.calls == [("visual", THROWAWAY, "chart.html")]
    assert client.get(url, params={"file": "missing.html"}).status_code == 404
    chat.refuse = "method_not_found"
    assert client.get(url, params={"file": "chart.html"}).status_code == 404


# ── upload pass-through ─────────────────────────────────────────────────────


def test_an_upload_goes_straight_through_to_orca(served, store):
    client, chat, _ = served
    started = client.post(_url(THROWAWAY, "start"), json={"name": "shot.png", "byteLength": len(PNG)}, headers=ORIGIN)
    assert started.json() == {"ok": True, "uploadId": UID}
    chunk = base64.b64encode(PNG).decode()
    appended = client.post(_url(THROWAWAY, "append"), json={"uploadId": UID, "offset": 0, "contentBase64": chunk},
                           headers=ORIGIN)
    assert appended.json() == {"ok": True, "receivedBytes": len(PNG)}
    committed = client.post(_url(THROWAWAY, "commit"), json={"uploadId": UID}, headers=ORIGIN).json()
    assert committed == {"ok": True, "path": f"{store}/{UID}/shot.png", "name": "shot.png", "byteLength": len(PNG)}
    assert [c[0] for c in chat.calls] == ["start", "append", "commit"]
    assert chat.calls[0] == ("start", THROWAWAY, "shot.png", len(PNG))
    # committed: the id is spent
    assert client.post(_url(THROWAWAY, "append"), json={"uploadId": UID, "offset": 0, "contentBase64": ""},
                       headers=ORIGIN).status_code == 404


def test_an_upload_belongs_to_the_chat_it_was_started_for(served):
    client, chat, lane = served
    lane.allowed.add(OTHER)
    client.post(_url(THROWAWAY, "start"), json={"name": "a.txt", "byteLength": 1}, headers=ORIGIN)
    for step, body in (("append", {"uploadId": UID, "offset": 0, "contentBase64": "eA=="}), ("commit", {"uploadId": UID})):
        response = client.post(_url(OTHER, step), json=body, headers=ORIGIN)
        assert response.status_code == 404 and response.json()["error"] == "Attachment upload was not found"
    assert client.post(_url(OTHER, "abort"), json={"uploadId": UID}, headers=ORIGIN).json()["aborted"] is True
    assert [c[0] for c in chat.calls] == ["start"]  # nothing of the other chat's reached Orca
    assert client.post(_url(THROWAWAY, "abort"), json={"uploadId": UID}, headers=ORIGIN).json() == {"ok": True, "aborted": True}
    assert chat.calls[-1] == ("abort", UID)


def test_unknown_chats_and_foreign_origins_are_refused(served):
    client, chat, _ = served
    assert client.post(_url(OTHER, "start"), json={"name": "a", "byteLength": 1}, headers=ORIGIN).status_code == 403
    assert client.post(_url(THROWAWAY, "start"), json={"name": "a", "byteLength": 1}).status_code == 403  # no Origin
    assert client.get(f"/api/chats/{OTHER}/image", params={"path": "/x.png"}).status_code == 403
    assert chat.calls == []


def test_orcas_limits_and_bad_chunks(served):
    client, chat, _ = served
    big = client.post(_url(THROWAWAY, "start"), json={"name": "huge.mov", "byteLength": att.MAX_BYTES + 1}, headers=ORIGIN)
    assert big.status_code == 413 and big.json()["error"] == "'huge.mov' is over the 50 MB chat attachment limit"
    assert client.post(_url(THROWAWAY, "start"), json={"name": "", "byteLength": 1}, headers=ORIGIN).status_code == 400
    assert client.post(_url(THROWAWAY, "start"), json={"name": "a", "byteLength": -1}, headers=ORIGIN).status_code == 400
    client.post(_url(THROWAWAY, "start"), json={"name": "a", "byteLength": 1}, headers=ORIGIN)
    too_big = "A" * (att.CHUNK_BASE64_CHARS + 4)
    assert client.post(_url(THROWAWAY, "append"), json={"uploadId": UID, "offset": 0, "contentBase64": too_big},
                       headers=ORIGIN).status_code == 413
    assert client.post(_url(THROWAWAY, "append"), json={"uploadId": UID, "offset": 0, "contentBase64": "%%%"},
                       headers=ORIGIN).status_code == 400
    assert [c[0] for c in chat.calls] == ["start"]


def test_orcas_refusal_comes_back_in_its_words(served):
    client, chat, _ = served
    chat.refuse = att.COPY["unsupported"]
    response = client.post(_url(THROWAWAY, "start"), json={"name": "a.png", "byteLength": 3}, headers=ORIGIN)
    assert response.status_code == 422 and response.json()["error"].startswith("This needs a newer Orca")


# ── reading back ────────────────────────────────────────────────────────────


def test_a_store_image_is_served_and_cached(served, store):
    client, chat, _ = served
    path = f"{store}/{UID}/shot.png"
    response = client.get(f"/api/chats/{THROWAWAY}/image", params={"path": path})
    assert response.status_code == 200 and response.content == PNG
    assert response.headers["content-type"] == "image/png"
    assert "immutable" in response.headers["cache-control"]
    assert response.headers["content-disposition"] == "inline; filename*=UTF-8''shot.png"
    assert response.headers["cross-origin-resource-policy"] == "same-origin"
    assert "sandbox" in response.headers["content-security-policy"]
    assert chat.calls == [("read", path)]


def test_a_local_image_is_served_only_when_the_chat_names_it(served):
    client, chat, _ = served
    for path in ("/tmp/Fire/out/shot.png", "/tmp/Fire/with space.png"):
        response = client.get(f"/api/chats/{THROWAWAY}/image", params={"path": path})
        assert response.status_code == 200 and response.content == PNG, path
        assert response.headers["cache-control"] == "private, no-cache"
    assert [c for c in chat.calls if c[0] == "chat-image"] == [
        ("chat-image", "r1::/tmp/Fire", "/tmp/Fire/out/shot.png"),
        ("chat-image", "r1::/tmp/Fire", "/tmp/Fire/with space.png"),
    ]
    chat.calls.clear()
    for path in ("/tmp/printed-only.png",       # only a tool's output said it
                 "/etc/passwd.png",             # never named
                 "/tmp/Fire/out/../out/shot.png",
                 "/tmp/Fire/out/shot.txt",  # named? no; and not an image
                 "relative/shot.png"):
        response = client.get(f"/api/chats/{THROWAWAY}/image", params={"path": path})
        assert response.status_code == 404, path
    assert chat.calls == []


def test_a_chat_without_a_workspace_serves_no_local_image(served):
    client, chat, _ = served
    chat.worktree = None
    assert client.get(f"/api/chats/{THROWAWAY}/image", params={"path": "/tmp/Fire/out/shot.png"}).status_code == 404


def test_a_bots_chat_serves_an_image_its_reply_names_by_a_path_in_the_bots_folder(store, monkeypatch):
    """A bot's home is a folder workspace, whose key holds no path: its relative pictures are served."""
    chat = AttachChat([{"working": False, "fence": 1, "items": [{"itemId": "a1", "sequence": 1, "revision": 1, "body": {
        "kind": "message", "role": "assistant", "blocks": [{"type": "text", "text": "![Chart](out/chart.png)"}]}}]}])
    chat.worktree = "folder:f1"

    async def lists(method, params, **_):
        assert method == "folderWorkspace.list"
        return {"folderWorkspaces": [{"id": "f0", "folderPath": "/b/other"}, {"id": "f1", "folderPath": "/b/scout"}]}
    monkeypatch.setattr(chat, "_result", lists, raising=False)
    chat.folder_path = lambda worktree: orca_chat.OrcaChat.folder_path(chat, worktree)
    guard, _ = create_app(port=PORT, lane=ChatLane(chat, allowed={THROWAWAY}), resources=FakeResources(), warm=False)
    with TestClient(guard, base_url=BASE) as client:
        shown = client.get(f"/api/chats/{THROWAWAY}/image", params={"path": "out/chart.png"})
        other = client.get(f"/api/chats/{THROWAWAY}/image", params={"path": "out/not-named.png"})
    assert shown.status_code == 200 and other.status_code == 404
    assert chat.calls == [("chat-image", "folder:f1", "/b/scout/out/chart.png")]


def test_attachment_text_reads_store_files_only(served, store):
    client, chat, _ = served
    path = f"{store}/{UID}/notes.txt"
    body = client.get(f"/api/chats/{THROWAWAY}/attachment-text", params={"path": path, "offset": 0, "length": 1024}).json()
    assert body == {"ok": True, "size": 5, "snapshot": "a" * 64, "contentBase64": "aGVsbG8=", "bytesRead": 5, "eof": True}
    assert chat.calls == [("text", path, 0, 1024, None)]
    assert client.get(f"/api/chats/{THROWAWAY}/attachment-text", params={"path": "/tmp/notes.txt"}).status_code == 404
    too_long = {"path": path, "length": att.TEXT_CHUNK_MAX_BYTES + 1}
    assert client.get(f"/api/chats/{THROWAWAY}/attachment-text", params=too_long).status_code == 400


# ── sending ─────────────────────────────────────────────────────────────────


def _select(client):
    assert client.post("/api/chats/select", json={"sessionId": THROWAWAY}, headers=ORIGIN).status_code == 200


def test_a_typed_turn_carries_its_attachments(served, store):
    client, chat, _ = served
    _select(client)
    path = f"{store}/{UID}/shot.png"
    assert client.post("/api/turn", json={"text": "what is this", "attachments": [{"path": path, "name": "shot.png"}]},
                       headers=ORIGIN).json()["ok"] is True
    assert client.post("/api/turn", json={"text": "", "attachments": [path]}, headers=ORIGIN).json()["ok"] is True
    assert client.post("/api/turn", json={"text": "plain"}, headers=ORIGIN).json()["ok"] is True
    assert chat.sent[-3:] == [(THROWAWAY, "what is this"), (THROWAWAY, ""), (THROWAWAY, "plain")]
    assert chat.attached[-3:] == [[path], [path], None]  # a plain send is exactly as before


def test_a_typed_turn_refuses_paths_outside_the_store(served):
    client, chat, _ = served
    _select(client)
    response = client.post("/api/turn", json={"text": "hi", "attachments": ["/etc/hosts"]}, headers=ORIGIN)
    assert response.status_code == 400 and response.json()["error"] == att.COPY["attachmentInvalid"]
    assert client.post("/api/turn", json={"text": "", "attachments": []}, headers=ORIGIN).status_code == 400
    assert chat.sent == []


def test_an_expired_upload_is_said_as_orca_says_it(served, store):
    client, chat, _ = served
    _select(client)
    chat.send_error = att.expired_copy(["shot.png"])
    response = client.post("/api/turn", json={"text": "hi", "attachments": [f"{store}/{UID}/shot.png"]}, headers=ORIGIN)
    assert response.status_code == 502
    assert response.json()["error"] == "shot.png expired. Remove it and attach it again."


def test_the_voice_socket_takes_images_now(store):
    async def scenario():
        async with Harness() as h:
            h.chat.__class__ = AttachChat
            h.chat.attached = []
            path = f"{store}/{UID}/shot.png"
            result = await h.pipeline._handle_text_input("", images=[path])
            errors = [f for f in h.frames if (f.get("data") or {}).get("type") == "error"]
            return result, h.chat.sent, h.chat.attached, errors

    result, sent, attached, errors = run(scenario())
    assert result["ok"] is True and errors == []
    assert sent == [(THROWAWAY, "")] and attached == [[f"{store}/{UID}/shot.png"]]


# ── named paths ─────────────────────────────────────────────────────────────


def test_paths_in_text_finds_orcas_reference_forms():
    text = ('look @/a/b.png and @"/c d/e.png", saved to /f/g.png. See [x](/h/i.png) or ![y](</j k.png>), '
            "`/l/m.png`, 'n/o.png', file:///p%20q/r.png and http://host/s.png")
    found = set(paths_in_text(text))
    assert {"/a/b.png", "/c d/e.png", "/f/g.png", "/h/i.png", "/j k.png", "/l/m.png", "/p q/r.png"} <= found
    assert "/s.png" not in found and "n/o.png" not in found and "/host/s.png" not in found


def test_item_paths_reads_blocks_and_tool_input_but_never_output():
    assert item_paths(NAMED_PAGE["items"][0]) == {"/tmp/Fire/out/shot.png"}
    assert item_paths(NAMED_PAGE["items"][1]) == {"/tmp/Fire/with space.png"}
    ref = {"body": {"kind": "message", "role": "assistant", "blocks": [{"type": "image-ref", "path": "/w/x.png"},
                                                                        {"type": "image-ref", "url": "file:///w/y%20z.png"}]}}
    assert item_paths(ref) == {"/w/x.png", "/w/y z.png"}
    command = {"body": {"kind": "tool-call", "input": {"argv": ["/bin/zsh", "-lc", "open /w/cmd.png"],
                                                        "line": "/usr/bin/open '/w/q r.png'"}}}
    assert {"/w/cmd.png", "/w/q r.png"} <= item_paths(command)
    assert clean("/a/../b") is None and clean("rel") is None and clean("/a//b/") == "/a/b"


def test_named_paths_reindexes_when_the_history_moves():
    class History:
        def __init__(self):
            self.rows = [dict(NAMED_PAGE["items"][0])]

        async def items(self, session_id):
            return list(self.rows)

    history = History()
    named = NamedPaths(history)
    assert run(named.names(THROWAWAY, "/tmp/Fire/out/shot.png"))
    assert not run(named.names(THROWAWAY, "/later.png"))
    history.rows.append({"itemId": "u2", "sequence": 3, "revision": 1,
                          "body": {"kind": "message", "role": "user", "blocks": [{"type": "text", "text": "and /later.png"}]}})
    assert run(named.names(THROWAWAY, "/later.png"))


def test_orcas_refusal_stands_alone_on_fires_error_line(store):
    class Refusing(AttachChat):
        async def send(self, session_id, text, *, queue=False, attachments=None):
            return SendReceipt(ok=False, client_operation_id="", user_item_id="",
                               error=att.COPY["attachmentInvalid"], worded=True)

    async def scenario():
        async with Harness() as h:
            h.chat.__class__ = Refusing
            await h.pipeline._handle_text_input("hi", images=["/etc/hosts"])
            return [f["data"]["message"] for f in h.frames if (f.get("data") or {}).get("type") == "error"]

    assert run(scenario()) == ["An attachment on this message can't be sent to the agent."]


def test_world_command_keeps_chat_image_bytes(served):
    client, chat, _ = served
    path = "/tmp/Fire/out/shot.png"
    answer = client.post("/api/commands", headers=ORIGIN, json={
        "operation": "invoke", "action": "attachments.readImage",
        "target": {"home": "orca", "kind": "chat", "id": THROWAWAY},
        "arguments": {"path": path},
    }).json()
    assert answer["ok"]
    assert base64.b64decode(answer["result"]["view"]["contentBase64"]) == PNG
    assert chat.calls == [("chat-image", chat.worktree, path)]
