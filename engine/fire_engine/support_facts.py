"""What a report the person chooses to send may hold: a list of allowed facts (``ALLOWED``), each with the check its value
must pass, and the one place that reads them. Read when the person opens the report or an agent asks, never before.

``checked`` lets through only what the list names. Nothing here is a copy of a log or of an error's message: no words spoken
or written, titles, names of people, folders or files, addresses, names of computers, serial numbers or keys. A fact that
can't be read, or whose value fails its check, is "unknown"."""
from __future__ import annotations

import asyncio
import getpass
import hashlib
import json
import logging
import os
import re
import shutil
import time
from datetime import datetime, timezone
from pathlib import Path

from fire_engine import acp_agents, computer_facts, desktop_platform, speech_numbers, trouble
from fire_engine.orca_home import ROW as ORCA

logger = logging.getLogger(__name__)

UNKNOWN = "unknown"
ENGINE = Path(__file__).resolve().parents[1]
_BEGAN = time.time()
#: How long the one app that is asked anything (Orca) may take.
ASK_S = 5.0


# ── the checks: each gives the value to send, or None ───────────────────────────────


def number(most: float):
    def check(value):
        ok = isinstance(value, (int, float)) and not isinstance(value, bool) and 0 <= value <= most
        return round(value, 2) if ok else None
    return check


def one_of(*words: str):
    return lambda value: value if value in words else None


def yes_no(value):
    return value if isinstance(value, bool) else None


def version(value):
    """The number a version begins with and a known word after it: "0.145.0-alpha.3". What else it says is left out, and
    four numbers are an address, not a version."""
    found = re.match(r"v?(\d{1,10}(?:\.\d{1,10}){0,2}(?:[-+.]?(?:alpha|beta|rc|dev|preview|nightly|canary|b|a)[.-]?\d{0,8}|-\d{1,4})?)(?![\w.])"
                     r"|v?(\d{1,10}(?:\.\d{1,10}){1,2})(?!\.?\d)", value) if isinstance(value, str) else None
    return (found[1] or found[2]) if found else None


def digest(value):
    return value if isinstance(value, str) and re.fullmatch(r"[0-9a-f]{7,64}", value) else None


def moment(value):
    return value if isinstance(value, str) and re.fullmatch(r"\d{4}-\d\d-\d\dT\d\d:\d\dZ", value) else None


def hardware(value):
    """A maker's own name for a part: short, no path, address, mail or key in it, and not the name of this account."""
    if not isinstance(value, str) or not 0 < len(value) <= 90 or not value.isprintable():
        return None
    if re.search(r"[\\/]|\S@\S|\d{1,3}(?:\.\d{1,3}){3}|[\w+=-]{20,}|(?:[0-9a-f]{2}:){3}", value, re.IGNORECASE):
        return None
    words = {word.lower() for word in re.findall(r"\w+", value)}
    return None if any(name.lower() in words for name in _account_names()) else value


def _account_names() -> set[str]:
    names = {Path.home().name}
    try:
        names.add(getpass.getuser())
    except (OSError, KeyError, ImportError):
        pass
    return {name for name in names if len(name) > 2}


def desktop_name(value):
    known = {"gnome": "GNOME", "kde": "KDE", "xfce": "Xfce", "x-cinnamon": "Cinnamon", "cinnamon": "Cinnamon", "mate": "MATE",
             "lxqt": "LXQt", "lxde": "LXDE", "budgie": "Budgie", "pantheon": "Pantheon", "cosmic": "COSMIC", "unity": "Unity",
             "deepin": "Deepin", "hyprland": "Hyprland", "sway": "Sway", "niri": "niri", "i3": "i3"}
    parts = value.lower().split(":") if isinstance(value, str) else []
    return next((known[part] for part in reversed(parts) if part in known), "another desktop" if parts else None)


def app_name(value):
    return value if value in app_names().values() else ANOTHER_APP if value else None


def fault(value):
    from fire_engine.homes import said
    return value if value in {one.partition(". ")[0] for one in said.SHORT.values()} else None


def error_type(value):
    return value if value in ("warning", "error", trouble.OTHER, trouble.CRASH) or trouble.is_error(value) else None


def place(value):
    return value if trouble.is_place(value) else None


def model(value):
    return value if value in _models().values() else None


def voice(value):
    return value if value == OWN_VOICE or value in _shipped_voices() else None


def library(value):
    fixed = {name for row in (*_LIBRARIES.values(), *_DESKTOP_LIBRARIES.values()) for name in row[:1]}
    return value if value in fixed or isinstance(value, str) and re.fullmatch(r"(?:lib)?parakeet[a-z0-9_.-]{0,24}\.(?:dll|so)", value) else None


ANOTHER_APP = "another app"
OWN_VOICE = "own recording"
_LISTENERS = one_of("unified", "parakeet", "whisper")
_ENGINES = one_of("kokoro", "kitten", "chatterbox", "voxcpm2", "fish")
_PART = one_of("processor", "graphics")

#: The report's own version, for the inbox that reads it.
FORMAT = 2

#: Every fact a report may hold. A dictionary is a group, a list holds many of the same, "[]" of a check many values.
#: A new fact begins here; test_support_facts.py fails for one that is read but not listed.
ALLOWED: dict = {
    "format": one_of(FORMAT), "createdAt": moment,
    "computer": {
        "maker": hardware, "model": hardware, "processor": hardware,
        "architecture": one_of("arm64", "aarch64", "x86_64", "amd64"),
        "cores": number(4096), "fastCores": number(4096), "lowPowerCores": number(4096), "threads": number(8192),
        "instructions": [one_of(*computer_facts.INSTRUCTIONS)],
        "busyPercent": number(100), "memoryGb": number(65536), "memoryFreeGb": number(65536), "graphics": [hardware],
        "system": hardware, "systemVersion": version, "kernel": version, "desktop": desktop_name,
        "windowSystem": one_of("wayland", "x11"),
    },
    "fire": {
        "version": version, "build": digest, "desktopApp": version,
        "installed": one_of("app", "nsis", "appimage", "deb", "rpm", "checkout"),
        "lastUpdate": one_of("worked", "went back", "not yet confirmed", "none yet"), "lastUpdateAt": moment,
        "freeDiskGb": number(10**7), "runningHours": number(10**6),
    },
    "speech": {
        "listener": _LISTENERS, "listenerModel": model, "listenerLibrary": library, "listenerLibraryVersion": version,
        "listenerLibraryDigest": digest, "listenerRunsOn": _PART, "listenerThreads": number(1024),
        "voiceEngine": _ENGINES, "voice": voice, "voiceModel": model, "voiceLibrary": library,
        "voiceLibraryVersion": version, "voiceRunsOn": _PART,
        "lastHeard": [{"soundSeconds": number(86400), "waitedSeconds": number(86400), "wordsSeconds": number(86400),
                       "answerSeconds": number(86400)}],
        "lastSpokenSeconds": [number(86400)],
    },
    "apps": [{"name": app_name, "version": version,
              "state": one_of("connected", "not connected", "starting", "reconnecting", "unreachable", "available"),
              "chats": number(10**6), "lastListSeconds": number(86400), "lastListFault": error_type, "lastFault": fault, "lastFaultType": error_type, "lastFaultAt": moment}],
    "trouble": [{"lastAt": moment, "place": place, "error": error_type, "count": number(10**9)}],
}
MOST = 40


def checked(raw, allowed=None):
    """``raw`` with only what the list allows, in the list's order. A fact that was read as None, or fails its check, is
    "unknown"; one that isn't there (a desktop on a Mac) stays away."""
    allowed = ALLOWED if allowed is None else allowed
    if isinstance(allowed, dict):
        return {name: checked(raw[name], check) for name, check in allowed.items() if name in raw} if isinstance(raw, dict) else UNKNOWN
    if isinstance(allowed, list):
        return [checked(one, allowed[0]) for one in raw[:MOST]] if isinstance(raw, (list, tuple)) else UNKNOWN
    try:
        value = None if raw is None else allowed(raw)
    except Exception:  # noqa: BLE001 - a value the check can't read is no fact
        value = None
    return UNKNOWN if value is None else value


# ── Fire ────────────────────────────────────────────────────────────────────────────


def _minute(stamp: float) -> str:
    return datetime.fromtimestamp(stamp, timezone.utc).strftime("%Y-%m-%dT%H:%MZ")


def _json(path: Path) -> dict:
    try:
        read = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    return read if isinstance(read, dict) else {}


def last_update(payloads: Path) -> dict:
    """What the desktop app's own record says of its last update: the Mac's links, or the other apps' ``versions.json``."""
    kept = _json(payloads / "versions.json")
    if kept:
        current, good, before = kept.get("current"), kept.get("good"), kept.get("previous")
        mark = (kept.get("sequences") or {}).get(current)
        back = bool(kept.get("blame")) or isinstance(mark, int) and mark < (kept.get("sequence") or 0)
        changed = payloads / str(current)
    else:
        def link(name: str) -> str | None:
            try:
                return os.readlink(payloads / name)
            except OSError:
                return None
        current, good, before = link("current"), link("last-good"), link("previous")
        changed = payloads / "current"
        try:  # the version left behind is written down as the link goes back
            back = abs((payloads / "rejected").stat().st_mtime - changed.lstat().st_mtime) < 120
        except OSError:
            back = False
    if not current:
        return {"lastUpdate": None, "lastUpdateAt": None}
    if not back and not before and good in (None, current):
        return {"lastUpdate": "none yet"}
    try:
        at = _minute(changed.lstat().st_mtime)
    except OSError:
        at = None
    return {"lastUpdate": "went back" if back else "worked" if good == current else "not yet confirmed", "lastUpdateAt": at}


def fire(root: Path, env=os.environ) -> dict:
    build = env.get("FIRE_PAYLOAD_VERSION", "").strip()
    out = {"version": _json(ENGINE.parent / "web" / "release.json").get("release"), "build": build or None,
           "desktopApp": env.get("FIRE_SHELL_VERSION"),
           "installed": desktop_platform.app_format(env.get("FIRE_UV"), env) or desktop_platform.for_system(
               mac="app", windows=None, linux=None) if build else "checkout",
           "runningHours": (time.time() - _BEGAN) / 3600}
    out.update(last_update(root / "payload") if build else {"lastUpdate": None, "lastUpdateAt": None})
    try:
        out["freeDiskGb"] = shutil.disk_usage(root).free / 1024**3
    except OSError:
        out["freeDiskGb"] = None
    return out


# ── speech ──────────────────────────────────────────────────────────────────────────

#: What each voice box runs on: its library, the environment that has it, and the part of the machine that does the work.
#: On the Mac, then on Windows and Linux ("cuda": the graphics chip when the environment made for it is in use).
_LIBRARIES = {
    "unified": ("mlx-audio", "asr-latest", "graphics"), "parakeet": ("mlx-audio", "asr-latest", "graphics"),
    "whisper": ("mlx-audio", "asr-latest", "graphics"), "kokoro": ("mlx-audio", "core", "graphics"),
    "kitten": ("onnxruntime", "kitten", "processor"), "chatterbox": ("mlx-audio", "asr-latest", "graphics"),
    "voxcpm2": ("mlx-audio", "asr-latest", "graphics"), "fish": ("mlx-audio", "asr-latest", "graphics")}
_DESKTOP_LIBRARIES = {
    "unified": ("parakeet", None, "processor"), "parakeet": ("sherpa-onnx", "asr-latest", "processor"),
    "whisper": ("faster-whisper", "asr-latest", "processor"), "kokoro": ("kokoro-onnx", "core", "processor"),
    "kitten": ("onnxruntime", "kitten", "processor"), "chatterbox": ("chatterbox-tts", "chatterbox", "cuda"),
    "voxcpm2": ("voxcpm", "voxcpm2", "cuda"), "fish": ("nemo-speech", None, None)}


def _models() -> dict[str, str]:
    """box -> the model it speaks or hears with, as its recipe pins it: "kitten-tts-2-mini 8e89ae2a"."""
    from fire_engine.boxes import recipes
    out = {}
    for recipe in recipes.all_recipes():
        if first := next((one for one in recipe.files if one.get("repo")), None):
            out[recipe.id] = f"{first['repo'].rpartition('/')[2]} {str(first.get('rev') or '')[:8]}".strip()
    return out


def _shipped_voices() -> set[str]:
    from fire_engine import chatterbox, voice_engines
    from fire_engine.kokoro_roster import SHIPPED
    ours = {f"{chatterbox.PREFIX}{name}" for name in chatterbox.our_voices()}
    return {*SHIPPED, *(one for one in ours if not chatterbox.is_own(one)),
            *(one["id"] for one in voice_engines.ENGINES["kitten"].voices())}


def _installed_version(package: str, environment: str) -> str | None:
    from fire_engine.boxes.layout import Layout
    folder = Layout.for_engine().venvs[environment]
    names = (package, package.replace("-", "_"))
    for packages in (*folder.glob("lib/python*/site-packages"), folder / "Lib" / "site-packages"):
        for name in names:
            if found := next(iter(packages.glob(f"{name}-*.dist-info")), None):
                return found.name.removesuffix(".dist-info").rpartition("-")[2]
    return None


def _runs(box: str | None, who: str) -> dict:
    """Which library a box's work goes through and what runs it."""
    out = dict.fromkeys((f"{who}Library", f"{who}LibraryVersion", f"{who}RunsOn"))
    mac = desktop_platform.mlx_runtimes()
    name, environment, part = (_LIBRARIES if mac else _DESKTOP_LIBRARIES).get(box or "", (None, None, None))
    if name is None:
        return out
    if part == "cuda":
        from fire_engine import desktop_gpu, platform_data
        part = "graphics" if desktop_gpu.profile(environment, platform_data.here())[1] != "cpu" else "processor"
    out[f"{who}RunsOn"] = part
    if name == "parakeet":
        path = desktop_platform.native_library(name)
        out[f"{who}Library"] = path.name
        del out[f"{who}LibraryVersion"]  # it carries none: its own bytes say which it is
        out[f"{who}LibraryDigest"] = hashlib.sha256(path.read_bytes()).hexdigest()[:12] if path.is_file() else None
    else:
        out.update({f"{who}Library": name, f"{who}LibraryVersion": _installed_version(name, environment) if environment else None})
    return out


def speech(state_root: Path) -> dict:
    from fire_engine import voice_boxes, voice_engines
    ears, engine = voice_boxes.current(speech_numbers.pipeline)
    models = _models()
    out = {"listener": ears, "listenerModel": models.get(ears), **_runs(ears, "listener"),
           "voiceEngine": engine, "voice": None, "voiceModel": models.get(engine), **_runs(engine, "voice"),
           "lastHeard": [{"soundSeconds": one.sound_s, "waitedSeconds": one.waited_s, "wordsSeconds": one.words_s,
                          **({} if one.answer_s is None else {"answerSeconds": one.answer_s})} for one in list(speech_numbers.heard)],
           "lastSpokenSeconds": list(speech_numbers.spoken)}
    if out["listenerRunsOn"] == "processor":
        from tools.desktop_speech import hearing_threads
        out["listenerThreads"] = None if ears == "whisper" else hearing_threads()  # Whisper's library picks its own number
    store = voice_engines.stores(state_root).get(engine)
    chosen = store.default_voice() if store is not None else None
    if chosen:
        out["voice"] = chosen if chosen in _shipped_voices() else OWN_VOICE
    return out


# ── connected apps ──────────────────────────────────────────────────────────────────


def app_names() -> dict[str, str]:
    """id -> name, of every app Fire knows. One the person or their agent made themselves is only ever "another app"."""
    from fire_engine.app_catalogue import APPS
    from fire_engine.connections import SHIPPED
    from fire_engine.homes.said import name_of
    return {**{key: name_of(key, None) for key in APPS}, **{key: one.name for key, one in SHIPPED.items()},
            **acp_agents.names(), ORCA["id"]: ORCA["name"]}


def _fault(home) -> dict:
    """What stands in the way, as Fire's own few words, and the type of error the app's last answer names."""
    from fire_engine.homes import said
    text = (home.last_error or {}).get("text") or ""
    if not home.cause and not text:
        return {}
    why = home.cause
    if not why:
        why = said.cause(text, "silent" if re.search(r"no answer|didn.t answer|timed? ?out", text, re.IGNORECASE) else "error")
    at = re.match(r"\d{4}-\d\d-\d\dT\d\d:\d\d", str((home.last_error or {}).get("at") or "")) if text else None
    out = {"lastFault": said.SHORT.get(why, "").partition(". ")[0] or None}
    if kind := trouble.error_in(f"{home.detail} {text}"):
        out["lastFaultType"] = kind
    return {**out, **({"lastFaultAt": f"{at[0]}Z"} if at else {})}


async def _orca(app) -> list[dict]:
    from fire_engine.orca_rpc import OrcaRpc
    home = getattr(app.state, "orca_home", None)
    row = home.entry() if home is not None else None
    if row is None:
        return []
    out = {"name": ORCA["name"], "version": None, "state": row["state"], "chats": None}
    if row["state"] == "connected":
        async def asked(what):
            try:
                return await asyncio.wait_for(what, ASK_S)
            except Exception as exc:  # noqa: BLE001 - an app that doesn't answer is a fact of the report
                out.update({"lastFault": "Didn’t answer", "lastFaultType": type(exc).__name__})
        chats = await asked(app.state.lane.list_chats())
        out["chats"] = None if chats is None else sum("~" not in chat.session_id for chat in chats)
        status = await asked(OrcaRpc(home.runtime_json).call("status.get", timeout_s=ASK_S))
        out["version"] = ((status or {}).get("result") or {}).get("appVersion")
    return [out]


def homes_of(app):
    return getattr(getattr(app.state, "world_homes", None), "homes", None) or {}


def apps(homes) -> list[dict]:
    names = app_names()
    out = []
    for home in list(homes.values()):
        seen = home.as_json()
        state = {"waiting": "not connected", "leaving": "not connected"}.get(home.state, home.state)
        out.append({"name": names.get(home.id, ANOTHER_APP), "version": seen.get("version"), "state": state,
                    "chats": len(home.link.sessions) if home.link is not None else None,
                    "lastListSeconds": home.listing.get("seconds"),
                    **({"lastListFault": home.listing["failed"]} if home.listing.get("failed") else {}), **_fault(home)})
    return out


# ── all of it ───────────────────────────────────────────────────────────────────────


def _logs(root: Path) -> list[Path]:
    engine = os.environ.get("FIRE_LOG_DIR")
    return [*([Path(engine) / "engine.log"] if engine else []), *(root / "logs" / f"{app}.log" for app in app_names())]


async def read(app) -> dict:
    """Every fact as it was read, before the list; ``report`` is what may be sent."""
    state_root = Path(app.state.chat_voices.state_root)
    root = Path(os.environ.get("FIRE_DIR") or state_root.parent)

    async def group(what, *args):
        try:
            return await (what(*args) if asyncio.iscoroutinefunction(what) else asyncio.to_thread(what, *args))
        except Exception:  # noqa: BLE001 - a group that can't be read is unknown and never costs the others
            logger.warning("report: %s didn't read", what.__name__, exc_info=True)
            return None

    computer, ours, spoken, orca, found = await asyncio.gather(
        group(computer_facts.computer), group(fire, root), group(speech, state_root), group(_orca, app), group(trouble.last, _logs(root)))
    connected = await group(apps, homes_of(app))
    return {"format": FORMAT, "createdAt": _minute(time.time()), "computer": computer, "fire": ours, "speech": spoken,
            "apps": None if connected is None else [*(orca or []), *connected], "trouble": found}


async def report(app) -> dict:
    return checked(await read(app))
