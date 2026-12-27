"""The sentence that proves a new Voice ID recording, before Voice ID goes on.

It is heard by the same ears and the same gate as a conversation: the chat's own recipe, a fresh ``SpeechDetector`` and
the ECAPA verifier with the person's threshold, holding the new signature. A sentence that opens an utterance there
passes. One that was listened to and refused, with a pause after it, does not. Nothing is saved here.
"""

from __future__ import annotations

import numpy as np

from voice.audio_buffer import split_audio_into_chunks
from voice.config import CHUNK_SIZE, SAMPLE_RATE
from voice.pipeline import PipelineEvent, SpeechDetector
from voice.speech_pipelines import resolve_speech_pipeline

#: A sentence, not a word: this much speech, refused all along, and then a pause.
REFUSED_SECONDS = 3.0
PAUSE_SECONDS = 1.0


class Proof:
    def __init__(self, gate, *, vad=None) -> None:
        from fire_engine.stacks.pvad import FIRE_RECIPE

        spec = resolve_speech_pipeline(FIRE_RECIPE)
        self.detector = SpeechDetector(profile="one_to_one", intake=spec.intake, components=spec.components,
                                       voice_id_strategy=spec.voice_id_strategy)
        if vad is not None:
            self.detector.vad = vad
        self.detector.set_speaker_gate(gate)
        self.detector.start_listening()
        self._spoken = self._quiet = 0
        #: None while listening; then whether the gate let the person in.
        self.passed: bool | None = None

    def add(self, audio: np.ndarray) -> None:
        for chunk in split_audio_into_chunks(audio, CHUNK_SIZE):
            if self.passed is not None:
                return
            if PipelineEvent.SPEECH_START in self.detector.process_chunk(chunk):
                self.passed = True
            elif self.detector.vad.smoothed_prob >= self.detector._vad_speaking:
                self._spoken, self._quiet = self._spoken + 1, 0
            elif self.detector.vad.smoothed_prob < self.detector._vad_start:
                self._quiet += 1
                if self._spoken * CHUNK_SIZE >= REFUSED_SECONDS * SAMPLE_RATE \
                        and self._quiet * CHUNK_SIZE >= PAUSE_SECONDS * SAMPLE_RATE:
                    self.passed = False
