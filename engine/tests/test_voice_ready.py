"""One answer to "is the voice ready?" (fire_engine/voice_ready.py), on the engine's real queue over tiny boxes: Light only;
Better picked, with Light arriving first; the listener last; a part that fails; a restart in the middle; a second voice
added later by someone who already has one. Never "ready" before the picked voice's own check and the listener's passed,
and never a percent that stands still while something else goes on."""

from __future__ import annotations

import json
import threading

import pytest

from boxes_fakes import FakeServer, layout as make_layout, make_venv, sha
from fire_engine import editions, voice_ready
from fire_engine.boxes import receipts, runner, tiers
from fire_engine.boxes import recipes as rc

LIGHT, BETTER = "kitten_unified_pvad", "chatterbox_unified_pvad"
KINDS = {"core": "core", "unified": "ears", "whisper": "ears", "kitten": "voice", "chatterbox": "voice"}


class Fire:
    """An engine with a queue the test steps: each box waits at its check until it is let through."""

    def __init__(self, tmp_path, monkeypatch) -> None:
        self.server = FakeServer()
        self.lay = make_layout(tmp_path)
        for name in ("core", "kitten", "asr-latest"):
            make_venv(self.lay, name, ours=True)
        self.recipes = {}
        for box, kind in KINDS.items():
            files = []
            for i, size in enumerate((3000, 5000)):
                data = bytes((i * 31 + j) % 251 for j in range(size))
                files.append({"source": "hf", "repo": f"test-org/{box}", "rev": "a" * 40, "path": f"weights/part{i}.bin",
                              "size": size, "sha256": sha(data)})
                self.server.serve(rc.url(files[-1]), data)
            raw = {"id": box, "label": box.title(), "kind": kind, "venv": "core", "files": files, "steps": [],
                   "check": {"kind": "speak", "phrase": "Ready."}, "licences": []}
            self.recipes[box] = rc.from_dict(raw, sha(json.dumps(raw).encode()))
        monkeypatch.setattr(rc, "load", lambda box: self.recipes[box])
        monkeypatch.setattr(rc, "all_recipes", lambda: list(self.recipes.values()))
        monkeypatch.setattr(rc, "has", lambda box, platform=None: box in self.recipes)
        monkeypatch.setattr(editions, "current", lambda: "alpha")
        self.at_check: dict[str, threading.Event] = {}
        self.let_go: dict[str, threading.Event] = {}
        self.fails: set[str] = set()
        self.quits: set[str] = set()
        self.engine()

    def engine(self) -> None:
        """An engine starts (again): nothing of the last one's memory is left."""
        receipts._coming.clear()
        for box in KINDS:
            self.at_check[box], self.let_go[box] = threading.Event(), threading.Event()
        self.manager = runner.Downloads(layout=self.lay, opener=self.server, uv=None, check=self.check, start_reason=lambda box: None)

    def check(self, layout, recipe, abort, background) -> dict:
        self.at_check[recipe.id].set()
        assert self.let_go[recipe.id].wait(5)
        if recipe.id in self.quits:
            raise runner.Aborted("Fire quit")
        return {"ok": recipe.id not in self.fails, "error": "it didn't speak"}

    def bring(self, *boxes: str, first=("core", "unified", "kitten")) -> None:
        if first:
            tiers.write(self.lay, {"state": "downloading", "boxes": list(first), "dropped": []})
        for box in (*first, *boxes):
            self.manager.start(box)

    def through(self, *boxes: str) -> None:
        for box in boxes:
            assert self.at_check[box].wait(5), box
            self.let_go[box].set()

    def checking(self, box: str) -> None:
        assert self.at_check[box].wait(5), box

    def idle(self) -> None:
        assert self.manager.wait_idle(5)

    def says(self, pipeline: str, language: str = "en") -> dict:
        return voice_ready.answer(pipeline, language, manager=self.manager, opens=self.opens)

    def opens(self, ears: str, voice: str) -> tuple[bool, str | None]:
        """As the voice itself asks when it starts: every box it needs."""
        return receipts.boxes_ready(["core", ears, voice], self.lay)


@pytest.fixture
def fire(tmp_path, monkeypatch):
    one = Fire(tmp_path, monkeypatch)
    yield one
    for event in one.let_go.values():
        event.set()
    one.manager.wait_idle(5)


def brief(now: dict) -> tuple:
    return now["voice"]["name"], now["state"], (now["works"] or {}).get("name")


def test_light_alone_is_ready_only_after_its_own_check(fire):
    assert brief(fire.says(LIGHT)) == ("Light", "missing", None)
    fire.bring()
    fire.through("core", "unified")
    fire.checking("kitten")  # every byte is in, and it hasn't spoken yet
    now = fire.says(LIGHT)
    assert brief(now) == ("Light", "checking", None) and now["percent"] is None  # no 99 while it is checked
    fire.let_go["kitten"].set()
    fire.idle()
    now = fire.says(LIGHT)
    assert brief(now) == ("Light", "ready", None) and now["adding"] is None and now["error"] is None


def test_better_picked_says_light_works_by_name_and_is_ready_only_itself(fire):
    fire.bring("chatterbox")
    fire.through("core", "unified")
    fire.checking("kitten")
    assert brief(fire.says(BETTER)) == ("Better", "downloading", None)  # Light is here, and hasn't spoken yet
    fire.let_go["kitten"].set()
    fire.checking("chatterbox")
    assert brief(fire.says(BETTER)) == ("Better", "checking", "Light")
    fire.let_go["chatterbox"].set()
    fire.idle()
    assert brief(fire.says(BETTER)) == ("Better", "ready", None)


def test_a_voice_is_not_ready_while_fire_cannot_hear(fire):
    """The listener last: the voice's own row says it has arrived, and Fire can't hear a word."""
    fire.bring(first=("core", "kitten"))
    fire.through("core", "kitten")
    fire.idle()
    now = fire.says(LIGHT)
    assert now["state"] == "missing" and now["retry"] == ["unified"] and now["works"] is None
    fire.manager.start("unified")
    fire.checking("unified")
    assert fire.says(LIGHT)["state"] == "checking"
    fire.let_go["unified"].set()
    fire.idle()
    assert fire.says(LIGHT)["state"] == "ready"


@pytest.mark.parametrize("part", ["core", "unified", "kitten"])
def test_a_part_that_fails_is_said_with_what_to_try_again(fire, part):
    fire.fails.add(part)
    fire.bring()
    fire.through("core", "unified", "kitten")
    fire.idle()
    now = fire.says(LIGHT)
    assert now["state"] == "failed" and now["retry"] == [part] and "it didn’t work when Fire tried it" in now["error"] and now["percent"] is None
    assert not fire.opens("unified", "kitten")[0]  # nor does the voice open: its files are whole and its check failed
    fire.fails.clear()
    fire.let_go[part].set()
    fire.manager.start(part)
    fire.idle()
    assert fire.says(LIGHT)["state"] == "ready"


def test_better_failing_leaves_light_speaking_by_name(fire):
    fire.fails.add("chatterbox")
    fire.bring("chatterbox")
    fire.through("core", "unified", "kitten", "chatterbox")
    fire.idle()
    now = fire.says(BETTER)
    assert brief(now) == ("Better", "failed", "Light") and now["retry"] == ["chatterbox"]


def test_a_restart_before_the_check_is_not_ready_and_carries_on(fire):
    """Fire quits with every file in place and the check not yet passed: whole files are no proof, and both voices the
    person asked for go on by themselves, the one after the first launch's included."""
    fire.bring("chatterbox")
    fire.through("core", "unified")
    fire.checking("kitten")
    fire.manager._queue.clear()  # the quit: nothing after this runs in the old engine
    fire.quits.add("kitten")  # the old engine never writes its receipt
    fire.let_go["kitten"].set()
    fire.idle()
    fire.quits.clear()
    fire.engine()
    assert receipts.box_status("kitten", fire.lay).available is False
    assert fire.says(BETTER)["state"] == "missing"
    assert fire.manager.carry_on() == ["kitten", "chatterbox"]
    fire.checking("kitten")
    fire.through("kitten", "chatterbox")
    fire.idle()
    assert brief(fire.says(BETTER)) == ("Better", "ready", None) and receipts.begun(fire.lay) == []


def test_a_restart_never_carries_on_what_the_person_stopped(fire):
    fire.bring("chatterbox")
    fire.checking("core")
    assert fire.manager.cancel("chatterbox")
    fire.through("core", "unified", "kitten")
    fire.idle()
    fire.engine()
    assert fire.manager.carry_on() == [] and receipts.begun(fire.lay) == []


def test_a_second_voice_added_later_never_takes_ready_away(fire):
    fire.bring()
    fire.through("core", "unified", "kitten")
    fire.idle()
    fire.manager.start("chatterbox")
    fire.checking("chatterbox")
    now = fire.says(LIGHT)
    assert brief(now) == ("Light", "ready", None)
    assert now["adding"]["voice"]["name"] == "Better" and now["adding"]["state"] == "checking"
    fire.let_go["chatterbox"].set()
    fire.idle()
    assert fire.says(LIGHT)["adding"] is None and brief(fire.says(BETTER)) == ("Better", "ready", None)


def test_the_percent_is_what_arrived_and_a_small_voice_on_the_way_counts(fire):
    fire.bring("chatterbox")
    fire.checking("core")
    sizes = {box: tiers.size(box) for box in ("core", "unified", "kitten", "chatterbox")}
    now = fire.says(BETTER)
    assert now["state"] == "downloading" and now["percent"] == int(100 * sizes["core"] / sum(sizes.values()))
    assert now["secondsLeft"] is None  # nothing measured yet


def test_the_minutes_stay_while_anything_is_still_to_download(fire, monkeypatch):
    """A part that has arrived is checked while others are still to come: the line keeps its minutes, and says what goes
    on by its own word only once everything is in."""
    monkeypatch.setattr(fire.manager, "speed", lambda: 1000.0)
    fire.bring("chatterbox")
    total = sum(tiers.size(box) for box in ("core", "unified", "kitten", "chatterbox"))
    arrived = 0
    for box in ("core", "unified", "kitten"):
        fire.checking(box)
        arrived += tiers.size(box)
        now = fire.says(BETTER)
        assert (now["state"], now["percent"]) == ("downloading", int(100 * arrived / total)), box
        assert now["secondsLeft"] == round((total - arrived) / 1000), box
        fire.let_go[box].set()
    fire.checking("chatterbox")
    now = fire.says(BETTER)
    assert (now["state"], now["percent"], now["secondsLeft"]) == ("checking", None, None)


def test_a_machine_that_will_not_start_the_voice_is_never_ready(fire):
    fire.bring()
    fire.through("core", "unified", "kitten")
    fire.idle()
    now = voice_ready.answer(LIGHT, "en", manager=fire.manager, opens=lambda e, v: (False, "Unified can't start on this machine: x."))
    assert now["state"] == "failed" and now["error"].startswith("Unified can't start")


def test_the_listener_follows_the_chats_language(fire):
    fire.bring(first=("core", "whisper", "kitten"))
    fire.through("core", "whisper", "kitten")
    fire.idle()
    assert fire.says(LIGHT, "sv")["state"] == "ready"
    assert voice_ready.ears_for("unified", "sv", lambda e: e == "unified", lambda e: False) == "unified"  # hears it until Whisper is here
    assert voice_ready.ears_for("unified", "ja", lambda e: e == "unified", lambda e: False) == "whisper"  # and never this one
    assert voice_ready.ears_for("parakeet", "en", lambda e: e == "unified", lambda e: False) == "unified"


def test_a_box_of_its_own_kind_has_no_answer(fire):
    assert fire.says("gpt_realtime") is None


# ── the time left ───────────────────────────────────────────────────────────────────


def test_the_time_left_waits_for_a_real_measure_and_leaves_out_checks_and_part_files():
    now = [0.0]
    pace = runner.Pace(lambda: now[0])
    mb = 1 << 20
    pace.saw("downloading", 0)
    pace.saw("downloading", 900 * mb)  # a part file taken up again: not this network's speed
    done = 900 * mb
    for second in range(1, 8):
        now[0], done = second, done + mb
        pace.saw("downloading", done)
    assert pace.speed() is None
    now[0], done = 8, done + mb
    pace.saw("downloading", done)
    assert pace.speed() == pytest.approx(mb, rel=0.01)
    pace.saw("setting-up", done)
    now[0] = 300  # a long set-up is no slow download
    pace.saw("downloading", 0)
    now[0] = 301
    pace.saw("downloading", mb)
    assert pace.speed() == pytest.approx(mb, rel=0.01)
    now[0] = 320
    assert pace.speed() is None  # it stands still: no time is honest


def test_a_try_after_a_stop_promises_no_time_from_before_it(fire):
    """Retry with the network still away: nothing arrives, and the pace of an hour ago is no time left."""
    now = [0.0]
    fire.manager._pace = pace = runner.Pace(lambda: now[0])
    for second in range(10):
        now[0] = second
        pace.saw("downloading", second << 20)
    fire.bring("chatterbox")
    fire.fails.add("chatterbox")
    fire.through("core", "unified", "kitten")
    fire.checking("chatterbox")
    assert fire.manager.speed()  # from one part to the next it stays
    fire.let_go["chatterbox"].set()
    fire.idle()
    assert fire.says(BETTER)["state"] == "failed" and fire.manager.speed() is None


# ── the route: the voice to play when the person asks to hear it ────────────────────


@pytest.mark.parametrize("now, found, hear", [
    ("ready", ("chatterbox:en-ada", "chatterbox"), {"id": "chatterbox:en-ada", "language": "en"}),
    ("ready", ("kitten:en.ada", "kitten"), None),  # another engine's voice is not the one that has just arrived
    ("ready", ("", "chatterbox"), None),
    ("checking", ("chatterbox:en-ada", "chatterbox"), None),
])
def test_only_the_ready_voices_own_voice_can_be_heard(monkeypatch, now, found, hear):
    from fastapi import FastAPI
    from fastapi.testclient import TestClient

    from fire_engine import voice_boxes

    class Speech:
        default_language = staticmethod(lambda: "en")
        default_voice = staticmethod(lambda language, base: found)

    monkeypatch.setattr(voice_ready, "answer", lambda pipeline, language: {"voice": {"id": "chatterbox", "name": "Better"}, "state": now})
    app = FastAPI()
    app.state.chat_speech = Speech()
    voice_boxes.mount(app)
    assert TestClient(app).get(f"/api/voice-boxes/ready?pipeline={BETTER}").json().get("hear") == hear
