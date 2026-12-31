"""The graphics card (fire_engine/boxes/graphics.py): where there is one, the listener and Better work on it; what it fails at,
the processor does again; and a switch. With stand-ins for the driver and for the programs that hear and speak."""
from __future__ import annotations

import asyncio
import contextlib
import io
import json
import logging
import sys
import tarfile
import time
from pathlib import Path
from types import SimpleNamespace

import numpy as np
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

import made_up_machines as made
from boxes_fakes import Reply, sha
from fire_engine import chatterbox, desktop_gpu, desktop_platform, fire_settings, native_launch, platform_data, speech_engines, speech_numbers, speech_rules, support_facts, this_machine, voice_boxes
from fire_engine.boxes import graphics, graphics_files, one_copy, routes, runner
from fire_engine.boxes import recipes as rc
from fire_engine.stacks import newest_asr
from test_one_copy import until
from test_own_chip import Hears, fire  # noqa: F401  a made-up machine with boxes to install

LOAD = rc.load  # the real one: the made-up machines put their own over it

LINUX, WINDOWS = "amd", "intel, mixed, windows"
SOUND = np.zeros(1600, dtype=np.float32)
LIBRARIES = {"libggml.so": b"the first", "libmtmd.so": b"the second"}

#: A program that hears, or speaks. ``<its name>.json``: what it does at each question; without a plan, it answers.
PROGRAM = """
import json, os, sys, time
from pathlib import Path
import numpy as np
me = Path(__file__)
plan = json.loads(me.with_suffix(".json").read_text()) if me.with_suffix(".json").exists() else []
if plan == "never":
    raise SystemExit("the driver can't")
if plan == "hangs":
    time.sleep(60)
print(json.dumps({"event": "ready"}), flush=True)
for line in sys.stdin:
    ask, step = json.loads(line), plan.pop(0) if plan else {}
    with open(me.with_name("asked"), "a") as out:
        out.write(("card" if "graphics" in me.stem else "processor") + "\\n")
    time.sleep(step.get("late", 0))
    if step.get("dies"):
        os._exit(1)
    if "out" in ask:
        np.save(ask["out"], np.full(12000, 0.1, dtype=np.float32))
    print(json.dumps({"id": ask["id"], "sample_rate": 24000, "text": "heard", **step}), flush=True)
"""


@pytest.fixture
def world(fire, tmp_path, monkeypatch):  # noqa: F811
    """``world(kind, card=…)``: a made-up machine, and what its driver says (``native_launch``: None, it hung)."""
    tools = tmp_path / "tools"
    tools.mkdir()
    for name in graphics.WORKERS.values():
        (tools / name).write_text(PROGRAM)
    library = tmp_path / "libparakeet-vulkan"
    library.write_bytes(b"one")
    monkeypatch.setattr(graphics, "ENGINE", tmp_path)
    monkeypatch.setattr(graphics, "library", lambda: library)
    monkeypatch.setattr(desktop_gpu, "driver_version", lambda: 0)
    monkeypatch.setattr(chatterbox, "mlx_runtimes", lambda: False)
    monkeypatch.setattr(desktop_platform, "mlx_runtimes", lambda: False)

    def make(kind=LINUX, card="exit 0"):
        it = fire(kind, "unified", "chatterbox")
        key = speech_rules.platform_of(this_machine.this())
        monkeypatch.setattr(platform_data, "here", lambda: key)
        LOAD.cache_clear()
        it.key, it.tools, it.asked, it.again = key, tools, [], again
        monkeypatch.setattr(native_launch, "_launch", lambda *a, **_k: it.asked.append(a) or card)
        it.again()
        return it

    def again():
        """Fire starts again."""
        monkeypatch.setattr(graphics, "_kept", None)
        graphics.card.cache_clear()

    yield make
    graphics.card.cache_clear()
    LOAD.cache_clear()  # it was read for the made-up machine


@pytest.fixture(params=["unified", "chatterbox"])
def part(request, world, tmp_path, monkeypatch):
    """``part(plan, …)``: the listener, and Better, on a machine with a card. ``.work()``: one sentence, and who was asked for it."""
    box, open_ones = request.param, []
    today = tmp_path / "tools" / "today.py"
    today.write_text(PROGRAM)
    monkeypatch.setattr(graphics_files, "here", lambda _box: {"model": today})
    monkeypatch.setattr(chatterbox, "ref_path", lambda _voice: today)

    def make(plan=(), processor=(), kind=LINUX, card="exit 0", start_s=20):
        it = world(kind, card)
        (it.tools / graphics.WORKERS[box]).with_suffix(".json").write_text(json.dumps(plan))
        today.with_suffix(".json").write_text(json.dumps(processor))
        how = {"python_path": Path(sys.executable), "worker_path": today, "startup_timeout_s": start_s, "response_timeout_s": 1.5}
        one = newest_asr.Ears(**how) if box == "unified" else chatterbox.ChatterboxTTS(**how)
        one.box = box
        open_ones.append(one)

        def work():
            asked = it.tools / "asked"
            asked.unlink(missing_ok=True)
            if box == "unified":
                assert one.transcribe(SOUND) == "heard"
            else:
                assert len(one.render("One.", "a voice")[0]) == 12000
            return asked.read_text().split()
        it.box, it.work, it.one = box, work, one
        return it

    yield make
    for one in open_ones:
        one.close()


# ── the card works, or the processor does it ────────────────────────────────────────


@pytest.mark.parametrize("kind", [LINUX, WINDOWS])
def test_a_card_that_works_is_used_from_the_first_sentence(part, kind):
    it = part(kind=kind)
    assert [it.work(), it.work()] == [["card"], ["card"]] and speech_rules.given(it.box).runs_on == "graphics"
    assert len(it.asked) == 1  # the driver is asked once


@pytest.mark.parametrize("card", ["exit 1", None, "signal 11"])
def test_no_card_or_a_driver_that_crashes_or_hangs_leaves_the_processor(part, card):
    it = part(card=card)
    assert it.work() == ["processor"] and speech_rules.given(it.box).runs_on == "processor" and graphics.is_on()


@pytest.mark.parametrize("kind", ["apple", "apple, intel", "qualcomm, translated"])
def test_other_computers_do_what_they_did(world, kind):
    it = world(kind)
    assert not graphics.card() and graphics.worker("unified") is graphics.worker("chatterbox") is None and it.asked == []


@pytest.mark.parametrize("plan", ["never", "hangs"])
def test_a_card_that_does_not_start_costs_no_sentence(part, plan):
    it = part(plan, start_s=2)
    assert it.work() == ["processor"] and not graphics.is_on()


@pytest.mark.parametrize("step", [{"dies": True}, {"error": "the device was lost"}, {"late": 4}])
@pytest.mark.parametrize("before", [0, 1])
def test_the_processor_does_the_sentence_the_card_fails_at_and_every_one_after_it(part, step, before, caplog):
    it = part([*[{}] * before, step])
    for _ in range(before):
        assert it.work() == ["card"]
    began = time.monotonic()
    with caplog.at_level(logging.WARNING):
        assert it.work() == ["card", "processor"]
    assert time.monotonic() - began < 8 and "the graphics card failed" in caplog.text
    assert it.work() == ["processor"] and speech_rules.given(it.box).runs_on == "processor"


def test_a_sentence_both_fail_at_is_not_the_cards_fault(part):
    it = part([{"error": "no"}], [{"error": "no"}])
    with pytest.raises(RuntimeError):
        it.work()
    assert graphics.is_on()


def test_a_card_that_failed_stays_off_until_fire_is_updated(part, monkeypatch):
    it = part([{"dies": True}])
    it.work()
    it.again()
    assert not graphics.is_on() and graphics.worker(it.box) is None
    monkeypatch.setattr(speech_numbers, "release", lambda: "the next one")
    assert graphics.is_on() and graphics.worker(it.box)


def test_an_nvidia_card_better_already_speaks_on_follows_the_same_rules(world, monkeypatch):
    world()
    monkeypatch.setattr(desktop_gpu, "driver_version", lambda: 12060)
    assert speech_rules.given("chatterbox").runs_on == "graphics" and graphics.worker("chatterbox") is None
    graphics.off("chatterbox", "it failed")
    assert speech_rules.given("chatterbox").runs_on == "processor"


# ── the switch ──────────────────────────────────────────────────────────────────────


@pytest.fixture
def page(monkeypatch):
    monkeypatch.setattr(routes, "voice_chosen", lambda: None)
    app = FastAPI()
    voice_boxes.mount(app)
    with TestClient(app) as client:
        client.switch = lambda: client.get("/api/voice-boxes").json()["graphics"]
        client.turn = lambda on: client.post("/api/voice-boxes/graphics", json={"on": on}).status_code
        yield client


def test_the_switch_goes_to_the_processor_and_back(part, page, monkeypatch, tmp_path):
    it = part()
    monkeypatch.setattr(graphics, "restart", it.one.rest)
    assert page.switch() is True and it.work() == ["card"]
    process = it.one._process
    assert page.turn(False) == 200 and page.switch() is False and until(lambda: process.poll() is not None)
    assert it.work() == ["processor"]
    it.again()
    monkeypatch.setattr(speech_numbers, "release", lambda: "the next one")  # what the person chose, an update leaves
    assert page.switch() is False
    process = it.one._process
    assert page.turn(True) == 200 and page.switch() is True and until(lambda: process.poll() is not None)
    assert it.work() == ["card"]


def test_the_switch_shows_a_card_that_failed_and_turns_it_on_again(part, page):
    it = part([{"dies": True}])
    it.work()
    assert page.switch() is False and page.turn(True) == 200 and page.switch() is True and graphics.worker(it.box)


def test_without_a_card_there_is_no_switch(world, page):
    world(card="exit 1")
    assert page.switch() is None and page.turn("yes") == 400


def test_the_switch_closes_what_is_loaded(monkeypatch):
    closed = []
    monkeypatch.setattr(one_copy, "rest", closed.append)
    graphics.restart()
    assert closed == ["unified", "chatterbox"]


# ── the files Better needs for it ───────────────────────────────────────────────────


@pytest.fixture
def files(world, monkeypatch):
    """``files(…)``: a machine with both boxes installed, and the files on a made-up server."""
    def make(voice="chatterbox_unified_pvad", **how):
        it = world(**how)
        out = io.BytesIO()
        with tarfile.open(fileobj=out, mode="w:gz") as packed:
            for name, data in {**LIBRARIES, "a-program": b"not needed"}.items():
                member = tarfile.TarInfo(f"release/{name}")
                member.size = len(data)
                packed.addfile(member, io.BytesIO(data))
        archive = out.getvalue()
        pin = {"url": "https://example.test/release.tar.gz", "size": len(archive), "sha256": sha(archive), "load": list(LIBRARIES),
               "files": {name: {"member": f"release/{name}", "size": len(data), "sha256": sha(data)} for name, data in LIBRARIES.items()}}
        said = {"library": {"folder": "a-voice/release-1", "version": "1", "win-x64": pin, "linux-x64": pin}}
        it.server.serve(pin["url"], archive)
        for name in ("model", "sound"):
            data = name.encode() * 100
            said[name] = {"source": "hf", "repo": "test-org/voice", "rev": "b" * 40, "path": f"{name}.gguf", "dest": f"a-voice/{name}.gguf", "size": len(data), "sha256": sha(data)}
            it.server.serve(rc.url(said[name]), data)
        monkeypatch.setattr(graphics_files, "recipe", lambda box: said if box == "chatterbox" else None)
        for box in range(2):
            it.install(Hears(), box)
        it.server.requests.clear()
        it.said, it.voice = said, voice
        monkeypatch.setattr(fire_settings, "store", lambda _root: SimpleNamespace(view=lambda: {"values": {fire_settings.VOICE_BOX: it.voice}}))
        it.manager = runner.Downloads(layout=it.layout, opener=it.server, uv=it.uv_path, check=Hears(), start_reason=lambda _box: None)

        def top_up():
            queued = it.manager.top_up_parts()
            assert it.manager.wait_idle(60)
            return queued
        it.top_up = top_up
        return it
    return make


@pytest.mark.parametrize("kind", [LINUX, WINDOWS])
def test_they_come_once_for_a_person_who_chose_better_and_go_with_it(files, kind):
    it = files(kind=kind)
    assert graphics.worker("chatterbox") is None and it.top_up() == ["chatterbox"]
    here = graphics_files.here("chatterbox")
    assert [path.read_bytes() for path in here["libraries"]] == list(LIBRARIES.values()) and here["model"].is_file()
    assert sorted(path.name for path in here["libraries"][0].parent.iterdir()) == sorted(LIBRARIES)  # nothing else of the archive
    assert not list((it.layout.models / ".staging").glob("release*"))
    assert graphics.worker("chatterbox") and it.top_up() == []
    assert support_facts._runs("chatterbox", "voice") == {"voiceLibrary": "llama.cpp", "voiceLibraryVersion": "1", "voiceRunsOn": "graphics"}
    it.manager.remove("chatterbox")
    assert not (it.layout.models / "a-voice").exists() and graphics.worker("chatterbox") is None


def test_nobody_else_downloads_them(files, monkeypatch):
    it = files(voice="kitten_unified_pvad")
    assert it.top_up() == []
    it.voice = "chatterbox_unified_pvad"
    graphics.turn(False)
    assert it.top_up() == []
    graphics.turn(True)
    monkeypatch.setattr(desktop_gpu, "driver_version", lambda: 12060)  # an NVIDIA card makes the voice already
    assert it.top_up() == []
    monkeypatch.setattr(desktop_gpu, "driver_version", lambda: 0)
    monkeypatch.setattr(native_launch, "_launch", lambda *_a, **_k: "exit 1")
    it.again()
    assert it.top_up() == [] and not it.server.requests


def test_choosing_better_in_the_settings_downloads_them(files, monkeypatch, tmp_path):
    it = files()
    monkeypatch.setattr(routes, "_downloads", it.manager)
    monkeypatch.setenv("FIRE_BOXES_ADOPT", "1")
    routes.voice_chosen()
    assert until(lambda: graphics.worker("chatterbox") is not None, 60) and it.manager.wait_idle(20)


def test_a_download_that_fails_shows_nothing_and_goes_on_the_next_time(files):
    it = files()
    sound = rc.url(it.said["sound"])
    it.server.script(sound, Reply(404))
    assert it.top_up() == ["chatterbox"] and it.manager.list() == [] and graphics.worker("chatterbox") is None
    it.server.scripts.clear()
    assert it.top_up() == ["chatterbox"] and graphics.worker("chatterbox")


def test_an_archive_with_another_library_in_it_is_not_used(files):
    it = files()
    it.said["library"][it.key]["files"]["libmtmd.so"]["sha256"] = "0" * 64
    it.top_up()
    assert graphics_files.here("chatterbox") is None and not (it.layout.models / "a-voice" / "release-1").exists()


def test_the_real_recipe_names_whole_files():
    said = graphics_files.recipe("chatterbox")
    assert set(speech_rules.parts()["chatterbox"]["graphics"]["on"]) == {key for key in said["library"] if key.endswith("-x64")}
    for key in ("win-x64", "linux-x64"):
        library = said["library"][key]
        assert set(library["load"]) < set(library["files"]) and "/b13368/" in library["url"]
        for file in (library, *library["files"].values(), said["model"], said["sound"]):
            assert file["size"] > 0 and len(file["sha256"]) == 64
    assert all(said[name]["repo"] == "ggml-org/chatterbox-GGUF" and len(said[name]["rev"]) == 40 for name in ("model", "sound"))
    assert all((Path(newest_asr.TOOLS) / name).is_file() for name in graphics.WORKERS.values())


# ── which card ──────────────────────────────────────────────────────────────────────


class Ggml:
    """ggml's list of devices, as the library has it: name, kind (1 a card, 2 built in) and what it is called."""

    def __init__(self, *devices):
        def answer(found):
            return type("F", (), {"__call__": staticmethod(found)})()
        self.ggml_backend_dev_by_type = answer(lambda kind: next((n for n, d in enumerate(devices, 1) if d[1] == kind), None))
        self.ggml_backend_dev_name = answer(lambda n: devices[n - 1][0].encode())
        self.ggml_backend_dev_description = answer(lambda n: devices[n - 1][2].encode())


@pytest.mark.parametrize("devices, name", [
    ((("Vulkan0", 2, "a small one"), ("Vulkan1", 1, "a card")), "Vulkan1"),
    ((("Vulkan0", 1, "a card"), ("Vulkan1", 1, "another")), "Vulkan0"),
    ((("Vulkan0", 2, "a small one"),), "Vulkan0"),
])
def test_of_several_chips_ggmls_own_choice_is_taken(monkeypatch, devices, name):
    told = {}
    monkeypatch.setattr(desktop_platform, "tell_library", told.__setitem__)
    assert speech_engines.parakeet_cpp_chip(Ggml(*devices)) == dict((d[0], d[2]) for d in devices)[name]
    assert told == {"PARAKEET_DEVICE": name}


def test_no_chip_and_a_chip_that_did_not_take_the_model_are_failures():
    """The library itself goes to the processor without a word, where nobody could tell."""
    with pytest.raises(RuntimeError, match="no graphics card"):
        speech_engines.parakeet_cpp_chip(Ggml())
    given = speech_rules.Given("unified", "parakeet.cpp", speech_rules.GRAPHICS, build="vulkan")
    for pools, fails in ((1, False), (2, True)):
        library = SimpleNamespace(parakeet_capi_set_concurrency=type("F", (), {"__call__": staticmethod(lambda *_a, n=pools: n)})())
        if fails:
            with pytest.raises(RuntimeError, match="did not take"):
                speech_engines.parakeet_cpp(given, library, None)
        else:
            speech_engines.parakeet_cpp(given, library, None)


def test_the_question_is_asked_in_a_program_of_its_own(monkeypatch, tmp_path):
    """The real one: a file that is no library is no card, and nothing of it reaches Fire."""
    broken = tmp_path / "libparakeet-vulkan"
    broken.write_bytes(b"no library")
    monkeypatch.setattr(graphics, "library", lambda: broken)
    monkeypatch.setattr(graphics, "_served", lambda _box: True)
    graphics.card.cache_clear()
    assert graphics.card() is False
    graphics.card.cache_clear()


# ── what follows from it ────────────────────────────────────────────────────────────


@pytest.mark.parametrize("kind", made.KINDS)
def test_the_other_parts_keep_their_threads(monkeypatch, tmp_path, kind):
    machine = made.lay(monkeypatch, tmp_path, kind)

    def others(on):
        return [speech_rules.given(name, machine, cuda=lambda *_a: False, card=lambda part: on and part == "unified") for name in speech_rules.parts() if name != "unified"]

    assert others(True) == others(False)


def test_the_report_says_graphics_or_processor(world):
    world()
    assert support_facts._runs("unified", "listener")["listenerRunsOn"] == "graphics"
    graphics.turn(False)
    assert support_facts._runs("unified", "listener")["listenerRunsOn"] == "processor"
