"""Fail a release when what differs between platforms is not stated for every platform.

AGENTS.md: what differs between platforms is data, with an entry for every platform or the reason there is none.
engine/fire_engine/platform_data.json holds it: each voice box's recipe, each environment's lock and words, the layers'
locks, the mic's capture switches, the wait between a paste and Enter in a terminal. For every item and every platform in desktop_platform.PLATFORM_KEYS it needs a
cell: its data, or {"reason": code} with the code in "reasons".

Fire is the same on every system. The only reason for a difference is that the maker or the hardware makes it
impossible, with the maker's page and the day it was last checked. "Not tried" and "not built" are open work: the
entries that are open today stand in OPEN_WORK below, which only gets shorter. This reports, one line each:

* a platform left out or added (an item without a cell, a cell for a platform Fire doesn't build for);
* a reason that is empty, unknown, unused, or on a cell that also holds data;
* a reason whose kind is not impossible (with its sources and date), internal (an environment the user never sees, and
  why it makes no difference) or open; an open one on an entry OPEN_WORK doesn't name; a name there that is closed;
* a path that points nowhere (a recipe, a lock, a layer's input), a recipe that names another item (id, environment
  with no lock on that platform), a Windows lock on a Linux row (a desktop path outside its own platform's folder);
* a variant the source supports and the data omits: the CUDA lock of an environment desktop_gpu.PROFILES builds for x64,
  a native program a box runs that apps/desktop/scripts/native-pins.json doesn't pin for the platform (the box then
  needs "blocked"), a uv pin per desktop platform;
* a GPU reading (gpuReading) that names a reader machine_readings doesn't have, or no words for a machine none of its
  readers reads, or words that name another system (a Windows or Linux user is never told about a Mac's tool).

usage: check_platform_data.py [--repo DIR]   (DIR: the repo whose data files are read; the constants come from this one)
       check_platform_data.py --weekly [--repo DIR]
The parts of the voice loop have a check of their own, run from here: check_speech_parts.py.
Exit 0: complete. Exit 1: faults. Nothing is read from the network or the machine: only the repo's files.
--weekly prints what is impossible today, the longest unchecked first: open each address, then write today's date in
"checked", or, when it has become possible, build it. It never fails a release.
"""
from __future__ import annotations

import json
import re
import sys
from datetime import date, timedelta
from pathlib import Path
from urllib.parse import urlparse

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[1]
# The capture switches the page's getUserMedia request takes from /api/intake-config.
CAPTURE_SWITCHES = ("echo_cancellation", "noise_suppression", "auto_gain")
# How a message goes into an agent's terminal: what terminal_agents.send reads, and each value's type.
TERMINAL_PASTE = {"settleMs": int, "bytesPerMs": int, "keyReaderMsPerCharacter": int, "returnsForNewlines": bool}

#: The open work: every entry that differs because nobody has tried or built it yet. It only gets shorter: close one,
#: then take its line out. Never add one (engine/tests/test_platform_data.py holds the list as it was on 26 December 2026;
#: Fire for Windows on ARM, a platform since 30 December, came with the ones its x64 build had, and the ARM ones Linux had).
OPEN_WORK = (
    # Setup's Get for Orca, to be pressed once for real: its deb, its rpm and its AppImage each open their own way.
    "installers.apps.orca.linux-x64",
    "installers.apps.orca.linux-arm64",
    # Fire's live connection and host switch know only Orca's Mac bundle.
    "orcaHost.win-x64",
    "orcaHost.win-arm64",
    "orcaHost.linux-x64",
    "orcaHost.linux-arm64",
    # Where agents installed with Hermes's own Node land on Windows, to be seen on a real install.
    "updates.hermes-codex.win-x64",
    "updates.hermes-claude.win-x64",
    "updates.hermes-gemini.win-x64",
    "updates.hermes-codex.win-arm64",
    "updates.hermes-claude.win-arm64",
    "updates.hermes-gemini.win-arm64",
    # PyTorch publishes both builds for ARM64; the locks, and a run on an NVIDIA ARM64 machine, are missing.
    "runtimes.chatterbox.linux-arm64.cuda",
    "runtimes.voxcpm2.linux-arm64.cuda",
    "runtimes.chatterbox.win-arm64.cuda",
    "runtimes.voxcpm2.win-arm64.cuda",
    # speech.cpp releases no Linux ARM64 build, and documents building it from source.
    "boxes.fish.linux-arm64.blocked",
    "boxes.fish.win-arm64.blocked",
    # The Mac reads its GPU only through mactop, which the user has to install.
    "gpuReading.mac-arm64.none",
)
#: Apps setup offers without their size: each still has to be measured there. This only gets shorter.
UNMEASURED = (
    # Hermes's installer stopped on the Windows machine with an ARM chip, building a part of its own; an Intel one is needed.
    "installers.apps.hermes.win-x64",
    "installers.apps.hermes.win-arm64",
    "installers.apps.hermes.linux-x64",
)
KINDS = {"impossible": {"kind", "text", "sources", "checked"}, "internal": {"kind", "text", "why"}, "open": {"kind", "text"}}
#: The only entries an internal reason may stand on: an environment, which the user never chooses or sees.
INTERNAL = re.compile(r"runtimes\.[^.]+\.[^.]+")


def _load(repo: Path):
    engine = str(repo / "engine")
    if engine not in sys.path:
        sys.path.insert(0, engine)
    from fire_engine import desktop_gpu, desktop_platform, editions, machine_readings
    from fire_engine.boxes import layout, libraries, recipes
    return desktop_gpu, desktop_platform, layout, libraries, recipes, machine_readings, editions


def _cuda_platforms(desktop_gpu, venv: str, platforms) -> set[str]:
    """The platforms desktop_gpu.profile would give this environment's CUDA lock to, on a machine with the newest
    driver: what the source supports, whatever the data says."""
    saved = desktop_gpu.driver_version
    desktop_gpu.driver_version = lambda: 10**9
    try:
        return {p for p in platforms if desktop_gpu.profile(venv, p)[0].endswith("-cuda")}
    finally:
        desktop_gpu.driver_version = saved


def _day(text) -> date | None:
    """The day a reason was last checked; None for no date, or one still to come (a day's room for time zones)."""
    try:
        day = date.fromisoformat(text)
    except (TypeError, ValueError):
        return None
    return day if day <= date.today() + timedelta(days=1) else None


class Check:
    def __init__(self, repo: Path, data: dict | None = None):
        self.repo = Path(repo)
        self.fire = self.repo / "engine" / "fire_engine"
        self.data = data if data is not None else json.loads((self.fire / "platform_data.json").read_text("utf-8"))
        self.faults: list[str] = []
        self.used_reasons: dict[str, list[str]] = {}  # code: the entries that give it
        (self.gpu, self.desktop_platform, self.layout, self.libraries, self.recipes,
         self.readings, editions) = _load(REPO)  # the code's own constants
        self.platforms = tuple(self.desktop_platform.PLATFORM_KEYS)
        # A tree with none of the dev edition's files (the public repository, an alpha payload's source) leaves out
        # the dev-only boxes' recipes on purpose (engine/fire_engine/editions.json): their cells are read for their
        # shape and reasons only, and a lock no recipe in this tree runs anywhere is theirs. A full checkout is
        # checked in full.
        self.alpha_tree = not any((self.repo / path).is_file() for path in editions.dev_only_files())
        self.dev_boxes = editions.dev_only_boxes() if self.alpha_tree else frozenset()

    def fault(self, text: str) -> None:
        self.faults.append(text)

    # ── the shape of a cell ──────────────────────────────────────────────────────────────────────────────────────
    def reason_code(self, where: str, code) -> bool:
        reasons = self.data.get("reasons")
        if not isinstance(code, str) or not code.strip() or code not in reasons:
            self.fault(f"{where}: unknown reason {code!r}")
            return False
        entry = where.removesuffix(".reason")
        self.used_reasons.setdefault(code, []).append(entry)
        kind = reasons[code].get("kind") if isinstance(reasons[code], dict) else None
        if kind == "open" and entry not in OPEN_WORK:
            self.fault(f"{entry}: {code} is open work, not a reason: Fire is the same on every system. Build and try it, "
                       f"or show at the maker's own page that it is impossible")
        if kind == "internal" and not INTERNAL.fullmatch(entry):
            self.fault(f"{entry}: {code} is internal, and a user can meet this entry")
        return True

    def cells(self, where: str, node) -> dict:
        """The cells of an item, once every platform has exactly one."""
        if not isinstance(node, dict):
            self.fault(f"{where}: not a table of platforms")
            return {}
        for missing in [p for p in self.platforms if p not in node]:
            self.fault(f"{where}: no entry for {missing} (add its data, or {{\"reason\": ...}})")
        for extra in [p for p in node if p not in self.platforms]:
            self.fault(f"{where}: an entry for {extra}, which Fire doesn't build for")
        return {p: c for p, c in node.items() if p in self.platforms}

    def is_gap(self, where: str, cell) -> bool:
        """True for a cell that is only a reason (and a known one)."""
        if not isinstance(cell, dict):
            self.fault(f"{where}: an entry is a table")
            return False
        if "reason" in cell:
            if set(cell) != {"reason"}:
                self.fault(f"{where}: a reason and data together; keep the data, or only the reason")
                return False
            self.reason_code(where, cell["reason"])
            return True
        return False

    def path(self, where: str, relative, *, platform: str | None = None) -> Path | None:
        if not isinstance(relative, str) or not relative.strip():
            self.fault(f"{where}: no path")
            return None
        found = (self.fire / relative).resolve()
        if not found.is_file() or found.stat().st_size == 0:
            self.fault(f"{where}: {relative} is not a file in the repo")
            return None
        if platform is not None:
            segments = Path(relative).parts
            own = ("desktop", platform)
            if self.data["platforms"][platform]["desktop"]:
                if own not in list(zip(segments, segments[1:])):
                    self.fault(f"{where}: {relative} is outside {platform}'s own folder (locks/desktop/{platform}/)")
            elif "desktop" in segments:
                self.fault(f"{where}: {relative} is a desktop file on {platform}")
        return found

    # ── the families ─────────────────────────────────────────────────────────────────────────────────────────────
    def top(self) -> None:
        data = self.data
        declared = data.get("platforms")
        if not isinstance(declared, dict) or tuple(declared) != self.platforms:
            self.fault(f"platforms: must be exactly {list(self.platforms)} in that order, not "
                       f"{list(declared) if isinstance(declared, dict) else declared!r}")
            data["platforms"] = {p: {"desktop": p != "mac-arm64"} for p in self.platforms}
        else:
            for platform, row in declared.items():
                if not isinstance(row, dict) or not isinstance(row.get("desktop"), bool):
                    self.fault(f"platforms.{platform}: needs {{\"desktop\": true or false}}")
                    row = declared[platform] = {"desktop": platform != "mac-arm64"}
        reasons = data.get("reasons")
        if not isinstance(reasons, dict):
            self.fault("reasons: missing")
            data["reasons"] = {}
            return
        for code, reason in reasons.items():
            self.reason(f"reasons.{code}", reason)

    def reason(self, where: str, reason) -> None:
        """A reason: its words, its kind, and what that kind has to show."""
        if not isinstance(reason, dict) or reason.get("kind") not in KINDS:
            self.fault(f"{where}: needs its words (text) and a kind: {', '.join(KINDS)}")
            return
        kind = reason["kind"]
        if set(reason) != KINDS[kind]:
            self.fault(f"{where}: {kind} needs exactly {sorted(KINDS[kind])}, not {sorted(reason)}")
        for key in ("text", "why"):
            if key in reason:
                text = reason[key]
                if not isinstance(text, str) or not text.strip() or "\n" in text or len(text) > 200:
                    self.fault(f"{where}.{key}: one short line of words, not {text!r}")
        if kind != "impossible":
            return
        sources = reason.get("sources")
        if not isinstance(sources, list) or not sources or not all(
                isinstance(s, str) and urlparse(s).scheme == "https" and urlparse(s).hostname for s in sources):
            self.fault(f"{where}.sources: the maker's own pages that say so, as https addresses, not {sources!r}")
        if _day(reason.get("checked")) is None:
            self.fault(f"{where}.checked: the day its sources were last opened (2026-12-26), not {reason.get('checked')!r}")

    def native_pins(self) -> dict:
        path = self.repo / "apps" / "desktop" / "scripts" / "native-pins.json"
        try:
            return json.loads(path.read_text("utf-8"))
        except (OSError, ValueError):
            self.fault("apps/desktop/scripts/native-pins.json: unreadable")
            return {}

    def uv(self) -> None:
        pins = self.fire / "boxes" / "uv-desktop.json"
        try:
            have = json.loads(pins.read_text("utf-8"))
        except (OSError, ValueError):
            self.fault("boxes/uv-desktop.json: unreadable")
            have = {}
        for platform in self.platforms:
            if self.data["platforms"][platform]["desktop"]:
                if platform not in have:
                    self.fault(f"uv: no pin for {platform} in boxes/uv-desktop.json")
            elif not (self.fire / "boxes" / "uv.json").is_file():
                self.fault(f"uv: no pin for {platform} (boxes/uv.json)")

    def runtimes(self) -> dict:
        """-> {platform: {venv: has a lock}}"""
        runtimes = self.data.get("runtimes")
        if not isinstance(runtimes, dict):
            self.fault("runtimes: missing")
            return {}
        names = set(self.layout.Layout.for_engine({}, engine=self.repo / "engine").venvs)
        if set(runtimes) != names:
            self.fault(f"runtimes: environments {sorted(set(runtimes) ^ names)} differ from layout.py's {sorted(names)}")
        has = {p: {} for p in self.platforms}
        for venv, node in runtimes.items():
            for platform, cell in self.cells(f"runtimes.{venv}", node).items():
                where = f"runtimes.{venv}.{platform}"
                if self.is_gap(where, cell):
                    has[platform][venv] = False
                    continue
                has[platform][venv] = True
                self.path(f"{where}.lock", cell.get("lock"), platform=platform)
                if ("chip" in cell) != ("python" in cell):
                    self.fault(f"{where}: \"chip\" and \"python\" go together (the kind of processor, and uv's name of its Python)")
                label = cell.get("label")
                if label is not None and (not isinstance(label, str) or not label.strip() or "\n" in label
                                          or label == venv or "/" in label or "\\" in label):
                    self.fault(f"{where}.label: words for the receipt, never an id or a folder: {label!r}")
                want = _cuda_platforms(self.gpu, venv, self.platforms)
                cuda = cell.get("cuda")
                if platform in want:
                    self.path(f"{where}.cuda", cuda, platform=platform) if isinstance(cuda, str) else self.fault(
                        f"{where}: desktop_gpu builds {venv} for CUDA on {platform}; add its \"cuda\" lock")
                elif cuda is not None:
                    if venv in self.gpu.PROFILES and self.data["platforms"][platform]["desktop"] \
                            and isinstance(cuda, dict):
                        self.is_gap(f"{where}.cuda", cuda)
                    else:
                        self.fault(f"{where}: a CUDA lock for {venv} on {platform}, which desktop_gpu doesn't build")
                elif venv in self.gpu.PROFILES and self.data["platforms"][platform]["desktop"]:
                    self.fault(f"{where}: no \"cuda\" entry for {platform} (a lock, or a reason it has none)")
        return has

    def boxes(self, has: dict) -> dict:
        """-> {platform: {venv a recipe there names}}"""
        boxes = self.data.get("boxes")
        if not isinstance(boxes, dict):
            self.fault("boxes: missing")
            return {}
        if set(boxes) != set(self.recipes.ORDER):
            self.fault(f"boxes: {sorted(set(boxes) ^ set(self.recipes.ORDER))} differ from recipes.ORDER")
        pins = self.native_pins()
        used = {p: set() for p in self.platforms}
        for box, node in boxes.items():
            for platform, cell in self.cells(f"boxes.{box}", node).items():
                where = f"boxes.{box}.{platform}"
                if self.is_gap(where, cell):
                    continue
                if box in self.dev_boxes:
                    if cell.get("blocked") is not None:
                        self.reason_code(f"{where}.blocked", cell["blocked"])
                    continue
                desktop = self.data["platforms"][platform]["desktop"]
                recipe_file = self.path(f"{where}.recipe", cell.get("recipe"))
                recipes_dir = self.fire / "boxes" / "recipes"
                base, overlay = recipes_dir / f"{box}.json", recipes_dir / "desktop" / f"{box}.json"
                expected = overlay if desktop and overlay.is_file() else base
                if recipe_file is not None:
                    if recipe_file != expected.resolve():
                        self.fault(f"{where}: {cell.get('recipe')} is not {platform}'s recipe "
                                   f"({expected.relative_to(self.fire).as_posix()})")
                    try:
                        recipe = json.loads(recipe_file.read_text("utf-8"))
                        venv = recipe["venv"]
                    except (OSError, ValueError, KeyError):
                        self.fault(f"{where}: {cell.get('recipe')} is not a recipe")
                        continue
                    if recipe.get("id") != box:
                        self.fault(f"{where}: {cell.get('recipe')} is the recipe of {recipe.get('id')!r}")
                    if not has.get(platform, {}).get(venv):
                        self.fault(f"{where}: its recipe runs on environment {venv!r}, which has no lock on {platform}")
                    used[platform].add(venv)
                    if "convert-parakeet" in recipe.get("steps", ()):
                        used[platform].add("convert")
                    if (own := cell.get("ownChip")) is not None:
                        chip = (self.data["runtimes"].get(own, {}).get(platform) or {}).get("chip")
                        if not has.get(platform, {}).get(own) or not chip or recipe["kind"] != "ears":
                            self.fault(f"{where}.ownChip: {own!r} is no listener's environment for another kind of chip on {platform}")
                        used[platform].add(own)
                needs = cell.get("pins", [])
                if not desktop and needs:
                    self.fault(f"{where}: native pins on {platform}, which has none")
                missing = [pin for pin in needs if pin not in pins.get(platform, {})]
                blocked = cell.get("blocked")
                if missing and blocked is None:
                    self.fault(f"{where}: it runs {missing} and native-pins.json pins none for {platform}; "
                               f"add \"blocked\" with its reason")
                if blocked is not None:
                    if not missing:
                        self.fault(f"{where}: blocked, but native-pins.json pins {needs} for {platform}")
                    self.reason_code(f"{where}.blocked", blocked)
        return used

    def venv_use(self, has: dict, used: dict) -> None:
        anywhere = set().union(*used.values()) if used else set()
        for platform, venvs in has.items():
            for venv, locked in venvs.items():
                if self.alpha_tree and venv not in anywhere:
                    continue  # only a dev-only box runs it, and this tree has none
                if locked and venv not in used.get(platform, ()):
                    self.fault(f"runtimes.{venv}.{platform}: a lock no recipe there runs on (give the reason it has none)")

    def layers(self) -> None:
        layers = self.data.get("layers")
        if not isinstance(layers, dict) or set(layers) != set(self.libraries.LAYERS):
            self.fault(f"layers: must be exactly {list(self.libraries.LAYERS)}")
            return
        for name, node in layers.items():
            for platform, cell in self.cells(f"layers.{name}", node).items():
                where = f"layers.{name}.{platform}"
                if self.is_gap(where, cell):
                    continue
                self.path(f"{where}.lock", cell.get("lock"), platform=platform)
                self.path(f"{where}.input", cell.get("input"))
                args = cell.get("uvArgs", [])
                if not isinstance(args, list) or not all(isinstance(a, str) and a for a in args):
                    self.fault(f"{where}.uvArgs: a list of words for uv")

    def installers(self) -> None:
        node = self.data.get("installers")
        if not isinstance(node, dict) or not {"scripts", "apps", "hosts"} <= set(node):
            self.fault("installers: needs scripts, apps and hosts")
            return
        hosts = node["hosts"]
        families = {}
        for platform, cell in self.cells("installers.scripts", node["scripts"]).items():
            where = f"installers.scripts.{platform}"
            if self.is_gap(where, cell):
                continue
            run = cell.get("run")
            if cell.get("family") not in ("posix", "win32") or not isinstance(cell.get("suffix"), str) \
                    or not cell["suffix"].strip():
                self.fault(f"{where}: needs a family (posix or win32) and a suffix")
            families[platform] = cell.get("family")
            if not isinstance(run, list) or not run or not all(isinstance(w, str) and w for w in run) \
                    or run.count("{script}") + run.count("{quiet-script}") != 1 or run.count("{execution-policy}") > 1:
                self.fault(f"{where}.run: a command with {{script}} once")
        try:
            acp = {row["id"]: row for row in json.loads(
                (self.repo / "engine" / "connections" / "acp" / "agents.json").read_text("utf-8"))["agents"]}
        except (OSError, ValueError, KeyError):
            self.fault("engine/connections/acp/agents.json: unreadable")
            acp = {}
        parts = node.get("needs") or {}
        self.system_parts(parts)
        for app, entry in node["apps"].items():
            if not isinstance(entry, dict) or not isinstance(entry.get("what"), str) or not entry["what"].strip():
                self.fault(f"installers.apps.{app}: needs words in \"what\"")
                continue
            cells = dict(self.cells(f"installers.apps.{app}", entry.get("platforms")))
            for chip, cell in (entry.get("source") or {}).items():
                if chip in self.platforms:
                    self.fault(f"installers.apps.{app}.source.{chip}: a shipped platform belongs in platforms")
                elif not (isinstance(cell, dict) and cell.get("kind") in ("desktop", "release")):
                    self.fault(f"installers.apps.{app}.source.{chip}: a source-run entry is a desktop installer or a release")
                else:
                    cells[chip] = cell
            for platform, cell in cells.items():
                where = f"installers.apps.{app}.{platform}"
                if isinstance(cell, dict) and set(cell) == {"reason"}:
                    self.is_gap(where, cell)
                    continue
                if not isinstance(cell, dict):
                    self.fault(f"{where}: an entry is a table")
                    continue
                offered = cell.get("offered", True)
                if not isinstance(offered, bool):
                    self.fault(f"{where}.offered: true or false")
                if offered is False:
                    self.reason_code(f"{where}.reason", cell.get("reason"))
                elif "reason" in cell:
                    self.fault(f"{where}: a reason on an app setup offers")
                if "mb" in cell and not (isinstance(cell["mb"], int) and cell["mb"] > 0):
                    self.fault(f"{where}.mb: a size in MB")
                if platform in self.platforms and offered and ("mb" in cell) == (where in UNMEASURED):
                    self.fault(f"{where}.mb: " + ("measured, so take it off UNMEASURED" if "mb" in cell else "setup shows an app's size beside Get on every system: measure it"))
                self.needs(f"{where}.needs", cell.get("needs", []), parts)
                self.needs(f"{where}.earlier.needs", cell.get("earlier", {}).get("needs", []), parts)
                if cell.get("kind") == "script":
                    url = cell.get("url")
                    if url == "acp":
                        url = (acp.get(app, {}).get("installer") or {}).get(families.get(platform))
                        if not url:
                            self.fault(f"{where}: the ACP table has no {families.get(platform)} installer for {app}")
                    if not all(isinstance(word, str) and word for word in cell.get("args", [])) \
                            or not isinstance(cell.get("seconds", 1), int):
                        self.fault(f"{where}: args are words for the script, seconds is how long it may take")
                    parsed = urlparse(url if isinstance(url, str) else "")
                    if parsed.scheme != "https" or parsed.hostname not in hosts:
                        self.fault(f"{where}: {url!r} is not an https address on a known host {hosts}")
                elif cell.get("kind") == "release":
                    # A program from the maker's own GitHub release, checked against GitHub's checksum (release_app.py).
                    if not re.fullmatch(r"[\w.-]+/[\w.-]+", str(cell.get("repo"))) \
                            or not re.fullmatch(r"[\w.-]+", str(cell.get("program") or "")):
                        self.fault(f"{where}: a release names its repo (owner/name) and its program")
                    try:
                        re.compile(cell.get("asset"))
                    except (re.error, TypeError):
                        self.fault(f"{where}.asset: not a pattern")
                elif cell.get("kind") == "desktop":
                    if not re.fullmatch(r"latest[a-z0-9-]*\.yml", str(cell.get("index"))):
                        self.fault(f"{where}.index: the release's own list of its files (latest….yml)")
                    assets = cell.get("assets")
                    if not isinstance(assets, dict) or not assets or not set(assets) <= {"dmg", "setup", "deb", "rpm", "appimage"}:
                        self.fault(f"{where}.assets: release assets by kind (dmg, setup, deb, rpm, appimage)")
                    else:
                        for kind, pattern in assets.items():
                            try:
                                re.compile(pattern)
                            except (re.error, TypeError):
                                self.fault(f"{where}.assets.{kind}: not a pattern")
                else:
                    self.fault(f"{where}: kind is script, release or desktop")

    def system_parts(self, parts) -> None:
        """The parts of the system an app may need (installers.needs): what tells it is here, and its own maker's signed installer."""
        for key, part in (parts or {}).items():
            words = ("name", "maker", "run")
            if not isinstance(part, dict) or not all(isinstance(part.get(word), str) and part[word].strip() for word in words) \
                    or not (isinstance(part.get("libraries"), list) and part["libraries"]) or not str(part.get("from")).startswith("https://") \
                    or not (isinstance(part.get("mb"), int) and part["mb"] > 0):
                self.fault(f"installers.needs.{key}: its name, the libraries that tell it is here, its maker's https installer "
                           "(from), who signed that (maker), how it runs (run) and a size in MB")

    def needs(self, where, needs, parts) -> None:
        """What an app or its installer needs first and Fire brings (fire_engine/needed.py): each from its own maker, checked."""
        for need in needs if isinstance(needs, list) else ():
            if isinstance(need, str) and need not in parts:
                self.fault(f"{where}: {need!r} isn't in installers.needs")
        needs = [need for need in needs if not isinstance(need, str)] if isinstance(needs, list) else needs
        if not isinstance(needs, list) or not all(isinstance(need, dict) for need in needs):
            self.fault(f"{where}: a list of what the installer needs")
            return
        for at, need in enumerate(needs):
            here = f"{where}[{at}]"
            if not all(re.fullmatch(r"[\w. -]+", str(need.get(word) or "")) for word in ("name", "program", "folder")) \
                    or not (isinstance(need.get("mb"), int) and need["mb"] > 0):
                self.fault(f"{here}: its name as the person reads it, a program, the folder its files go in, and a size in MB")
            if "setting" in need:  # told by the app's own settings file, in its home
                if not str(need.get("home") or "").startswith("~/"):
                    self.fault(f"{here}.home: the app's own folder in the user's home")
            elif not re.fullmatch(r"\d+(\.\d+){2}", str(need.get("version"))):
                self.fault(f"{here}.version: the oldest one that will do (x.y.z)")
            if "repo" in need:
                if not re.fullmatch(r"[\w.-]+/[\w.-]+", str(need["repo"])):
                    self.fault(f"{here}.repo: owner/name")
            elif not (str(need.get("from")).startswith("https://") and str(need["from"]).endswith("/") and need.get("sums")):
                self.fault(f"{here}: its maker's https folder (from) and the list of checksums there (sums)")
            files = need.get("files")
            try:
                if set(files) != {"x64", "arm64"}:
                    raise TypeError
                for pattern in files.values():
                    re.compile(pattern)
            except (re.error, TypeError):
                self.fault(f"{here}.files: a file name's pattern for x64 and for arm64")

    def orca_host(self) -> None:
        """Where Fire keeps Orca's headless server and hands the profile to Orca's app: ``{"keeps": "headless"}``."""
        for platform, cell in self.cells("orcaHost", self.data.get("orcaHost")).items():
            where = f"orcaHost.{platform}"
            if not self.is_gap(where, cell) and cell != {"keeps": "headless"}:
                self.fault(f"{where}: {{\"keeps\": \"headless\"}} or a reason")

    def desktop_apps(self) -> None:
        """An app whose desktop app its maker doesn't make for every system: ``{"app": its name}`` or a reason."""
        node = self.data.get("desktopApps")
        if not isinstance(node, dict):
            self.fault("desktopApps: missing")
            return
        for app, cells in node.items():
            for platform, cell in self.cells(f"desktopApps.{app}", cells).items():
                where = f"desktopApps.{app}.{platform}"
                if not self.is_gap(where, cell) and (not isinstance(cell, dict) or set(cell) != {"app"}
                                                     or not isinstance(cell["app"], str) or not cell["app"].strip()):
                    self.fault(f"{where}: {{\"app\": its name}} or a reason")

    #: How Settings › Updates finds an app (connected_updates._discover).
    UPDATE_FINDS = ("app", "command", "hermes")

    def updates(self) -> None:
        """How Settings › Updates finds each app it lists, per platform: ``{"found": one of UPDATE_FINDS}`` or a
        reason. engine/tests/test_connected_updates.py holds the list to the Updates page's and finds each one."""
        node = self.data.get("updates")
        if not isinstance(node, dict) or not node:
            self.fault("updates: missing (each app Settings › Updates lists, per platform)")
            return
        for app, cells in node.items():
            for platform, cell in self.cells(f"updates.{app}", cells).items():
                where = f"updates.{app}.{platform}"
                if not self.is_gap(where, cell) and (not isinstance(cell, dict) or set(cell) != {"found"}
                                                     or cell["found"] not in self.UPDATE_FINDS):
                    self.fault(f"{where}: {{\"found\": one of {list(self.UPDATE_FINDS)}}} or a reason")

    #: Words that name a system, by the platforms that may hear them.
    SYSTEM_WORDS = {r"\bMac\b|\bmacOS\b|\bmactop\b|\bApple\b": ("mac-arm64",), r"\bWindows\b": ("win-x64",),
                    r"\bLinux\b": ("linux-x64", "linux-arm64")}

    def gpu_reading(self) -> None:
        """The GPU readers each platform tries, in order (``readers``: names machine_readings.GPU_READERS has), and the
        reason it gives when none of them reads this machine (``none``), in words that never name another system."""
        known = set(self.readings.GPU_READERS)
        for platform, cell in self.cells("gpuReading", self.data.get("gpuReading")).items():
            where = f"gpuReading.{platform}"
            if self.is_gap(where, cell):
                code = cell.get("reason")
            elif not isinstance(cell, dict):
                continue
            else:
                if set(cell) != {"readers", "none"}:
                    self.fault(f"{where}: {{\"readers\": [...], \"none\": reason}} or a reason")
                readers = cell.get("readers")
                if not isinstance(readers, list) or not readers or not all(isinstance(r, str) for r in readers) \
                        or len(set(readers)) != len(readers) or not set(readers) <= known:
                    self.fault(f"{where}.readers: a list of readers machine_readings has ({sorted(known)}), not "
                               f"{readers!r}")
                code = cell.get("none")
                if not self.reason_code(f"{where}.none", code):
                    continue
            words = self.data.get("reasons", {}).get(code)
            text = words.get("text") if isinstance(words, dict) else None
            if not isinstance(text, str):
                continue
            for system, platforms in self.SYSTEM_WORDS.items():
                if platform not in platforms and re.search(system, text):
                    self.fault(f"{where}: its words name another system ({text!r})")

    def capture(self) -> None:
        """What the page asks the browser's audio processing for (``/api/intake-config``): the three switches, each a
        boolean, on every platform. The turn-end rule is the same everywhere; only what the capture hands it differs."""
        for platform, cell in self.cells("capture", self.data.get("capture")).items():
            where = f"capture.{platform}"
            if self.is_gap(where, cell):
                continue
            if not isinstance(cell, dict) or set(cell) != set(CAPTURE_SWITCHES) \
                    or not all(isinstance(cell[k], bool) for k in CAPTURE_SWITCHES):
                self.fault(f"{where}: needs exactly {list(CAPTURE_SWITCHES)}, each true or false")

    def terminal_paste(self) -> None:
        """How a message goes into an agent's terminal (terminal_agents.send): Orca's numbers for each system."""
        for platform, cell in self.cells("terminalPaste", self.data.get("terminalPaste")).items():
            where = f"terminalPaste.{platform}"
            if self.is_gap(where, cell):
                self.fault(f"{where}: a message is typed on every system, so it needs its numbers, not a reason")
            elif not isinstance(cell, dict) or {k: type(v) for k, v in cell.items()} != TERMINAL_PASTE \
                    or cell["bytesPerMs"] < 1 or cell["settleMs"] < 0 or cell["keyReaderMsPerCharacter"] < 0:
                self.fault(f"{where}: needs exactly {list(TERMINAL_PASTE)}: whole numbers of 0 or more (bytesPerMs 1 or "
                           "more) and true or false")

    def run(self) -> list[str]:
        self.top()
        has = self.runtimes()
        used = self.boxes(has)
        self.venv_use(has, used)
        self.layers()
        self.installers()
        self.orca_host()
        self.desktop_apps()
        self.gpu_reading()
        self.capture()
        self.terminal_paste()
        self.updates()
        self.uv()
        self.finish()
        return self.faults

    def finish(self) -> None:
        reasons = self.data.get("reasons", {})
        for code in sorted(set(reasons) - set(self.used_reasons)):
            self.fault(f"reasons.{code}: no entry uses it")
        still = {entry for code, entries in self.used_reasons.items() for entry in entries
                 if isinstance(reasons.get(code), dict) and reasons[code].get("kind") == "open"}
        for entry in OPEN_WORK:
            if entry not in still:
                self.fault(f"{entry}: no longer open; take it out of OPEN_WORK in tools/release/check_platform_data.py")

    def weekly(self) -> list[str]:
        """What is impossible today, the longest unchecked first: the day, the entries, the words, each address."""
        self.run()
        rows = [(reason["checked"], code, reason) for code, reason in self.data["reasons"].items()
                if isinstance(reason, dict) and reason.get("kind") == "impossible" and _day(reason.get("checked"))]
        return [f"{checked}  {code}: {reason['text']}\n" + "".join(
            f"            {line}\n" for line in (", ".join(self.used_reasons.get(code, ())), *reason["sources"]))
            for checked, code, reason in sorted(rows, key=lambda row: row[:2])]


def check(repo: Path = REPO, data: dict | None = None) -> list[str]:
    return Check(repo, data).run()


def main(argv: list[str]) -> int:
    repo = Path(argv[argv.index("--repo") + 1]) if "--repo" in argv else REPO
    if "--weekly" in argv:
        print("\n".join(Check(repo).weekly()), end="")
        return 0
    def refused(name: str, faults: list[str]) -> bool:
        for line in faults:
            print(line)
        if faults:
            print(f"{len(faults)} fault(s) in engine/fire_engine/{name}", file=sys.stderr)
        return bool(faults)

    if refused("platform_data.json", check(repo)):
        return 1
    print("platform data: every item has an entry or a reason on every platform")
    sys.path.insert(0, str(HERE))
    from check_speech_parts import Speech
    speech = Speech(repo)
    if refused("speech_parts.json", speech.run()):
        return 1
    print("\n".join(["speech parts: every part has its entry. Not known, for want of a time or of such a machine:", *speech.unknown()]))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
