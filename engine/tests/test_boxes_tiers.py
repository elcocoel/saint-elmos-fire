"""The order of the downloads (fire_engine/boxes/tiers.py): nothing before the person presses, then the first
launch's boxes (the core box, the ears for the machine's language, the light voice, or the first
voice that speaks that language), and every download after them waits in the queue by capability: ears a language
needs, small, medium (Chatterbox), the full chooser's others, large. Never all transcribers, then all voices."""

from __future__ import annotations

import threading
import time

import pytest

from boxes_fakes import FakeServer, layout as make_layout, make_venv, tiny_recipe
from conftest import DEV_EDITION
from fire_engine.boxes import receipts, runner, tiers
from fire_engine.boxes import recipes as rc

IDS = ("core", "kokoro", "parakeet", "chatterbox", "unified", "whisper", "voxcpm2", "kitten", "fish")


@pytest.fixture
def lay(tmp_path):
    out = make_layout(tmp_path)
    make_venv(out, "core", ours=True)
    for name in ("asr-latest", "kitten"):
        make_venv(out, name, ours=True)
    return out


@pytest.fixture
def boxes(monkeypatch):
    """Every box id as a tiny recipe of its own (nothing downloads: the queue isn't run)."""
    server = FakeServer()
    made = {box_id: tiny_recipe(server, box_id=box_id) for box_id in IDS}
    monkeypatch.setattr(rc, "load", lambda box_id: made[box_id])
    monkeypatch.setattr(rc, "all_recipes", lambda: [made[i] for i in IDS])
    return made


def queued(lay, *asked, first=None, monkeypatch=None) -> list[str]:
    mgr = runner.Downloads(layout=lay, opener=FakeServer(), uv=None, check=lambda *a: {"ok": True})
    mgr._kick = lambda: None  # look at the queue, don't run it
    if first is not None:
        tiers.write(lay, {"state": "downloading", "boxes": first, "dropped": []})
    for box_id in asked:
        mgr.start(box_id)
    return [job.recipe.id for job in mgr._queue]


def test_the_data_names_every_box_once_and_medium_is_chatterbox():
    table = tiers.data()
    named = [box for bucket in tiers.BUCKETS for box in table[bucket]]
    assert sorted(named) == sorted(set(IDS) - {"core"}) and len(named) == len(set(named))
    assert table["medium"] == ["chatterbox"] and table["light"] == "kitten" and "voxcpm2" in table["others"]


def test_ears_then_small_then_medium_then_the_rest_then_large(lay, boxes):
    asked = ("fish", "voxcpm2", "chatterbox", "kokoro", "whisper", "parakeet", "core")
    assert queued(lay, *asked) == ["core", "whisper", "kokoro", "chatterbox", "voxcpm2", "parakeet", "fish"]


def test_the_first_launchs_boxes_go_first_in_their_own_order(lay, boxes):
    first = ["core", "whisper", "kitten"]  # a Swedish machine
    got = queued(lay, "fish", "chatterbox", "unified", "kitten", "whisper", "core", first=first)
    assert got == ["core", "whisper", "kitten", "unified", "chatterbox", "fish"]


def test_a_download_asked_for_later_waits_where_its_rank_puts_it_never_behind_the_giant(lay, boxes):
    mgr = runner.Downloads(layout=lay, opener=FakeServer(), uv=None, check=lambda *a: {"ok": True})
    mgr._kick = lambda: None
    for box_id in ("fish", "chatterbox"):
        mgr.start(box_id)
    mgr.start("whisper")  # setup's second language, asked for after the voices
    assert [job.recipe.id for job in mgr._queue] == ["whisper", "chatterbox", "fish"]


def test_the_list_is_in_the_order_the_downloads_arrive_not_the_order_they_were_asked_for(lay, boxes):
    """The downloads list reads GET /api/voice-boxes/downloads as it comes: what ran first, the
    one running, then the queue's order."""
    mgr = runner.Downloads(layout=lay, opener=FakeServer(), uv=None, check=lambda *a: {"ok": True})
    mgr._kick = lambda: None
    for box_id in ("fish", "chatterbox", "kitten", "unified", "core"):
        mgr.start(box_id)
    assert [row["id"] for row in mgr.list()] == ["core", "unified", "kitten", "chatterbox", "fish"]
    mgr._ran.append(mgr._queue.popleft().recipe.id)  # the core box ran
    mgr.start("whisper")
    assert [row["id"] for row in mgr.list()] == ["core", "unified", "whisper", "kitten", "chatterbox", "fish"]


@pytest.mark.parametrize("box_id, group", [("core", "ears"), ("unified", "ears"), ("whisper", "ears"),
                                           ("kitten", "small"), ("kokoro", "small"), ("chatterbox", "medium"),
                                           ("parakeet", "others"), ("voxcpm2", "others"), ("fish", "large"),
                                           ("nobody", "others")])
def test_each_box_has_its_group_in_the_list(box_id, group):
    assert tiers.group(box_id) == group


def test_within_a_bucket_the_smaller_download_first(lay, monkeypatch):
    server = FakeServer()
    made = {box_id: tiny_recipe(server, box_id=box_id, sizes=(size,))
            for box_id, size in (("parakeet", 9000), ("voxcpm2", 6000), ("fish", 100))}
    monkeypatch.setattr(rc, "load", lambda box_id: made[box_id])
    assert queued(lay, "fish", "parakeet", "voxcpm2") == ["voxcpm2", "parakeet", "fish"]


# ── what the first launch brings ────────────────────────────────────────────────────


@pytest.mark.parametrize("languages, memory, boxes_", [
    (["en-US"], 16, ["core", "unified", "kitten"]),
    (["en-GB", "sv-SE"], 16, ["core", "unified", "kitten"]),
    (["sv-SE", "en-US"], 16, ["core", "whisper", "kitten"]),  # Unified hears Swedish badly: Whisper
    (["da-DK"], 16, ["core", "whisper", "kitten"]),
    (["de-DE"], 8, ["core", "unified", "kitten"]),
    (["pl-PL"], 16, ["core", "unified", "kitten"]),  # no voice of ours speaks Polish, Norwegian or Portugal's
    (["nb-NO"], 32, ["core", "whisper", "kitten"]),  # Portuguese: the light voice, for the user's other languages
    (["pt-PT"], 16, ["core", "unified", "kitten"]),
    (["pt-BR"], 16, ["core", "unified", "kitten"]),
    (["xx-XX"], 16, ["core", "unified", "kitten"]),  # a language Fire doesn't know: English
])
@pytest.mark.usefixtures("every_language")
def test_the_first_launch_brings_the_core_the_ears_and_the_voice_for_the_machines_language(languages, memory, boxes_):
    assert tiers.pick_first_launch(languages, memory)["boxes"] == boxes_


def test_it_starts_on_an_empty_install_once_and_carries_on_after_a_relaunch(lay, boxes):
    mgr = runner.Downloads(layout=lay, opener=FakeServer(), uv=None, check=lambda *a: {"ok": True})
    mgr._kick = lambda: None
    pick = lambda: {"language": "sv", "group": "SV", "boxes": ["core", "whisper", "kitten"]}  # noqa: E731
    assert mgr.first_launch(pick) == ["core", "whisper", "kitten"]
    assert [job.recipe.id for job in mgr._queue] == ["core", "whisper", "kitten"]
    assert tiers.read(lay)["state"] == "downloading" and tiers.brought(lay) == ["core", "whisper", "kitten"]
    assert mgr.cancel("kitten") is True and tiers.pending(lay) == ["core", "whisper"]  # cancelled stays cancelled
    again = runner.Downloads(layout=lay, opener=FakeServer(), uv=None, check=lambda *a: {"ok": True})
    again._kick = lambda: None
    assert again.first_launch(lambda: pytest.fail("picked twice")) == ["core", "whisper"]


def test_an_install_that_has_a_box_is_left_as_it_is_for_good(lay, boxes):
    recipe = boxes["kokoro"]
    server = FakeServer()
    for f in recipe.files:
        path = rc.target(lay, f)
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(b"x" * f["size"])  # here at its size: available (adoptable)
    assert receipts.status(lay, recipe).available
    mgr = runner.Downloads(layout=lay, opener=server, uv=None, check=lambda *a: {"ok": True})
    mgr._kick = lambda: None
    assert mgr.first_launch(lambda: pytest.fail("an install with a box picks nothing")) == []
    assert tiers.read(lay)["state"] == "skipped" and tiers.brought(lay) == [] and list(mgr._queue) == []


def test_an_updated_install_whose_libraries_are_on_their_way_is_no_first_launch(lay, boxes):
    """An update re-synced the window's venv: Kokoro's files and receipt are here, its libraries not yet (missing for a
    moment). The first launch must leave that install alone."""
    recipe = boxes["kokoro"]
    lay.needs = {"kokoro": ("kokoro",)}
    for f in recipe.files:
        path = rc.target(lay, f)
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(b"x" * f["size"])
    receipts.write(lay, recipe, check={"ok": True}, venv="kept", placed=[], adopted=True)
    assert receipts.status(lay, recipe).state == "missing"
    mgr = runner.Downloads(layout=lay, opener=FakeServer(), uv=None, check=lambda *a: {"ok": True})
    mgr._kick = lambda: None
    assert mgr.first_launch(lambda: pytest.fail("an existing install picks nothing")) == []
    assert tiers.read(lay)["state"] == "skipped"


def test_it_is_done_once_every_box_it_started_is_here(lay, boxes):
    tiers.write(lay, {"state": "downloading", "boxes": ["core", "unified", "kitten"], "dropped": ["kitten"]})
    here = {"core"}
    tiers.settle(lay, lambda box: box in here)
    assert tiers.read(lay)["state"] == "downloading"
    here.add("unified")
    tiers.settle(lay, lambda box: box in here)
    assert tiers.read(lay)["state"] == "done" and tiers.pending(lay) == []
    assert tiers.brought(lay) == ["core", "unified", "kitten"]  # setup still opens by itself with these


# ── nothing before the press ───────────────────────────────────────────────────────


@pytest.fixture
def engine(lay, boxes, monkeypatch):
    """The download routes as an engine mounts them, its own downloads on (as in the app), on this scratch install.
    Returns (the page's client, the queue): mounting is the engine's start."""
    from fastapi import FastAPI
    from fastapi.testclient import TestClient

    from fire_engine.boxes import routes

    monkeypatch.setenv("FIRE_BOXES_ADOPT", "1")
    monkeypatch.setattr(routes, "ADOPT_DELAY_S", 0.05)
    monkeypatch.setattr(routes, "_pick", lambda: {"language": "en", "group": "EN", "boxes": ["core", "unified", "kitten"]})
    made = []

    def start():
        mgr = runner.Downloads(layout=lay, opener=FakeServer(), uv=None, check=lambda *a: {"ok": True},
                               start_reason=lambda box: None)
        mgr._kick = lambda: None
        monkeypatch.setattr(routes, "_downloads", mgr)
        monkeypatch.setattr(routes, "_adopt_timer", None)
        app = FastAPI()
        routes.mount(app)
        made.append(routes._adopt_timer)
        time.sleep(0.4)  # its threads: what carries on, and the minute's adoption
        return TestClient(app), mgr

    yield start
    for timer in made:
        timer.cancel()


def waiting(mgr) -> list[str]:
    return [job.recipe.id for job in mgr._queue]


def test_a_fresh_install_downloads_nothing_until_the_person_presses(engine, lay):
    page, mgr = engine()
    assert waiting(mgr) == [] and page.get("/api/voice-boxes/downloads").json() == []
    assert tiers.read(lay) is None, "and nothing says a first launch began"
    page, mgr = engine()  # a relaunch is no press
    assert waiting(mgr) == []
    assert page.post("/api/voice-boxes/chatterbox/download").status_code == 200
    assert waiting(mgr) == ["core", "unified", "kitten", "chatterbox"], "listening, the light voice, then the rest"
    page, mgr = engine()  # a relaunch while they download carries on, with no new press: the voice they picked too
    assert waiting(mgr) == ["core", "unified", "kitten", "chatterbox"]
    assert page.post("/api/voice-boxes/chatterbox/cancel").json()["cancelled"]
    _page, mgr = engine()  # what they stopped stays stopped
    assert waiting(mgr) == ["core", "unified", "kitten"]


def test_a_download_the_first_press_began_before_the_update_carries_on(engine, lay):
    """An install from before this rule, its first boxes still on their way: its marker is all it needs."""
    tiers.write(lay, {"state": "downloading", "language": "sv", "group": "SV", "boxes": ["core", "whisper", "kitten"],
                      "dropped": ["kitten"]})
    _page, mgr = engine()
    assert waiting(mgr) == ["core", "whisper"]


def test_an_install_with_a_voice_gets_only_what_it_asks_for(engine, lay, boxes):
    for f in boxes["kokoro"].files:
        path = rc.target(lay, f)
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(b"x" * f["size"])
    page, mgr = engine()
    assert tiers.read(lay)["state"] == "skipped"
    asked = lambda: [job.recipe.id for job in mgr._queue if not job.entry.background]  # noqa: E731
    assert "kokoro" in waiting(mgr) and asked() == [], "what is here is adopted in the background, as before"
    page.post("/api/voice-boxes/chatterbox/download")
    assert asked() == ["chatterbox"], "no first boxes on an install that has one"


def test_setups_one_press_starts_the_voices_and_connects_that_app(engine, lay):
    from fire_engine import first_run

    page, mgr = engine()
    connected = []

    async def listing():
        return []

    async def connect(home):
        connected.append(home)
        return 200, {"ok": True, "id": home}

    first_run.mount(page.app, listing, connect)
    press = {"home": "codex", "boxes": ["chatterbox"]}
    assert page.post("/api/first-run/start", json=press).status_code == 403, "the page's own button only"
    ours = {"x-fire-action": "1"}
    assert page.post("/api/first-run/start", json={"boxes": "all"}, headers=ours).status_code == 400
    assert waiting(mgr) == [] and connected == []
    answer = page.post("/api/first-run/start", json=press, headers=ours)
    assert answer.status_code == 200 and answer.json()["ok"] is True
    assert answer.json()["home"] == {"ok": True, "id": "codex"}
    assert [row["id"] for row in answer.json()["boxes"]] == ["chatterbox"]
    assert connected == ["codex"] and waiting(mgr) == ["core", "unified", "kitten", "chatterbox"]


def test_page_one_voice_settings_and_the_queue_show_one_order():
    """Setup's page one (both columns), Voice settings' boxes and the queue read one order: tiers.queue_order (the core,
    the ears, the small voice, then the rest by tier). Brief SETUP-ORDER."""
    from fire_engine import first_run, voice_boxes

    answer = first_run.chooser({"chip": "Apple M4 Max", "memoryGb": 64, "languages": ["en-US"]}, need=["EN"], nice=[],
                               inventory=False)
    settings = [row["id"] for row in voice_boxes.rows(None, memory_gb=64)["boxes"]]
    for kind in ("ears", "voice"):
        page_one = [row["id"] for row in answer["options"] if row["kind"] == kind and row["built"]]
        assert page_one == tiers.queue_order(page_one)
        assert [i for i in settings if i in page_one] == page_one
    assert settings[:3] == ["unified", "whisper", "parakeet"] and settings.index("kitten") < settings.index("chatterbox")
    if DEV_EDITION:  # Fish is the dev edition's
        assert settings.index("chatterbox") < settings.index("fish")


def test_the_receipt_reads_in_the_queues_order():
    from fire_engine import first_run

    plan = first_run.installation_plan(["fish", "chatterbox", "kitten", "unified"], True)
    if plan.get("error"):
        pytest.skip(plan["error"])
    # alpha plans no Fish (the dev edition's box): its last two are the small voice and Chatterbox
    assert plan["ids"] == tiers.queue_order(plan["ids"])
    assert plan["ids"][-2:] == (["chatterbox", "fish"] if DEV_EDITION else ["kitten", "chatterbox"])
    assert [row["id"] for row in plan["rows"]] == plan["ids"]


def test_a_box_another_installed_box_needs_stays(lay, boxes):
    """Whisper brings Unified (its guard): Unified can't be removed while Whisper is here; nor while it downloads."""
    mgr = runner.Downloads(layout=lay, opener=FakeServer(), uv=None, check=lambda *a: {"ok": True})
    mgr._kick = lambda: None
    mgr._available = lambda box_id: box_id == "whisper"
    with pytest.raises(ValueError, match="Required by Whisper"):
        mgr.remove("unified")
    mgr.start("kitten")
    with pytest.raises(ValueError, match="downloading"):
        mgr.remove("kitten")


def test_two_requests_marking_the_first_launch_at_once_both_succeed(lay, monkeypatch):
    """Setup's first two chooser calls each find a box here and mark it: neither takes the other's half-written file."""
    both, real, errors = threading.Barrier(2, timeout=5), tiers.desktop_platform.replace, []

    def replace(source, target):
        both.wait()  # each has written its file, and neither has moved it yet
        real(source, target)

    def write():
        try:
            tiers.write(lay, {"state": "skipped"})
        except OSError as err:
            errors.append(err)

    monkeypatch.setattr(tiers.desktop_platform, "replace", replace)
    threads = [threading.Thread(target=write) for _ in range(2)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join(10)
    assert errors == [] and tiers.read(lay) == {"state": "skipped"}
    assert [path.name for path in lay.receipts.glob(tiers.MARKER + "*")] == [tiers.MARKER], "no file left behind"
