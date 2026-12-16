"""A listener that answers late costs one sentence, never the ones after it (fire_engine/stacks/newest_asr.py, Ears)."""

import json
import sys
import time

import numpy as np
import pytest

from fire_engine.stacks import newest_asr

#: A worker that follows a plan, one step a question, across its restarts: how long it takes, and what it does.
WORKER = """
import json, os, sys, time
from pathlib import Path
here = Path(__file__).parent
with open(here / "starts", "a") as out:
    out.write(f"{os.getpid()}\\n")
print(json.dumps({"event": "ready"}), flush=True)
for line in sys.stdin:
    request = json.loads(line)
    count = int((here / "count").read_text()) if (here / "count").exists() else 0
    (here / "count").write_text(str(count + 1))
    plan = json.loads((here / "plan").read_text())
    step = plan[count] if count < len(plan) else {}
    time.sleep(step.get("late", 0))
    if step.get("dies"):
        raise SystemExit(1)
    answer = {"id": step.get("id", request["id"])}
    answer.update({"error": step["error"]} if "error" in step else {"text": f"sentence {count + 1}"})
    print(json.dumps(answer), flush=True)
"""
SOUND = np.zeros(1600, dtype=np.float32)


@pytest.fixture
def ears(tmp_path):
    (tmp_path / "worker.py").write_text(WORKER)
    made = []

    def make(*plan, first=30.0, later=1.0):
        (tmp_path / "plan").write_text(json.dumps(plan))
        made.append(newest_asr.Ears(python_path=newest_asr.Path(sys.executable), worker_path=tmp_path / "worker.py",
                                    startup_timeout_s=first, response_timeout_s=later))
        made[-1].starts = lambda: len((tmp_path / "starts").read_text().split())
        return made[-1]

    yield make
    for one in made:
        one.close()


def test_a_late_answer_at_the_start_leaves_the_next_sentence_its_own(ears):
    hears = ears({"late": 6}, first=3.0)
    with pytest.raises(TimeoutError):
        hears.transcribe(SOUND)
    time.sleep(3.5)  # the late answer would be in the pipe by now
    assert [hears.transcribe(SOUND) for _ in range(3)] == ["sentence 2", "sentence 3", "sentence 4"]
    assert hears.starts() == 2


def test_a_late_answer_in_a_conversation_leaves_the_next_sentence_its_own(ears):
    hears = ears({}, {}, {"late": 3})
    assert [hears.transcribe(SOUND) for _ in range(2)] == ["sentence 1", "sentence 2"]
    with pytest.raises(TimeoutError):
        hears.transcribe(SOUND)
    time.sleep(2.5)
    assert [hears.transcribe(SOUND) for _ in range(2)] == ["sentence 4", "sentence 5"]
    assert hears.starts() == 2


def test_the_first_question_after_every_start_gets_the_starts_time(ears):
    hears = ears({"late": 2}, {"late": 3}, {"late": 2}, {})
    assert hears.transcribe(SOUND) == "sentence 1"  # slower than a later question may be
    with pytest.raises(TimeoutError):
        hears.transcribe(SOUND)
    assert hears.transcribe(SOUND) == "sentence 3"  # a new worker, slow again: waited for, not restarted for ever
    assert hears.starts() == 2


@pytest.mark.parametrize("step, starts", [
    ({"error": "no such file"}, 1),  # its own word on this question: it stays
    ({"id": "another question"}, 2),
    ({"id": "another question", "error": "no such file"}, 2),
    ({"dies": True}, 2),
])
def test_only_a_worker_that_lost_its_place_is_restarted(ears, step, starts):
    hears = ears({}, step)
    hears.transcribe(SOUND)
    with pytest.raises(RuntimeError):
        hears.transcribe(SOUND)
    assert hears.transcribe(SOUND) == "sentence 3" and hears.starts() == starts


def test_fires_listeners_are_these():
    for asr in (newest_asr.UNIFIED, newest_asr.WHISPER, newest_asr.PARAKEET_UNIFIED):
        assert isinstance(newest_asr.NewestAsrStack(asr).make_transcriber(), newest_asr.Ears)
