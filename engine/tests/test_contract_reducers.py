"""AHP's reducers, ported (saint_elmo_kit/ahp_reducers.py), pass AHP 1.1.0's own fixtures (Fire contract).

The fixtures are the pinned copy in packages/saint-elmo-contract/ahp-1.1.0/test-cases/reducers. Only the channels the
contract uses are ported: root, session and chat. The others (terminal, changeset, annotations, automation,
automation run, canvas, resource watch) are not part of saint-elmo/1.0.
"""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from saint_elmo_kit.ahp_reducers import REDUCERS, UNDEF, add_ms, clean, reduce

CASES = Path(__file__).resolve().parents[2] / "packages" / "saint-elmo-contract" / "ahp-1.1.0" / "test-cases" / "reducers"
USED = {"root", "session", "chat"}
ALL = sorted(CASES.glob("*.json"))
OURS = [p for p in ALL if json.loads(p.read_text())["reducer"] in USED]


def test_the_pinned_fixtures_are_there():
    assert len(ALL) == 351
    assert len(OURS) == 283  # chat 180, session 96, root 7


def null_to_undefined(value):
    """AHP's harness (types/reducers.test.ts nullToUndefined): a fixture's null is TypeScript's undefined."""
    if value is None:
        return UNDEF
    if isinstance(value, list):
        return [null_to_undefined(v) for v in value]
    if isinstance(value, dict):
        return {k: null_to_undefined(v) for k, v in value.items()}
    return value


def comparable(value):
    """deepStrictEqual after nullToUndefined: keys count, and null and undefined are the same value."""
    if value is None or value is UNDEF:
        return "<undefined>"
    if isinstance(value, list):
        return [comparable(v) for v in value]
    if isinstance(value, dict):
        return {k: comparable(v) for k, v in value.items()}
    return value


@pytest.mark.parametrize("path", OURS, ids=lambda p: p.stem)
def test_ahp_fixture(path: Path):
    case = null_to_undefined(json.loads(path.read_text()))
    reducer = REDUCERS[case["reducer"]]
    state = case["initial"]
    for action in case["actions"]:
        state = reducer(state, action, lambda _msg: None)
    assert comparable(state) == comparable(case["expected"]), case["description"]


def test_a_reducer_never_mutates_its_input():
    case = json.loads((CASES / "014-session-turncomplete-finalizes-turn.json").read_text())
    before = json.dumps(case["initial"], sort_keys=True)
    state = case["initial"]
    for action in case["actions"]:
        state = reduce("chat", state, action)
    assert json.dumps(case["initial"], sort_keys=True) == before


def test_timestamps_add_like_javascript():
    assert add_ms("1970-01-01T00:00:01.000Z", 8999) == "1970-01-01T00:00:09.999Z"
    assert add_ms("2026-11-18T10:10:00.000Z", 14210.7) == "2026-11-18T10:10:14.210Z"


def test_undefined_is_dropped_like_json():
    assert clean({"a": UNDEF, "b": [UNDEF, 1], "c": {"d": UNDEF}}) == {"b": [None, 1], "c": {}}
