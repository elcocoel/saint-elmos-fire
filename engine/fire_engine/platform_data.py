"""What differs between the platforms, as data (``platform_data.json``): voice recipes, environments and their locks,
later libraries, installers. Every item has a cell for every platform in ``desktop_platform.PLATFORM_KEYS``: its data, or
``{"reason": code}``, the one line of why there is none (``reasons``). ``tools/release/check_platform_data.py`` holds the
file to that. Feature code asks here for its own platform's cell and never checks the system itself; a cell that says
there is none raises ``PlatformGap`` with the reason's words instead of falling back to another platform's.

Stdlib only.
"""
from __future__ import annotations

import json
from functools import lru_cache
from pathlib import Path

from fire_engine.desktop_platform import (PLATFORM_KEYS, UnsupportedPlatform, for_system, machine_key, node_platform,
                                          platform_key)

HERE = Path(__file__).resolve().parent
DATA = HERE / "platform_data.json"


class PlatformGap(RuntimeError):
    """This item has no entry on this platform; the message is the reason, in words."""


@lru_cache(maxsize=1)
def data() -> dict:
    return json.loads(DATA.read_text(encoding="utf-8"))


def here() -> str:
    """This machine's platform. A source run on an Intel Mac, which Fire has no build for, reads the Mac's data as it
    always did; any other chip Fire doesn't build for raises UnsupportedPlatform."""
    try:
        return platform_key()
    except UnsupportedPlatform:
        key = for_system(mac="mac-arm64", windows=None, linux=None)
        if key is None:
            raise
        return key


def reason(code: str) -> str:
    """A reason's words; its kind and sources are for the release check."""
    return data()["reasons"][code]["text"]


def cell(path: tuple[str, ...], platform: str | None = None) -> dict:
    """``data[path...][platform]``: ``("boxes", "kokoro")``, ``("runtimes", "core")``, ``("layers", "turn")``,
    ``("installers", "apps", "orca", "platforms")``. PlatformGap when the platform has none."""
    node = data()
    for part in path:
        node = node[part]
    key = platform or here()
    entry = node[key]
    if set(entry) == {"reason"}:
        raise PlatformGap(reason(entry["reason"]))
    return entry


def resolve(relative: str) -> Path:
    """A path in the data, as the engine folder (``fire_engine``) holds it."""
    return (HERE / relative).resolve()


def desktop(platform: str | None = None) -> bool:
    """Whether the platform is a desktop build (Windows, Linux): its recipes are the overlays, and a recipe's digest
    holds its lock, so a changed lock asks for an install again."""
    return data()["platforms"][platform or here()]["desktop"]


def python(version: str, platform: str | None = None) -> str:
    """What uv is asked for to get the platform's own Python: its ``version``, or its whole name where the version alone would
    bring one for another kind of processor (``platforms``)."""
    return data()["platforms"][platform or here()].get("python", version)


def capture(platform: str | None = None) -> dict:
    """What the page asks the browser's audio processing for when it opens the mic (``capture``): echo cancellation,
    noise suppression and auto gain, each true or false. Empty where the platform's cell is a reason, or on a machine
    Fire has no build for: the served defaults then stand."""
    try:
        return dict(cell(("capture",), platform))
    except (PlatformGap, UnsupportedPlatform):
        return {}


def terminal_paste(system: str | None = None) -> dict:
    """How a message goes into an agent's terminal (``terminalPaste``) on ``system``, as Node names it: where Orca runs,
    which can be another machine than this one. A system Fire has no build for, or none given, reads this machine's."""
    named = (machine_key(name, chip) for name in (system, node_platform()) if name for chip in ("arm64", "x86_64"))
    return cell(("terminalPaste",), next((key for key in named if key in PLATFORM_KEYS), None))


def orca_host_switch(platform: str | None = None) -> str | None:
    """None where Fire keeps Orca's headless server on the user's profile and hands it to Orca's app when Fire opens the
    app (``orcaHost``); elsewhere the reason, in words: Fire then only opens Orca's app."""
    try:
        cell(("orcaHost",), platform)
    except PlatformGap as gap:
        return str(gap)
    return None
