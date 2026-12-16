"""Fetch the same verified uv executable as the platform bootstrap."""
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[3] / "engine"))
from fire_engine.desktop_uv import fetch

if __name__ == "__main__":
    print(fetch(*sys.argv[1:]))
