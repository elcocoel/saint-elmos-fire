"""An image too big for the agent goes as a smaller copy, not as a refusal (``image_shrink``).

The user's case: a full-screen Retina screenshot, 2960x2212 PNG of 5.7 MB, into a Claude chat. Each path that hands an
image to an agent is driven with a real PNG of that size made here (no real attachments): Orca's send (a fake Orca
whose store is a scratch folder, so the copy lands where Orca's would), the Claude Code bridge's message and ACP's
prompt. The images are real PNGs, so the copies are made by this machine's own tool: sips on a Mac, Pillow elsewhere.
"""

from __future__ import annotations

import asyncio
import base64
import hashlib
import importlib.util
import random
import shutil
import struct
import sys
import uuid
import zlib
from pathlib import Path

import pytest

from conftest import run
from fire_engine import attachments as att
from fire_engine import image_shrink
from fire_engine.orca_chat import OrcaChat

CLAUDE = "claude_a21c8d9f_45df_4681_ab33_048ce2018257"
CODEX = "codex_542c9df4_2a03_4681_957d_491bf043aa2b"
MB = att.BYTES_PER_MB

can_shrink = pytest.mark.skipif(
    not image_shrink._uses_sips() and importlib.util.find_spec("PIL") is None,
    reason="no image tool here: sips (macOS) or Pillow (the Windows and Linux runtime)")


def screenshot_png(noisy: float, width: int = 2960, height: int = 2212) -> bytes:
    """A screenshot-like PNG: flat rows with ``noisy`` of them random (what makes a real one big)."""
    rnd = random.Random(7)
    flat = bytes([240, 240, 245]) * width
    rows = b"".join(b"\0" + (rnd.randbytes(width * 3) if (y * 7919) % 1000 < noisy * 1000 else flat)
                    for y in range(height))

    def chunk(kind: bytes, data: bytes) -> bytes:
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data) & 0xFFFFFFFF)

    return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0))
            + chunk(b"IDAT", zlib.compress(rows, 6)) + chunk(b"IEND", b""))


def png_size(data: bytes) -> tuple[int, int]:
    assert data[:8] == b"\x89PNG\r\n\x1a\n", "not a PNG"
    return struct.unpack(">II", data[16:24])


def jpeg_size(data: bytes) -> tuple[int, int]:
    assert data[:2] == b"\xff\xd8", "not a JPEG"
    i = 2
    while i < len(data):
        marker, length = data[i + 1], struct.unpack(">H", data[i + 2:i + 4])[0]
        if 0xC0 <= marker <= 0xCF and marker not in (0xC4, 0xC8, 0xCC):
            height, width = struct.unpack(">HH", data[i + 5:i + 9])
            return width, height
        i += 2 + length
    raise AssertionError("no frame size")


def image_size(data: bytes) -> tuple[int, int]:
    return png_size(data) if data[:4] == b"\x89PNG" else jpeg_size(data)


def sha(path: Path | str) -> str:
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


@pytest.fixture(scope="module")
def shots(tmp_path_factory):
    """The user's screenshot (2960x2212, 5.7 MB) and one just under 5 MB, made once."""
    folder = tmp_path_factory.mktemp("shots")
    big, under = folder / "big.png", folder / "under.png"
    big.write_bytes(screenshot_png(0.30))
    under.write_bytes(screenshot_png(0.245))
    assert png_size(big.read_bytes()) == (2960, 2212)
    assert 5.6 * MB < big.stat().st_size < 5.8 * MB, big.stat().st_size
    assert 4.5 * MB < under.stat().st_size <= 5 * MB, under.stat().st_size
    return {"big": big, "under": under}


@pytest.fixture()
def store(tmp_path, monkeypatch):
    """A scratch store root standing in for Orca's; ``put`` commits a file into it as Orca lays it out."""
    root = tmp_path / att.STORE_DIR_NAME
    root.mkdir()
    monkeypatch.setenv("FIRE_ORCA_ATTACHMENTS", str(root))

    def put(name: str, source: Path | bytes) -> str:
        folder = root / str(uuid.uuid4())
        folder.mkdir()
        if isinstance(source, Path):
            shutil.copyfile(source, folder / name)
        else:
            (folder / name).write_bytes(source)
        return str(folder / name)

    put.root = root  # type: ignore[attr-defined]
    return put


class FakeOrca:
    """Orca's calls for a send: its history, options and send, and its upload calls writing into the scratch store."""

    def __init__(self, root: Path) -> None:
        self.root = root
        self.calls: list[tuple[str, dict]] = []
        self.uploads: dict[str, tuple[str, bytearray]] = {}

    async def call(self, method: str, params: dict | None = None, *, timeout_s: float = 8.0) -> dict:
        params = params or {}
        self.calls.append((method, params))
        if method == "session.tabs.listAll":  # Orca names each chat's agent on its tab, never in the id
            return {"ok": True, "result": {"snapshots": [{"worktree": "r1::/w/Fire", "tabs": [
                {"type": "agent-session", "sessionId": CLAUDE, "agent": "claude"},
                {"type": "agent-session", "sessionId": CODEX, "agent": "codex"}]}]}}
        if method == "agentSession.history":
            return {"ok": True, "result": {"page": {"fence": 7, "items": []}}}
        if method == "agentSession.options":
            return {"ok": True, "result": {"current": {"model": "m"}, "models": [], "acceptsImages": True}}
        if method == "agentSession.send":
            return {"ok": True, "result": {"ok": True, "replayed": False, "fence": 7, "value": {}}}
        if method == "agentSessionAttachment.uploadStart":
            upload = str(uuid.uuid4())
            self.uploads[upload] = (params["name"], bytearray())
            return {"ok": True, "result": {"uploadId": upload}}
        if method == "agentSessionAttachment.uploadAppend":
            name, data = self.uploads[params["uploadId"]]
            assert params["offset"] == len(data)
            data.extend(base64.b64decode(params["contentBase64"]))
            return {"ok": True, "result": {"receivedBytes": len(data)}}
        if method == "agentSessionAttachment.uploadCommit":
            name, data = self.uploads.pop(params["uploadId"])
            folder = self.root / params["uploadId"]
            folder.mkdir()
            (folder / name).write_bytes(bytes(data))
            return {"ok": True, "result": {"path": str(folder / name), "name": name, "byteLength": len(data)}}
        return {"ok": False, "error": {"code": "method_not_found", "message": method}}

    def sent_images(self) -> list[str]:
        sends = [p for m, p in self.calls if m == "agentSession.send"]
        assert len(sends) == 1, sends
        return [b["path"] for b in sends[0]["body"]["blocks"] if b["type"] == "image-ref"]

    def upload_count(self) -> int:
        return sum(1 for m, _ in self.calls if m == "agentSessionAttachment.uploadStart")


# ── the plan ──────────────────────────────────────────────────────────────


def test_only_images_over_the_limits_get_a_budget():
    each, total = 5 * MB, 20 * MB
    assert image_shrink.budgets([4 * MB, 5 * MB, 1], each=each, total=total) == [None, None, None]
    assert image_shrink.budgets([5 * MB + 1, 100], each=each, total=total) == [each, None]
    # Five images at the limit add up to 25 MB: each comes down to the one cap that fits all five; a small one stays.
    plan = image_shrink.budgets([5 * MB] * 5 + [1000], each=each, total=total)
    assert plan[-1] is None and len(set(plan[:5])) == 1
    assert 5 * plan[0] + 1000 <= total
    # Unreadable and empty ones are never planned: the path's own rule decides those.
    assert image_shrink.budgets([None, 0, 6 * MB], each=each) == [None, None, each]
    assert image_shrink.budgets([30 * MB]) == [None]  # no limits, nothing touched


def test_the_copy_keeps_the_name_or_says_jpg():
    assert image_shrink.copy_name("orca-paste-1-a.png", png=True) == "orca-paste-1-a.png"
    assert image_shrink.copy_name("orca-paste-1-a.png", png=False) == "orca-paste-1-a.jpg"
    assert image_shrink.copy_name("Photo.JPEG", png=False) == "Photo.jpg"
    assert image_shrink.copy_name("anim.gif", png=True) == "anim.png"


def test_cancelling_a_conversion_stops_its_process(monkeypatch):
    async def check():
        spawned = []
        start = asyncio.create_subprocess_exec

        async def capture(*args, **kwargs):
            process = await start(*args, **kwargs)
            spawned.append(process)
            return process

        monkeypatch.setattr(asyncio, "create_subprocess_exec", capture)
        task = asyncio.create_task(image_shrink._run([sys.executable, "-c", "import time; time.sleep(30)"], 60))
        while not spawned:
            await asyncio.sleep(0.01)
        task.cancel()
        try:
            with pytest.raises(asyncio.CancelledError):
                await task
            assert spawned[0].returncode is not None, "conversion kept running after its send was cancelled"
        finally:
            if spawned[0].returncode is None:
                spawned[0].kill()
                await spawned[0].wait()

    asyncio.run(check())


@can_shrink
def test_png_falls_back_to_jpeg_when_png_does_not_fit(shots):
    before = sha(shots["big"])
    copy = asyncio.run(image_shrink.shrink(shots["big"], "shot.png", 100_000))
    assert copy is not None
    data, name = copy
    assert name == "shot.jpg" and 0 < len(data) <= 100_000
    width, height = jpeg_size(data)
    assert max(width, height) <= image_shrink.LONG_EDGE
    assert abs(width / height - 2960 / 2212) < 0.01
    assert sha(shots["big"]) == before


@can_shrink
def test_png_is_kept_when_it_fits_the_agents_byte_limit(tmp_path):
    source = tmp_path / "detailed.png"
    source.write_bytes(screenshot_png(0.40))
    [copy] = asyncio.run(image_shrink.fit([(source, source.name)], each=5 * MB))
    assert copy is not None
    data, name = copy
    assert name.endswith(".png"), "a fitting PNG should not become a JPEG to reserve base64 overhead"
    assert 0 < len(data) <= 5 * MB
    assert max(png_size(data)) <= image_shrink.LONG_EDGE


# ── Orca's Claude chat: the user's screenshot ─────────────────────────────────


@can_shrink
def test_the_users_screenshot_is_sent_as_a_smaller_copy_and_the_original_is_unchanged(shots, store):
    original = store("orca-paste-1-a.png", shots["big"])
    before = sha(original)
    orca = FakeOrca(store.root)
    receipt = run(OrcaChat(orca).send(CLAUDE, "what's on screen?", attachments=[{"path": original, "name": "orca-paste-1-a.png"}]))
    assert receipt.ok, receipt.error
    [sent] = orca.sent_images()
    assert sent != original and att.is_store_path(sent)
    data = Path(sent).read_bytes()
    assert 0 < len(data) <= 5 * MB
    width, height = image_size(data)
    assert max(width, height) == image_shrink.LONG_EDGE
    assert abs(width / height - 2960 / 2212) < 0.01  # the aspect ratio kept
    if data[:4] == b"\x89PNG":
        assert Path(sent).name == "orca-paste-1-a.png"  # a screenshot stays PNG when that fits
    else:
        assert Path(sent).name == "orca-paste-1-a.jpg"
    assert sha(original) == before and Path(original).stat().st_size == shots["big"].stat().st_size


@can_shrink
def test_an_image_within_the_limit_goes_byte_for_byte(shots, store):
    original = store("under.png", shots["under"])
    before = sha(original)
    orca = FakeOrca(store.root)
    assert run(OrcaChat(orca).send(CLAUDE, "hi", attachments=[original])).ok
    assert orca.sent_images() == [original]
    assert orca.upload_count() == 0
    assert sha(original) == before


@can_shrink
def test_images_over_the_20_mb_total_come_down_until_the_message_fits(shots, store):
    """Five images just under 5 MB each (24 MB together) and a small one: the five come down, the small one stays."""
    five = [store(f"shot-{i}.png", shots["under"]) for i in range(5)]
    small = store("small.png", screenshot_png(0.0, 64, 48))
    before = {p: sha(p) for p in [*five, small]}
    orca = FakeOrca(store.root)
    receipt = run(OrcaChat(orca).send(CLAUDE, "compare", attachments=[*five, small]))
    assert receipt.ok, receipt.error
    sent = orca.sent_images()
    assert len(sent) == 6 and sent[-1] == small
    assert all(s != o and att.is_store_path(s) for s, o in zip(sent[:5], five))
    sizes = [Path(s).stat().st_size for s in sent]
    assert sum(sizes) <= 20 * MB and all(size <= 5 * MB for size in sizes)
    assert {p: sha(p) for p in before} == before


@can_shrink
def test_codex_reads_its_images_itself_so_nothing_is_shrunk(shots, store):
    original = store("big.png", shots["big"])
    orca = FakeOrca(store.root)
    assert run(OrcaChat(orca).send(CODEX, "hi", attachments=[original])).ok
    assert orca.sent_images() == [original] and orca.upload_count() == 0


def test_refusals_stay_where_shrinking_cant_help(store):
    """An empty file, a type Claude doesn't take, too many images, a file that isn't an image: Orca's words, as before,
    and no copy uploaded for nothing."""
    orca = FakeOrca(store.root)
    chat = OrcaChat(orca)
    empty = store("empty.png", b"")
    assert run(chat.send(CLAUDE, "hi", attachments=[empty])).error == att.COPY["attachmentEmpty"]
    svg = store("drawing.svg", b"<svg/>")
    big_svg = store("big.svg", b"<svg/>" + b" " * (6 * MB))
    for path in (svg, big_svg):
        assert run(chat.send(CLAUDE, "hi", attachments=[path])).error == (
            "Claude accepts only PNG, JPEG, GIF, and WebP images, so this message was not sent.")
    many = [store(f"p{i}.png", b"x") for i in range(21)]
    assert run(chat.send(CLAUDE, "hi", attachments=many)).error == (
        "Claude accepts at most 20 images in one message, so this message was not sent.")
    not_an_image = store("big.png", b"\0" * (5 * MB + 1))
    assert run(chat.send(CLAUDE, "hi", attachments=[not_an_image])).error == (
        "An image on this message is larger than 5 MB, so the message was not sent.")
    assert [m for m, _ in orca.calls if m in ("agentSession.send", "agentSessionAttachment.uploadStart")] == []


# ── the Claude Code bridge and ACP apps: the same screenshot ──────────────────────


@can_shrink
def test_the_claude_code_bridge_sends_a_copy_where_it_dropped_the_image(shots, tmp_path, monkeypatch):
    monkeypatch.syspath_prepend(str(Path(__file__).resolve().parents[1] / "connections" / "claude-code"))
    from bridge import ClaudeCodeHome
    from saint_elmo_kit.host import Host

    original = tmp_path / "shot.png"
    shutil.copyfile(shots["big"], original)
    under = tmp_path / "under.png"
    shutil.copyfile(shots["under"], under)
    before = sha(original)
    adapter = ClaudeCodeHome(Host(token="fixture", server_info={"name": "fixture", "version": "1"}),
                             "claude-code", tmp_path, None, "2.1.319")
    message = {"text": "look", "attachments": [
        {"uri": original.as_uri(), "label": "shot.png", "contentType": "image/png"},
        {"uri": under.as_uri(), "label": "under.png", "contentType": "image/png"},
    ]}
    payload = asyncio.run(adapter._prompt(message, "u-1"))
    assert payload["uuid"] == "u-1"
    text, copy, same = payload["message"]["content"]
    assert f"shot.png: {original} ({original.stat().st_size} bytes, image/png)" in text["text"]  # the note, as before
    data = base64.b64decode(copy["source"]["data"])
    assert len(data) <= 5 * MB and max(image_size(data)) == image_shrink.LONG_EDGE
    assert copy["source"]["media_type"] == ("image/png" if data[:4] == b"\x89PNG" else "image/jpeg")
    assert base64.b64decode(same["source"]["data"]) == under.read_bytes()  # within the limit: byte for byte
    assert sha(original) == before


@can_shrink
def test_acp_sends_a_copy_where_it_sent_a_link(shots, tmp_path):
    from fire_engine.acp_home import AcpHome

    original = tmp_path / "shot.png"
    shutil.copyfile(shots["big"], original)
    before = sha(original)
    message = {"text": "look", "attachments": [{"uri": original.as_uri(), "label": "shot.png"}]}
    text, image = asyncio.run(AcpHome.prompt_blocks(message, images=True))
    assert image["type"] == "image" and image["uri"] == original.as_uri()
    data = base64.b64decode(image["data"])
    assert len(data) <= 5 * MB and max(image_size(data)) == image_shrink.LONG_EDGE
    assert image["mimeType"] == ("image/png" if data[:4] == b"\x89PNG" else "image/jpeg")
    assert sha(original) == before
    # An app that takes no images still gets the link to the original.
    [_, link] = asyncio.run(AcpHome.prompt_blocks(message, images=False))
    assert link["type"] == "resource_link" and link["size"] == original.stat().st_size


def test_acp_keeps_small_image_bytes_and_leaves_empty_files_as_links(shots, tmp_path):
    from fire_engine.acp_home import AcpHome

    empty = tmp_path / "empty.png"
    empty.write_bytes(b"")
    message = {"attachments": [{"uri": path.as_uri()} for path in (shots["under"], empty)]}
    image, link = asyncio.run(AcpHome.prompt_blocks(message, images=True))
    assert image["type"] == "image" and base64.b64decode(image["data"]) == shots["under"].read_bytes()
    assert link["type"] == "resource_link" and link["size"] == 0


@pytest.mark.parametrize("conversion_works", [True, False])
@can_shrink
def test_claude_code_stays_under_the_message_total_even_if_conversion_fails(shots, tmp_path, monkeypatch,
                                                                         conversion_works):
    monkeypatch.syspath_prepend(str(Path(__file__).resolve().parents[1] / "connections" / "claude-code"))
    from bridge import ClaudeCodeHome
    from saint_elmo_kit.host import Host

    if not conversion_works:
        async def unavailable(*args, **kwargs):
            return None
        monkeypatch.setattr(image_shrink, "shrink", unavailable)
    adapter = ClaudeCodeHome(Host(token="fixture", server_info={"name": "fixture", "version": "1"}),
                             "claude-code", tmp_path, None, "2.1.319")
    message = {"text": "compare", "attachments": [
        {"uri": shots["under"].as_uri(), "label": f"shot-{i}.png"} for i in range(5)]}
    content = asyncio.run(adapter._prompt(message, "u-total"))["message"]["content"]
    images = [b for b in content if b["type"] == "image"]
    assert sum(len(base64.b64decode(b["source"]["data"])) for b in images) <= 20 * MB
    assert len(images) == (5 if conversion_works else 4)
    assert all(f"shot-{i}.png" in content[0]["text"] for i in range(5))
