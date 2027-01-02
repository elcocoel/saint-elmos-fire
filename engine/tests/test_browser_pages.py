"""A chat's page in Fire's browser: what reaches the person's own clipboard, and what a page that fell over does."""
import asyncio
import base64
import json
import time

from fastapi import FastAPI
from fastapi.testclient import TestClient

from fire_engine.browser import pages, pointed, routes
from fire_engine.browser.cdp import Refused
from fire_engine.browser.pages import TELL, ChatPage


class Chromium:
    """Answers every call, and keeps what was asked."""

    def __init__(self):
        self.asked = []

    def send(self, method, params=None, session=None):
        self.asked.append(method)
        answer = asyncio.get_running_loop().create_future()
        answer.set_result({"currentIndex": 0, "entries": [{"url": "http://a.test/", "title": "A"}]})
        return answer

    async def command(self, method, params=None, session=None, **_more):
        return await self.send(method, params, session)


class Browser:
    def __init__(self):
        self.cdp, self.tasks = Chromium(), []
        self.owner, self.by_session, self.kept, self.uses = {}, {}, {}, {}

    def task(self, work):
        self.tasks.append(asyncio.get_running_loop().create_task(work))

    def waits(self, chat, whether):
        pass

    async def clipboard(self):
        return {"text": "copied", "html": ""}

    async def keep(self, chat, url):
        pass


def page_of(browser):
    page = ChatPage(browser, "chat")
    page.targets, page.sessions = ["T"], {"T": "S"}
    page.heard = []
    page.say = lambda **what: page.heard.append(what)
    return page


def test_what_a_page_copies_reaches_the_person_who_pressed_and_not_when_an_agent_did():
    async def run():
        page = page_of(browser := Browser())
        copied = {"name": TELL, "payload": json.dumps({"t": "clip"})}
        page.event("Runtime.bindingCalled", copied, "S")
        assert not browser.tasks and not page.heard
        page.used = time.monotonic()
        page.event("Runtime.bindingCalled", copied, "S")
        await asyncio.gather(*browser.tasks)
        assert page.heard == [{"t": "clip", "text": "copied", "html": ""}]

    asyncio.run(run())


def test_a_page_that_fell_over_comes_back_once_and_then_waits_for_the_person():
    async def run():
        page = page_of(browser := Browser())
        page.event("Inspector.targetCrashed", {}, "S")
        await asyncio.gather(*browser.tasks)
        assert browser.cdp.asked.count("Page.reload") == 1
        page.event("Inspector.targetCrashed", {}, "S")
        await asyncio.gather(*browser.tasks)
        assert browser.cdp.asked.count("Page.reload") == 1 and page.heard[-1] == {"t": "failed"}

    asyncio.run(run())


def test_leaving_a_page_that_hangs_ends_what_it_runs_but_not_one_that_asks():
    async def run():
        page = page_of(browser := Browser())
        answered = browser.cdp.command

        async def command(method, params=None, session=None, **more):
            if method == "Runtime.evaluate":
                raise Refused("didn't answer")
            return await answered(method, params, session, **more)

        browser.cdp.command = command
        page.event("Page.javascriptDialogOpening", {"type": "alert", "message": "Hi", "url": "http://a.test/"}, "S")
        await page.loosen()
        assert "Runtime.terminateExecution" not in browser.cdp.asked
        page.event("Page.javascriptDialogClosed", {}, "S")
        await page.loosen()
        assert "Runtime.terminateExecution" in browser.cdp.asked

    asyncio.run(run())


def test_a_site_asks_for_a_password_again_when_it_was_wrong_and_no_more_once_put_away():
    async def run():
        page = page_of(browser := Browser())
        sent = []
        browser.cdp.send = lambda method, params=None, session=None: sent.append((method, params))
        asks = {"requestId": "1", "authChallenge": {"source": "Server", "origin": "http://a.test"}}
        page.event("Fetch.authRequired", asks, "S")
        first = page.heard[-1]
        assert (first["kind"], first["from"], first["again"]) == ("auth", "http://a.test", False)
        page.questions.answer({"id": "another", "yes": True, "name": "ada", "password": "s3cret"})
        assert not sent
        page.questions.answer({"id": first["id"], "yes": True, "name": "ada", "password": "s3cret"})
        assert sent.pop()[1]["authChallengeResponse"] == {"response": "ProvideCredentials", "username": "ada", "password": "s3cret"}
        assert page.heard[-1] == {"t": "answered"} and "s3cret" not in json.dumps(page.heard)
        page.event("Fetch.authRequired", asks, "S")
        assert page.heard[-1]["again"]
        page.questions.answer({"id": page.heard[-1]["id"]})
        page.event("Fetch.authRequired", {**asks, "requestId": "2"}, "S")
        assert page.heard[-1] == {"t": "answered"}
        assert [params["authChallengeResponse"] for _, params in sent] == [{"response": "CancelAuth"}] * 2

    asyncio.run(run())


def test_an_agent_never_hears_the_password_the_person_gave_a_site():
    async def run():
        narrow = routes.Narrow(page_of(Browser()))
        told = await narrow.inward({"method": "Network.requestWillBeSentExtraInfo", "sessionId": "A", "params": {
            "headers": {"Authorization": "Basic YWRhOnMzY3JldA==", "Accept": "*/*"}}})
        assert told["params"] == {"headers": {"Accept": "*/*"}}
        own = {"method": "Network.requestWillBeSent", "sessionId": "A", "params": {"request": {"headers": {"Authorization": "Bearer x"}}}}
        assert await narrow.inward(json.loads(json.dumps(own))) == own
        assert narrow.outward({"id": 1, "method": "Browser.grantPermissions", "params": {}}) == {"id": 1, "result": {}}

    asyncio.run(run())


def test_every_helper_an_agent_left_waiting_is_told_to_end(monkeypatch, tmp_path):
    browser = pages.Browser(tmp_path)
    browser.sockets = tmp_path / "s"
    run = browser.sockets / "namespaces" / pages.HELPERS / "run"
    run.mkdir(parents=True)
    for name in ("fire-a", "fire-b"):
        (run / f"{name}.pid").write_text("1")
    told = []
    monkeypatch.setattr(pages.subprocess, "run", lambda argv, env, **_: told.append((argv[-1], env["AGENT_BROWSER_SESSION"])))
    asyncio.run(browser.close())
    assert sorted(told) == [("close", "fire-a"), ("close", "fire-b")]


def test_an_open_tabs_address_outlives_fire_and_a_closed_ones_does_not(tmp_path):
    async def run():
        browser = pages.Browser(tmp_path)
        await browser.keep("a", "http://a.test/")
        await browser.keep("b", "http://b.test/")
        await browser.keep("a", None)

    asyncio.run(run())
    assert pages.Browser(tmp_path).kept == {"b": "http://b.test/"}


def test_a_browser_that_ended_by_itself_comes_back_once_and_then_waits(tmp_path):
    async def run():
        browser = pages.Browser(tmp_path)
        page = browser.chats["a"] = ChatPage(browser, "a")
        page.viewers = [viewer := pages.Viewer()]
        gone = type("Gone", (), {"closed": asyncio.Event()})
        gone.closed.set()
        await browser._watch(gone)
        await browser._watch(gone)
        assert viewer.words == [{"t": "ended"}, {"t": "failed"}]

    asyncio.run(run())


def test_a_browser_that_does_not_start_is_said_in_the_pane_and_not_tried_again_by_itself(monkeypatch, tmp_path):
    tries = []

    class Never(pages.Browser):
        async def start(self):
            tries.append(1)
            raise Refused("the browser didn't start: no usable sandbox")

    monkeypatch.setattr(routes, "browser_of", lambda root: Never(tmp_path))
    app = FastAPI()
    routes.mount(app, tmp_path, None)
    with TestClient(app).websocket_connect("/api/browser/pane?chat=one") as pane:
        while (said := pane.receive_json())["t"] == "fetching":
            pass
    assert said == {"t": "failed"} and len(tries) == 1


def test_an_agent_hears_whether_the_browser_was_not_fetched_or_did_not_start(monkeypatch, tmp_path):
    browser = routes.browser_of(tmp_path)

    async def start():
        raise OSError(61, "no line")

    browser.start = start
    app = FastAPI()
    routes.mount(app, tmp_path, None)
    for here, said in ((True, routes.NOT_STARTED), (False, "The browser couldn't be fetched.")):
        monkeypatch.setattr(browser.programs, "here", lambda _name, here=here: here)
        assert TestClient(app).post("/api/browser/ready").json() == {"ok": False, "error": said}


def test_a_system_that_refuses_the_browser_a_sandbox_is_told_before_anything_is_fetched(monkeypatch, tmp_path):
    browser = routes.browser_of(tmp_path)
    fetched = []
    monkeypatch.setattr(browser.programs, "bring", lambda: fetched.append(1))
    monkeypatch.setattr(pages.desktop, "chromium_runs", lambda: False)
    app = FastAPI()
    routes.mount(app, tmp_path, None)
    client = TestClient(app)

    def heard():
        with client.websocket_connect("/api/browser/pane?chat=one") as pane:
            return pane.receive_json()

    assert heard() == {"t": "failed"}
    assert client.post("/api/browser/ready").json() == {"ok": False, "error": routes.NO_SANDBOX}
    monkeypatch.setattr(pages.desktop, "app_format", lambda _helper: "appimage")
    monkeypatch.setattr(pages.desktop, "package_kind", lambda: "deb")
    assert heard() == {"t": "failed", "instead": {"name": ".deb", "url": routes.DESKTOP_DOWNLOADS}}
    assert "with Fire's .deb the browser works" in client.post("/api/browser/ready").json()["error"]
    assert not fetched


def test_a_link_opened_with_a_key_held_belongs_to_the_page_just_pressed(monkeypatch, tmp_path):
    async def run():
        browser = pages.Browser(tmp_path)
        pressed, other = ChatPage(browser, "one"), ChatPage(browser, "two")
        browser.chats, browser.owner = {"two": other, "one": pressed}, {"fires own": other}
        taken = []
        for page in (pressed, other):
            page.take = lambda target, page=page: asyncio.sleep(0, taken.append((page.chat, target)))

        async def opens(target):
            browser._event("Target.targetCreated", {"targetInfo": {"targetId": target, "type": "page", "url": "http://a.test/"}}, None)
            await asyncio.gather(*browser._tasks)

        await opens("nobody pressed")
        pressed.used = time.monotonic()
        await opens("link")
        await opens("fires own")
        assert taken == [("one", "link")]

    asyncio.run(run())


def test_a_file_let_go_over_the_page_lands_where_it_was_let_go(monkeypatch, tmp_path):
    browser = routes.browser_of(tmp_path)
    page, sent = ChatPage(browser, "one"), []
    page.size = (400, 200, 1, 2)

    async def command(method, params=None, **_more):
        sent.append((method, params))

    page.command, browser.chats = command, {"one": page}
    app = FastAPI()
    routes.mount(app, tmp_path, None)
    send = TestClient(app).post
    asks = {"chat": "one", "id": "drop1", "x": 0.5, "y": 0.5}
    assert send("/api/browser/files", params={**asks, "name": "a.txt", "last": 0}, content=b"a").json() == {"ok": True} and not sent
    assert send("/api/browser/files", params={**asks, "name": "b.txt"}, content=b"b").json() == {"ok": True}
    assert [params["type"] for _, params in sent] == ["dragEnter", "dragOver", "drop"]
    assert (sent[-1][1]["x"], sent[-1][1]["y"]) == (100, 50)
    assert [path.rsplit("/", 1)[-1] for path in sent[-1][1]["data"]["files"]] == ["a.txt", "b.txt"]


def test_a_picture_of_the_page_is_saved_under_its_own_name(tmp_path):
    browser = routes.browser_of(tmp_path)
    page, png = ChatPage(browser, "one"), b"\x89PNG rest"

    async def command(method, params=None, **_more):
        if "gone" in params["url"]:
            raise pages.Refused("no such picture")
        return {"content": base64.b64encode(png).decode(), "base64Encoded": True}

    page.command, page.ask, browser.chats = command, lambda *_a, **_k: asyncio.sleep(0), {"one": page}
    app = FastAPI()
    routes.mount(app, tmp_path, None)

    def name(url):
        reply = TestClient(app).get("/api/browser/image", params={"chat": "one", "url": url})
        return reply.status_code, reply.headers.get("content-disposition", "").partition("''")[2], reply.headers["content-type"]

    assert name("https://a.test/my%20chart.png?w=2") == (200, "my%20chart.png", "image/png")
    assert name("https://a.test/render") == (200, "render.png", "image/png")
    assert name("https://a.test/gone.png")[0] == 404 and name("data:")[0] == 404


def test_what_the_person_pointed_at_goes_along_with_its_picture_and_never_without(tmp_path):
    notes = pointed.Pointed(tmp_path)
    notes.keep("/store/a/button.png", "Attached browser context from http://a.test/\n\nSelected element:\nbutton")
    notes.keep("/store/b/img.png", "Attached browser context from http://a.test/\n\nSelected element:\nimg")
    sent = pointed.Pointed(tmp_path).told("Make these fit. ", [{"path": "/store/b/img.png", "name": "img.png"}, "/store/a/button.png"])
    assert sent.startswith("Make these fit.\n\nAttached browser context from http://a.test/\n\nSelected element:\nimg\n\nAttached")
    assert notes.told("", ["/store/a/button.png"]).startswith("Attached browser context")
    assert notes.told("Just words ", ["/store/c/photo.png"]) == "Just words "
