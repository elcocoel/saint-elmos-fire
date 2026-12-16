"""Replay against the real engine (audio replay A3): speak a reply, list it, fetch it again.

    FIRE_REPLAY_PORT=8867 FIRE_WEB_DIST=<abs build> \\
        .venv/bin/python -m pytest apps/fire/tests/e2e/test_speech_replay.py -q -s -p no:cacheprovider

* starts ``python -m fire_engine --door fire=<port>`` with a temp FIRE_STATE and the test chats allowed;
* selects the run's fresh Codex chat (e2e_chats.py), gives it a Kitten voice (Nora), opens a voice socket and
  sends one typed turn, so the reply is spoken over the socket;
* checks every media frame of the reply carries Fire's identity, that the speech list names the same
  phrases with the same sequences, and that each phrase comes back as Ogg Opus, rendered in the voice
  it was spoken in, while the speech log holds no word of the reply;
* reports the time to the first phrase's audio;
* Every phrase names its assistant message (``messageId``) on its frames and in the
  list, alike; a phrase just spoken is replayed from that render, not rendered again; and a Replay fetched while
  speak-on-select is speaking the same reply waits for (or lends) that render: each phrase is rendered once;
* then drives the real page with replay_e2e.mjs: a fresh page shows Play under the spoken reply,
  and pressing it fetches the reply's phrases again and plays them. REPLAY_SHOTS=<dir> keeps screenshots.
"""

from __future__ import annotations

import asyncio
import json
import os
import sys
import signal
import socket
import subprocess
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

import pytest

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[3]
sys.path.append(str(ROOT / "tools"))
from engine_env import engine_env  # noqa: E402  (its engine never starts the installed Orca)
PORT = int(os.environ.get("FIRE_REPLAY_PORT", "8867"))
BASE = f"http://127.0.0.1:{PORT}"
from e2e_chats import allowed_chats, main_chat, second_chat  # the run's fresh chats, or the FIRE_E2E_* overrides

CHAT = OTHER_CHAT = ""  # set by the engine fixture: the run's main chat (Codex) and its second (Claude)
VOICE = "kitten:en.nora"
PIPELINE = "kitten_unified_pvad"
SPOKEN: dict = {}  # the first test's spoken turn, for the page test
SECRET_WORD = "lighthouse"
PROMPT = (f"Reply with exactly these three sentences and nothing else: The {SECRET_WORD} is bright tonight. "
          "Ships pass it slowly. The sea stays calm.")


def _port_free(port: int) -> bool:
    with socket.socket() as probe:
        return probe.connect_ex(("127.0.0.1", port)) != 0


def _get(path: str, timeout: float = 30):
    request = urllib.request.Request(BASE + path, headers={"Origin": BASE})
    with urllib.request.urlopen(request, timeout=timeout) as response:
        return response.status, {k.lower(): v for k, v in response.headers.items()}, response.read()


def _post(path: str, body: dict, timeout: float = 30) -> dict:
    request = urllib.request.Request(BASE + path, data=json.dumps(body).encode(), method="POST",
                                     headers={"Content-Type": "application/json", "Origin": BASE})
    with urllib.request.urlopen(request, timeout=timeout) as response:
        return json.loads(response.read())


@pytest.fixture(scope="module")
def engine(tmp_path_factory):
    web_dist = Path(os.environ.get("FIRE_WEB_DIST", str(ROOT / "apps/fire/dist")))
    if not (web_dist / "index.html").is_file():
        pytest.skip(f"{web_dist} is not built")
    if not _port_free(PORT):
        pytest.fail(f"port {PORT} is busy")
    root = tmp_path_factory.mktemp("speech-replay-e2e")
    state, log = root / "state", root / "engine.log"
    state.mkdir()
    global CHAT, OTHER_CHAT
    allowed = allowed_chats(second=True)  # launches the run's chats (once), after the skips above
    CHAT, OTHER_CHAT = main_chat(), second_chat()
    env = {**os.environ, "HF_HUB_OFFLINE": "1", "TRANSFORMERS_OFFLINE": "1", "FIRE_STATE": str(state),
           "FIRE_NO_OPEN": "1", "FIRE_ALLOWED_CHATS": allowed, "FIRE_WEB_DIST": str(web_dist)}
    env.pop("FIRE_PORT", None)
    with open(log, "wb") as sink:
        proc = subprocess.Popen([str(ROOT / ".venv/bin/python"), "-m", "fire_engine", "--door", f"fire={PORT}"],
                                cwd=ROOT / "engine", stdout=sink, stderr=subprocess.STDOUT, env=engine_env(env),
                                start_new_session=True)
    try:
        deadline = time.monotonic() + 120
        while True:
            try:
                health = json.loads(_get("/api/health", timeout=3)[2])
                if "kokoro" in health["warm"]:
                    break
            except Exception:
                pass
            if proc.poll() is not None or time.monotonic() > deadline:
                raise RuntimeError(f"the engine did not come up; see {log}")
            time.sleep(0.5)
        if not health["orca"]["reachable"]:
            pytest.skip("Orca is not reachable")
        yield {"state": state, "log": log}
    finally:
        try:
            os.killpg(proc.pid, signal.SIGTERM)
        except ProcessLookupError:
            pass
        try:
            proc.wait(timeout=20)
        except subprocess.TimeoutExpired:
            os.killpg(proc.pid, signal.SIGKILL)
            proc.wait()


async def _speak_one_reply() -> list[dict]:
    from websockets.asyncio.client import connect

    url = f"ws://127.0.0.1:{PORT}/api/ws?instance={CHAT}&conversation_id={CHAT}"
    frames: list[dict] = []
    async with connect(url, origin=BASE, subprotocols=["bearer"], max_size=None) as ws:
        first = json.loads(await asyncio.wait_for(ws.recv(), 30))
        assert first["event"] == "state", first
        sent = await asyncio.to_thread(_post, "/api/turn", {"text": PROMPT})
        assert sent.get("ok"), sent
        done = False
        deadline = time.monotonic() + 180
        while time.monotonic() < deadline:
            frame = json.loads(await asyncio.wait_for(ws.recv(), max(1.0, deadline - time.monotonic())))
            frames.append(frame)
            if frame.get("event") == "hermes" and (frame.get("data") or {}).get("type") == "done":
                done = True
            if done and frame.get("event") == "output_end":
                break
        assert done, "the reply never finished"
    return frames


def test_a_spoken_reply_can_be_listed_and_fetched_again(engine):
    assert _post("/api/chats/select", {"sessionId": CHAT}).get("ok") is not False
    assert _post(f"/api/chats/{CHAT}/voice?pipeline={PIPELINE}", {"voice": VOICE})["effective"] == VOICE

    frames = asyncio.run(_speak_one_reply())
    media = [f for f in frames if f["event"] in ("media", "media_end")]  # one per phrase, inline or chunked
    assert media, "the reply was not spoken"
    named = [(f.get("speechId"), f.get("speechSequence"), f.get("turnId")) for f in media]
    assert all(all(part is not None for part in n) for n in named), named
    turn_id = named[0][2]
    SPOKEN["turn"] = turn_id
    assert {n[2] for n in named} == {turn_id}
    sequences = [n[1] for n in named]
    assert sequences == sorted(sequences) and len(set(sequences)) == len(sequences)

    listed = json.loads(_get(f"/api/sessions/{urllib.parse.quote(CHAT)}/speech?after_sequence=0")[2])["speech"]
    of_turn = [(e["speechId"], e["sequence"], e["turnId"]) for e in listed if e["turnId"] == turn_id]
    assert of_turn == named, (of_turn, named)
    # Per-message Replay: each phrase names the assistant message it is from, on the wire and in the list alike.
    messages = [f.get("messageId") for f in media]
    assert all(messages), messages
    assert [e.get("messageId") for e in listed if e["turnId"] == turn_id] == messages
    # That the whole history is offered, not only the newest reply, is checked by the speak-on-select test below:
    # a run's chat is fresh (e2e_chats.py), so only there does it hold two replies.

    timings = []
    for speech_id, _, _ in of_turn:
        started = time.monotonic()
        status, headers, audio = _get(f"/api/sessions/{urllib.parse.quote(CHAT)}/speech/{urllib.parse.quote(speech_id, safe='')}")
        timings.append(time.monotonic() - started)
        assert status == 200 and audio[:4] == b"OggS" and len(audio) > 1000
        assert headers.get("content-type", "").startswith("audio/ogg") and headers.get("cache-control") == "no-store"
    print(f"replay: {len(of_turn)} phrase(s); first audio in {timings[0]:.2f}s; all in {sum(timings):.2f}s")

    text = engine["log"].read_text(errors="replace")
    served = [line for line in text.splitlines() if "voice speech served" in line]
    assert len(served) == len(of_turn) and all(f"voice={VOICE}" in line for line in served)
    # Replay renders again (no waveform copies linger): the phrases were spoken a moment ago,
    # and each Replay fetch is a fresh render from the text, never a kept copy (speech_renders.py keeps none).
    reused = [line for line in text.splitlines() if "speech render reused" in line]
    assert not reused, f"{len(reused)} phrase(s) were served from a kept copy instead of rendered again"

    lines = (engine["state"] / "speech" / f"{CHAT}.jsonl").read_text()
    rows = [json.loads(line) for line in lines.splitlines()]
    assert [r["i"] for r in rows if r["t"] == turn_id] == list(range(len(named)))
    assert {r["v"] for r in rows} == {VOICE}
    assert SECRET_WORD not in lines.lower() and "ships" not in lines.lower()

    # An unknown phrase and a chat outside the allowed ones are refused.
    for path, code in ((f"/api/sessions/{CHAT}/speech/{urllib.parse.quote(turn_id + '#99999', safe='')}", 404),
                       ("/api/sessions/claude_00000000_0000_0000_0000_000000000000/speech", 403)):
        try:
            _get(path)
            raise AssertionError(f"{path} answered")
        except urllib.error.HTTPError as exc:
            assert exc.code == code, (path, exc.code)


def test_the_page_offers_play_and_plays_the_reply_again(engine):
    """P1: Fire's recovery on the real page, on the reply the first test spoke."""
    if "turn" not in SPOKEN:
        pytest.skip("the first test did not speak a reply")
    shots = os.environ.get("REPLAY_SHOTS", "")
    result = subprocess.run(["node", str(HERE / "replay_e2e.mjs"), BASE, CHAT, SPOKEN["turn"], shots],
                            capture_output=True, text=True, timeout=300)
    print(result.stdout + result.stderr)
    assert result.returncode == 0, "replay page checks failed (see output above)"



def _tree_rows() -> dict:
    rows = {}

    def walk(node):
        for chat in node.get("chats") or []:
            rows[chat["sessionId"]] = chat
        for key in ("projects", "workspaces", "children"):
            for child in node.get(key) or []:
                walk(child)

    walk(json.loads(_get("/api/tree")[2]))
    return rows


async def _unheard_reply_spoken_on_select() -> tuple[dict, list[dict], dict]:
    """R2a: the second chat is in view with voice open; a reply finishes in the main chat."""
    import sys

    from websockets.asyncio.client import connect

    sys.path.insert(0, str(ROOT / "engine"))
    from fire_engine.orca_chat import OrcaChat

    assert _post("/api/chats/select", {"sessionId": OTHER_CHAT}).get("ok") is not False
    async with connect(f"ws://127.0.0.1:{PORT}/api/ws?instance={OTHER_CHAT}&conversation_id={OTHER_CHAT}",
                       origin=BASE, subprotocols=["bearer"], max_size=None) as first:
        assert json.loads(await asyncio.wait_for(first.recv(), 30))["event"] == "state"
        before = _tree_rows()[CHAT].get("lastActiveAt") or 0
        receipt = await OrcaChat().send(CHAT, "Reply with exactly: The tide is out. The gulls are loud.")
        assert receipt.ok, receipt.error
        deadline = time.monotonic() + 120
        while time.monotonic() < deadline:
            row = _tree_rows()[CHAT]
            if row.get("state") == "done" and (row.get("lastActiveAt") or 0) > before and row.get("unheard"):
                break
            await asyncio.sleep(1)
        marked = _tree_rows()
        assert _post("/api/chats/select", {"sessionId": CHAT}).get("ok") is not False
        cleared = _tree_rows()[CHAT]
    # The page's Replay of the same reply, fetched while speak-on-select speaks it.
    listed = json.loads(_get(f"/api/sessions/{urllib.parse.quote(CHAT)}/speech?after_sequence=0")[2])["speech"]
    newest = max(listed, key=lambda e: e["sequence"])["turnId"]
    replayed = [e["speechId"] for e in listed if e["turnId"] == newest]
    frames: list[dict] = []
    async with connect(f"ws://127.0.0.1:{PORT}/api/ws?instance={CHAT}&conversation_id={CHAT}",
                       origin=BASE, subprotocols=["bearer"], max_size=None) as second:
        fetches = [asyncio.create_task(asyncio.to_thread(
            _get, f"/api/sessions/{urllib.parse.quote(CHAT)}/speech/{urllib.parse.quote(speech_id, safe='')}", 60))
            for speech_id in replayed]
        deadline = time.monotonic() + 60
        while time.monotonic() < deadline:
            try:
                frame = json.loads(await asyncio.wait_for(second.recv(), 10))
            except asyncio.TimeoutError:
                break
            frames.append(frame)
            if frame.get("event") == "output_end" and any(f.get("event") == "media" for f in frames):
                break
        audio = [result[2] for result in await asyncio.gather(*fetches)]
    REPLAYED_ON_SELECT.update(speech_ids=replayed, audio=audio)
    return marked, frames, cleared


REPLAYED_ON_SELECT: dict = {}


def test_an_unheard_reply_is_marked_then_spoken_once_on_select(engine):
    log_before = len(engine["log"].read_text(errors="replace").splitlines())
    marked, frames, cleared = asyncio.run(_unheard_reply_spoken_on_select())
    assert marked[CHAT].get("unheard") is True, marked[CHAT]
    assert marked[OTHER_CHAT].get("unheard") is False   # the chat in view is never marked
    assert cleared.get("unheard") is False               # selecting it hears it
    media = [f for f in frames if f["event"] in ("media", "media_end")]
    names = [f.get("speechId") for f in media]
    assert media and all(names) and len(set(names)) == len(names), names  # each phrase once, named
    assert {f.get("turnId") for f in media} == {media[0]["turnId"]}
    assert not any(f["event"] == "hermes" for f in frames)
    print(f"speak on select: {len(media)} phrase(s) of the unheard reply, spoken once")
    # No double renders: the Replay fetched meanwhile got the same phrases, each rendered once (live or replay first).
    replayed = REPLAYED_ON_SELECT["speech_ids"]
    assert replayed == names, (replayed, names)
    assert all(a[:4] == b"OggS" for a in REPLAYED_ON_SELECT["audio"])
    since = engine["log"].read_text(errors="replace").splitlines()[log_before:]
    once = [line for line in since if "speech render reused" in line or "speech render shared" in line]
    assert len(once) == len(names), f"{len(once)} of {len(names)} phrase(s) asked twice were rendered once"

    # The whole history is offered, not only the newest reply: the first test's reply is listed beside this one.
    listed = json.loads(_get(f"/api/sessions/{urllib.parse.quote(CHAT)}/speech?after_sequence=0")[2])["speech"]
    turns = {e["turnId"] for e in listed}
    assert media[0]["turnId"] in turns, (sorted(turns), media[0]["turnId"])
    if "turn" in SPOKEN:
        assert SPOKEN["turn"] in turns, (sorted(turns), SPOKEN["turn"])


# "Replay stops at the first number of a list": an answer with a numbered list, spoken on select.
LIST_REPLY = ("Two fixes landed today:\n"
              "1. The list reader keeps each phrase's message. Replay plays the whole reply.\n"
              "2. The highlight finds a numbered item. It lights like any other sentence.\n"
              "3. A failed phrase is tried once more. Then the reply says why.\n"
              "4. Prices stay text. Emoji are not read aloud.\n\n"
              "That is all for now. Ask me anything about it.")


async def _unheard_list_reply() -> None:
    """The second chat is in view with voice open; the list reply finishes in the main chat, unheard."""
    import sys

    from websockets.asyncio.client import connect

    sys.path.insert(0, str(ROOT / "engine"))
    from fire_engine.orca_chat import OrcaChat

    assert _post("/api/chats/select", {"sessionId": OTHER_CHAT}).get("ok") is not False
    async with connect(f"ws://127.0.0.1:{PORT}/api/ws?instance={OTHER_CHAT}&conversation_id={OTHER_CHAT}",
                       origin=BASE, subprotocols=["bearer"], max_size=None) as other:
        assert json.loads(await asyncio.wait_for(other.recv(), 30))["event"] == "state"
        before = _tree_rows()[CHAT].get("lastActiveAt") or 0
        receipt = await OrcaChat().send(CHAT, f"Reply with exactly this text: {LIST_REPLY}")
        assert receipt.ok, receipt.error
        deadline = time.monotonic() + 120
        while time.monotonic() < deadline:
            row = _tree_rows()[CHAT]
            if row.get("state") == "done" and (row.get("lastActiveAt") or 0) > before and row.get("unheard"):
                return
            await asyncio.sleep(1)
    raise AssertionError("the list reply never finished unheard")


def _silent_clip(target: Path, seconds: float = 90.0) -> Path:
    """The fake mic's clip: silence, so the voice is on and nobody talks over the reply."""
    import wave

    with wave.open(str(target), "wb") as clip:
        clip.setnchannels(1)
        clip.setsampwidth(2)
        clip.setframerate(16000)
        clip.writeframes(b"\0\0" * int(16000 * seconds))
    return target


def test_replay_after_a_cut_live_run_plays_a_numbered_list_whole_and_lights_it(engine, tmp_path):
    """The page selects the chat and turns the voice on: the list reply is spoken on select, and the page leaves the
    chat after its first phrase and comes back. Replay must then play every phrase (it played only those heard live)
    and light each numbered item's first sentence (it lit nothing). replay_list_e2e.mjs drives the real page."""
    asyncio.run(_unheard_list_reply())
    shots = os.environ.get("FIRE_SHOTS_DIR") or os.environ.get("REPLAY_SHOTS", "")
    result = subprocess.run(["node", str(HERE / "replay_list_e2e.mjs"), BASE, CHAT, OTHER_CHAT,
                             str(_silent_clip(tmp_path / "silence.wav")), shots],
                            cwd=ROOT, capture_output=True, text=True, timeout=300)
    print(result.stdout)
    if result.returncode != 0:
        print(result.stderr[-2000:])
    assert result.returncode == 0, "the replay of a numbered list failed in the page (see above)"
