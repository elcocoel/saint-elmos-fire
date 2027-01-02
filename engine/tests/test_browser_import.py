"""Sign-ins from another browser: the person's own step, never an agent's, and what is taken over and what is not."""
import asyncio
import errno
import json
import time

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from fire_engine.browser import bring_over, routes


class Chromium:
    """Keeps the cookies it is given."""

    def __init__(self):
        self.held = []

    async def command(self, method, params=None, *_rest, **_more):
        if method == "Storage.setCookies":
            self.held += params["cookies"]
        return {"cookies": [{"domain": "a.test", **cookie} for cookie in self.held]}


def test_an_agent_can_start_none_of_it(monkeypatch, tmp_path):
    def never(*_):
        raise AssertionError("looked at another browser")

    for name in ("sources", "sites", "bring", "bring_file"):
        monkeypatch.setattr(bring_over, name, never)
    app = FastAPI()
    routes.mount(app, tmp_path, None)
    client = TestClient(app, headers={"Authorization": "Bearer agent"})
    for path in ("/sources?chat=a", "/sites?source=a", "", "/file"):
        assert client.post("/api/browser/import" + path, content=b"[]").status_code == 403


def test_a_file_of_cookies_brings_those_that_still_hold():
    cdp, later = Chromium(), time.time() + 3600
    rows = [{"domain": "a.test", "name": "sid", "value": "1", "secure": True, "httpOnly": True, "sameSite": "no_restriction", "expirationDate": later},
            {"domain": "a.test", "name": "over", "value": "1", "expirationDate": 5}, {"domain": "a.test", "name": "broken"}]
    asyncio.run(bring_over.bring_file(cdp, json.dumps(rows).encode()))
    assert [(cookie["name"], cookie["httpOnly"], cookie["sameSite"]) for cookie in cdp.held] == [("sid", True, "None")]


@pytest.mark.parametrize("words, said", [(b" ", "Cookie file is empty."), (b"{", "File is not valid JSON."), (b"{}", "Expected a JSON array of cookie objects.")])
def test_a_file_that_is_none_says_why(words, said):
    with pytest.raises(bring_over.NotBrought, match=said):
        asyncio.run(bring_over.bring_file(Chromium(), words))


def test_a_browser_the_system_keeps_from_fire_is_on_the_list_and_says_what_to_allow(monkeypatch, tmp_path):
    (tmp_path / "Google/Chrome").mkdir(parents=True)
    monkeypatch.setattr(bring_over, "_listed", lambda: [{"id": "chrome", "name": "Google Chrome"}])
    monkeypatch.setattr(bring_over, "_root", lambda _browser: tmp_path / "Google/Chrome")
    monkeypatch.setattr(bring_over.desktop, "for_system", lambda *, mac, windows, linux: mac)

    def kept(_folder):
        raise PermissionError(errno.EPERM, "Operation not permitted")
    monkeypatch.setattr(bring_over.os, "listdir", kept)
    assert bring_over.sources() == [{"id": "chrome/Default", "browser": "Google Chrome", "profile": "Default"}]
    with pytest.raises(bring_over.NotBrought, match="^macOS denied access to Google Chrome cookies. Grant Full Disk Access to Fire"):
        bring_over.sites("chrome/Default")
