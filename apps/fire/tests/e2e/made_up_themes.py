"""Forty made-up themes in five groups, for the theme picker's tests and pictures (nothing here ships):

    python made_up_themes.py <folder>
"""

from __future__ import annotations

import colorsys
import json
import sys
from pathlib import Path

GROUPS = {"Morning": 0.10, "Forest": 0.33, "Harbour": 0.55, "Evening": 0.75, "Market": 0.95}
WORDS = ("Dawn", "Linen", "Copper Kettle", "Lantern", "Orchard", "Slate", "Paper Boat", "Ember Field")


def _hex(hue: float, light: float, full: float) -> str:
    return "#" + "".join(f"{round(c * 255):02x}" for c in colorsys.hls_to_rgb(hue % 1, light, full))


def themes() -> list[dict]:
    out = []
    for group, hue in GROUPS.items():
        for index, word in enumerate(WORDS):
            at = hue + index * 0.02
            accent = at + 0.5 * (index % 2)
            out.append({"name": f"{group} {word}", "group": group, "base": "pitch", "from": "made up for a test", "modes": {
                "dark": {"core": {"background": _hex(at, 0.06, 0.4), "surfaceCard": _hex(at, 0.10, 0.4), "surfaceElevated": _hex(at, 0.16, 0.4),
                                  "accent": _hex(accent, 0.60, 0.7), "accentText": _hex(accent, 0.75, 0.7), "accentForeground": "#0a0a0a", "textPrimary": _hex(at, 0.94, 0.4)}},
                "light": {"core": {"background": _hex(at, 0.90, 0.5), "surfaceCard": _hex(at, 0.95, 0.5), "surfaceElevated": _hex(at, 0.98, 0.5),
                                   "accent": _hex(accent, 0.36, 0.7), "accentText": _hex(accent, 0.28, 0.7), "accentForeground": "#ffffff", "textPrimary": _hex(at, 0.10, 0.4)}}}})
    return out


def write(folder: Path) -> Path:
    folder.mkdir(parents=True, exist_ok=True)
    for theme in themes():
        (folder / f"{theme['name'].lower().replace(' ', '-')}.json").write_text(json.dumps(theme, indent=1) + "\n")
    return folder


if __name__ == "__main__":
    print(write(Path(sys.argv[1])))
