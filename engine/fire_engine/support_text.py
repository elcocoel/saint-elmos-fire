"""The report as a person reads it, made here and nowhere else: a Markdown text with a heading a group and one fact a line (the
shape of Ubuntu's own System Details Report): hardware, software, the voice loop step by step, a table of the last sentences with a
column a step, apps and errors. The page draws it, Send and Download take it. It is made from the facts the list let through
(``support_facts.checked``), and no other form of the facts is sent."""
from __future__ import annotations

import math
import re
from datetime import datetime
from statistics import median

from fire_engine.support_facts import UNKNOWN


NBSP = "\u00a0"  # keeps a table's row on one line


def _known(value) -> bool:
    return value is not None and value != UNKNOWN


def _seconds(value: float) -> str:
    """"0.05 seconds", "1.2 seconds", "12 seconds"."""
    shown = _number(value)
    return f"{shown} second{'' if shown == '1' else 's'}"


def _number(value: float) -> str:
    """Two digits are enough to see which step is slow; less than a hundredth is none."""
    return f"{value:.0f}" if value >= 10 else "0" if value < 0.005 else f"{value:.2g}" if value >= 0.1 else f"{value:.2f}"


def _middle(values: list) -> float | None:
    values = [value for value in values if _known(value)]
    return median(values) if values else None


def _when(moment: str) -> str:
    return moment if moment == UNKNOWN else f"{moment[:10]} {moment[11:16]} UTC"


def _day(moment: str) -> str:
    """The same in the table, where the year is the report's own: "29 Dec 09:24"."""
    if moment == UNKNOWN:
        return moment
    day = datetime.fromisoformat(moment[:10])
    return f"{day.day} {day:%b} {moment[11:16]}"


def _count(number, word: str) -> str:
    return f"{number} {word}{'' if number == 1 else 's'}"


def _box(box: str) -> str:
    """A listener or voice by the name Settings gives it, without its remark: "Parakeet"."""
    from fire_engine.voice_boxes import BOX_LIST
    return next((re.sub(r" \(.*\)$", "", one.label) for one in BOX_LIST if one.id == box), box)


def _part(name: str) -> str:
    """A processor's name without its marks: "Intel Core Ultra 5 226V"."""
    return " ".join(re.sub(r"\((?:R|TM|C)\)|\bCPU\b|@ [\d.]+ ?[GM]Hz", " ", name, flags=re.IGNORECASE).split())


def _memory(gb: float) -> str:
    """What is built in: Linux and Windows leave out what they keep for themselves (15.3 of 16)."""
    step = 2 if gb < 64 else 8
    return f"{gb if gb == int(gb) else math.ceil(gb / step) * step:g} GB"


def _group(facts: dict, name: str) -> dict:
    return facts[name] if isinstance(facts.get(name), dict) else {}


def _hardware(facts: dict) -> list:
    at = _group(facts, "computer").get
    maker, model, cores = at("maker"), at("model"), at("cores")
    maker = maker.capitalize() if _known(maker) and re.fullmatch(r"[A-Z]{5,}", maker) else maker
    named = model if not _known(maker) or _known(model) and model.lower().startswith(maker.lower()) else f"{maker} {model}"
    kinds = [f"{one['cores']} {one['kind']}" for one in at("coreKinds")] if isinstance(at("coreKinds"), list) else \
        [f"{at(name)} {word}" for name, word in (("fastCores", "fast"), ("lowPowerCores", "low power")) if _known(at(name))]
    more = f" ({', '.join(kinds)})" if kinds else ""
    return [("Model", named), ("Processor", _part(at("processor")) if _known(at("processor")) else UNKNOWN),
            ("Cores", f"{cores}{more}"), ("Threads", at("threads")), ("Architecture", at("architecture")),
            ("Instructions", at("instructions")), ("Memory", _memory(at("memoryGb")) if _known(at("memoryGb")) else UNKNOWN),
            ("Free memory", _gb(at("memoryFreeGb"))), ("Graphics", at("graphics")), ("Power", at("power")),
            ("Power saving", at("powerSaving")), ("Busy", f"{at('busyPercent')}%" if _known(at("busyPercent")) else UNKNOWN)]


def _gb(value) -> str:
    return f"{value} GB" if _known(value) else UNKNOWN


def _software(facts: dict) -> list:
    at, ours = _group(facts, "computer").get, _group(facts, "fire").get
    return [("System", " ".join(str(one) for one in (at("system"), at("systemVersion")) if _known(one)) or UNKNOWN), ("Kernel", at("kernel")),
            ("Desktop", at("desktop")), ("Window system", at("windowSystem")),
            ("Fire", ours("version")), ("Build", ours("build")), ("Desktop app", ours("desktopApp")), ("Installed as", ours("installed")),
            ("Last update", ours("lastUpdate")), ("Updated", _when(ours("lastUpdateAt")) if ours("lastUpdateAt") else None),
            ("Free disk", _gb(ours("freeDiskGb"))),
            ("Running", f"{ours('runningHours')} hours" if _known(ours("runningHours")) else UNKNOWN)]


def _runs(at) -> list:
    return [("Runs on", at("runsOn")), ("Threads", at("threads"))]


def _library(at, who: str) -> str:
    return " ".join(str(at(name)) for name in (f"{who}Library", f"{who}LibraryVersion", f"{who}LibraryDigest") if at(name) is not None)


def _took(rows: list[dict], name: str) -> str | None:
    """The middle one of the last times, and the span they are in: "0.05 seconds (0.04 to 0.31)"."""
    times = [row[name] for row in rows if _known(row.get(name))]
    if not times:
        return None
    return _seconds(median(times)) + (f" ({_number(min(times))} to {_number(max(times))})" if _number(min(times)) != _number(max(times)) else "")


def _checks(speech: dict, box) -> list:
    return [("Setup’s check", f"{_seconds(one['seconds']) if _known(one['seconds']) else UNKNOWN}, Fire {one['version']}, {_when(one['at'])}")
            for one in speech.get("setupChecks") or [] if one["name"] == box]


def _phrases(rows: list[dict]) -> list:
    """The last phrases, a line for each voice engine and version of Fire they were made with."""
    groups: dict[tuple, list[dict]] = {}
    for row in rows:
        groups.setdefault((row["voiceEngine"], row["version"]), []).append(row)
    out = []
    for (box, version), some in groups.items():
        days = sorted({row["at"][:10] for row in some if _known(row["at"])})
        behind = sum(row["windowInFront"] is False for row in some)
        out.append((f"Last {_count(len(some), 'phrase')}", ", ".join(filter(None, (
            _took(some, "seconds") or UNKNOWN, f"{_number(_middle([row['characters'] for row in some]) or 0)} characters",
            _box(box) if _known(box) else UNKNOWN, f"Fire {version}", " to ".join(dict.fromkeys((days[0], days[-1]))) if days else None,
            f"window behind for {behind}" if behind else None)))))
    return out


def _loop(facts: dict) -> list[tuple[str, list]]:
    """The steps, in the order they happen."""
    ear, turn, who, speech = (_group(facts, name).get for name in ("microphone", "endOfTurn", "voiceId", "speech"))
    detects = _group(facts, "detection").get
    said, rows = _group(facts, "speech"), speech("lastHeard") or []
    rows = rows if isinstance(rows, list) else []
    phrases = speech("lastSpoken") if isinstance(speech("lastSpoken"), list) else []
    played = [row for row in rows if _known(row.get("playbackSeconds"))]
    ends = [row["endOfTurnBy"] for row in rows if _known(row.get("endOfTurnBy"))]
    listener, engine = speech("listener") or UNKNOWN, speech("voiceEngine") or UNKNOWN
    return [
        ("Microphone", [("Permission", ear("allowed") or UNKNOWN), ("Sound coming in", UNKNOWN if ear("soundComingIn") is None else ear("soundComingIn")),
                        ("Connected", ear("kind") or UNKNOWN)]),
        ("Hearing speech", [("Model", detects("model") or UNKNOWN), *_runs(detects)]),
        ("End of turn", [("Model", turn("model") or UNKNOWN), *_runs(turn), ("Mode", _MODES.get(turn("mode"), UNKNOWN)), ("Sure at", turn("sureAt")),
                         ("Longest wait", _seconds(turn("longestWaitSeconds")) if _known(turn("longestWaitSeconds")) else UNKNOWN),
                         ("Waited", _took(rows, "endOfTurnSeconds") or UNKNOWN),
                         ("Decided by", ", ".join(f"{word} {ends.count(word)}" for word in dict.fromkeys(ends)) or UNKNOWN)]),
        ("Voice ID", [("Voice ID", who("state") or UNKNOWN), *([] if who("state") != "on" else [
            ("Model", who("model")), ("Runs on", who("runsOn")), ("Strictness", who("strictness")), ("Seconds", _took(rows, "voiceIdSeconds") or UNKNOWN),
            ("Turned away", who("turnedAway")), ("Last turned away", _when(who("turnedAwayAt")) if who("turnedAwayAt") else None)])]),
        ("Speech to text", [("Listener", _box(listener)), ("Language", speech("language") or UNKNOWN), ("Model", speech("listenerModel") or UNKNOWN),
                            ("Library", _library(speech, "listener") or UNKNOWN), ("Runs on", speech("listenerRunsOn") or UNKNOWN),
                            ("Threads", speech("listenerThreads")),
                            ("Seconds", _took([row for row in rows if row["listener"] == listener], "wordsSeconds") or UNKNOWN), *_checks(said, listener)]),
        ("Answer", [("To the first sound", _took(rows, "answerSeconds") or UNKNOWN), ("The agent’s part", _took(rows, "agentSeconds") or UNKNOWN)]),
        ("Text to speech", [("Voice engine", _box(engine)), ("Voice", speech("voice") or UNKNOWN), ("Model", speech("voiceModel") or UNKNOWN),
                            ("Library", _library(speech, "voice") or UNKNOWN), ("Runs on", speech("voiceRunsOn") or UNKNOWN),
                            *(_phrases(phrases) or [("Seconds", UNKNOWN)]), *_checks(said, engine)]),
        ("Playback", [("Speaker", _group(facts, "playback").get("kind") or UNKNOWN), ("From ready to heard", _took(rows, "playbackSeconds") or UNKNOWN),
                      ("Gaps", sum(row["gaps"] for row in played if _known(row.get("gaps"))) if played else UNKNOWN),
                      ("Cut off", sum(_known(row.get("stoppedBy")) for row in rows) if played else UNKNOWN)])]


#: The table: a column a step, in the loop's order, each in seconds; the asks for the end of turn are a number of times.
_STEPS = (("Length", "soundSeconds"), ("End of turn", "endOfTurnSeconds"), ("Asks", "endOfTurnAsks"), ("One ask", "endOfTurnAskSeconds"),
          ("Voice ID", "voiceIdSeconds"), ("Waited", "waitedSeconds"),
          ("Speech to text", "wordsSeconds"), ("Agent", "agentSeconds"), ("Text to speech", "voiceSeconds"),
          ("Playback", "playbackSeconds"), ("To first sound", "answerSeconds"))
_MODES = {"open": "hands-free", "push-to-talk": "push to talk", "dictation": "dictation"}
_STOPPED = {"barge": "talked over", "operator": "stopped"}


def _cell(row: dict, name: str) -> str:
    if not _known(row.get(name)):
        return "–"
    # One ask is measured against the 0.032 seconds of sound it is asked for: two digits don't tell those apart.
    return f"{row[name]:.3f}" if name == "endOfTurnAskSeconds" else _number(row[name])


def _sentences(speech: dict) -> list[str]:
    """The last sentences, the newest first. A dash: that step had no part in it, or Fire has no time of it."""
    rows = speech.get("lastHeard")
    if not isinstance(rows, list):
        return ["Unknown"]
    if not rows:
        return ["None"]
    lines = []
    for row in reversed(rows):
        used = " and ".join(_box(row[name]) for name in ("listener", "voiceEngine") if _known(row.get(name)))
        notes = [_MODES.get(row["mode"], "mode unknown") if row["mode"] != "open" else None, "window behind" if row["windowInFront"] is False else None,
                 _count(row["gaps"], "gap") if _known(row.get("gaps")) and row["gaps"] else None, _STOPPED.get(row.get("stoppedBy")),
                 "longest wait" if row.get("endOfTurnBy") == "longest wait" else None]
        lines.append([_day(row["at"]), *(_cell(row, name) for _, name in _STEPS),
                      used or UNKNOWN, row["version"], ", ".join(filter(None, notes)) or "–"])
    heads = ["UTC", *(name for name, _ in _STEPS), "With", "Fire", "Notes"]
    return ["Seconds, newest first.", "", *(f"| {' | '.join(line)} |" for line in (heads, ["---"] * len(heads))),
            *(f"| {' | '.join(str(cell).replace(' ', NBSP) for cell in line)} |" for line in lines)]


def _setting(one: dict) -> tuple:
    """Fire's own rules for this part here: "End of turn: processor, 1 thread, stop"."""
    label = _box(one["part"])
    return label if label != one["part"] else label.replace("-", " ").capitalize().replace("Voice id", "Voice ID"), ", ".join(filter(None, (
        one["runsOn"], _count(one["threads"], "thread") if "threads" in one else None, one.get("waits"), one.get("build"))))


def _app(one: dict) -> tuple:
    line = [one["state"], f"version {one['version']}", f"chats {one['chats']}"]
    if "lastListSeconds" in one:
        line.append(f"list in {one['lastListSeconds']} seconds" if _known(one["lastListSeconds"]) else "list time unknown")
    if "lastListFault" in one:
        line.append(f"list failed ({one['lastListFault']})")
    if faults := [one[name] for name in ("lastFault", "lastFaultType") if name in one]:
        line.append(f"last fault {' '.join(faults)}" + (f" {_when(one['lastFaultAt'])}" if "lastFaultAt" in one else ""))
    return one["name"], ", ".join(line)


def _error(one: dict) -> tuple:
    return one["error"], f"`{one['place']}`, {_count(one['count'], 'time')}, last {_when(one['lastAt'])}"


def _said(value) -> str:
    return ("yes" if value else "no") if isinstance(value, bool) else ", ".join(map(str, value)) or "none" if isinstance(value, list) else str(value)


def _lines(rows: list) -> list[str]:
    """One fact a line; one line for all of them when none is known."""
    rows = [(label, _said(value)) for label, value in rows if value is not None]
    if rows and all(value == UNKNOWN for _, value in rows):
        return ["Unknown"]
    return [f"- **{label}:** {value}" for label, value in rows] or ["None"]


def _many(rows, read) -> list[str]:
    return _lines([read(one) for one in rows]) if isinstance(rows, list) else ["Unknown"]


def report(facts: dict) -> str:
    """Every fact there is, in a line of its own, and the last sentences as a table."""
    parts = [("# Fire report", _lines([("Made", _when(facts.get("createdAt") or UNKNOWN))])),
             ("## Hardware", _lines(_hardware(facts)) if _group(facts, "computer") else ["Unknown"]),
             ("## Software", _lines(_software(facts))), ("## Voice", []),
             *((f"### {name}", _lines(rows)) for name, rows in _loop(facts)),
             ("## Settings", _many(facts.get("settings"), _setting)),
             ("## Last sentences", _sentences(_group(facts, "speech"))),
             ("## Apps", _many(facts.get("apps"), _app)), ("## Errors", _many(facts.get("trouble"), _error))]
    return "\n\n".join("\n\n".join(filter(None, (heading, "\n".join(lines)))) for heading, lines in parts) + "\n"
