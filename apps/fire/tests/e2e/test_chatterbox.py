"""The Chatterbox voice box against the real engine: speak a reply, time it, replay it.

    FIRE_CHATTERBOX_PORT=8874 FIRE_WEB_DIST=<abs build> \\
        .venv/bin/python -m pytest apps/fire/tests/e2e/test_chatterbox.py -q -s -p no:cacheprovider

* starts ``python -m fire_engine --door fire=<port>`` with a temp FIRE_STATE and the test chats allowed;
* the picker's routes: the box lists its voices on this disk with its default, every other pipeline Kokoro's 36 (the pool less the five taken out, fire_engine/kokoro_roster.py);
* opens a voice socket on "Parakeet (newest) + Chatterbox" in the run's chat (no voice chosen, so the
  default, Ada), waits for the worker, sends one typed turn
  and times it:
  first text to first audio, each phrase's render, its length, the real-time factor, and the gaps a
  listener would hear between phrases;
* the same turn on "Parakeet (newest) + pVAD" (Kokoro), on the same engine, for comparison;
* replay: the speech list names the Chatterbox phrases, each comes back rendered by Chatterbox in the
  default voice, and the speech log holds the voice id and none of the reply's words;
* a sample of another of its voices, and choosing it for the chat on the box only.
"""

from __future__ import annotations

import asyncio
import base64
import io
import json
import os
import sys
import signal
import socket
import subprocess
import time
import urllib.parse
import urllib.request
from pathlib import Path

import pytest

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[3]
sys.path.append(str(ROOT / "tools"))
from engine_env import engine_env  # noqa: E402  (its engine never starts the installed Orca)
PORT = int(os.environ.get("FIRE_CHATTERBOX_PORT", "8874"))
BASE = f"http://127.0.0.1:{PORT}"
#: The run's main chat (a fresh Codex chat, e2e_chats.py), set by the engine fixture; CHATTERBOX_E2E_CHAT=<a chat
#: of your own> to use that one instead.
from e2e_chats import main_chat  # FIRE_E2E_CHAT, else a fresh Codex chat launched for this run

CHAT = ""
BOX = "chatterbox_parakeet_pvad"
KOKORO_BOX = "parakeet_unified_pvad"
SECRET_WORD = "lighthouse"
PROMPT = (f"Reply with exactly these three sentences and nothing else: The {SECRET_WORD} is bright tonight. "
          "Ships pass it slowly while the harbour sleeps under a thin grey fog. The sea stays calm.")
#: An agent-length reply: a first sentence of about 70 characters, as replies usually open.
LONGER = ("Reply with exactly these three sentences and nothing else: I checked the three failing tests, and two "
          "of them are flaky network timeouts. The third one is a real bug in the date parser, which drops the "
          "time zone when the string has no seconds. Shall I fix it now?")
SPOKEN: dict = {}
TIMINGS: dict = {}


def _voices() -> tuple[list[str], str]:
    """The voice ids the engine should list, in picker order, and its default (``fire_engine/chatterbox.py``). Read, never
    written."""
    os.environ.setdefault("FIRE_MODELS", str(ROOT / "engine/models"))
    sys.path.insert(0, str(ROOT / "engine"))
    from fire_engine import chatterbox

    return chatterbox.voice_ids(), chatterbox.shipped_default()


VOICE_IDS, DEFAULT_VOICE = _voices()
OTHER_VOICE = next(v for v in VOICE_IDS if v != DEFAULT_VOICE)


def _port_free(port: int) -> bool:
    with socket.socket() as probe:
        return probe.connect_ex(("127.0.0.1", port)) != 0


def _get(path: str, timeout: float = 120):
    request = urllib.request.Request(BASE + path, headers={"Origin": BASE})
    with urllib.request.urlopen(request, timeout=timeout) as response:
        return response.status, {k.lower(): v for k, v in response.headers.items()}, response.read()


def _json(path: str, timeout: float = 30):
    return json.loads(_get(path, timeout)[2])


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
    root = tmp_path_factory.mktemp("chatterbox-e2e")
    state, log = root / "state", root / "engine.log"
    state.mkdir()
    global CHAT
    CHAT = os.environ.get("CHATTERBOX_E2E_CHAT") or main_chat()  # launched once, after the skips above
    env = {**os.environ, "HF_HUB_OFFLINE": "1", "TRANSFORMERS_OFFLINE": "1", "FIRE_STATE": str(state),
           "FIRE_NO_OPEN": "1", "FIRE_ALLOWED_CHATS": CHAT, "FIRE_WEB_DIST": str(web_dist)}
    env.pop("FIRE_PORT", None)
    with open(log, "wb") as sink:
        proc = subprocess.Popen([str(ROOT / ".venv/bin/python"), "-m", "fire_engine", "--door", f"fire={PORT}"],
                                cwd=ROOT / "engine", stdout=sink, stderr=subprocess.STDOUT, env=engine_env(env),
                                start_new_session=True)
    try:
        deadline = time.monotonic() + 120
        while True:
            try:
                health = _json("/api/health", timeout=3)
                if "kokoro" in health["warm"]:
                    break
            except Exception:
                pass
            if proc.poll() is not None or time.monotonic() > deadline:
                raise RuntimeError(f"the engine did not come up; see {log}")
            time.sleep(0.5)
        if not health["orca"]["reachable"]:
            pytest.skip("Orca is not reachable")
        yield {"state": state, "log": log, "health": health}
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
        print(f"engine log: {log}")


def _audio_seconds(frames: list[dict]) -> list[float]:
    """Each spoken phrase's length, from the Ogg Opus the socket carried (inline or chunked)."""
    import soundfile as sf

    lengths, chunks = [], {}
    for frame in frames:
        if frame["event"] == "media":
            data = base64.b64decode(frame["audio"])
        elif frame["event"] == "media_chunk":
            chunks.setdefault(frame["id"], []).append(base64.b64decode(frame["audio"]))
            continue
        elif frame["event"] == "media_end":
            data = b"".join(chunks.pop(frame["id"], []))
        else:
            continue
        info = sf.info(io.BytesIO(data))
        lengths.append(info.frames / info.samplerate)
    return lengths


async def _speak(pipeline: str, *, wait_for_chatterbox: bool, prompt: str = PROMPT) -> tuple[list[tuple[float, dict]], float]:
    from websockets.asyncio.client import connect

    url = f"ws://127.0.0.1:{PORT}/api/ws?instance={CHAT}&conversation_id={CHAT}&speech_pipeline={pipeline}"
    frames: list[tuple[float, dict]] = []
    async with connect(url, origin=BASE, subprotocols=["bearer"], max_size=None) as ws:
        first = json.loads(await asyncio.wait_for(ws.recv(), 60))
        assert first["event"] == "state", first
        if wait_for_chatterbox:
            started = time.monotonic()
            while (await asyncio.to_thread(_json, "/api/health"))["warm"].get("chatterbox_tts") != "ready":
                assert time.monotonic() - started < 300, "the Chatterbox worker did not get ready"
                await asyncio.sleep(0.5)
            TIMINGS["worker_ready_s"] = time.monotonic() - started
        sent_at = time.monotonic()
        sent = await asyncio.to_thread(_post, "/api/turn", {"text": prompt})
        assert sent.get("ok"), sent
        done = False
        deadline = time.monotonic() + 240
        while time.monotonic() < deadline:
            frame = json.loads(await asyncio.wait_for(ws.recv(), max(1.0, deadline - time.monotonic())))
            frames.append((time.monotonic(), frame))
            if frame.get("event") == "hermes" and (frame.get("data") or {}).get("type") == "done":
                done = True
            if done and frame.get("event") == "output_end":
                break
        assert done, "the reply never finished"
    return frames, sent_at


def _report(label: str, timed: list[tuple[float, dict]], sent_at: float) -> dict:
    frames = [f for _, f in timed]
    text_at = next((t for t, f in timed if f["event"] == "hermes" and (f.get("data") or {}).get("type") == "text"), None)
    assert text_at is not None, f"{label}: the reply brought no text: {[f for f in frames if f['event'] == 'hermes'][-3:]}"
    media_at = [t for t, f in timed if f["event"] in ("media", "media_end")]
    # When the first phrase could be released: the first sentence's end followed by more text (the
    # splitter needs the space after the stop), or the reply's end.
    import re

    seen, ready_at = "", None
    for t, f in timed:
        data = f.get("data") or {}
        if f["event"] == "hermes" and data.get("type") == "text":
            seen += data.get("delta") or ""
            if re.search(r"[.!?][\"'’”)\]]*\s+\S", seen):
                ready_at = t
                break
        if f["event"] == "hermes" and data.get("type") == "done":
            ready_at = t
            break
    renders = [f["metrics"]["tts"]["latency"] for f in frames if f["event"] == "metrics" and "tts" in (f.get("metrics") or {})]
    lengths = _audio_seconds(frames)
    assert media_at and len(renders) == len(lengths) == len(media_at), (len(renders), len(lengths), len(media_at))
    # A listener hears phrase i once it has arrived and phrase i-1 has finished playing.
    play_end, gaps = None, []
    for arrived, length in zip(media_at, lengths):
        start = arrived if play_end is None else max(arrived, play_end)
        if play_end is not None:
            gaps.append(max(0.0, start - play_end))
        play_end = start + length
    result = {
        "first_text_to_first_audio_s": media_at[0] - text_at,
        "first_phrase_ready_to_first_audio_s": media_at[0] - (ready_at if ready_at is not None else text_at),
        "send_to_first_audio_s": media_at[0] - sent_at,
        "renders_s": renders,
        "lengths_s": lengths,
        "rtf": [r / l for r, l in zip(renders, lengths)],
        "gaps_s": gaps,
    }
    print(f"\n{label}: first text -> first audio {result['first_text_to_first_audio_s']:.2f}s "
          f"(first phrase ready -> first audio {result['first_phrase_ready_to_first_audio_s']:.2f}s); "
          f"renders {[round(r, 2) for r in renders]}s for {[round(l, 2) for l in lengths]}s of audio; "
          f"RTF {[round(x, 2) for x in result['rtf']]}; gaps between phrases {[round(g, 2) for g in gaps]}s")
    return result


def test_the_picker_lists_the_boxs_voices_and_kokoros_elsewhere(engine):
    assert _post("/api/chats/select", {"sessionId": CHAT}).get("ok") is not False
    pipelines = _json("/api/speech-pipelines")["pipelines"]
    assert [p["id"] for p in pipelines].index(BOX) == [p["id"] for p in pipelines].index(KOKORO_BOX) + 1
    box = _json(f"/api/voices?pipeline={BOX}")
    assert box["default"] == DEFAULT_VOICE and [v["id"] for v in box["voices"]] == VOICE_IDS
    assert len(_json("/api/voices")["voices"]) == 36 == len(_json(f"/api/voices?pipeline={KOKORO_BOX}")["voices"])
    assert _json(f"/api/chats/{CHAT}/voice?pipeline={BOX}")["effective"] == DEFAULT_VOICE
    assert _json(f"/api/chats/{CHAT}/voice")["effective"] == "af_heart"


def test_the_box_speaks_a_reply_in_chatterbox_and_is_timed(engine):
    timed, sent_at = asyncio.run(_speak(BOX, wait_for_chatterbox=True))
    TIMINGS["chatterbox"] = _report(f"Chatterbox ({DEFAULT_VOICE})", timed, sent_at)
    frames = [f for _, f in timed]
    media = [f for f in frames if f["event"] in ("media", "media_end")]
    named = [(f.get("speechId"), f.get("speechSequence"), f.get("turnId")) for f in media]
    assert all(all(part is not None for part in n) for n in named), named
    SPOKEN["turn"] = named[0][2]
    SPOKEN["named"] = named
    assert not [f for f in frames if f["event"] == "pipeline_fault"], [f for f in frames if f["event"] == "pipeline_fault"]
    print(f"Chatterbox worker ready {TIMINGS['worker_ready_s']:.1f}s after the socket opened")
    sent_lines = [line for line in engine["log"].read_text(errors="replace").splitlines() if "TTS sent" in line]
    assert sent_lines and all(DEFAULT_VOICE in line for line in sent_lines), sent_lines


def test_kokoro_on_the_same_engine_for_comparison(engine):
    timed, sent_at = asyncio.run(_speak(KOKORO_BOX, wait_for_chatterbox=False))
    TIMINGS["kokoro"] = _report("Kokoro (af_heart)", timed, sent_at)


def test_an_agent_length_reply_on_both_boxes(engine):
    timed, sent_at = asyncio.run(_speak(BOX, wait_for_chatterbox=True, prompt=LONGER))
    TIMINGS["chatterbox_longer"] = _report(f"Chatterbox ({DEFAULT_VOICE}), agent-length", timed, sent_at)
    timed, sent_at = asyncio.run(_speak(KOKORO_BOX, wait_for_chatterbox=False, prompt=LONGER))
    TIMINGS["kokoro_longer"] = _report("Kokoro (af_heart), agent-length", timed, sent_at)


async def _open_and_close(pipeline: str) -> None:
    """One voice socket on ``pipeline``, opened and closed: the door's latest voice session is now on it."""
    from websockets.asyncio.client import connect

    url = f"ws://127.0.0.1:{PORT}/api/ws?instance={CHAT}&conversation_id={CHAT}&speech_pipeline={pipeline}"
    async with connect(url, origin=BASE, subprotocols=["bearer"], max_size=None) as ws:
        assert json.loads(await asyncio.wait_for(ws.recv(), 60))["event"] == "state"


def test_replay_speaks_the_chatterbox_phrases_in_the_chats_current_voice(engine):
    # Replay speaks in the chat's current voice and pipeline: the run's last socket was
    # on Kokoro, so the box is opened once first, and each phrase comes back in the chat's box voice (the default).
    if "turn" not in SPOKEN:
        pytest.skip("the box did not speak a reply")
    asyncio.run(_open_and_close(BOX))
    turn_id, named = SPOKEN["turn"], SPOKEN["named"]
    listed = json.loads(_get(f"/api/sessions/{urllib.parse.quote(CHAT)}/speech?after_sequence=0")[2])["speech"]
    of_turn = [(e["speechId"], e["sequence"], e["turnId"]) for e in listed if e["turnId"] == turn_id]
    assert of_turn == named, (of_turn, named)
    timings = []
    for speech_id, _, _ in of_turn:
        started = time.monotonic()
        status, headers, audio = _get(f"/api/sessions/{urllib.parse.quote(CHAT)}/speech/{urllib.parse.quote(speech_id, safe='')}")
        timings.append(time.monotonic() - started)
        assert status == 200 and audio[:4] == b"OggS" and len(audio) > 1000
    print(f"\nreplay: {len(of_turn)} Chatterbox phrase(s); first audio in {timings[0]:.2f}s; all in {sum(timings):.2f}s")
    served = [line for line in engine["log"].read_text(errors="replace").splitlines() if "voice speech served" in line]
    assert len(served) == len(of_turn) and all(f"voice={DEFAULT_VOICE}" in line for line in served), served
    rows = [json.loads(line) for line in (engine["state"] / "speech" / f"{CHAT}.jsonl").read_text().splitlines()]
    assert {r["v"] for r in rows if r["t"] == turn_id} == {DEFAULT_VOICE}
    text = (engine["state"] / "speech" / f"{CHAT}.jsonl").read_text().lower()
    assert SECRET_WORD not in text and "harbour" not in text


def test_a_sample_of_another_voice_and_choosing_it_on_the_box_only(engine):
    started = time.monotonic()
    sample = f"/api/voices/{urllib.parse.quote(OTHER_VOICE, safe='')}/preview"
    status, headers, audio = _get(sample)
    first = time.monotonic() - started
    started = time.monotonic()
    again = _get(sample)[2]
    cached = time.monotonic() - started
    assert status == 200 and audio[:4] == b"OggS" and again == audio
    print(f"\nsample of {OTHER_VOICE}: {first:.2f}s (first), {cached:.3f}s (cached)")
    chose = _post(f"/api/chats/{CHAT}/voice?pipeline={BOX}", {"voice": OTHER_VOICE})
    assert chose["effective"] == OTHER_VOICE
    assert _json(f"/api/chats/{CHAT}/voice")["voice"] is None  # Kokoro's choice untouched
    assert json.loads((engine["state"] / "chat_voices_chatterbox.json").read_text()) == {CHAT: OTHER_VOICE}
    assert not (engine["state"] / "chat_voices.json").exists() or json.loads((engine["state"] / "chat_voices.json").read_text()) == {}
    out = os.environ.get("CHATTERBOX_TIMINGS", "")
    if out:
        Path(out).write_text(json.dumps(TIMINGS, indent=1))
