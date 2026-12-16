"""What the voice package does with audio, in exact numbers: the onset, the cut, the end of a turn, pauses, the speaker
gate and the buffer. The description these judge is VOICE-BEHAVIOUR.md, whose section numbers the headings name.

Every number is counted in 32 ms chunks from 1, the first chunk heard. The stand-in models (voice_behaviour_support.py)
answer the probability written in the audio, so the smoothing, the thresholds, the order of things and the timings are
the code's own, on any machine. test_voice_behaviour_models.py does the same with the shipped models.
"""

from __future__ import annotations

import logging
from dataclasses import dataclass

import numpy as np
import pytest

from voice_behaviour_support import (
    CHUNK,
    RATE,
    SILENCE,
    SPEECH,
    Tape,
    chunk,
    logger_name,
    sample_audio,
    span,
    tags,
    voice,
    write_models,
    write_pvad,
    write_silero,
    write_smart_turn,
)

START, CUT, END = ["speech_start"], ["transcribe"], ["speech_end", "respond"]


@pytest.fixture
def make(tmp_path, monkeypatch):
    """A listening detector on stand-in models. ``smart_turn``: its constant confidence; ``turn_model=False``: none."""
    made = []

    def build(*, smart_turn=0.95, turn_model=True, **options):
        folder = write_models(tmp_path / f"models-{len(made)}", smart_turn=smart_turn, turn_model=turn_model)
        monkeypatch.setenv("FIRE_MODELS", str(folder))
        detector = voice("pipeline").SpeechDetector(**options)
        detector.start_listening()
        made.append(detector)
        return detector

    return build


def errors(caplog) -> list:
    return [r for r in caplog.records if r.levelno >= logging.ERROR]


def intake(**changes) -> dict:
    """The base settings with ``section__key=value`` changed."""
    settings = voice("config").resolve_intake("base")
    for name, value in changes.items():
        section, key = name.split("__")
        settings[section][key] = value
    return settings


# ── 3. the settings ─────────────────────────────────────────────────────────────────────────────────────────────────


def test_the_settings_every_profile_resolves_to():
    expected = {
        "capture": {"sample_rate": 16000, "channels": 1, "echo_cancellation": True, "noise_suppression": True,
                    "auto_gain": True, "echo_gate": {"corr_min": 0.30, "ref_rms_min": 0.01, "mic_rms_max": 0.05}},
        "vad": {"alpha": 0.1, "start": 0.3, "speaking": 0.5, "stop": 0.3, "quiet": 0.05},
        "segment": {"chunk_size": 512, "pre_roll_chunks": 12, "min_segment_s": 0.3},
        "eou": {"model": "models/smart_turn_v3.onnx", "confidence": 0.9, "min_s": 4, "optimal_s": 8,
                "fallback_quiet_s": 6, "semantic_max_wait_chunks": 15},
        "stt": {"model": "mlx-community/parakeet-tdt-0.6b-v3"},
        "polish": {"enabled": True},
    }
    config = voice("config")
    assert config.VALID_INTAKE_PROFILES == ("base", "one_to_one", "boardroom")
    for profile in (*config.VALID_INTAKE_PROFILES, "no such profile"):
        assert config.resolve_intake(profile) == expected


def test_the_module_level_settings():
    config = voice("config")
    assert {name: getattr(config, name) for name in (
        "SAMPLE_RATE", "CHANNELS", "CHUNK_SIZE", "VAD_ALPHA", "VAD_START_THRESHOLD", "VAD_SPEAKING_THRESHOLD",
        "VAD_STOP_THRESHOLD", "VAD_QUIET_THRESHOLD", "VAD_STATE_SHAPE", "VAD_CONTEXT_SIZE", "SILERO_VAD_MODEL",
        "PVAD_MODEL_DIR", "PVAD_EVIDENCE_WINDOW_FRAMES", "PVAD_REQUIRED_EVIDENCE_RATIO", "PVAD_MIN_SILENCE_FRAMES",
        "EOU_MODEL", "EOU_MIN_SAMPLES", "EOU_OPTIMAL_SAMPLES", "EOU_CONFIDENCE_THRESHOLD", "SAFETY_CHUNKS_BEFORE",
        "MIN_SEGMENT_DURATION", "SEMANTIC_MAX_WAIT_CHUNKS", "TTS_MODEL", "TTS_VOICE", "TTS_SPEED", "TTS_SAMPLE_RATE",
    )} == {
        "SAMPLE_RATE": 16000, "CHANNELS": 1, "CHUNK_SIZE": 512, "VAD_ALPHA": 0.1, "VAD_START_THRESHOLD": 0.3,
        "VAD_SPEAKING_THRESHOLD": 0.5, "VAD_STOP_THRESHOLD": 0.3, "VAD_QUIET_THRESHOLD": 0.05,
        "VAD_STATE_SHAPE": (2, 1, 128), "VAD_CONTEXT_SIZE": 64, "SILERO_VAD_MODEL": "models/silero_vad.onnx",
        "PVAD_MODEL_DIR": "models/pvad", "PVAD_EVIDENCE_WINDOW_FRAMES": 30, "PVAD_REQUIRED_EVIDENCE_RATIO": 0.70,
        "PVAD_MIN_SILENCE_FRAMES": 20, "EOU_MODEL": "models/smart_turn_v3.onnx", "EOU_MIN_SAMPLES": 64000,
        "EOU_OPTIMAL_SAMPLES": 128000, "EOU_CONFIDENCE_THRESHOLD": 0.9, "SAFETY_CHUNKS_BEFORE": 12,
        "MIN_SEGMENT_DURATION": 0.3, "SEMANTIC_MAX_WAIT_CHUNKS": 15, "TTS_MODEL": "mlx-community/Kokoro-82M-bf16",
        "TTS_VOICE": "af_heart", "TTS_SPEED": 1.0, "TTS_SAMPLE_RATE": 24000,
    }


def test_a_caller_cannot_change_the_settings_of_the_next():
    first = voice("config").resolve_intake("base")
    first["vad"]["start"] = 0.99
    first["capture"]["echo_gate"]["corr_min"] = 0.99
    second = voice("config").resolve_intake("base")
    assert second["vad"]["start"] == 0.3 and second["capture"]["echo_gate"]["corr_min"] == 0.30


def test_a_detector_keeps_its_own_copy_of_the_settings_it_was_given(make):
    given = intake()
    detector = make(turn_model=False, intake=given)
    given["vad"]["start"] = given["vad"]["speaking"] = 5.0  # unreachable: had it been shared, nothing would be heard
    assert Tape(detector).play(SPEECH, 10).events == [(4, START)]


# ── 4. the generic voice activity probability ───────────────────────────────────────────────────────────────────────


def test_the_probability_is_smoothed(tmp_path):
    vad = voice("vad").SileroVAD(str(write_silero(tmp_path / "silero.onnx")))
    heard = [vad.process_chunk(chunk(p)) for p in (1.0, 1.0, 1.0, 1.0, 0.0, 0.5)]
    assert heard == pytest.approx([0.1, 0.19, 0.271, 0.3439, 0.30951, 0.328559], abs=1e-12)
    assert vad.smoothed_prob == heard[-1]
    assert isinstance(heard[-1], float)


def test_the_smoothing_is_the_one_given(tmp_path):
    vad = voice("vad").SileroVAD(str(write_silero(tmp_path / "silero.onnx")), alpha=0.25)
    assert [vad.process_chunk(chunk(p)) for p in (1.0, 0.0)] == [0.25, 0.1875]


def test_each_chunk_carries_the_last_64_samples_of_the_one_before(tmp_path):
    vad = voice("vad").SileroVAD(str(write_silero(tmp_path / "silero.onnx", says="context")), alpha=1.0)
    ramp = np.arange(3 * CHUNK, dtype=np.float32) / 2048
    heard = [vad.process_chunk(ramp[i * CHUNK:(i + 1) * CHUNK]) for i in range(3)]
    assert heard == [0.0, (CHUNK - 64) / 2048, (2 * CHUNK - 64) / 2048]  # zeros before the first chunk


def test_the_model_s_state_goes_round_and_a_reset_clears_everything(tmp_path):
    vad = voice("vad").SileroVAD(str(write_silero(tmp_path / "silero.onnx", says="state")), alpha=1.0)
    for _ in range(2):
        assert [vad.process_chunk(chunk(0.0)) for _ in range(3)] == pytest.approx([0.01, 0.02, 0.03], abs=1e-7)
        vad.reset()
        assert vad.smoothed_prob == 0.0
    other = voice("vad").SileroVAD(str(tmp_path / "silero.onnx"), alpha=1.0)  # the model is shared, its state is not
    vad.process_chunk(chunk(0.0))
    assert other.process_chunk(chunk(0.0)) == pytest.approx(0.01, abs=1e-7)


def test_a_reset_clears_the_carried_samples_too(tmp_path):
    vad = voice("vad").SileroVAD(str(write_silero(tmp_path / "silero.onnx", says="context")), alpha=1.0)
    loud = np.full(CHUNK, 0.5, dtype=np.float32)
    vad.process_chunk(loud)
    vad.reset()
    assert vad.process_chunk(loud) == 0.0


def test_a_model_file_is_loaded_once_per_path(tmp_path):
    SileroVAD = voice("vad").SileroVAD
    path = write_silero(tmp_path / "silero.onnx")
    SileroVAD(str(path))
    write_silero(path, says="state")  # another model in its place: a second load would answer 0.01
    assert SileroVAD(str(path), alpha=1.0).process_chunk(chunk(0.5)) == 0.5


def test_a_missing_voice_activity_model_is_an_error(tmp_path, monkeypatch):
    monkeypatch.setenv("FIRE_MODELS", str(tmp_path))
    vad = voice("vad")
    with pytest.raises(FileNotFoundError, match="model not found"):
        vad.SileroVAD()
    with pytest.raises(FileNotFoundError, match="model not found"):
        vad.PersonalizedVAD()


# ── 5. the personalised one ─────────────────────────────────────────────────────────────────────────────────────────


@pytest.fixture
def pvad(tmp_path):
    return voice("vad").PersonalizedVAD(model_dir=str(write_pvad(tmp_path / "pvad")))


def play_pvad(gate, speaker: float, count: int) -> list[bool]:
    return [gate.process_chunk(chunk(0.0, speaker=speaker)) for _ in range(count)]


def test_the_speaker_is_admitted_once_the_window_is_full_and_21_of_30_frames_agree(pvad):
    # 3 frames a chunk. From nothing: the window fills at frame 30, chunk 10.
    assert play_pvad(pvad, 1.0, 11) == [False] * 9 + [True] * 2


def test_after_silence_the_speaker_needs_21_frames_over_the_bar(pvad):
    # Frame 1 smooths to 0.8 (under 0.90), frames 2..22 are the 21: frame 22 is in chunk 8.
    play_pvad(pvad, 0.0, 10)
    assert play_pvad(pvad, 1.0, 9) == [False] * 7 + [True] * 2


def test_the_speaker_is_released_after_20_quiet_frames(pvad):
    play_pvad(pvad, 1.0, 12)
    assert play_pvad(pvad, 0.0, 8) == [True] * 6 + [False] * 2  # frame 20 is in chunk 7
    assert pvad.telemetry()["last_transition"] == "released"


def test_a_shorter_gap_does_not_release_the_speaker(pvad):
    play_pvad(pvad, 1.0, 12)
    assert all(play_pvad(pvad, 0.0, 6) + play_pvad(pvad, 1.0, 1) + play_pvad(pvad, 0.0, 6))


@pytest.mark.parametrize("said,above", [(0.89, False), (0.91, True)])
def test_the_bar_is_090(pvad, said, above):
    play_pvad(pvad, said, 20)
    assert pvad.telemetry()["above_threshold"] is above
    assert pvad.telemetry()["accepted"] is above


def test_the_frame_smoothing(pvad):
    pvad.process_chunk(chunk(0.0, speaker=1.0))
    assert pvad.probability == pytest.approx(0.992, abs=1e-9)  # 0.8, 0.96, 0.992
    pvad.process_chunk(chunk(0.0, speaker=0.0))
    assert pvad.probability == pytest.approx(0.992 * 0.2**3, abs=1e-9)


def test_the_last_32_samples_of_a_chunk_never_reach_it(pvad):
    tail = np.zeros(CHUNK, dtype=np.float32)
    tail[480:] = 1.0
    for _ in range(12):
        assert pvad.process_chunk(tail) is False
    assert pvad.telemetry()["evidence_frames_observed"] == 30 and pvad.probability == 0.0


def test_its_readings_and_its_reset(pvad):
    play_pvad(pvad, 1.0, 12)
    assert pvad.telemetry() == {
        "active": True, "raw_probability": 1.0, "smoothed_probability": pytest.approx(1.0), "threshold": 0.9,
        "above_threshold": True, "threshold_transition": "entered", "speech_frames": 35, "required_speech_frames": 21,
        "peak_speech_frames": 35, "evidence_window_frames": 30, "evidence_frames_observed": 30, "evidence_ratio": 1.0,
        "required_evidence_ratio": 0.7, "silence_frames": 0, "accepted": True, "last_transition": "accepted",
    }
    pvad.reset()
    assert pvad.telemetry() == {
        "active": True, "raw_probability": 0.0, "smoothed_probability": 0.0, "threshold": 0.9,
        "above_threshold": False, "threshold_transition": "reset", "speech_frames": 0, "required_speech_frames": 21,
        "peak_speech_frames": 0, "evidence_window_frames": 30, "evidence_frames_observed": 0, "evidence_ratio": 0.0,
        "required_evidence_ratio": 0.7, "silence_frames": 0, "accepted": False, "last_transition": "reset",
    }
    assert play_pvad(pvad, 1.0, 10) == [False] * 9 + [True]  # the window has to fill again


# ── 6. the end-of-utterance model ───────────────────────────────────────────────────────────────────────────────────


def turn_model(path, answers, **options):
    return voice("vad").EndOfUtteranceDetector(str(write_smart_turn(path, answers)), **options)


def test_it_answers_only_with_four_seconds_heard(tmp_path):
    eou = turn_model(tmp_path / "turn.onnx", 0.95)
    assert eou.available is True
    eou.add_audio(np.zeros(63_999, dtype=np.float32))
    assert eou.has_enough_audio() is False
    assert eou.detect() == {"ended": False, "confidence": 0.0}
    eou.add_audio(np.zeros(1, dtype=np.float32))
    assert eou.has_enough_audio() is True
    assert eou.detect() == {"ended": True, "confidence": pytest.approx(0.95)}


def test_it_keeps_the_last_eight_seconds(tmp_path):
    eou = turn_model(tmp_path / "turn.onnx", 0.95)
    eou.add_audio(np.arange(100_000, dtype=np.float32))
    eou.add_audio(np.arange(100_000, 150_000, dtype=np.float32))
    assert len(eou.audio_buffer) == 128_000
    assert (eou.audio_buffer[0], eou.audio_buffer[-1]) == (22_000, 149_999)
    eou.reset()
    assert len(eou.audio_buffer) == 0 and eou.has_enough_audio() is False


def test_the_confidence_must_be_over_the_bar_not_on_it(tmp_path):
    on = turn_model(tmp_path / "on.onnx", 0.75, confidence=0.75, min_samples=512)
    over = turn_model(tmp_path / "over.onnx", 0.875, confidence=0.75, min_samples=512)
    for eou in (on, over):
        eou.add_audio(np.zeros(512, dtype=np.float32))
    assert on.detect() == {"ended": False, "confidence": 0.75}
    assert over.detect() == {"ended": True, "confidence": 0.875}


@pytest.mark.parametrize("seconds", [4, 6.5, 8, 11])
def test_what_the_model_is_given(tmp_path, seconds):
    """Whisper's log-mel features of the last eight seconds, normalised, short audio padded at its end."""
    from transformers import WhisperFeatureExtractor

    eou = turn_model(tmp_path / "features.onnx", None)  # it answers the mean of its features
    audio = np.random.default_rng(7).normal(0, 0.1, int(seconds * RATE)).astype(np.float32)
    audio *= np.linspace(0, 1, len(audio), dtype=np.float32)
    for at in range(0, len(audio), CHUNK):
        eou.add_audio(audio[at:at + CHUNK])
    features = WhisperFeatureExtractor(chunk_length=8)(
        audio[-128_000:], sampling_rate=RATE, return_tensors="np", padding="max_length", max_length=128_000,
        truncation=True, do_normalize=True).input_features
    assert features.shape == (1, 80, 800)
    assert eou.detect()["confidence"] == pytest.approx(float(features.mean()), abs=1e-5)


def test_a_missing_model_turns_it_off(tmp_path):
    eou = voice("vad").EndOfUtteranceDetector(str(tmp_path / "nothing.onnx"))
    assert eou.available is False
    eou.add_audio(np.zeros(80_000, dtype=np.float32))
    assert eou.detect() == {"ended": False, "confidence": 0.0}


def test_a_model_that_breaks_is_no_answer_and_is_logged(tmp_path, caplog):
    write_silero(tmp_path / "wrong.onnx")  # a model with other inputs
    eou = voice("vad").EndOfUtteranceDetector(str(tmp_path / "wrong.onnx"))
    eou.add_audio(np.zeros(64_000, dtype=np.float32))
    with caplog.at_level(logging.ERROR, logger=logger_name("vad")):
        assert eou.detect() == {"ended": False, "confidence": 0.0}
    assert len(errors(caplog)) == 1


# ── 7. the buffer ───────────────────────────────────────────────────────────────────────────────────────────────────


def test_the_buffer_keeps_the_pre_roll_and_hands_out_a_segment_once():
    State = voice("vad").SpeechState
    buffer = voice("audio_buffer").AudioBuffer()
    assert buffer.get_segment() is None
    for n in span(1, 20):
        buffer.add_chunk(chunk(0, n), State.QUIET)
    assert buffer.get_segment() is None  # nothing was said
    buffer.add_chunk(chunk(0, 21), State.STARTING)
    buffer.add_chunk(chunk(0, 22), State.STARTING)
    buffer.add_chunk(chunk(0, 23), State.SPEAKING)
    buffer.add_chunk(chunk(0, 24), State.STOPPING)
    assert buffer.is_capturing is True
    assert tags(buffer.get_segment()) == span(9, 24)  # the last 12 quiet chunks, then everything
    assert buffer.is_capturing is False and buffer.get_segment() is None


@pytest.mark.parametrize("pre_roll", [0, 1, 4])
def test_the_pre_roll_is_the_one_given(pre_roll):
    State = voice("vad").SpeechState
    buffer = voice("audio_buffer").AudioBuffer(pre_roll_chunks=pre_roll)
    for n in span(1, 6):
        buffer.add_chunk(chunk(0, n), State.QUIET)
    buffer.add_chunk(chunk(0, 7), State.STARTING)
    assert tags(buffer.get_segment()) == span(7 - pre_roll, 7)


def test_the_chunks_of_an_onset_are_pre_roll_for_the_next():
    State = voice("vad").SpeechState
    buffer = voice("audio_buffer").AudioBuffer(pre_roll_chunks=3)
    for n in span(1, 2):
        buffer.add_chunk(chunk(0, n), State.QUIET)
    for n in span(3, 4):
        buffer.add_chunk(chunk(0, n), State.STARTING)
    buffer.add_chunk(chunk(0, 5), State.SPEAKING)  # speech itself is not
    buffer.get_segment()
    buffer.add_chunk(chunk(0, 6), State.STARTING)
    assert tags(buffer.get_segment()) == [2, 3, 4, 6]


def test_the_buffer_copies_what_it_is_given():
    State = voice("vad").SpeechState
    buffer = voice("audio_buffer").AudioBuffer()
    heard = np.zeros(CHUNK, dtype=np.float32)
    buffer.add_chunk(heard, State.SPEAKING)
    candidate = np.zeros(CHUNK, dtype=np.float32)
    heard[:] = 1.0
    assert not buffer.get_segment().any()
    buffer.promote_candidate([candidate])
    candidate[:] = 1.0
    assert not buffer.get_segment().any()


def test_a_promoted_candidate_replaces_what_was_there():
    State = voice("vad").SpeechState
    buffer = voice("audio_buffer").AudioBuffer()
    buffer.add_chunk(chunk(0, 1), State.SPEAKING)
    buffer.promote_candidate([])
    assert buffer.is_capturing is False  # nothing to promote: nothing changes
    buffer.promote_candidate([chunk(0, 7), chunk(0, 8)])
    assert buffer.is_capturing is True and isinstance(buffer.active_segment, list)
    buffer.add_chunk(chunk(0, 9), State.STARTING)
    assert tags(buffer.get_segment()) == [7, 8, 9]


def test_audio_is_split_into_whole_chunks_and_the_rest_is_dropped():
    split = voice("audio_buffer").split_audio_into_chunks
    audio = np.arange(1300, dtype=np.float32)
    assert [(len(c), c[0]) for c in split(audio)] == [(512, 0), (512, 512)]
    assert [list(c) for c in split(audio[:7], 3)] == [[0, 1, 2], [3, 4, 5]]
    assert split(audio[:511]) == [] and split(audio[:0]) == []


# ── 8. an utterance ─────────────────────────────────────────────────────────────────────────────────────────────────


def test_one_utterance_from_onset_to_turn_end(make):
    # 20 quiet, 40 loud, then quiet. Onset at the 4th loud chunk; the cut 12 chunks into the quiet; quiet from the 29th
    # (chunk 89); and the turn ends at 125, the first chunk with four seconds for SmartTurn to judge.
    tape = Tape(make()).play(SILENCE, 20).play(SPEECH, 40).play(SILENCE, 80)
    assert tape.events == [(24, START), (72, CUT), (125, END)]
    assert tape.segments == [span(13, 72)]
    changes = [(1, tape.states[0])] + [(n, now) for n, (before, now) in enumerate(zip(tape.states, tape.states[1:]), 2)
                                       if before != now]
    assert changes == [(1, "quiet"), (24, "starting"), (27, "speaking"), (72, "stopping"), (125, "quiet")]


def test_with_four_seconds_already_heard_smart_turn_ends_it_at_the_first_quiet_chunk(make):
    tape = Tape(make()).play(SILENCE, 100).play(SPEECH, 40).play(SILENCE, 80)
    assert tape.events == [(104, START), (152, CUT), (169, END)]


def test_without_a_turn_model_the_first_quiet_chunk_ends_it(make):
    tape = Tape(make(turn_model=False)).play(SILENCE, 20).play(SPEECH, 40).play(SILENCE, 80)
    assert tape.events == [(24, START), (72, CUT), (89, END)]


def test_smart_turn_hears_nothing_of_the_turn_before(make):
    # Its audio starts again at each turn end: 125 chunks after 169 is 294, though quiet began long before.
    tape = Tape(make()).play(SILENCE, 100).play(SPEECH, 40).play(SILENCE, 40).play(SPEECH, 40).play(SILENCE, 130)
    assert tape.events == [(104, START), (152, CUT), (169, END), (184, START), (232, CUT), (294, END)]


@pytest.mark.parametrize("confidence, ends_at", [(0.9, 276), (0.9001, 89)])
def test_the_detector_checks_the_bar_itself(make, confidence, ends_at):
    """Another turn model may say "ended" at any confidence; at 0.9 or less it doesn't end the turn."""
    detector = make()

    class Sure:
        available, audio_buffer = True, np.zeros(0, dtype=np.float32)
        add_audio = reset = lambda self, *_: None
        has_enough_audio = lambda self: True
        detect = lambda self: {"ended": True, "confidence": confidence}

    detector.eou = Sure()
    tape = Tape(detector).play(SILENCE, 20).play(SPEECH, 40).play(SILENCE, 230)
    assert tape.events == [(24, START), (72, CUT), (ends_at, END)]


def test_an_unsure_smart_turn_is_overruled_after_six_quiet_seconds(make):
    # 6 s is 187.5 chunks: the 188th quiet chunk in a row. The first is 89.
    tape = Tape(make(smart_turn=0.5)).play(SILENCE, 20).play(SPEECH, 40).play(SILENCE, 230)
    assert tape.events == [(24, START), (72, CUT), (276, END)]


def test_a_sound_in_the_quiet_starts_the_six_seconds_again(make):
    # The smoothing is off, so one loud-ish chunk (0.1: not quiet, not speech) is one chunk.
    tape = Tape(make(smart_turn=0.5, intake=intake(vad__alpha=1.0)))
    tape.play(SPEECH, 10).play(SILENCE, 100).play(0.1, 1).play(SILENCE, 200)
    assert tape.events == [(1, START), (11, CUT), (299, END)]  # 111 + 188


@pytest.mark.parametrize("seconds,ends_at", [
    (0.001, 12), (0.032, 12), (0.0321, 13), ("6", 199), (60, 1886),
    (None, None), (0, None), (-1, None), (True, None), ("soon", None), (float("nan"), None), (float("inf"), None),
    (60.1, None), ([6], None),
])
def test_the_quiet_limit_as_given(make, seconds, ends_at):
    """Rounded up to whole chunks, at least one, at most a minute; anything else turns it off."""
    detector = make(smart_turn=0.5, intake=intake(vad__alpha=1.0, eou__fallback_quiet_s=seconds))
    tape = Tape(detector).play(SPEECH, 10).play(SILENCE, 1900)
    assert tape.events == [(1, START), (11, CUT)] + ([(ends_at, END)] if ends_at else [])


def test_the_edges_of_each_threshold(make):
    """At or over start and speaking; under stop and quiet; over speaking to go on. Values a float32 holds exactly."""
    settings = intake(vad__alpha=1.0, vad__start=0.25, vad__speaking=0.5, vad__stop=0.25, vad__quiet=0.0625)
    just_under = float(np.nextafter(np.float32(0.25), np.float32(0)))
    tape = Tape(make(turn_model=False, intake=settings))
    for said, state in [
        (just_under, "quiet"), (0.25, "starting"), (0.0625, "starting"), (0.4999, "starting"), (0.5, "speaking"),
        (0.25, "speaking"), (just_under, "stopping"), (0.0625, "stopping"), (0.5, "stopping"), (0.5001, "speaking"),
        (0.0, "stopping"), (0.0624, "quiet"),
    ]:
        tape.play(said)
        assert tape.states[-1] == state, f"{said} led to {tape.states[-1]}"


def test_one_step_a_chunk(make):
    tape = Tape(make(turn_model=False, intake=intake(vad__alpha=1.0))).play(SPEECH, 2).play(SILENCE, 2)
    assert tape.states == ["starting", "speaking", "stopping", "quiet"]
    assert tape.events == [(1, START), (3, CUT), (4, END)]
    assert tape.segments == [[1, 2, 3]]


def test_a_pause_is_not_the_end_and_its_audio_is_kept(make):
    tape = Tape(make(turn_model=False)).play(SILENCE, 20).play(SPEECH, 40).play(SILENCE, 20).play(SPEECH, 20)
    tape.play(SILENCE, 40)
    assert tape.events == [(24, START), (72, CUT), (111, CUT), (128, END)]  # one start, one end
    assert tape.segments == [span(13, 72), span(73, 111)]                   # every chunk, once


def test_a_false_start_says_nothing_more(make):
    tape = Tape(make(turn_model=False)).play(SILENCE, 20).play(SPEECH, 4).play(SILENCE, 40)
    assert tape.events == [(24, START)] and tape.states[-1] == "quiet"
    tape.play(SPEECH, 40).play(SILENCE, 40)
    assert tape.events[1:] == [(68, START), (116, CUT), (133, END)]
    assert tape.segments == [span(57, 116)]  # its own pre-roll, nothing of the false start


def test_a_short_sound_under_the_onset_is_nothing(make):
    tape = Tape(make(turn_model=False)).play(SILENCE, 20).play(SPEECH, 3).play(SILENCE, 60)
    assert tape.events == []


# ── 9. the words so far ─────────────────────────────────────────────────────────────────────────────────────────────

WAITS = ["", "   ", "hello", "hello there", "I want to", "I want to go and", "the one I have is", "Wait for IT, because,",
         "Give it to the", "I was thinking about;", "We can do this with:"]
ENDS = ["I want to go", "Hello.", "And?", "Because!", "one two three", "I want to.", "Wait for that thing,",
        "go to the (end)"]


@pytest.mark.parametrize("said,ends_at", [(t, 104) for t in WAITS] + [(t, 89) for t in ENDS])
def test_words_that_sound_unfinished_hold_the_end_for_15_chunks(make, said, ends_at):
    tape = Tape(make(turn_model=False, text_provider=lambda: said))
    tape.play(SILENCE, 20).play(SPEECH, 40).play(SILENCE, 60)
    assert tape.events == [(24, START), (72, CUT), (ends_at, END)]


@pytest.mark.parametrize("last", """and but or so because that which who where when if while the a an to of in with for on
    at by from is are was were not then also just about""".split())
def test_each_word_that_holds_the_end(make, last):
    tape = Tape(make(turn_model=False, text_provider=lambda: f"one two {last.upper()}"))
    assert tape.play(SPEECH, 40).play(SILENCE, 60).events == [(4, START), (52, CUT), (84, END)]


def test_the_end_comes_as_soon_as_the_words_are_finished(make):
    words = ["I want to"]
    tape = Tape(make(turn_model=False, text_provider=lambda: words[0]))
    tape.play(SILENCE, 20).play(SPEECH, 40).play(SILENCE, 33)
    words[0] = "I want to go."
    tape.play(SILENCE, 10)
    assert tape.events == [(24, START), (72, CUT), (94, END)]


def test_speaking_on_starts_the_wait_again(make):
    tape = Tape(make(turn_model=False, text_provider=lambda: "I want to"))
    tape.play(SPEECH, 40).play(SILENCE, 39).play(SPEECH, 30).play(SILENCE, 60)  # 10 chunks waited, then more speech
    cut = tape.events[2][0]
    assert tape.events == [(4, START), (52, CUT), (cut, CUT), (cut + 17 + 15, END)]


def test_the_words_hold_the_six_second_end_too(make):
    tape = Tape(make(smart_turn=0.5, text_provider=lambda: "I want to"))
    tape.play(SILENCE, 20).play(SPEECH, 40).play(SILENCE, 240)
    assert tape.events[-1] == (276 + 15, END)


def test_the_wait_is_the_one_given(make):
    tape = Tape(make(turn_model=False, text_provider=lambda: "", intake=intake(eou__semantic_max_wait_chunks=3)))
    assert tape.play(SPEECH, 40).play(SILENCE, 60).events[-1] == (72, END)


# ── 10. listening, stopping, resetting ──────────────────────────────────────────────────────────────────────────────


def test_a_detector_hears_nothing_until_it_is_started(tmp_path, monkeypatch):
    monkeypatch.setenv("FIRE_MODELS", str(write_models(tmp_path / "m", turn_model=False)))
    detector = voice("pipeline").SpeechDetector()
    tape = Tape(detector).play(SPEECH, 40)
    assert tape.events == [] and detector.get_state()["vad_prob"] == 0.0  # not even the probability moves
    detector.start_listening()
    assert tape.play(SPEECH, 4).events == [(44, START)]
    detector.stop_listening()
    assert tape.play(SILENCE, 60).events == [(44, START)]


def test_starting_and_stopping_empty_smart_turn_s_audio(make):
    detector = make()
    Tape(detector).play(SILENCE, 100)
    assert len(detector.eou.audio_buffer) == 100 * CHUNK
    detector.stop_listening()
    assert len(detector.eou.audio_buffer) == 0
    detector.start_listening()
    tape = Tape(detector).play(SPEECH, 40).play(SILENCE, 100)
    assert tape.events == [(4, START), (52, CUT), (125, END)]


def test_a_reset_is_quiet_at_once_and_keeps_listening(make):
    detector = make()
    tape = Tape(detector).play(SPEECH, 40)
    detector.reset_to_quiet()
    assert detector.get_state()["state"] == "quiet" and detector.user_speaking is False
    assert detector.is_listening is True and detector.current_segment is None
    assert len(detector.eou.audio_buffer) == 0
    assert tape.events == [(4, START)]


def test_the_state_it_reports(make):
    detector = make(turn_model=False)
    quiet = {"state": "quiet", "vad_prob": 0.0, "segments": 0, "listening": True, "responding": False,
             "voice_id_active": False, "voice_id_strategy": "voice_id"}
    assert detector.get_state() == quiet
    Tape(detector).play(SPEECH, 4)
    assert detector.get_state() == {**quiet, "state": "starting", "vad_prob": pytest.approx(0.3439)}
    assert type(detector.get_state()["state"]) is str


def test_an_unknown_component_is_refused(make):
    @dataclass
    class Component:
        service: str
        id: str

    for service in ("vad", "turn_detection", "segmentation"):
        with pytest.raises(ValueError, match="unknown voice component 'nothing'"):
            make(components=(Component(service, "nothing"),))
    make(components=(Component("vad", "silero"), Component("turn_detection", "smart_turn_v3"),
                     Component("segmentation", "ordered_segments"), Component("something else", "ignored")))


# ── 11. the speaker gate ────────────────────────────────────────────────────────────────────────────────────────────


class Gate:
    """A speaker gate that admits from its ``opens_at``-th chunk."""

    def __init__(self, opens_at: int = 1, *, breaks: bool = False) -> None:
        self.opens_at, self.breaks, self.heard, self.resets = opens_at, breaks, 0, 0

    def process_chunk(self, audio) -> bool:
        self.heard += 1
        if self.breaks:
            raise RuntimeError("no model")
        return self.heard >= self.opens_at

    def reset(self) -> None:
        self.resets += 1


def gated(make, gate, **options):
    detector = make(turn_model=False, **options)
    detector.set_speaker_gate(gate)
    return Tape(detector)


@pytest.mark.parametrize("strategy", ["voice_id", "faithful_pvad"])
def test_another_voice_opens_nothing(make, strategy):
    tape = gated(make, Gate(10_000), voice_id_strategy=strategy).play(SILENCE, 20).play(SPEECH, 300).play(SILENCE, 60)
    assert tape.events == [] and set(tape.states) == {"quiet"}


@pytest.mark.parametrize("strategy", ["voice_id", "faithful_pvad"])
def test_the_words_said_before_the_speaker_was_recognised_are_kept(make, strategy):
    # Loud from 21, over the onset at 24, admitted at 60: everything from the pre-roll on is in the segment.
    tape = gated(make, Gate(60), voice_id_strategy=strategy).play(SILENCE, 20).play(SPEECH, 60).play(SILENCE, 60)
    assert tape.events == [(60, START), (92, CUT), (109, END)]
    assert tape.segments == [span(13, 92)]


def test_once_open_the_gate_no_longer_matters(make):
    class Flicker(Gate):
        def process_chunk(self, audio) -> bool:
            self.heard += 1
            return self.heard == 24

    tape = gated(make, Flicker()).play(SILENCE, 20).play(SPEECH, 40).play(SILENCE, 60)
    assert tape.events == [(24, START), (72, CUT), (89, END)]


def test_a_broken_gate_lets_speech_through_and_is_logged(make, caplog):
    with caplog.at_level(logging.ERROR, logger=logger_name("pipeline")):
        tape = gated(make, Gate(breaks=True)).play(SILENCE, 20).play(SPEECH, 40).play(SILENCE, 60)
    assert tape.events == [(24, START), (72, CUT), (89, END)]
    assert len(errors(caplog)) == 120


def test_words_of_a_stranger_who_stopped_are_forgotten(make):
    tape = gated(make, Gate(140)).play(SILENCE, 20).play(SPEECH, 40).play(SILENCE, 60).play(SPEECH, 40).play(SILENCE, 60)
    assert tape.events[0] == (140, START)
    assert tape.segments == [span(113, 172)]


def test_the_gate_hears_every_chunk_and_is_reset_when_installed_and_at_a_reset(make):
    gate = Gate()
    tape = gated(make, gate).play(SILENCE, 20).play(SPEECH, 40).play(SILENCE, 60)
    assert (gate.heard, gate.resets) == (120, 1)
    tape.detector.reset_to_quiet()
    assert gate.resets == 2
    assert tape.detector.get_state()["voice_id_active"] is True
    tape.detector.set_speaker_gate(None)
    assert tape.detector.speaker_gate is None and tape.detector.get_state()["voice_id_active"] is False


def test_the_gate_s_own_reading_joins_the_state(make, caplog):
    gate = Gate()
    gate.identity_reading = lambda: {"voice_id_similarity": 0.5, "voice_id_accepted": True}
    detector = gated(make, gate).detector
    assert detector.get_state()["voice_id_similarity"] == 0.5 and detector.get_state()["voice_id_accepted"] is True

    def broken():
        raise RuntimeError("no reading")

    gate.identity_reading = broken
    with caplog.at_level(logging.ERROR, logger=logger_name("pipeline")):
        assert "voice_id_similarity" not in detector.get_state()
    assert len(errors(caplog)) == 1


def test_the_shipped_pvad_as_the_gate(make, tmp_path):
    def play(speaker):
        gate = voice("vad").PersonalizedVAD(model_dir=str(write_pvad(tmp_path / f"pvad-{speaker}")))
        tape = gated(make, gate).play(SILENCE, 20, speaker=0.0)
        return tape.play(SPEECH, 40, speaker=speaker).play(SILENCE, 60, speaker=0.0)

    tape = play(1.0)
    assert tape.events == [(28, START), (72, CUT), (89, END)]  # admitted on the 8th chunk of speech, not the 4th
    assert tape.segments == [span(13, 72)]
    assert play(0.85).events == []


def speaker_check(similarity: float):
    """The speaker check (voice_id_verifier) with an encoder that always answers this similarity, its verdict awaited."""
    enrolled = np.eye(1, 192, dtype=np.float32)
    answer = np.zeros(192, dtype=np.float32)
    answer[:2] = similarity, np.sqrt(1 - similarity**2)
    check = voice("voice_id_verifier").EcapaOnsetVerifier(enrolled, encoder=lambda window: answer)
    hear = check.process_chunk

    def settled(audio):
        verdict = hear(audio)
        check.wait_for_pending()  # the live path never waits; a test does, so the chunk number is exact
        return verdict

    check.process_chunk = settled
    return check


@pytest.mark.parametrize("similarity,opens", [(0.39, False), (0.41, True)])
def test_the_speaker_check_decides_on_the_first_second_of_speech(make, similarity, opens):
    # 1 s is 31.25 chunks: asked at the 32nd chunk of speech, and the answer counts from the next.
    tape = gated(make, speaker_check(similarity), voice_id_strategy="faithful_pvad")
    tape.play(SILENCE, 20).play(SPEECH, 60).play(SILENCE, 60)
    assert tape.events == ([(53, START), (92, CUT), (109, END)] if opens else [])
    assert tape.segments == ([span(13, 92)] if opens else [])


def test_the_speaker_is_asked_again_after_600_ms_of_silence(make):
    # 0.6 s is 18.75 chunks: released at the 19th. The next speaker waits a whole second again.
    tape = gated(make, speaker_check(0.9), voice_id_strategy="faithful_pvad")
    tape.play(SILENCE, 20).play(SPEECH, 60).play(SILENCE, 18)
    assert tape.detector.get_state()["voice_id_accepted"] is True
    tape.play(SILENCE, 1)
    assert tape.detector.get_state()["voice_id_accepted"] is False
    tape.play(SILENCE, 41).play(SPEECH, 60)
    assert tape.events[-1] == (140 + 33, START)


# ── 12. oddities: today's behaviour, pinned as it is, not as anyone would design it ─────────────────────────────────


def test_oddity_speaking_again_at_once_brings_back_audio_of_the_turn_before(make):
    # The pre-roll is only refreshed while it is quiet, so a new onset within 12 chunks of a turn end fills up with
    # the chunks before the last turn's speech (19..27 here).
    tape = Tape(make(turn_model=False)).play(SILENCE, 20).play(SPEECH, 40).play(SILENCE, 29)
    tape.play(SPEECH, 30).play(SILENCE, 40)
    assert tape.events == [(24, START), (72, CUT), (89, END), (92, START), (131, CUT), (148, END)]
    assert tape.segments[1] == span(19, 27) + span(90, 131)


def test_oddity_stopping_mid_utterance_then_starting_ends_it_without_a_reply(make):
    detector = make(turn_model=False)
    tape = Tape(detector).play(SILENCE, 20).play(SPEECH, 40)
    detector.stop_listening()
    assert detector.get_state()["state"] == "speaking"
    tape.play(SILENCE, 5)
    detector.start_listening()
    tape.play(SILENCE, 40)
    assert tape.events == [(24, START), (77, CUT), (94, ["speech_end"])]


def test_oddity_a_reset_leaves_the_probability_so_the_next_chunk_opens_an_utterance(make):
    detector = make(turn_model=False)
    tape = Tape(detector).play(SILENCE, 20).play(SPEECH, 40)
    detector.reset_to_quiet()
    tape.play(SILENCE, 40)
    assert tape.events == [(24, START), (61, START), (72, CUT), (89, END)]


def test_oddity_a_reset_leaves_the_words_wait_where_it_was(make):
    detector = make(turn_model=False, text_provider=lambda: "I want to")
    tape = Tape(detector).play(SILENCE, 20).play(SPEECH, 40).play(SILENCE, 35)  # 7 of the 15 waited
    detector.reset_to_quiet()
    tape.play(SILENCE, 40).play(SPEECH, 40).play(SILENCE, 60)
    assert tape.events[2:] == [(139, START), (187, CUT), (204 + 8, END)]  # 8 left, not 15


def test_oddity_a_stranger_s_long_speech_leaves_a_hole_after_the_pre_roll(make):
    # 96 chunks (3.07 s) of unrecognised speech are kept, and the 11 chunks before the onset; what falls between goes.
    tape = gated(make, Gate(178)).play(SILENCE, 20).play(SPEECH, 170).play(SILENCE, 60)
    assert tape.events[0] == (178, START)
    assert tape.segments == [span(13, 23) + span(83, 202)]


def test_the_sample_clip_is_where_the_tests_expect_it():
    audio = sample_audio()
    assert audio.dtype == np.float32 and len(audio) > 2 * RATE
