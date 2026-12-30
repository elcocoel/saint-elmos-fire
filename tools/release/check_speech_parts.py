"""Fail a release when a part of the voice loop has no entry of its own, a time that is too long, or a number set by hand.

engine/fire_engine/speech_parts.json holds an entry for every part that listens or speaks; speech_rules.py turns it and one
reading of the machine into settings, and speech_engines.py says them to each engine. check_platform_data.py runs this. It reports, one line each:

* a voice box without an entry, an entry the code asks for by name that isn't there, a platform left out of an entry, an
  engine without a translator, a key nobody reads;
* a number of threads, or a way for them to wait, set anywhere but in speech_engines.py, and a model loaded without its options;
* times over their limit, times slower than before the rules (a small question is judged by the whole turn, the time a
  person feels, not by its own), and times on a machine we said we cannot run;
* a rule without its basis (measured, or a maker's page), unless it says so itself.

A part or a kind of machine without a time doesn't stop a release: it is printed as not known, never as passed.

Nothing is read from the network or the machine: only the repo's files.
"""
from __future__ import annotations

import json
import re
from pathlib import Path

PLATFORMS = ("mac-arm64", "win-x64", "win-arm64", "linux-x64", "linux-arm64")
#: What an engine is told its threads with, in every engine's own words, and the switches other libraries read.
NUMBERS = re.compile(r"\b(?:intra_op_num_threads|inter_op_num_threads|num_threads|cpu_threads|n_threads|set_num_threads|set_num_interop_threads"
                     r"|set_concurrency|\w+_capi_set_concurrency|(?:OMP|MKL|OPENBLAS|VECLIB_MAXIMUM|NUMEXPR|GGML)_NUM_THREADS)\b"
                     r"(?=\s*(?:=[^=]|\(|[\"']\s*[]:,)]))|[\"']--threads[\"']|WAIT_POLICY|KMP_BLOCKTIME|allow_spinning|force_spinning|spin_duration|\bGiven\(")
#: A model that ONNX Runtime loads without options of ours works on every core and spins.
BARE = re.compile(r"\bInferenceSession\((?!.*(?:speech_engines|options))")
ASKED = re.compile(r"\b(?:given|speech_rules\.limits|load_listening|_signature)\(\s*[\"']([\w-]+)[\"']")
#: The places for the numbers, and the original's own file, kept as copied: resources.load_listening loads its models first.
ALLOWED = ("engine/fire_engine/speech_engines.py", "engine/fire_engine/speech_rules.py", "engine/voice/vad.py")
KEYS = {"what", "engine", "work", "most", "levels", "graphics", "cuda", "limit", "start", "keeps", "times", "computeType"}
#: Voices the public Fire doesn't offer, whose limits nobody has set yet. This only gets shorter.
UNLIMITED = ("kokoro", "voxcpm2", "fish")
#: How much longer than before still counts as the same: two runs of one program on GitHub's machines differ by this much.
SAME = 1.10


def _pair(value) -> bool:
    return isinstance(value, list) and len(value) == 2 and all(isinstance(one, (int, float)) and one > 0 for one in value) and value[0] <= value[1]


class Speech:
    def __init__(self, repo: Path, data: dict | None = None, boxes: list[str] | None = None):
        self.repo, fire = Path(repo), Path(repo) / "engine" / "fire_engine"
        self.data = data if data is not None else json.loads((fire / "speech_parts.json").read_text("utf-8"))
        if boxes is None:
            catalog = json.loads((fire / "box_catalog.json").read_text("utf-8"))
            boxes = [one["id"] for kind in ("ears", "voices") for one in catalog[kind] if one.get("built")]
        self.boxes, self.faults, self.unmeasured = boxes, [], {}
        code = (fire / "speech_engines.py").read_text("utf-8")
        self.engines = set(re.findall(r'"([\w.-]+)":', code[code.index("\nENGINES"):]))

    def fault(self, text: str) -> None:
        self.faults.append(text)

    def run(self) -> list[str]:
        self.parts, self.machines = self.data["parts"], self.data["machines"]
        for box in self.boxes:
            if box not in self.parts:
                self.fault(f"{box}: no entry in speech_parts.json; it needs one before it ships")
        for name, part in self.parts.items():
            self.entry(name, part)
        self.turns()
        self.rules()
        self.code()
        return self.faults

    def entry(self, name: str, part: dict) -> None:
        if odd := set(part) - KEYS:
            self.fault(f"{name}: {', '.join(sorted(odd))}: nobody reads that")
        if part.get("work") not in ("steady", "ask", "listen", "answer"):
            self.fault(f"{name}.work: 'steady', 'ask', 'listen' or 'answer'")
        engine = part.get("engine") or {}
        for platform in PLATFORMS:
            if engine.get(platform) not in self.engines:
                self.fault(f"{name}.engine.{platform}: {engine.get(platform) or 'left out'}: no translator in speech_engines.py")
        for platform in set(engine) - set(PLATFORMS):
            self.fault(f"{name}.engine.{platform}: Fire doesn't build for it")
        if name in self.boxes and not (part.get("limit") and part.get("start")) and name not in UNLIMITED:
            self.fault(f"{name}: no limit or start: how long Fire waits for it")
        for platform in part.get("computeType") or {}:
            if engine.get(platform) != "ctranslate2":
                self.fault(f"{name}.computeType.{platform}: only CTranslate2 is asked for a number format")
        if part.get("keeps") and not part["keeps"].get("why"):
            self.fault(f"{name}.keeps: no numbers that say why")
        if (chip := part.get("graphics")) is not None and not (set(chip) - {"engine"} == {"on", "build"} and chip.get("engine", "torch") in self.engines and chip["on"] and set(chip["on"]) <= set(PLATFORMS)):
            self.fault(f"{name}.graphics: the platforms it is on, its build, and its engine where that is another one")
        times = part.get("times") or {}
        for machine, about in self.machines.items():
            here = f"{name}.times.{machine}"
            if about.get("unknown"):
                if machine in times:
                    self.fault(f"{here}: a kind of machine we cannot run has no times")
            elif machine not in times:
                if engine.get(about["platform"]) != "mlx":
                    self.unmeasured.setdefault(machine, []).append(name)
            else:
                self.passed(here, times[machine], part.get("limit"), felt=part.get("work") in ("steady", "ask"))
        for machine in set(times) - set(self.machines):
            self.fault(f"{name}.times.{machine}: no such machine")

    def passed(self, here: str, row: dict, limit, felt: bool = False) -> None:
        """``felt``: a small question is judged by what a person waits for, the whole turn (turns), not by its own time."""
        before = row.get("before") or {}
        if not row.get("run"):
            self.fault(f"{here}: no run that says so")
        for how in ("alone", "busy"):
            if how not in row:
                name, machine = here.split(".times.") if ".times." in here else ("whole turns", here.partition(".")[2])
                self.unmeasured.setdefault(machine, []).append(f"{name} {'beside a busy program' if how == 'busy' else how}")
                continue
            if not _pair(row[how]):
                self.fault(f"{here}.{how}: the middle and the worst, in seconds")
                continue
            if limit and row[how][1] > limit:
                self.fault(f"{here}.{how}: {row[how][1]} s at worst; Fire stops waiting after {limit}")
            if not felt and _pair(before.get(how)) and row[how][0] > before[how][0] * SAME:
                self.fault(f"{here}.{how}: {row[how][0]} s in place of {before[how][0]} before; it keeps its old setting (keeps)")

    def turns(self) -> None:
        """From the end of a sentence until its words are there, in Fire itself, on every machine it can be spoken to."""
        for machine, about in self.machines.items():
            if about.get("turns") and machine not in self.data["turns"]:
                self.unmeasured.setdefault(machine, []).append("whole turns")
        for machine, row in self.data["turns"].items():
            if not self.machines.get(machine, {}).get("turns"):
                self.fault(f"turns.{machine}: no such machine to speak to Fire on")
            self.passed(f"turns.{machine}", row, None)

    def rules(self) -> None:
        for name, rule in self.data["rules"].items():
            if not rule.get("says"):
                self.fault(f"rules.{name}: says nothing")
            if not (rule.get("measured") or rule.get("source") or rule.get("unproven")):
                self.fault(f"rules.{name}: no measurement, no maker's page, and it doesn't say so")
        code = (self.repo / "engine" / "fire_engine" / "speech_rules.py").read_text("utf-8")
        for name in self.data["rules"]:
            if f'"{name}"' not in code:
                self.fault(f"rules.{name}: speech_rules.py has no rule of that name")
        for name, machine in self.machines.items():
            if machine.get("platform") not in PLATFORMS or not machine.get("what"):
                self.fault(f"machines.{name}: needs its platform and what it is")

    def code(self) -> None:
        for path in sorted((self.repo / "engine").rglob("*.py")):
            where = path.relative_to(self.repo).as_posix()
            if where in ALLOWED or where.startswith("engine/tests/") or "/." in where or "/node_modules/" in where:
                continue
            for number, line in enumerate(path.read_text("utf-8").splitlines(), 1):
                line = line.partition("  # ")[0]
                if line.lstrip().startswith("#"):
                    continue
                if NUMBERS.search(line):
                    self.fault(f"{where}:{number}: a number of threads set by hand; the rules give it (speech_rules.given)")
                if BARE.search(line):
                    self.fault(f"{where}:{number}: a model loaded without its options (speech_engines.onnxruntime)")
                for name in ASKED.findall(line):
                    if name not in self.data["parts"]:
                        self.fault(f"{where}:{number}: {name}: no entry in speech_parts.json")

    def unknown(self) -> list[str]:
        """What nobody has measured, a line for each kind of machine. After run()."""
        return [f"{about['what']}: {about.get('unknown') or 'no time for ' + ', '.join(self.unmeasured[name])}"
                for name, about in self.data["machines"].items() if about.get("unknown") or name in self.unmeasured]


def check(repo: Path, data: dict | None = None, boxes: list[str] | None = None) -> list[str]:
    return Speech(repo, data, boxes).run()
