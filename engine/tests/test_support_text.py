"""The report as a person reads it (fire_engine/support_text.py): a Markdown text with every fact in it."""
from __future__ import annotations

import re

from fire_engine import support_text
from fire_engine.support_facts import ALLOWED, _models, checked

SENTENCE = {"soundSeconds": 2.31, "waitedSeconds": 0.0, "wordsSeconds": 0.17, "voiceIdSeconds": 0.01, "mode": "open", "endOfTurnSeconds": 0.41,
            "endOfTurnBy": "model", "endOfTurnAsks": 3, "endOfTurnAskSeconds": 0.021, "agentSeconds": 3.2, "voiceSeconds": 1.1, "answerSeconds": 4.9, "playbackSeconds": 0.08, "gaps": 0,
            "at": "2026-12-29T10:41Z", "listener": "parakeet", "voiceEngine": "chatterbox", "version": "0.2.113", "windowInFront": True}
PHRASE = {"seconds": 1.1, "characters": 58, "at": "2026-12-29T10:41Z", "voiceEngine": "chatterbox", "version": "0.2.113", "windowInFront": True}
FACTS = {
    "format": 3, "createdAt": "2026-12-29T10:45Z",
    "computer": {"maker": "LENOVO", "model": "ThinkPad X1 Carbon Gen 13", "processor": "Intel(R) Core(TM) Ultra 5 226V", "architecture": "x86_64",
                 "cores": 8, "fastCores": 4, "lowPowerCores": 4, "threads": 8, "instructions": ["avx2", "avx_vnni"], "busyPercent": 12,
                 "memoryGb": 15.3, "memoryFreeGb": 7.1, "graphics": ["Intel Arc Graphics 130V"], "system": "Ubuntu", "systemVersion": "24.04",
                 "kernel": "6.14.0-37", "desktop": "GNOME", "windowSystem": "wayland", "power": "battery", "powerSaving": True},
    "microphone": {"kind": "built in", "allowed": "allowed", "soundComingIn": True},
    "detection": {"model": "Silero VAD", "runsOn": "processor", "threads": 1},
    "endOfTurn": {"mode": "open", "model": "Smart Turn v3", "runsOn": "processor", "threads": 2, "sureAt": 0.9, "longestWaitSeconds": 6},
    "voiceId": {"state": "on", "model": "ECAPA-TDNN", "runsOn": "processor", "strictness": 0.4, "turnedAway": 3, "turnedAwayAt": "2026-12-28T08:00Z"},
    "playback": {"kind": "Bluetooth"},
    "settings": [{"part": "end-of-turn", "runsOn": "processor", "threads": 1, "waits": "stop"},
                 {"part": "unified", "runsOn": "processor", "threads": 4, "waits": "stop", "build": "avx2"}],
    "fire": {"version": "0.2.113", "build": "7ddea87bf", "desktopApp": "0.2.110", "installed": "deb", "lastUpdate": "worked",
             "lastUpdateAt": "2026-12-27T09:30Z", "freeDiskGb": 212.4, "runningHours": 5.5},
    "speech": {"listener": "parakeet", "language": "en", "listenerModel": "parakeet-unified 1a2b3c4d", "listenerLibrary": "sherpa-onnx",
               "listenerLibraryVersion": "1.12.0", "listenerRunsOn": "processor", "listenerThreads": 4, "voiceEngine": "chatterbox",
               "voice": "own recording", "voiceModel": "chatterbox 9f8e7d6c", "voiceLibrary": "chatterbox-tts", "voiceLibraryVersion": "0.1.4",
               "voiceRunsOn": "graphics", "lastHeard": [SENTENCE], "lastSpoken": [PHRASE],
               "setupChecks": [{"name": "parakeet", "seconds": 3.4, "at": "2026-12-20T09:00Z", "version": "0.2.110"}]},
    "apps": [{"name": "Orca", "version": "1.3.21", "state": "connected", "chats": 41},
             {"name": "Codex", "version": "0.145.0", "state": "unreachable", "chats": 7, "lastListSeconds": 30.02, "lastListFault": "TimeoutError",
              "lastFault": "Didn’t answer", "lastFaultType": "ConnectionError", "lastFaultAt": "2026-12-29T10:40Z"}],
    "trouble": [{"lastAt": "2026-12-29T09:00Z", "place": "fire_engine/app.py", "error": "ValueError", "count": 2}],
}


def changed(group: str, **facts) -> dict:
    return {**FACTS, group: {**FACTS[group], **facts}}


def headings(text: str) -> list[str]:
    return re.findall(r"(?m)^#+ .*$", text)


def test_the_facts_here_are_ones_a_report_can_hold():
    models = _models()
    facts = changed("speech", listenerModel=models["parakeet"], voiceModel=models["chatterbox"])
    assert checked(facts) == facts and set(FACTS) == set(ALLOWED)


def test_what_says_nothing_is_one_line():
    nothing = support_text.report(checked({name: None for name in ALLOWED}))
    assert "unknown" not in nothing and "### Playback\n\nUnknown\n\n## Settings\n\nUnknown\n\n## Last sentences\n\nUnknown\n\n## Apps\n\nUnknown\n" in nothing
    some = support_text.report({**FACTS, "microphone": {}, "playback": {}, "speech": {**FACTS["speech"], "lastHeard": []}, "apps": [], "trouble": []})
    assert "### Microphone\n\nUnknown\n\n###" in some and "### Answer\n\nUnknown\n\n###" in some and "### Playback\n\nUnknown\n\n##" in some
    assert some.endswith("## Last sentences\n\nNone\n\n## Apps\n\nNone\n\n## Errors\n\nNone\n")


def test_the_report_follows_the_loop_in_the_order_it_happens():
    assert headings(support_text.report(FACTS)) == [
        "# Fire report", "## Hardware", "## Software", "## Voice", "### Microphone", "### Hearing speech", "### End of turn", "### Voice ID",
        "### Speech to text", "### Answer", "### Text to speech", "### Playback", "## Settings", "## Last sentences", "## Apps", "## Errors"]


def test_a_sentence_is_a_row_with_a_time_a_step():
    dictated = {"soundSeconds": 4, "waitedSeconds": 0, "wordsSeconds": 12.2, "mode": "dictation", "at": "unknown", "listener": "whisper",
                "version": "0.2.112", "windowInFront": False}
    text = support_text.report(changed("speech", lastHeard=[dictated, {**SENTENCE, "gaps": 2, "stoppedBy": "barge"}]))
    head, _line, newest, older = [[cell.strip().replace(support_text.NBSP, " ") for cell in row.strip("|").split("|")] for row in text.splitlines() if row.startswith("|")]
    assert dict(zip(head, newest)) == {
        "UTC": "29 Dec 10:41", "Length": "2.3", "End of turn": "0.41", "Asks": "3", "One ask": "0.021", "Voice ID": "0.01", "Waited": "0", "Speech to text": "0.17", "Agent": "3.2",
        "Text to speech": "1.1", "Playback": "0.08", "To first sound": "4.9", "With": "Parakeet and Chatterbox", "Fire": "0.2.113",
        "Notes": "2 gaps, talked over"}
    assert older == ["unknown", "4", "–", "–", "–", "–", "0", "12", "–", "–", "–", "–", "Whisper", "0.2.112", "dictation, window behind"]


def test_every_fact_is_in_the_report():
    # Each fact there is changes the text: none is read and left out unseen. The parts of a middle time change it as a whole.
    def paths(value, at=()):
        if isinstance(value, dict):
            return [one for name, inner in value.items() for one in paths(inner, (*at, name))]
        if isinstance(value, list) and value and isinstance(value[0], dict):
            return [one for index, inner in enumerate(value) for one in paths(inner, (*at, index))]
        return [at]

    def without(value, path):
        if not path:
            return "unknown"
        copy = dict(value) if isinstance(value, dict) else list(value)
        copy[path[0]] = without(value[path[0]], path[1:])
        return copy
    # The format's number goes beside the text, for the inbox.
    seen_elsewhere = {("format",), ("speech", "lastHeard", 0, "windowInFront"), ("speech", "lastSpoken", 0, "windowInFront"), ("speech", "lastHeard", 0, "gaps")}
    unseen = [path for path in paths(FACTS) if path not in seen_elsewhere and support_text.report(without(FACTS, path)) == support_text.report(FACTS)]
    assert unseen == []


def test_a_step_that_is_off_says_so_in_a_word():
    assert "### Voice ID\n\n- **Voice ID:** off\n\n###" in support_text.report({**FACTS, "voiceId": {"state": "off"}})
