"""Windows: a path on another computer (``//host/share/…``, ``\\\\host\\share\\…``, ``file://host/share/…``) makes Windows
contact that computer, and offer it the user's sign-in, as soon as the disk is asked about it. So the engine answers no
for a share a chat's words name before it asks, unless the user's own work is on that share (desktop_platform.py
``on_another_computer``). Run here with Windows' path rules on any system: every question to the disk is written down."""

from __future__ import annotations

import os

import pytest
from fastapi.testclient import TestClient

from conftest import THROWAWAY, FakeResources
from fire_engine import desktop_platform, file_links, named_paths
from fire_engine.app import create_app
from fire_engine.lane import ChatLane
from test_file_links import BASE, ORIGIN, PORT, LinkChat, reply

WORDS = ("[a](//evil.example/share/a.txt) ![b](\\\\\\\\evil.example\\\\share\\\\b.png) and file://evil.example/share/c.png "
         "[own](//nas/work/app/own.txt) ![pic](//nas/work/app/pic.png) [local](C:/work/app/local.txt) "
         "[spaced](//evil.example/my share/s.txt) ![spaced](<\\\\evil.example\\my share\\s.png>)")


@pytest.fixture
def windows(monkeypatch):
    """The engine with Windows' rules on one chat whose words name files everywhere: (client, chat, asked of the disk)."""
    asked: list[str] = []
    monkeypatch.setattr(desktop_platform, "windows_paths", lambda: True)
    monkeypatch.setattr(named_paths, "_WINDOWS", True)
    for owner, name in [(os.path, n) for n in ("exists", "lexists", "isdir", "realpath")] + [(os, "stat")]:
        real = getattr(owner, name)

        def spy(path, *args, _real=real, **kwargs):
            if isinstance(path, str) and path.startswith(("//", "\\\\")):
                asked.append(path)
            return _real(path, *args, **kwargs)
        monkeypatch.setattr(owner, name, spy)

    async def no_open(*_args):
        return 0
    monkeypatch.setattr(file_links, "run_open", no_open)
    chat = LinkChat([{"working": False, "fence": 1, "items": [reply(WORDS)]}])
    chat.worktree = "r1::C:/work/app"
    chat.images = []

    async def read_chat_image(_worktree, path):
        chat.images.append(path)
        return {"content": "", "mimeType": "image/png"}
    chat.read_chat_image = read_chat_image
    guard, _app = create_app(port=PORT, lane=ChatLane(chat, allowed={THROWAWAY}), resources=FakeResources(), warm=False)
    with TestClient(guard, base_url=BASE) as client:
        asked.clear()
        yield client, chat, asked


def every_way(client, path):
    files = f"/api/chats/{THROWAWAY}/files"
    return [client.get(f"{files}/{route}", params={"path": path}) for route in ("resolve", "stat", "raw")] + [
        client.post(f"{files}/open", json={"path": path, "how": how}, headers=ORIGIN) for how in ("default", "reveal")]


@pytest.mark.parametrize("path", ["//evil.example/share/a.txt", "\\\\evil.example\\share\\b.png", "//EVIL.example/share/c.png",
                                  "//evil.example/my share/s.txt", "\\\\evil.example\\my share\\s.png"])
def test_another_computer_a_chat_names_is_never_asked_for(windows, path):
    client, chat, asked = windows
    answers = every_way(client, path)
    answers.append(client.get(f"/api/chats/{THROWAWAY}/image", params={"path": path}))
    assert asked == [] and chat.images == []
    assert {a.status_code for a in answers} == {404}


def test_a_project_on_a_network_share_keeps_its_files(windows):
    client, chat, asked = windows
    chat.worktree = "r1::\\\\NAS\\work\\app"  # the user's own project: its share, in any case and with either separator
    assert client.get(f"/api/chats/{THROWAWAY}/files/resolve", params={"path": "//nas/work/app/own.txt"}).json()["ok"] is True
    assert "//nas/work/app/own.txt" in asked
    client.get(f"/api/chats/{THROWAWAY}/image", params={"path": "//nas/work/app/pic.png"})
    assert chat.images == ["//nas/work/app/pic.png"]
    asked.clear()
    assert {a.status_code for a in every_way(client, "//evil.example/share/a.txt")} == {404}
    assert not [path for path in asked if "evil" in path]


def test_a_project_on_a_drive_letter_of_a_share_keeps_the_files_named_by_the_share(windows, monkeypatch):
    client, _chat, _asked = windows
    real = os.path.realpath  # Windows answers a mapped drive with the share behind it
    monkeypatch.setattr(os.path, "realpath", lambda path, *a, **k: "\\\\nas\\work\\app" if str(path).startswith("C:/work") else real(path, *a, **k))
    assert client.get(f"/api/chats/{THROWAWAY}/files/resolve", params={"path": "//nas/work/app/own.txt"}).json()["ok"] is True


def test_a_file_on_a_drive_answers_as_before(windows):
    client, _chat, _asked = windows
    assert client.get(f"/api/chats/{THROWAWAY}/files/resolve", params={"path": "C:/work/app/local.txt"}).json()["ok"] is True


def test_nothing_changes_outside_windows():
    assert desktop_platform.on_another_computer("//evil.example/share/a.txt", "/work") is False or desktop_platform.windows_paths()
