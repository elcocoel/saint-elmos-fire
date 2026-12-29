"""Nemotron Unified ears on Windows (tools/desktop_speech.py): libparakeet.dll opens a WAV with narrow fopen, which
reads the path in the ANSI code page, so the UTF-8 temp path under a user folder with an accent never opened. For such
a path Fire now reads its own WAV (16-bit PCM, any rate and channels) and hands libparakeet's PCM entry the samples its
loader would have made; no path crosses into native code. An ASCII path still goes to the library's own loader, on
Windows as on Mac and Linux.

Runs on any machine: Windows is the class switch, the library is a recorder with the shipped C ABI's entries, and the
real worker loop (mlx_asr_worker.serve → Recognizer → Unified) carries the JSON requests."""

from __future__ import annotations

import ctypes
import io
import json
import os
import shutil
from pathlib import Path

import numpy as np
import pytest
import soundfile as sf

TOOLS = Path(__file__).resolve().parents[1] / "tools"
CHECK_WAV = Path(__file__).resolve().parents[1] / "fire_engine" / "boxes" / "samples" / "check.wav"
FOLDER = "Fire João 李 🔥/çà et là"
UNHEARD = {"error": "Nemotron Unified could not transcribe the segment"}


class Entry:
    def __init__(self, body):
        self.body, self.calls = body, []
        self.argtypes = self.restype = None

    def __call__(self, *args):
        self.calls.append(args)
        return self.body(*args)


class FakeParakeet:
    """parakeet_capi.h's load / free / free_string / transcribe_path_lang / transcribe_pcm_lang, recorded. The PCM
    entry copies the samples out during the call, as the shipped one does (std::vector(samples, samples + n))."""

    def __init__(self, fail=False):
        self.strings, self.received, self.freed = {}, [], []

        def result():
            if fail:
                return None
            buffer = ctypes.create_string_buffer("olá mundo".encode())
            self.strings[ctypes.addressof(buffer)] = buffer
            return ctypes.addressof(buffer)

        def pcm(context, samples, n, rate, decoder, lang):
            copied = np.ctypeslib.as_array(samples, shape=(n,)).copy() if n else np.zeros(0, np.float32)
            self.received.append({"context": context, "samples": copied, "rate": rate, "decoder": decoder, "lang": lang})
            return result()

        self.parakeet_capi_load = Entry(lambda path: 0xC0FFEE)
        self.parakeet_capi_free = Entry(lambda context: None)
        self.parakeet_capi_free_string = Entry(lambda pointer: self.freed.append(pointer))
        self.parakeet_capi_transcribe_path_lang = Entry(lambda context, path, decoder, lang: result())
        self.parakeet_capi_transcribe_pcm_lang = Entry(pcm)
        self.parakeet_capi_set_concurrency = Entry(lambda context, helpers, threads: helpers)


@pytest.fixture
def speech(monkeypatch, tmp_path):
    monkeypatch.syspath_prepend(str(TOOLS))
    import desktop_speech

    model = tmp_path / "snapshot"
    model.mkdir()
    (model / "nemotron-labs-unified-asr-0.6b-q8_0.gguf").write_bytes(b"GGUF")
    monkeypatch.setattr(desktop_speech, "snapshot", lambda box: model)
    monkeypatch.setattr(desktop_speech.atexit, "register", lambda *args: None)
    machine(monkeypatch, desktop_speech, 4, 8)
    return desktop_speech


def install(monkeypatch, speech, windows, **fake):
    lib = FakeParakeet(**fake)
    monkeypatch.setattr(speech.ctypes, "CDLL", lambda path: lib)
    monkeypatch.setattr(speech.Unified, "windows", windows)
    return lib


def worker(speech, *requests):
    """The worker as Fire starts it (asr_worker_unified.py off the Mac): ready, then one reply per request line."""
    from mlx_asr_worker import serve

    out = io.StringIO()
    stdin = io.StringIO("".join(json.dumps(r, ensure_ascii=False) + "\n" for r in requests))
    assert serve("unified", loader=speech.Recognizer, stdin=stdin, stdout=out) == 0
    lines = [json.loads(line) for line in out.getvalue().splitlines()]
    assert lines[0] == {"event": "ready", "model": "unified"}
    return lines[1:]


def loader_mix(path):
    """What the pinned loader (audio_io.cpp decode_pcm_16k_mono) makes of a 16-bit WAV before resampling: each value
    over 32768 as float, summed in double in channel order, divided by the channel count, then float."""
    pcm = sf.read(str(path), dtype="int16", always_2d=True)[0].astype(np.float32) * np.float32(1 / 32768)
    acc = np.zeros(len(pcm))
    for channel in range(pcm.shape[1]):
        acc += pcm[:, channel]
    return (acc / pcm.shape[1]).astype(np.float32)


def test_a_unicode_path_hands_over_the_samples_never_the_path(monkeypatch, tmp_path, speech):
    lib = install(monkeypatch, speech, windows=True)
    folder = tmp_path / FOLDER
    folder.mkdir(parents=True)
    check = folder / "check.wav"  # the first-run ears check's clip: 16 kHz mono PCM_16
    shutil.copyfile(CHECK_WAV, check)
    segment = folder / "segment one.wav"  # a live segment as the sibling client writes it: sf.write of floats
    sf.write(segment, np.random.default_rng(3).uniform(-1, 1, (44100 // 3, 2)), 44100)
    assert sf.info(str(check)).subtype == sf.info(str(segment)).subtype == "PCM_16"

    replies = worker(speech, {"id": "check", "audio_path": str(check), "language": "en"},
                     {"id": "live", "audio_path": str(segment), "language": "pt"},
                     {"id": "auto", "audio_path": str(segment)})

    assert replies == [{"id": i, "text": "olá mundo"} for i in ("check", "live", "auto")]
    assert lib.parakeet_capi_transcribe_path_lang.calls == []
    first, live, auto = lib.received
    assert np.array_equal(first["samples"], loader_mix(check)) and first["rate"] == 16000 and first["lang"] == b"en"
    assert np.array_equal(live["samples"], loader_mix(segment)) and live["rate"] == 44100 and live["lang"] == b"pt"
    assert auto["lang"] == b"auto"
    assert all(c["decoder"] == 0 and c["context"] == 0xC0FFEE and c["samples"].dtype == np.float32
               for c in lib.received)
    for args in lib.parakeet_capi_transcribe_pcm_lang.calls:  # no argument carries the path, in any encoding
        assert not any(isinstance(a, (bytes, str)) and "çà" in os.fsdecode(a) for a in args)
    assert sorted(lib.freed) == sorted(lib.strings)


def test_three_channels_are_averaged_as_the_loader_does(monkeypatch, tmp_path, speech):
    lib = install(monkeypatch, speech, windows=True)
    (tmp_path / FOLDER).mkdir(parents=True)
    segment = tmp_path / FOLDER / "three.wav"
    sf.write(segment, np.random.default_rng(5).uniform(-1, 1, (4800, 3)), 48000)

    worker(speech, {"id": "c", "audio_path": str(segment)})
    (call,) = lib.received
    assert np.array_equal(call["samples"], loader_mix(segment)) and call["rate"] == 48000


def test_an_ascii_path_keeps_the_librarys_own_loader(monkeypatch, tmp_path, speech):
    # Unsigned 8-bit: a WAV the native loader reads (and scales its own way), and Fire never writes.
    lib = install(monkeypatch, speech, windows=True)
    audio = tmp_path / "segment.wav"
    sf.write(audio, np.zeros(1600), 16000, subtype="PCM_U8")
    assert str(audio).isascii()

    assert worker(speech, {"id": "a", "audio_path": str(audio), "language": "de"}) == [{"id": "a", "text": "olá mundo"}]
    assert lib.received == []
    assert lib.parakeet_capi_transcribe_path_lang.calls == [(0xC0FFEE, os.fsencode(audio), 0, b"de")]


@pytest.mark.parametrize("content", [b"", b"RIFF\x00\x00\x00\x00WAVEfmt ", b"plain text, not audio\n" * 20, None,
                                     "unsigned 8-bit", "float"])
def test_on_a_unicode_path_anything_but_fires_wav_is_the_old_error(monkeypatch, tmp_path, speech, content):
    lib = install(monkeypatch, speech, windows=True)
    audio = tmp_path / FOLDER / "broken.wav"
    audio.parent.mkdir(parents=True)
    if isinstance(content, bytes):
        audio.write_bytes(content)
    elif content:
        sf.write(audio, np.zeros(1600), 16000, subtype={"unsigned 8-bit": "PCM_U8", "float": "FLOAT"}[content])

    assert worker(speech, {"id": "b", "audio_path": str(audio)}) == [{"id": "b", **UNHEARD}]
    assert lib.received == [] and lib.parakeet_capi_transcribe_path_lang.calls == []


def test_too_many_frames_is_refused_before_they_are_read(monkeypatch, tmp_path, speech):
    lib = install(monkeypatch, speech, windows=True)
    audio = tmp_path / FOLDER / "long.wav"
    audio.parent.mkdir(parents=True)
    sf.write(audio, np.zeros(1600), 16000)
    monkeypatch.setattr(sf.SoundFile, "frames", property(lambda self: 2**31))
    monkeypatch.setattr(sf.SoundFile, "read", lambda *a, **k: pytest.fail("read before the frame-count check"))

    assert worker(speech, {"id": "l", "audio_path": str(audio)}) == [{"id": "l", **UNHEARD}]
    assert lib.received == []


def test_zero_frames_reach_the_library_as_the_loader_would(monkeypatch, tmp_path, speech):
    lib = install(monkeypatch, speech, windows=True)
    audio = tmp_path / FOLDER / "empty.wav"
    audio.parent.mkdir(parents=True)
    sf.write(audio, np.zeros((0, 1), np.float32), 16000)

    worker(speech, {"id": "z", "audio_path": str(audio)})
    (call,) = lib.received
    assert call["samples"].size == 0 and call["rate"] == 16000
    assert lib.parakeet_capi_transcribe_pcm_lang.calls[0][1]  # a real (non-NULL) buffer, as dr_wav's malloc(0)


def test_a_failed_transcription_keeps_its_message(monkeypatch, tmp_path, speech):
    install(monkeypatch, speech, windows=True, fail=True)
    audio = tmp_path / FOLDER / "segment.wav"
    audio.parent.mkdir(parents=True)
    sf.write(audio, np.zeros(1600), 16000)

    assert worker(speech, {"id": "f", "audio_path": str(audio)}) == [{"id": "f", **UNHEARD}]


def test_linux_and_mac_keep_the_path_entry_even_for_a_unicode_path(monkeypatch, tmp_path, speech):
    lib = install(monkeypatch, speech, windows=False)
    audio = tmp_path / FOLDER / "segment.wav"
    audio.parent.mkdir(parents=True)
    sf.write(audio, np.zeros(1600), 16000)

    assert worker(speech, {"id": "p", "audio_path": str(audio), "language": "en"}) == [{"id": "p", "text": "olá mundo"}]
    assert lib.received == []
    assert lib.parakeet_capi_transcribe_path_lang.calls == [(0xC0FFEE, os.fsencode(audio), 0, b"en")]
    assert lib.parakeet_capi_transcribe_pcm_lang.argtypes is None  # never even declared off Windows


def test_the_pcm_abi_declared_on_windows_is_the_exported_one(monkeypatch, speech):
    lib = install(monkeypatch, speech, windows=True)
    speech.Unified("model.gguf", speech.given("unified"))
    # char* parakeet_capi_transcribe_pcm_lang(parakeet_ctx*, const float*, int, int, int, const char*)
    assert lib.parakeet_capi_transcribe_pcm_lang.argtypes == [
        ctypes.c_void_p, ctypes.POINTER(ctypes.c_float), ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_char_p]
    assert lib.parakeet_capi_transcribe_pcm_lang.restype is ctypes.c_void_p
    assert lib.parakeet_capi_transcribe_path_lang.argtypes == [ctypes.c_void_p, ctypes.c_char_p, ctypes.c_int,
                                                               ctypes.c_char_p]


def test_only_windows_switches(speech):
    from fire_engine.desktop_platform import ansi_native_paths
    assert speech.Unified.windows is ansi_native_paths()  # the platform layer's answer (Windows' narrow fopen)


def machine(monkeypatch, speech, cores, processors):
    from fire_engine import this_machine
    made = this_machine.Machine("linux", "x64", None, None, (), processors or 1, tuple(this_machine.Core((n,)) for n in range(cores or 0)))
    monkeypatch.setattr(this_machine, "this", lambda: made)


@pytest.mark.parametrize("cores, processors, threads", [
    (1, 1, 1), (1, 2, 1), (2, 2, 1),
    (2, 4, 2),  # most small laptops
    (4, 4, 3), (None, 4, 2), (None, None, 1)])
def test_a_small_machine_keeps_a_processor_for_everything_else(monkeypatch, tmp_path, speech, cores, processors, threads):
    """The library's threads spin while they wait: on two cores nothing else ran, and the check never ended."""
    machine(monkeypatch, speech, cores, processors)
    lib = install(monkeypatch, speech, windows=False)
    worker(speech)
    assert lib.parakeet_capi_set_concurrency.calls == [(0xC0FFEE, 2, threads)]


@pytest.mark.parametrize("cores, processors, threads", [(4, 8, 4), (6, 12, 6), (8, 8, 7), (12, 24, 8), (None, 16, 8)])
def test_a_larger_machine_listens_on_its_cores_up_to_eight(monkeypatch, tmp_path, speech, cores, processors, threads):
    """Always told: told nothing, the library works on eight, also on four cores."""
    machine(monkeypatch, speech, cores, processors)
    lib = install(monkeypatch, speech, windows=False)
    worker(speech)
    assert lib.parakeet_capi_set_concurrency.calls == [(0xC0FFEE, 2, threads)]


def test_a_new_model_of_an_engine_fire_has_needs_only_its_entry(monkeypatch, tmp_path, speech):
    """An entry, and the folder of its files: no code. The rules give it its settings like any other part's."""
    import sys
    from types import SimpleNamespace

    from fire_engine import speech_rules
    made = []
    monkeypatch.setitem(sys.modules, "faster_whisper", SimpleNamespace(WhisperModel=lambda folder, **options: made.append((folder, options))))
    with pytest.raises(KeyError):
        speech.Recognizer("murmur", tmp_path)
    entry = {**speech_rules.parts()["whisper"], "most": 2, "keeps": None}
    parts = {**speech_rules.parts(), "murmur": entry}
    monkeypatch.setattr(speech_rules, "parts", lambda: parts)
    speech.Recognizer("murmur", tmp_path)
    assert made == [(str(tmp_path), {"compute_type": "int8", "local_files_only": True, "device": "cpu", "cpu_threads": 2})]
