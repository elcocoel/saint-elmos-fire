"""Voice-box recipes: data, shipped with the engine (``recipes/<id>.json``), never fetched.

A recipe names its files, each pinned (a Hugging Face repo at a revision, or a URL at a commit) with its size and sha256,
the venv it runs on, the named steps that set it up (``steps.py``), the self-check that proves it (``checks.py``) and the
licences the first run shows. Orca's catalog shape (orca:src/main/speech/model-download-catalog.ts): a pinned URL, then
size and sha256 per file. A new box (say, a multilingual Parakeet) is one more JSON file.

A file's ``role``:
* none: it must be on this Mac for the box to be available;
* ``input``: only read by a step (Parakeet's ``.nemo``, which ``convert-parakeet`` turns into ``produces``);
* ``part``: downloads with the box, but the box is available without it; the engine uses it once it is here
  (Chatterbox's Portugal pack). An install from before it gets it alone on update (``parts.py``);
* ``seed``: a starting voice from before the voice packs (VoxCPM2's recipe still names them): never fetched, never
  required.

A box's **voice pack** (``recipes/voices/<id>.json``, ``voice_packs.py``: every voice made for a box ships
with it) is one archive (a pinned URL, its size and sha256) and the size and sha256 of every file in it. It sits
beside the recipe, out of its digest, so a pack that changes never asks a 24 GB model to be checked again.

A Hugging Face file may land in another repo's cache folder (``"as": {"repo", "rev"}``): mlx-audio's Kokoro reads its
voices from ``prince-canuma/Kokoro-82M`` (KokoroPipeline's REPO_ID), and the voices it runs on are mlx-community's.

Stdlib only.
"""

from __future__ import annotations

import hashlib
import json
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path
from urllib.parse import quote, urlparse

from fire_engine import editions, platform_data
from fire_engine.boxes.layout import Layout

HERE = Path(__file__).resolve().parent
RECIPES = HERE / "recipes"
VOICE_PACKS = RECIPES / "voices"
LOCKS = HERE / "locks"
SAMPLES = HERE / "samples"
#: Install order, and the ids the routes know. ``unified`` and ``whisper`` are the recogniser matrix's v1 ears
#:: recipes now, their stacks later. ``voxcpm2``, ``kitten`` and ``fish`` are the voice
#: engines beside Kokoro and Chatterbox (fire_engine/voice_engines.py).
ORDER = ("core", "kokoro", "parakeet", "chatterbox", "unified", "whisper", "voxcpm2", "kitten", "fish")


@dataclass(frozen=True)
class Recipe:
    id: str
    label: str
    kind: str  # "core" | "ears" | "voice"
    venv: str
    files: tuple[dict, ...]
    steps: tuple[str, ...]
    produces: tuple[dict, ...]
    pinned: bool
    check: dict
    licences: tuple[dict, ...]
    #: The sha256 of the recipe's own bytes: a receipt holds it, so a changed pin asks for an install again.
    digest: str
    #: Its voice pack (``recipes/voices/<id>.json``), or None; never part of ``digest``.
    voices: dict | None = None

    @property
    def bytes_total(self) -> int:
        return sum(f["size"] for f in self.files)

    def required(self, layout: Layout) -> list[tuple[Path, int]]:
        """What must be on this Mac, at its size, for the box to be available (Orca's ``validateModelFiles``)."""
        out = [(target(layout, f), f["size"]) for f in self.files if f.get("role") not in ("input", "seed", "part")]
        out += [(layout.models / p["dest"], p["size"]) for p in self.produces]
        return out


def from_dict(raw: dict, digest: str) -> Recipe:
    return Recipe(
        id=raw["id"], label=raw["label"], kind=raw["kind"], venv=raw["venv"], files=tuple(raw["files"]),
        steps=tuple(raw.get("steps", ())), produces=tuple(raw.get("produces", ())), pinned=bool(raw.get("pinned", True)),
        check=dict(raw.get("check") or {}), licences=tuple(raw.get("licences", ())), digest=digest,
    )


def parse(data: bytes) -> Recipe:
    return from_dict(json.loads(data), hashlib.sha256(data).hexdigest())


def voice_pack(box_id: str) -> dict | None:
    """A box's voice pack as shipped (``recipes/voices/<id>.json``), with its own sha256 as ``digest``; None for none."""
    if not editions.allows_box(box_id):
        return None
    path = VOICE_PACKS / f"{box_id}.json"
    try:
        data = path.read_bytes()
    except FileNotFoundError:
        return None
    return {**json.loads(data), "digest": hashlib.sha256(data).hexdigest()}


@lru_cache(maxsize=None)
def load(box_id: str, platform: str | None = None) -> Recipe:
    """The recipe a platform runs (this machine's by default): the file its ``platform_data.json`` cell names, the Mac's
    own or the desktop overlay. A platform with no cell for the box raises ``PlatformGap``, never another platform's."""
    from dataclasses import replace

    if box_id not in ORDER:
        raise KeyError(box_id)
    if not editions.allows_box(box_id):
        raise platform_data.PlatformGap(f"{box_id} is not in Fire's {editions.current()} edition")
    platform = platform or platform_data.here()
    recipe = parse(platform_data.resolve(platform_data.cell(("boxes", box_id), platform)["recipe"]).read_bytes())
    if platform_data.desktop(platform):
        digest = hashlib.sha256(f"{platform}:{recipe.digest}:{lock_digest(recipe.venv, platform)}".encode()).hexdigest()
        recipe = replace(recipe, digest=digest)
    return replace(recipe, voices=voice_pack(box_id))


def has(box_id: str, platform: str | None = None) -> bool:
    """Whether a platform has this box at all (this machine's by default): its ``platform_data.json`` cell holds a recipe,
    not just the reason it has none. A box a platform lacks is not offered, listed or planned there; it is never
    answered with another platform's recipe. The edition counts the same way (``editions.allows_box``): alpha has no
    dev-only box."""
    if box_id not in ORDER or not editions.allows_box(box_id):
        return False
    try:
        platform_data.cell(("boxes", box_id), platform or platform_data.here())
    except platform_data.PlatformGap:
        return False
    return True


def available(platform: str | None = None) -> tuple[str, ...]:
    """The boxes a platform has, in install order."""
    return tuple(box_id for box_id in ORDER if has(box_id, platform))


def all_recipes(platform: str | None = None) -> list[Recipe]:
    """The recipes of the boxes a platform has (``has``)."""
    return [load(box_id) if platform is None else load(box_id, platform) for box_id in available(platform)]


def lock_path(venv: str, platform: str | None = None) -> Path:
    """The lock an environment is built from on a platform: its ``platform_data.json`` cell's, or the CUDA one when the
    machine's NVIDIA driver is new enough for it (``desktop_gpu.profile``)."""
    platform = platform or platform_data.here()
    entry = platform_data.cell(("runtimes", venv), platform)
    if "cuda" in entry:
        from fire_engine.desktop_gpu import profile
        if profile(venv, platform)[0].endswith("-cuda"):
            if isinstance(entry["cuda"], dict):
                raise platform_data.PlatformGap(platform_data.reason(entry["cuda"]["reason"]))
            return platform_data.resolve(entry["cuda"])
    return platform_data.resolve(entry["lock"])


def lock_digest(venv: str, platform: str | None = None) -> str:
    return hashlib.sha256(lock_path(venv, platform).read_bytes()).hexdigest()


def repo_dir(layout: Layout, repo: str) -> Path:
    """huggingface_hub's folder for a model repo: ``models--<org>--<name>``."""
    return layout.hub / ("models--" + repo.replace("/", "--"))


def target(layout: Layout, f: dict) -> Path:
    """Where a recipe file lands: ``models/<dest>``, or the Hugging Face cache's ``snapshots/<rev>/<path>``."""
    if f.get("dest"):
        return layout.models / f["dest"]
    home = f.get("as") or f
    return repo_dir(layout, home["repo"]) / "snapshots" / home["rev"] / f["path"]


def url(f: dict) -> str:
    if f["source"] == "hf":
        return f"https://huggingface.co/{f['repo']}/resolve/{f['rev']}/{quote(f['path'])}?download=true"
    return f["url"]


def source(f: dict) -> str:
    """The file's home, in words for an error line."""
    if f["source"] == "hf":
        return f"huggingface.co/{f['repo']} @ {f['rev'][:10]}"
    parsed = urlparse(f["url"])
    host = "github.com" if parsed.netloc == "raw.githubusercontent.com" else parsed.netloc
    return f"{host}/" + "/".join(parsed.path.strip("/").split("/")[:2])


def name(f: dict) -> str:
    return f.get("dest") or f["path"]


def stage_key(f: dict) -> str:
    """A file's place in the staging folder: unique across a box's repos (Chatterbox's model and its tokenizer both have
    a ``config.json`` and a ``model.safetensors``)."""
    if f.get("dest"):
        return f["dest"]
    return f"hf/{f['repo'].replace('/', '--')}/{f['path']}"


def hf_refs(recipe: Recipe) -> dict[str, str]:
    """repo -> pinned revision, for the cache's ``refs/main`` of every Hugging Face file that lands in the cache."""
    out = {}
    for f in recipe.files:
        if f["source"] == "hf" and not f.get("dest"):
            home = f.get("as") or f
            out[home["repo"]] = home["rev"]
    return out


def gb(nbytes: int) -> str:
    if nbytes < 1_000_000_000:
        return f"{round(nbytes / 1_000_000)} MB"
    return f"{nbytes / 1_000_000_000:.1f}".rstrip("0").rstrip(".") + " GB"
