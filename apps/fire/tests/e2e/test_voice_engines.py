"""Every voice engine in the app against the real engine: VoxCPM2, KittenTTS 2
mini and Fish Audio Drama 3 each speak a chat's reply through the same speak path as Kokoro and Chatterbox (phrase by
phrase), Replay speaks the phrases again, a sample plays, and a pick stays on its engine. One model at a time: the
engines run in turn, and starting Fish closes VoxCPM2's worker.

    FIRE_VOICE_ENGINES_PORT=8917 FIRE_WEB_DIST=<abs build> VOICE_ENGINES_E2E="voxcpm2 kitten fish" \\
        .venv/bin/python -m pytest apps/fire/tests/e2e/test_voice_engines.py -q -s -p no:cacheprovider

* starts ``python -m fire_engine --door fire=<port>`` with a temp FIRE_STATE and the run's chat allowed (a fresh
  Codex chat, e2e_chats.py), on this Mac's boxes (each engine must be installed: its receipt, ``fire_engine/boxes``);
* per engine, on its box with Nemotron Unified's ears (``<engine>_unified_pvad``): the picker lists the engine's voices
  with its default, a voice socket opens on the box, waits for the engine's worker, sends one typed turn and times it
  (first text to first audio, each phrase's render and length, the real-time factor, the gaps a listener would hear);
* Replay: the speech list names the phrases, each comes back rendered in the chat's voice, and the speech log holds the
  voice id and none of the reply's words;
* a sample of another voice of the engine, and choosing it for the chat on that engine only.

Fish speaks the recordings in ``FIRE_FISH_VOICES`` (each a WAV and its words); the run needs one there.
"""

from __future__ import annotations

import asyncio
import json
import os
import sys
import signal
import subprocess
import time
import urllib.parse
from pathlib import Path

import pytest

import test_chatterbox as cb  # its socket, timing and HTTP helpers, on this suite's port
from e2e_chats import main_chat

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[3]
sys.path.append(str(ROOT / "tools"))
from engine_env import engine_env  # noqa: E402  (its engine never starts the installed Orca)
PORT = int(os.environ.get("FIRE_VOICE_ENGINES_PORT", "8917"))
BASE = f"http://127.0.0.1:{PORT}"
ENGINES = os.environ.get("VOICE_ENGINES_E2E", "voxcpm2 kitten fish").split()
SECRET_WORD = "lighthouse"
PROMPT = cb.PROMPT
# VoxCPM2 joins Fire's sentences into chunks of at least 200 characters.
VOX_PROMPT = (
    "Reply with exactly these three sentences and nothing else: "
    "The lighthouse is bright tonight, and its steady light reaches far across the quiet harbour and the open sea. "
    "Ships pass it slowly, keeping their course while the harbour sleeps under a thin grey fog that softens the shore. "
    "The sea stays calm until morning, when the first boats go out to meet the tide."
)
SPOKEN: dict = {}
TIMINGS: dict = {}


def _use_this_port() -> None:
    cb.PORT, cb.BASE = PORT, BASE


@pytest.fixture(scope="module")
def engine(tmp_path_factory):
    _use_this_port()
    web_dist = Path(os.environ.get("FIRE_WEB_DIST", str(ROOT / "apps/fire/dist")))
    if not (web_dist / "index.html").is_file():
        pytest.skip(f"{web_dist} is not built")
    if not cb._port_free(PORT):
        pytest.fail(f"port {PORT} is busy")
    root = tmp_path_factory.mktemp("voice-engines-e2e")
    state, log = root / "state", root / "engine.log"
    state.mkdir()
    chat = os.environ.get("VOICE_ENGINES_E2E_CHAT") or main_chat()
    cb.CHAT = chat
    env = {**os.environ, "HF_HUB_OFFLINE": "1", "TRANSFORMERS_OFFLINE": "1",
           "FIRE_STATE": str(state), "FIRE_NO_OPEN": "1", "FIRE_ALLOWED_CHATS": chat,
           "FIRE_WEB_DIST": str(web_dist)}
    env.pop("FIRE_PORT", None)
    with open(log, "wb") as sink:
        proc = subprocess.Popen([str(ROOT / ".venv/bin/python"), "-m", "fire_engine", "--door", f"fire={PORT}"],
                                cwd=ROOT / "engine", stdout=sink, stderr=subprocess.STDOUT, env=engine_env(env),
                                start_new_session=True)
    try:
        deadline = time.monotonic() + 120
        while True:
            try:
                health = cb._json("/api/health", timeout=3)
                # The engine warms nothing at start but what a chat hears with (resources.py warm()): Kokoro reads "idle"
                # until a chat uses it, so "up" is the key being there, and each test waits for its own engine's worker.
                if health["warm"].get("kokoro") in ("idle", "ready"):
                    break
            except Exception:
                pass
            if proc.poll() is not None or time.monotonic() > deadline:
                raise RuntimeError(f"the engine did not come up; see {log}")
            time.sleep(0.5)
        if not health["orca"]["reachable"]:
            pytest.skip("Orca is not reachable")
        assert cb._post("/api/chats/select", {"sessionId": chat}).get("ok") is not False
        yield {"state": state, "log": log, "chat": chat}
    finally:
        try:
            os.killpg(proc.pid, signal.SIGTERM)
        except ProcessLookupError:
            pass
        try:
            proc.wait(timeout=30)
        except subprocess.TimeoutExpired:
            os.killpg(proc.pid, signal.SIGKILL)
            proc.wait()
        out = os.environ.get("VOICE_ENGINES_TIMINGS", "")
        if out:
            Path(out).write_text(json.dumps(TIMINGS, indent=1))
        print(f"engine log: {log}")


def _box(engine_id: str) -> str:
    return f"{engine_id}_unified_pvad"


def _installed_or_skip(engine_id: str) -> None:
    rows = {row["id"]: row for row in cb._json(f"/api/voice-boxes?pipeline={_box(engine_id)}")["boxes"]}
    if not rows[engine_id]["installed"]:
        pytest.skip(f"{engine_id} isn't installed on this computer")


async def _wait_ready(engine_id: str, limit: float = 900) -> float:
    started = time.monotonic()
    key = f"{engine_id}_tts"
    while True:
        status = (await asyncio.to_thread(cb._json, "/api/health"))["warm"].get(key)
        if status == "ready":
            return time.monotonic() - started
        assert not str(status).startswith("error"), f"{engine_id}'s worker: {status}"
        assert time.monotonic() - started < limit, f"{engine_id}'s worker did not get ready ({status})"
        await asyncio.sleep(0.5)


async def _speak(engine_id: str) -> tuple[list, float, float]:
    from websockets.asyncio.client import connect

    chat = cb.CHAT
    url = f"ws://127.0.0.1:{PORT}/api/ws?instance={chat}&conversation_id={chat}&speech_pipeline={_box(engine_id)}"
    frames: list = []
    async with connect(url, origin=BASE, subprotocols=["bearer"], max_size=None) as ws:
        first = json.loads(await asyncio.wait_for(ws.recv(), 60))
        assert first["event"] == "state", first
        ready_s = await _wait_ready(engine_id)
        sent_at = time.monotonic()
        sent = await asyncio.to_thread(cb._post, "/api/turn", {"text": VOX_PROMPT if engine_id == "voxcpm2" else PROMPT})
        assert sent.get("ok"), sent
        done, deadline = False, time.monotonic() + 300
        while time.monotonic() < deadline:
            frame = json.loads(await asyncio.wait_for(ws.recv(), max(1.0, deadline - time.monotonic())))
            frames.append((time.monotonic(), frame))
            if frame.get("event") == "hermes" and (frame.get("data") or {}).get("type") == "done":
                done = True
            if done and frame.get("event") == "output_end":
                break
        assert done, "the reply never finished"
    return frames, sent_at, ready_s


@pytest.mark.parametrize("engine_id", ENGINES)
def test_each_engine_speaks_a_reply_phrase_by_phrase_then_replays_it(engine, engine_id):
    _installed_or_skip(engine_id)
    chat, box = engine["chat"], _box(engine_id)
    # The picker: the engine's voices on its box, with its default.
    listed = cb._json(f"/api/voices?pipeline={box}")
    ids = [v["id"] for v in listed["voices"]]
    assert ids and all(not v.startswith(("chatterbox:", "af_")) for v in ids) and listed["default"] in ids
    default = listed["default"]
    assert cb._json(f"/api/chats/{chat}/voice?pipeline={box}")["effective"] == default
    speech = cb._json(f"/api/chats/{chat}/speech?pipeline={box}")
    assert speech["engine"] == engine_id and speech["voice"] == default and speech["pipeline"] == box

    timed, sent_at, ready_s = asyncio.run(_speak(engine_id))
    result = cb._report(f"{engine_id} ({default})", timed, sent_at)
    result["worker_ready_s"] = ready_s
    TIMINGS[engine_id] = result
    frames = [f for _, f in timed]
    faults = [f for f in frames if f["event"] == "pipeline_fault"]
    assert not faults, faults
    media = [f for f in frames if f["event"] in ("media", "media_end")]
    named = [(f.get("speechId"), f.get("speechSequence"), f.get("turnId")) for f in media]
    assert len(named) >= 2 and all(all(part is not None for part in n) for n in named), named
    sent_lines = [line for line in engine["log"].read_text(errors="replace").splitlines()
                  if "TTS sent" in line and default in line]
    assert len(sent_lines) >= len(named), sent_lines

    # Replay: each phrase again, in the chat's voice now (this engine's default), on this box.
    asyncio.run(_open_and_close(box))
    turn_id = named[0][2]
    rows = json.loads(cb._get(f"/api/sessions/{urllib.parse.quote(chat)}/speech?after_sequence=0")[2])["speech"]
    of_turn = [(e["speechId"], e["sequence"], e["turnId"]) for e in rows if e["turnId"] == turn_id]
    assert of_turn == named, (of_turn, named)
    timings = []
    for speech_id, _, _ in of_turn:
        started = time.monotonic()
        status, _, audio = cb._get(f"/api/sessions/{urllib.parse.quote(chat)}/speech/{urllib.parse.quote(speech_id, safe='')}")
        timings.append(time.monotonic() - started)
        assert status == 200 and audio[:4] == b"OggS" and len(audio) > 1000
    result["replay_s"] = timings
    served = [line for line in engine["log"].read_text(errors="replace").splitlines()
              if "voice speech served" in line and f"voice={default}" in line]
    assert len(served) >= len(of_turn), served
    log_rows = [json.loads(line) for line in (engine["state"] / "speech" / f"{chat}.jsonl").read_text().splitlines()]
    assert {r["v"] for r in log_rows if r["t"] == turn_id} == {default}
    text = (engine["state"] / "speech" / f"{chat}.jsonl").read_text().lower()
    assert SECRET_WORD not in text and "harbour" not in text

    # A sample of another voice of the engine, and choosing it for the chat on this engine only.
    other = next((v for v in ids if v != default), None)
    if other is not None:
        started = time.monotonic()
        status, _, audio = cb._get(f"/api/voices/{urllib.parse.quote(other, safe='')}/preview")
        result["sample_s"] = time.monotonic() - started
        assert status == 200 and audio[:4] == b"OggS"
        assert cb._post(f"/api/chats/{chat}/voice?pipeline={box}", {"voice": other})["effective"] == other
        assert json.loads((engine["state"] / f"chat_voices_{engine_id}.json").read_text()) == {chat: other}
        assert cb._json(f"/api/chats/{chat}/voice")["voice"] is None  # Kokoro's choice untouched
        cb._post(f"/api/chats/{chat}/voice?pipeline={box}", {"voice": None})
    SPOKEN[engine_id] = True


def test_one_heavy_voice_is_loaded_at_a_time(engine):
    """After the runs above: the last heavy engine's worker is up and every other heavy one's is closed."""
    heavy = [e for e in ENGINES if e in ("voxcpm2", "fish") and SPOKEN.get(e)]
    if len(heavy) < 2:
        pytest.skip("fewer than two heavy engines spoke in this run")
    warm = cb._json("/api/health")["warm"]
    assert warm.get(f"{heavy[-1]}_tts") == "ready", warm
    assert all(warm.get(f"{e}_tts") == "idle" for e in heavy[:-1]), warm


async def _open_and_close(pipeline: str) -> None:
    from websockets.asyncio.client import connect

    chat = cb.CHAT
    url = f"ws://127.0.0.1:{PORT}/api/ws?instance={chat}&conversation_id={chat}&speech_pipeline={pipeline}"
    async with connect(url, origin=BASE, subprotocols=["bearer"], max_size=None) as ws:
        assert json.loads(await asyncio.wait_for(ws.recv(), 60))["event"] == "state"
