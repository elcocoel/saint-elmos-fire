"""Fakes for the voice-box tests: a scripted HTTPS server (an Orca-style ``openRequest``), a fake uv, a fake self-check,
and a tiny recipe served by them. Nothing here touches the network, the repo's venvs or engine/models."""

from __future__ import annotations

import hashlib
import json
import threading
from dataclasses import dataclass, field
from pathlib import Path

from fire_engine.boxes import recipes as rc
from fire_engine.boxes.layout import Layout


@dataclass
class Reply:
    status: int = 200
    body: bytes = b""
    headers: dict = field(default_factory=dict)
    #: Drop the connection after this many body bytes (a cut network).
    cut_after: int | None = None
    #: Block the read until this event is set (a stalled transfer).
    hold: threading.Event | None = None


class FakeResponse:
    def __init__(self, reply: Reply) -> None:
        self.status = reply.status
        self.headers = {k.lower(): v for k, v in reply.headers.items()}
        self._body = reply.body
        self._pos = 0
        self._reply = reply
        self.closed = False

    def read(self, n: int) -> bytes:
        if self._reply.hold is not None:
            self._reply.hold.wait(5)
            if self.closed:
                raise OSError("closed")
        if self.closed:
            raise OSError("closed")
        if self._reply.cut_after is not None and self._pos >= self._reply.cut_after:
            raise ConnectionResetError("connection reset by peer")
        end = len(self._body) if self._reply.cut_after is None else min(len(self._body), self._reply.cut_after)
        chunk = self._body[self._pos:min(end, self._pos + min(n, 4096))]
        self._pos += len(chunk)
        return chunk

    def close(self) -> None:
        self.closed = True
        if self._reply.hold is not None:
            self._reply.hold.set()  # a closed socket wakes its blocked read, as a real one does


class FakeServer:
    """Answers each URL from its own script of replies (the last one repeats), or serves a file's bytes honouring
    Range, like Hugging Face's CDN."""

    def __init__(self) -> None:
        self.scripts: dict[str, list[Reply]] = {}
        self.files: dict[str, bytes] = {}
        self.requests: list[tuple[str, dict]] = []
        self.lock = threading.Lock()

    def serve(self, url: str, data: bytes) -> None:
        self.files[url] = data

    def script(self, url: str, *replies: Reply) -> None:
        self.scripts[url] = list(replies)

    def __call__(self, url: str, headers: dict) -> FakeResponse:
        with self.lock:
            self.requests.append((url, dict(headers)))
            script = self.scripts.get(url)
            if script:
                reply = script.pop(0) if len(script) > 1 else script[0]
                return FakeResponse(reply)
        data = self.files.get(url)
        if data is None:
            return FakeResponse(Reply(404))
        start = int(headers["Range"].split("=")[1].rstrip("-")) if "Range" in headers else 0
        if start:
            if start >= len(data):
                return FakeResponse(Reply(416))
            body = data[start:]
            return FakeResponse(Reply(206, body, {"Content-Length": str(len(body)),
                                                  "Content-Range": f"bytes {start}-{len(data) - 1}/{len(data)}"}))
        return FakeResponse(Reply(200, data, {"Content-Length": str(len(data))}))

    def ranges(self, url: str) -> list[str | None]:
        return [h.get("Range") for u, h in self.requests if u == url]


def sha(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def layout(tmp: Path) -> Layout:
    venvs = {name: tmp / "venvs" / name for name in ("core", "kitten", "asr-latest")}
    venvs["convert"] = tmp / "models" / ".staging" / "convert-venv"
    return Layout(engine=tmp / "engine", models=tmp / "models", hub=tmp / "hf" / "hub", voices=tmp / "models" / "voices",
                  venvs=venvs, uv_home=tmp / "uv")


def make_venv(lay: Layout, name: str, *, ours: bool = False) -> None:
    python = lay.python(name)
    python.parent.mkdir(parents=True, exist_ok=True)
    python.write_text("#!/bin/sh\n")
    if ours:
        (lay.venvs[name] / ".fire-venv.json").write_text(json.dumps({"lock": rc.lock_digest(name)}))


def tiny_recipe(server: FakeServer, *, box_id: str = "kokoro", venv: str = "core", sizes=(3000, 5000),
                dest: bool = False, two_repos: bool = False) -> rc.Recipe:
    """A two-file box served by ``server``: Hugging Face files into the cache, or (``dest``) files into models/.
    ``two_repos``: each file from its own repo, under the same name (Chatterbox and its tokenizer)."""
    files = []
    for i, size in enumerate(sizes):
        data = bytes((i * 31 + j) % 251 for j in range(size))
        repo = f"test-org/tiny{i}" if two_repos else "test-org/tiny"
        path = "model.safetensors" if two_repos else f"weights/part{i}.bin"
        entry = {"source": "hf", "repo": repo, "rev": "a" * 40, "path": path,
                 "size": size, "sha256": sha(data)}
        if dest:
            entry["dest"] = f"tiny/part{i}.bin"
        files.append(entry)
        server.serve(rc.url(entry), data)
    raw = {"id": box_id, "label": "Tiny", "kind": "voice", "venv": venv, "files": files, "steps": [],
           "check": {"kind": "speak", "phrase": "Ready."}, "licences": []}
    return rc.from_dict(raw, sha(json.dumps(raw).encode()))
