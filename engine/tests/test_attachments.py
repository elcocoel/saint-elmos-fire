"""Orca's store rules, the send body and the upload calls, on a fake RPC (no Orca)."""

from __future__ import annotations

import base64
import hashlib
import json
import os

import pytest

from conftest import run
from fire_engine import attachments as att
from fire_engine.orca_chat import OrcaCallError, OrcaChat, options_view, payload_fingerprint

CODEX = "codex_542c9df4_2a03_4681_957d_491bf043aa2b"
CLAUDE = "claude_a21c8d9f_45df_4681_ab33_048ce2018257"
OPENCODE = "opencode_e8b19957_606b_4cdb_9b15_d72fc6ae1fad"
UID = "0123abcd-4567-89ef-0123-456789abcdef"
UID2 = "fedcba98-7654-3210-fedc-ba9876543210"


@pytest.fixture()
def store(tmp_path, monkeypatch):
    """A scratch store root standing in for Orca's; files are made inside it as Orca's commit lays them out."""
    root = tmp_path / att.STORE_DIR_NAME
    root.mkdir()
    monkeypatch.setenv("FIRE_ORCA_ATTACHMENTS", str(root))

    def put(name: str, data: bytes = b"x", upload_id: str = UID) -> str:
        folder = root / upload_id
        folder.mkdir(exist_ok=True)
        (folder / name).write_bytes(data)
        return str(folder / name)

    put.root = root  # type: ignore[attr-defined]
    return put


class FakeRpc:
    """Answers from a table (a value or a function of the params); records every call."""

    def __init__(self, answers: dict) -> None:
        self.answers = answers
        self.calls: list[tuple[str, dict]] = []

    async def call(self, method: str, params: dict | None = None, *, timeout_s: float = 8.0) -> dict:
        self.calls.append((method, params or {}))
        answer = self.answers.get(method)
        if callable(answer):
            answer = answer(params or {})
        if answer is None:
            return {"ok": False, "error": {"code": "method_not_found", "message": method}}
        if isinstance(answer, dict) and answer.get("__frame__"):
            return answer["__frame__"]
        return {"ok": True, "result": answer}

    def sent(self) -> list[dict]:
        return [p for m, p in self.calls if m == "agentSession.send"]


def _chat(accepts_images=True, **extra) -> tuple[OrcaChat, FakeRpc]:
    options = {"current": {"model": "m"}, "models": []}
    if accepts_images is not None:
        options["acceptsImages"] = accepts_images
    rpc = FakeRpc({
        "agentSession.history": {"page": {"fence": 7, "items": []}},
        "agentSession.options": options,
        "agentSession.send": {"ok": True, "replayed": False, "fence": 7, "value": {}},
        # The chat's agent comes from its tab, as Orca records it.
        "session.tabs.listAll": {"snapshots": [{"worktree": "r1::/w/Fire", "tabs": [
            {"type": "agent-session", "sessionId": CLAUDE, "agent": "claude"},
            {"type": "agent-session", "sessionId": CODEX, "agent": "codex"}]}]},
        **extra,
    })
    return OrcaChat(rpc), rpc


def test_visual_only_from_this_chat_even_if_orca_answers_with_a_fork_ancestor(tmp_path):
    folder = tmp_path / "chat-scratch" / hashlib.sha256(CLAUDE.encode()).hexdigest()[:32]
    folder.mkdir(parents=True)
    page = folder / "chart.html"
    page.write_text("<h1>Local chart</h1>")
    answer = {"ok": True, "path": str(page), "html": page.read_text()}
    chat, rpc = _chat(**{"agentSession.readVisual": answer})
    assert run(chat.read_visual(CLAUDE, page.name)) == {"html": page.read_text()}
    assert rpc.calls == [("agentSession.readVisual", {"sessionId": CLAUDE, "file": page.name})]
    assert run(chat.read_visual(CODEX, page.name)) is None
    answer["html"] = "é" * (256 * 1024)
    assert run(chat.read_visual(CLAUDE, page.name)) == {"html": answer["html"]}
    answer["html"] += "!"
    assert run(chat.read_visual(CLAUDE, page.name)) is None


def test_visual_embeds_only_its_own_scratch_images_once_per_name():
    folder = hashlib.sha256(CLAUDE.encode()).hexdigest()[:32]
    html = """<style>body{background:url('a.png')}</style>
<img src="a.png"><img srcset="a.png 1x, sub/b.png 2x"><img src="missing.png">
<a href="link.png">plot</a><script>const text = '<img src="fake.png">'</script>
<img src="../x.png"><img src="%2e%2e/x.png"><img src="/x.png"><img src="https://example.test/a.png">"""
    page = {"ok": True, "path": f"/chat-scratch/{folder}/chart.html", "html": html}
    image = {"ok": True, "offset": 0, "mimeType": "image/png", "sizeBytes": 3, "base64": "YWJj"}
    chat, rpc = _chat(**{"agentSession.readVisual": page,
                         "agentSession.readVisualImage": lambda p: image if p["src"] != "missing.png" else None})
    result = run(chat.read_visual(CLAUDE, "chart.html"))
    assert result["isolated"] and result["html"].count("data:image/png;base64,YWJj") == 4
    assert rpc.calls[1:] == [("agentSession.readVisualImage", {
        "sessionId": CLAUDE, "src": src, "sharedCopy": True,
        "maxBytes": (16 * 1024 * 1024) // 3 if src == "a.png" else 8 * 1024 * 1024,
    }) for src in ("a.png", "sub/b.png", "missing.png")]


def test_visual_preserves_the_page_on_unreadable_or_excess_images():
    folder = hashlib.sha256(CLAUDE.encode()).hexdigest()[:32]
    html = "<h3>Cards</h3>" + "".join(f'<img src="{n}.png">' for n in range(40))
    page = {"ok": True, "path": f"/chat-scratch/{folder}/chart.html", "html": html}
    image = {"ok": True, "offset": 0, "mimeType": "text/html", "sizeBytes": 3, "base64": "YWJj"}
    chat, rpc = _chat(**{"agentSession.readVisual": page, "agentSession.readVisualImage": image})
    assert run(chat.read_visual(CLAUDE, "chart.html")) == {"html": html, "isolated": True}
    assert len(rpc.calls) == 1 + 32


# ── the store ──────────────────────────────────────────────────────────────


def test_store_path_is_a_committed_file_directly_in_an_upload_folder(store):
    root = store.root
    good = str(root / UID / "orca-paste-1-x.png")
    assert att.store_path_parts(good) == (UID, "orca-paste-1-x.png")
    assert att.is_store_path(good)
    for bad in (
        str(root / UID / att.PART_FILE),                 # half-written
        str(root / UID / "deeper" / "a.png"),            # not directly inside
        str(root / "not-a-uuid" / "a.png"),
        str(root / UID.upper() / "a.png"),               # Orca's ids are lower-case
        str(root / UID),                                 # the folder itself
        f"{root}/{UID}/../{UID2}/a.png",                 # any `..`
        f"{UID}/a.png",                                  # relative
        f"/elsewhere/{att.STORE_DIR_NAME}/{UID}/a.png",  # another folder of that name
        "",
    ):
        assert not att.is_store_path(bad), bad


def test_a_path_on_another_windows_volume_is_outside_the_store_not_an_error(monkeypatch):
    """Native ntpath rules: relpath raises ValueError across drives and UNC shares; the viewer must read it as 'not the store'.

    file_links.readable and every attachment_routes guard ask only ``is_store_path``."""
    import ntpath
    import types

    monkeypatch.setattr(att, "os", types.SimpleNamespace(path=ntpath, sep="\\", environ=os.environ))
    root = r"C:\Users\x\AppData\Roaming\orca\agent-session-attachments"
    with pytest.raises(ValueError):
        ntpath.relpath(rf"D:\pics\{UID}\a.png", root)             # the failure this guards against
    assert att.store_path_parts(rf"{root}\{UID}\a.png", root) == (UID, "a.png")   # same volume, in the store
    assert att.store_path_parts(rf"c:\users\x\appdata\roaming\orca\agent-session-attachments\{UID}\a.png", root) == (UID, "a.png")
    for outside in (
        rf"D:\pics\{UID}\a.png",                                  # another drive
        rf"D:\pics\a.png",
        rf"\\srv\share\{UID}\a.png",                              # UNC share
        rf"\\srv\share\agent-session-attachments\{UID}\a.png",
        r"C:\Users\x\Desktop\a.png",                              # same volume, outside the store
        rf"{root}\{UID}\{att.PART_FILE}",                         # existing rules still hold
        rf"{root}\{UID}\..\{UID2}\a.png",
    ):
        assert att.store_path_parts(outside, root) is None, outside
    unc_root = rf"\\srv\share\{att.STORE_DIR_NAME}"
    assert att.store_path_parts(rf"{unc_root}\{UID}\a.png", unc_root) == (UID, "a.png")
    assert att.store_path_parts(rf"C:\{UID}\a.png", unc_root) is None


def test_appends_are_whole_base64_groups_at_byte_offsets():
    data = os.urandom(att.CHUNK_BYTES * 2 + 5)
    encoded = base64.b64encode(data).decode()
    chunks = list(att.appends(encoded))
    assert [offset for offset, _ in chunks] == [0, att.CHUNK_BYTES, 2 * att.CHUNK_BYTES]
    assert all(len(c) <= att.CHUNK_BASE64_CHARS for _, c in chunks)
    assert b"".join(base64.b64decode(c) for _, c in chunks) == data
    assert list(att.appends("")) == [(0, "")]  # an empty file still gets its append
    assert att.base64_decoded_byte_length(encoded) == len(data)


def test_file_reference_quotes_as_orca_does():
    assert att.file_reference("/a/b.txt") == "@/a/b.txt"
    assert att.file_reference("/a b/c.txt") == '@"/a b/c.txt"'
    assert att.file_reference('/a "b"/c.txt') == "@'/a \"b\"/c.txt'"
    assert att.file_reference("/a \"b\" 'c'.txt") == '@"/a \\"b\\" \'c\'.txt"'
    assert att.is_image_path("/x/Shot.PNG") and not att.is_image_path("/x.png/notes")


def test_megabytes_reads_as_orca_writes_it():
    assert att.megabytes(5 * att.BYTES_PER_MB) == "5"
    assert att.megabytes(int(2.5 * att.BYTES_PER_MB)) == "2.5"


# ── the send body ──────────────────────────────────────────────────────────


def test_an_image_only_send_has_no_empty_text_block_and_its_blocks_are_fingerprinted(store):
    image = store("orca-paste-1-a.png")
    chat, rpc = _chat()
    receipt = run(chat.send(CODEX, "", attachments=[{"path": image, "name": "orca-paste-1-a.png"}]))
    assert receipt.ok, receipt.error
    params = rpc.sent()[0]
    assert params["body"] == {"kind": "message", "role": "user", "blocks": [{"type": "image-ref", "path": image}]}
    fields = {k: v for k, v in params.items() if k != "envelope"}
    assert params["envelope"]["payloadFingerprint"] == payload_fingerprint("agentSession.send", CODEX, fields)


def test_words_come_first_and_a_file_goes_as_its_at_path(store):
    image = store("shot.png")
    notes = store("my notes.txt", b"hello", UID2)
    chat, rpc = _chat()
    receipt = run(chat.send(CODEX, "Look at these.  \n", attachments=[image, {"path": notes, "name": "my notes.txt"}]))
    assert receipt.ok, receipt.error
    assert rpc.sent()[0]["body"]["blocks"] == [
        {"type": "text", "text": f'Look at these. @"{notes}"'},
        {"type": "image-ref", "path": image},
    ]


def test_a_chat_that_takes_no_images_gets_them_as_at_paths(store):
    image = store("shot.png")
    chat, rpc = _chat(accepts_images=False)
    assert run(chat.send(OPENCODE, "what is this", attachments=[image])).ok
    assert rpc.sent()[0]["body"]["blocks"] == [{"type": "text", "text": f"what is this @{image}"}]


def test_accepts_images_follows_orca_and_defaults_on():
    assert options_view(CODEX, {"acceptsImages": False})["acceptsImages"] is False
    assert options_view(CODEX, {"acceptsImages": True})["acceptsImages"] is True
    assert options_view(CODEX, {})["acceptsImages"] is True  # an older Orca: its default
    chat, _ = _chat(accepts_images=None)
    assert run(chat.accepts_images(CODEX)) is True


def test_without_attachments_the_body_is_exactly_as_before():
    chat, rpc = _chat()
    assert run(chat.send(CODEX, "  hi  ")).ok
    assert rpc.sent()[0]["body"]["blocks"] == [{"type": "text", "text": "  hi  "}]
    assert not any(m == "agentSession.options" for m, _ in rpc.calls)


def test_only_store_paths_are_sent(store, tmp_path):
    outside = tmp_path / "secret.png"
    outside.write_bytes(b"x")
    chat, rpc = _chat()
    receipt = run(chat.send(CODEX, "hi", attachments=[str(outside)]))
    assert not receipt.ok and receipt.error == att.COPY["attachmentInvalid"] and receipt.worded
    assert rpc.sent() == []


def test_nothing_at_all_is_orcas_empty_message(store):
    chat, rpc = _chat()
    # an attachment list whose only entry is a duplicate of nothing: words blank and no file → empty
    with pytest.raises(att.AttachmentRefused):
        att.send_blocks("   ", [], accepts_images=True)
    assert rpc.sent() == []


def test_claude_limits_refuse_before_sending_with_orcas_words(store):
    chat, rpc = _chat()
    many = [store(f"p{i}.png", b"x", f"{i:08x}-0000-0000-0000-000000000000") for i in range(21)]
    receipt = run(chat.send(CLAUDE, "hi", attachments=many))
    assert receipt.error == "Claude accepts at most 20 images in one message, so this message was not sent."
    big = store("big.png", b"\0" * (5 * att.BYTES_PER_MB + 1), UID2)
    receipt = run(chat.send(CLAUDE, "hi", attachments=[big]))
    assert receipt.error == "An image on this message is larger than 5 MB, so the message was not sent."
    svg = store("drawing.svg", b"<svg/>")
    receipt = run(chat.send(CLAUDE, "hi", attachments=[svg]))
    assert receipt.error == "Claude accepts only PNG, JPEG, GIF, and WebP images, so this message was not sent."
    assert rpc.sent() == []
    # Codex reads its images itself: no such limits.
    assert run(chat.send(CODEX, "hi", attachments=many)).ok


def test_claude_total_and_opencode_count(store):
    four = [store(f"q{i}.png", b"\0" * (5 * att.BYTES_PER_MB), f"{i:08x}-1111-0000-0000-000000000000") for i in range(5)]
    blocks = att.send_blocks("hi", four, accepts_images=True)
    assert att.send_refusal("claude", blocks, att.file_sizes(four)) == (
        "The images on this message add up to more than 20 MB, so the message was not sent.")
    many = [{"type": "image-ref", "path": f"/s/{i}.png"} for i in range(21)]
    assert att.send_refusal("opencode", many) == (
        "OpenCode accepts at most 20 images in one message, so this message was not sent.")
    assert att.send_refusal("codex", many) is None


def test_message_limits_64_blocks_and_256_kb():
    blocks = [{"type": "text", "text": "x"}] + [{"type": "image-ref", "path": f"/s/{i}.png"} for i in range(64)]
    assert att.send_refusal("codex", blocks) == att.COPY["attachmentTooMany"]
    long = [{"type": "text", "text": "y" * (256 * 1024)}]
    assert att.send_refusal("codex", long).startswith("Your message was not sent. It is over the 256 KB limit")


def test_an_expired_upload_reads_as_orca_says_it(store):
    image = store("orca-paste-1-a.png")
    refusal = {"ok": False, "refusal": {
        "code": "agent_session_operation_invalid",
        "message": "A chat attachment in this message is no longer stored on the host, so it was not sent.",
        "details": {"reason": "attachmentExpired", "expiredAttachments": [{"uploadId": UID, "name": "orca-paste-1-a.png"}]},
    }}
    chat, rpc = _chat(**{"agentSession.send": refusal})
    receipt = run(chat.send(CODEX, "hi", attachments=[image]))
    assert receipt.error == "orca-paste-1-a.png expired. Remove it and attach it again."
    assert att.expired_copy([]) == "This attachment expired. Remove it and attach it again."
    assert att.expired_copy(["a", "b", "c", "d"]) == "a, b, c… expired. Remove them and attach them again."


# ── the upload calls ───────────────────────────────────────────────────────


def test_upload_bytes_streams_in_order_and_commits():
    data = os.urandom(att.CHUNK_BYTES + 10)
    chat, rpc = _chat(**{
        "agentSessionAttachment.uploadStart": {"uploadId": UID},
        "agentSessionAttachment.uploadAppend": lambda p: {"receivedBytes": p["offset"] + att.base64_decoded_byte_length(p["contentBase64"])},
        "agentSessionAttachment.uploadCommit": {"path": f"/store/{UID}/a.bin", "name": "a.bin", "byteLength": len(data)},
    })
    result = run(chat.upload_bytes(CODEX, "a.bin", data))
    assert result["path"] == f"/store/{UID}/a.bin"
    methods = [m for m, _ in rpc.calls]
    assert methods == ["agentSessionAttachment.uploadStart", "agentSessionAttachment.uploadAppend",
                       "agentSessionAttachment.uploadAppend", "agentSessionAttachment.uploadCommit"]
    assert rpc.calls[0][1] == {"sessionId": CODEX, "name": "a.bin", "byteLength": len(data)}
    appends = [p for m, p in rpc.calls if m.endswith("uploadAppend")]
    assert [p["offset"] for p in appends] == [0, att.CHUNK_BYTES]
    assert all(set(p) == {"uploadId", "offset", "contentBase64"} for p in appends)
    assert b"".join(base64.b64decode(p["contentBase64"]) for p in appends) == data


def test_a_failed_append_aborts_the_upload():
    def refuse(_params):
        return {"__frame__": {"ok": False, "error": {"code": "invalid", "message": "Attachment chunk offset is out of order"}}}

    chat, rpc = _chat(**{
        "agentSessionAttachment.uploadStart": {"uploadId": UID},
        "agentSessionAttachment.uploadAppend": refuse,
        "agentSessionAttachment.uploadAbort": {"aborted": True},
    })
    with pytest.raises(OrcaCallError, match="out of order"):
        run(chat.upload_bytes(CODEX, "a.txt", b"hello"))
    assert rpc.calls[-1] == ("agentSessionAttachment.uploadAbort", {"uploadId": UID})


def test_over_50_mib_never_starts():
    chat, rpc = _chat()
    with pytest.raises(OrcaCallError, match="over the 50 MB chat attachment limit"):
        run(chat.upload_bytes(CODEX, "huge.bin", b"\0" * (att.MAX_BYTES + 1)))
    assert rpc.calls == []


def test_a_host_without_attachments_says_it_needs_a_newer_orca():
    chat, _ = _chat()  # no agentSessionAttachment.* answers: method_not_found
    with pytest.raises(OrcaCallError, match="needs a newer Orca"):
        run(chat.upload_start(CODEX, "a.png", 3))


def test_reads_pass_orcas_params():
    chat, rpc = _chat(**{
        "agentSessionAttachment.read": {"content": "aGk=", "mimeType": "image/png", "isBinary": True, "isImage": True},
        "agentSessionAttachment.readTextChunk": {"size": 2, "snapshot": "0" * 64, "contentBase64": "aGk=", "bytesRead": 2, "eof": True},
        "files.readChatImage": {"content": "aGk=", "mimeType": "image/png", "isBinary": True, "isImage": True},
        "session.tabs.listAll": {"snapshots": [{"worktree": "r1::/w/Fire", "tabs": [{"sessionId": CODEX}]}]},
    })
    assert run(chat.read_attachment("/s/a.png"))["mimeType"] == "image/png"
    assert run(chat.read_text_chunk("/s/a.txt", 0, 1024))["eof"] is True
    assert run(chat.read_text_chunk("/s/a.txt", 2, 10, "f" * 64))
    worktree = run(chat.chat_worktree(CODEX))
    assert worktree == "r1::/w/Fire"
    assert run(chat.read_chat_image(worktree, "/w/Fire/out.png"))["isImage"] is True
    params = dict((m, p) for m, p in rpc.calls)
    assert params["agentSessionAttachment.read"] == {"path": "/s/a.png"}
    assert params["files.readChatImage"] == {"worktree": "id:r1::/w/Fire", "path": "/w/Fire/out.png"}
    texts = [p for m, p in rpc.calls if m.endswith("readTextChunk")]
    assert texts == [{"path": "/s/a.txt", "offset": 0, "length": 1024},
                     {"path": "/s/a.txt", "offset": 2, "length": 10, "expectedSnapshot": "f" * 64}]
    assert run(chat.chat_worktree("codex_unknown")) is None
    assert json.dumps(rpc.calls)  # plain data only


def test_another_apps_chat_sends_its_own_stores_paths_and_nothing_else():
    """A Codex chat's attachment, committed into the Codex bridge's own store, was refused by the send route
    (it accepted Orca's store only). For an app's chat, the paths its store gave back for that chat go; others don't."""
    from fire_engine.attachments import AttachmentRefused, attachment_paths

    mine = "/x/attachments/codex/u1/dot.png"
    assert attachment_paths([{"path": mine, "name": "dot.png"}], accept=lambda p: p == mine) == [mine]
    with pytest.raises(AttachmentRefused):
        attachment_paths([{"path": "/etc/passwd"}], accept=lambda p: p == mine)
