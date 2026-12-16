"""Offline installed-box regression gate. From engine/: ../.venv/bin/python tests/measure_voice_glitches.py before|after.

Set FIRE_FISH_VOICES and FIRE_KITTEN_PYTHON to use an existing reference/runtime.
Each pass starts its own loopback Fire app and uses its resources, live phrase splitter and real stack sessions.
"""
import argparse
import asyncio
import io
import json
import os
import sys
import tempfile
from time import monotonic
from pathlib import Path
from transformers.models.whisper.english_normalizer import EnglishTextNormalizer

import numpy as np
import soundfile as sf
import uvicorn
from scipy.signal import resample_poly
from math import gcd

ENGINE = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ENGINE))
ROOT = ENGINE.parent / ".gate/voice-glitches"
CORPUS = (
    "1. Open the folder.\n2. Choose the report.",
    "Here are the changes:\n1. Fonts\n2. Colors\n3. Spacing",
    "1.\nSave the file before closing it.",
    "1.",
    "-",
    "42",
    "- Build\n- Test\n- Ship",
    "• Save your work.\n• Close the window.",
    "* Keep the current date.\n* Use the new title.",
    "## Summary\nThe build is ready.",
    "**Both checks passed.**",
    "Use `status` to see the result.",
    "Open [the guide](https://example.org/docs/guide) for details.",
    "I saved the report in /tmp/reports/summary.txt.",
    "Open https://example.org/help/calendar for details.",
    "The guide moved to https://example.org/.",
    "Version 2.1.4 is ready.",
    "Wait... the file is here.",
    "Done ✅",
    "Yes.",
    "Done.",
    "All set. The second check passed.",
    "The report is ready. All set.",
    "1) Review the changes.\n2) Save a copy.",
    "### Files\n- `/work/logs/build.log`\n- `/work/logs/test.log`",
    "…",
    "The result is **ready** — open the dashboard.",
    "I checked the notes. ```text\ninternal sample\n``` The report is ready.",
    "First, open the menu. Then choose the last item.",
    "I checked the calendar and found an open hour on Wednesday afternoon when everyone can attend the review "
    "and there will still be enough time to read the notes together before we decide which changes to make "
    "and who will write down the next steps so the team can start work the following morning with a clear "
    "record of what we agreed and where the updated documents are stored.",
    "The only remaining step is to confirm the date.",
    "2. Keep the header\n3. Update the footer",
)


normalize = EnglishTextNormalizer({})


def words(text):
    return [token for token in normalize(text).split() if any(ch.isalnum() for ch in token)]


def edit_count(a, b):
    row = list(range(len(b) + 1))
    for i, x in enumerate(a, 1):
        nxt = [i]
        for j, y in enumerate(b, 1):
            nxt.append(min(nxt[-1] + 1, row[j] + 1, row[j - 1] + (x != y)))
        row = nxt
    return row[-1]


def longest(mask):
    bounds = np.flatnonzero(np.diff(np.r_[False, mask, False]))
    return max((end - start for start, end in zip(bounds[::2], bounds[1::2])), default=0) * .02


def stalls(audio):
    # Nonoverlapping 20 ms windows at 16 kHz. A tone must stay voiced with a stable dominant frequency.
    frames = audio[:len(audio)//320*320].reshape(-1, 320)
    if not len(frames):
        return 0., 0.
    rms = np.sqrt((frames**2).mean(axis=1))
    spectrum = abs(np.fft.rfft(frames * np.hanning(320), n=1024))**2
    peak = spectrum[:, 3:].argmax(axis=1) + 3
    indices = np.arange(len(peak))
    band = sum(spectrum[indices, (peak + d).clip(0, 512)] for d in range(-3, 4))
    tone = (rms > .007) & (band > .60 * spectrum.sum(axis=1)) & (abs(np.diff(peak, prepend=peak[0])) <= 1)
    return longest(rms < .004), longest(tone)


def dump(path, value):
    temp = path.with_suffix(".tmp")
    temp.write_text(json.dumps(value, ensure_ascii=False, indent=2) + "\n")
    temp.replace(path)


async def measure(args, state):
    from fire_engine import chatterbox, voice_engines
    from fire_engine.app import create_app
    from fire_engine.stacks import resolve_stack
    from fire_engine.speech_renders import PhraseRenders
    try:
        from fire_engine.speech_text import SpeechPhraseStream
    except ModuleNotFoundError as exc:
        if exc.name != "fire_engine.speech_text":
            raise
        from voice.speaker import SpeechPhraseStream
    from fire_engine.chat_speech import v1_ears

    target = ROOT / args.phase
    target.mkdir(parents=True, exist_ok=True)
    probe = Path(__file__).with_name("voice_glitch_worker.py")
    chatterbox.WORKER = voice_engines.TTS_WORKER = probe
    token_path = Path(state) / "tokens.jsonl"
    os.environ["VOICE_GLITCH_TOKENS"] = str(token_path)
    token_path.touch()
    reset_text = "The measurement is starting."
    os.environ["VOICE_GLITCH_RESET_TEXT"] = reset_text
    port = args.port or (8960 if args.phase == "before" else 8961)
    guard, app = create_app(port=port, warm=False)
    resources = app.state.resources
    server = uvicorn.Server(uvicorn.Config(guard, host="127.0.0.1", port=port, log_level="error"))
    serving = asyncio.create_task(server.serve())
    while not server.started:
        if serving.done():
            await serving
            raise RuntimeError("test engine did not start")
        await asyncio.sleep(.05)
    try:
        for box, engine in voice_engines.ENGINES.items():
            if args.box and box not in args.box:
                continue
            available, reason = engine.availability()
            if not available:
                if args.box:
                    raise RuntimeError(f"{box}: {reason}")
                print(f"{box}: {reason}", flush=True)
                continue
            ears = v1_ears("en")
            stack = resolve_stack(f"{ears}_pvad" if box == "kokoro" else f"{box}_{ears}_pvad")
            faults = []

            async def event(frame):
                if frame.get("event") == "pipeline_fault":
                    faults.append(frame["detail"])

            session = await stack.open_session(send_json=event, resources=resources)
            voice = app.state.chat_voices.default_voice() if box == "kokoro" else (
                chatterbox.default_voice() if box == "chatterbox" else engine.default_voice())
            folder = target / box
            folder.mkdir(exist_ok=True)
            print(box, voice, flush=True)
            async def discard(*_):
                return True

            if not await session.speak(reset_text, generation=1, send_media=discard,
                                       cancelled=lambda: False, voice_id=voice, language="en"):
                raise RuntimeError(f"{box} warm-up failed: {faults}")
            for number, source in enumerate(CORPUS, 1):
                result_path = folder / f"{number:02}.json"
                if args.resume and result_path.is_file():
                    saved = json.loads(result_path.read_text())
                    if saved["source"] != source or saved["voice"] != voice or "first_audio" not in saved:
                        raise ValueError(f"Cannot resume a different measurement at {result_path}")
                    continue
                if box == "kitten":
                    resources.phrase_renders = PhraseRenders()
                    if not await session.speak(reset_text, generation=1, send_media=discard,
                                               cancelled=lambda: False, voice_id=voice, language="en"):
                        raise RuntimeError(f"Kitten warm-up failed: {faults}")
                audio = []
                segments = []
                prepared = []

                class Capture(PhraseRenders):
                    async def render(self, voice, text, make):
                        prepared.append(text)
                        return await super().render(voice, text, make)

                resources.phrase_renders = Capture()
                stream = SpeechPhraseStream()
                async def released():
                    for offset in range(0, len(source), 7):
                        due = started + offset // 7 * .020
                        await asyncio.sleep(max(0., due - monotonic()))
                        for phrase in stream.feed(source[offset:offset + 7]):
                            yield phrase
                    for phrase in stream.finish():
                        yield phrase

                first_audio = None

                async def collect(data, mime, generation):
                    nonlocal first_audio
                    if first_audio is None:
                        first_audio = monotonic() - started
                    samples, rate = sf.read(io.BytesIO(data), dtype="float32")
                    common = gcd(rate, 16000)
                    audio.append(resample_poly(samples, 16000//common, rate//common))
                    return True

                faults.clear()
                started = monotonic()
                async for phrase in released():
                    with token_path.open() as token_log:
                        token_log.seek(0, 2)
                        prior = len(audio)
                        before = len(prepared)
                        await session.speak(phrase, generation=1, send_media=collect,
                                            cancelled=lambda:False, voice_id=voice, language="en")
                        tokens = [json.loads(line) for line in token_log]
                    if len(prepared) > before:
                        seconds = len(audio[-1])/16000 if len(audio) > prior else 0.
                        segments.append(dict(text=prepared[-1], seconds=seconds, tokens=tokens))
                joined = np.concatenate(audio) if audio else np.empty(0, dtype="float32")
                heard = await session.transcribe(joined, 16000, language="en") if len(joined) else ""
                expected = " ".join(prepared)
                count = words(expected)
                errors = edit_count(count, words(heard))
                silence, tone = stalls(joined)
                row = dict(id=number, source=source, voice=voice, box=box, segments=segments, heard=heard,
                           words=len(count), errors=errors, wer=errors/max(1,len(count)),
                           seconds=len(joined)/16000, chars=sum(map(len,prepared)), silence=silence, tone=tone,
                           first_audio=first_audio, faults=list(faults), wav=bool(len(joined)))
                if len(joined):
                    sf.write(result_path.with_suffix(".wav"), joined, 16000)
                else:
                    result_path.with_suffix(".wav").unlink(missing_ok=True)
                dump(result_path, row)
                print(f"{box} {number:02}: {errors}/{len(count)}, {row['seconds']:.2f}s", flush=True)
            await session.close()
    finally:
        server.should_exit = True
        await serving


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("phase", choices=["before","after"])
    parser.add_argument("--port", type=int, choices=range(8960, 8964))
    parser.add_argument("--box", action="append", choices=["kokoro", "chatterbox", "voxcpm2", "kitten", "fish"])
    parser.add_argument("--resume", action="store_true")
    args = parser.parse_args()
    with tempfile.TemporaryDirectory(prefix="voice-glitches-") as state:
        os.environ.update(FIRE_STATE=state, FIRE_DIR=state, HF_HUB_OFFLINE="1", TRANSFORMERS_OFFLINE="1",
                          FIRE_NO_OPEN="1", FIRE_BOXES_ADOPT="0",
                          FIRE_ALLOWED_CHATS="voice-glitch-measurement")
        asyncio.run(measure(args, state))
    if args.phase == "after" and not args.box:
        from voice_glitch_report import compare
        failures = compare()
        print("\n".join(failures) or "Installed-box comparison passed")
        sys.exit(bool(failures))
