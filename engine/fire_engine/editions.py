"""Fire's edition, alpha or dev (``editions.json`` says what each holds). One commit builds both; the build chooses:
a payload carries its edition in ``edition.stamp`` (apps/mac/scripts/assemble-payload.sh writes it). A checkout runs dev
when it has every dev-only file (the private repository) and alpha when it has none (the public export).
``FIRE_EDITION`` overrides both. Feature code asks ``current()`` or ``allows_box()`` and never looks for the files itself.

Stdlib only.
"""
from __future__ import annotations

import json
import os
from functools import lru_cache
from pathlib import Path

HERE = Path(__file__).resolve().parent
DATA = HERE / "editions.json"
STAMP = HERE / "edition.stamp"
ROOT = HERE.parents[1]  # the repository's root, or a payload's
EDITIONS = ("alpha", "dev")


class UnknownEdition(ValueError):
    """FIRE_EDITION or a stamp names an edition editions.json doesn't have."""


@lru_cache(maxsize=1)
def data() -> dict:
    return json.loads(DATA.read_text(encoding="utf-8"))


def dev_only_boxes() -> frozenset[str]:
    return frozenset(data()["devOnly"]["boxes"])


def dev_only_files() -> tuple[str, ...]:
    return tuple(data()["devOnly"]["files"])


def _named(value: str, where: str) -> str:
    name = value.strip().lower()
    if name not in data()["editions"]:
        raise UnknownEdition(f"{where} names {value.strip()!r}; Fire's editions are {', '.join(data()['editions'])}")
    return name


def _from_files(root: Path) -> str:
    present = [(root / path).is_file() for path in dev_only_files()]
    if present and all(present):
        return "dev"
    if not any(present):
        return "alpha"
    missing = [path for path, here in zip(dev_only_files(), present) if not here]
    raise UnknownEdition(f"this tree has some dev-only files but not {', '.join(missing)}; set FIRE_EDITION")


def resolve(environ: dict | os._Environ = os.environ, stamp: Path = STAMP, root: Path = ROOT) -> str:
    """The edition from FIRE_EDITION, else the payload's stamp, else the files this tree has."""
    if environ.get("FIRE_EDITION", "").strip():
        return _named(environ["FIRE_EDITION"], "FIRE_EDITION")
    try:
        return _named(stamp.read_text(encoding="utf-8"), str(stamp.name))
    except FileNotFoundError:
        pass
    return _from_files(root)


@lru_cache(maxsize=1)
def current() -> str:
    """This engine's edition, read once at start."""
    return resolve()


def allows_box(box_id: str) -> bool:
    """Whether this edition has the voice box at all: alpha never lists, offers, plans or downloads a dev-only one."""
    return current() == "dev" or box_id not in dev_only_boxes()


def choices() -> list[dict]:
    """Alpha's voice choices (Light and Better): each its label, the setup preset it takes and the voice box it adds."""
    return [dict(choice) for choice in data()["alpha"]["choices"]]


def box_name(box_id: str, label: str) -> str:
    """What a sentence calls a voice box: alpha's own word for it (Light, Better), the one the person picked, else its
    ``label``."""
    return label if current() == "dev" else next((c["label"] for c in choices() if c["voice"] == box_id), label)


def listeners() -> list[dict]:
    """Alpha's other setup parts beside the voice choices: "More languages", the second listener (alpha.listeners)."""
    return [dict(item) for item in data()["alpha"].get("listeners") or []]


def add_on_languages() -> tuple[str, ...]:
    """The languages alpha offers only with its language add-on, by code (alpha.languageAddOn)."""
    return tuple((data()["alpha"].get("languageAddOn") or {}).get("languages") or ())


def languages_left_out(*, by_itself: bool = False) -> frozenset[str]:
    """The languages this Fire doesn't offer now: the add-on's while it is off, less any the person already uses
    (language_addon.py); none in dev. ``by_itself``: those no chat is in until the person picks one there."""
    if current() == "dev":
        return frozenset()
    from fire_engine import language_addon

    return frozenset() if language_addon.is_on() else frozenset(add_on_languages()) - language_addon.in_use(by_itself=by_itself)


def runs(peak_gb: float, memory_gb: float) -> str:
    """How a voice choice taking ``peak_gb`` at once runs on a machine with ``memory_gb``: "well", "slowly" or "no"
    (alpha.runs, against box_catalog's usage levels). A machine whose memory is unknown runs it well."""
    from fire_engine import box_catalog

    if memory_gb <= 0:
        return "well"
    levels = data()["alpha"]["runs"]
    if peak_gb <= box_catalog.budget_gb(memory_gb, levels["well"]):
        return "well"
    return "slowly" if peak_gb <= box_catalog.budget_gb(memory_gb, levels["slowly"]) else "no"


def offered_themes() -> list[str] | None:
    """The roster themes this edition offers: alpha's own few, or None (every one) in dev."""
    return None if current() == "dev" else list(data()["alpha"]["themes"])


def ships_file(path: Path) -> bool:
    """Whether a file under the engine is part of this edition: a dev-only file never is in alpha."""
    if current() == "dev":
        return True
    try:
        rel = Path(path).resolve().relative_to(ROOT).as_posix()
    except ValueError:
        return True
    return rel not in dev_only_files()
