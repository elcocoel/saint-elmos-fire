"""What each part of the voice loop is given on this machine: how many threads, how they wait, which build, processor or
graphics. One reading of the machine (this_machine.py) goes in with one entry per part (speech_parts.json); the same few
rules decide for every part. No part sets a number of its own: tools/release/check_platform_data.py refuses one that does.

``given("unified")`` is the answer for one part. speech_engines.py puts it in the words of each engine.
Adding an engine or a model: its entry in speech_parts.json, and a translator there if the engine is new."""
from __future__ import annotations

import functools
import json
from dataclasses import dataclass
from pathlib import Path

from fire_engine import this_machine
from fire_engine.this_machine import Machine

FILE = Path(__file__).with_name("speech_parts.json")
PROCESSOR, GRAPHICS = "processor", "graphics"
#: How a thread waits for its next piece of work: it spins for a while; it spins only while the work lasts; it sleeps.
SPIN, STOP, SLEEP = "spin", "stop", "sleep"
#: Engines that cut a listener's work into as many equal pieces as there are threads: the slowest core decides when it is done.
EQUAL_PIECES = ("parakeet.cpp",)


def _waits_as_told(entry: dict, engine: str) -> bool:
    """ONNX Runtime can be told how its threads wait, and PyTorch in a worker of its own (an entry with a start). The others
    keep their own way: parakeet.cpp spins 50 microseconds and then sleeps; CTranslate2 and sherpa-onnx have no word for it."""
    return engine == "onnxruntime" or engine == "torch" and bool(entry.get("start"))


@dataclass(frozen=True)
class Given:
    """``threads`` is None on the graphics, ``waits`` where it can't be told; ``rules``: the names of the rules that decided."""
    part: str
    engine: str
    runs_on: str
    threads: int | None = None
    waits: str | None = None
    build: str | None = None
    rules: tuple[str, ...] = ()


@functools.cache
def _file() -> dict:
    return json.loads(FILE.read_text(encoding="utf-8"))


def parts() -> dict[str, dict]:
    return _file()["parts"]


def rules() -> dict[str, dict]:
    return _file()["rules"]


def limits(part: str) -> tuple[float, float]:
    """The seconds Fire waits for a worker's start, and for one answer of it."""
    return parts()[part]["start"], parts()[part]["limit"]


def platform_of(machine: Machine) -> str:
    """Which of Fire's packages runs there (desktop_platform.PLATFORM_KEYS)."""
    if machine.system == "mac":
        return "mac-arm64"
    return f"{'win' if machine.system == 'windows' else 'linux'}-{'arm64' if machine.architecture == 'arm64' else 'x64'}"


def compute_type(part: str, machine: Machine | None = None) -> str:
    """The number format CTranslate2 is asked for: ``int8``, but where its library has none and refuses to start with it, as its
    ARM build for Windows, ``auto``: the fastest that library has."""
    return parts()[part].get("computeType", {}).get(platform_of(machine or this_machine.this()), "int8")


def _cuda(part: str, platform: str) -> bool:
    from fire_engine.boxes import graphics
    from fire_engine.desktop_gpu import profile
    return profile(part, platform)[1] != "cpu" and graphics.is_on()


def _card(part: str) -> bool:
    from fire_engine.boxes import graphics
    return graphics.worker(part) is not None


def _listens_on_graphics(platform: str) -> bool:
    """Fire's listener always works on the graphics there: a small question takes no processor from it."""
    return parts()["unified"]["engine"][platform] == "mlx"


def given(part: str, machine: Machine | None = None, cuda=_cuda, card=_card) -> Given:
    """``card``: whether a part works on the graphics card here (boxes/graphics.py)."""
    entry, machine = parts()[part], machine or this_machine.this()
    platform = platform_of(machine)
    engine = entry["engine"][platform]
    if engine == "mlx" or (entry.get("cuda") and cuda(part, platform)):
        return Given(part, engine, GRAPHICS, rules=("graphics",))
    chip = entry.get("graphics") or {}
    if platform in chip.get("on", ()) and card(part):
        return Given(part, chip.get("engine", engine), GRAPHICS, build=chip["build"], rules=("graphics", "the graphics card"))
    every, cores = engine not in EQUAL_PIECES, machine.cores_to_use()
    used = [("a thread for each core" if every else "a thread for each fast core") if cores else "half the processors where the cores are not told"]
    threads = machine.cores_to_use(fast_only=not every) or max(1, machine.usable_processors // 2)
    sleeps = entry["work"] == "answer" and _waits_as_told(entry, engine)
    if cores and threads < min(_file()["numbers"]["few"], cores):
        threads = min(_file()["numbers"]["few"], cores)
        used.append("slow cores fill up where the fast ones are few")
    free = max(1, machine.usable_processors - 1)
    if free < threads and not sleeps:
        threads = free
        used.append("one processor stays free")
    if entry["work"] == "ask" and threads > 1 and not _listens_on_graphics(platform):
        # Of two cores the other one is for the part that works meanwhile.
        threads = min(_file()["numbers"]["ask"], max(1, threads - 1))
        used.append("a small question")
    if entry.get("most") and entry["most"] < threads:
        threads = entry["most"]
        used.append("no more than the model can use")
    waits = None
    kept = entry.get("keeps") or {}
    if platform not in kept.get("on", [platform]):
        kept = {}
    threads = min(kept["threads"], machine.usable_processors) if "threads" in kept else threads
    if threads > 1 and _waits_as_told(entry, engine):
        waits = kept.get("waits") or (STOP if entry["work"] == "ask" else SLEEP)
        used.append("no spinning after the work" if waits == STOP else "threads sleep while they wait")
    if kept:
        used.append("kept as it was")
    return Given(part, engine, PROCESSOR, threads, waits, machine.level if entry.get("levels") else None, tuple(used))
