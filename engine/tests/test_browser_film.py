"""The live picture: which pane is sent what, and when a chat's page is filmed."""
import asyncio
import json

from fire_engine.browser.pages import BEHIND, H264, ChatPage, Viewer
from fire_engine.browser.routes import Narrow


class Films:
    def __init__(self):
        self.asked = []

    async def start(self, *what):
        self.asked.append(("start", *what))

    def stop(self, target, hush):
        self.asked.append(("stop", target, hush))

    def begin(self, target):
        self.asked.append(("begin", target))

    def seen(self, target, number):
        self.asked.append(("seen", target, number))


class Browser:
    def __init__(self):
        self.films, self.owner = Films(), {}


def page_of(browser):
    page = ChatPage(browser, "chat")
    page.targets, page.size = ["T"], (901, 700, 1.0, 1.0)
    return page


def picture(number, key=False):
    return {"t": "picture", "n": number, "key": key}


def test_a_page_is_filmed_only_while_a_pane_looks_and_a_phone_that_leaves_silences_it():
    async def run():
        page = page_of(browser := Browser())
        pane, phone = Viewer(), Viewer(far=True)
        page.viewers = [pane]
        await page.look(pane, False)
        # twice as sharp for a system that can, else the screen's own; a video's sides are even
        assert browser.films.asked == [("start", "T", (1802, 1400, 2), (900, 700, 1.0), [H264])]
        await page.look(pane, True)
        assert browser.films.asked[-1] == ("stop", "T", False)
        page.viewers.append(phone)
        await page.look(phone, False)
        assert browser.films.asked[-1][0] == "start"
        await page.leave(phone)
        assert browser.films.asked[-1] == ("stop", "T", True)

    asyncio.run(run())


def test_a_pane_starts_with_a_whole_picture_and_one_that_fell_behind_goes_on_from_another():
    async def run():
        page = page_of(browser := Browser())
        quick, slow = Viewer(), Viewer()
        page.viewers, page.casting = [slow, quick], ("T",)
        page.filmed(picture(1), b"")
        assert not quick.pieces  # it has nothing to go on from
        page.filmed(picture(2, key=True), b"")
        for number in range(3, 3 + BEHIND):
            page.drawn(quick, number - 1)
            page.filmed(picture(number), b"")
        assert slow.lost and not quick.lost and len(slow.pieces) == BEHIND
        page.drawn(slow, slow.sent)
        assert browser.films.asked[-1] == ("begin", "T")
        page.filmed(picture(20, key=True), b"")
        assert not slow.lost and len(slow.pieces) == BEHIND + 1

    asyncio.run(run())


def test_the_sound_goes_to_one_pane_the_one_used_last():
    page = page_of(Browser())
    window, phone = Viewer(), Viewer(far=True)
    page.viewers = [window, phone]
    page.used_by(window)
    page.filmed({"t": "sound"}, b"")
    assert window.pieces and not phone.pieces


def test_an_agent_cannot_open_the_page_that_films():
    narrow = Narrow(page_of(Browser()))
    for method in ("Page.navigate", "Target.createTarget"):
        said = narrow.outward({"id": 1, "method": method, "params": {"url": "Chrome-Extension://x/film.html"}, "sessionId": "S"})
        assert "error" in json.loads(json.dumps(said))


def test_the_page_is_the_size_of_who_is_left_looking():
    async def go():
        page = page_of(Browser())
        sized = []

        async def resize(*size):
            page.size = size
            sized.append(size)

        async def cast(*, hush=False):
            pass
        page.resize, page.cast = resize, cast
        desk, phone = Viewer(), Viewer(far=True)
        desk.size, phone.size = (1100, 805, 2, 1), (390, 700, 3, 1)
        page.viewers, page.size = [desk, phone], phone.size
        await page.leave(phone)
        assert sized == [desk.size]
        await page.leave(desk)
        assert sized == [desk.size]
    asyncio.run(go())
