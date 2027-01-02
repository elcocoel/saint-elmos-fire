"""Local links: a chat's link to a local file is resolved as Orca resolves it and opened Orca's ways (in Orca at
the line, with the default app, or revealed in Finder), only when the chat's own words name it. Fake Orca and a fake
``open``; a real temporary workspace on disk."""

from __future__ import annotations

import base64
import os
import sys
import time

import pytest
from fastapi.testclient import TestClient

from conftest import THROWAWAY, FakeResources, run
from fire_engine import file_kinds, file_links, named_paths
from fire_engine.app import create_app
from fire_engine.lane import ChatLane
from fire_engine.file_kinds import classify_linked_file, file_kind
from fire_engine.named_paths import NamedPaths, item_link_names, item_paths, markdown_image_destinations, markdown_link_destinations
from fire_engine.orca_chat import OrcaCallError
from test_attachment_routes import BASE, ORIGIN, OTHER, PORT, AttachChat, store  # noqa: F401


def reply(text: str) -> dict:
    return {"itemId": "a1", "sequence": 1, "revision": 1,
            "body": {"kind": "message", "role": "assistant", "blocks": [{"type": "text", "text": text}]}}


class LinkChat(AttachChat):
    """Orca's file calls on the real disk: ``files.stat`` and ``files.readChunk`` under a workspace's folder (Orca
    follows symlinks to any root it knows, so the fake does too), ``files.open`` recorded."""

    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        self.rpc_calls: list[tuple[str, dict]] = []
        self.other_workspaces: list[dict] = []

    async def _lists(self):
        mine = [{"id": self.worktree, "path": self.worktree.split("::")[1]}] if self.worktree else []
        return mine + self.other_workspaces, []

    async def _result(self, method, params):
        self.rpc_calls.append((method, params))
        if method in ("files.stat", "files.readChunk"):
            key = params["worktree"].removeprefix("id:")
            path = os.path.join(key.split("::")[1], params["relativePath"])
            if not os.path.exists(path):
                raise OrcaCallError("ENOENT")
            if method == "files.stat":
                info = os.stat(path)
                return {"size": info.st_size, "isDirectory": os.path.isdir(path), "mtime": int(info.st_mtime * 1000)}
            with open(path, "rb") as handle:
                handle.seek(params["offset"])
                data = handle.read(params["length"])
            return {"contentBase64": base64.b64encode(data).decode(), "bytesRead": len(data),
                    "eof": params["offset"] + len(data) >= os.path.getsize(path)}
        return {"opened": True}


@pytest.fixture
def workspace(tmp_path):
    root = tmp_path / "Fire"
    (root / "docs").mkdir(parents=True)
    (root / "README.md").write_text("hello\n")
    (root / "docs" / "STATUS.md").write_text("status\n")
    (tmp_path / "elsewhere.txt").write_text("x\n")
    return root


real_orca: list[bool] = []  # set by a test that exercises the real Orca launch; every other open stays stubbed


@pytest.fixture
def served(store, workspace, monkeypatch):  # noqa: F811
    opened: list[tuple[str, ...]] = []

    real_open = file_links.run_open
    real_orca.clear()

    async def fake_open(*args):
        if real_orca and args == ("-a", "Orca"):  # only the Orca-launch tests reach the real opener, over a stand-in launch
            return await real_open(*args)
        opened.append(args)
        return 0

    monkeypatch.setattr(file_links, "run_open", fake_open)
    text = (f"See [README.md]({workspace}/README.md), [status](docs/STATUS.md:10), [folder]({workspace}/docs/), "
            f"[outside]({workspace.parent}/elsewhere.txt), [gone](docs/missing.md), [up](../escape.md) and [web](https://example.com).")
    chat = LinkChat([{"working": False, "fence": 1, "items": [reply(text)]}])
    chat.worktree = f"r1::{workspace}"
    lane = ChatLane(chat, allowed={THROWAWAY})
    guard, _app = create_app(port=PORT, lane=lane, resources=FakeResources(), warm=False)
    with TestClient(guard, base_url=BASE) as client:
        yield client, chat, opened, workspace


def resolve(client, path):
    return client.get(f"/api/chats/{THROWAWAY}/files/resolve", params={"path": path})


def open_(client, **body):
    return client.post(f"/api/chats/{THROWAWAY}/files/open", json=body, headers=ORIGIN)


def test_link_destinations_read_as_orca_routes_them():
    text = ("[a](/x/a.py:42) [b](docs/s.md#L10) [c](README.md:5) [d](https://e.com) [e](file:///z/f.md) "
            "[f](~/g%20h.md) [g](</p q/r.md>) [h](a.py:3:7) [i](#top) ![j](img.png)")
    assert list(markdown_link_destinations(text)) == ["/x/a.py", "docs/s.md", "README.md", "~/g h.md", "/p q/r.md", "a.py", "img.png"]
    absolute, refs = item_link_names(reply(text))
    assert absolute == {"/x/a.py", "/p q/r.md"} and refs == {"docs/s.md", "README.md", "~/g h.md", "a.py", "img.png"}


#: What the page draws as a link (packages/transcript/test/spaced-file-links.test.tsx) is what the words name.
def test_a_destination_with_a_space_or_a_hash_in_a_name_is_read_whole():
    for written, path in [
        ("/Volumes/Work/My Project/notes.md", "/Volumes/Work/My Project/notes.md"),
        ("/x/Application Support/chart (1).png", "/x/Application Support/chart (1).png"),
        ("/x/my docs/a\\_b.md", "/x/my docs/a_b.md"),
        ("~/My Docs/a.md", "~/My Docs/a.md"),
        ("docs/my folder/a.ts:12", "docs/my folder/a.ts"),
        ("docs/my folder/a.ts#L10", "docs/my folder/a.ts"),
        ("file:///x/My Docs/a.md", "/x/My Docs/a.md"),
        ("file:///x/My C# Docs/a.md#L3", "/x/My C# Docs/a.md"),
        ("/x/C#/App.cs", "/x/C#/App.cs"),
        ("/x/C#/App.cs#L10", "/x/C#/App.cs"),
        ("docs/C#/App.cs:7", "docs/C#/App.cs"),
        ("/x/My C# Work/App.cs", "/x/My C# Work/App.cs"),
        ("notes.md#a/b", "notes.md"),
        ("/x/a.md 'a title/b.md'", "/x/a.md"),
    ]:
        assert list(markdown_link_destinations(f"see [a]({written}) now")) == [path], written
        if ":1" not in written and ":7" not in written:
            assert list(markdown_image_destinations(f"see ![a]({written}) now")) == [path], written
    whole = {"see src/a.ts and b", "src/a.ts, src/b.ts", "/repo/src/a.ts line 42", "x / y.length", "/x/y z?.md", "/x/y 50%20z.md",
             "//server/my share/a.md", "file://server/my share/a.md", "javascript:alert(1)/my x.js", "/x/My Docs/a.md\nb.md"}
    for text in whole:  # none of these is one path with a space
        assert not [path for path in markdown_link_destinations(f"[a]({text})") if " " in path], text
    assert "/x/C#/App.cs" in item_paths(reply("file:///x/C#/App.cs"))


def test_a_windows_destination_with_a_space_is_read_whole(monkeypatch):
    monkeypatch.setattr(named_paths, "_WINDOWS", True)
    absolute, _ = item_link_names(reply("[a](C:\\Work\\me\\a.md) [b](C:\\Work\\me\\My Docs\\b.md:5) [c](C:\\src\\C#\\App.cs) "
                                        "[d](file:///C:/My C# Docs/d.md)"))
    assert absolute == {"C:/Work/me/a.md", "C:/Work/me/My Docs/b.md", "C:/src/C#/App.cs", "C:/My C# Docs/d.md"}
    assert "C:/Work/me/My Docs/p.png" in item_paths(reply("![p](C:\\Work\\me\\My Docs\\p.png)"))


def test_a_long_line_of_unfinished_links_is_read_once():
    began = time.monotonic()
    for piece in ("[a](/x/my y", "[a](/x/my y](", "[a](x y#", "[a](/x/a b.c d.e "):
        list(markdown_link_destinations(piece * (named_paths.MAX_STRING_CHARS // len(piece))))
    assert time.monotonic() - began < 5


def test_named_links_reindex_with_the_history():
    class History:
        def __init__(self):
            self.rows = []

        async def items(self, session_id):
            return list(self.rows)

    history = History()
    named = NamedPaths(history)
    assert not run(named.names_link(THROWAWAY, "docs/s.md"))
    history.rows.append(reply("[b](docs/s.md:10) and [a](/x/a.py)"))
    assert run(named.names_link(THROWAWAY, "docs/s.md")) and run(named.names_link(THROWAWAY, "./docs/s.md"))
    assert run(named.names_link(THROWAWAY, "/x/a.py")) and not run(named.names_link(THROWAWAY, "/x/b.py"))
    assert not run(named.names_link(THROWAWAY, "../x.md"))


def test_resolve_says_where_a_named_link_points(served):
    client, _chat, _opened, ws = served
    body = resolve(client, f"{ws}/README.md").json()
    assert body == {"ok": True, "path": f"{ws}/README.md", "exists": True, "directory": False, "inWorkspace": True,
                    "readable": True}
    assert resolve(client, "docs/STATUS.md").json()["path"] == f"{ws}/docs/STATUS.md"         # relative to the workspace
    assert resolve(client, f"{ws}/docs/").json()["directory"] is True
    outside = resolve(client, f"{ws.parent}/elsewhere.txt").json()
    assert outside["exists"] is True and outside["inWorkspace"] is False and outside["readable"] is True  # any file
    assert resolve(client, "docs/missing.md").json()["exists"] is False
    assert resolve(client, "/etc/hosts").status_code == 404                                   # never named
    assert resolve(client, "../escape.md").status_code == 404                                 # `..` never resolves
    assert client.get(f"/api/chats/{OTHER}/files/resolve", params={"path": "docs/STATUS.md"}).status_code == 403


def test_a_bots_chat_opens_a_file_its_reply_links_by_a_path_in_the_bots_folder(served):
    """A bot's home is a folder workspace, whose key holds no path: its relative links are served."""
    client, chat, _opened, ws = served
    chat.worktree = "folder:f1"

    async def folder_path(worktree):
        return {"folder:f1": str(ws)}.get(worktree)
    chat.folder_path = folder_path
    body = resolve(client, "docs/STATUS.md").json()
    assert body.get("path") == f"{ws}/docs/STATUS.md" and body["exists"] and body["inWorkspace"] and body["readable"]
    assert raw(client, "docs/STATUS.md").text == "status\n"
    assert open_(client, path="docs/STATUS.md", how="orca", line=10).json()["ok"]
    assert chat.rpc_calls[-1] == ("files.open", {"worktree": "id:folder:f1", "relativePath": "docs/STATUS.md", "line": 10})
    assert resolve(client, "../escape.md").status_code == 404


def test_open_in_orca_at_the_line_for_a_workspace_file(served):
    client, chat, opened, ws = served
    assert open_(client, path="docs/STATUS.md", line=10, how="orca").json() == {"ok": True, "outcome": "opened"}
    assert chat.rpc_calls == [("files.open", {"worktree": f"id:r1::{ws}", "relativePath": "docs/STATUS.md", "line": 10})]
    assert opened == [("-a", "Orca")]  # Orca raised, as "Open in Orca" for a chat does
    chat.rpc_calls.clear()
    assert open_(client, path=f"{ws.parent}/elsewhere.txt", how="orca").status_code == 400  # outside the workspace
    assert open_(client, path=f"{ws}/docs/", how="orca").status_code == 400                  # a folder
    assert chat.rpc_calls == []


@pytest.fixture
def windows_orca(served, monkeypatch, tmp_path):
    """The real opener on Windows, with a stand-in for the system's launch: no app starts."""
    from fire_engine import connection_setup
    exe = tmp_path / "Orca.exe"
    exe.write_bytes(b"MZ")
    launched, installed = [], [exe]
    real_orca.append(True)
    monkeypatch.setattr(sys, "platform", "win32")
    monkeypatch.setattr(connection_setup.desktop, "registered_app", lambda name: installed[0] if installed else None)
    monkeypatch.setattr(connection_setup.desktop, "launch_outside", lambda target: launched.append(str(target)))
    return launched, installed, exe


def test_windows_open_in_orca_for_a_file_returns_after_the_launch(windows_orca, served):
    launched, _, exe = windows_orca
    client, chat, _, _ = served
    assert open_(client, path="docs/STATUS.md", line=10, how="orca").json() == {"ok": True, "outcome": "opened"}
    assert chat.rpc_calls and launched == [str(exe)]  # the file action is unchanged; Orca is handed over, not waited for


def test_windows_open_in_orca_without_orca_is_the_routes_error(windows_orca, served):
    launched, installed, _ = windows_orca
    installed.clear()
    client, _, _, _ = served
    result = open_(client, path="docs/STATUS.md", how="orca")
    assert result.status_code == 422 and result.json() == {"ok": False, "error": "Orca isn’t installed"}
    assert launched == []


def test_windows_a_failed_launch_is_not_reported_as_absence(windows_orca, served, monkeypatch):
    from fire_engine import connection_setup
    launched, _, _ = windows_orca
    client, chat, _, _ = served

    def refuse(target):
        raise OSError("The system could not open it (5).")
    monkeypatch.setattr(connection_setup.desktop, "launch_outside", refuse)
    result = open_(client, path="docs/STATUS.md", how="orca")
    assert result.status_code == 422 and result.json() == {"ok": False, "error": "Orca didn’t open"}
    assert chat.rpc_calls and launched == []


def test_default_app_and_finder_and_the_misses(served):
    client, _chat, opened, ws = served
    assert open_(client, path=f"{ws.parent}/elsewhere.txt", how="default").json() == {"ok": True, "outcome": "opened"}
    assert open_(client, path=f"{ws}/README.md", how="reveal").json() == {"ok": True, "outcome": "revealed"}
    assert open_(client, path=f"{ws}/docs/", how="default").json() == {"ok": True, "outcome": "opened"}  # Finder
    assert opened == [(f"{ws.parent}/elsewhere.txt",), ("-R", f"{ws}/README.md"), (f"{ws}/docs",)]
    missing = open_(client, path="docs/missing.md", how="default")
    assert missing.status_code == 404 and missing.json()["error"] == f"File not found: {os.path.join(ws, 'docs/missing.md')}"
    assert open_(client, path="docs/STATUS.md", how="run").status_code == 400
    assert client.post(f"/api/chats/{THROWAWAY}/files/open", json={"path": "docs/STATUS.md", "how": "default"}).status_code == 403
    assert open_(client, path="/etc/hosts", how="default").status_code == 404
    assert len(opened) == 3


# ── Orca's launchable rule: a plain click never runs anything (launchable-file-type.ts) ─────────────────────────────

def test_launchable_files_are_revealed_or_shown_as_text():
    text, elf = b"print('hi')\n", b"\x7fELF\x02\x01"
    assert classify_linked_file(["/a/notes.md"], is_file=True, is_dir=False, mode=0o644, head=b"# hi") == "open"
    assert classify_linked_file(["/a/run.py"], is_file=True, is_dir=False, mode=0o644, head=text) == "view-as-text"
    assert classify_linked_file(["/a/run.sh"], is_file=True, is_dir=False, mode=0o755, head=b"#!/bin/sh") == "view-as-text"
    assert classify_linked_file(["/a/tool"], is_file=True, is_dir=False, mode=0o755, head=elf) == "reveal"
    assert classify_linked_file(["/a/tool"], is_file=True, is_dir=False, mode=0o755, head=b"echo hi") == "view-as-text"
    assert classify_linked_file(["/a/b.zip"], is_file=True, is_dir=False, mode=0o644, head=b"PK\x03\x04") == "reveal"
    assert classify_linked_file(["/a/b.dmg"], is_file=True, is_dir=False, mode=0o644, head=b"\x00\x01") == "reveal"
    assert classify_linked_file(["/a/Some.app"], is_file=False, is_dir=True, mode=0o755, head=b"") == "reveal"
    assert classify_linked_file(["/a/docs"], is_file=False, is_dir=True, mode=0o755, head=b"") == "open"
    assert classify_linked_file(["/a/link.md", "/a/real.sh"], is_file=True, is_dir=False, mode=0o644, head=b"x") == "view-as-text"
    assert classify_linked_file(["/a/report.pdf"], is_file=True, is_dir=False, mode=0o755, head=b"%PDF") == "open"


@pytest.mark.parametrize("name, head", [
    ("run.pyz", b"#!/usr/bin/env python3\nPK\x03\x04\x00"), ("run.pyzw", b"#!/usr/bin/env pythonw\nPK\x03\x04\x00"),
    ("update.msu", b"MSCF\x00\x00"), ("look.theme", b"[Theme]\n"), ("look.themepack", b"MSCF\x00\x00"),
    ("look.deskthemepack", b"MSCF\x00\x00")])
def test_files_windows_runs_or_applies_are_never_handed_to_it(served, monkeypatch, name, head):
    client, chat, opened, ws = served
    monkeypatch.setattr(file_kinds, "for_system", lambda *, mac, windows, linux: windows)
    (ws / name).write_bytes(head)
    chat_named(chat, f"[f]({ws}/{name})")
    opened.clear()
    assert open_(client, path=f"{ws}/{name}", how="default").json() == {"ok": True, "outcome": "revealed"}
    assert opened == [("-R", f"{ws}/{name}")]


def test_a_plain_click_never_runs_a_script_or_a_program(served):
    client, chat, opened, ws = served
    (ws / "run.sh").write_text("#!/bin/sh\necho hi\n")
    os.chmod(ws / "run.sh", 0o755)
    (ws / "tool").write_bytes(b"\x7fELF\x02\x01\x01")
    os.chmod(ws / "tool", 0o755)
    (ws / "bundle.zip").write_bytes(b"PK\x03\x04rest")
    chat_named(chat, f"[s]({ws}/run.sh) [t]({ws}/tool) [z]({ws}/bundle.zip)")
    opened.clear()
    assert open_(client, path=f"{ws}/run.sh", how="default").json() == {"ok": True, "outcome": "revealed"}
    assert open_(client, path=f"{ws}/run.sh", how="default", textInViewer=True).json() == {"ok": True, "outcome": "view-as-text"}
    assert open_(client, path=f"{ws}/tool", how="default", textInViewer=True).json() == {"ok": True, "outcome": "revealed"}
    assert open_(client, path=f"{ws}/bundle.zip", how="default").json() == {"ok": True, "outcome": "revealed"}
    assert opened == [("-R", f"{ws}/run.sh"), ("-R", f"{ws}/tool"), ("-R", f"{ws}/bundle.zip")]  # nothing was opened


def test_a_path_with_a_space_opens_and_a_program_there_never_runs(served):
    client, chat, opened, ws = served
    (ws / "My C# Work").mkdir()
    (ws / "My C# Work" / "a.md").write_text("# a\n")
    (ws / "My C# Work" / "run.sh").write_text("#!/bin/sh\necho hi\n")
    (ws / "My C# Work" / "tool.bin").write_bytes(b"\x7fELF\x02\x01\x01")
    for name in ("run.sh", "tool.bin"):
        os.chmod(ws / "My C# Work" / name, 0o755)
    chat_named(chat, f"[a]({ws}/My C# Work/a.md#L1) [s]({ws}/My C# Work/run.sh) [t](My C# Work/tool.bin) [t](./My C# Work/tool.bin)")
    opened.clear()
    assert resolve(client, f"{ws}/My C# Work/a.md").json()["exists"] is True
    assert resolve(client, f"{ws}/My C# Work/b.md").status_code == 404  # not named
    assert open_(client, path=f"{ws}/My C# Work/a.md", how="default").json() == {"ok": True, "outcome": "opened"}
    assert open_(client, path=f"{ws}/My C# Work/run.sh", how="default").json() == {"ok": True, "outcome": "revealed"}
    assert open_(client, path="My C# Work/tool.bin", how="default").json() == {"ok": True, "outcome": "revealed"}
    assert opened == [(f"{ws}/My C# Work/a.md",), ("-R", f"{ws}/My C# Work/run.sh"), ("-R", f"{ws}/My C# Work/tool.bin")]


def chat_named(chat, text):
    """Replace the served chat's one reply (the fixture's history) with these words."""
    chat.named_round = getattr(chat, "named_round", 1) + 1  # a new revision, so the named index is read again
    chat.pages = [{"working": False, "fence": 1, "items": [{**reply(text), "revision": chat.named_round}]}]


# ── Fire's read access ──────────────────────────────────────────────────────────

def stat_(client, path):
    return client.get(f"/api/chats/{THROWAWAY}/files/stat", params={"path": path})


def raw(client, path, **headers):
    return client.get(f"/api/chats/{THROWAWAY}/files/raw", params={"path": path}, headers=headers)


def test_a_file_saves_under_its_own_name(served):
    client, _chat, _opened, ws = served
    (ws / "tide times é.txt").write_text("high\n")
    url = f"/api/chats/{THROWAWAY}/files/raw"
    kept = client.get(url, params={"path": f"{ws}/tide times é.txt", "save": "1"})
    assert kept.content == b"high\n"
    assert kept.headers["content-disposition"] == "attachment; filename*=UTF-8''tide%20times%20%C3%A9.txt"
    shown = client.get(url, params={"path": f"{ws}/tide times é.txt"}).headers["content-disposition"]
    assert shown == "inline; filename*=UTF-8''tide%20times%20%C3%A9.txt", "shown in place, and saved under its own name"


def test_any_file_on_the_machine_reads(served, tmp_path):
    client, chat, _opened, ws = served
    (ws / ".env").write_text("SECRET=1\n")
    (ws / "notes.txt").write_text("unnamed but in the workspace\n")
    os.symlink(tmp_path / "elsewhere.txt", ws / "out.txt")
    assert stat_(client, "notes.txt").json()["relativePath"] == "notes.txt"            # the chat's own workspace
    assert stat_(client, f"{ws}/README.md").json()["inWorkspace"] is True
    assert stat_(client, ".env").json()["ok"]                                          # a dotfile, unnamed: shown
    outside = stat_(client, f"{tmp_path}/elsewhere.txt").json()                        # outside every workspace
    assert outside["ok"] and outside["inWorkspace"] is False and outside["relativePath"] is None
    assert raw(client, f"{ws}/out.txt").content == b"x\n"                               # a symlink out is followed
    assert stat_(client, "/etc/hosts").json()["ok"]                                    # anywhere
    assert stat_(client, "../escape.md").status_code == 404                            # `..` still never resolves
    assert stat_(client, f"{ws}/docs").status_code == 400                              # a folder
    assert stat_(client, "missing.md").status_code == 404
    assert client.get(f"/api/chats/{OTHER}/files/stat", params={"path": "README.md"}).status_code == 403
    assert not [call for call in chat.rpc_calls if call[0].startswith("files.")]       # Orca's workspace calls are gone


def test_a_device_or_a_pipe_is_never_opened(served, tmp_path):
    client, *_ = served
    fifo = tmp_path / "pipe"
    os.mkfifo(fifo)
    assert stat_(client, str(fifo)).status_code == 400
    assert raw(client, "/dev/null").status_code == 400


def test_the_neutral_routes_need_no_chat(served, tmp_path):
    client, _chat, _opened, ws = served
    home = os.path.expanduser("~")
    probe = os.path.join(home, f".fire-any-file-{os.getpid()}.txt")
    with open(probe, "w") as handle:
        handle.write("in the home folder\n")
    try:
        body = client.get("/api/files/stat", params={"path": f"{tmp_path}/elsewhere.txt"}).json()
        assert body["ok"] and body["kind"] == "text" and body["size"] == 2 and body["inWorkspace"] is False
        assert client.get("/api/files/raw", params={"path": f"{tmp_path}/elsewhere.txt"}).content == b"x\n"
        tilde = client.get("/api/files/raw", params={"path": f"~/{os.path.basename(probe)}"})
        assert tilde.status_code == 200 and tilde.content == b"in the home folder\n"
        fileurl = client.get("/api/files/raw", params={"path": f"file://{tmp_path}/elsewhere.txt"})
        assert fileurl.status_code == 200 and fileurl.content == b"x\n"
    finally:
        os.unlink(probe)
    assert client.get("/api/files/stat", params={"path": "README.md"}).status_code == 404   # relative, no chat: nowhere
    related = client.get("/api/files/stat", params={"path": "README.md", "chat": THROWAWAY}).json()  # with a chat: its folder
    assert related["ok"] and related["path"] == f"{ws}/README.md" and related["relativePath"] == "README.md"
    assert client.get("/api/files/stat", params={"path": "README.md", "chat": OTHER}).status_code == 403
    assert client.get("/api/files/stat", params={"path": "/nope/missing.md"}).status_code == 404
    assert client.get("/api/files/stat", params={"path": f"{ws}/docs"}).status_code == 400
    assert stat_(client, f"{ws}/README.md").json() == client.get(
        "/api/files/stat", params={"path": f"{ws}/README.md", "chat": THROWAWAY}).json()        # the alias is the same answer


def test_the_neutral_routes_cap_and_range(served, monkeypatch):
    client, _chat, _opened, ws = served
    (ws / "doc.pdf").write_bytes(b"%PDF-1.4\n" + b"x" * 1_200_000)
    big = client.get("/api/files/raw", params={"path": f"{ws}/doc.pdf"})
    assert big.status_code == 200 and len(big.content) == 1_200_009
    assert big.headers["x-content-type-options"] == "nosniff" and "sandbox" in big.headers["content-security-policy"]
    part = client.get("/api/files/raw", params={"path": f"{ws}/doc.pdf"}, headers={"Range": "bytes=600000-600009"})
    assert part.status_code == 206 and part.content == b"x" * 10 and part.headers["content-range"] == "bytes 600000-600009/1200009"
    assert client.get("/api/files/raw", params={"path": f"{ws}/doc.pdf"}, headers={"Range": "bytes=-4"}).content == b"xxxx"
    assert client.get("/api/files/raw", params={"path": f"{ws}/doc.pdf"}, headers={"Range": "bytes=9999999-"}).status_code == 416
    assert client.get("/api/files/raw", params={"path": f"{ws}/doc.pdf"}, headers={"If-None-Match": big.headers["etag"]}).status_code == 304
    stat_body = client.get("/api/files/stat", params={"path": f"{ws}/doc.pdf"}).json()
    assert stat_body["tooLarge"] is False
    monkeypatch.setattr(file_links, "MAX_READ_BYTES", 1_000_000)                         # the 50 MB cap, made small
    assert client.get("/api/files/stat", params={"path": f"{ws}/doc.pdf"}).json()["tooLarge"] is True
    refused = client.get("/api/files/raw", params={"path": f"{ws}/doc.pdf"})
    assert refused.status_code == 413 and refused.json()["error"] == file_links.TOO_LARGE


def test_a_video_of_any_size_goes_out_in_pieces_and_seeks(served, monkeypatch):
    client, _chat, _opened, ws = served
    monkeypatch.setattr(file_links, "MAX_READ_BYTES", 1_000_000)
    size = 3_000_000
    data = bytes(range(251)) * (size // 251 + 1)
    (ws / "clip.mp4").write_bytes(data[:size])
    (ws / "talk.mp3").write_bytes(data[:size])
    reads = []
    real = file_links._local_read
    monkeypatch.setattr(file_links, "_local_read", lambda path, offset, length: reads.append(length) or real(path, offset, length))
    facts = client.get("/api/files/stat", params={"path": f"{ws}/clip.mp4"}).json()
    assert (facts["kind"], facts["tooLarge"]) == ("video", False)
    for name, mime in (("clip.mp4", "video/mp4"), ("talk.mp3", "audio/mpeg")):
        where = {"path": f"{ws}/{name}"}
        whole = client.get("/api/files/raw", params=where)
        assert whole.status_code == 200 and whole.content == data[:size] and whole.headers["content-type"] == mime
        assert whole.headers["accept-ranges"] == "bytes" and whole.headers["content-length"] == str(size)
        open_end = client.get("/api/files/raw", params=where, headers={"Range": "bytes=2000000-"})   # a player's seek
        assert open_end.status_code == 206 and open_end.content == data[2_000_000:size]
        assert open_end.headers["content-range"] == f"bytes 2000000-{size - 1}/{size}"
        assert client.get("/api/files/raw", params=where, headers={"Range": "bytes=0-1"}).content == data[:2]
        assert client.get("/api/files/raw", params=where, headers={"Range": f"bytes={size}-"}).status_code == 416
    assert max(reads) <= file_links.STORE_CHUNK_BYTES                                     # never the whole of it at once


def test_the_neutral_routes_keep_the_guard(store, workspace, tmp_path, monkeypatch):  # noqa: F811
    """Only this door's page (its session cookie) or an agent with Fire's token may ask; nothing from another host."""
    monkeypatch.setenv("FIRE_SESSION_SECRET", "s3cret")
    lane = ChatLane(LinkChat([{"working": False, "fence": 1, "items": []}]), allowed={THROWAWAY})
    guard, _app = create_app(port=PORT, lane=lane, resources=FakeResources(), warm=False)
    guard.agent_token = b"agent-token"
    target = {"path": str(tmp_path / "elsewhere.txt")}
    with TestClient(guard, base_url=BASE) as client:
        for route in ("/api/files/stat", "/api/files/raw"):
            assert client.get(route, params=target).status_code == 403                       # no cookie, no token
            assert client.get(route, params=target, headers={"Cookie": "fire_session=wrong"}).status_code == 403
            assert client.get(route, params=target, headers={"Authorization": "Bearer nope"}).status_code == 403
            assert client.get(route, params=target, headers={"Cookie": "fire_session=s3cret",
                                                             "Origin": "http://evil.example"}).status_code == 403
            assert client.get(route, params=target, headers={"Cookie": "fire_session=s3cret"}).status_code == 200
            assert client.get(route, params=target, headers={"Authorization": "Bearer agent-token"}).status_code == 200
    with TestClient(guard, base_url="http://evil.example") as client:                         # another host name
        assert client.get("/api/files/raw", params=target, headers={"Cookie": "fire_session=s3cret"}).status_code == 403


def test_kinds_bytes_etag_and_ranges(served):
    client, _chat, _opened, ws = served
    png = base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYPj/HwADAgH/UPgVUQAAAABJRU5ErkJggg==")
    (ws / "shot.png").write_bytes(png)
    (ws / "doc.pdf").write_bytes(b"%PDF-1.4\n" + b"x" * 1_200_000)
    (ws / "blob.bin").write_bytes(b"\x00\x01\x02")
    (ws / "app.py").write_text("print('hi')\n")
    kinds = {name: (stat_(client, name).json()["kind"], stat_(client, name).json()["mimeType"])
             for name in ("README.md", "app.py", "shot.png", "doc.pdf", "blob.bin")}
    assert kinds == {"README.md": ("markdown", "text/markdown; charset=utf-8"), "app.py": ("text", "text/plain; charset=utf-8"),
                     "shot.png": ("image", "image/png"), "doc.pdf": ("pdf", "application/pdf"),
                     "blob.bin": ("binary", "application/octet-stream")}
    whole = raw(client, "shot.png")
    assert whole.status_code == 200 and whole.content == png and whole.headers["content-type"] == "image/png"
    assert whole.headers["x-content-type-options"] == "nosniff" and "sandbox" in whole.headers["content-security-policy"]
    assert raw(client, "shot.png", **{"If-None-Match": whole.headers["etag"]}).status_code == 304
    big = raw(client, "doc.pdf")                                                     # three of Orca's chunks
    assert big.status_code == 200 and len(big.content) == 1_200_009 and big.content.startswith(b"%PDF")
    part = raw(client, "doc.pdf", Range="bytes=600000-600009")
    assert part.status_code == 206 and part.content == b"x" * 10 and part.headers["content-range"] == "bytes 600000-600009/1200009"
    assert raw(client, "doc.pdf", Range="bytes=-4").content == b"xxxx"
    assert raw(client, "doc.pdf", Range="bytes=9999999-").status_code == 416
    (ws / "README.md").write_text("hello again, longer\n")                          # a change moves the version
    assert raw(client, "README.md", **{"If-None-Match": whole.headers["etag"]}).content == b"hello again, longer\n"


def test_a_store_file_reads_through_the_store(served, store):  # noqa: F811
    client, chat, _opened, _ws = served
    path = f"{store}/0123abcd-4567-89ef-0123-456789abcdef/notes.txt"
    body = stat_(client, path).json()
    assert body["ok"] and body["store"] is True and body["kind"] == "text" and body["size"] == 5
    assert raw(client, path).content == b"hello"
    assert chat.calls[-1][0] == "text"


def test_resolve_says_what_the_viewer_can_show(served, tmp_path):
    client, chat, _opened, ws = served
    chat_named(chat, f"[a]({ws}/README.md) [c]({tmp_path}/elsewhere.txt) [d]({ws}/docs/)")
    assert resolve(client, f"{ws}/README.md").json()["readable"] is True
    assert resolve(client, f"{tmp_path}/elsewhere.txt").json()["readable"] is True      # outside every workspace too
    assert resolve(client, f"{ws}/docs/").json()["readable"] is False                   # a folder


def test_the_viewer_acts_on_any_plain_file_of_the_chats_workspace(served, tmp_path):
    client, _chat, opened, ws = served
    (ws / "docs" / "unnamed.md").write_text("reached from inside another file\n")
    (ws / ".hidden.md").write_text("x\n")
    os.symlink(tmp_path / "elsewhere.txt", ws / "out.txt")
    opened.clear()
    assert open_(client, path=f"{ws}/docs/unnamed.md", how="reveal").json() == {"ok": True, "outcome": "revealed"}
    assert open_(client, path=f"{ws}/.hidden.md", how="reveal").status_code == 404   # a dotfile still needs naming
    assert open_(client, path=f"{ws}/out.txt", how="reveal").status_code == 404      # a symlink out too
    assert open_(client, path="/etc/hosts", how="reveal").status_code == 404
    assert resolve(client, f"{ws}/docs/unnamed.md").status_code == 404              # a link's resolve stays named-only
    assert opened == [("-R", f"{ws}/docs/unnamed.md")]


# ── Path links: a path in the words, Orca's way ─────────────
# Orca's chat links a path written as plain text or inline code once its host finds it (native-chat-file-link-tree.ts);
# the page asks about the path exactly as the words write it, so the words name it: an absolute path (at a line too),
# `~/…`, a relative one, a bare filename in inline code. Only a whole path counts, never a piece of a longer one.

def test_a_path_the_words_write_is_named(served, tmp_path):
    client, chat, opened, ws = served
    home = os.path.expanduser("~")
    (ws / ".gate").mkdir()
    (ws / ".gate" / "SHEET.md").write_text("# sheet\n")
    chat_named(chat, f"The sheet is at `{ws}/.gate/SHEET.md`; see `{ws}/README.md:3`, docs/STATUS.md:10 and `README.md`. "
                     f"Notes in `~/zz-fire-notes.md` and \"docs/my notes.md\"; not docs/STATUSES.")
    sheet = resolve(client, f"{ws}/.gate/SHEET.md").json()                         # inline code, a dotted folder
    assert sheet["exists"] is True and sheet["readable"] is True
    assert resolve(client, f"{ws}/README.md").json()["exists"] is True             # at a line (`:3`)
    assert resolve(client, "docs/STATUS.md").json()["path"] == f"{ws}/docs/STATUS.md"  # relative, in prose, at a line
    assert resolve(client, "README.md").json()["path"] == f"{ws}/README.md"       # a bare filename in inline code
    assert resolve(client, "~/zz-fire-notes.md").json()["path"] == f"{home}/zz-fire-notes.md"
    assert resolve(client, "docs/my notes.md").json()["exists"] is False           # quoted, with a space; not there
    assert resolve(client, "docs/STATUS").status_code == 404                       # a piece of docs/STATUSES
    assert resolve(client, str(ws)).status_code == 404                             # a piece of a longer path
    assert resolve(client, "/etc/hosts").status_code == 404                        # never written
    assert stat_(client, f"{ws}/.gate/SHEET.md").json()["ok"]                       # Fire's viewer may show it
    opened.clear()
    assert open_(client, path=f"{ws}/.gate/SHEET.md", how="default").json()["ok"]  # the click: the default app
    assert opened == [(f"{ws}/.gate/SHEET.md",)]


# ── A markdown file in Fire's viewer shows its images: any image on the machine reads, no naming needed ────────────

def test_a_viewed_markdown_files_images_read_like_any_file(served, tmp_path):
    client, _chat, _opened, ws = served
    png = base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYPj/HwADAgH/UPgVUQAAAABJRU5ErkJggg==")
    (ws / "1-hello.png").write_bytes(png)
    shown = client.get(f"/api/chats/{THROWAWAY}/files/raw", params={"path": f"{ws}/1-hello.png", "via": f"{ws}/SHEET.md"})
    assert shown.status_code == 200 and shown.content == png and shown.headers["content-type"] == "image/png"
    assert raw(client, f"{ws}/1-hello.png").status_code == 200                           # and without `via`


def test_live_reads_server_only_workspace_file_and_range(served, monkeypatch):
    from fire_engine import orca_live
    client, chat, _, ws = served
    content = b"server only\n"
    calls = []
    async def remote(method, params):
        calls.append(method)
        assert params["relativePath"] == "remote.md" and params["worktree"] == f"id:{chat.worktree}"
        if method == "files.stat":
            return {"size": len(content), "mtime": 50, "isDirectory": False}
        if method == "files.read":
            return {"content": content.decode(), "truncated": False, "byteLength": len(content)}
        assert method == "files.readChunk"
        data = content[params["offset"]:][:params["length"]]
        return {"contentBase64": base64.b64encode(data).decode(), "eof": len(data) < params["length"]}
    monkeypatch.setattr(chat, "_result", remote)
    monkeypatch.setattr(orca_live, "_hub", None)
    assert stat_(client, "remote.md").status_code == 404 and not calls
    monkeypatch.setattr(orca_live, "_hub", orca_live.OrcaLive(None))
    facts = stat_(client, "remote.md").json()
    assert facts.get("kind") == "markdown" and facts["watch"]
    assert raw(client, "remote.md").content == content
    assert raw(client, "remote.md", Range="bytes=1-4").content == content[1:5]
    assert set(calls) == {"files.read", "files.readChunk", "files.stat"}
    assert resolve(client, "remote.md").status_code == 404  # action still needs a named link


@pytest.fixture
def live_switch(monkeypatch, tmp_path):
    monkeypatch.setenv("FIRE_ORCA_LIVE", str(tmp_path / "no-pairing-offer"))


def test_world_file_read_preserves_bytes_including_json_documents(live_switch, served):
    client, _, _, ws = served
    for content in (b'{"ok": false}', bytes([0, 255, 1])):
        (ws / "sample").write_bytes(content)
        answer = client.post("/api/commands", json={"operation": "invoke", "action": "files.read",
                             "target": {"id": THROWAWAY}, "arguments": {"path": "sample"}}, headers=ORIGIN).json()
        assert answer["ok"] and base64.b64decode(answer["result"]["view"]["contentBase64"]) == content


def test_link_into_another_server_workspace_uses_its_own_file_api(served, monkeypatch):
    from fire_engine import orca_live
    client, chat, _, ws = served
    key = "r2::/server/other"
    chat.other_workspaces.append({"id": key, "path": "/server/other"})
    async def remote(method, params):
        assert params["worktree"] == f"id:{key}" and params["relativePath"] == "server.txt"
        if method == "files.stat":
            return {"size": 1, "isDirectory": False, "mtime": 35}
        return {"contentBase64": "eA==", "eof": True}
    monkeypatch.setattr(chat, "_result", remote)
    monkeypatch.setattr(orca_live, "_hub", orca_live.OrcaLive(None))
    facts = stat_(client, "/server/other/server.txt").json()
    assert facts.get("watch") and facts["relativePath"] == "server.txt" and not facts["inWorkspace"]


def test_live_file_commands_are_absent_from_default_discovery(served, monkeypatch):
    monkeypatch.delenv("FIRE_ORCA_LIVE", raising=False)
    client, *_ = served
    names = {entry["name"] for entry in client.get("/api/commands").json()["result"]["commands"]}
    assert names.isdisjoint({"files.read", "files.stat"})


def test_discovery_uses_only_the_authorized_chats_workspace(served, monkeypatch):
    client, chat, _, ws = served
    calls = []
    async def result(method, params):
        calls.append((method, params))
        return {"files": [{"relativePath": "docs/STATUS.md", "matches": [
            {"line": 4, "column": 2, "matchLength": 4, "lineContent": " mark"}]},
            {"relativePath": "../other.md", "matches": [{"line": 1}]}], "truncated": False}
    monkeypatch.setattr(chat, "_result", result)
    route = f"/api/chats/{THROWAWAY}/files/search"
    response = client.get(route, params={"mode": "content", "query": "mark", "caseSensitive": True,
                                         "includePattern": "*.md", "worktree": "elsewhere"})
    assert response.status_code == 200
    assert response.json()["items"] == [{"path": "docs/STATUS.md", "name": "STATUS.md",
                                         "line": 4, "column": 2, "snippet": " mark"}]
    method, params = calls.pop()
    assert method == "files.search" and params["worktree"] == f"id:r1::{ws}"
    assert params["caseSensitive"] and params["includePattern"] == "*.md"
    assert client.get(route.replace(THROWAWAY, OTHER)).status_code == 403
    assert not calls


def test_recent_results_are_checked_in_the_same_workspace(served, monkeypatch):
    client, chat, _, ws = served
    calls = []
    async def result(method, params):
        calls.append((method, params))
        if method == "files.listAll":
            return ["docs/STATUS.md"]
        return {"files": [{"relativePath": "README.md"}]}
    monkeypatch.setattr(chat, "_result", result)
    route = f"/api/chats/{THROWAWAY}/files/list"
    reply = client.get(route, params={"recent": ["docs/STATUS.md", "../outside", "/absolute", "gone"]})
    assert [item["path"] for item in reply.json()["items"]] == ["docs/STATUS.md", "README.md"]
    assert calls[1] == ("files.listAll", {"worktree": f"id:r1::{ws}", "candidatePaths": ["docs/STATUS.md", "gone"],
                                          "maxResults": 20})


def test_workspace_viewer_reads_and_reveals_without_a_chat(live_switch, served, monkeypatch):
    client, chat, opened, workspace = served
    result = chat._result

    async def with_workspace(method, params):
        if method == "worktree.show":
            assert params["worktree"] == f"id:{chat.worktree}"
            return {"worktree": {"path": str(workspace), "hostId": "local"}}
        return await result(method, params)

    monkeypatch.setattr(chat, "_result", with_workspace)
    params = {"workspace": chat.worktree, "path": "docs/STATUS.md"}
    stat = client.get("/api/orca/workspace-file/stat", params=params)
    assert stat.json()["relativePath"] == "docs/STATUS.md"
    raw = client.get("/api/orca/workspace-file/raw", params=params, headers={"Range": "bytes=0-3"})
    assert raw.status_code == 206 and raw.content == b"stat"
    assert client.get("/api/orca/workspace-file/raw", params={**params, "path": "../elsewhere.txt"}).status_code == 404
    assert client.get("/api/orca/workspace-file/raw", params={**params, "workspace": "another-workspace"}).status_code == 404

    body = {"path": params["path"], "how": "reveal"}
    url = "/api/orca/workspace-file/open"
    query = {"workspace": chat.worktree}
    refused = client.post(url, params=query, json=body, headers={**ORIGIN, "Authorization": "Bearer agent-token"})
    assert refused.status_code == 403 and opened == []
    assert client.post(url, params=query, json=body, headers=ORIGIN).json() == {"ok": True}
    assert opened == [("-R", str(workspace / params["path"]))]


def test_a_file_address_is_read_as_this_system_writes_it(served, tmp_path, monkeypatch):
    from fire_engine import desktop_paths, file_links

    client, *_ = served
    asked = []
    monkeypatch.setattr(file_links, "path_from_uri", lambda uri: asked.append(desktop_paths.from_uri(uri)) or f"{tmp_path}/elsewhere.txt")
    assert client.get("/api/files/raw", params={"path": "file:///C:/work/a%20b.txt"}).content == b"x\n"
    assert asked == ["C:/work/a b.txt"]
