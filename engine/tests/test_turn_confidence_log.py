"""SmartTurn confidence is logged per ask and per turn end; the turn ends exactly as before."""

from __future__ import annotations

import logging
import unittest

import numpy as np

from voice.pipeline import PipelineEvent, SpeechDetector
from voice.vad import SpeechState

LOGGER = "voice.pipeline"


class ScriptedEOU:
    """Stands in for EndOfUtteranceDetector: returns the scripted confidences, in order."""

    available = True

    def __init__(self, confidences):
        self._confidences = list(confidences)
        self.audio_buffer = np.zeros(16000 * 2, dtype=np.float32)  # 2.00 s buffered
        self.asks = 0

    def has_enough_audio(self):
        return True

    def add_audio(self, chunk):
        pass

    def detect(self):
        conf = self._confidences[min(self.asks, len(self._confidences) - 1)]
        self.asks += 1
        return {"ended": conf > 0.9, "confidence": conf}

    def reset(self):
        self.asks = 0


def _info_messages(logs, prefix):
    return [r.getMessage() for r in logs.records
            if r.levelno == logging.INFO and r.getMessage().startswith(prefix)]


def _stopping_detector(confidences, fallback_chunks):
    det = SpeechDetector()
    det.is_listening = True
    det.state = SpeechState.STOPPING
    det.eou = ScriptedEOU(confidences)
    det._eou_fallback_quiet_chunks = fallback_chunks
    det._text_provider = None
    return det


class TurnConfidenceLogTests(unittest.TestCase):
    def test_smart_turn_end_logs_each_ask_and_the_turn_end(self):
        det = _stopping_detector([0.40, 0.95], fallback_chunks=0)

        with self.assertLogs(LOGGER, level="DEBUG") as logs:
            first = det._update_state(0.0)
            second = det._update_state(0.0)

        # Behaviour: SmartTurn's 0.95 (over the 0.9 bar) ends the turn on the second ask, as before.
        self.assertEqual(first, [])
        self.assertEqual(second, [PipelineEvent.SPEECH_END])
        self.assertEqual(det.state, SpeechState.QUIET)

        asks = [r.getMessage() for r in logs.records if r.getMessage().startswith("SmartTurn asked")]
        self.assertEqual(asks, [
            "SmartTurn asked: conf=0.400 quiet=0.03s buffer=2.00s",
            "SmartTurn asked: conf=0.950 quiet=0.06s buffer=2.00s",
        ])
        turn_ends = _info_messages(logs, "Turn ended")
        self.assertEqual(turn_ends, [
            "Turn ended: by=smart_turn conf=0.950 max_conf=0.950 quiet_at_max=0.06s asks=2 quiet=0.06s",
        ])

    def test_fallback_end_logs_the_highest_confidence_seen(self):
        det = _stopping_detector([0.20, 0.71, 0.30], fallback_chunks=3)

        with self.assertLogs(LOGGER, level="DEBUG") as logs:
            events = [det._update_state(0.0) for _ in range(3)]

        # Behaviour: nothing crosses the bar, so the 3-chunk fallback ends the turn on the third chunk.
        self.assertEqual(events[0], [])
        self.assertEqual(events[1], [])
        self.assertEqual(events[2], [PipelineEvent.SPEECH_END])

        asks = [r for r in logs.records if r.getMessage().startswith("SmartTurn asked")]
        self.assertEqual(len(asks), 3)
        self.assertEqual(_info_messages(logs, "SmartTurn asked"), [])  # per-ask lines stay at DEBUG
        self.assertEqual(_info_messages(logs, "Turn ended"), [
            "Turn ended: by=fallback max_conf=0.710 quiet_at_max=0.06s asks=3 quiet=0.10s",
        ])

    def test_speech_resuming_is_not_a_turn_end_and_confidence_restarts(self):
        det = _stopping_detector([0.80], fallback_chunks=0)
        det._update_state(0.0)  # SmartTurn asked once at 0.80
        self.assertEqual(det._eou_max_conf, 0.80)

        det.state = SpeechState.SPEAKING
        det._update_state(0.0)  # SPEAKING -> STOPPING starts a fresh utterance
        self.assertEqual(det._eou_asks, 0)
        self.assertIsNone(det._eou_max_conf)
        self.assertEqual(det._eou_quiet_at_max_s, 0.0)
        self.assertIsNone(det._eou_last_conf)
        self.assertEqual(det.state, SpeechState.STOPPING)


if __name__ == "__main__":
    unittest.main()
