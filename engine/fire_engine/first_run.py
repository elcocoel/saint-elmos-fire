"""The first run's engine half (the functions it needs, independent of how the UI shows
them). The page's four panes (``@elmo/first-run``) only read this.

    GET  /api/first-run?pipeline=<the box chosen now>[&memoryGb=<another Mac's, for the preview>]
    POST /api/first-run/start  {"home"?: "<app>", "boxes"?: [...]}   setup's press: connect this app, start these voices
    POST /api/first-run/language  {"need": [...], "nice": [...], "level"?, "budgetGb"?, "models"?}   kept for next time

What it answers:

- **The Mac, sensed:** its chip (``sysctl machdep.cpu.brand_string``), its memory, and its preferred languages in the
  order of its settings (``defaults read -g AppleLanguages``, macOS's own).
- **The languages it can run**, out of the welcome's (the voice registry's groups), and
  **the set for each**: the ears that hear it and the voice that speaks it, among those that fit this Mac. Every figure is the engine's own: the boxes,
  sizes and memory (``voice_boxes.BOX_LIST``), what fits (``voice_boxes.lock_reason``: at most half the Mac's memory),
  what each hears (``chat_speech.HEARS``) and speaks (Kokoro's ``chat_speech.KOKORO_SPEAKS``, Chatterbox's
  ``chatterbox.SPEAKS``), and the box a pair makes (``chat_speech.BOXES``). Which ears and voice are preferred for
  which language is data, ``first_run_sets.json``: the recogniser matrix's v1 choice
  (Nemotron Unified, with Whisper for four languages), each entry used once the engine has its
  box, and today's boxes after them. A new box changes that file and Voice settings' list, never this code.
- **What's already here:** a box the user already has (the pipeline they chose, installed, hearing and speaking the
  language) is kept as it is, so running the setup on an existing install changes only what the user picks. Only what
  is missing is downloaded.
- **The language picked for the user:** one they already chose for their chats, else the first of the Mac's own that
  it can run, else the first it can run.
- **Whether this is a fresh Fire:** no app connected but the built-in Orca row (it reads connected wherever Orca is
  on the machine), no box installed but the ones the first press brought (``fire_engine/boxes/tiers.py``), and setup's choice not saved before this engine started (so a first
  run stays fresh for its whole session, reloads included, and a later launch doesn't open it again). Then the page
  opens the first run by itself; an install with anything on it never does.

Setup decides what is installed on this machine; it never writes a chat's language or voice, nor "All chats".
Those are set only by the chat's own picker and Voice settings' "All chats" (``chat_speech_routes.py``).

**The chooser** (pane 1 since then):

    GET  /api/first-run/chooser?need=EN,PT&nice=SV&level=medium&mode=optimize|all|mine&picked=<ids>&pipeline=<box>[&memoryGb=]

The languages the person needs and those nice to have (the Mac's own language preselected as needed), and how much of
the Mac they are willing to use (a usage level: conservative, medium, big, unlimited; what they chose last time is
remembered, ``state/first_run.json``), meet the Mac's memory and every box of the catalog (``fire_engine/box_catalog.py``):
the options that cover them, built or coming; "Optimize for me"'s pick at that level; and what a pick covers, what it
downloads, what it loads at once against the level (a guide, never a lock), and the box Voice settings takes from it. ``mode``: ``optimize`` (the engine's pick), ``all`` (every built option), ``mine`` (``picked``,
mix and match). A box already installed is always part of the pick: nothing is ever removed.
"""

from __future__ import annotations

import asyncio
import sys

import json
import logging
import math
import os
import re
import stat
import subprocess
import threading
from functools import lru_cache
from pathlib import Path
from typing import Awaitable, Callable

from fastapi import HTTPException, Request
from fastapi.responses import JSONResponse

from fire_engine import box_catalog
from fire_engine import chat_speech
from fire_engine import editions
from fire_engine import voice_boxes

logger = logging.getLogger(__name__)

#: The welcome's languages: the voice registry's groups, in its order (group, the name it is shown in, the
#: engine's code). Portugal and Brazil are two groups with one code; each has its own recorded welcome.
WELCOME: tuple[tuple[str, str, str], ...] = (
    ("EN", "English", "en"),
    ("PT", "Português (Portugal)", "pt"),
    ("BR", "Português (Brasil)", "pt"),
    ("ES", "Español", "es"),
    ("SV", "Svenska", "sv"),
    ("DA", "Dansk", "da"),
    ("FR", "Français", "fr"),
    ("DE", "Deutsch", "de"),
    ("IT", "Italiano", "it"),
    ("NL", "Nederlands", "nl"),
    ("FI", "Suomi", "fi"),
    ("PL", "Polski", "pl"),
    ("NO", "Norsk", "no"),
)

#: The preference per language, as data (see the file's "about"): v1's ears from the recogniser matrix, then today's
#: boxes; the warmer voice (Chatterbox, the one cloned voices speak) over the quick one.
SETS_FILE = Path(__file__).with_name("first_run_sets.json")


def _load_sets(path: Path = SETS_FILE) -> dict[str, tuple[dict, ...]]:
    raw = json.loads(path.read_text())
    return {kind: tuple(entry for entry in raw.get(kind) or [] if isinstance(entry, dict) and entry.get("box"))
            for kind in ("ears", "voices")}


SETS = _load_sets()
EARS_ORDER: tuple[str, ...] = tuple(entry["box"] for entry in SETS["ears"])
VOICE_ORDER: tuple[str, ...] = tuple(entry["box"] for entry in SETS["voices"])

#: Other names macOS gives a language than the engine's code.
ALIASES = {"nb": "no", "nn": "no"}


def speaks() -> dict[str, frozenset[str]]:
    """What each voice speaks, from the engines' own lists (Kitten, VoxCPM2 and Fish: ``voice_engines.can_speak``)."""
    from fire_engine import voice_engines
    from fire_engine.chatterbox import SPEAKS as CHATTERBOX

    out = {"kokoro": frozenset(chat_speech.KOKORO_SPEAKS), "chatterbox": frozenset(CHATTERBOX)}
    out.update({engine: frozenset(code for code in chat_speech.BY_CODE if voice_engines.can_speak(engine, code))
                for engine in voice_engines.NEW})
    return out


def _candidates(kind: str) -> list[tuple[voice_boxes.Box, frozenset[str] | None]]:
    """The boxes of a kind in the data's order, each with the languages it is chosen for (None: the engine's own); an
    entry whose box the engine doesn't have yet is passed over. A box the data doesn't name comes after, in Voice
    settings' order."""
    entries = SETS["ears" if kind == "ears" else "voices"]
    named = [entry["box"] for entry in entries]
    out = []
    for entry in entries:
        box = voice_boxes.BY_ID.get(entry["box"])
        if box is not None and box.kind == kind:
            chosen = entry.get("hears") if kind == "ears" else entry.get("speaks")
            out.append((box, frozenset(chosen) if isinstance(chosen, list) else None))
    out.extend((box, None) for box in voice_boxes.BOX_LIST if box.kind == kind and box.id not in named)
    return out


def _does(box: voice_boxes.Box, code: str, voices: dict[str, frozenset[str]], chosen: frozenset[str] | None = None) -> bool:
    known = chat_speech.HEARS.get(box.id) if box.kind == "ears" else voices.get(box.id)
    if chosen is not None:  # the data's choice, within what the engine says it does (when it says)
        return code in chosen and (not known or code in known)
    return bool(known) and code in known


def _fits(box: voice_boxes.Box, memory_gb: float) -> bool:
    return voice_boxes.lock_reason(box, memory_gb) is None


def _short(box: voice_boxes.Box) -> str:
    return box.label.split(" (")[0]  # "Parakeet (newest)" reads "Parakeet" in a set's name


def _set(ears: voice_boxes.Box, voice: voice_boxes.Box, installed: dict[str, bool], *, current: bool) -> dict:
    boxes = [{"id": box.id, "kind": box.kind, "label": box.label, "sizeGb": box.size_gb, "installed": installed[box.id]}
             for box in (ears, voice)]
    size = ears.size_gb + voice.size_gb
    missing = sum(box["sizeGb"] for box in boxes if not box["installed"])
    return {"ears": ears.id, "voice": voice.id, "name": f"{_short(ears)} + {_short(voice)}",
            "pipeline": chat_speech.BOXES[(ears.id, voice.id)], "boxes": boxes,
            "sizeGb": round(size, 3), "size": voice_boxes._gb(size),
            "downloadGb": round(missing, 3), "download": voice_boxes._gb(missing) if missing else None,
            "installed": not missing, "current": current}


def set_for(code: str, memory_gb: float, *, pipeline: str | None, installed: dict[str, bool],
            voices: dict[str, frozenset[str]] | None = None) -> dict | None:
    """The set a Mac with ``memory_gb`` runs ``code`` with, or None when no set that fits hears and speaks it. The box
    the user has now (``pipeline``) is kept when it is installed, fits, and hears and speaks the language."""
    voices = speaks() if voices is None else voices
    have_ears, have_voice = voice_boxes.current(pipeline) if pipeline else (None, None)
    by_id = voice_boxes.BY_ID
    if have_ears in by_id and have_voice in by_id:
        ears, voice = by_id[have_ears], by_id[have_voice]
        if all(installed.get(box.id) and _fits(box, memory_gb) and _does(box, code, voices) for box in (ears, voice)):
            return _set(ears, voice, installed, current=True)
    fitting = lambda kind: [box for box, chosen in _candidates(kind)  # noqa: E731
                            if _does(box, code, voices, chosen) and _fits(box, memory_gb)]
    for ears in fitting("ears"):  # the preferred pair the engine serves
        for voice in fitting("voice"):
            if (ears.id, voice.id) in chat_speech.BOXES:
                return _set(ears, voice, installed, current=False)
    return None


def _group_of(tag: str, mac_languages: list[str]) -> str:
    """A language tag's welcome group: pt-BR is Brazil's, any other Portuguese Portugal's. A language this edition
    leaves out is English's."""
    parts = tag.replace("_", "-").lower().split("-")
    code = chat_speech.offered(ALIASES.get(parts[0], parts[0]))
    if code == "pt":
        if len(parts) > 1:
            return "BR" if "br" in parts[1:] else "PT"
        brazil = any(t.replace("_", "-").lower().startswith("pt-br") for t in mac_languages)
        return "BR" if brazil else "PT"
    return code.upper()


def plan(mac: dict, *, pipeline: str | None, chosen_language: str | None = None, memory_gb: float | None = None) -> dict:
    """The first run's facts for this Mac (see the module's notes). ``chosen_language``: the chats' language the user
    already chose (its code), if any. ``memory_gb``: another Mac's memory, to try the sets on (the preview)."""
    memory = float(mac.get("memoryGb") or 0) if memory_gb is None else float(memory_gb)
    installed = {box.id: bool(box.installed()) for box in voice_boxes.BOX_LIST}
    voices = speaks()
    names = {language.code: language.name for language in chat_speech.offered_languages()}
    rows = []
    for group, name, code in WELCOME:
        if code not in names:
            continue
        found = set_for(code, memory, pipeline=pipeline, installed=installed, voices=voices)
        lang = _lang({"id": group, "code": code})
        if found is not None and box_catalog.covers(box_catalog.CATALOG.by_id[found["voice"]], lang):  # Portugal's own voice
            rows.append({"group": group, "name": name, "code": code, "english": names.get(code, name), "set": found})
    possible = {row["group"] for row in rows}
    mac_languages = [str(t) for t in mac.get("languages") or []]
    language = None
    if chosen_language:
        group = _group_of(chosen_language, mac_languages)
        language = group if group in possible else next((r["group"] for r in rows if r["code"] == chosen_language), None)
    if language is None:
        language = next((g for g in (_group_of(t, mac_languages) for t in mac_languages) if g in possible), None)
    if language is None:
        language = rows[0]["group"] if rows else None
    return {"mac": {**mac, "memoryGb": round(memory) if memory_gb is None else memory_gb}, "pipeline": pipeline,
            "language": language, "languages": rows}


# ── the chooser ─────────────────────────────────────────────────────────────

#: The voice a Portuguese group needs (Kitten and Kokoro speak Brazil's only).
VARIANTS = {"PT": "pt-PT", "BR": "pt-BR"}
MODES = ("optimize", "mine", *box_catalog.PRESETS)
MEMORY_FILE = "first_run.json"


def chooser_languages() -> list[dict]:
    """Every language a chat can be in here, as the chooser offers it: the welcome's groups first (Portugal and Brazil apart),
    then the chats' other languages in the voice picker's order."""
    names = {language.code: language for language in chat_speech.offered_languages()}
    rows = [{"id": group, "code": code, "name": name, "english": names[code].name}
            for group, name, code in WELCOME if code in names]
    taken = {row["code"] for row in rows}
    rows += [{"id": language.code.upper(), "code": language.code, "name": language.native, "english": language.name}
             for language in names.values() if language.code not in taken]
    return rows


def _lang(row: dict) -> box_catalog.Lang:
    return box_catalog.Lang(row["id"], row["code"], VARIANTS.get(row["id"]))


def _memory_path() -> Path:
    from voice.capabilities import DEFAULT_STATE_ROOT

    return Path(DEFAULT_STATE_ROOT) / MEMORY_FILE


def valid_budget(value) -> bool:
    return type(value) in (int, float) and math.isfinite(value) and value >= 0


def remembered() -> dict | None:
    """What was chosen last time ({"need": [...], "nice": [...], "level": id | None}), or None."""
    try:
        raw = json.loads(_memory_path().read_text())
    except (OSError, ValueError):
        return None
    if not isinstance(raw, dict) or not isinstance(raw.get("need"), list):
        return None
    level = raw.get("level") if raw.get("level") in {item["id"] for item in box_catalog.levels()} else None
    models = raw.get("models")
    return {**({"models": models} if isinstance(models, list) and all(isinstance(i, str) for i in models) else {}),
            "need": [str(g) for g in raw["need"]], "nice": [str(g) for g in raw.get("nice") or []], "level": level, **({"budgetGb": raw["budgetGb"]} if valid_budget(raw.get("budgetGb")) else {})}


def remember(need: list[str], nice: list[str], level: str | None = None, budget: float | None = None, models: list[str] | None = None) -> None:
    path = _memory_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(path.name + ".tmp")
    tmp.write_text(json.dumps({**({"models": models} if models is not None else {}), "need": need, "nice": nice, "level": level, **({"budgetGb": budget} if budget is not None else {})}, indent=1))
    os.replace(tmp, path)


def _groups(raw: str | list[str] | None, known: set[str]) -> list[str]:
    items = raw.split(",") if isinstance(raw, str) else list(raw or [])
    out: list[str] = []
    for item in items:
        group = str(item).strip().upper()
        if group in known and group not in out:
            out.append(group)
    return out


def _speed(entry: box_catalog.Entry) -> str:
    if entry.kind == "ears":
        return f"{round(entry.speed)} ms a turn"
    return f"starts in {entry.speed:.1f} s"


def _option(entry: box_catalog.Entry, chosen: list[box_catalog.Lang], memory: float, picked: set[str],
            used: set[str], budget: float) -> dict:
    fits = memory <= 0 or box_catalog.engine_gb() + box_catalog.load_gb(entry) <= budget
    size = box_catalog.download_gb(entry)
    is_built = box_catalog.built(entry)
    return {
        "id": entry.id, "kind": entry.kind, "label": entry.label, "built": is_built, "coming": not is_built,
        "installed": box_catalog.installed(entry), "picked": entry.id in picked, "used": entry.id in used,
        "rank": entry.rank, "covers": [lang.id for lang in chosen if box_catalog.covers(entry, lang)],
        "grades": {lang.id: box_catalog.grade(entry, lang) for lang in chosen if box_catalog.covers(entry, lang)},
        "downloadGb": round(size, 3), "download": voice_boxes._gb(size),
        "memoryGb": entry.memory_gb, "memory": voice_boxes._gb(entry.memory_gb), "speed": _speed(entry),
        "clones": entry.clones, "voices": entry.voices, "licence": entry.licence, "licenceLine": entry.licence_line,
        "line": entry.line, "fits": fits,
        "requires": list(entry.requires),
        "fitLine": None if fits else (f"Needs about {voice_boxes._gb(box_catalog.engine_gb() + box_catalog.load_gb(entry))}, "
                                      f"over your {voice_boxes._gb(budget)}"),
    }


def _remaining_bytes(layout, recipe, todo, seen: set) -> int:
    from fire_engine.boxes import recipes

    size = 0
    for item in todo.fetch:
        dest = recipes.target(layout, item)
        if dest not in seen:
            seen.add(dest)
            staged = layout.staging / f"{recipe.id}.partial" / recipes.stage_key(item)
            try:
                partial = staged.stat().st_size
            except OSError:
                # If a partial download can't be measured, estimate the whole file.
                partial = 0
            size += item["size"] - (partial if partial <= item["size"] else 0)
    return size


def _local_model_bytes(layout, recipe, seen: set[tuple[int, int]]) -> int:
    from fire_engine.boxes import recipes

    def count(path: Path) -> int:
        try:
            info = path.stat()
        except OSError:
            return 0
        key = (info.st_dev, info.st_ino)
        if not stat.S_ISREG(info.st_mode) or key in seen:
            return 0
        seen.add(key)
        return info.st_size

    size = sum(count(layout.models / item["dest"]) for item in recipe.produces)
    for item in recipe.files:
        dest = (layout.voices / Path(item["dest"]).name if item.get("role") == "seed"
                else recipes.target(layout, item))
        size += count(dest)
        if not dest.is_file():
            size += count(layout.staging / f"{recipe.id}.partial" / recipes.stage_key(item))
    return size


_RUNTIME_SIZES: dict[Path, tuple[tuple, int | None]] = {}
_RUNTIME_SIZES_LOCK = threading.Lock()


def _runtime_stamp(folder: Path) -> tuple:
    """What changes when an environment is made or its packages change: its pyvenv.cfg and site-packages folders."""
    stamp = []
    for path in [folder / "pyvenv.cfg", *folder.glob("lib/python*/site-packages"), folder / "Lib" / "site-packages", folder]:
        try:
            stamp.append((str(path), path.stat().st_mtime_ns))
        except OSError:
            pass
    return tuple(stamp)


def _runtime_size(folder: Path) -> int | None:
    """Local file sizes without chasing links outside the environment. An environment holds tens of thousands of files
    (half a second to walk on an idle machine, many seconds on a busy one), so each is walked once, and again only when
    it changed; the engine walks them as it starts (``mount``), so setup's first answer finds them measured."""
    def unreadable(error: OSError) -> None:
        raise error

    with _RUNTIME_SIZES_LOCK:  # a second asker waits for the walk under way
        stamp = _runtime_stamp(folder)
        known = _RUNTIME_SIZES.get(folder)
        if known is not None and known[0] == stamp:
            return known[1]
        seen = set()
        size = 0
        try:
            for root, _, files in os.walk(folder, onerror=unreadable):
                for name in files:
                    info = os.lstat(os.path.join(root, name))
                    key = (info.st_dev, info.st_ino)
                    if stat.S_ISREG(info.st_mode) and key not in seen:
                        seen.add(key)
                        size += info.st_size
        except OSError:
            size = None
        _RUNTIME_SIZES[folder] = (stamp, size)
        return size


def _measure_runtimes() -> None:
    """Walk this machine's environments once, off any request (``mount``)."""
    from fire_engine.boxes import steps
    from fire_engine.boxes.layout import Layout

    try:
        layout = Layout.for_engine()
        for name, folder in layout.venvs.items():
            if steps.venv_state(layout, name) != "missing":
                _runtime_size(folder.resolve())
    except Exception:  # only a head start: setup's answer measures what is still missing
        logger.debug("first run: measuring the environments failed", exc_info=True)


def removable(layout, box_id: str) -> bool:
    """Page one offers Remove only where Fire placed the files (its receipt names them): an adopted install's files are
    someone else's, and runner.remove would leave them, so a Remove there would do nothing."""
    from fire_engine.boxes import receipts, recipes

    if not recipes.has(box_id):
        return False
    receipt = receipts.read(layout, box_id) or {}
    return bool(receipt.get("placed")) and not receipt.get("adopted")


def runtime_labels(platform: str | None = None) -> dict[str, str]:
    """The receipt's name for every environment a platform's own recipes can set up (this machine's by default): each
    recipe's ``venv``, and ``convert`` where a recipe converts its model. The words for an environment whose name alone
    says little are its ``platform_data.json`` cell's ``label``; a box alone on its environment lends its name (Windows'
    Chatterbox and VoxCPM2); a shared one says what it serves. Never a folder or an id: these are lines on the page."""
    from fire_engine import platform_data
    from fire_engine.boxes import recipes

    serves: dict[str, list] = {}
    for recipe in recipes.all_recipes(platform):
        serves.setdefault(recipe.venv, []).append(recipe)
        if "convert-parakeet" in recipe.steps:
            serves.setdefault("convert", [])
    labels = {}
    for name, boxes in serves.items():
        kinds = {recipe.kind for recipe in boxes}
        if label := platform_data.cell(("runtimes", name), platform).get("label"):
            labels[name] = label
        elif len(boxes) == 1:
            labels[name] = f"{boxes[0].label} libraries"
        elif kinds == {"ears"}:
            labels[name] = "Speech recognition libraries"
        elif kinds == {"voice"}:
            labels[name] = "Voice libraries"
        else:
            labels[name] = "Speech libraries"
    return labels


def installation_plan(model_ids: list[str], has_languages: bool, selected_ids=()) -> dict:
    """Itemize local files and the missing files and steps the download runner will process."""
    from fire_engine.boxes import libraries, own_chip, receipts, recipes, runner, steps
    from fire_engine.boxes.layout import Layout

    from fire_engine.boxes import tiers

    layout = Layout.for_engine()
    ids = [box_id for box_id in model_ids if recipes.has(box_id)]  # a box this platform lacks is never planned
    core_installed = receipts.box_status("core", layout).available
    if has_languages and not core_installed and recipes.has("core"):  # a platform without the core box plans without it
        ids.insert(0, "core")
    ids = tiers.queue_order(dict.fromkeys(ids), layout)  # the receipt reads in the order the queue fetches
    rows, runtimes, seen = [], {}, set()
    layers = set()  # the libraries a box brings into the window's own environment (libraries.py)
    own_chips = set()  # the listener's environment on Windows on ARM (own_chip.py): its bytes count, it has no line of its own
    known = runtime_labels()

    def runtime_name(name: str) -> str:
        return known.get(name, "Speech libraries")
    present_runtimes = set()
    local_rows, local_files, local_environments = [], set(), set()
    relevant_ids = tiers.queue_order(dict.fromkeys([*(["core"] if has_languages else []), *selected_ids, *ids]), layout)
    for box_id in relevant_ids:
        if not recipes.has(box_id):
            continue
        recipe = recipes.load(box_id)
        label = "Speech detection and speaker identification" if box_id == "core" else recipe.label
        if size := _local_model_bytes(layout, recipe, local_files):
            local_rows.append({"id": box_id, "label": label, "bytes": size})
        name = recipe.venv
        state = steps.venv_state(layout, name)
        if state in ("ours", "theirs"):
            present_runtimes.add(runtime_name(name))
        if state != "missing" and name not in local_environments:
            local_environments.add(name)
            size = _runtime_size(layout.venvs[name].resolve())
            label = "Core Python environment" if name == "core" else runtime_name(name)
            local_rows.append({"id": f"runtime:{name}", "label": label, "bytes": size})
    local = {"localRows": local_rows, "presentRuntimes": sorted(present_runtimes), "coreInstalled": core_installed}
    for box_id in ids:
        recipe = recipes.load(box_id)
        try:
            todo = runner.plan(layout, recipe, adopt=False)
        except runner.BoxError as exc:
            return {**local, "rows": [], "ids": [], "bytes": 0, "runtimes": [], "error": str(exc)}
        size = _remaining_bytes(layout, recipe, todo, seen)
        label = "Speech detection and speaker identification" if box_id == "core" else recipe.label
        row = {"id": box_id, "label": label, "bytes": size}
        if box_id == "core":
            names = {"silero_vad.onnx": "Silero VAD", "smart_turn_v3.onnx": "Smart Turn v3",
                     "pvad.onnx": "FireRed pVAD"}
            row["components"] = list(dict.fromkeys(names.get(Path(f["dest"]).name, "SpeechBrain ECAPA")
                                                    for f in todo.fetch))
        rows.append(row)
        environments = [recipe.venv]
        if "convert-parakeet" in recipe.steps and "convert-parakeet" not in todo.skip_steps:
            environments.append("convert")
        for name in environments:
            if name not in runtimes and steps.venv_state(layout, name) in ("missing", "stale"):
                runtimes[name] = runtime_name(name)
        if (own := own_chip.environment(box_id)) and steps.venv_state(layout, own) in ("missing", "stale"):
            own_chips.add(own)
        layers.update(libraries.missing_for(layout, recipe))
    runtime_bytes = sum(runtime_download_bytes(name) for name in [*runtimes, *own_chips, *(f"layer:{name}" for name in layers)])
    return {**local, "rows": rows, "ids": ids, "bytes": sum(row["bytes"] for row in rows),
            "runtimes": list(runtimes.values()), "runtimeBytes": runtime_bytes,
            "totalBytes": sum(row["bytes"] for row in rows) + runtime_bytes}


def runtime_download_bytes(name: str, platform: str | None = None) -> int:
    """What a missing environment downloads on a platform (this machine's by default): its lock's pinned files, measured
    by tools/release/runtime_sizes.py into boxes/runtime_sizes.json; 0 for one not measured. ``layer:<name>``: the
    libraries a box brings into the window's own environment."""
    from fire_engine import platform_data

    sizes = _runtime_sizes()
    return int(((sizes.get(name) or {}).get(platform or platform_data.here()) or {}).get("bytes") or 0)


@lru_cache(maxsize=1)
def _runtime_sizes() -> dict:
    path = Path(__file__).resolve().parent / "boxes" / "runtime_sizes.json"
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}


def chooser(mac: dict, *, need: list[str] | None = None, nice: list[str] | None = None, mode: str = "optimize",
            picked: list[str] | None = None, pipeline: str | None = None, memory_gb: float | None = None,
            chosen_language: str | None = None, level: str | None = None, budget_gb: float | None = None, inventory: bool = True) -> dict:
    """The chooser's answer (see the module's notes). ``need``/``nice``: language groups, or None to preselect them (what
    was chosen last time, else the chats' language, else the Mac's first, else English). ``level``: the usage level, or
    None for the one chosen last time, else the default (medium)."""
    memory = float(mac.get("memoryGb") or 0) if memory_gb is None else float(memory_gb)
    languages = chooser_languages()
    known = {row["id"] for row in languages}
    mac_languages = [str(t) for t in mac.get("languages") or []]
    memory_of = remembered()
    if budget_gb is None and level is None:
        budget_gb = (memory_of or {}).get("budgetGb")
    if budget_gb is not None:
        if not valid_budget(budget_gb):
            raise ValueError("RAM allowance must be a finite, non-negative number.")
        budget_gb = min(memory, budget_gb) if memory > 0 else None
    level_ids = [item["id"] for item in box_catalog.levels()]
    if level not in level_ids:
        level = (memory_of or {}).get("level") or box_catalog.default_level()
    if need is None and nice is None:
        if memory_of is not None:
            need, nice = _groups(memory_of["need"], known), _groups(memory_of["nice"], known)
        else:
            first = next((g for g in (_group_of(t, mac_languages) for t in ([chosen_language] if chosen_language else [])
                                      + mac_languages) if g in known), "EN")
            need, nice = [first], []
    need = _groups(need, known)
    nice = [g for g in _groups(nice, known) if g not in need]
    by_group = {row["id"]: row for row in languages}
    need_langs = [_lang(by_group[g]) for g in need]
    nice_langs = [_lang(by_group[g]) for g in nice]
    chosen = need_langs + nice_langs

    catalog = box_catalog.CATALOG
    entries = list(catalog.entries)
    have = [e.id for e in entries if box_catalog.installed(e)]
    optimized = box_catalog.optimize(need_langs, nice_langs, memory, catalog, level, allowance=budget_gb)
    mode = mode if mode in MODES else "optimize"
    alpha = editions.current() == "alpha"
    # Alpha has no allowance to set: a choice may use the whole machine, and its line says how well it runs there.
    budget = budget_gb if budget_gb is not None else memory if alpha and memory > 0 else box_catalog.budget_gb(memory, level)
    if mode == "mine" and picked is None:
        picked = (memory_of or {}).get("models")
    notices: list[str] = []
    if mode in box_catalog.PRESETS:
        notices = _preset_notices(mode, chosen, by_group, catalog)
        base = box_catalog.fit(box_catalog.preset(mode, chosen, catalog), chosen, budget if memory > 0 else None, catalog)
    elif mode == "mine":
        # The person's own ticks are kept whatever the allowance (advice, never a lock), a box this machine can't start
        # included: it stays ticked, nothing downloads, and its row says why.
        allowed = {e.id for e in entries if box_catalog.built(e) and box_catalog.DEVICE in e.runs_on}
        base = [i for i in (picked or []) if i in allowed]
    else:
        base = optimized
    restoring = mode == "mine" and picked is None
    if restoring:
        pipeline = pipeline or chat_speech._default_pipeline()
    keep_pipeline = pipeline and (restoring or (mode == "optimize" and budget_gb is None))
    current_pair = voice_boxes.current(pipeline) if keep_pipeline else ()
    if restoring:
        # Files on disk are inventory, never evidence of what the person selected.
        base = [i for i in current_pair if i in catalog.by_id and box_catalog.built(catalog.by_id[i])]
    by_id = catalog.by_id
    # What the pick hears and speaks with: a ticked box this machine can't start never counts as covering a language.
    ticked = box_catalog.with_required(base, catalog)
    blocked = [i for i in ticked if i in by_id and not box_catalog.starts(by_id[i])]
    active = [i for i in ticked if i not in blocked]

    # What the pick covers, language by language: the box that serves each best. A language no voice speaks stays
    # in the list, and setup says so on its row.
    rows, missing, used = [], [], []
    for row in languages:
        lang = _lang(row)
        want = "need" if row["id"] in need else "nice" if row["id"] in nice else None
        ears = box_catalog.best(lang, "ears", active, catalog) if want else None
        voice = box_catalog.best(lang, "voice", active, catalog) if want else None
        if want and current_pair and all(i in have and box_catalog.covers(by_id[i], lang) for i in current_pair):
            ears, voice = (by_id[i] for i in current_pair)
        rows.append({**row, "mac": _group_of_any(row["id"], mac_languages), "want": want,
                     "ears": ears.id if ears else None, "voice": voice.id if voice else None,
                     # The boxes that would hear it and speak it: alpha's chips light up for what the ticked parts cover.
                     **_coverage(lang, catalog)})
        if want and (ears is None or voice is None):
            missing.append({"id": row["id"], "ears": ears is not None, "voice": voice is not None})
        used += [e.id for e in (ears, voice) if e is not None and e.id not in used]

    # An installed box is ticked and can't be unticked; Remove uninstalls it.
    installed_ids = [i for i in have if box_catalog.built(by_id[i])]
    pick = box_catalog.with_required(list(dict.fromkeys((used if restoring else base + used) + installed_ids)), catalog)
    # The languages to support and download are one thing; the language the chats speak is another
    # (pressing All or Select all never decides it). It is the one the user chose, else the system's, else English. The
    # box Voice settings takes serves it when a chosen language is it, else the first chosen.
    speaks = chosen_language or system_language(mac_languages)
    primary = next((lang for lang in chosen if lang.code == speaks), chosen[0] if chosen else None)
    box = box_catalog.pipeline_of(primary, active, catalog)
    if keep_pipeline and primary is not None:  # the box the user has now is kept while it serves the first language
        have_ears, have_voice = voice_boxes.current(pipeline)
        if (have_ears in have and have_voice in have and box_catalog.covers(by_id[have_ears], primary)
                and box_catalog.covers(by_id[have_voice], primary)):
            box = pipeline
    # A ticked box this machine can't start downloads nothing (its download would be refused: runner.BoxLocked).
    to_fetch = [i for i in pick if i in by_id and box_catalog.built(by_id[i]) and i not in have and i not in blocked]
    fetch_gb = sum(box_catalog.download_gb(by_id[i]) for i in to_fetch)
    peak = box_catalog.peak_gb((base if mode in box_catalog.PRESETS else used) if chosen else [], catalog)
    option_ids = [e for e in entries if box_catalog.built(e) or e.id in pick or any(box_catalog.covers(e, lang) for lang in chosen)]
    # Each column in the order the queue fetches (tiers.py), as the downloads list and Voice settings show them.
    from fire_engine.boxes import tiers
    from fire_engine.boxes.layout import Layout as _Layout

    queue_layout = _Layout.for_engine() if inventory else None
    options = sorted(tiers.queue_order(option_ids, queue_layout), key=lambda e: box_catalog.KINDS.index(e.kind))
    installation = installation_plan(to_fetch, bool(chosen), pick) if inventory else None
    if installation is not None and "coreInstalled" in installation:
        local = [by_id[i] for i in have if all(dep in have for dep in by_id[i].requires)]
        for row in rows:
            language = _lang(row)
            matching = [entry.id for entry in local if box_catalog.covers(entry, language)]
            local_set = box_catalog.with_required(matching, catalog)
            row["localSpeech"] = (installation["coreInstalled"] and
                                  all(any(by_id[i].kind == kind for i in matching) for kind in box_catalog.KINDS) and
                                  box_catalog.pipeline_of(language, local_set, catalog) is not None)
    option_rows = [_option(e, chosen, memory, set(pick), set(used), budget) for e in options]
    for row in option_rows:  # what stops a box on this machine, in its own words (never its memory: that is fitLine)
        engine_box = voice_boxes.BY_ID.get(row["id"])
        if row["built"] and not row["installed"] and engine_box is not None and voice_boxes.start_reason(engine_box):
            row["installError"] = voice_boxes.start_reason(engine_box)
    if inventory:
        from fire_engine.boxes import recipes, runner
        from fire_engine.boxes.layout import Layout

        layout = Layout.for_engine()
        for row in option_rows:
            row["removable"] = removable(layout, row["id"]) if row["installed"] else False
            if row["installed"] or not row["built"] or not recipes.has(row["id"]):
                continue
            if row.get("installError"):  # it can't start here: its download would be refused (runner.BoxLocked)
                continue
            recipe = recipes.load(row["id"])
            try:
                files = runner.plan(layout, recipe, adopt=False)
                remaining = _remaining_bytes(layout, recipe, files, set())
                row.update(remainingBytes=remaining, cached=bool(files.present) or remaining < sum(f["size"] for f in files.fetch))
            except runner.BoxError as exc:
                row["installError"] = str(exc)
    choices = alpha_parts(memory, catalog) if alpha else None
    return {
        "installation": installation,
        "voiceChoices": choices,
        "runs": editions.runs(peak, memory) if alpha else None,
        "mac": {**mac, "memoryGb": round(memory) if memory_gb is None else memory_gb},
        "budgetGb": budget, "budget": voice_boxes._gb(budget), "engineGb": box_catalog.engine_gb(),
        "explicitBudgetGb": budget_gb, "need": need, "nice": nice, "mode": mode, "languages": rows, "level": level,
        "notices": notices,
        "levels": [{"id": item["id"], "label": item["label"], "budgetGb": box_catalog.budget_gb(memory, item["id"]),
                    "budget": voice_boxes._gb(box_catalog.budget_gb(memory, item["id"]))} for item in box_catalog.levels()],
        "optimized": optimized, "picked": pick,
        "options": option_rows,
        "choice": {
            "ears": [i for i in used if by_id[i].kind == "ears"], "voices": [i for i in used if by_id[i].kind == "voice"],
            "pipeline": box, "language": speaks, "languageChosen": chosen_language is not None,
            "download": voice_boxes._gb(fetch_gb) if to_fetch else None, "downloadGb": round(fetch_gb, 3),
            "downloads": to_fetch, "peakGb": peak, "peak": voice_boxes._gb(peak),
            "fits": memory <= 0 or peak <= budget, "missing": missing,
        },
    }


def _coverage(lang: box_catalog.Lang, catalog) -> dict:
    """The boxes that would hear a language and those that would speak it, as the chooser picks among them."""
    entries = box_catalog.offered(catalog)
    speaks = box_catalog.eligible(entries, lang, "voice")
    return {"hears": [e.id for e in box_catalog.eligible(entries, lang, "ears")], "speaks": [e.id for e in speaks]}


def setup_pick(choice: str, mac: dict, *, chosen_language: str | None = None, memory_gb: float | None = None) -> dict:
    """What Light or Better brings on this machine, the one answer setup's page and the ``setup`` command both show:
    Light's parts, the choice's own, the second listener where the machine's language needs it, the first press brings it
    or the language add-on is ticked, and the first boxes of a fresh install. ``installation`` is everything still to
    download, the Python packages included (``totalBytes``). Raises KeyError for a choice alpha doesn't have."""
    from fire_engine import language_addon
    from fire_engine.boxes import tiers
    from fire_engine.boxes.layout import Layout

    parts = alpha_parts(float(mac.get("memoryGb") or 0) if memory_gb is None else float(memory_gb), box_catalog.CATALOG)
    voices = [part for part in parts if part["kind"] == "voice"]
    part = next((item for item in voices if item["id"] == choice), None)
    if part is None:
        raise KeyError(choice)
    ask = lambda **more: chooser(mac, chosen_language=chosen_language, memory_gb=memory_gb, **more)  # noqa: E731
    boxes = list(dict.fromkeys([*voices[0]["boxes"], *part["boxes"]]))
    layout = Layout.for_engine()
    first = first_boxes() or tiers.pending(layout)
    rows = ask(inventory=False)["languages"]
    own = next((row for row in rows if row["want"]), None)
    for ears in (item for item in parts if item["kind"] == "ears" and item["canRun"]):
        have = box_catalog.CATALOG.by_id.get(ears["box"])
        if (ears["box"] in first or (language_addon.codes() and language_addon.is_on()) or (have is not None and box_catalog.installed(have))
                or (own is not None and not set(own["hears"]) & set(boxes) and set(own["hears"]) & set(ears["boxes"]))):
            boxes += [box for box in ears["boxes"] if box not in boxes]
    need = [row["id"] for row in rows if set(row["hears"]) & set(boxes) and set(row["speaks"]) & set(boxes)]
    answer = ask(need=need, nice=[], mode="mine", picked=boxes)
    every = tiers.queue_order(dict.fromkeys([*first, *answer["picked"]]), layout)
    if set(first) - {"core", *answer["picked"]}:
        answer["installation"] = installation_plan(every, True, every)
    return {**answer, "part": part, "boxes": every}


def alpha_parts(memory: float, catalog) -> list[dict]:
    """Alpha's setup parts: the voice choices (Light, the base, with the first listener; Better) and the listeners
    (More languages: the second listener, the ears the light preset adds for the languages the first doesn't hear).
    Each: its own box and kind, every box it ticks, the memory the base and it take at once, how that runs on this
    machine and whether it runs here at all. A part this platform has no box for is left out."""
    by_id = catalog.by_id
    offered = {e.id for e in box_catalog.offered(catalog)}
    langs = [_lang(row) for row in chooser_languages()]
    english = [lang for lang in langs if lang.id == "EN"][:1] or langs[:1]
    ears_of = lambda ids: [i for i in ids if i in by_id and by_id[i].kind == "ears"]  # noqa: E731
    first = ears_of(box_catalog.preset("light", english, catalog))
    others = [i for i in ears_of(box_catalog.preset("light", langs, catalog)) if i not in first]
    voices = editions.choices()
    base = [*first, voices[0]["voice"]] if voices else first
    parts = []
    for index, item in enumerate([*voices, *editions.listeners()]):
        own, kind = (item["voice"], "voice") if "voice" in item else ((others or [None])[0], "ears")
        if own not in offered:
            continue
        boxes = base if index == 0 else [own]
        peak_of = box_catalog.peak_gb(list(dict.fromkeys([*base, *boxes])), catalog)
        runs_here = editions.runs(peak_of, memory)
        parts.append({**item, "kind": kind, "box": own, "boxes": boxes, "peakGb": peak_of, "runs": runs_here,
                      "canRun": runs_here != "no"})
    return parts


def _preset_notices(mode: str, langs: list[box_catalog.Lang], by_group: dict, catalog) -> list[str]:
    """Say which languages have no voice in Small while keeping the person's preset and languages."""
    if mode != "light":
        return []
    short = [lang for lang in langs if not box_catalog.served(box_catalog.preset("light", [lang], catalog), lang, catalog)]
    helped = [lang for lang in short
              if box_catalog.served(box_catalog.preset("standard", [lang], catalog), lang, catalog)]
    unspoken = [lang for lang in short if lang not in helped]
    named = lambda langs: _names([by_group[lang.id]["name"] for lang in langs])  # noqa: E731
    bigger = "Better" if editions.current() == "alpha" else "Medium"  # alpha's choices are Light and Better
    lines = [f"{named(helped)} {'needs' if len(helped) == 1 else 'need'} {bigger} for a voice."] if helped else []
    return lines + ([f"{named(unspoken)} {'has' if len(unspoken) == 1 else 'have'} no voice yet."] if unspoken else [])


def _names(names: list[str]) -> str:
    return names[0] if len(names) == 1 else f"{', '.join(names[:-1])} and {names[-1]}"


def _group_of_any(group: str, mac_languages: list[str]) -> bool:
    """Whether the group is one of the Mac's own languages."""
    return any(_group_of(tag, mac_languages) == group for tag in mac_languages)


def first_boxes() -> list[str]:
    """The boxes the first press in setup brings before what was asked for (the second listener where the machine's
    language is heard best by it, Swedish), so setup's sizes count them; none once they were begun."""
    from fire_engine.boxes import routes

    return list(routes._pick()["boxes"]) if routes.downloads().waits_for_press() else []


def is_fresh(homes: list[dict], *, saved_before: bool | None = None) -> bool:
    """A fresh Fire: no app connected but the built-in Orca row, no box installed but the first launch's own, and
    setup's choice not saved before (``saved_before``: as this engine started, ``mount`` reads it once; None: now). Setup
    saves its choice as it first shows its plan (``state/first_run.json``), so the session it opens in stays fresh."""
    if any(h.get("state") == "connected" and not h.get("builtIn") for h in homes):
        return False
    if (remembered() is not None) if saved_before is None else saved_before:
        return False
    from fire_engine.boxes import tiers
    from fire_engine.boxes.layout import Layout

    brought = set(tiers.brought(Layout.for_engine()))
    return not any(box.installed() for box in voice_boxes.BOX_LIST if box.id not in brought)


# ── sensing the Mac ─────────────────────────────────────────────────────────


# Parsing the Mac's language list lives with the reading of it, in the platform layer.
from fire_engine.desktop_platform import parse_languages  # noqa: E402


def sense_mac() -> dict:
    """This machine: its chip, its memory (GB, rounded) and its preferred languages, in its settings' order
    (``FIRE_SYSTEM_LANGUAGES``, comma-separated, stands in for the languages)."""
    from fire_engine.desktop_platform import machine_settings

    machine, override = machine_settings(), os.environ.get("FIRE_SYSTEM_LANGUAGES")
    return machine if override is None else {**machine, "languages": [t.strip() for t in override.split(",") if t.strip()]}


def system_language(tags: list[str] | None = None) -> str:
    """The language the chats speak when the user never chose one: the system's first language Fire knows (its
    settings' order; ``tags``: these instead of the system's), else English; English too when this edition leaves that
    language out."""
    for tag in system_language_tags() if tags is None else tags:
        parts = str(tag).replace("_", "-").lower().split("-")
        code = ALIASES.get(parts[0], parts[0])
        if code in chat_speech.BY_CODE:
            return chat_speech.DEFAULT_LANGUAGE if code in editions.languages_left_out(by_itself=True) else code
    return chat_speech.DEFAULT_LANGUAGE


@lru_cache(maxsize=1)
def system_language_tags() -> tuple[str, ...]:
    """The system's preferred languages, once per engine (``FIRE_SYSTEM_LANGUAGES``, comma-separated, stands in)."""
    override = os.environ.get("FIRE_SYSTEM_LANGUAGES")
    if override is not None:
        return tuple(t.strip() for t in override.split(",") if t.strip())
    return tuple(sense_mac().get("languages") or ())


def _chosen_language(speech) -> str | None:
    """The chats' language the user chose ("All chats"), or None when they never chose one."""
    state = getattr(speech, "_state", None)
    default = state.get("default") if isinstance(state, dict) else None
    language = default.get("language") if isinstance(default, dict) else None
    return chat_speech.offered(language) if isinstance(language, str) and language else None


def mount(app, listing: Callable[[], Awaitable[list[dict]]],
          connect: Callable[[str], Awaitable[tuple[int, dict]]] | None = None,
          from_outside: Callable[[], bool] = lambda: False) -> None:
    """``listing``: the homes as ``/api/homes`` lists them (to tell a fresh install). ``connect``: what
    ``/api/homes/<id>/connect`` does. ``from_outside``: the person's own AI is setting Fire up (outside_setup.py), so
    setup's page doesn't open by itself."""
    from fire_engine import command_line_tools, language_addon

    command_line_tools.mount(app)
    language_addon.mount(app)
    # Whether setup's choice was saved before this engine started (a later launch never opens it by itself again).
    saved_before = remembered() is not None
    threading.Thread(target=_measure_runtimes, name="first-run-sizes", daemon=True).start()

    @app.get("/api/first-run")
    async def first_run(request: Request, pipeline: str | None = None, memoryGb: float | None = None):
        speech = getattr(request.app.state, "chat_speech", None)
        homes = await listing()
        chosen = _chosen_language(speech)

        def recommendations():
            # A native probe is only needed when the box can appear in these recommendations.
            return plan(sense_mac(), pipeline=pipeline, chosen_language=chosen, memory_gb=memoryGb)

        answer = await asyncio.to_thread(recommendations)
        return {**answer, "edition": editions.current(), "voiceChoices": editions.choices() if editions.current() == "alpha" else None,
                "manualModels": (remembered() or {}).get("models"), "fresh": not from_outside() and is_fresh(homes, saved_before=saved_before),
                "speechLanguage": speech.default_language() if speech is not None else chat_speech.DEFAULT_LANGUAGE}

    @app.post("/api/first-run/language")
    async def first_run_language(request: Request):
        """The chooser's {"need": [...], "nice": [...], "level"?: id, "budgetGb"?, "models"?}: the languages kept for next
        time. Never a chat's language or voice (the module's notes)."""
        try:
            body = await request.json()
        except Exception:
            body = None
        if not isinstance(body, dict) or not isinstance(body.get("need"), list):
            return JSONResponse({"ok": False, "error": 'Send {"need": [...], "nice": [...]}.'}, status_code=400)
        add_on = body.get("languageAddOn")
        if add_on is not None and type(add_on) is not bool:
            raise HTTPException(422, "Invalid language add-on")
        with language_addon.as_if(add_on):
            known = {row["id"] for row in chooser_languages()}
        need = _groups(body["need"], known)
        level = body.get("level") if body.get("level") in {item["id"] for item in box_catalog.levels()} else None
        budget = body.get("budgetGb")
        if budget is not None and not valid_budget(budget):
            raise HTTPException(422, "Invalid RAM allowance")
        models = body.get("models")
        if models is not None and not (isinstance(models, list) and all(isinstance(i, str) for i in models)):
            raise HTTPException(422, "Invalid model selection")
        remember(need, [g for g in _groups(body.get("nice") or [], known) if g not in need], level, budget, models)
        if add_on is not None and language_addon.codes():
            language_addon.keep(add_on)  # kept as ticked; the press turns it on (/api/first-run/start)
        return {"ok": True}

    @app.post("/api/first-run/start")
    async def first_run_start(request: Request):
        """Setup's one press, {"home"?: "<app id>", "boxes"?: ["<box id>", ...], "languageAddOn"?: bool}: these voices start downloading
        (listening first, then the light voice, then the rest) and this app connects, and no other. Before it, Fire
        sends nothing to an app, changes no app's settings and downloads no voice. ``boxes`` left out starts none;
        an empty list starts the first ones (listening and the light voice)."""
        origin = request.headers.get("origin")
        if (request.headers.get("x-fire-action") != "1" or "authorization" in request.headers
                or request.url.hostname not in ("127.0.0.1", "localhost", "::1", "testserver")
                or (origin and origin != str(request.base_url).rstrip("/"))):
            return JSONResponse({"error": "Use setup’s button."}, status_code=403)
        try:
            body = await request.json()
        except ValueError:
            body = None
        home, boxes = (body.get("home"), body.get("boxes")) if isinstance(body, dict) else (0, None)
        if not (home is None or isinstance(home, str)) or not (
                boxes is None or (isinstance(boxes, list) and all(isinstance(i, str) for i in boxes))):
            return JSONResponse({"error": 'Send {"home": "<app>", "boxes": ["<box>", ...]}.'}, status_code=400)
        if type(body.get("languageAddOn")) is bool and language_addon.codes():  # before the first boxes are picked
            language_addon.keep(body["languageAddOn"], on=body["languageAddOn"])
        start = getattr(request.app.state, "start_voice_boxes", None)
        rows = await start(boxes) if boxes is not None and start is not None else []
        status, joined = await connect(home) if home and connect is not None else (200, None)
        return JSONResponse({"ok": status == 200 and not any(row.get("error") for row in rows),
                             "home": joined, "boxes": rows}, status_code=status)

    # A plain def: FastAPI answers it on a worker thread, so a slow answer never holds the engine's other requests.
    # This includes the Windows Fish loader check when the chooser reads the catalog.
    @app.get("/api/first-run/chooser")
    def first_run_chooser(request: Request, need: str | None = None, nice: str | None = None,
                                mode: str = "optimize", picked: str | None = None, pipeline: str | None = None,
                                memoryGb: float | None = None, level: str | None = None, budgetGb: float | None = None, inventory: bool = True,
                                voice: str | None = None, addOn: bool | None = None):
        """``voice``: alpha's Light or Better, whole (``setup_pick``), instead of a pick of boxes. ``addOn``: with the
        language add-on or without; left out, as it is ticked when setup opens."""
        if budgetGb is not None and not valid_budget(budgetGb):
            raise HTTPException(422, "Invalid RAM allowance")
        speech = getattr(request.app.state, "chat_speech", None)
        mac, chosen = sense_mac(), None
        add_on = language_addon.ticked(mac.get("languages")) if addOn is None else addOn
        with language_addon.as_if(add_on if language_addon.codes() else None):
            if speech is not None:
                chosen = _chosen_language(speech)
            if voice is not None and editions.current() == "alpha":
                try:
                    answer = setup_pick(voice, mac, chosen_language=chosen, memory_gb=memoryGb)
                except KeyError:
                    raise HTTPException(404, "Unknown voice") from None
            else:
                answer = chooser(mac, need=need.split(",") if need is not None else None,
                       nice=nice.split(",") if nice is not None else ([] if need is not None else None), mode=mode,
                       picked=[i for i in picked.split(",") if i] if picked is not None else None, pipeline=pipeline, memory_gb=memoryGb,
                       chosen_language=chosen, level=level, budget_gb=budgetGb, inventory=inventory)
            if editions.current() != "alpha":
                return answer
            return {**answer, "firstBoxes": first_boxes(), "languageAddOn": language_addon.view(mac.get("languages"))}


__all__ = ["EARS_ORDER", "SETS", "VOICE_ORDER", "WELCOME", "chooser", "chooser_languages",
           "is_fresh", "mount", "parse_languages", "plan", "remember", "remembered", "sense_mac", "set_for"]
