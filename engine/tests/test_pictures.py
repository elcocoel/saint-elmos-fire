"""Pictures of a chat, in every app: what a tool gave the agent and what the user sent from the app's own window are files
of the bridge's own store, named on the call's row and on the message, and drawn by the page as any picture of a chat."""

from __future__ import annotations

import asyncio
import base64
import functools
import importlib
import json
from pathlib import Path
import runpy
import sys
from types import SimpleNamespace

import pytest

from fire_engine.homes.chat import page_of
from fire_engine.named_paths import item_paths
from saint_elmo_kit.pictures import MOST, Pictures, in_result, kind_of, of_result

CONNECTIONS = Path(__file__).resolve().parents[1] / "connections"
PNG = base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYPj/HwADAgH/UPgVUQAAAABJRU5ErkJggg==")
JPG = b"\xff\xd8\xff\xe0" + b"\0" * 20
B64, B64_JPG = base64.b64encode(PNG).decode(), base64.b64encode(JPG).decode()


# ── the store ──

def test_a_picture_is_kept_as_what_its_bytes_are(tmp_path):
    store = Pictures(tmp_path)
    path = store.keep(B64, "/somewhere/My shot.jpeg")
    assert path.name == "My shot.png" and path.read_bytes() == PNG and path.is_relative_to(tmp_path)
    assert store.keep(f"data:image/png;base64,{B64}", "My shot.png") == path, "the same picture is one file"
    assert store.keep(JPG).name == "picture.jpg"
    for none in ("", None, "https://example.com/a.png", base64.b64encode(b"<svg/>").decode(), "%%%", 7):
        assert store.keep(none) is None
    assert Path(store.keep(PNG, "../../../etc/x")).parent.parent == tmp_path


def test_an_old_picture_is_written_only_when_somebody_looks(tmp_path):
    store, asked = Pictures(tmp_path), []
    path = store.later("chat:1", "image/png", lambda: asked.append(1) or B64)
    assert path == store.later("chat:1", "image/png", lambda: asked.append(1) or B64)
    assert not asked and not list(tmp_path.iterdir())
    store.fetch(path)
    store.fetch(path)
    assert path.read_bytes() == PNG and asked == [1]
    gone = store.later("chat:2", "image/png", lambda: [][0])
    store.fetch(gone)
    store.fetch(tmp_path / "never" / "named.png")
    assert not gone.exists() and store.later("chat:3", "image/svg+xml", lambda: "") is None


def test_the_kinds_the_page_draws():
    assert [kind_of(data) for data in (PNG, JPG, b"GIF89a..", b"RIFF1234WEBP", b"BM", b"")] == [
        "image/png", "image/jpeg", "image/gif", "image/webp", None, None]


# ── the engine's row ──

def rows(content, status="completed"):
    call = {"toolCallId": "c", "status": status, "displayName": "Read", "toolName": "Read", "toolInput": "/a.png", "content": content}
    page = page_of({"turns": [{"id": "t", "startedAt": 1, "state": "complete", "message": {"text": "x"},
                               "responseParts": [{"kind": "toolCall", "toolCall": call}]}]})
    return [item for item in page["items"] if item["body"]["kind"] in ("tool-call", "diff")]


def test_a_calls_pictures_are_on_its_row_and_may_be_read(tmp_path):
    store = Pictures(tmp_path)
    paths = [store.keep(PNG, "one"), store.keep(JPG, "two")]
    content = [{"type": "text", "text": "Two."}, *of_result([*paths, None, paths[0]])]
    assert in_result(content) == [path.as_uri() for path in paths]
    row, = rows(content)
    assert row["body"]["blocks"] == [{"type": "image-ref", "path": str(path)} for path in paths]
    assert item_paths(row) >= {str(path) for path in paths}, "the picture route answers only for what the chat names"
    assert row["body"]["outputChars"] == 4
    assert "blocks" not in rows([{"type": "text", "text": "None."}])[0]["body"]
    assert "blocks" not in rows([{"type": "resource", "uri": "https://example.com/a.png", "contentType": "image/png"}])[0]["body"]
    assert len(of_result([tmp_path / f"{n}.png" for n in range(50)])) == MOST


# ── Claude Code's own transcript ──

def claude(tmp_path, monkeypatch, *entries):
    monkeypatch.syspath_prepend(str(CONNECTIONS / "claude-code"))
    reader = runpy.run_path(str(CONNECTIONS / "claude-code/transcript.py"))["TranscriptReader"]
    path, store = tmp_path / "chat.jsonl", Pictures(tmp_path / "store")
    lines = [json.dumps({"uuid": f"u{n}", "entrypoint": "cli", "type": "user", **entry}, ensure_ascii=False) + "\n" for n, entry in enumerate(entries)]
    path.write_text(lines[0], encoding="utf-8")
    read = reader(path, lambda name, given: (name, name, name), pictures=store)
    actions = read.read_new()
    with open(path, "a", encoding="utf-8") as file:  # the rest comes in two pieces, cut inside a line
        rest = "".join(lines[1:])
        file.write(rest[:40])
        file.flush()
        actions += read.read_new()
        file.write(rest[40:])
        file.flush()
        actions += read.read_new()
    return actions, store


def image(data=B64, kind="image/png"):
    return {"type": "image", "source": {"type": "base64", "media_type": kind, "data": data}}


def fetched(store, uri):
    from fire_engine.desktop_platform import path_from_uri
    path = Path(path_from_uri(uri))
    assert not path.exists()
    store.fetch(path)
    return path.read_bytes()


def test_claude_pictures_from_its_own_window_and_from_its_tools(tmp_path, monkeypatch):
    actions, store = claude(
        tmp_path, monkeypatch,
        {"message": {"role": "user", "content": [{"type": "text", "text": "Se på dem"}, image(), image(B64_JPG, "image/jpeg")]}},
        {"type": "assistant", "message": {"role": "assistant", "content": [
            {"type": "tool_use", "id": "a", "name": "Read", "input": {"file_path": "/x.png"}}, {"type": "tool_use", "id": "b", "name": "shot", "input": {}}]}},
        {"message": {"role": "user", "content": [
            {"type": "tool_result", "tool_use_id": "a", "content": [image()]},
            {"type": "tool_result", "tool_use_id": "b", "content": [{"type": "text", "text": "Taken."}, image(B64_JPG, "image/jpeg"),
                                                                       {"type": "image", "source": {"type": "url", "url": "https://example.com/a.png"}}]}]}},
        {"message": {"role": "user", "content": [image()]}})
    first, only = [a["message"] for a in actions if a["type"] == "chat/turnStarted"]
    assert first["text"] == "Se på dem" and [fetched(store, one["uri"]) for one in first["attachments"]] == [PNG, JPG]
    assert only["text"] == "" and len(only["attachments"]) == 1, "a message can be only a picture"
    read, shot = [a["result"]["content"] for a in actions if a["type"] == "chat/toolCallComplete"]
    assert [block["type"] for block in read] == ["resource"] and fetched(store, read[0]["uri"]) == PNG
    assert shot[0]["text"] == "Taken.\n[image]", "one on the web is never loaded: the word stays"
    assert fetched(store, in_result(shot)[0]) == JPG


def test_claude_pictures_sent_from_fire_are_named_once(tmp_path, monkeypatch):
    note = "Look\n\nAttached files:\n- a.png: /tmp/a.png (69 bytes, image/png)"
    actions, _ = claude(tmp_path, monkeypatch, {"entrypoint": "sdk-py", "message": {"role": "user", "content": [{"type": "text", "text": note}, image()]}})
    assert actions[0]["message"]["text"] == "Look"
    assert [one["uri"] for one in actions[0]["message"]["attachments"]] == ["file:///tmp/a.png"]


# ── Codex's recordings ──

@pytest.fixture
def codex(monkeypatch):
    monkeypatch.syspath_prepend(str(CONNECTIONS / "codex"))
    names = ("journal", "asks", "codex_pictures", "recorded", "notices", "permissions")
    before = {name: sys.modules.pop(name, None) for name in names}
    yield importlib.import_module("journal"), importlib.import_module("codex_pictures")
    for name in names:
        sys.modules.pop(name, None)
        if before[name] is not None:
            sys.modules[name] = before[name]


def said(**payload):
    return {"type": "event_msg", "timestamp": "2026-12-01T10:00:00Z", "payload": payload}


def item(**what):
    return said(type="item_completed", turn_id="t1", item=what)


def answered(call, *blocks):
    return {"type": "response_item", "payload": {"type": "function_call_output", "call_id": call, "output": list(blocks)}}


def input_image(data=B64, kind="image/png"):
    return {"type": "input_image", "image_url": f"data:{kind};base64,{data}"}


def recorded(codex, tmp_path, *lines):
    journal, pictures = codex
    file, store = tmp_path / "rollout.jsonl", Pictures(tmp_path / "store")
    file.write_text("".join(json.dumps(line, separators=(",", ":")) + "\n" for line in lines))
    events, *_ = journal.piece(file, 0, None)
    chat, active, actions = type("Chat", (), {})(), None, []
    for start, event in events:
        for action in journal.told(start, event, active, chat, (lambda one: one["type"], lambda one: "", lambda one: ""),
                                   functools.partial(pictures.recorded, store, file)):
            active = action["turnId"] if action["type"] == "chat/turnStarted" else active
            actions.append(action)
    return ([a["message"] for a in actions if a["type"] == "chat/turnStarted"],
            [in_result(a["result"]["content"]) for a in actions if a["type"] == "chat/toolCallComplete"], store)


def test_codex_pictures_in_an_old_chat_are_read_from_its_recording(codex, tmp_path):
    """As Codex 0.180.0 writes them. The files are gone: a pasted picture and a screenshot lie in a temporary folder."""
    gone = tmp_path / "gone"
    [message], calls, store = recorded(
        codex, tmp_path,
        {"type": "response_item", "payload": {"type": "message", "role": "user", "content": [
            {"type": "input_text", "text": "<image name=[Image #1]>"}, input_image(), {"type": "input_text", "text": "What is this?"}]}},
        item(type="UserMessage", id="u", content=[{"type": "local_image", "path": str(gone / "paste.png")}, {"type": "text", "text": "What is this?"}]),
        item(type="ImageView", id="v1", path=(gone / "a b.png").as_uri()),
        item(type="ImageView", id="v2", path=(gone / "two.jpg").as_uri()),
        answered("v2", input_image(B64_JPG, "image/jpeg")), answered("v1", input_image()),
        item(type="McpToolCall", id="m", server="s", tool="shot", result={"content": [
            {"type": "text", "text": "Taken."}, {"type": "image", "data": B64, "mimeType": "image/png"}, {"type": "image", "data": B64_JPG, "mimeType": "image/jpeg"}]}),
        item(type="Extension", kind="image_gen.generation", id="g", status="completed", revisedPrompt="A dot", result=B64, savedPath=str(gone / "g.png")),
        {"type": "response_item", "payload": {"type": "image_generation_call", "id": "h", "status": "completed", "result": B64}},
        item(type="DynamicToolCall", id="d", tool="look", arguments={}, content_items=[{"type": "input_image", "image_url": "https://example.com/a.png"}]))
    assert message["text"] == "What is this?" and [one["label"] for one in message["attachments"]] == ["paste.png"]
    assert fetched(store, message["attachments"][0]["uri"]) == PNG
    assert [[fetched(store, uri) for uri in call] for call in calls] == [[PNG], [JPG], [PNG, JPG], [PNG], [PNG], []], "an address on the web is never read"
    assert calls[0][0].endswith("a%20b.png")


def test_codex_pictures_in_older_recordings(codex, tmp_path):
    there = tmp_path / "there.png"
    there.write_bytes(PNG)
    [message], calls, store = recorded(
        codex, tmp_path,
        said(type="user_message", message="Two", images=[f"data:image/png;base64,{B64}"], local_images=[str(there)]),
        said(type="view_image_tool_call", call_id="v", path=str(there)),
        said(type="image_generation_end", call_id="g", status="completed", result=B64),
        {"type": "response_item", "payload": {"type": "image_generation_call", "id": "g", "status": "completed", "result": B64}})
    assert [fetched(store, one["uri"]) for one in message["attachments"]] == [PNG, PNG]
    assert [len(call) for call in calls] == [1, 1], "a picture said twice shows once"


def test_a_codex_message_reads_as_the_user_sent_it(codex, tmp_path):
    say = codex[1].message
    picture = tmp_path / "a.png"
    note = "# Files mentioned by the user:\n\n## a.png: /tmp/a.png\nImage attachment: true\n\n## notes.txt: /tmp/notes.txt\n"
    for text in (f"Look\n{note}", f"{note}\n## My request for Codex:\nLook\n"):  # Fire's, and its own app's
        told = say([{"text": text}], [picture])
        assert told["text"] == "Look"
        assert [one["uri"] for one in told["attachments"]] == [picture.as_uri(), "file:///tmp/notes.txt"]
    assert say([{"text": "# Files mentioned by the user: what is that?"}], []) == {"text": "# Files mentioned by the user: what is that?"}


def test_codex_pictures_that_arrive_now_are_kept(codex, tmp_path):
    there, store = tmp_path / "there.png", Pictures(tmp_path / "store")
    there.write_bytes(PNG)
    kept = lambda **one: [path.read_bytes() for path in codex[1].kept(store, one)]  # noqa: E731
    assert kept(type="imageView", id="v", path=str(there)) == [PNG]
    assert kept(type="imageView", id="v", path=str(tmp_path / "gone.png")) == []
    assert kept(type="imageGeneration", id="g", status="completed", savedPath=str(there)) == [PNG]
    assert kept(type="mcpToolCall", id="m", result={"content": [{"type": "image", "data": B64_JPG, "mimeType": "image/jpeg"}]}) == [JPG]
    assert kept(type="mcpToolCall", id="m", result=None) == []
    assert kept(type="dynamicToolCall", id="d", contentItems=[{"type": "inputImage", "imageUrl": f"data:image/png;base64,{B64}"}]) == [PNG]
    assert kept(type="functionCallOutput", id="f", name="x", output=[{"type": "input_image", "image_url": "https://example.com/a.png"}]) == []
    assert kept(type="functionCallOutput", id="f", name="x", output="words") == []

# ── the apps of the shared bridge (ACP) ──

def acp_home(tmp_path):
    from fire_engine.acp_home import AcpHome, AcpHost, Chat
    home = AcpHome(AcpHost(token="t", server_info={}, profile={}), SimpleNamespace(capabilities={}), "opencode", tmp_path / "state" / "sessions.json")
    return home, Chat("one", "vendor", str(tmp_path), "Chat")


def shown_by(content):
    return {"kind": "other", "content": [{"type": "content", "content": block} for block in content]}


@pytest.mark.parametrize("facts", [
    shown_by([{"type": "text", "text": "Taken."}, {"type": "image", "mimeType": "image/png", "data": B64}, {"type": "image", "mimeType": "image/jpeg", "data": B64_JPG}]),
    shown_by([{"type": "resource", "resource": {"uri": "shot://1", "mimeType": kind, "blob": data}} for kind, data in (("image/png", B64), ("image/jpeg", B64_JPG))]),
    {"content": [], "rawOutput": {"content": "Taken.", "contents": [{"type": "text", "text": "Taken."}, {"type": "image", "data": B64}, {"type": "image", "data": B64_JPG}]}},
    {"content": [], "rawOutput": {"content": "Viewed.", "binaryResultsForLlm": [{"type": "image", "data": B64}, {"type": "image", "data": B64_JPG}]}},
], ids=["images", "resources", "a server's own answer", "what the model got"])
def test_acp_pictures_of_a_call(tmp_path, facts):
    home, chat = acp_home(tmp_path)
    assert [path.read_bytes() for path in home.call_pictures(chat, "t", facts)] == [PNG, JPG]


def test_acp_a_picture_read_is_shown_when_the_app_only_says_which(tmp_path):
    home, chat = acp_home(tmp_path)
    (tmp_path / "a b.png").write_bytes(PNG)
    facts = {"kind": "read", "content": [], "locations": [{"path": str(tmp_path / "a b.png")}]}
    [live] = home.call_pictures(chat, "t", facts)
    assert live.read_bytes() == PNG and live.name == "a b.png" and live.is_relative_to(home.store)
    made = {"kind": "other", "rawOutput": {"type": "ImageGen", "path": str(tmp_path / "a b.png")}}
    assert [path.read_bytes() for path in home.call_pictures(chat, "m", made)] == [PNG]
    chat.history = {"turns": []}
    [old] = home.call_pictures(chat, "u", facts)
    assert not old.exists(), "an old chat's pictures are written when somebody looks"
    home.pictures.fetch(old)
    assert old.read_bytes() == PNG
    for other in ({**facts, "kind": "edit"}, {**facts, "locations": [{"path": "a b.png"}]}, {**facts, "locations": [{"path": str(tmp_path / "words.txt")}]}):
        assert home.call_pictures(chat, "v", other) == []
    assert home.call_pictures(chat, "v", shown_by([{"type": "image", "uri": "https://example.com/a.png"}])) == [None], "never from the web"


# ── OpenCode ──

def test_opencode_pictures_of_a_tool_and_of_a_message(monkeypatch):
    monkeypatch.syspath_prepend(str(CONNECTIONS / "opencode"))
    forms = importlib.import_module("chat_forms")
    file = {"type": "file", "uri": f"data:image/png;base64,{B64}", "mime": "image/png", "name": "shot.png"}
    words, shot = forms.tool_blocks([{"type": "text", "text": "Taken."}, file, {**file, "mime": "application/pdf"}, {**file, "uri": "https://example.com/a.png"}])
    assert words["content"]["text"] == "Taken." and shot["content"]["type"] == "image" and shot["content"]["data"] == file["uri"]
    sent = {"data": B64, "mime": "image/png", "name": "a.png", "source": {"type": "inline"}}
    text, seen = forms.said_with({"text": "", "files": [sent, {"mime": "text/plain", "name": "notes.txt"}]})
    assert text == "notes.txt" and [one["data"] for one in seen] == [B64]


# ── Pi ──

def test_pi_pictures_sent_and_given_back(tmp_path, monkeypatch):
    monkeypatch.syspath_prepend(str(CONNECTIONS / "pi"))
    world = importlib.import_module("pi_world")
    png, jpg = ({"type": "image", "data": data, "mimeType": kind} for data, kind in ((B64, "image/png"), (B64_JPG, "image/jpeg")))
    says = [{"role": "user", "content": [{"type": "text", "text": "See"}, png, jpg]},
            {"role": "assistant", "content": [{"type": "toolCall", "id": "c", "name": "shot", "arguments": {}}], "stopReason": "toolUse"},
            {"role": "toolResult", "toolCallId": "c", "toolName": "shot", "content": [{"type": "text", "text": "Taken."}, jpg, png]}]
    rows = [{"type": "session", "id": "s", "version": 3, "cwd": str(tmp_path), "timestamp": "2026-12-30T10:00:00.000Z"}]
    rows += [{"type": "message", "id": f"m{n}", "parentId": f"m{n - 1}" if n else None, "timestamp": "2026-12-30T10:00:00.000Z", "message": said} for n, said in enumerate(says)]
    path, store = tmp_path / "s.jsonl", Pictures(tmp_path / "store")
    path.write_text("".join(json.dumps(row) + "\n" for row in rows), encoding="utf-8")
    [turn] = world.session_replay(path, None, store).turns
    assert [fetched(store, one["uri"]) for one in turn["message"]["attachments"]] == [PNG, JPG]
    content = turn["responseParts"][0]["toolCall"]["content"]
    assert content[0]["text"] == "Taken."
    kept = [store.store / uri.rsplit("/", 2)[-2] / uri.rsplit("/", 1)[-1] for uri in in_result(content)]
    for one in kept:
        store.fetch(one)
    assert [one.read_bytes() for one in kept] == [JPG, PNG]


# ── Gemini CLI ──

def test_gemini_pictures_are_read_from_its_own_file(tmp_path, monkeypatch):
    monkeypatch.syspath_prepend(str(CONNECTIONS / "gemini-cli"))
    reader = runpy.run_path(str(CONNECTIONS / "gemini-cli/store.py"))
    at, folder, store = "2026-12-30T10:00:00.000Z", tmp_path / "project", Pictures(tmp_path / "store")
    folder.mkdir()
    png, jpg = ({"inlineData": {"mimeType": kind, "data": data}} for kind, data in (("image/png", B64), ("image/jpeg", B64_JPG)))
    call = {"id": "c", "name": "shot", "status": "success", "args": {}, "resultDisplay": "[Image: image/png]",
            "result": [{"functionResponse": {"id": "c", "name": "shot", "response": {"output": "Taken."}, "parts": [png, jpg]}}]}
    path = tmp_path / ".gemini/tmp/project/chats/session-2026-12-30T10-00-9e834a3d.jsonl"
    path.parent.mkdir(parents=True)
    path.write_text("".join(json.dumps(row) + "\n" for row in (
        {"sessionId": "9e834a3d-7122-4bc8-8d76-f147be55a593", "projectHash": "x", "startTime": at, "lastUpdated": at, "kind": "main"},
        {"id": "u", "timestamp": at, "type": "user", "content": [jpg]},
        {"id": "g", "timestamp": at, "type": "gemini", "content": "", "toolCalls": [call]})), encoding="utf-8")
    (path.parent.parent / ".project_root").write_text(str(folder), encoding="utf-8")
    (tmp_path / ".gemini/projects.json").write_text(json.dumps({"projects": {str(folder): "project"}}), encoding="utf-8")
    [(record, _)] = reader["Store"](tmp_path / ".gemini").sessions([path])
    [turn] = record.turns(store)
    assert turn["message"]["text"] == "" and [fetched(store, one["uri"]) for one in turn["message"]["attachments"]] == [JPG]
    assert [fetched(store, uri) for uri in in_result(turn["responseParts"][0]["toolCall"]["content"])] == [PNG, JPG]
    assert reader["picture_at"](path, None, 1, "c") == B64_JPG, "a live call's, by its number"


# ── Hermes ──

def test_hermes_pictures_live_and_in_a_stored_chat(tmp_path, monkeypatch):
    monkeypatch.syspath_prepend(str(CONNECTIONS / "hermes"))
    client = importlib.import_module("gateway_client")
    kept = tmp_path / "img 1.png"
    kept.write_bytes(PNG)
    now = json.dumps({"_multimodal": True, "content": [{"type": "text", "text": "Taken."}, {"type": "image_url", "image_url": {"url": f"data:image/png;base64,{B64}"}}]})
    words, seen = [block["content"] for block in client.tool_end("t", "shot", {}, now)["content"]]
    assert words["text"] == "Taken." and seen["data"].endswith(B64)
    stored = '<untrusted_tool_result source="shot">\n' + json.dumps({"result": f"Two taken.\nMEDIA:{kept}\nMEDIA:{tmp_path / 'b.jpg'}"}) + "\n</untrusted_tool_result>"
    assert [block["uri"] for block in client.pictures("shot", {}, stored)] == [kept.as_uri(), (tmp_path / "b.jpg").as_uri()]
    assert [block["uri"] for block in client.pictures("vision_analyze", {"image_url": str(kept)}, "Image loaded\n[screenshot]")] == [kept.as_uri()]
    assert client.pictures("vision_analyze", {"image_url": "https://example.com/a.png"}, "") == []
    assert client.pictures("write_file", {"path": str(kept)}, '{"success": true}') == []
    assert client.pictures("browser", {}, json.dumps({"meta": {"screenshot_path": str(kept)}}))[0]["uri"] == kept.as_uri()
    said = [update for update, *_ in client.history([{"role": "user", "content": f"Look\n@image:`{kept}`"}, {"role": "user", "content": f"@image:{tmp_path / 'b.jpg'}"}])]
    seen = {"role": "user", "content": f"Look\n\n[Image attached at: {kept}]\n[screenshot]"}
    assert [one["content"].get("text") or one["content"]["uri"] for one, *_ in client.history([seen])] == ["Look", kept.as_uri()]
    assert client.words_of("Why does it say\n[screenshot]") == "Why does it say\n[screenshot]"
    assert [one["content"].get("text") or one["content"]["uri"] for one in said] == ["Look", kept.as_uri(), (tmp_path / "b.jpg").as_uri()]


def test_hermes_shows_the_pictures_it_keeps_beside_its_keys_and_nothing_else_there(tmp_path, monkeypatch):
    monkeypatch.syspath_prepend(str(CONNECTIONS / "hermes"))
    chats = importlib.import_module("live_chats").GatewayChats
    from fire_engine import key_folders
    monkeypatch.setattr(key_folders, "closed", lambda path: str(tmp_path) in str(path))
    home = object.__new__(chats)
    home.data_root = tmp_path
    (tmp_path / "cache").mkdir()
    (tmp_path / "cache" / "link.png").symlink_to(tmp_path / "auth.png")
    for shown in ("cache/images/a.png", "image_cache/a.png", "profiles/work/cache/documents/a.png"):
        assert not home.keeps_closed(tmp_path / shown)
    for hidden in ("auth.png", "profiles/work/a.png", "cache/../auth.png", "cache/link.png", "profiles/cache/a.png"):
        assert home.keeps_closed(tmp_path / hidden)


# ── a picture the agent saved outside the chat's folder ──

def test_a_picture_the_chat_names_shows_wherever_it_was_saved(tmp_path):
    from fire_engine.homes import layers

    class Homes:
        asked, on = [], True

        def allows(self, home, what):
            return self.on

    class Layers(layers.Layers):
        def _home(self, session):
            return "app", None

        async def read_attachment(self, session, path):
            Homes.asked.append(path)
            raise layers.OrcaCallError("Outside this connection's chats.")

    door = Layers(Homes())
    out, fake = tmp_path / "out.png", tmp_path / "fake.png"
    out.write_bytes(PNG)
    fake.write_bytes(b"a key")
    shown = asyncio.run(door.read_named("app~1", str(out)))
    assert shown == {"mimeType": "image/png", "content": B64} and not Homes.asked
    for path in (fake, tmp_path / "gone.png", tmp_path):  # the app's own to answer
        with pytest.raises(layers.OrcaCallError):
            asyncio.run(door.read_named("app~1", str(path)))
    Homes.on = False
    with pytest.raises(layers.OrcaCallError):
        asyncio.run(door.read_named("app~1", str(out)))
    assert len(Homes.asked) == 4
