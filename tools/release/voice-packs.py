#!/usr/bin/env python3
"""Stages the voices Fire ships, one clip of each Kitten voice, as one archive and its manifest.

    python3 -I tools/release/voice-packs.py --out <folder> --clips <folder>

``--clips`` holds a clip of each Kitten voice (engine/fire_engine/boxes/kitten_voices.json) in the languages Chatterbox
speaks, as ``<language>-<key>-base.wav``; they ship as ``<language>-<key>.wav``, their audio alone (``fmt``, ``fact``
and ``data`` chunks). The box's download reads the manifest (engine/fire_engine/boxes/voice_packs.py).

The archive is a plain tar, byte-for-byte the same for the same files (sorted, no owner, one mtime), named for its
sha256, and pinned to ``https://github.com/<repo>/releases/download/<tag>/<name>``. Writes the manifest into the engine,
the archive and ``assets.txt`` (name, bytes, sha256) into ``--out``, and ``upload.sh``, which this tool never runs:
uploading is the release owner's step. ``<tag>`` is the Fire release that carries the archive among its own files; later
versions keep fetching it there, so that release and its archive are never deleted or replaced. Stdlib only.
"""

from __future__ import annotations

import argparse
import hashlib
import io
import json
import os
import struct
import sys
import tarfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
MANIFESTS = ROOT / "engine/fire_engine/boxes/recipes/voices"
REPO = "elcocoel/fire-releases"
MTIME = 1_763_856_000  # one fixed time, so the same files make the same archive
#: The chunks a recording ships with: its format and its samples.
AUDIO_CHUNKS = (b"fmt ", b"fact", b"data")
#: Fire's own voices, and the languages of theirs that stay with Kitten (Chatterbox has no voice in them).
OUR_VOICES = ROOT / "engine/fire_engine/boxes/kitten_voices.json"
KITTEN_ONLY = ("da", "fi", "sw")
#: Chatterbox's pack: the Fire release that carries it, and the folder it fills.
CHATTERBOX = {"tag": "v0.2.74", "folder": "chatterbox-voices"}


def sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def audio_only(blob: bytes) -> bytes:
    """A RIFF/WAVE file with its audio chunks only (format, fact, samples), in their order; anything else as it is."""
    if len(blob) < 12 or blob[:4] != b"RIFF" or blob[8:12] != b"WAVE":
        return blob
    kept, i = [], 12
    while i + 8 <= len(blob):
        cid, size = blob[i:i + 4], struct.unpack("<I", blob[i + 4:i + 8])[0]
        chunk = blob[i:i + 8 + size + (size & 1)]
        if cid in AUDIO_CHUNKS:
            kept.append(chunk)
        i += 8 + size + (size & 1)
    body = b"WAVE" + b"".join(kept)
    return b"RIFF" + struct.pack("<I", len(body)) + body


def chatterbox(clips: Path) -> dict[str, bytes]:
    languages = json.loads(OUR_VOICES.read_text())["languages"]
    return {f"{lang}-{voice['key']}.wav": audio_only((clips / f"{lang}-{voice['key']}-base.wav").read_bytes())
            for lang, voices in languages.items() if lang not in KITTEN_ONLY for voice in voices}


def tar_of(files: dict[str, bytes]) -> bytes:
    buf = io.BytesIO()
    with tarfile.open(fileobj=buf, mode="w", format=tarfile.PAX_FORMAT) as tar:
        for name in sorted(files):
            info = tarfile.TarInfo(name)
            info.size, info.mtime, info.mode = len(files[name]), MTIME, 0o644
            info.uid = info.gid = 0
            info.uname = info.gname = ""
            tar.addfile(info, io.BytesIO(files[name]))
    return buf.getvalue()


def count_voices(files: dict[str, bytes]) -> int:
    return sum(1 for name in files if name.endswith(".wav"))


def pack(box: str, files: dict[str, bytes], *, tag: str, folder: str, aside: str | None = None,
         repo: str = REPO) -> dict:
    """The pack, made and not written: its archive (``name``, ``blob``) and its ``manifest``."""
    blob = tar_of(files)
    digest = sha256(blob)
    name = f"{box}-voices-{digest[:12]}.tar"
    manifest = (json.dumps({
        "about": f"{box}'s voices, shipped with its download (engine/fire_engine/boxes/voice_packs.py). Made by "
                 "tools/release/voice-packs.py; do not edit by hand.",
        "box": box,
        "folder": folder,
        **({"aside": aside} if aside else {}),  # none: it moves nothing in the user's folder
        "voices": count_voices(files),
        "archive": {"url": f"https://github.com/{repo}/releases/download/{tag}/{name}",
                    "size": len(blob), "sha256": digest},
        "files": [{"path": path, "size": len(files[path]), "sha256": sha256(files[path])} for path in sorted(files)],
    }, indent=1, ensure_ascii=False) + "\n").encode()
    return {"box": box, "files": files, "tag": tag, "repo": repo, "name": name, "blob": blob, "manifest": manifest}


def write(made: dict, out: Path, manifests: Path) -> None:
    box, files, tag, repo, name, blob = (made[key] for key in ("box", "files", "tag", "repo", "name", "blob"))
    voices = count_voices(files)
    out.mkdir(parents=True, exist_ok=True)
    manifests.mkdir(parents=True, exist_ok=True)
    (out / name).write_bytes(blob)
    (manifests / f"{box}.json").write_bytes(made["manifest"])
    print(f"{box}: {voices} voices, {len(files)} files, {len(blob)} bytes -> {name}")
    (out / "assets.txt").write_text(f"{name}\t{len(blob)}\t{sha256(blob)}\t{box}\t{voices} voices\t{len(files)} files\n")
    (out / "upload.sh").write_text(
        f"#!/bin/sh\n# Not run by the tool: the release owner uploads. {tag} carries the archive among its own files: put it in\n"
        "# that release's upload/ before it is published, or run this to add it to the release that is there. It makes no\n"
        "# release, and gh refuses a name the release already has: a published archive is never replaced.\nset -eu\n"
        f"gh release upload {tag} --repo {repo} \"{out / name}\"\n")
    os.chmod(out / "upload.sh", 0o755)


def arguments() -> argparse.ArgumentParser:
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", type=Path, required=True)
    ap.add_argument("--clips", type=Path, help="the folder with Chatterbox's clips")
    ap.add_argument("--repo", default=REPO)
    ap.add_argument("--manifests", type=Path, default=MANIFESTS)
    return ap


def main(argv: list[str] | None = None) -> int:
    ap = arguments()
    ap.description = __doc__.split("\n")[0]
    args = ap.parse_args(argv)
    if args.clips is None:
        ap.error("--clips names the folder with Chatterbox's clips")
    write(pack("chatterbox", chatterbox(args.clips), **CHATTERBOX, repo=args.repo), args.out, args.manifests)
    return 0


if __name__ == "__main__":
    sys.exit(main())
