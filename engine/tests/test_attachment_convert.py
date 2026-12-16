"""A file the agents can't see (HEIC, AVIF, RAW, TIFF, BMP) is converted on the user's yes, locally with
sips, and the copy goes into Orca's store through Orca's own upload calls. Real sips (current macOS); fake Orca."""

from __future__ import annotations

import os
import stat
import subprocess
import tempfile
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from conftest import THROWAWAY, FakeResources, run
from fire_engine.app import create_app
from fire_engine.attachment_convert import (GONE, NOT_CONVERTIBLE, ConvertFailed, convert_file, converted_name,
                                          convertible, stored_original)
from fire_engine.lane import ChatLane
from test_attachment_routes import BASE, ORIGIN, OTHER, PNG, PORT, UID, AttachChat, store  # noqa: F401

JPEG_MAGIC = b"\xff\xd8\xff"
PNG_MAGIC = b"\x89PNG"


def _rgb_png(width: int = 64, height: int = 48) -> bytes:
    """A small opaque RGB PNG (sips won't write a TIFF from a 1x1 RGBA one)."""
    import struct
    import zlib

    rows = b"".join(b"\x00" + b"\x1f\x5f\xe0" * width for _ in range(height))

    def chunk(kind, data):
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data) & 0xFFFFFFFF)

    return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0))
            + chunk(b"IDAT", zlib.compress(rows)) + chunk(b"IEND", b""))


def _as(fmt: str, folder, name: str) -> str:
    """A small real image in another format, made with sips itself."""
    src = folder / "seed.png"
    src.write_bytes(_rgb_png())
    out = folder / name
    subprocess.run(["/usr/bin/sips", "-s", "format", fmt, str(src), "--out", str(out)], check=True, capture_output=True, timeout=60)
    return str(out)


class ConvertChat(AttachChat):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        self.uploaded: list[tuple[str, str, bytes]] = []

    async def upload_bytes(self, session_id, name, data):
        self.uploaded.append((session_id, name, data))
        from fire_engine import attachments as att
        return {"path": f"{att.store_root()}/fedcba98-7654-4321-8765-43210fedcba9/{name}", "name": name, "byteLength": len(data)}


@pytest.fixture
def served(store):  # noqa: F811
    chat = ConvertChat([{"working": False, "fence": 1, "items": []}])
    lane = ChatLane(chat, allowed={THROWAWAY})
    guard, _app = create_app(port=PORT, lane=lane, resources=FakeResources(), warm=False)
    with TestClient(guard, base_url=BASE) as client:
        yield client, chat


def test_which_files_convert_and_what_the_copy_is_called():
    for name in ("IMG_4512.HEIC", "a.heif", "b.avif", "scan.TIFF", "c.tif", "d.bmp", "e.CR3", "f.dng", "g.nef", "h.arw"):
        assert convertible(name), name
    for name in ("a.png", "b.jpg", "c.jpeg", "d.gif", "e.webp", "f.svg", "notes.txt", "heic", ".heic"):
        assert not convertible(name), name
    assert converted_name("IMG_4512.HEIC") == "IMG_4512.jpg"
    assert converted_name("scan.tiff") == "scan.png" and converted_name("raw.CR2") == "raw.jpg"
    assert converted_name("dir/a b.bmp") == "a b.png"


def test_the_original_is_read_only_from_the_store(store, tmp_path):
    inside = store / UID / "IMG.heic"
    inside.write_bytes(b"x")
    assert stored_original(str(inside)) == inside.resolve()
    assert stored_original(str(store / UID / "missing.heic")) is None
    assert stored_original("/etc/hosts") is None
    outside = tmp_path / "elsewhere.heic"
    outside.write_bytes(b"x")
    link = store / UID / "link.heic"
    link.symlink_to(outside)
    assert stored_original(str(link)) is None  # a store path whose real file is outside the store


def test_sips_converts_heic_to_jpeg_and_tiff_and_bmp_to_png(tmp_path):
    def leftovers():
        return {p for p in os.listdir(tempfile.gettempdir()) if p.startswith("fire-convert-")}

    before = leftovers()
    assert run(convert_file(Path(_as("heic", tmp_path, "IMG_4512.HEIC")), "IMG_4512.HEIC")).startswith(JPEG_MAGIC)
    for fmt, name in (("tiff", "scan.tiff"), ("bmp", "shot.bmp")):
        assert run(convert_file(Path(_as(fmt, tmp_path, name)), name)).startswith(PNG_MAGIC), name
    assert leftovers() == before  # each conversion's own folder is gone


def test_a_failed_or_slow_conversion_says_so(tmp_path):
    source = tmp_path / "x.heic"
    source.write_bytes(b"not an image")
    with pytest.raises(ConvertFailed, match="x.heic couldn't be converted."):
        run(convert_file(source, "x.heic"))
    slow = tmp_path / "slow-sips"
    slow.write_text("#!/bin/sh\nsleep 5\n")
    slow.chmod(slow.stat().st_mode | stat.S_IEXEC)
    with pytest.raises(ConvertFailed, match="took too long"):
        run(convert_file(source, "x.heic", timeout_s=0.3, sips=str(slow)))
    with pytest.raises(ConvertFailed, match=NOT_CONVERTIBLE):
        run(convert_file(source, "x.png"))


def test_the_route_converts_a_stored_heic_and_uploads_the_copy_through_orca(served, store, tmp_path):
    client, chat = served
    original = store / UID / "IMG_4512.HEIC"
    original.write_bytes(open(_as("heic", tmp_path, "seed.heic"), "rb").read())
    before = original.read_bytes()
    reply = client.post(f"/api/chats/{THROWAWAY}/attachments/convert", json={"path": str(original), "name": "IMG_4512.HEIC"},
                        headers=ORIGIN)
    assert reply.status_code == 200, reply.text
    body = reply.json()
    assert body["ok"] is True and body["name"] == "IMG_4512.jpg" and body["path"].endswith("/IMG_4512.jpg")
    assert [(c, n) for c, n, _ in chat.uploaded] == [(THROWAWAY, "IMG_4512.jpg")]
    assert chat.uploaded[0][2].startswith(JPEG_MAGIC) and body["byteLength"] == len(chat.uploaded[0][2])
    assert original.read_bytes() == before  # the original is untouched


def test_the_route_refuses_what_it_should(served, store):
    client, chat = served
    url = f"/api/chats/{THROWAWAY}/attachments/convert"
    png = store / UID / "shot.png"
    png.write_bytes(PNG)
    assert client.post(url, json={"path": "/tmp/IMG.heic"}, headers=ORIGIN).status_code == 404          # not the store
    assert client.post(url, json={"path": str(png)}, headers=ORIGIN).json()["error"] == NOT_CONVERTIBLE  # already visible
    gone = client.post(url, json={"path": str(store / UID / "gone.heic")}, headers=ORIGIN)
    assert gone.status_code == 404 and gone.json()["error"] == GONE
    broken = store / UID / "broken.heic"
    broken.write_bytes(b"nope")
    failed = client.post(url, json={"path": str(broken)}, headers=ORIGIN)
    assert failed.status_code == 422 and failed.json()["error"] == "broken.heic couldn't be converted."
    assert client.post(url, json={"path": str(broken)}).status_code == 403                               # no Origin
    assert client.post(f"/api/chats/{OTHER}/attachments/convert", json={"path": str(broken)}, headers=ORIGIN).status_code == 403
    assert chat.uploaded == []
