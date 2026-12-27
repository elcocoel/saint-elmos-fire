"""Alerts that reach the user away from this machine (fire_engine/notify_away.py), against a fake Telegram on this
machine: never a real account.

- A door file declares its kinds of alert; Fire's notification settings list them with the door's suggestion, and the
  user's choice wins. Nothing is sent before the user sets up a channel, or when notifications are off.
- A kind sent away reaches the user's bot's chat once, from the engine, with no Fire window open; a kind not sent away
  only reaches Fire's window. A door's programs crashing is a kind of its own.
- The token is kept owner-only, never shown on the page, never logged.
"""

from __future__ import annotations

import json
import os
import signal
import stat
import sys
import threading
import urllib.request
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

import pytest

import fire_engine.door_processes as dp
import fire_engine.doors as doors_module
from conftest import FakeOrcaChat, FakeResources
from fire_engine.doors import Door, Engine, read_folder
from fire_engine.fire_notifications import Preferences
from fire_engine.notify_away import Away
from test_door_folder import _Running, _free_port, _get, _page, _until, _write, stacks  # noqa: F401
from test_door_processes import _alive, _pids, _reap, _server, quick  # noqa: F401

TOKEN = "123456789:" + "A" * 35
CHAT = "424242"


class FakeTelegram:
    """Telegram's sendMessage on 127.0.0.1: keeps what it was sent; ``refuse`` answers as Telegram does to a bad chat."""

    def __init__(self) -> None:
        self.got: list[dict] = []
        self.refuse = False
        outer = self

        class Handler(BaseHTTPRequestHandler):
            def do_POST(self):
                body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
                outer.got.append({"path": self.path, **body})
                code, answer = (400, {"ok": False, "description": "Bad Request: chat not found"}) if outer.refuse \
                    else (200, {"ok": True, "result": {"message_id": len(outer.got)}})
                data = json.dumps(answer).encode()
                self.send_response(code)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)

            def log_message(self, *a):
                pass

        self.server = HTTPServer(("127.0.0.1", 0), Handler)
        self.url = f"http://127.0.0.1:{self.server.server_address[1]}"
        threading.Thread(target=self.server.serve_forever, daemon=True).start()

    def texts(self) -> list[str]:
        return [m["text"] for m in self.got]


@pytest.fixture
def telegram(monkeypatch):
    fake = FakeTelegram()
    monkeypatch.setenv("FIRE_TELEGRAM_API", fake.url)
    yield fake
    fake.server.shutdown()


def _post(url: str, body: dict) -> tuple[int, dict]:
    origin = url.split("/api/")[0]  # the page's own origin, as Fire's guard asks of a write
    request = urllib.request.Request(url, json.dumps(body).encode(), {"Content-Type": "application/json", "Origin": origin},
                                     method="POST")
    try:
        with urllib.request.urlopen(request, timeout=10) as response:
            return response.status, json.loads(response.read())
    except urllib.error.HTTPError as exc:
        return exc.code, json.loads(exc.read() or b"{}")


ALERTS = {"exit": {"label": "A stop fired", "away": True}, "backstop": {"label": "A backstop was replaced"}}


def test_the_channel_keeps_its_token_to_itself(tmp_path, telegram, caplog):
    away = Away(tmp_path)
    assert away.public()["telegram"] == {"set": False}
    with pytest.raises(ValueError):
        away.set_telegram({"token": "not a token", "chat": CHAT})
    with pytest.raises(ValueError):
        away.set_telegram({"token": TOKEN, "chat": "nobody here"})
    away.set_telegram({"token": TOKEN, "chat": CHAT})
    assert stat.S_IMODE((tmp_path / "notification-away.json").stat().st_mode) == 0o600
    assert away.public()["telegram"] == {"set": True, "chat": CHAT} and TOKEN not in json.dumps(away.public())
    away.set_telegram({"token": "", "chat": "777"})            # a new chat, the token kept
    assert away.telegram() == {"token": TOKEN, "chat": "777"}
    telegram.refuse = True
    import asyncio

    ok, error = asyncio.run(away.send("hello"))
    assert not ok and error == "Bad Request: chat not found"   # Telegram's words, not its URL
    assert telegram.got[0]["path"] == f"/bot{TOKEN}/sendMessage" and telegram.got[0]["chat_id"] == "777"
    assert TOKEN not in caplog.text and TOKEN not in json.dumps(away.public())
    away.set_telegram(None)
    assert away.public()["telegram"] == {"set": False}


def test_a_door_file_declares_its_kinds_and_a_wrong_one_skips_the_door(tmp_path):
    folder = tmp_path / "doors"
    page = str(_page(tmp_path, "desk"))
    _write(folder, "desk", {"port": 9201, "page": page, "alerts": ALERTS})
    _write(folder, "wrong", {"port": 9202, "page": page, "alerts": {"exit": {"label": 3}}})
    found = read_folder(folder)
    assert set(found) == {"desk"}
    assert found["desk"].alerts == {"exit": {"label": "A stop fired", "away": True},
                                    "backstop": {"label": "A backstop was replaced", "away": False}}


def test_the_kinds_the_user_sends_away_reach_their_chat_once_and_only_those(
        tmp_path, monkeypatch, stacks, telegram, quick, caplog):  # noqa: F811
    monkeypatch.setattr(doors_module, "FOLLOW_S", 0.1)
    fire, desk = _free_port(), _free_port()
    folder = tmp_path / "data" / "doors"
    program, _, starts = _server(tmp_path, "engine")
    engine = Engine([Door("fire", "fire", fire, _page(tmp_path, "fire"))], resources=FakeResources(),
                    orca=FakeOrcaChat(), allowed=None, warm=False, folder=folder)
    state = engine.chat_voices.state_root
    try:
        with _Running(engine, fire):
            _write(folder, "desk", {"port": desk, "page": str(_page(tmp_path, "desk")), "title": "Desk",
                                    "alerts": ALERTS, "processes": [program]})
            away = lambda: _get(f"http://127.0.0.1:{fire}/api/notifications/away")  # noqa: E731
            assert _until(lambda: "desk" in engine.door_processes and engine.door_processes["desk"].status()["state"] == "ready", 15)
            status, body = away()
            kinds = {k["key"]: (k["label"], k["on"]) for k in json.loads(body)["kinds"]}
            assert status == 200 and kinds == {"desk.exit": ("A stop fired", True),
                                               "desk.backstop": ("A backstop was replaced", False),
                                               "desk.process": ("Its programs stopped or keep failing", True)}
            assert json.loads(body)["telegram"] == {"set": False}

            # no channel yet: nothing leaves the machine; Fire's window still has it
            engine.notify("desk", "Stop BTC fired", what="exit", key="e1", title="Desk")
            assert not telegram.got and any(e["message"] == "Stop BTC fired" for _, e in engine.app("fire").state.notification_feed.recent)

            # the user sets up the channel in Fire's settings; the token never comes back
            code, saved = _post(f"http://127.0.0.1:{fire}/api/notifications/away", {"telegram": {"token": TOKEN, "chat": CHAT}})
            assert code == 200 and saved["telegram"] == {"set": True, "chat": CHAT} and TOKEN not in json.dumps(saved)
            code, tried = _post(f"http://127.0.0.1:{fire}/api/notifications/away/test", {"confirmed": True})
            assert code == 200 and tried == {"ok": True} and telegram.texts()[-1].startswith("A test from Fire")
            telegram.got.clear()

            engine.notify("desk", "Stop BTC fired at 98,000", what="exit", key="e2", title="Desk")
            engine.notify("desk", "Stop BTC fired at 98,000", what="exit", key="e2", title="Desk")   # the same alert again
            engine.notify("desk", "Backstop BTC replaced", what="backstop", key="b1", title="Desk")  # not sent away
            assert _until(lambda: telegram.texts() == ["Desk: Stop BTC fired at 98,000"], 5)
            assert telegram.got[0]["chat_id"] == CHAT

            # the user's choice wins over the door's suggestion
            Preferences(state).update({"away": {"desk.exit": False, "desk.backstop": True}})
            engine.notify("desk", "Stop ETH fired", what="exit", key="e3", title="Desk")
            engine.notify("desk", "Backstop ETH replaced", what="backstop", key="b2", title="Desk")
            assert _until(lambda: telegram.texts()[1:] == ["Desk: Backstop ETH replaced"], 5)
            kinds = {k["key"]: k["on"] for k in json.loads(away()[1])["kinds"]}
            assert kinds == {"desk.exit": False, "desk.backstop": True, "desk.process": True}

            # the door's program crashes: said away as its own kind, with no Fire window open anywhere
            telegram.got.clear()
            os.kill(_pids(starts)[0], signal.SIGKILL)
            assert _until(lambda: any(t.startswith("Desk: The engine stopped") for t in telegram.texts()), 15)

            # notifications off: nothing goes away
            telegram.got.clear()
            Preferences(state).update({"enabled": False})
            engine.notify("desk", "Backstop SOL replaced", what="backstop", key="b3", title="Desk")
            engine.notify("desk", "Stop SOL fired", what="exit", key="e4", title="Desk")
            import time

            time.sleep(0.5)
            assert not [t for t in telegram.texts() if "SOL" in t]
            (folder / "desk.json").unlink()
            assert _until(lambda: "desk" not in engine.door_alerts, 15)
    finally:
        _reap(*_pids(starts))
    assert TOKEN not in caplog.text
