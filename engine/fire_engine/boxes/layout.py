"""Where a voice box's pieces live: exactly where the engine itself reads them, so there is one source of truth.

* models: the engine's ``engine/models`` (``voice`` and the workers resolve it from their own files);
* the Hugging Face cache: huggingface_hub's own rule (``HF_HUB_CACHE``, else ``$HF_HOME/hub``, else
  ``~/.cache/huggingface/hub``), which the lifted loaders read offline;
* the venvs: the ones the stacks start (``.venv``,
  ``FIRE_ASR_LATEST_PYTHON`` or ``.venv-asr-latest``, ``FIRE_KITTEN_PYTHON`` or ``.venv-kitten``);
* the Chatterbox voices: ``FIRE_CHATTERBOX_VOICES`` or ``models/chatterbox-voices``; VoxCPM2's voice library,
  ``FIRE_VOICE_LIBRARY`` or ``models/voice-library``; Fish's voices, ``FIRE_FISH_VOICES`` or
  ``models/fish-voices`` (``fire_engine/voice_engines.py`` reads them by the same rule; the voice packs land there).

In the app, the runtime folder links ``engine/models``, the venvs and ``HF_HOME`` into
``~/Library/Application Support/Fire/``, as the live-export recipe does, so this file needs no
setting of its own. Stdlib only: it runs before any venv exists.
"""

from __future__ import annotations

from fire_engine.desktop_platform import interpreter

import os
from dataclasses import dataclass, field
from pathlib import Path

ENGINE = Path(__file__).resolve().parents[2]  # engine/
ROOT = ENGINE.parent  # the repo (or export, or runtime) root: the venvs live here

#: The venvs a recipe can name. ``convert`` is the throwaway one ``convert-parakeet`` builds and deletes; ``kitten`` is
#: KittenTTS 2 mini's (ONNX on the CPU); ``listener-arm64`` the listener's on Windows on ARM (own_chip.py).
VENVS = ("core", "asr-latest", "listener-arm64", "convert", "kitten")
PYTHON_VERSION = "3.12.13"


def hf_hub_cache(env: dict | None = None) -> Path:
    """huggingface_hub's cache folder, by its own rule (constants.py), without importing it."""
    env = os.environ if env is None else env
    if env.get("HF_HUB_CACHE", "").strip():
        return Path(env["HF_HUB_CACHE"]).expanduser()
    if env.get("HF_HOME", "").strip():
        return Path(env["HF_HOME"]).expanduser() / "hub"
    xdg = env.get("XDG_CACHE_HOME", "").strip()
    return (Path(xdg).expanduser() if xdg else Path.home() / ".cache") / "huggingface" / "hub"


def _venv_of(python: str | None, default: Path) -> Path:
    """A venv folder from its interpreter's path (``<venv>/bin/python``)."""
    return Path(python).expanduser().parent.parent if python and python.strip() else default


@dataclass
class Layout:
    engine: Path
    models: Path
    hub: Path
    voices: Path
    venvs: dict[str, Path]
    #: uv's own cache and Pythons, so the user's uv is never touched.
    uv_home: Path
    staging: Path = field(default=None)  # type: ignore[assignment]
    voice_library: Path = field(default=None)  # type: ignore[assignment]
    fish_voices: Path = field(default=None)  # type: ignore[assignment]
    #: The libraries each box brings into the window's venv (``libraries.NEEDS`` for the engine's own layout).
    needs: dict = field(default_factory=dict)
    #: The installed app's own folder for what it downloads (``<FIRE_DIR>/rt``); None in a checkout, whose models and
    #: Hugging Face cache are the user's as well.
    own: Path | None = None

    def __post_init__(self) -> None:
        if self.staging is None:
            self.staging = self.models / ".staging"
        if self.voice_library is None:
            self.voice_library = self.models / "voice-library"
        if self.fish_voices is None:
            self.fish_voices = self.models / "fish-voices"

    def owns(self, path: Path) -> bool:
        """Whether ``path`` is in Fire's own folder, where only Fire puts files: a damaged one there is Fire's to replace.
        A folder linked in from elsewhere isn't."""
        return self.own is not None and path.parent.resolve().is_relative_to(self.own.resolve())

    def voice_folder(self, name: str) -> Path:
        """Where a voice pack's folder is read from (``chatterbox-voices``, ``voice-library``, ``fish-voices``)."""
        return {"chatterbox-voices": self.voices, "voice-library": self.voice_library,
                "fish-voices": self.fish_voices}.get(name) or self.models / name

    @property
    def receipts(self) -> Path:
        return self.models / "voice-boxes"

    def python(self, venv: str) -> Path:
        return interpreter(self.venvs[venv])

    @classmethod
    def for_engine(cls, env: dict | None = None, *, engine: Path = ENGINE) -> "Layout":
        env = os.environ if env is None else env
        root = Path(env.get("FIRE_RUNTIME") or engine.parent)
        models = Path(env.get("FIRE_MODELS") or engine / "models")
        voices = env.get("FIRE_CHATTERBOX_VOICES", "").strip()
        library = env.get("FIRE_VOICE_LIBRARY", "").strip()
        fish = env.get("FIRE_FISH_VOICES", "").strip()
        uv_home = env.get("FIRE_UV_HOME", "").strip()
        from fire_engine.boxes.libraries import NEEDS

        return cls(
            engine=engine,
            models=models,
            hub=hf_hub_cache(env),
            voices=Path(voices).expanduser() if voices else models / "chatterbox-voices",
            venvs={
                "core": root / ".venv",
                "chatterbox": root / ".venv-chatterbox",
                "voxcpm2": root / ".venv-voxcpm2",
                "asr-latest": _venv_of(env.get("FIRE_ASR_LATEST_PYTHON"), root / ".venv-asr-latest"),
                "listener-arm64": root / ".venv-listener-arm64",
                "convert": models / ".staging" / "convert-venv",
                "kitten": _venv_of(env.get("FIRE_KITTEN_PYTHON"), root / ".venv-kitten"),
            },
            uv_home=Path(uv_home).expanduser() if uv_home else Path.home() / "Library" / "Caches" / "Fire" / "uv",
            voice_library=Path(library).expanduser() if library else models / "voice-library",
            fish_voices=Path(fish).expanduser() if fish else models / "fish-voices",
            needs=dict(NEEDS),
            own=Path(env["FIRE_DIR"]).expanduser() / "rt" if env.get("FIRE_DIR", "").strip() else None,
        )

    def check_env(self, env: dict | None = None) -> dict:
        """The environment a self-check runs in: offline, on exactly these paths."""
        env = dict(os.environ if env is None else env)
        env.update({
            "HF_HUB_OFFLINE": "1",
            "TRANSFORMERS_OFFLINE": "1",
            "HF_HUB_CACHE": str(self.hub),
            "FIRE_ASR_LATEST_PYTHON": str(self.python("asr-latest")),
            "FIRE_KITTEN_PYTHON": str(self.python("kitten")),
            "FIRE_CHATTERBOX_VOICES": str(self.voices),
            "FIRE_VOICE_LIBRARY": str(self.voice_library),
            "FIRE_FISH_VOICES": str(self.fish_voices),
        })
        return env
