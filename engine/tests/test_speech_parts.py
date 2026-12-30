"""The release check of the voice loop's parts (tools/release/check_speech_parts.py): the real entries pass, and a part without
an entry or a number set by hand is refused. A part or a machine without a time is said to be not known, and stops nothing."""
from __future__ import annotations

import copy
import json
import shutil
import sys
from pathlib import Path

import pytest

ENGINE = Path(__file__).resolve().parents[1]
REPO = ENGINE.parent
sys.path.insert(0, str(REPO / "tools" / "release"))
import check_speech_parts as checker  # noqa: E402

REAL = json.loads((ENGINE / "fire_engine" / "speech_parts.json").read_text("utf-8"))
RUN = "linux-x64"
TIMES = {"alone": [1, 2], "busy": [1, 2], "before": {"alone": [1, 2], "busy": [1, 2]}, "run": "made up"}
UNKNOWN = next(name for name, one in REAL["machines"].items() if one.get("unknown"))


def refused(change, boxes=None) -> list[str]:
    data = copy.deepcopy(REAL)
    data["parts"]["kitten"].setdefault("times", {})[RUN] = copy.deepcopy(TIMES)
    change(data)
    return checker.check(REPO, data, boxes)


def test_the_real_entries_pass():
    assert checker.check(REPO) == []


def test_a_made_up_part_without_an_entry_is_refused():
    boxes = [one for one in REAL["parts"] if one in ("unified", "kitten")] + ["murmur"]
    assert refused(lambda data: None, boxes) == ["murmur: no entry in speech_parts.json; it needs one before it ships"]


@pytest.mark.parametrize("change, said", [
    (lambda d: d["parts"]["unified"]["engine"].pop("linux-arm64"), "unified.engine.linux-arm64: left out"),
    (lambda d: d["parts"]["unified"]["engine"].update({"win-x64": "murmur.cpp"}), "murmur.cpp: no translator"),
    (lambda d: d["parts"]["kitten"].update(threads=8), "kitten: threads: nobody reads that"),
    (lambda d: d["parts"]["kitten"].update(computeType={"win-arm64": "auto"}), "kitten.computeType.win-arm64: only CTranslate2"),
    (lambda d: d["parts"]["kitten"].update(limit=None), "kitten: no limit or start"),
    (lambda d: d["parts"]["kitten"].update(keeps={"threads": 2}), "kitten.keeps: no numbers that say why"),
    (lambda d: d["parts"]["kitten"]["times"][RUN].update(busy=[1, 500]), "Fire stops waiting after"),
    (lambda d: d["parts"]["kitten"]["times"][RUN].update(alone=[9, 9], before={"alone": [1, 1]}), "it keeps its old setting"),
    (lambda d: d["parts"]["kitten"]["times"][RUN].pop("run"), "no run that says so"),
    (lambda d: d["parts"]["kitten"]["times"].update({UNKNOWN: {"alone": [1, 1]}}), "a kind of machine we cannot run has no times"),
    (lambda d: d["rules"]["one processor stays free"].clear(), "no measurement, no maker's page"),
    (lambda d: d["rules"].update({"a whim": {"says": "x", "unproven": "x"}}), "no rule of that name"),
])
def test_what_is_left_out_or_wrong_is_refused(change, said):
    assert any(said in line for line in refused(change)), said


@pytest.mark.parametrize("line, said", [
    ("options.intra_op_num_threads = 4", "set by hand"),
    ("torch.set_num_threads(2)", "set by hand"),
    ('env = {"OMP_NUM_THREADS": "1"}', "set by hand"),
    ('model = Whisper(folder, cpu_threads=8)', "set by hand"),
    ('args = ["--threads", "4"]', "set by hand"),
    ('settings = Given("kitten", "onnxruntime", "processor", 4)', "set by hand"),
    ('session = ort.InferenceSession(path, providers=["CPUExecutionProvider"])', "without its options"),
    ('settings = given("murmur")', "murmur: no entry"),
    ("# num_threads = 4 in a remark", None),
])
def test_a_number_set_by_hand_is_refused(tmp_path, line, said):
    fire = tmp_path / "engine" / "fire_engine"
    fire.mkdir(parents=True)
    for name in ("speech_parts.json", "speech_engines.py", "speech_rules.py", "box_catalog.json"):
        shutil.copy(ENGINE / "fire_engine" / name, fire / name)
    (fire / "murmur.py").write_text(f"x = 1\n{line}\n", encoding="utf-8")
    found = [one for one in checker.check(tmp_path) if "murmur.py" in one]
    assert found == [] if said is None else len(found) == 1 and "engine/fire_engine/murmur.py:2" in found[0] and said in found[0]


def test_without_a_time_is_said_never_passed_and_stops_nothing():
    data = copy.deepcopy(REAL)
    for part in data["parts"].values():
        part.pop("times", None)
    data["turns"].clear()
    data["parts"]["kitten"]["times"] = {RUN: {"alone": [1, 2], "run": "made up"}}
    speech = checker.Speech(REPO, data)
    assert speech.run() == []
    said = speech.unknown()
    assert len(said) == len(data["machines"])  # those we cannot run, and those without a time
    line = next(one for one in said if one.startswith(data["machines"][RUN]["what"]))
    assert "unified" in line and "kitten beside a busy program" in line and "whole turns" in line and "kitten alone" not in line
