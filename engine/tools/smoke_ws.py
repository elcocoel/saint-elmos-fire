#!/usr/bin/env python3
"""Live smoke test of the voice socket against a running Fire test instance.

NOT part of pytest. Start a test instance with the allowlist first, e.g.:

    FIRE_ALLOWED_CHATS=opencode_e8b19957_606b_4cdb_9b15_d72fc6ae1fad ./run.sh

then, from engine/:

    HF_HUB_OFFLINE=1 TRANSFORMERS_OFFLINE=1 ../.venv/bin/python tools/smoke_ws.py --port 8848

The instance must refuse a chat outside the allowlist (403) and select the
throwaway chat before anything is sent; otherwise the smoke stops. The voice
socket dials Fire's query shape: instance = conversation_id = the selected chat,
speech_pipeline = nemotron_pvad_candidate.

Turn 1: Kokoro-synthesised speech (24 kHz, resampled 2/3 to 16 kHz) streamed as
Fire media frames at real-time pace + 7 s of silence; asserts speech_start,
partial text, speech_end, text complete, the Orca user item, hermes text, Ogg
Opus media with generation >= 1, and output_end.
Turn 2: sends stop target=playback after the first media frame and asserts no
later media of that generation while the Orca turn still ends with success.
Turn 3: a typed turn over POST /api/turn, then Fire's POST /api/cancel
{endpoint, conversationId, turnId}; asserts {cancelled: true}, a server
stop target=playback frame and Orca's interrupted/cancellation.
"""

from __future__ import annotations

import argparse
import asyncio
import base64
import json
import sys
import time
from pathlib import Path

import httpx
import numpy as np
from scipy.signal import resample_poly
from websockets.asyncio.client import connect

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from fire_engine.orca_chat import OrcaChat, item_text  # noqa: E402

THROWAWAY = "opencode_e8b19957_606b_4cdb_9b15_d72fc6ae1fad"
PIPELINE = "nemotron_pvad_candidate"
NOT_ALLOWLISTED = "claude_00000000_0000_0000_0000_000000000000"
PROMPT_1 = "What is the capital of France? Answer in five words."
PROMPT_2 = "Give three short facts about the moon, each as its own sentence."
PROMPT_3 = "Without tools, count from one to sixty in words, comma separated."
FRAME = 512
RATE = 16_000


def synthesize(text: str) -> np.ndarray:
    from voice.speaker import render_speech

    audio = render_speech(text)  # Kokoro, 24 kHz float32
    assert audio is not None, "Kokoro produced no audio"
    return resample_poly(audio, 2, 3).astype(np.float32)


class Session:
    def __init__(self, ws) -> None:
        self.ws = ws
        self.frames: list[tuple[float, dict]] = []
        self.t0 = time.monotonic()
        self._reader = asyncio.create_task(self._read())

    async def _read(self) -> None:
        async for raw in self.ws:
            frame = json.loads(raw)
            self.frames.append((time.monotonic() - self.t0, frame))

    async def send(self, payload: dict) -> None:
        await self.ws.send(json.dumps(payload))

    def since(self, index: int) -> list[tuple[float, dict]]:
        return self.frames[index:]

    async def wait_for(self, predicate, *, start: int = 0, timeout: float = 60.0):
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            for t, frame in self.frames[start:]:
                if predicate(frame):
                    return t, frame
            await asyncio.sleep(0.02)
        raise AssertionError(f"timed out waiting for a frame (start={start})")

    async def stream(self, audio: np.ndarray, *, silence_s: float) -> None:
        padded = np.concatenate([audio, np.zeros(int(RATE * silence_s), dtype=np.float32)])
        next_at = time.monotonic()
        for start in range(0, len(padded), FRAME):
            chunk = padded[start:start + FRAME]
            if len(chunk) < FRAME:
                chunk = np.pad(chunk, (0, FRAME - len(chunk)))
            await self.send({"event": "media", "audio": base64.b64encode(chunk.astype(np.float32).tobytes()).decode()})
            next_at += FRAME / RATE
            await asyncio.sleep(max(0.0, next_at - time.monotonic()))


def events(frames, name):
    return [(t, f) for t, f in frames if f.get("event") == name]


async def orca_user_item(chat: OrcaChat, text_fragment: str, timeout: float = 15.0) -> dict:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        page = await chat.history(THROWAWAY, 20)
        for item in page.get("items") or []:
            body = item.get("body") or {}
            if body.get("kind") == "message" and body.get("role") == "user" and text_fragment.lower() in item_text(item).lower():
                return item
        await asyncio.sleep(0.2)
    raise AssertionError(f"no Orca user item containing {text_fragment!r}")


async def latest_turn(chat: OrcaChat, timeout: float = 90.0) -> dict:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        page = await chat.history(THROWAWAY, 1)
        turn = (page.get("latestTurn") or {}).get("turn") or {}
        if turn.get("completedAt") and not page.get("working"):
            return turn
        await asyncio.sleep(0.3)
    raise AssertionError("Orca turn did not finish")


async def run_turn(session: Session, audio: np.ndarray, label: str, *, stop_after_first_media: bool) -> dict:
    start = len(session.frames)
    sent_at = time.monotonic() - session.t0
    speech_end_audio_at = sent_at + len(audio) / RATE
    stopper = None
    stopped: dict = {}

    async def stop_on_first_media():
        t, media = await session.wait_for(lambda f: f.get("event") in ("media", "media_start"), start=start, timeout=120)
        stopped["generation"] = media.get("generation")
        stopped["at"] = time.monotonic() - session.t0
        await session.send({"event": "stop", "target": "playback", "source": "operator"})
        # Barrier: the receive loop handles frames in order, so everything after this
        # receipt was sent after the stop was processed.
        barrier_from = len(session.frames)
        await session.send({"event": "flush", "id": "smoke-stop-barrier"})
        await session.wait_for(
            lambda f: f.get("event") == "flush_complete" and f.get("id") == "smoke-stop-barrier",
            start=barrier_from, timeout=30,
        )
        stopped["index"] = next(
            i + 1 for i in range(barrier_from, len(session.frames))
            if session.frames[i][1].get("event") == "flush_complete"
        )

    if stop_after_first_media:
        stopper = asyncio.create_task(stop_on_first_media())
    await session.stream(audio, silence_s=7.0)
    t_end, _ = await session.wait_for(lambda f: f.get("event") == "output_end", start=start, timeout=120)
    if stopper is not None:
        await stopper
    await asyncio.sleep(1.0)  # catch any late media of the stopped generation
    frames = session.since(start)

    def first(name, pred=lambda f: True):
        hits = [(t, f) for t, f in frames if f.get("event") == name and pred(f)]
        assert hits, f"{label}: no {name} frame"
        return hits[0]

    t_start, _ = first("speech_start")
    t_partial, partial = first("text", lambda f: f.get("partial"))
    t_sp_end, _ = first("speech_end")
    t_complete, complete = first("text", lambda f: f.get("complete"))
    t_hermes, _ = first("hermes", lambda f: (f.get("data") or {}).get("type") == "text")
    t_media, media = first("media")
    _, done = first("hermes", lambda f: (f.get("data") or {}).get("type") == "done")
    assert media["mime"] == "audio/ogg; codecs=opus", media["mime"]
    assert isinstance(media.get("generation"), int) and media["generation"] >= 1, media.get("generation")
    assert base64.b64decode(media["audio"])[:4] == b"OggS", "media is not an Ogg stream"
    stt = [f["metrics"]["stt"]["latency"] for _, f in frames if f.get("event") == "metrics" and "stt" in f.get("metrics", {})]
    tts = [f["metrics"]["tts"]["latency"] for _, f in frames if f.get("event") == "metrics" and "tts" in f.get("metrics", {})]
    medias = [f for _, f in frames if f.get("event") in ("media", "media_start")]
    result = {
        "label": label,
        "partial": partial["text"],
        "complete": complete["text"],
        "speech_start_s": round(t_start - sent_at, 2),
        "speech_end_after_audio_end_s": round(t_sp_end - speech_end_audio_at, 2),
        "complete_after_speech_end_s": round(t_complete - t_sp_end, 2),
        "stt_latency_s": [round(x, 3) for x in stt],
        "first_hermes_text_after_complete_s": round(t_hermes - t_complete, 2),
        "first_audio_after_complete_s": round(t_media - t_complete, 2),
        "first_audio_after_speech_end_s": round(t_media - t_sp_end, 2),
        "tts_latency_s": [round(x, 3) for x in tts],
        "media_frames": len(medias),
        "generations": sorted({f.get("generation") for f in medias}),
        "done": done["data"],
        "output_end_after_complete_s": round(t_end - t_complete, 2),
    }
    if stop_after_first_media:
        gen = stopped["generation"]
        late = [f for _, f in session.frames[stopped["index"]:]
                if f.get("event") in ("media", "media_start", "media_end") and f.get("generation") == gen]
        from voice.speaker import SpeechPhraseStream

        reply = "".join(
            (f.get("data") or {}).get("delta", "") for _, f in frames
            if f.get("event") == "hermes" and (f.get("data") or {}).get("type") == "text"
        )
        stream = SpeechPhraseStream()
        phrases = stream.feed(reply) + stream.finish()
        result["reply"] = reply.strip()
        result["phrases_in_reply"] = len(phrases)
        result["phrases_not_spoken_after_stop"] = len(phrases) - len(medias)
        result["stopped_generation"] = gen
        result["media_of_stopped_generation_after_stop"] = len(late)
        assert not late, f"{label}: {len(late)} media frame(s) of generation {gen} after stop"
    return result


async def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--port", type=int, default=8848)
    args = parser.parse_args()
    base = f"http://127.0.0.1:{args.port}"
    origin = base

    async with httpx.AsyncClient(base_url=base, headers={"Origin": origin}, timeout=30) as http:
        health = (await http.get("/api/health")).json()
        assert health["orca"]["reachable"], health
        stacks = {s["id"]: s for s in health["stacks"]}
        assert stacks[PIPELINE]["available"], stacks
        refused = await http.post("/api/chats/select", json={"sessionId": NOT_ALLOWLISTED})
        assert refused.status_code == 403, f"not a test instance (no allowlist): {refused.status_code}"
        selected = await http.post("/api/chats/select", json={"sessionId": THROWAWAY})
        assert selected.status_code == 200, selected.text
        chats = (await http.get("/api/chats")).json()
        assert chats["selected"] == THROWAWAY, chats["selected"]  # asserted before any send
    print(f"selected {THROWAWAY}; 403 outside FIRE_ALLOWED_CHATS")

    print("synthesising prompts with Kokoro ...")
    audio_1 = synthesize(PROMPT_1)
    audio_2 = synthesize(PROMPT_2)
    chat = OrcaChat()

    uri = (f"ws://127.0.0.1:{args.port}/api/ws?instance={THROWAWAY}&conversation_id={THROWAWAY}"
           f"&speech_pipeline={PIPELINE}")
    endpoint = f"{base}/runtime-doors/{THROWAWAY}"
    async with connect(uri, origin=origin, subprotocols=["bearer", "local"], max_size=4 * 1024 * 1024) as ws:
        assert ws.subprotocol == "bearer", ws.subprotocol
        session = Session(ws)
        await session.send({"event": "dispatch", "mode": "auto"})
        await session.wait_for(lambda f: f.get("event") == "dispatch_state" and f.get("mode") == "auto")
        await session.send({"event": "start"})
        await session.wait_for(lambda f: f.get("event") == "voice_id")
        await session.send({"event": "credential", "token": "local"})
        await session.wait_for(lambda f: f.get("event") == "credential_rejected")

        r1 = await run_turn(session, audio_1, "turn 1", stop_after_first_media=False)
        item = await orca_user_item(chat, "capital of France")
        r1["orca_user_item"] = item_text(item)
        turn = await latest_turn(chat)
        r1["orca_turn"] = {"state": turn.get("state"), "outcome": turn.get("outcome")}
        print(json.dumps(r1, indent=1))

        r2 = await run_turn(session, audio_2, "turn 2", stop_after_first_media=True)
        item = await orca_user_item(chat, "facts about the moon")
        r2["orca_user_item"] = item_text(item)
        turn = await latest_turn(chat)
        r2["orca_turn"] = {"state": turn.get("state"), "outcome": turn.get("outcome")}
        assert turn.get("outcome") == "success", turn
        assert r2["generations"] and r2["generations"][0] > r1["generations"][-1], (r1["generations"], r2["generations"])
        print(json.dumps(r2, indent=1))

        # Turn 3 (acceptance 6): a typed turn over POST /api/turn, then POST /api/cancel.
        start = len(session.frames)
        async with httpx.AsyncClient(base_url=base, headers={"Origin": origin}, timeout=30) as http:
            typed = await http.post("/api/turn", json={"text": PROMPT_3})
            assert typed.status_code == 200 and typed.json().get("ok"), typed.text
            t_typed = time.monotonic()
            await session.wait_for(
                lambda f: f.get("event") == "hermes" and (f.get("data") or {}).get("type") == "text",
                start=start, timeout=60,
            )
            health = (await http.get("/api/health")).json()
            assert health["selected"] == THROWAWAY, health
            async with http.stream("GET", "/api/events") as events:
                turn_id = None
                async for line in events.aiter_lines():
                    if line.startswith("data: "):
                        frame = json.loads(line[6:])
                        if frame.get("event") == "chat_state":
                            turn_id = frame.get("turnItemId")
                            break
            cancel = await http.post(
                "/api/cancel", json={"endpoint": endpoint, "conversationId": THROWAWAY, "turnId": turn_id},
            )
            t_cancel = time.monotonic()
            assert cancel.status_code == 200, cancel.text
        await session.wait_for(lambda f: f.get("event") == "output_end", start=start, timeout=60)
        frames = session.since(start)
        turn = await latest_turn(chat)
        stop_frames = [f for _, f in frames if f.get("event") == "stop" and f.get("target") == "playback"]
        done = [f["data"] for _, f in frames if f.get("event") == "hermes" and (f.get("data") or {}).get("type") == "done"]
        r3 = {
            "label": "turn 3 (typed + POST /api/cancel)",
            "cancel_response": cancel.json(),
            "cancel_turn_id": turn_id,
            "cancel_after_typed_s": round(t_cancel - t_typed, 2),
            "server_stop_playback_frames": len(stop_frames),
            "done": done[-1] if done else None,
            "orca_turn": {"state": turn.get("state"), "outcome": turn.get("outcome")},
        }
        print(json.dumps(r3, indent=1))
        assert cancel.json().get("cancelled") is True, cancel.json()
        assert stop_frames, "no server stop target=playback frame after cancel"
        assert turn.get("state") == "interrupted" and turn.get("outcome") == "cancellation", turn
    print("SMOKE PASS: both voice turns + typed turn cancelled")
    return 0


if __name__ == "__main__":
    raise SystemExit(asyncio.run(main()))
