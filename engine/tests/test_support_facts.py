"""The facts of the report a person can send (fire_engine/support_facts.py): only what the list names, never a private word
whatever its sources hold, and this computer's facts as the Mac, Windows and Linux tell them."""
from __future__ import annotations

import asyncio
import json
import os
from types import SimpleNamespace as Fake

import pytest

from fire_engine import computer_facts, speech_numbers, support_facts, trouble
from fire_engine.homes.supervisor import Home

#: Everything a report may hold, written out. A new fact is a decision: it goes here and in ALLOWED, and in what the user is told.
FACTS = """
format createdAt
computer.maker computer.model computer.processor computer.architecture computer.cores computer.fastCores computer.lowPowerCores
computer.threads computer.instructions computer.busyPercent computer.memoryGb computer.memoryFreeGb computer.graphics
computer.system computer.systemVersion computer.kernel computer.desktop computer.windowSystem
fire.version fire.build fire.desktopApp fire.installed fire.lastUpdate fire.lastUpdateAt fire.freeDiskGb fire.runningHours
speech.listener speech.listenerModel speech.listenerLibrary speech.listenerLibraryVersion speech.listenerLibraryDigest
speech.listenerRunsOn speech.listenerThreads speech.voiceEngine speech.voice speech.voiceModel speech.voiceLibrary
speech.voiceLibraryVersion speech.voiceRunsOn speech.lastHeard.soundSeconds speech.lastHeard.waitedSeconds
speech.lastHeard.wordsSeconds speech.lastHeard.answerSeconds speech.lastSpokenSeconds
apps.name apps.version apps.state apps.chats apps.lastListSeconds apps.lastListFault apps.lastFault apps.lastFaultType apps.lastFaultAt
trouble.lastAt trouble.place trouble.error trouble.count
""".split()

SPOKEN = "tell Marjatta the merger is off"
PERSON, FOLDER = "marjatta", "/home/marjatta/Divorce papers"
#: A made-up key in a real one's shape, put together here: no file in this repo holds one, not even a false one.
KEY = "-".join(("sk", "live", "9fJx27QmZpLr55TnVbWc81"))
PRIVATE = [SPOKEN, PERSON, "Marjatta Virtanen", FOLDER, "C:\\Users\\marjatta\\Divorce papers", KEY, "marjatta@example.com",
           "https://intranet.example.com/plan", "192.168.4.77", "marjattas-laptop.local", "PF4XK2M9", "a4:83:e7:2b:11:90"]
#: What must not be found in a report, in any spelling: the parts that give a private thing away.
GIVEAWAYS = ["marjatta", "merger", "divorce", "virtanen", "sk-live", "9fjx", "example.com", "intranet", "192.168", "pf4xk2m9", "a4:83"]


def named(value, at="") -> set[str]:
    if isinstance(value, dict):
        return set().union(*(named(one, f"{at}.{name}".strip(".")) for name, one in value.items())) if value else set()
    if isinstance(value, (list, tuple)):
        return set().union(*(named(one, at) for one in value)) if value else {at}
    return {at}


def safe(report) -> None:
    said = json.dumps(report, ensure_ascii=False).lower()
    assert [word for word in GIVEAWAYS if word in said] == []


def write(root, path, text):
    file = root / path
    file.parent.mkdir(parents=True, exist_ok=True)
    file.write_text(text, encoding="utf-8")


@pytest.fixture
def fire(tmp_path, monkeypatch):
    """A Fire whose every source is full of private things."""
    root, state, logs = tmp_path / "Fire", tmp_path / "state", tmp_path / "logs"
    for folder in (root, state):
        folder.mkdir()
    log = f"""2026-12-20 09:00:00,100 INFO fire_engine.voice_pipeline: STT #3 (0.17s): {SPOKEN}
INFO:     Started server process [101]
2026-12-20 09:01:00,100 ERROR fire_engine.app: {KEY} at {FOLDER}
Traceback (most recent call last):
  File "{FOLDER}/engine/fire_engine/marjatta.py", line 5, in marjatta
  File "/opt/Fire/engine/fire_engine/app.py", line 12, in {PERSON}
    raise ValueError("{SPOKEN}")
ValueError: {SPOKEN} in {FOLDER}
2026-12-20 09:02:00,100 ERROR {PERSON}.secrets: {KEY}
2026-12-20 09:03:00,100 INFO fire_engine.app: next
Traceback (most recent call last):
  File "/opt/Fire/engine/fire_engine/doors.py", line 7, in x
MarjattaError: {KEY}
INFO:     Started server process [202]
"""
    write(logs, "engine.log", log)
    write(root, "logs/codex.log", log)
    write(root, "payload/versions.json", json.dumps({"current": FOLDER, "good": PERSON, "previous": KEY, "sequence": PERSON}))
    monkeypatch.setenv("FIRE_DIR", str(root))
    monkeypatch.setenv("FIRE_LOG_DIR", str(logs))
    monkeypatch.setenv("FIRE_PAYLOAD_VERSION", FOLDER)
    monkeypatch.setenv("FIRE_SHELL_VERSION", f"0.2.112-{PERSON}")
    monkeypatch.setattr(support_facts, "_account_names", lambda: {PERSON})
    monkeypatch.setattr(computer_facts, "computer", lambda: {
        "maker": FOLDER, "model": f"{PERSON} PC", "processor": KEY, "architecture": PERSON, "cores": SPOKEN, "threads": 8,
        "instructions": ["avx2", PERSON], "graphics": ["marjatta@example.com", "192.168.4.77"], "system": "a4:83:e7:2b:11:90",
        "systemVersion": PERSON, "desktop": f"{PERSON}:{KEY}", "windowSystem": PERSON, "hostname": "marjattas-laptop"})
    speech_numbers.heard.clear(), speech_numbers.spoken.clear()
    speech_numbers.note_heard(speech_numbers.Heard(2.5, 0.01, 12.2, 1.0, 15.0), PERSON)
    speech_numbers.note_spoken(0.4)
    summary = {"title": SPOKEN, "workingDirectory": FOLDER}
    link = Fake(sessions={KEY: summary, FOLDER: summary}, client=Fake(profile={"home": {"version": f"0.145.0 {PERSON}"}}))
    own = Home(f"{PERSON}-agent", entry={"name": "Marjatta Virtanen"}, state="connected", link=link, detail=FOLDER,
               last_error={"text": f"TimeoutError: {SPOKEN} {KEY} timed out", "at": "2026-12-20T09:05:00Z"})
    known = Home("codex", entry={"name": f"Codex of {PERSON}"}, state="unreachable", cause="silent", reason=SPOKEN, detail=f"MarjattaError {KEY}",
                 listing={"seconds": 30.02, "failed": "TimeoutError"})
    yield Fake(state=Fake(chat_voices=Fake(state_root=state), orca_home=None, world_homes=Fake(homes={"a": own, "codex": known})))
    speech_numbers.heard.clear(), speech_numbers.spoken.clear()
    speech_numbers.pipeline = None


def test_no_private_word_comes_through_from_any_source(fire):
    report = asyncio.run(support_facts.report(fire))
    safe(report)
    # The facts beside them do.
    codex = next(app for app in report["apps"] if app["name"] == "Codex")
    assert codex == {"name": "Codex", "version": "unknown", "state": "unreachable", "chats": "unknown", "lastListSeconds": 30.02,
                     "lastListFault": "TimeoutError", "lastFault": "Didn’t answer"}
    other = next(app for app in report["apps"] if app["name"] == "another app")
    assert other["chats"] == 2 and other["version"] == "0.145.0" and other["lastFaultType"] == "TimeoutError"
    assert report["fire"]["desktopApp"] == "0.2.112" and report["fire"]["build"] == "unknown"
    assert report["speech"]["lastHeard"] == [{"soundSeconds": 2.5, "waitedSeconds": 0.01, "wordsSeconds": 12.2, "answerSeconds": 15.0}]
    found = {(one["place"], one["error"], one["count"]) for one in report["trouble"]}
    assert found == {("fire_engine/app.py:12", "ValueError", 2), ("fire_engine/doors.py:7", trouble.OTHER, 2),
                     ("fire_engine/__main__.py", trouble.CRASH, 2)}


def test_each_fact_refuses_every_private_thing():
    def leaves(allowed, at=""):
        if isinstance(allowed, dict):
            for name, one in allowed.items():
                yield from leaves(one, f"{at}.{name}".strip("."))
        elif isinstance(allowed, list):
            yield from leaves(allowed[0], at)
        else:
            yield at, allowed
    # A maker's name for a part is any short text: what a sentence could look like never reaches it (firmware is its only source).
    free = {"computer.maker", "computer.model", "computer.processor", "computer.graphics", "computer.system"}
    for at, check in leaves(support_facts.ALLOWED):
        for private in PRIVATE:
            if at in free and private in (SPOKEN, PERSON, "Marjatta Virtanen", "marjattas-laptop.local", "PF4XK2M9"):
                continue
            safe([support_facts.checked(private, check)])


def test_a_new_fact_is_on_the_list_or_the_test_fails(fire, monkeypatch):
    assert named(support_facts.ALLOWED) == set(FACTS)
    raw = asyncio.run(support_facts.read(fire))
    assert named(raw) - set(FACTS) == {"computer.hostname"}  # the fixture's own stranger, which the report leaves out:
    assert named(support_facts.checked(raw)) <= set(FACTS)
    # And what this computer really answers is all on the list.
    monkeypatch.undo()
    assert named({"computer": computer_facts.computer()}) <= set(FACTS)


def test_a_source_that_fails_leaves_its_facts_unknown_and_the_rest_there(fire, monkeypatch):
    def broken():
        raise OSError(FOLDER)
    monkeypatch.setattr(computer_facts, "computer", broken)
    report = asyncio.run(support_facts.report(fire))
    assert report["computer"] == "unknown" and report["fire"]["desktopApp"] == "0.2.112"
    safe(report)


@pytest.mark.parametrize("text, said", [
    ("0.145.0-alpha.3", "0.145.0-alpha.3"), ("2.1.34 (Claude Code)", "2.1.34"), ("v24.4", "24.4"), ("41", "41"), ("1.2.3-marjatta", "1.2.3"),
    ("192.168.4.77", None), ("marjatta", None), ("", None), (None, None)])
def test_a_version_is_its_number(text, said):
    assert support_facts.version(text) == said


def test_the_last_update_as_each_desktop_app_keeps_it(tmp_path):
    root = tmp_path / "payload"
    root.mkdir()
    assert support_facts.last_update(root) == {"lastUpdate": None, "lastUpdateAt": None}
    for name in ("one", "two"):
        (root / name).mkdir()

    def kept(**state):
        write(root, "versions.json", json.dumps(state))
        return support_facts.last_update(root)["lastUpdate"]
    # Windows and Linux: versions.json (apps/desktop/payload.cjs)
    assert kept(current="one") == "none yet" and kept(current="one", good="one") == "none yet"
    assert kept(current="two", good="one", sequences={"two": 2}, sequence=2) == "not yet confirmed"
    assert kept(current="two", good="two", previous="one", sequences={"two": 2}, sequence=2) == "worked"
    assert kept(current="one", good="one", previous="one", sequences={"one": 1}, sequence=1, blame=2) == "went back"
    assert kept(current="one", good="one", previous="one", sequences={"one": 1, "two": 2}, sequence=2) == "went back"
    # The Mac: links (apps/mac/Sources/Payloads.swift)
    (root / "versions.json").unlink()
    if not hasattr(os, "symlink"):
        return
    os.symlink("two", root / "current")
    os.symlink("one", root / "last-good")
    assert support_facts.last_update(root)["lastUpdate"] == "not yet confirmed"
    (root / "last-good").unlink()
    os.symlink("two", root / "last-good")
    os.symlink("one", root / "previous")
    assert support_facts.last_update(root)["lastUpdate"] == "worked"
    write(root, "rejected", "three\n")
    assert support_facts.last_update(root)["lastUpdate"] == "went back"


# ── this computer, as each system tells it ──────────────────────────────────────────


def test_a_linux_laptop(tmp_path, monkeypatch):
    monkeypatch.setattr(computer_facts, "_system", lambda: "linux")
    monkeypatch.setattr(computer_facts, "ROOT", tmp_path)
    for name, text in {"sys_vendor": "LENOVO", "product_family": "ThinkPad X1 Carbon Gen 13", "product_version": "ThinkPad X1 Carbon Gen 13",
                       "product_name": "21NSCTO1WW", "product_serial": "PF4XK2M9"}.items():
        write(tmp_path, f"sys/class/dmi/id/{name}", text + "\n")
    write(tmp_path, "proc/cpuinfo", "processor\t: 0\nmodel name\t: Intel(R) Core(TM) Ultra 7 258V\nflags\t\t: fpu sse4_2 avx avx2 fma f16c avx_vnni\n")
    write(tmp_path, "etc/os-release", 'PRETTY_NAME="Ubuntu 24.04.3 LTS"\nNAME="Ubuntu"\nVERSION_ID="24.04"\n')
    for cpu in range(8):
        write(tmp_path, f"sys/devices/system/cpu/cpu{cpu}/topology/core_id", str(cpu * 4))
        write(tmp_path, f"sys/devices/system/cpu/cpu{cpu}/topology/physical_package_id", "0")
    write(tmp_path, "sys/devices/cpu_atom/cpus", "4-7\n")
    monkeypatch.setattr(computer_facts, "_run", lambda *argv: "00:02.0 VGA compatible controller: Intel Corporation Lunar Lake [Intel Arc Graphics 130V / 140V] (rev 04)\n")
    monkeypatch.setattr(computer_facts.platform, "release", lambda: "6.14.0-37-generic")
    monkeypatch.setenv("XDG_CURRENT_DESKTOP", "ubuntu:GNOME")
    monkeypatch.setenv("XDG_SESSION_TYPE", "wayland")
    stats = iter(["cpu  100 0 100 800 0 0 0 0 0 0\n", "cpu  160 0 140 900 0 0 0 0 0 0\n"])
    monkeypatch.setattr(computer_facts.time, "sleep", lambda _s: write(tmp_path, "proc/stat", next(stats)))
    write(tmp_path, "proc/stat", next(stats))
    told = support_facts.checked({"computer": computer_facts.computer()})["computer"]
    assert {**told, "memoryGb": 0, "memoryFreeGb": 0, "architecture": "", "threads": 0} == {
        "maker": "LENOVO", "model": "ThinkPad X1 Carbon Gen 13, 21NSCTO1WW", "processor": "Intel(R) Core(TM) Ultra 7 258V",
        "architecture": "", "cores": 8, "fastCores": 4, "lowPowerCores": 4, "threads": 0, "busyPercent": 50,
        "instructions": ["sse4_2", "avx", "f16c", "fma", "avx2", "avx_vnni"], "memoryGb": 0, "memoryFreeGb": 0,
        "graphics": ["Intel Corporation Lunar Lake [Intel Arc Graphics 130V or 140V]"], "system": "Ubuntu", "systemVersion": "24.04",
        "kernel": "6.14.0-37", "desktop": "GNOME", "windowSystem": "wayland"}


def test_a_windows_laptop(monkeypatch):
    monkeypatch.setattr(computer_facts, "_system", lambda: "windows")
    registry = {"SystemManufacturer": "LENOVO", "SystemFamily": "ThinkPad X1 Carbon Gen 13", "SystemProductName": "21NSCTO1WW"}
    monkeypatch.setattr(computer_facts, "_registry", lambda key, value: registry.get(value, "Intel(R) Arc(TM) 140V GPU" if key.endswith("0000") else ""))
    monkeypatch.setattr(computer_facts.desktop_platform, "windows_chip", lambda: "Intel(R) Core(TM) Ultra 7 258V")
    monkeypatch.setattr(computer_facts.platform, "release", lambda: "11")
    monkeypatch.setattr(computer_facts.platform, "version", lambda: "10.0.26200")
    record = lambda kind: (0).to_bytes(4, "little") + (48).to_bytes(4, "little") + bytes([1, kind]) + bytes(38)
    monkeypatch.setattr(computer_facts, "_windows_cores", lambda: computer_facts.core_records(record(1) * 4 + record(0) * 4))
    told = support_facts.checked({"computer": computer_facts.computer()})["computer"]
    assert (told["maker"], told["model"], told["processor"]) == ("LENOVO", "ThinkPad X1 Carbon Gen 13, 21NSCTO1WW", "Intel(R) Core(TM) Ultra 7 258V")
    assert (told["cores"], told["fastCores"], told["lowPowerCores"]) == (8, 4, 4)
    assert told["graphics"] == ["Intel(R) Arc(TM) 140V GPU"] and (told["system"], told["systemVersion"]) == ("Windows 11", "10.0.26200")
    assert "desktop" not in told and "windowSystem" not in told


def test_a_computer_that_tells_nothing_is_unknown_and_never_an_error(tmp_path, monkeypatch):
    monkeypatch.setattr(computer_facts, "ROOT", tmp_path)
    monkeypatch.setattr(computer_facts, "_run", lambda *argv: "")
    monkeypatch.setattr(computer_facts, "_registry", lambda key, value: "")
    monkeypatch.setattr(computer_facts.desktop_platform, "linux_chip", lambda: "")
    monkeypatch.setattr(computer_facts.desktop_platform, "windows_chip", lambda: None)
    for system in ("mac", "windows", "linux"):
        monkeypatch.setattr(computer_facts, "_system", lambda system=system: system)
        told = support_facts.checked({"computer": computer_facts.computer()})["computer"]
        assert told["model"] == told["processor"] == told["cores"] == told["graphics"] == "unknown", system


# ── errors and crashes ──────────────────────────────────────────────────────────────


def test_one_trouble_seen_twice_in_a_row_is_counted_once_per_time():
    trace = 'Traceback (most recent call last):\n  File "engine/fire_engine/homes/client.py", line 191, in request\nConnectionError\n'
    chained = trace + "\nDuring handling of the above exception, another exception occurred:\n\n" + trace.replace("client.py", "layers.py").replace("ConnectionError", "RuntimeError: x")
    stamp = "2026-12-20 09:00:00,100 ERROR fire_engine.app_usage: no\n"
    found = trouble.counted(trouble.read(stamp + chained + stamp + trace))
    assert [(one["place"], one["error"], one["count"]) for one in found] == [
        ("fire_engine/homes/layers.py:191", "RuntimeError", 1), ("fire_engine/homes/client.py:191", "ConnectionError", 1)]


def test_the_running_engine_and_one_that_closed_are_no_crash():
    log = "INFO:     Started server process [1]\nINFO:     Finished server process [1]\nINFO:     Started server process [2]\nINFO:     Started server process [3]\n"
    assert [one["error"] for one in trouble.read(log, running=3)] == [trouble.CRASH]
    assert trouble.read(log.replace("[2]", "[3]"), running=3) == []
