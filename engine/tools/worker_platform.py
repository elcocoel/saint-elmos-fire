"""The platform layer for the voice workers, which run in their own Pythons: it reaches the engine's
(fire_engine/desktop_platform.py) beside them, so a worker never asks which system this is itself."""
from pathlib import Path
import sys

_ENGINE = str(Path(__file__).resolve().parents[1])
if _ENGINE not in sys.path:
    sys.path.append(_ENGINE)  # after the worker's own folders: nothing of the engine shadows them

from fire_engine.desktop_platform import ansi_native_paths, mlx_runtimes  # noqa: E402

__all__ = ["ansi_native_paths", "mlx_runtimes"]
