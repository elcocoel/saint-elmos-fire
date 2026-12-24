"""A picture waiting in a message box goes with the next words spoken into its chat, whichever device hears them.

The user's iPhone and computer show the same chat. While the phone's page is away (its photo picker, its lock screen)
the mic lease passes back to the computer, and a message it begins to hear stays with it until it ends, also once the
phone is back with its picture. Those words went without the picture, which went with some later message. An iPhone and
an iPad share the phone's door, and there the last page to say what it held spoke for both.
"""

from __future__ import annotations

import asyncio

import pytest
from fastapi.testclient import TestClient

import fire_engine.app as app_module
from conftest import THROWAWAY, FakeResources, FakeStack
from fire_engine.doors import Engine
from test_attachment_routes import UID, AttachChat, store  # noqa: F401 (fixture)
from test_voice_stays_every_door import (FIRST_PORT, THE_WORDS, _base, _claim, _drain, _mid_sentence, _turn_ends,
                                         _until_dispatch_state, _ws, every_door)


@pytest.fixture
def every_device(tmp_path, monkeypatch, store):  # noqa: F811
    stack = {"nemotron_pvad_candidate": FakeStack("nemotron_pvad_candidate")}
    monkeypatch.setattr(app_module, "resolve_stack", lambda sid: stack.get((sid or "nemotron_pvad_candidate").lower()))
    page = tmp_path / "page"
    page.mkdir()
    (page / "index.html").write_text("<!doctype html><title>door</title>")
    orca = AttachChat()
    engine = Engine(every_door(page), resources=FakeResources(), orca=orca, allowed={THROWAWAY}, warm=False,
                    phone=None, folder=None)
    with TestClient(engine, base_url=f"http://127.0.0.1:{FIRST_PORT}") as client:
        yield client, engine, orca, f"{store}/{UID}/cake.jpg"


def _stage(client, door, paths, *, page="one", pending=0, failed=0) -> dict:
    """What a page says its message box holds (packages/composer-voice/src/voice-staging.ts)."""
    answer = client.post(f"{_base(door)}/api/chats/{THROWAWAY}/attachments/stage", headers={"Origin": _base(door)},
                         json={"paths": paths, "pending": pending, "failed": failed, "page": page})
    assert answer.status_code == 200, answer.text
    return answer.json()


def _select(client, door) -> None:
    assert client.post(f"{_base(door)}/api/chats/select", json={"sessionId": THROWAWAY},
                       headers={"Origin": _base(door)}).status_code == 200


def _say(client, engine, door, *, meanwhile=lambda: None) -> list[dict]:
    """One spoken message heard through ``door``; ``meanwhile`` happens before it ends."""
    _select(client, door)
    url, headers = _ws(door)
    with client.websocket_connect(url, headers=headers) as ws:
        assert ws.receive_json()["event"] == "state"
        pipeline = engine.app(door.name).state.voice.pipeline
        ws.portal.call(_mid_sentence, pipeline)
        meanwhile()
        ws.portal.call(_turn_ends, pipeline)
        ws.send_json({"event": "dispatch", "mode": "auto"})
        return _until_dispatch_state(ws)


def test_the_phones_picture_goes_with_words_the_computer_was_hearing(every_device):
    client, engine, orca, cake = every_device
    fire, phone = engine.by_name["fire"].door, engine.by_name["phone"].door
    pages = [engine.lease.open_stream("fire", "mac"), engine.lease.open_stream("phone", "iphone")]
    _claim(client, fire, "mac")
    _claim(client, phone, "iphone")
    engine.lease.close_stream(pages.pop())  # the photo picker: the phone's page is away, and the lease passes back
    assert engine.lease.allows("fire")

    def the_phone_is_back():
        pages.append(engine.lease.open_stream("phone", "iphone"))
        _stage(client, phone, [cake])
        assert _claim(client, phone, "iphone")["yours"] is False, "the message being spoken keeps the mic, as ever"

    try:
        frames = _say(client, engine, fire, meanwhile=the_phone_is_back)
        assert [f["outcome"] for f in frames if f.get("event") == "utterance"] == ["sent"]
        assert orca.sent == [(THROWAWAY, THE_WORDS)]
        assert orca.attached == [[cake]], "the picture goes with the words"
        # The phone hears its picture has gone, and it goes with nothing after that.
        assert _stage(client, phone, [cake])["sent"] == [cake]
        _say(client, engine, phone)
        assert orca.attached == [[cake], None]
    finally:
        for page in pages:
            _drain(page), engine.lease.close_stream(page)


def test_every_door_a_picture_goes_with_words_heard_through_any_other(every_device):
    client, engine, orca, cake = every_device
    doors = [mounted.door for mounted in engine.by_name.values()]
    for shows in doors:
        for hears in doors:
            orca.attached.clear()
            picture = cake.replace("cake", f"{shows.name}-{hears.name}")
            _stage(client, shows, [picture])
            _say(client, engine, hears)
            assert orca.attached == [[picture]], f"the picture waits in {shows.name}, the words are heard in {hears.name}"


def test_an_ipad_with_an_empty_box_leaves_the_iphones_picture(every_device):
    client, engine, orca, cake = every_device
    phone = engine.by_name["phone"].door
    _stage(client, phone, [cake], page="iphone")
    _stage(client, phone, [], page="ipad")
    _say(client, engine, phone)
    assert orca.attached == [[cake]]


def test_a_picture_taken_out_of_its_box_goes_with_nothing(every_device):
    client, engine, orca, cake = every_device
    fire, phone = engine.by_name["fire"].door, engine.by_name["phone"].door
    _stage(client, phone, [cake], page="iphone")
    _stage(client, phone, [], page="iphone")
    _say(client, engine, fire)
    assert orca.attached == [None]


def test_another_devices_upload_never_holds_these_words(every_device):
    """The wait for an upload stays as it was: this door's own only."""
    client, engine, orca, _ = every_device
    fire, phone = engine.by_name["fire"].door, engine.by_name["phone"].door
    for state in ({"pending": 1}, {"failed": 1}):
        orca.attached.clear()
        _stage(client, phone, [], **state)
        _say(client, engine, fire)
        assert orca.attached == [None]


def test_a_refused_send_leaves_the_picture_in_its_box(every_device, monkeypatch):
    client, engine, orca, cake = every_device
    fire, phone = engine.by_name["fire"].door, engine.by_name["phone"].door
    _stage(client, phone, [cake])
    from fire_engine.orca_chat import SendReceipt

    async def refuse(session_id, text, *, queue=False, attachments=None):
        return SendReceipt(ok=False, client_operation_id="", user_item_id="", error="Orca said no")

    with monkeypatch.context() as patch:
        patch.setattr(orca, "send", refuse)
        _say(client, engine, fire)
    assert _stage(client, phone, [cake])["sent"] == []


def test_the_line_drops_under_words_waiting_for_a_photo(every_device, monkeypatch):
    """The photo is still uploading as the user finishes speaking, and the signal goes. The phone's page comes back with
    a new voice socket and the user says more before the photo is up: the first words take it, the later ones follow."""
    client, engine, orca, cake = every_device
    phone = engine.by_name["phone"].door
    app = engine.app(phone.name)
    send = orca.send

    async def takes_a_moment(*args, **kwargs):
        await asyncio.sleep(0.1)  # as a send does: the later words must not take the same photo meanwhile
        return await send(*args, **kwargs)

    monkeypatch.setattr(orca, "send", takes_a_moment)
    _select(client, phone)
    _stage(client, phone, [], pending=1)
    url, headers = _ws(phone)
    with client.websocket_connect(url, headers=headers) as ws:
        assert ws.receive_json()["event"] == "state"
        ws.portal.call(_mid_sentence, app.state.voice.pipeline)
        first = ws.portal.start_task_soon(_turn_ends, app.state.voice.pipeline)
    with client.websocket_connect(url, headers=headers) as ws:
        assert ws.receive_json()["event"] == "state"
        pipeline = app.state.voice.pipeline
        ws.portal.call(_mid_sentence, pipeline)
        pipeline._accumulated_text = "And there is one more thing to say about it"
        second = ws.portal.start_task_soon(_turn_ends, pipeline)
        assert orca.sent == [], "nothing goes without the photo"
        _stage(client, phone, [cake])  # it went up by itself
        first.result(5), second.result(5)
        ws.send_json({"event": "dispatch", "mode": "auto"})
        outcomes = [f["outcome"] for f in _until_dispatch_state(ws) if f.get("event") == "utterance"]
    assert [words for _, words in orca.sent] == [THE_WORDS, "And there is one more thing to say about it"]
    assert orca.attached == [[cake], None], "the photo goes once, with the words it waited for"
    assert outcomes == ["sent", "sent"], "the page hears of both"


def test_a_door_knows_whether_a_page_of_its_is_there(every_device):
    client, engine, _, _ = every_device
    phone = engine.by_name["phone"].door
    staged = engine.app(phone.name).state.staged_attachments
    assert staged.here() is False
    base = _base(phone)
    with client.websocket_connect(f"{base}/ws/view-changes".replace("http", "ws", 1), headers={"Origin": base}) as feed:
        assert feed.receive_json() == {"reset": True}
        assert staged.here() is True
        assert engine.app("fire").state.staged_attachments.here() is False
