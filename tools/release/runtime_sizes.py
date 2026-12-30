"""Measure what each speech environment downloads, per platform, from its pinned lock: engine/fire_engine/boxes/runtime_sizes.json.

Setup shows one total per voice choice (alpha's Light and Better), and an environment's packages are most of a first
download on a fresh machine. Each lock pins every file by sha256; this finds each pinned file's published size (PyPI's
JSON, or the extra index's own page and the file's Content-Length) and, per package, counts the file that platform
installs: its wheel for that platform, else a pure wheel, else the source. The result holds each lock's sha256, so a
test can tell when a lock changed and the sizes need measuring again.

    python3 tools/release/runtime_sizes.py            # measure every runtime cell in platform_data.json, write the file
    python3 tools/release/runtime_sizes.py --check    # exit 1 when a lock changed since the file was written

Reads public package indexes only. Stdlib only.
"""
from __future__ import annotations

import hashlib
import json
import re
import sys
import urllib.request
from html.parser import HTMLParser
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
ENGINE = ROOT / "engine/fire_engine"
DATA = ENGINE / "platform_data.json"
OUT = ENGINE / "boxes/runtime_sizes.json"
TAGS = {"mac-arm64": ("macosx", "arm64"), "win-x64": ("win_amd64",), "win-arm64": ("win_arm64",),
        "linux-x64": ("linux", "x86_64"), "linux-arm64": ("linux", "aarch64")}
#: An environment for another kind of chip than the build's ("chip" in its cell).
CHIP_TAGS = {("win-x64", "arm64"): ("win_arm64",), ("win-arm64", "x64"): ("win_amd64",)}
AGENT = {"User-Agent": "fire-runtime-sizes"}


def _get(url: str, accept: str | None = None) -> bytes:
    request = urllib.request.Request(url, headers={**AGENT, **({"Accept": accept} if accept else {})})
    with urllib.request.urlopen(request, timeout=60) as response:
        return response.read()


def _head_size(url: str) -> int:
    request = urllib.request.Request(url, method="HEAD", headers=AGENT)
    with urllib.request.urlopen(request, timeout=60) as response:
        return int(response.headers["Content-Length"])


def parse_lock(text: str) -> list[tuple[str, str, list[str]]]:
    """(name, version, sha256s) per pinned requirement of a uv lock (``name==version \\`` then ``--hash=`` lines)."""
    out = []
    for line in text.splitlines():
        if match := re.match(r"^([A-Za-z0-9_.\-]+)(?:\[[^\]]*\])?==([^\s;\\]+)", line):
            out.append((match[1].lower(), match[2], []))
        elif out and (match := re.search(r"--hash=sha256:([0-9a-f]{64})", line)):
            out[-1][2].append(match[1])
    return out


class _Links(HTMLParser):
    def __init__(self):
        super().__init__()
        self.links: list[str] = []

    def handle_starttag(self, tag, attrs):
        if tag == "a" and (href := dict(attrs).get("href")):
            self.links.append(href)


_cache: dict[str, list[dict]] = {}


def files_for(name: str, version: str, indexes: list[str]) -> list[dict]:
    """Every published file of name==version: {filename, sha256, size}."""
    key = f"{name}=={version}"
    if key in _cache:
        return _cache[key]
    files = []
    try:
        meta = json.loads(_get(f"https://pypi.org/pypi/{name}/{version}/json"))
        files = [{"filename": f["filename"], "sha256": f["digests"]["sha256"], "size": f["size"]} for f in meta["urls"]]
    except Exception:  # not on PyPI at this version: the lock's extra index has it
        pass
    for index in indexes:
        try:
            page = _get(f"{index.rstrip('/')}/{name.replace('_', '-')}/").decode()
        except Exception:
            continue
        parser = _Links()
        parser.feed(page)
        for href in parser.links:
            url, _, fragment = href.partition("#sha256=")
            filename = url.rsplit("/", 1)[-1].split("?")[0]
            if fragment and f"-{version}" in urllib.request.unquote(filename):
                files.append({"filename": urllib.request.unquote(filename), "sha256": fragment[:64],
                              "url": url if url.startswith("http") else f"{index.split('/whl')[0]}{url}"})
    _cache[key] = files
    return files


def pick(files: list[dict], platform: str, chip: str | None = None) -> dict | None:
    wheels = [f for f in files if f["filename"].endswith(".whl")]
    tags = CHIP_TAGS[platform, chip] if chip else TAGS[platform]
    native = [f for f in wheels if all(t in f["filename"] for t in tags)]
    pure = [f for f in wheels if f["filename"].endswith("-none-any.whl")]
    source = [f for f in files if not f["filename"].endswith(".whl")]
    for group in (native, pure, source):
        if group:
            return max(group, key=lambda f: f.get("size") or 0)
    return None


def measure(lock: Path, platform: str, indexes: list[str], chip: str | None = None) -> int:
    total = 0
    for name, version, hashes in parse_lock(lock.read_text(encoding="utf-8")):
        files = [f for f in files_for(name, version, indexes) if not hashes or f["sha256"] in hashes]
        chosen = pick(files, platform, chip)
        if chosen is None:
            raise SystemExit(f"{lock.relative_to(ROOT)}: no published file for {name}=={version} matches its hashes")
        if "size" not in chosen:
            chosen["size"] = _head_size(chosen["url"])
        total += chosen["size"]
    return total


#: The layers setup's first boxes bring into the window's own environment (boxes/libraries.py), measured as "layer:<name>".
#: Kokoro's is dev-only, and Voice ID's comes when someone records their voice.
LAYERS = ("turn",)


def cells():
    """(runtime, platform, lock, chip) for every environment platform_data.json pins, and those layers."""
    data = json.loads(DATA.read_text(encoding="utf-8"))
    for layer in LAYERS:
        for platform, cell in data["layers"][layer].items():
            if "lock" in cell:
                yield f"layer:{layer}", platform, (ENGINE / cell["lock"]).resolve(), None
    for runtime, by_platform in data["runtimes"].items():
        for platform, cell in by_platform.items():
            if "lock" in cell:
                yield runtime, platform, (ENGINE / cell["lock"]).resolve(), cell.get("chip")


def digest(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


INDEXES = ["https://download.pytorch.org/whl/cpu", "https://download.pytorch.org/whl/cu130",
           "https://download.pytorch.org/whl/cu128", "https://download.pytorch.org/whl/cu126"]


def main(argv: list[str]) -> int:
    old = json.loads(OUT.read_text(encoding="utf-8")) if OUT.exists() else {}
    if argv == ["--check"]:
        stale = [f"{r} {p}" for r, p, lock, _ in cells() if (old.get(r, {}).get(p) or {}).get("lockSha256") != digest(lock)]
        for item in stale:
            print(f"runtime_sizes.json is stale for {item}: run python3 tools/release/runtime_sizes.py", file=sys.stderr)
        return 1 if stale else 0
    out = {"about": "What each speech environment downloads per platform, in bytes: the sum of the files its lock pins "
                    "for that platform (tools/release/runtime_sizes.py measures it from the package indexes; lockSha256 "
                    "is the lock it measured). Setup adds it to a voice choice's total while the environment is missing."}
    for runtime, platform, lock, chip in cells():
        size = measure(lock, platform, INDEXES, chip)
        out.setdefault(runtime, {})[platform] = {"bytes": size, "lockSha256": digest(lock)}
        print(f"{runtime:11} {platform:12} {size / 1e9:6.2f} GB", file=sys.stderr)
    OUT.write_text(json.dumps(out, indent=1, sort_keys=True) + "\n", encoding="utf-8")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
