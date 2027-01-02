"""The browser comes with Fire (fire_engine/browser/comes_along.py, programs.py): fetched by itself and quietly, on from
where it was, at full speed once somebody waits; and the earlier one goes only after the new one started."""
import asyncio
import hashlib
import io
import shutil
import tarfile
import threading
import time
import zipfile

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from boxes_fakes import FakeServer, Reply
from fire_engine.boxes.download import Aborted, IntegrityError
from fire_engine.browser import comes_along, programs, routes
from fire_engine.browser.cdp import Refused
from fire_engine.browser.pages import Browser

CHROMIUM, HELPER = "https://a.test/chromium.zip", "https://a.test/helper.tgz"


def _zip() -> bytes:
    with zipfile.ZipFile(made := io.BytesIO(), "w") as held:
        held.writestr("chrome/run", b"c" * 9000)
    return made.getvalue()


def _tgz() -> bytes:
    with tarfile.open(fileobj=(made := io.BytesIO()), mode="w:gz") as held:
        (item := tarfile.TarInfo("package/bin/helper")).size = 1000
        held.addfile(item, io.BytesIO(b"h" * 1000))
    return made.getvalue()


ZIP, TGZ = _zip(), _tgz()


@pytest.fixture(autouse=True)
def made_up(monkeypatch):
    """Two small programs at a made-up maker, and no wait."""
    def cell(url, held, program):
        return {"from": url, "size": len(held), "digest": "sha512:" + hashlib.sha512(held).hexdigest(), "program": program}

    both = {"chromium": cell(CHROMIUM, ZIP, "chrome/run"), "helper": cell(HELPER, TGZ, "helper")}
    made = {"versions": {"chromium": "2", "helper": "2"}, "platforms": {programs.desktop.platform_key(): both}}
    for module in (programs, comes_along):
        monkeypatch.setattr(module, "data", lambda: made)
    monkeypatch.setattr(programs, "SPARE", 0)
    monkeypatch.setattr(comes_along.voices, "ADOPT_DELAY_S", 0)
    monkeypatch.setattr(comes_along.voices, "_by_itself", lambda: True)
    monkeypatch.setattr(comes_along, "_pressed", lambda: True)
    monkeypatch.setattr(comes_along, "LOOK_S", 0.02)
    monkeypatch.setattr(comes_along, "AGAIN_S", 0.02)
    return both


@pytest.fixture
def maker(monkeypatch):
    server = FakeServer()
    server.serve(CHROMIUM, ZIP)
    server.serve(HELPER, TGZ)
    server.gentle = []

    def gently(url, headers):
        server.gentle.append(url)
        return server(url, headers)

    monkeypatch.setattr(programs, "open_gently", gently)
    monkeypatch.setattr(programs, "open_https", server)
    return server


@pytest.fixture
def downloads(monkeypatch):
    class Voices:
        idle = True

        def wait_idle(self, _timeout):
            return self.idle

    monkeypatch.setattr(comes_along.voices, "downloads", lambda held=Voices(): held)
    return comes_along.voices.downloads()


@pytest.fixture
def browser(monkeypatch, tmp_path):
    held = Browser(tmp_path / "browser")
    monkeypatch.setattr(routes, "browser_of", lambda _root: held)

    async def runs():
        return True

    held.can_run = runs
    return held


def come(seconds=5):
    asyncio.run(asyncio.wait_for(comes_along.come_along(None), seconds))


def test_both_come_by_themselves_gently_and_nothing_is_left_beside_them(browser, maker, downloads):
    come()
    assert browser.programs.all_here() and browser.programs.percent() == 100
    assert maker.gentle == [CHROMIUM, HELPER]
    assert sorted(held.name for held in browser.folder.iterdir()) == ["chromium-2", "helper-2"]


def test_it_goes_on_from_what_an_earlier_run_left_and_says_how_far_it_is(browser, maker, downloads):
    browser.folder.mkdir()
    assert browser.programs.percent() == 0
    browser.programs.part("chromium").write_bytes(ZIP[:100])
    assert browser.programs.percent() == 100 * 100 // (len(ZIP) + len(TGZ))
    come()
    assert maker.ranges(CHROMIUM) == ["bytes=100-"] and browser.programs.all_here()


def test_all_of_it_come_and_not_yet_unpacked_is_not_called_there(browser):
    browser.folder.mkdir()
    browser.programs.part("chromium").write_bytes(ZIP)
    browser.programs.part("helper").write_bytes(TGZ)
    assert browser.programs.percent() == 99


@pytest.mark.parametrize("why", ["refused", "never by itself", "not pressed", "a voice downloads"])
def test_nothing_is_fetched_before_its_turn_or_where_the_system_refuses_it(browser, maker, downloads, monkeypatch, why):
    async def refuses():
        return False

    if why == "refused":
        browser.can_run = refuses
    elif why == "never by itself":
        monkeypatch.setattr(comes_along.voices, "_by_itself", lambda: False)
    elif why == "not pressed":
        monkeypatch.setattr(comes_along, "_pressed", lambda: False)
    else:
        downloads.idle = False
    if why in ("refused", "never by itself"):
        come()
    else:
        with pytest.raises(asyncio.TimeoutError):
            come(0.3)
    assert not maker.requests and not browser.folder.exists()


def test_without_room_it_fetches_nothing_and_comes_once_there_is(browser, maker, downloads, monkeypatch):
    free, asked = shutil.disk_usage("/")._replace(free=10), []

    def room(_folder):
        asked.append(len(maker.requests))
        return free if len(asked) < 3 else free._replace(free=10**9)

    monkeypatch.setattr(programs.shutil, "disk_usage", room)
    come()
    assert asked == [0, 0, 0] and browser.programs.all_here()


def test_without_a_line_it_tries_again(browser, maker, downloads, monkeypatch):
    bring, tries = browser.programs.bring, []

    def no_line_twice(*, gently=False):
        tries.append(gently)
        if len(tries) < 3:
            raise OSError("no line")
        bring(gently=gently)

    monkeypatch.setattr(browser.programs, "bring", no_line_twice)
    come()
    assert tries == [True] * 3 and browser.programs.all_here()


def test_a_file_that_is_not_the_makers_is_thrown_away(browser, maker, made_up):
    made_up["chromium"]["digest"] = "sha512:" + "0" * 128
    with pytest.raises(IntegrityError):
        browser.programs.bring()
    assert not browser.programs.part("chromium").exists() and not browser.programs.here("chromium")


class Slow:
    """The maker's answer, which stops halfway until it is let go."""

    def __init__(self, maker, half):
        self.maker, self.half, self.stands = maker, half, threading.Event()

    def __call__(self, url, headers):
        self.maker.script(url, Reply(206 if headers.get("Range") else 200, ZIP[:self.half], {"Content-Length": str(self.half)}))
        answer = self.maker(url, headers)
        read = answer.read

        def held(*args):
            got = read(*args)
            if not got:
                self.stands.set()
                time.sleep(0.2)
            return got

        answer.read = held
        return answer


def test_somebody_who_opens_it_takes_over_where_the_quiet_fetch_was(browser, maker, monkeypatch):
    slow = Slow(maker, 200)
    monkeypatch.setattr(programs, "open_gently", slow)
    ended = []

    def quiet():
        try:
            browser.programs.bring(gently=True)
        except Aborted:
            ended.append("let go")

    thread = threading.Thread(target=quiet)
    thread.start()
    assert slow.stands.wait(5)
    maker.scripts.clear()
    browser.programs.bring()
    thread.join(5)
    assert ended == ["let go"] and browser.programs.all_here()
    assert maker.ranges(CHROMIUM) == [None, "bytes=200-"]


def test_fire_closing_ends_every_fetch_and_keeps_what_came(browser, maker, monkeypatch):
    slow = Slow(maker, 200)
    monkeypatch.setattr(programs, "open_https", slow)
    ended = []

    def wanted():
        try:
            browser.programs.bring()
        except Aborted:
            ended.append("let go")

    thread = threading.Thread(target=wanted)
    thread.start()
    assert slow.stands.wait(5)
    browser.programs.stop()
    thread.join(5)
    assert ended == ["let go"] and browser.programs.part("chromium").stat().st_size == 200


def _earlier(browser):
    for name in ("chromium-1", "helper-1"):
        (browser.folder / name).mkdir(parents=True)
    (browser.folder / "chromium-1.part").write_bytes(b"x")
    (browser.folder / "profile").mkdir()


@pytest.mark.parametrize("starts", [True, False])
def test_the_earlier_one_goes_only_once_the_new_one_started(browser, maker, downloads, monkeypatch, starts):
    _earlier(browser)

    async def start(self):
        assert self.folder.name == ".tried"  # never the person's own profile
        if not starts:
            raise Refused("the browser didn't start")

    monkeypatch.setattr(Browser, "start", start)
    if starts:
        come()
    else:
        with pytest.raises(asyncio.TimeoutError):
            come(1)
    left = {"chromium-2", "helper-2", "profile"} | (set() if starts else {"chromium-1", "helper-1", "chromium-1.part"})
    assert {held.name for held in browser.folder.iterdir()} == left


def test_the_earlier_one_stays_while_it_runs(browser, maker, downloads, monkeypatch):
    _earlier(browser)

    async def runs(_self, _profile):
        return "ws://a.test"

    monkeypatch.setattr(Browser, "_left_running", runs)
    with pytest.raises(asyncio.TimeoutError):
        come(1)
    assert (browser.folder / "chromium-1").is_dir() and browser.programs.all_here()


def test_a_pane_hears_how_far_it_is_and_the_address_it_will_be_at(browser, monkeypatch, tmp_path):
    browser.folder.mkdir()
    browser.kept["one"] = "https://en.wikipedia.org/wiki/Lighthouse"
    monkeypatch.setattr(routes, "COMING_S", 0.01)
    done = threading.Event()

    async def start():
        while not done.is_set():
            await asyncio.sleep(0.01)
        raise Refused("over")

    browser.start = start
    app = FastAPI()
    routes.mount(app, tmp_path, None)
    with TestClient(app).websocket_connect("/api/browser/pane?chat=one") as pane:
        first = pane.receive_json()
        browser.programs.part("chromium").write_bytes(ZIP)
        second = pane.receive_json()
        done.set()
        assert pane.receive_json() == {"t": "failed"}
    address = browser.kept["one"]
    assert first == {"t": "fetching", "percent": 0, "url": address}
    assert second == {"t": "fetching", "percent": 100 * len(ZIP) // (len(ZIP) + len(TGZ)), "url": address}
