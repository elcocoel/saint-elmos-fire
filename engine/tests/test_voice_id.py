# Lifted from: Saint Elmo Systems
# Mode: verbatim-partial
# Modifications: 1. deletions only: the WebVoicePipeline import and the code that
#   binds WebVoicePipeline (the gate-install tests, the _adapt_faithful_pvad
#   assertion, the enrol-verb fakes and tests). Their Fire equivalents run against
#   fire_engine/voice_id_controller.py in tests/test_voice_id_controller.py.
from __future__ import annotations

import asyncio
import tempfile
import unittest
from collections import deque
from pathlib import Path
from unittest.mock import patch

import numpy as np

from voice import voice_id
from voice.audio_buffer import AudioBuffer
from voice.config import SAMPLE_RATE
from voice.pipeline import PipelineEvent, SpeechDetector
from voice.vad import PVAD_FRAME_SAMPLES, PersonalizedVAD


class VoiceIdStoreTests(unittest.TestCase):
    """Embedding storage: one record per tenant state root, deletable."""

    def test_roundtrip_save_load_clear(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            principal = ("org_1", "acct_1")
            emb = np.arange(192, dtype=np.float32)
            path = voice_id.save_embedding(root, principal, emb)
            self.assertTrue(str(path).startswith(str(root)))
            loaded = voice_id.load_embedding(root, principal)
            self.assertIsNotNone(loaded)
            self.assertEqual(loaded.shape, (1, 192))
            self.assertAlmostEqual(float(np.linalg.norm(loaded)), 1.0, places=6)
            # Every Fire voice box in this tenant resolves the same record,
            # regardless of which verified account opened its socket.
            other_account = voice_id.load_embedding(root, ("org_1", "acct_2"))
            self.assertIsNotNone(other_account)
            np.testing.assert_array_equal(other_account, loaded)
            self.assertTrue(voice_id.clear_embedding(root, principal))
            self.assertIsNone(voice_id.load_embedding(root, principal))
            self.assertFalse(voice_id.clear_embedding(root, principal))

    def test_slug_is_filesystem_safe_for_legacy_migration(self) -> None:
        self.assertEqual(voice_id.principal_slug(("org/x", "user:a@b")), "user_a_b")
        self.assertEqual(voice_id.principal_slug(("org x", None)), "org_x")
        self.assertEqual(voice_id.principal_slug(None), "host")

    def test_different_tenant_roots_are_isolated(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            tenant_a = Path(tmp) / "tenant-a"
            tenant_b = Path(tmp) / "tenant-b"
            principal = ("org_shared", "acct_shared")
            voice_id.save_embedding(
                tenant_a, principal, np.ones((1, 192), dtype=np.float32)
            )
            self.assertIsNotNone(voice_id.load_embedding(tenant_a, principal))
            self.assertIsNone(voice_id.load_embedding(tenant_b, principal))
            self.assertNotEqual(
                voice_id.embedding_path(tenant_a, principal),
                voice_id.embedding_path(tenant_b, principal),
            )

    def test_enabled_state_is_persistent_without_deleting_enrollment(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            principal = ("org_1", "acct_1")
            voice_id.save_embedding(
                root, principal, np.ones((1, 192), dtype=np.float32)
            )

            self.assertTrue(voice_id.is_enabled(root, principal))
            voice_id.set_enabled(root, principal, False)

            self.assertFalse(voice_id.is_enabled(root, principal))
            self.assertIsNotNone(voice_id.load_embedding(root, principal))

            voice_id.set_enabled(root, principal, True)
            self.assertTrue(voice_id.is_enabled(root, principal))
            self.assertIsNotNone(voice_id.load_embedding(root, principal))

    def test_threshold_is_a_bounded_persistent_voice_id_setting(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            principal = ("org_1", "acct_1")

            self.assertAlmostEqual(voice_id.get_threshold(root, principal), 0.40)
            voice_id.set_threshold(root, principal, 0.37)

            self.assertAlmostEqual(voice_id.get_threshold(root, principal), 0.37)
            self.assertAlmostEqual(
                voice_id.status(root, principal, encoder=False)["threshold"], 0.37
            )
            with self.assertRaises(ValueError):
                voice_id.set_threshold(root, principal, 0.36)
            with self.assertRaises(ValueError):
                voice_id.set_threshold(root, principal, 0.41)

    def test_status_distinguishes_saved_enabled_and_active(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            principal = ("org_1", "acct_1")
            voice_id.save_embedding(
                root, principal, np.ones((1, 192), dtype=np.float32)
            )
            voice_id.set_enabled(root, principal, False)

            status = voice_id.status(root, principal, encoder=False)

            self.assertEqual(
                status,
                {
                    "enrolled": True,
                    "enabled": False,
                    "active": False,
                    "threshold": 0.40,
                    "encoder": False,
                    "enrolling": False,
                },
            )

    def test_legacy_principal_embedding_migrates_to_tenant_slot(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            principal = ("org_1", "acct_1")
            legacy = (
                root
                / "voice_id"
                / f"speaker_embedding_ecapa_{voice_id.principal_slug(principal)}.npy"
            )
            legacy.parent.mkdir(parents=True)
            np.save(legacy, np.ones((1, 192), dtype=np.float32))

            loaded = voice_id.load_embedding(root, principal)

            self.assertIsNotNone(loaded)
            self.assertFalse(legacy.exists())
            self.assertTrue(voice_id.embedding_path(root, principal).exists())
            self.assertAlmostEqual(float(np.linalg.norm(loaded)), 1.0, places=6)

    def test_wrong_shape_rejected(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            with self.assertRaises(ValueError):
                voice_id.save_embedding(root, None, np.zeros(7, dtype=np.float32))
            # A corrupt on-disk file loads as None, never raises.
            path = voice_id.embedding_path(root, None)
            path.parent.mkdir(parents=True)
            np.save(path, np.zeros((3, 3), dtype=np.float32))
            self.assertIsNone(voice_id.load_embedding(root, None))

    def test_non_finite_and_zero_norm_embeddings_rejected(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            with self.assertRaises(ValueError):
                voice_id.save_embedding(
                    root, None, np.full((1, 192), np.nan, dtype=np.float32)
                )
            with self.assertRaises(ValueError):
                voice_id.save_embedding(
                    root, None, np.zeros((1, 192), dtype=np.float32)
                )

    def test_raw_embedding_is_normalized_and_repaired_on_load(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            path = voice_id.embedding_path(root, None)
            path.parent.mkdir(parents=True)
            raw = np.arange(1, 193, dtype=np.float32).reshape(1, 192)
            np.save(path, raw)

            loaded = voice_id.load_embedding(root, None)

            self.assertIsNotNone(loaded)
            self.assertAlmostEqual(float(np.linalg.norm(loaded)), 1.0, places=6)
            self.assertAlmostEqual(
                float(np.linalg.norm(np.load(path))), 1.0, places=6
            )

    def test_compute_embedding_with_injected_encoder(self) -> None:
        audio = np.zeros(SAMPLE_RATE * 10, dtype=np.float32)
        emb = voice_id.compute_embedding(
            audio, encoder=lambda a: np.ones(192, dtype=np.float32)
        )
        self.assertEqual(emb.shape, (1, 192))
        self.assertEqual(emb.dtype, np.float32)
        self.assertAlmostEqual(float(np.linalg.norm(emb)), 1.0, places=6)


class _GateStub:
    """A speaker gate the tests can steer."""

    def __init__(self, speaking: bool) -> None:
        self.speaking = speaking
        self.resets = 0

    def process_chunk(self, chunk) -> bool:
        return self.speaking

    def reset(self) -> None:
        self.resets += 1


class SpeakerGateOnsetTests(unittest.TestCase):
    """The gate holds speech ONSET only: a non-enrolled voice never opens a
    turn, but an open utterance is governed by Silero alone (no mid-word chop)."""

    def _detector(self) -> SpeechDetector:
        return SpeechDetector()

    def test_onset_blocked_when_speaker_not_verified(self) -> None:
        det = self._detector()
        det.set_speaker_gate(_GateStub(speaking=False))
        det.start_listening()
        events = det._update_state(0.99, speaker_ok=False)
        self.assertEqual(events, [])
        self.assertEqual(det.state.value, "quiet")

    def test_onset_opens_for_verified_speaker(self) -> None:
        det = self._detector()
        det.set_speaker_gate(_GateStub(speaking=True))
        det.start_listening()
        events = det._update_state(0.99, speaker_ok=True)
        self.assertIn(PipelineEvent.SPEECH_START, events)

    def test_candidate_buffer_promotes_audio_captured_before_verification(self) -> None:
        buffer = AudioBuffer(pre_roll_chunks=1)
        opening = np.array([1.0, 2.0], dtype=np.float32)
        decision = np.array([3.0, 4.0], dtype=np.float32)

        buffer.promote_candidate([opening, decision])

        np.testing.assert_array_equal(
            buffer.get_segment(), np.array([1.0, 2.0, 3.0, 4.0], dtype=np.float32)
        )

    def test_open_utterance_survives_gate_flicker(self) -> None:
        det = self._detector()
        det.start_listening()
        det._update_state(0.99, speaker_ok=True)   # QUIET -> STARTING
        det._update_state(0.99, speaker_ok=False)  # flicker mid-utterance
        self.assertEqual(det.state.value, "speaking")

    def test_candidate_identity_never_governs_endpointing(self) -> None:
        """"Who is talking" and "is speech over" are different questions.

        Earlier candidates fed the identity score into the turn state machine,
        so an identity dip became a false endpoint and cut the operator off.
        The candidate now shares the incumbent's topology exactly: the gate
        holds onset, Silero and SmartTurn own continuation and release.
        """
        det = SpeechDetector(voice_id_strategy="faithful_pvad")
        gate = _GateStub(speaking=True)
        det.set_speaker_gate(gate)
        det.start_listening()
        det._update_state(0.99, speaker_ok=True)   # QUIET -> STARTING
        det._update_state(0.99, speaker_ok=True)   # STARTING -> SPEAKING

        gate.speaking = False
        det._update_state(0.99, speaker_ok=False)  # identity dips mid-word

        self.assertEqual(det.state.value, "speaking")

    def test_candidate_ends_on_generic_vad_exactly_like_the_incumbent(self) -> None:
        candidate = SpeechDetector(voice_id_strategy="faithful_pvad")
        incumbent = SpeechDetector(voice_id_strategy="voice_id")
        for det in (candidate, incumbent):
            det.set_speaker_gate(_GateStub(speaking=True))
            det.start_listening()
            det._update_state(0.99, speaker_ok=True)
            det._update_state(0.99, speaker_ok=True)
            det._update_state(0.0, speaker_ok=True)

        self.assertEqual(candidate.state.value, "stopping")
        self.assertEqual(candidate.state.value, incumbent.state.value)

    def test_state_frame_carries_the_gate_reading_for_a_gate_that_has_one(self) -> None:
        """A door can only show "is this sound clearing the gate" if the engine
        says so; the waveform alone proves sound arrived, nothing more."""
        class _ReadingGate(_GateStub):
            def identity_reading(self):
                return {
                    "voice_id_similarity": 0.44,
                    "voice_id_threshold": 0.40,
                    "voice_id_accepted": True,
                }

        det = SpeechDetector(voice_id_strategy="faithful_pvad")
        det.set_speaker_gate(_ReadingGate(speaking=True))

        state = det.get_state()

        self.assertAlmostEqual(state["voice_id_similarity"], 0.44)
        self.assertAlmostEqual(state["voice_id_threshold"], 0.40)
        self.assertTrue(state["voice_id_accepted"])
        self.assertTrue(state["voice_id_active"])

    def test_state_frame_is_unchanged_for_a_gate_without_a_reading(self) -> None:
        """The incumbent pVAD gate has no cosine to report. It must add no keys
        — its state frame stays byte-identical to before this feature."""
        det = SpeechDetector(voice_id_strategy="voice_id")
        det.set_speaker_gate(_GateStub(speaking=True))

        state = det.get_state()

        self.assertEqual(
            set(state),
            {"state", "vad_prob", "segments", "listening", "responding",
             "voice_id_active", "voice_id_strategy"},
        )

    def test_a_gate_reading_that_raises_never_takes_the_state_frame_down(self) -> None:
        class _BrokenGate(_GateStub):
            def identity_reading(self):
                raise RuntimeError("gate exploded")

        det = SpeechDetector(voice_id_strategy="faithful_pvad")
        det.set_speaker_gate(_BrokenGate(speaking=True))

        with self.assertLogs("voice.pipeline", level="ERROR"):
            state = det.get_state()

        self.assertEqual(state["state"], "quiet")
        self.assertNotIn("voice_id_similarity", state)

    def test_candidate_onset_is_blocked_by_an_unverified_speaker(self) -> None:
        det = SpeechDetector(voice_id_strategy="faithful_pvad")
        det.set_speaker_gate(_GateStub(speaking=False))
        det.start_listening()

        events = det._update_state(0.99, speaker_ok=False)

        self.assertEqual(events, [])
        self.assertEqual(det.state.value, "quiet")

    def test_faithful_pvad_candidate_falls_back_to_generic_vad_without_gate(self) -> None:
        det = SpeechDetector(voice_id_strategy="faithful_pvad")
        det.start_listening()

        events = det._update_state(0.99)

        self.assertIn(PipelineEvent.SPEECH_START, events)
        self.assertEqual(det.get_state()["voice_id_strategy"], "faithful_pvad")

    def test_no_gate_means_generic_behavior(self) -> None:
        det = self._detector()
        det.start_listening()
        events = det._update_state(0.99)
        self.assertIn(PipelineEvent.SPEECH_START, events)

    def test_install_resets_gate_state(self) -> None:
        det = self._detector()
        gate = _GateStub(speaking=True)
        det.set_speaker_gate(gate)
        self.assertEqual(gate.resets, 1)
        self.assertTrue(det.get_state()["voice_id_active"])
        det.set_speaker_gate(None)
        self.assertFalse(det.get_state()["voice_id_active"])


class PersonalizedVADTelemetryTests(unittest.TestCase):
    class _Session:
        def __init__(self, probabilities: list[float]) -> None:
            self.probabilities = iter(probabilities)
            self.audio_inputs: list[np.ndarray] = []

        def run(self, _outputs, inputs):
            self.audio_inputs.append(inputs["input_audio"].copy())
            probability = next(self.probabilities)
            return [
                np.zeros((1, 1), dtype=np.float32),
                np.array([[probability]], dtype=np.float32),
                inputs["mel_buffer"],
                inputs["gru_buffer"],
            ]

    def _gate(self, probabilities: list[float]) -> PersonalizedVAD:
        gate = PersonalizedVAD.__new__(PersonalizedVAD)
        gate._session = self._Session(probabilities)
        gate._spkemb = np.ones((1, 192), dtype=np.float32)
        gate._threshold = 0.60
        gate._mel_buffer = np.zeros((1, 80, 15), dtype=np.float32)
        gate._gru_buffer = np.zeros((2, 1, 256), dtype=np.float32)
        gate._speech_count = 0
        gate._silence_count = 0
        gate._speaking = False
        gate._raw_prob = 0.0
        gate._ema_prob = 0.0
        gate._ema_alpha = 1.0
        gate._evidence_window = deque(maxlen=2)
        gate._required_evidence_ratio = 1.0
        gate._evidence_ratio = 0.0
        gate._min_silence = 2
        gate._above_threshold = False
        gate._peak_speech_count = 0
        gate._last_threshold_transition = "initialized"
        gate._last_transition = "initialized"
        return gate

    def test_snapshot_exposes_gate_decision_inputs_without_audio(self) -> None:
        gate = self._gate([0.75])
        gate.process_chunk(np.zeros(PVAD_FRAME_SAMPLES, dtype=np.float32))

        self.assertEqual(
            gate.telemetry(),
            {
                "active": True,
                "raw_probability": 0.75,
                "smoothed_probability": 0.75,
                "threshold": 0.60,
                "above_threshold": True,
                "threshold_transition": "entered",
                "speech_frames": 1,
                "required_speech_frames": 2,
                "peak_speech_frames": 1,
                "evidence_window_frames": 2,
                "evidence_frames_observed": 1,
                "evidence_ratio": 1.0,
                "required_evidence_ratio": 1.0,
                "silence_frames": 0,
                "accepted": False,
                "last_transition": "initialized",
            },
        )

    def test_pvad_receives_normalized_float_audio_without_int16_rescaling(self) -> None:
        gate = self._gate([0.1])
        frame = np.linspace(
            -1.0, 1.0, PVAD_FRAME_SAMPLES, dtype=np.float32
        )

        gate.process_chunk(frame)

        np.testing.assert_array_equal(
            gate._session.audio_inputs[0], frame.reshape(1, PVAD_FRAME_SAMPLES)
        )

    def test_accept_and_reject_transitions_are_logged(self) -> None:
        gate = self._gate([0.80, 0.90, 0.10, 0.10])
        frame = np.zeros(PVAD_FRAME_SAMPLES, dtype=np.float32)

        with self.assertLogs("voice.vad", level="INFO") as captured:
            for _ in range(4):
                gate.process_chunk(frame)

        joined = "\n".join(captured.output)
        self.assertIn("transition=accepted", joined)
        self.assertIn("transition=released", joined)
        self.assertIn("threshold=entered", joined)
        self.assertIn("threshold=exited", joined)
        self.assertEqual(gate.telemetry()["last_transition"], "released")

    def test_short_threshold_streak_is_recorded_as_rejected(self) -> None:
        gate = self._gate([0.80, 0.10])
        frame = np.zeros(PVAD_FRAME_SAMPLES, dtype=np.float32)

        with self.assertLogs("voice.vad", level="INFO") as captured:
            gate.process_chunk(frame)
            gate.process_chunk(frame)

        joined = "\n".join(captured.output)
        self.assertIn("transition=rejected", joined)
        snapshot = gate.telemetry()
        self.assertEqual(snapshot["last_transition"], "rejected")
        self.assertEqual(snapshot["peak_speech_frames"], 1)
        self.assertFalse(snapshot["above_threshold"])

    def test_onset_uses_ratio_across_the_complete_rolling_window(self) -> None:
        gate = self._gate([0.9, 0.1, 0.9, 0.1, 0.9])
        gate._evidence_window = deque(maxlen=5)
        gate._required_evidence_ratio = 0.60
        frame = np.zeros(PVAD_FRAME_SAMPLES, dtype=np.float32)

        for _ in range(4):
            self.assertFalse(gate.process_chunk(frame))
        # Three of the first five frames match: accept despite a non-matching
        # frame interrupting the sequence.
        self.assertTrue(gate.process_chunk(frame))
        snapshot = gate.telemetry()
        self.assertEqual(snapshot["evidence_window_frames"], 5)
        self.assertEqual(snapshot["evidence_frames_observed"], 5)
        self.assertAlmostEqual(snapshot["evidence_ratio"], 0.60)
        self.assertAlmostEqual(snapshot["required_evidence_ratio"], 0.60)


class PvadScoreCarriesNoSpeakerIdentityTests(unittest.TestCase):
    """The measurement that ended the pVAD-as-identity design, kept as a guard.

    Against real held-out speakers through the exact production path, FireRed
    pVAD's `sigmoid_out` scored a RANDOM 192-dim unit vector the same as the
    talker's own enrollment. This test pins the structural consequence: the
    candidate must not derive identity from `PersonalizedVAD`. If a future
    change re-attaches identity to that score, this fails.
    """

    def test_candidate_gate_is_not_the_pvad_score(self) -> None:
        from voice.voice_id_verifier import EcapaOnsetVerifier

        self.assertFalse(hasattr(PersonalizedVAD, "update_speaker"))
        self.assertFalse(hasattr(EcapaOnsetVerifier, "probability"))


class EcapaOnsetVerifierTests(unittest.TestCase):
    """The candidate's identity authority: ECAPA cosine against the enrollment."""

    def setUp(self) -> None:
        from voice.voice_id_verifier import EcapaOnsetVerifier

        self._cls = EcapaOnsetVerifier
        self.reference = np.zeros(192, dtype=np.float32)
        self.reference[0] = 1.0

    def _vector(self, similarity: float) -> np.ndarray:
        """A unit vector whose cosine with the reference is `similarity`."""
        vec = np.zeros(192, dtype=np.float32)
        vec[0] = similarity
        vec[1] = float(np.sqrt(max(0.0, 1.0 - similarity**2)))
        return vec

    def _verifier(self, similarity, **kwargs):
        """`similarity` is a fixed cosine, or a list consumed one per check."""
        seq = list(similarity) if isinstance(similarity, list) else None
        last = [seq[-1] if seq else similarity]

        def encoder(_window):
            if seq:
                last[0] = seq.pop(0)
            return self._vector(last[0])

        return self._cls(self.reference, encoder=encoder, **kwargs)

    def _speech(self, seconds: float) -> np.ndarray:
        # Above the verifier's RMS floor, so it counts as voiced audio.
        return np.full(int(seconds * SAMPLE_RATE), 0.2, dtype=np.float32)

    def _silence(self, seconds: float) -> np.ndarray:
        return np.zeros(int(seconds * SAMPLE_RATE), dtype=np.float32)

    def _feed(self, gate, audio: np.ndarray) -> bool:
        """Drive audio and settle each async verdict.

        The live path never waits — the encoder runs on a worker so the audio
        loop is not blocked. Tests settle deliberately so assertions are
        deterministic while still exercising that real worker path.
        """
        verdict = False
        for i in range(0, len(audio) - 511, 512):
            verdict = gate.process_chunk(audio[i : i + 512])
            if gate.wait_for_pending():
                verdict = gate.accepted
        return verdict

    def test_no_verdict_before_the_first_check_window(self) -> None:
        gate = self._verifier(0.9)
        self.assertFalse(self._feed(gate, self._speech(0.9)))
        self.assertEqual(gate.telemetry()["verifier_checks"], 0)

    def test_admits_the_enrolled_speaker_once_enough_speech_arrives(self) -> None:
        gate = self._verifier(0.9)
        self.assertTrue(self._feed(gate, self._speech(1.1)))
        snapshot = gate.telemetry()
        self.assertEqual(snapshot["last_transition"], "accepted")
        self.assertAlmostEqual(snapshot["similarity"], 0.9, places=5)
        self.assertAlmostEqual(snapshot["similarity_threshold"], 0.40, places=5)

    def test_rejects_another_speaker_however_long_they_talk(self) -> None:
        gate = self._verifier(0.08)  # measured mean for external speech
        self.assertFalse(self._feed(gate, self._speech(20.0)))
        self.assertGreater(gate.telemetry()["verifier_checks"], 30)
        self.assertEqual(gate.telemetry()["last_transition"], "rejected")

    def test_a_rejected_verdict_never_latches_out_the_operator(self) -> None:
        """External audio must not lock the room: later checks still admit."""
        gate = self._verifier([0.05, 0.05, 0.05, 0.9])
        self.assertTrue(self._feed(gate, self._speech(3.0)))

    def test_silence_rearms_so_one_turn_never_franchises_the_room(self) -> None:
        gate = self._verifier(0.9)
        self.assertTrue(self._feed(gate, self._speech(1.1)))

        self._feed(gate, self._silence(0.8))

        self.assertFalse(gate.accepted)
        self.assertEqual(gate.telemetry()["last_transition"], "released")
        self.assertEqual(gate.telemetry()["verifier_checks"], 0)

    def test_only_voiced_audio_enters_the_decision_window(self) -> None:
        """Room silence must never dilute the identity question.

        Measured on held-out speakers: a 1.5s window holding 1.0s of silence
        pushed the enrolled speaker below threshold 70% of the time while
        impostor false accepts stayed at 0%. Padding the window with silence
        only refuses the operator, so silence is excluded from it.
        """
        seen: list[np.ndarray] = []

        def encoder(window):
            seen.append(np.array(window, copy=True))
            return self._vector(0.9)

        gate = self._cls(self.reference, encoder=encoder)
        self._feed(gate, self._silence(0.5))
        self._feed(gate, self._speech(1.1))

        self.assertTrue(seen, "no verification ran")
        self.assertTrue(
            np.all(np.abs(seen[0]) > 0.0),
            "silence leaked into the identity decision window",
        )

    def test_reset_clears_the_verdict(self) -> None:
        gate = self._verifier(0.9)
        self._feed(gate, self._speech(1.1))
        gate.reset()
        self.assertFalse(gate.accepted)
        self.assertIsNone(gate.similarity)
        self.assertEqual(gate.telemetry()["last_transition"], "reset")

    def test_the_encoder_never_blocks_the_audio_path(self) -> None:
        """`process_chunk` runs on the asyncio loop that serves every socket.

        The encoder is a ~33ms blocking call under live load, so it runs on a
        worker: pushing audio must return promptly even when the encoder is
        slow, and the verdict lands on a later chunk.
        """
        import time as _time

        def slow_encoder(_window):
            _time.sleep(0.5)
            return self._vector(0.9)

        gate = self._cls(self.reference, encoder=slow_encoder)
        audio = self._speech(1.1)
        started = _time.perf_counter()
        for i in range(0, len(audio) - 511, 512):
            gate.process_chunk(audio[i : i + 512])
        elapsed = _time.perf_counter() - started

        self.assertLess(elapsed, 0.25, "the encoder blocked the audio path")
        self.assertFalse(gate.accepted, "verdict landed before the encoder finished")
        gate.wait_for_pending()
        self.assertTrue(gate.accepted)

    def test_a_verdict_for_a_closed_episode_never_lands_on_the_next_speaker(self) -> None:
        """A check in flight when the room goes quiet must be discarded.

        Otherwise the operator's own pending verdict could admit whoever speaks
        next, which is exactly the self-validating failure this design removed.
        """
        import time as _time

        def slow_encoder(_window):
            _time.sleep(0.3)
            return self._vector(0.9)

        gate = self._cls(self.reference, encoder=slow_encoder)
        audio = self._speech(1.1)
        for i in range(0, len(audio) - 511, 512):
            gate.process_chunk(audio[i : i + 512])

        self._feed(gate, self._silence(0.8))   # episode closes while in flight
        gate.wait_for_pending()

        self.assertFalse(gate.accepted)
        self.assertIsNone(gate.similarity)

    def test_identity_reading_is_what_a_door_renders(self) -> None:
        gate = self._verifier(0.9)

        blank = gate.identity_reading()
        self.assertIsNone(blank["voice_id_similarity"], "no reading before any check")
        self.assertFalse(blank["voice_id_accepted"])
        self.assertAlmostEqual(blank["voice_id_threshold"], 0.40, places=5)

        self._feed(gate, self._speech(1.1))
        reading = gate.identity_reading()
        self.assertAlmostEqual(reading["voice_id_similarity"], 0.9, places=5)
        self.assertTrue(reading["voice_id_accepted"])

        self._feed(gate, self._silence(0.8))
        self.assertIsNone(
            gate.identity_reading()["voice_id_similarity"],
            "the reading must clear when the episode ends, not linger",
        )

    def test_a_broken_encoder_refuses_rather_than_passing_open(self) -> None:
        def encoder(_window):
            raise RuntimeError("encoder unavailable")

        gate = self._cls(self.reference, encoder=encoder)
        with self.assertLogs("voice.voice_id_verifier", level="ERROR"):
            self.assertFalse(self._feed(gate, self._speech(1.1)))
        snapshot = gate.telemetry()
        self.assertEqual(snapshot["last_transition"], "encoder_error")
        self.assertIn("encoder unavailable", snapshot["encoder_error"])

    def test_telemetry_explains_the_decision_without_leaking_biometrics(self) -> None:
        gate = self._verifier(0.9)
        self._feed(gate, self._speech(1.1))
        snapshot = gate.telemetry()
        self.assertEqual(snapshot["verifier"], "ecapa_cosine")
        for field in ("similarity", "similarity_threshold", "verifier_checks",
                      "voiced_ms", "accepted", "last_transition"):
            self.assertIn(field, snapshot)
        # No audio and no embedding may ever reach the trace.
        for value in snapshot.values():
            self.assertNotIsInstance(value, np.ndarray)


class RealAudioDiscriminationTests(unittest.TestCase):
    """The acceptance harness: real speakers through the real encoder.

    Mocked probabilities certified the previous candidate and the live test
    disproved it, so discrimination is asserted against actual recordings.
    The corpus is operator-owned and lives OUTSIDE this repository (no audio,
    embeddings or manifests are ever committed); point VOICE_ID_TEST_CORPUS at
    a speaker-per-directory tree to run it.
    """

    @classmethod
    def setUpClass(cls) -> None:
        import os

        root = os.environ.get("VOICE_ID_TEST_CORPUS")
        if not root or not Path(root).is_dir():
            raise unittest.SkipTest(
                "VOICE_ID_TEST_CORPUS unset — real-audio discrimination not exercised"
            )
        if not voice_id.encoder_available():
            raise unittest.SkipTest("voice-id encoder extra not installed")
        cls.root = Path(root)

    def _speakers(self, count: int):
        import soundfile as sf

        out = {}
        for d in sorted(p for p in self.root.iterdir() if p.is_dir()):
            files = sorted(d.rglob("*.flac")) or sorted(d.rglob("*.wav"))
            usable = [f for f in files if sf.info(str(f)).frames >= 4 * SAMPLE_RATE]
            if len(usable) < 3:
                continue
            enroll, total = [], 0
            for f in usable[:-1]:
                audio, _ = sf.read(str(f), dtype="float32")
                enroll.append(audio)
                total += len(audio)
                if total >= 12 * SAMPLE_RATE:
                    break
            held_out, _ = sf.read(str(usable[-1]), dtype="float32")
            out[d.name] = (np.concatenate(enroll)[: 15 * SAMPLE_RATE], held_out)
            if len(out) >= count:
                break
        if len(out) < count:
            self.skipTest(f"corpus has {len(out)} usable speakers, need {count}")
        return out

    def test_enrolled_speaker_admitted_and_every_impostor_refused(self) -> None:
        from voice.voice_id_verifier import EcapaOnsetVerifier

        speakers = self._speakers(4)
        ids = sorted(speakers)
        admitted_self, admitted_other = 0, 0
        for target in ids:
            enrollment = voice_id.compute_embedding(speakers[target][0])
            for talker in ids:
                gate = EcapaOnsetVerifier(enrollment)
                audio = speakers[talker][1][: 4 * SAMPLE_RATE]
                verdict = False
                for i in range(0, len(audio) - 511, 512):
                    verdict = gate.process_chunk(audio[i : i + 512]) or verdict
                    gate.wait_for_pending()
                    verdict = gate.accepted or verdict
                if talker == target:
                    admitted_self += int(verdict)
                else:
                    admitted_other += int(verdict)

        self.assertEqual(
            admitted_self, len(ids),
            "the enrolled speaker must be admitted from their own held-out speech",
        )
        self.assertEqual(
            admitted_other, 0,
            "another speaker must never open a turn",
        )

    def test_operator_admitted_when_speech_follows_a_quiet_room(self) -> None:
        """The live failure shape: the operator starts talking into silence.

        A naive rolling window would be mostly room noise at the first check
        and refuse the enrolled speaker — which is exactly what "I can't pass
        my own Voice ID" looked like.
        """
        from voice.voice_id_verifier import EcapaOnsetVerifier

        speakers = self._speakers(3)
        ids = sorted(speakers)
        rng = np.random.default_rng(4)
        for target in ids:
            enrollment = voice_id.compute_embedding(speakers[target][0])
            gate = EcapaOnsetVerifier(enrollment)
            room = (rng.standard_normal(2 * SAMPLE_RATE) * 0.003).astype(np.float32)
            audio = np.concatenate([room, speakers[target][1][: 4 * SAMPLE_RATE]])
            verdict = False
            for i in range(0, len(audio) - 511, 512):
                verdict = gate.process_chunk(audio[i : i + 512]) or verdict
                gate.wait_for_pending()
                verdict = gate.accepted or verdict
            self.assertTrue(
                verdict,
                f"{target} refused after speaking into a quiet room "
                f"(similarity {gate.similarity:.3f})",
            )

    def test_external_speech_never_reaches_transcription_end_to_end(self) -> None:
        """The whole candidate path, not just the gate.

        Real audio is driven through the real `SpeechDetector` wired exactly as
        the candidate wires it. The operator's speech must produce a turn; a
        different speaker talking continuously must produce no SPEECH_START and
        no TRANSCRIBE event at all — nothing for STT to hear.
        """
        from voice.voice_id_verifier import EcapaOnsetVerifier

        speakers = self._speakers(2)
        target, impostor = sorted(speakers)
        enrollment = voice_id.compute_embedding(speakers[target][0])

        def drive(audio: np.ndarray) -> list[str]:
            det = SpeechDetector(voice_id_strategy="faithful_pvad")
            det.set_speaker_gate(EcapaOnsetVerifier(enrollment))
            det.start_listening()
            seen: list[str] = []
            for i in range(0, len(audio) - 511, 512):
                seen.extend(det.process_chunk(audio[i : i + 512]))
                det.speaker_gate.wait_for_pending()
            return seen

        # Trailing silence so the turn actually closes; a corpus clip ends
        # mid-breath and would otherwise sit in SPEAKING forever.
        tail = np.zeros(SAMPLE_RATE, dtype=np.float32)
        operator_events = drive(
            np.concatenate([speakers[target][1][: 8 * SAMPLE_RATE], tail])
        )
        external_events = drive(
            np.concatenate([speakers[impostor][1][: 8 * SAMPLE_RATE], tail])
        )

        self.assertIn(PipelineEvent.SPEECH_START, operator_events)
        self.assertIn(PipelineEvent.TRANSCRIBE, operator_events)
        self.assertEqual(
            external_events, [],
            "external speech opened a turn or reached transcription",
        )


if __name__ == "__main__":
    unittest.main()
