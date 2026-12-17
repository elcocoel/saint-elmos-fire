"""What runs on every chat switch and every spoken phrase, at a heavy user's size: hundreds of recordings, many chats.

* **Counted, not timed:** the work of one ``ChatSpeech.view`` and one ``effective`` grows with the number of voices, never
  with its square. A busy machine changes no count.
* **The freeze itself:** a chat switch as the page does it, its requests and its voice socket, never holds the engine's
  event loop for long.
* **Kept answers are never old ones:** a recording added, replaced or removed, and a changed setting, show at once.

Every recording here is made up (a few bytes with a name).
"""

from __future__ import annotations

import asyncio
import json
import sys
import time

import pytest
from fastapi.testclient import TestClient

from conftest import FakeOrcaChat, FakeResources, FakeStack
from fire_engine import app as app_module
from fire_engine import chatterbox as cb
from fire_engine import editions, language_addon, voice_engines
from fire_engine import stacks as stacks_module
from fire_engine.app import create_app
from fire_engine.chat_speech import ChatSpeech
from fire_engine.chat_voices import ChatVoices
from fire_engine.heard import HeardMarks
from fire_engine.lane import ChatLane
from fire_engine.orca_chat import ChatInfo

PORT = 8848
BASE = f"http://127.0.0.1:{PORT}"
ORIGIN = {"Origin": BASE}
BOX = "chatterbox_unified_pvad"
LANGUAGES = sorted(cb.LANGUAGES)  # every one, the language add-on's among them
CHATS = [f"claude_{i:04}" for i in range(600)]

#: The longest one step of a switch may hold the event loop. Measured with 200 recordings and 600 chats, beside other
#: work: 16 to 18 ms. With the recordings read again for every voice and language: 3800 ms and more.
HOLD_LIMIT_MS = 400


def record(folder, names, *, roster: bool = True) -> None:
    folder.mkdir(parents=True, exist_ok=True)
    for name in names:
        (folder / f"{name}.wav").write_bytes(b"RIFF")
    if roster:
        voices = {name: {"label": f"Voice {name}", "gender": "female", "language": LANGUAGES[i % len(LANGUAGES)]}
                  for i, name in enumerate(names)}
        (folder / cb.ROSTER_FILE).write_text(json.dumps({"voices": voices}))


@pytest.fixture
def heavy(tmp_path, monkeypatch):
    """``heavy(recordings, where)``: an install with that many of the user's own recordings, in their own folder ("own")
    or the downloaded one ("downloaded"), beside every voice of ours."""
    monkeypatch.setattr(editions, "current", lambda: "alpha")  # the edition with a language add-on; it is off
    monkeypatch.setattr(voice_engines, "voice_library", lambda: tmp_path / "none")

    def build(recordings: int, where: str = "own", *, ours: bool = True) -> ChatSpeech:
        root = tmp_path / f"{where}-{recordings}"
        monkeypatch.setattr(language_addon, "_path", lambda: root / "state" / language_addon.FILE)
        monkeypatch.setenv("FIRE_DIR", str(root / "Fire"))
        monkeypatch.setenv("FIRE_CHATTERBOX_VOICES", str(root / "downloaded"))
        (root / "state").mkdir(parents=True)
        record(root / "downloaded", cb.our_voices() if ours else (), roster=False)
        record(root / ("Fire/voices" if where == "own" else "downloaded"), [f"Made up {i:03}" for i in range(recordings)])
        kokoro, chatterbox = ChatVoices(root / "state"), cb.ChatterboxVoices(root / "state")
        (root / "state/chat_speech.json").write_text(json.dumps(
            {"default": {}, "chats": {chat: {"language": "en", "engine": "chatterbox"} for chat in CHATS}}))
        return ChatSpeech(voice_engines.stores(root / "state", kokoro=kokoro, chatterbox_voices=chatterbox), root / "state",
                          available=lambda engine: True, hears=lambda ears: True, why=lambda engine: None, downloads=lambda: [])

    return build


# ── the work, counted ───────────────────────────────────────────────────────


class TooMany(BaseException):
    """Past the limit: counting on would only take long."""


def steps(work, at_most: int) -> int:
    """How many functions ``work`` calls, Python's and C's (a read of the disk is one): the same on any machine. Stops
    just past ``at_most``."""
    count = 0

    def seen(_frame, event, _arg):
        nonlocal count
        count += event in ("call", "c_call")
        if count > at_most:
            raise TooMany

    before = sys.getprofile()
    sys.setprofile(seen)
    try:
        work()
    except TooMany:
        pass
    finally:
        sys.setprofile(before)
    return count


#: Steps for each recording, at most. Measured: 3750 for a view (the catalog made four times: the chat's voice, the
#: default's, the picker's row and its list), 1270 for a phrase (made once). One more walk of the recordings for every
#: voice or language is far past it.
EACH = {"view": 6000, "effective": 2000}


@pytest.mark.parametrize("read", ["first", "again"])
@pytest.mark.parametrize("asked", ["view", "effective"])
@pytest.mark.parametrize("box, where", [(BOX, "own"), (BOX, "downloaded"), ("voxcpm2_unified_pvad", "own")])
def test_the_work_grows_with_the_voices_never_with_their_square(heavy, box, where, asked, read):
    """Four times the recordings take at most four times the steps (their square: sixteen). None of ours is here, so every
    list is of recordings alone. ``first``: the one after a recording arrived, with nothing kept from before."""
    taken = {}
    for recordings in (50, 200):
        speech = heavy(recordings, where, ours=False)
        work = lambda: getattr(speech, asked)(CHATS[0], box)  # noqa: E731
        work()  # what Python loads once
        if read == "first":
            record(cb.own_folder(), ["One more"], roster=False)
        limit = min(EACH[asked] * recordings, int(4.4 * taken.get(50, EACH[asked] * 50)))
        taken[recordings] = steps(work, limit)
        assert taken[recordings] <= limit, (f"{asked} on {box} with {recordings} recordings takes more than {limit} steps"
                                            f"{f' ({taken[50]} with 50)' if recordings > 50 else ''}")


@pytest.mark.parametrize("where", ["own", "downloaded"])
def test_a_spoken_phrase_walks_no_recordings(heavy, where):
    """With a voice of ours in the chat's language, which voice speaks is settled before every phrase without going through
    the recordings: what follows from all of them is kept."""
    speech = heavy(200, where)
    speech.effective(CHATS[0], BOX)
    # Measured: 1971. One walk of the recordings is some 50,000.
    assert steps(lambda: speech.effective(CHATS[0], BOX), 8000) <= 8000


# ── the answers kept ────────────────────────────────────────────────────────


def test_every_change_shows_at_once(heavy):
    """After each change the answer is the one worked out with nothing kept, and it did change."""
    speech = heavy(12)
    own, downloaded = cb.own_folder(), cb.voices_dir()

    def now() -> str:
        return json.dumps([speech.view(CHATS[0], BOX), speech.effective(CHATS[0], BOX).__dict__, sorted(cb.speaks()),
                           sorted(cb.own_languages()), sorted(cb.own_languages(added=False)),
                           sorted(editions.languages_left_out())])

    def roster(folder, **voices) -> None:
        (folder / cb.ROSTER_FILE).write_text(json.dumps({"voices": voices}))

    changes = [
        ("a voice added", lambda: record(own, ["CB-SW-F-01"], roster=False)),
        ("a voice of ours replaced by the user's own", lambda: record(own, ["en-ada"], roster=False)),
        ("a recording in the downloaded folder", lambda: record(downloaded, ["CB-DA-M-02"], roster=False)),
        ("a voice removed", lambda: (own / "CB-SW-F-01.wav").unlink()),
        ("the user's own list changed", lambda: roster(own, en_ada={}, **{"Made up 001": {"label": "Renamed", "language": "tr"}})),
        ("a list beside the downloaded ones", lambda: roster(downloaded, **{"CB-DA-M-02": {"label": "Second", "language": "ja"}})),
        ("the language add-on turned on", lambda: language_addon.keep(True, on=True)),
        ("the language add-on turned off", lambda: language_addon.keep(False)),
        ("every chat's language", lambda: speech.choose(CHATS[0], "all", base=BOX, language="de")),
        ("this chat's language", lambda: speech.choose(CHATS[0], "chat", base=BOX, language="fr")),
        ("this chat's voice", lambda: speech.choose(CHATS[0], "chat", base=BOX, voice="chatterbox:fr-" + next(
            name[3:] for name in cb.our_voices() if name.startswith("fr-")))),
    ]
    before = now()
    for what, change in changes:
        change()
        kept = now()
        cb._speaks.cache_clear()
        cb._own_languages.cache_clear()
        cb._recordings_in.cache_clear()
        cb._roster_at.cache_clear()
        assert kept == now(), f"{what}: the kept answer is an old one"
        assert kept != before, f"{what}: nothing changed"
        before = kept


# ── the freeze itself ───────────────────────────────────────────────────────


class HeavyChats(FakeOrcaChat):
    async def home_outline(self, session_id):
        return {"entries": []}

    def __init__(self) -> None:
        turns = [{"itemId": f"a{i}", "revision": 0, "sequence": i, "body": {
            "kind": "message", "role": "assistant", "blocks": [{"type": "text", "text": "A made-up reply. " * 40}]}} for i in range(1, 60)]
        super().__init__([{"items": turns, "working": False, "fence": 1}],
                         chats=[ChatInfo(chat, f"Chat {i}", "claude", "Fire", None, True) for i, chat in enumerate(CHATS)])


class Holds(list):
    """How long each step of any event loop held it, in ms, with what was being asked then (``asking``)."""

    asking = ""


@pytest.fixture
def holds(monkeypatch):
    taken = Holds()
    run = asyncio.Handle._run

    def timed(handle):
        started = time.perf_counter()
        try:
            return run(handle)
        finally:
            taken.append(((time.perf_counter() - started) * 1000, taken.asking))

    monkeypatch.setattr(asyncio.Handle, "_run", timed)
    return taken


@pytest.mark.parametrize("where", ["own", "downloaded"])
def test_a_chat_switch_never_holds_the_engine(heavy, holds, monkeypatch, where):
    speech = heavy(200, where)
    state = speech.state_root
    marks = HeardMarks(state)
    marks.heard(*CHATS)

    def stack(asked):
        fake = FakeStack()
        fake.id, fake.voice_engine = asked or BOX, "chatterbox"
        return fake

    monkeypatch.setattr(app_module, "resolve_stack", stack)
    monkeypatch.setattr(stacks_module, "resolve_stack", stack)
    guard, app = create_app(port=PORT, lane=ChatLane(HeavyChats()), resources=FakeResources(), warm=False,
                            chat_voices=speech.stores["kokoro"], chatterbox_voices=speech.stores["chatterbox"],
                            chat_speech=speech, heard=marks)

    def switch(client, chat: str) -> None:
        """What the page asks for when a chat is clicked, in its order, and the voice socket on it."""
        holds.asking = "/api/chats/select"
        assert client.post("/api/chats/select", json={"sessionId": chat}, headers=ORIGIN).status_code == 200
        for path in (f"/api/chats/{chat}/outline", f"/api/chats/{chat}/where", f"/api/chats/{chat}/speech?pipeline={BOX}",
                     f"/api/sessions/{chat}/speech?after_sequence=0", "/api/tree"):
            holds.asking = path
            assert client.get(path).status_code == 200, path
        holds.asking = url = f"/api/ws?instance={chat}&conversation_id={chat}&speech_pipeline={BOX}"
        with client.websocket_connect(url, headers={**ORIGIN, "Host": f"127.0.0.1:{PORT}"}) as ws:
            assert ws.receive_json()["event"] == "state"
            assert app.state.voice.pipeline.conversation_id == chat

    with TestClient(guard, base_url=BASE) as client:
        switch(client, CHATS[-1])  # what an engine loads once: the models that hear when speech ends
        longest = []
        # A busy machine can stretch one switch, not every one: a hold that belongs to the switch is in each of them.
        for chat in CHATS[:3]:
            holds.clear()
            switch(client, chat)
            longest.append(max(holds))
            if longest[-1][0] < HOLD_LIMIT_MS:
                return
    held, asking = min(longest)
    raise AssertionError(f"every switch held the event loop for {held:.0f} ms or more (limit {HOLD_LIMIT_MS}) in {asking}")
