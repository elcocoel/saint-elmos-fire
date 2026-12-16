"""Every voice box, ears and voices, built or coming, as one catalog the first run's chooser reads . The person
picks the languages they need and the ones that are nice to have; that meets the machine's memory and gives the
options for both transcriber and voice generator. They can download all, mix and match, or press 'optimize for me'
for the best set for their selections.

The data is ``box_catalog.json`` (its "about" says what each field is). What the engine knows better wins over it:

- **built**: the entry says so *and* the engine serves the box (a Voice settings row, ``voice_boxes.BY_ID``). An entry
  whose box isn't served yet is "coming": shown, never downloaded or picked. So the chooser works today and fills in as
  the other workers' boxes land (VoxCPM2, KittenTTS 2 mini, Fish Audio Drama 3; Unified and Whisper with the ears).
- **installed**: the box's own check (its receipt), as Voice settings reads it.
- **download**: a built box's recipe (``fire_engine/boxes/recipes``) is what its Download fetches.

**Optimize for me** (``optimize``): the best ears and voice that cover every "need" language first, then as many "nice"
ones as fit, preferring quality and then speed. For each language, in the order given, the pairs of built ears and
voice that cover it are tried best first: by the language's grade (ears, then voice), then each box's quality rank,
then speed. A need language takes the first pair that fits with what is already picked, else the pair that comes
closest (a need is a need; the fit is a guide, never a lock). A nice language is covered only by a pair that fits; boxes
already picked cover it at no cost.

**What fits** is the usage level the person picks (how much of the machine they are willing to use, as a
few steps: conservative, medium, big, unlimited; ``devices.mac.levels``), a share of the Mac's memory; medium is the
voice-box line (``voice_boxes.lock_reason``: half). It is counted the way the recogniser matrix counts it: what is
loaded at once is the engine, the heaviest ears picked and the heaviest voice picked (``peak_gb``). It is shown as a
guide; nothing is locked by it. A box with ``from`` is picked by Optimize only from that level up (unlimited on a big Mac
means Fish). A box with ``auto: false`` is picked by Optimize and the presets only for a chosen language no other box
speaks, else only by hand or with All (VoxCPM2, Chatterbox being the medium voice; Kokoro, Kitten being
the light one; Português (Portugal) picks VoxCPM2, the one box with Portugal's accent). Ears with ``preferredFor`` hear
those languages whenever they fit (Whisper: Swedish and Finnish, which Unified hears badly). A box with ``requires``
brings those boxes and runs alongside them: any set with Whisper also downloads Unified, whose silence on noise is
Whisper's guard against the text it invents.

**Setup's presets** (``preset``): light, standard, premium, all, cumulative, as the catalog's
"presets" name them; setup shows them as Small, Medium, Large, All, and the usage levels' labels are the same
four words. The RAM allowance never adds a box: it only drops a preset's boxes that no longer fit (``fit``), keeping
every chosen language heard and spoken. Boxes ticked by hand and chosen languages are never dropped: setup
never refuses a choice; fit is advice.
"""

from __future__ import annotations

import json
import logging
from dataclasses import dataclass, field
from functools import lru_cache
from itertools import combinations, product
from pathlib import Path

from fire_engine import chat_speech, editions
from fire_engine import voice_boxes

logger = logging.getLogger(__name__)

CATALOG_FILE = Path(__file__).with_name("box_catalog.json")
KINDS = ("ears", "voice")
PRESETS = ("light", "standard", "premium", "all")
#: A language's grade, best first ('listed': the card lists it, unmeasured here; counted as a slip).
GRADE_ORDER = {"ok": 0, "slips": 1, "listed": 1, "weak": 2}
DEVICE = "mac"


@dataclass(frozen=True)
class Entry:
    id: str
    kind: str  # "ears" | "voice"
    label: str
    declared_built: bool
    runs_on: tuple[str, ...]
    #: language key -> grade ("ok", "slips", "weak", "listed"); a key is a chat code ("pt") or a variant ("pt-BR").
    grades: dict
    download_gb: float
    memory_gb: float
    #: ears: time per turn in ms; voice: first audio in s.
    speed: float
    rank: int
    line: str
    licence: str
    licence_line: str | None = None
    clones: bool = False
    voices: str | None = None
    #: The lowest usage level at which Optimize picks it (None: any).
    from_level: str | None = None
    #: Boxes it brings and runs alongside (Whisper: Unified, its guard against text invented on silence).
    requires: tuple[str, ...] = ()
    #: False: Optimize and the presets pick it only for a language no other box speaks.
    auto: bool = True
    #: Ears: languages it hears whenever it fits, ahead of the grade.
    preferred_for: tuple[str, ...] = ()


@dataclass(frozen=True)
class Catalog:
    entries: tuple[Entry, ...]
    devices: dict = field(default_factory=dict)
    #: Setup's presets: name -> voice ids ("*": every box).
    presets: dict = field(default_factory=dict)

    @property
    def by_id(self) -> dict[str, Entry]:
        return {entry.id: entry for entry in self.entries}

    def of(self, kind: str) -> list[Entry]:
        return [entry for entry in self.entries if entry.kind == kind]


def _entry(raw: dict, kind: str) -> Entry:
    return Entry(
        id=str(raw["id"]), kind=kind, label=str(raw["label"]), declared_built=bool(raw.get("built")),
        runs_on=tuple(raw.get("runsOn") or ("mac",)),
        grades={str(k): str(v) for k, v in (raw.get("hears" if kind == "ears" else "speaks") or {}).items()
                if str(v) in GRADE_ORDER},
        download_gb=float(raw.get("downloadGb") or 0), memory_gb=float(raw.get("memoryGb") or 0),
        speed=float(raw.get("turnMs" if kind == "ears" else "firstAudioS") or 0), rank=int(raw.get("rank") or 99),
        line=str(raw.get("line") or ""), licence=str(raw.get("licence") or ""), licence_line=raw.get("licenceLine"),
        clones=bool(raw.get("clones")), voices=raw.get("voices"), from_level=raw.get("from"),
        requires=tuple(str(i) for i in raw.get("requires") or ()), auto=bool(raw.get("auto", True)),
        preferred_for=tuple(str(i) for i in raw.get("preferredFor") or ()))


def load(path: Path = CATALOG_FILE) -> Catalog:
    raw = json.loads(path.read_text())
    entries = [_entry(item, "ears") for item in raw.get("ears") or []]
    entries += [_entry(item, "voice") for item in raw.get("voices") or []]
    entries = [entry for entry in entries if editions.allows_box(entry.id)]  # alpha has no dev-only box, not even as coming
    presets = {k: v for k, v in (raw.get("presets") or {}).items() if k in PRESETS}
    return Catalog(tuple(entries), dict(raw.get("devices") or {}), presets)


CATALOG = load()


# ── what the engine knows better ────────────────────────────────────────────


def built(entry: Entry) -> bool:
    """Declared built and served by the engine (a Voice settings row)."""
    box = voice_boxes.BY_ID.get(entry.id)
    return entry.declared_built and box is not None and box.kind == entry.kind


def installed(entry: Entry) -> bool:
    box = voice_boxes.BY_ID.get(entry.id)
    return bool(built(entry) and box is not None and box.installed())


@lru_cache(maxsize=None)
def _recipe_gb(box_id: str) -> float | None:
    try:
        from fire_engine.boxes import recipes

        return recipes.load(box_id).bytes_total / 1e9
    except Exception:  # no recipe (yet): the catalog's figure
        return None


def download_gb(entry: Entry) -> float:
    return (_recipe_gb(entry.id) if built(entry) else None) or entry.download_gb


# ── languages and grades ────────────────────────────────────────────────────


@dataclass(frozen=True)
class Lang:
    """A language as the chooser offers it: its group (EN, PT, BR…), the chats' code, and the variant a voice may need
    (Portugal's or Brazil's Portuguese)."""

    id: str
    code: str
    variant: str | None = None


def grade(entry: Entry, lang: Lang) -> str | None:
    """How well the box hears or speaks the language; None when it doesn't (or barely: a gap)."""
    if lang.variant and lang.variant in entry.grades:
        return entry.grades[lang.variant]
    return entry.grades.get(lang.code)


def covers(entry: Entry, lang: Lang) -> bool:
    return grade(entry, lang) is not None


def _order(entry: Entry | None, lang: Lang) -> tuple:
    if entry is None:
        return (9, 9, 99, 0.0)
    preferred = 0 if entry.kind == "ears" and lang.code in entry.preferred_for else 1
    return (preferred, GRADE_ORDER[grade(entry, lang)], entry.rank, entry.speed)


def eligible(entries, lang: Lang, kind: str) -> list[Entry]:
    """The boxes of a kind Optimize and the presets may pick for a language: those with ``auto``, or, where none of them
    covers it, the ones that do (VoxCPM2 for Portugal's Portuguese)."""
    covering = [e for e in entries if e.kind == kind and covers(e, lang)]
    return [e for e in covering if e.auto] or covering


# ── the Mac's memory ────────────────────────────────────────────────────────


def device(name: str = DEVICE) -> dict:
    return dict(CATALOG.devices.get(name) or {})


def levels() -> list[dict]:
    """The usage levels, smallest first: {id, label, share}."""
    return [dict(level) for level in device().get("levels") or []]


def default_level() -> str:
    found = [level["id"] for level in levels() if level.get("default")]
    return found[0] if found else "medium"


def level_index(level: str | None) -> int:
    ids = [item["id"] for item in levels()]
    return ids.index(level) if level in ids else ids.index(default_level()) if default_level() in ids else 0


def share(level: str | None = None) -> float:
    found = [item for item in levels() if item["id"] == level]
    return float(found[0]["share"]) if found else float(device().get("budgetShare") or 0.5)


def budget_gb(memory_gb: float, level: str | None = None) -> float:
    """What speech may use at a usage level (medium: half the Mac, the voice-box line), as a guide."""
    return round(memory_gb * share(level or default_level()), 1)


def allowed(entry: Entry, level: str | None) -> bool:
    """Optimize picks a box with ``from`` only from that level up."""
    return entry.from_level is None or level_index(level or default_level()) >= level_index(entry.from_level)


def engine_gb() -> float:
    return float(device().get("engineGb") or 0)


def load_gb(entry: Entry, catalog: Catalog | None = None) -> float:
    """What a box takes while it runs, with the boxes it brings alongside (Whisper with Unified)."""
    by_id = (catalog or CATALOG).by_id
    return entry.memory_gb + sum(by_id[i].memory_gb for i in entry.requires if i in by_id)


def peak_gb(ids, catalog: Catalog | None = None) -> float:
    """What is loaded at once: the engine, the heaviest ears and the heaviest voice among ``ids`` (each with what it
    brings alongside)."""
    by_id = (catalog or CATALOG).by_id
    picked = [by_id[i] for i in ids if i in by_id]
    if not picked:
        return 0.0
    heaviest = sum(max((load_gb(e, catalog) for e in picked if e.kind == kind), default=0.0) for kind in KINDS)
    return round(engine_gb() + heaviest, 1)


def with_required(ids, catalog: Catalog | None = None) -> list[str]:
    """``ids`` and, after each, the built boxes it brings (a set with Whisper downloads Unified too). One this machine
    can't start (``starts``: Unified where Linux won't load its library) isn't brought: Whisper runs without it, as on a
    Mac without Unified, and a box brought only to lie locked would read as a choice."""
    by_id = (catalog or CATALOG).by_id
    out: list[str] = []
    for i in ids:
        for j in (i, *(by_id[i].requires if i in by_id else ())):
            if j not in out and (j == i or (j in by_id and built(by_id[j]) and starts(by_id[j]))):
                out.append(j)
    return out


def fits_alone(entry: Entry, memory_gb: float, level: str | None = None) -> bool:
    return memory_gb <= 0 or engine_gb() + load_gb(entry) <= budget_gb(memory_gb, level)


# ── Optimize for me ─────────────────────────────────────────────────────────


def starts(entry: Entry) -> bool:
    """Not a box whose program this machine refuses to start (``voice_boxes.start_reason``: Fish on a Windows PC with no
    vulkan-1.dll), which would download and never speak."""
    box = voice_boxes.BY_ID.get(entry.id)
    return box is None or voice_boxes.start_reason(box) is None


def offered(catalog: Catalog | None = None) -> list[Entry]:
    """The boxes the chooser can pick: built, for this device, that this machine can start, best first within each
    kind."""
    entries = [e for e in (catalog or CATALOG).entries if built(e) and DEVICE in e.runs_on and starts(e)]
    return sorted(entries, key=lambda e: (KINDS.index(e.kind), e.rank))


def _pairs(lang: Lang, entries: list[Entry]) -> list[tuple[Entry | None, Entry | None]]:
    ears = eligible(entries, lang, "ears") or [None]
    voices = eligible(entries, lang, "voice") or [None]
    pairs = [(a, v) for a, v in product(ears, voices) if a is not None or v is not None]

    def key(pair):
        a, v = pair
        ea, ev = _order(a, lang), _order(v, lang)
        return (ea[0], ea[1], ev[1], ev[2], ea[2], ea[3], ev[3])

    return sorted(pairs, key=key)


def optimize(need: list[Lang], nice: list[Lang], memory_gb: float, catalog: Catalog | None = None,
             level: str | None = None, *, allowance: float | None = None) -> list[str]:
    """Optimize for me (see the module's notes): the ids picked at a usage level, ears then voices, best first."""
    catalog = catalog or CATALOG
    entries = [e for e in offered(catalog) if allowance is not None or allowed(e, level)]
    budget = budget_gb(memory_gb, level) if memory_gb > 0 else float("inf")
    if allowance is not None:
        budget = allowance
    picked: list[str] = []

    def with_(pair) -> list[str]:
        return with_required(picked + [e.id for e in pair if e is not None and e.id not in picked], catalog)

    for lang in need:
        pairs = _pairs(lang, entries)
        if not pairs:
            continue
        ceiling = max(budget, peak_gb(picked, catalog))
        chosen = next((p for p in pairs if peak_gb(with_(p), catalog) <= ceiling), None)
        if chosen is None:  # none fits: the pair that comes closest (min keeps the best of equals)
            chosen = min(pairs, key=lambda p: peak_gb(with_(p), catalog))
        picked = with_(chosen)
    for lang in nice:
        ceiling = max(budget, peak_gb(picked, catalog))
        chosen = next((p for p in _pairs(lang, entries) if peak_gb(with_(p), catalog) <= ceiling), None)
        if chosen is not None:
            picked = with_(chosen)
    by_id = catalog.by_id
    return sorted(picked, key=lambda i: (KINDS.index(by_id[i].kind), by_id[i].rank))


def preset(mode: str, languages: list[Lang], catalog: Catalog | None = None) -> list[str]:
    """A preset's boxes for these languages, before the allowance (see the module's notes): the ears that hear each
    language best (preferred first), the preset's voices that speak at least one of them, and, except in light (Small), for a
    language none of them speaks, the box that does (Português (Portugal): VoxCPM2). All: every box offered."""
    catalog = catalog or CATALOG
    entries = offered(catalog)
    if mode == "all":
        return with_required([e.id for e in entries], catalog)
    by_id = {e.id: e for e in entries}
    voices = [by_id[i] for i in catalog.presets.get(mode) or () if i in by_id]
    picked: list[Entry] = []
    for lang in languages:
        hearing = eligible(entries, lang, "ears")
        if hearing:
            picked.append(min(hearing, key=lambda e: _order(e, lang)))
    picked += [v for v in voices if any(covers(v, lang) for lang in languages)]
    if mode != "light":
        for lang in languages:
            if not any(covers(v, lang) for v in voices):
                speaking = eligible([e for e in entries if allowed(e, None)], lang, "voice")  # never Fish: it is Premium's
                if speaking:
                    picked.append(min(speaking, key=lambda e: _order(e, lang)))
    ids = list(dict.fromkeys(e.id for e in sorted(picked, key=lambda e: (KINDS.index(e.kind), e.rank))))
    return with_required(ids, catalog)


def served(ids, lang: Lang, catalog: Catalog | None = None) -> bool:
    """Some box among ``ids`` hears the language and some speaks it."""
    by_id = (catalog or CATALOG).by_id
    picked = [by_id[i] for i in ids if i in by_id]
    return (any(e.kind == "ears" and covers(e, lang) for e in picked)
            and any(e.kind == "voice" and covers(e, lang) for e in picked))


def fit(ids, languages: list[Lang], allowance: float | None, catalog: Catalog | None = None) -> list[str]:
    """Drop what no longer fits the allowance, as long as every language stays heard and spoken and the
    peak goes down: first what no language uses, the heaviest first. Between ears and a voice that don't fit together, the heavier goes (Whisper stays over Fish). The allowance never adds a box; what can't be
    dropped stays, over the line (a guide, never a lock)."""
    catalog = catalog or CATALOG
    by_id = catalog.by_id
    ids = list(ids)
    while allowance is not None and peak_gb(ids, catalog) > allowance:
        now = peak_gb(ids, catalog)
        droppable = []
        for i in ids:
            rest = [j for j in ids if j != i]
            if any(i in by_id[j].requires for j in rest if j in by_id):
                continue
            if peak_gb(rest, catalog) < now and all(served(rest, lang, catalog) for lang in languages):
                droppable.append(i)
        if not droppable:
            break
        used = {e.id for lang in languages for kind in KINDS for e in [best(lang, kind, ids, catalog)] if e}

        def cost(i):  # a box no language uses first, then one whose loss leaves every language as it is, the heaviest first
            return (i in used, -load_gb(by_id[i], catalog))

        ids.remove(min(droppable, key=cost))
    return ids


def best(lang: Lang, kind: str, ids, catalog: Catalog | None = None) -> Entry | None:
    """The box among ``ids`` that hears (or speaks) the language best: by grade, rank, then speed."""
    by_id = (catalog or CATALOG).by_id
    found = [by_id[i] for i in ids if i in by_id and by_id[i].kind == kind and covers(by_id[i], lang)]
    return min(found, key=lambda e: _order(e, lang), default=None)


def pipeline_of(primary: Lang | None, ids, catalog: Catalog | None = None) -> str | None:
    """The box Voice settings takes for a pick: the ears and voice that serve the first language, as the engine pairs
    them (``chat_speech.BOXES``). On v1's ears the Unified box routes each chat to Whisper by its language, so a pick
    with both takes Unified's box. None when no pair of the pick is served."""
    if primary is None:
        return None
    by_id = (catalog or CATALOG).by_id
    ids = [i for i in ids if i in by_id]
    ears = best(primary, "ears", ids, catalog)
    voice = best(primary, "voice", ids, catalog)
    ears_id = ears.id if ears else None
    if ears_id == "whisper" and "unified" in ids and ("unified", voice.id if voice else "kokoro") in chat_speech.BOXES:
        ears_id = "unified"
    ears_order = [ears_id] + [i for i in ids if by_id[i].kind == "ears" and i != ears_id]
    voice_order = [voice.id if voice else None] + [i for i in ids if by_id[i].kind == "voice" and (not voice or i != voice.id)]
    for a, v in product(ears_order, voice_order):
        if (a, v) in chat_speech.BOXES:
            return chat_speech.BOXES[(a, v)]
    return None


__all__ = ["CATALOG", "Catalog", "Entry", "Lang", "PRESETS", "allowed", "best", "budget_gb", "built", "covers", "default_level", "eligible", "fit", "preset", "served",
           "download_gb", "engine_gb", "fits_alone", "grade", "installed", "levels", "load", "load_gb", "offered",
           "optimize", "peak_gb", "pipeline_of", "with_required"]
