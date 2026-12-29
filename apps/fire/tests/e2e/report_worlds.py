"""Three made-up computers for the report's pictures (report_e2e.mjs), as their engines would answer: a Mac with a day of
speech behind it, a Linux laptop on battery with no app connected, and a ThinkPad where hearing is slow."""
import sys
from pathlib import Path

ENGINE = str(Path(__file__).resolve().parents[4] / "engine")
if ENGINE not in sys.path:
    sys.path.append(ENGINE)

from fire_engine import support_text  # noqa: E402
from fire_engine.support_facts import FORMAT, checked, _models  # noqa: E402


def _sentences(rows: list[tuple], listener: str, engine: str | None, *, behind=(), modes=None) -> list[dict]:
    """(sound, end of turn, voice id, words, agent, voice, playback): a dictated sentence has the first and the fourth."""
    out = []
    for index, (sound, end, who, words, agent, voice, play) in enumerate(rows):
        row = {"soundSeconds": sound, "waitedSeconds": 0.0, "wordsSeconds": words, "mode": (modes or {}).get(index, "open"), "listener": listener,
               "at": f"2026-12-29T09:{10 + 2 * index}Z", "version": "0.2.113", "windowInFront": index not in behind}
        steps = {"endOfTurnSeconds": end, "voiceIdSeconds": who, "agentSeconds": agent, "voiceSeconds": voice, "playbackSeconds": play}
        row |= {name: value for name, value in steps.items() if value is not None}
        if end is not None:
            row["endOfTurnBy"] = "longest wait" if end > 5.9 else "model"
        if voice is not None:
            row |= {"answerSeconds": round(end + agent + voice + 0.02, 2), "voiceEngine": engine, "gaps": int(index == 3)}
        out.append(row)
    return out


def _settings(ears: str, engine: str | None, threads: int | None) -> list[dict]:
    one = {"runsOn": "processor", "threads": 1}
    asked = [{"part": "voice-detection", **one}, {"part": "end-of-turn", **one, "threads": 2, "waits": "stop"}, {"part": "sums", **one}]
    listener = {"part": ears, "runsOn": "processor", "threads": threads, "build": "avx2"} if threads else {"part": ears, "runsOn": "graphics"}
    return [*asked, listener, *([{"part": engine, "runsOn": "processor", "threads": 4, "waits": "sleep"}] if engine else [])]


def _phrases(times: list[float], engine: str) -> list[dict]:
    return [{"seconds": one, "characters": 38 + 7 * (index % 5), "at": f"2026-12-29T09:{10 + 2 * index}Z", "voiceEngine": engine, "version": "0.2.113",
             "windowInFront": True} for index, one in enumerate(times)]


def _facts(computer: dict, sound: tuple, speech: dict, apps: list, trouble: list, *, installed: str, who: dict) -> dict:
    ears, engine = speech["listener"], speech["voiceEngine"]
    return checked({
        "format": FORMAT, "createdAt": "2026-12-29T10:02Z", "computer": computer,
        "microphone": {"kind": sound[0], "allowed": "allowed", "soundComingIn": True},
        "detection": {"model": "Silero VAD", "runsOn": "processor", "threads": 1},
        "endOfTurn": {"mode": "open", "model": "Smart Turn v3", "runsOn": "processor", "threads": None, "sureAt": 0.9, "longestWaitSeconds": 6},
        "voiceId": who, "playback": {"kind": sound[1]}, "settings": _settings(ears, engine, speech.get("listenerThreads")),
        "fire": {"version": "0.2.113", "build": "7ddea87bf", "desktopApp": "0.2.110", "installed": installed, "lastUpdate": "worked",
                 "lastUpdateAt": "2026-12-28T17:20Z", "freeDiskGb": 212.4, "runningHours": 16.7},
        "speech": {"language": "en", "listenerModel": _models().get(ears), "voiceModel": _models().get(engine), **speech},
        "apps": apps, "trouble": trouble})


def _app(name: str, version: str, chats: int, seconds: float) -> dict:
    return {"name": name, "version": version, "state": "connected", "chats": chats, "lastListSeconds": seconds}


def _mac() -> dict:
    rows = [(2.3, .42, .01, .05, 2.9, 1.2, .06), (4.1, .38, .01, .06, 3.4, 1.3, .05), (1.2, .51, .01, .04, 2.2, 1.1, .06), (6.8, .4, .01, .07, 11.6, 1.2, .07),
            (3.0, .45, .01, .05, 3.1, 1.2, .06), (2.7, 6.02, .01, .05, 2.6, 1.4, .05), (5.5, None, None, .06, None, None, None), (2.2, .39, .01, .05, 2.8, 1.2, .06)]
    apps = [_app("Orca", "1.3.21", 41, .2), _app("Claude Code", "2.1.34", 212, .8), _app("Codex", "0.145.0", 96, .5), _app("OpenCode", "1.2.9", 8, .1),
            _app("Hermes", "0.9.4", 3, .1), _app("Pi", "0.60.2", 5, .1)]
    return _facts(
        {"maker": "Apple", "model": "Mac17,6", "processor": "Apple M5 Max", "architecture": "arm64", "cores": 18,
         "coreKinds": [{"kind": "Super", "cores": 6}, {"kind": "Performance", "cores": 12}], "threads": 18,
         "instructions": ["neon", "dotprod", "i8mm", "fp16", "bf16", "sme"], "busyPercent": 14, "memoryGb": 128, "memoryFreeGb": 97.3,
         "graphics": ["Apple M5 Max"], "system": "macOS", "systemVersion": "27.0", "power": "plugged in", "powerSaving": False},
        ("built in", "built in"),
        {"listener": "parakeet", "listenerLibrary": "mlx-audio", "listenerLibraryVersion": "0.4.1", "listenerRunsOn": "graphics", "voiceEngine": "chatterbox",
         "voice": "own recording", "voiceLibrary": "mlx-audio", "voiceLibraryVersion": "0.4.1", "voiceRunsOn": "graphics",
         "lastHeard": _sentences(rows, "parakeet", "chatterbox", modes={6: "dictation"}), "lastSpoken": _phrases([1.2, 1.3, 1.1, 1.2, .9, 1.2, 1.4, 1.2], "chatterbox"),
         "setupChecks": [{"name": "parakeet", "seconds": 3.1, "at": "2026-12-20T09:00Z", "version": "0.2.110"},
                         {"name": "chatterbox", "seconds": 9.4, "at": "2026-12-20T09:03Z", "version": "0.2.110"}]},
        apps, [], installed="app",
        who={"state": "on", "model": "ECAPA-TDNN", "runsOn": "processor", "strictness": .4, "turnedAway": 3, "turnedAwayAt": "2026-12-29T09:18Z"})


def _linux(computer: dict, words: list[float], apps: list, trouble: list, *, sound=("built in", "built in"), power: dict) -> dict:
    rows = [(2.0 + index / 2, .5 + index / 50, None, one, None if not apps else 3.2, None if not apps else .7, None if not apps else .09)
            for index, one in enumerate(words)]
    return _facts(
        {"architecture": "x86_64", "threads": 8, "instructions": ["avx2", "f16c", "fma", "avx_vnni"], "system": "Ubuntu", "systemVersion": "24.04",
         "kernel": "6.14.0-37", "desktop": "GNOME", "windowSystem": "wayland", **computer, **power}, sound,
        {"listener": "unified", "listenerLibrary": "libparakeet.so", "listenerLibraryDigest": "9f2c4be1a07d", "listenerRunsOn": "processor", "listenerThreads": 4,
         "voiceEngine": "kitten", "voice": None, "voiceLibrary": "onnxruntime", "voiceLibraryVersion": "1.23.2", "voiceRunsOn": "processor",
         "lastHeard": _sentences(rows, "unified", "kitten", behind={1}), "lastSpoken": _phrases([.7, .6, .8], "kitten") if apps else [], "setupChecks": []},
        apps, trouble, installed="deb", who={"state": "no recording"})


def worlds() -> dict:
    laptop = _linux({"maker": "Framework", "model": "Laptop 13 (AMD Ryzen 7040Series)", "processor": "AMD Ryzen 5 7640U with Radeon 760M Graphics", "cores": 6,
                     "threads": 12, "busyPercent": 38, "memoryGb": 30.7, "memoryFreeGb": 11.2, "graphics": ["AMD Radeon 760M"]},
                    [], [], [{"lastAt": "2026-12-29T09:40Z", "place": "fire_engine/app.py", "error": "TimeoutError", "count": 2}],
                    power={"power": "battery", "powerSaving": True}, sound=("USB", "Bluetooth"))
    thinkpad = _linux({"maker": "LENOVO", "model": "ThinkPad X1 Carbon Gen 13", "processor": "Intel(R) Core(TM) Ultra 5 226V", "cores": 8, "fastCores": 4,
                       "lowPowerCores": 4, "busyPercent": 21, "memoryGb": 15.3, "memoryFreeGb": 6.8, "graphics": ["Intel Arc Graphics 130V"]},
                      [1.2, 1.4, .9, 1.1, 3.8, 1.2], [_app("Claude Code", "2.1.34", 58, 1.4), _app("Codex", "0.145.0", 12, .7)], [],
                      power={"power": "plugged in", "powerSaving": False})
    return {name: {"id": "f" * 32, "destination": "https://support.invalid/fire", "report": support_text.report(facts)}
            for name, facts in (("mac", _mac()), ("laptop", laptop), ("thinkpad", thinkpad))}
