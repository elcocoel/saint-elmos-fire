"""The facts of the report a person can send (fire_engine/support_facts.py): only what the list names, never a private word
whatever its sources hold, and this computer's facts as the Mac, Windows and Linux tell them."""
from __future__ import annotations

import asyncio
import json
import os
from types import SimpleNamespace as Fake

import pytest

import made_up_machines
from fire_engine import computer_facts, speech_numbers, support_facts, this_machine, trouble
from fire_engine.homes.supervisor import Home

#: Everything a report may hold, written out. A new fact is a decision: it goes here and in ALLOWED, and in what the user is told.
FACTS = """
format createdAt
computer.maker computer.model computer.processor computer.architecture computer.cores computer.fastCores computer.lowPowerCores
computer.coreKinds.kind computer.coreKinds.cores
computer.threads computer.instructions computer.busyPercent computer.memoryGb computer.memoryFreeGb computer.graphics
computer.system computer.systemVersion computer.kernel computer.desktop computer.windowSystem computer.power computer.powerSaving
microphone.kind microphone.allowed microphone.soundComingIn
detection.model detection.runsOn detection.threads
endOfTurn.mode endOfTurn.model endOfTurn.runsOn endOfTurn.threads endOfTurn.sureAt endOfTurn.longestWaitSeconds
voiceId.state voiceId.model voiceId.runsOn voiceId.strictness voiceId.turnedAway voiceId.turnedAwayAt
playback.kind
settings.part settings.runsOn settings.threads settings.waits settings.build
fire.version fire.build fire.desktopApp fire.installed fire.lastUpdate fire.lastUpdateAt fire.freeDiskGb fire.runningHours
speech.listener speech.language speech.listenerModel speech.listenerLibrary speech.listenerLibraryVersion speech.listenerLibraryDigest
speech.listenerRunsOn speech.listenerThreads speech.voiceEngine speech.voice speech.voiceModel speech.voiceLibrary
speech.voiceLibraryVersion speech.voiceRunsOn
speech.lastHeard.soundSeconds speech.lastHeard.waitedSeconds speech.lastHeard.wordsSeconds speech.lastHeard.voiceIdSeconds
speech.lastHeard.mode speech.lastHeard.endOfTurnSeconds speech.lastHeard.endOfTurnBy speech.lastHeard.endOfTurnAsks speech.lastHeard.endOfTurnAskSeconds speech.lastHeard.agentSeconds
speech.lastHeard.voiceSeconds speech.lastHeard.answerSeconds speech.lastHeard.playbackSeconds speech.lastHeard.gaps
speech.lastHeard.stoppedBy speech.lastHeard.at speech.lastHeard.listener speech.lastHeard.voiceEngine speech.lastHeard.version
speech.lastHeard.windowInFront
speech.lastSpoken.seconds speech.lastSpoken.characters speech.lastSpoken.at speech.lastSpoken.voiceEngine speech.lastSpoken.version
speech.lastSpoken.windowInFront
speech.setupChecks.name speech.setupChecks.seconds speech.setupChecks.at speech.setupChecks.version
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


def read_the_processors(monkeypatch, root, system):
    """The one reading of the processors (this_machine.py), of a made-up machine that says what is in ``root`` and no more."""
    for name, stand_in in {"_system": lambda: system, "ROOT": root, "_sysctl": lambda _name: "", "_windows": lambda: None}.items():
        monkeypatch.setattr(this_machine, name, stand_in)
    monkeypatch.setattr(this_machine, "this", this_machine.read)


def forget():
    for kept in (speech_numbers.heard, speech_numbers.spoken, speech_numbers.checks, speech_numbers.turned_away):
        kept.clear()
    speech_numbers.pipeline = None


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
    monkeypatch.setattr(support_facts, "version_began", lambda _payloads: "2026-12-20T00:00Z")
    monkeypatch.setattr(computer_facts, "sound_devices", lambda: {"microphone": "Marjatta’s AirPods", "speaker": PERSON})
    monkeypatch.setattr(computer_facts, "microphone_allowed", lambda: SPOKEN)
    forget()
    speech_numbers.note_heard(speech_numbers.Heard(2.5, 0.01, 12.2, 1.0, mode=SPOKEN, end_s=0.3, end_by=PERSON, answer_s=15.0), PERSON)
    speech_numbers.note_spoken(0.4, PERSON, 31)
    speech_numbers.note_check(PERSON, 3.0)
    summary = {"title": SPOKEN, "workingDirectory": FOLDER}
    link = Fake(sessions={KEY: summary, FOLDER: summary}, client=Fake(profile={"home": {"version": f"0.145.0 {PERSON}"}}))
    own = Home(f"{PERSON}-agent", entry={"name": "Marjatta Virtanen"}, state="connected", link=link, detail=FOLDER,
               last_error={"text": f"TimeoutError: {SPOKEN} {KEY} timed out", "at": "2026-12-20T09:05:00Z"})
    known = Home("codex", entry={"name": f"Codex of {PERSON}"}, state="unreachable", cause="silent", reason=SPOKEN, detail=f"MarjattaError {KEY}",
                 listing={"seconds": 30.02, "failed": "TimeoutError"})
    yield Fake(state=Fake(chat_voices=Fake(state_root=state), orca_home=None, world_homes=Fake(homes={"a": own, "codex": known})))
    forget()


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
    (heard,), (spoken,), (check,) = (report["speech"][name] for name in ("lastHeard", "lastSpoken", "setupChecks"))
    assert {**heard, "at": "", "listener": "", "version": ""} == {
        "soundSeconds": 2.5, "waitedSeconds": 0.01, "wordsSeconds": 12.2, "mode": "unknown", "endOfTurnSeconds": 0.3, "endOfTurnBy": "unknown",
        "answerSeconds": 15.0, "at": "", "listener": "", "version": "", "windowInFront": "unknown"}
    assert (spoken["seconds"], spoken["characters"], spoken["voiceEngine"], check["name"], check["seconds"]) == (0.4, 31, "unknown", "unknown", 3.0)
    assert report["microphone"] == {"kind": "unknown", "allowed": "unknown", "soundComingIn": "unknown"} and report["playback"] == {"kind": "unknown"}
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
    for name, text in {"AC/type": "Mains", "AC/online": "0", "BAT0/type": "Battery", "BAT0/status": "Discharging",
                       "hidpp_battery_0/type": "Battery", "hidpp_battery_0/scope": "Device", "hidpp_battery_0/status": "Discharging"}.items():
        write(tmp_path, f"sys/class/power_supply/{name}", text + "\n")
    read_the_processors(monkeypatch, tmp_path, "linux")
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
        "kernel": "6.14.0-37", "desktop": "GNOME", "windowSystem": "wayland",
        "power": "battery", "powerSaving": "unknown"}


def test_an_amd_processor_whose_name_has_a_slash_is_named(tmp_path, monkeypatch):
    monkeypatch.setattr(computer_facts, "_system", lambda: "linux")
    monkeypatch.setattr(computer_facts, "ROOT", tmp_path)
    write(tmp_path, "proc/cpuinfo", "model name\t: AMD Ryzen 5 7640U w/ Radeon 760M Graphics\n")
    told = support_facts.checked({"computer": {"processor": computer_facts.processor()}})["computer"]
    assert told["processor"] == "AMD Ryzen 5 7640U with Radeon 760M Graphics"


def test_a_windows_laptop(tmp_path, monkeypatch):
    monkeypatch.setattr(computer_facts, "_system", lambda: "windows")
    registry = {"SystemManufacturer": "LENOVO", "SystemFamily": "ThinkPad X1 Carbon Gen 13", "SystemProductName": "21NSCTO1WW"}
    monkeypatch.setattr(computer_facts, "_registry", lambda key, value: registry.get(value, "Intel(R) Arc(TM) 140V GPU" if key.endswith("0000") else ""))
    monkeypatch.setattr(computer_facts.desktop_platform, "windows_chip", lambda: "Intel(R) Core(TM) Ultra 7 258V")
    monkeypatch.setattr(computer_facts.platform, "release", lambda: "11")
    monkeypatch.setattr(computer_facts.platform, "version", lambda: "10.0.26200")
    monkeypatch.setattr(computer_facts, "_windows_power", lambda: (0, 1))
    made_up_machines.lay(monkeypatch, tmp_path, "intel, mixed, windows")
    told = support_facts.checked({"computer": computer_facts.computer()})["computer"]
    assert (told["maker"], told["model"], told["processor"]) == ("LENOVO", "ThinkPad X1 Carbon Gen 13, 21NSCTO1WW", "Intel(R) Core(TM) Ultra 7 258V")
    assert (told["cores"], told["fastCores"], told["lowPowerCores"]) == (8, 4, 4)
    assert told["graphics"] == ["Intel(R) Arc(TM) 140V GPU"] and (told["system"], told["systemVersion"]) == ("Windows 11", "10.0.26200")
    assert "desktop" not in told and "windowSystem" not in told
    assert (told["power"], told["powerSaving"]) == ("battery", True)
    monkeypatch.setattr(computer_facts, "_windows_power", lambda: (255, 0))
    assert computer_facts.power() == {"power": None, "powerSaving": False}


def test_a_macs_cores_have_the_names_the_system_gives_them(tmp_path, monkeypatch):
    made_up_machines.lay(monkeypatch, tmp_path, "apple, m5")
    assert computer_facts.cores() == {"cores": 18, "coreKinds": [{"kind": "Super", "cores": 6}, {"kind": "Performance", "cores": 12}]}
    read_the_processors(monkeypatch, tmp_path, "mac")
    assert computer_facts.cores() == {"cores": None}


@pytest.mark.parametrize("batt, settings, said", [
    ("Now drawing from 'AC Power'\n", " lowpowermode         0\n", ("plugged in", False)),
    ("Now drawing from 'Battery Power'\n -InternalBattery-0 41%; discharging", " powermode            1\n", ("battery", True)),
    ("Now drawing from 'AC Power'\n", " powermode            2\n", ("plugged in", False)), ("", "", (None, None))])
def test_a_macs_power(monkeypatch, batt, settings, said):
    monkeypatch.setattr(computer_facts, "_system", lambda: "mac")
    monkeypatch.setattr(computer_facts, "_run", lambda *argv: batt if argv[-1] == "batt" else settings)
    assert tuple(computer_facts.power().values()) == said


def test_a_linux_computers_power(tmp_path, monkeypatch):
    monkeypatch.setattr(computer_facts, "_system", lambda: "linux")
    monkeypatch.setattr(computer_facts, "ROOT", tmp_path)
    monkeypatch.setattr(computer_facts, "_run", lambda *argv: "power-saver\n" if argv[0] == "powerprofilesctl" else "")
    assert computer_facts.power() == {"power": None, "powerSaving": True}  # it says nothing of its supplies
    (tmp_path / "sys/class/power_supply").mkdir(parents=True)
    assert computer_facts.power()["power"] == "plugged in"  # a desktop: no battery at all
    write(tmp_path, "sys/class/power_supply/BAT0/type", "Battery\n")
    write(tmp_path, "sys/class/power_supply/BAT0/status", "Charging\n")
    assert computer_facts.power()["power"] is None
    write(tmp_path, "sys/class/power_supply/AC/type", "Mains\n")
    write(tmp_path, "sys/class/power_supply/AC/online", "1\n")
    assert computer_facts.power()["power"] == "plugged in"


# ── its microphone and speaker, never by name ───────────────────────────────────────


def test_a_macs_microphone_and_speaker(monkeypatch):
    monkeypatch.setattr(computer_facts, "_system", lambda: "mac")
    rows = [{"_name": "Marjatta’s AirPods", "coreaudio_default_audio_input_device": "spaudio_yes", "coreaudio_device_transport": "coreaudio_device_type_bluetooth"},
            {"_name": "Speakers", "coreaudio_default_audio_output_device": "spaudio_yes", "coreaudio_device_transport": "coreaudio_device_type_builtin"}]
    monkeypatch.setattr(computer_facts, "_run", lambda *argv: json.dumps({"SPAudioDataType": [{"_items": rows}]}))
    assert computer_facts.sound_devices() == {"microphone": "Bluetooth", "speaker": "built in"}
    rows.pop()
    assert computer_facts.sound_devices()["speaker"] == "none"
    monkeypatch.setattr(computer_facts, "_run", lambda *argv: "")
    assert computer_facts.sound_devices() == {"microphone": None, "speaker": None}
    for answer, said in (("0\n", "not asked yet"), ("2\n", "not allowed"), ("3\n", "allowed"), ("", None)):
        monkeypatch.setattr(computer_facts, "_run", lambda *argv, answer=answer: answer)
        assert computer_facts.microphone_allowed() == said


def test_a_windows_microphone_and_speaker(monkeypatch):
    monkeypatch.setattr(computer_facts, "_system", lambda: "windows")
    monkeypatch.setattr(computer_facts, "_windows_device", lambda way: {"waveIn": "{0.0.1.00000000}.{in}", "waveOut": "{0.0.0.00000000}.{out}"}[way])
    bus = {r"Capture\{in}": "USB", r"Render\{out}": "BTHENUM"}
    monkeypatch.setattr(computer_facts, "_registry", lambda key, value: next((one for part, one in bus.items() if part in key), ""))
    assert computer_facts.sound_devices() == {"microphone": "USB", "speaker": "Bluetooth"}
    bus.update({r"Capture\{in}": "INTELAUDIO", r"Render\{out}": ""})
    assert computer_facts.sound_devices() == {"microphone": "built in", "speaker": None}
    monkeypatch.setattr(computer_facts, "_windows_device", lambda way: "")
    assert computer_facts.sound_devices() == {"microphone": "none", "speaker": "none"}
    monkeypatch.setattr(computer_facts, "_registry", lambda key, value: "Allow")
    monkeypatch.setattr(computer_facts, "_user_registry", lambda key, value: "Deny" if key.endswith("NonPackaged") else "Allow")
    assert computer_facts.microphone_allowed() == "not allowed"
    monkeypatch.setattr(computer_facts, "_user_registry", lambda key, value: "Allow")
    assert computer_facts.microphone_allowed() == "allowed"


@pytest.mark.parametrize("source, sink, said", [
    ("alsa_input.pci-0000_00_1f.3-platform-skl_hda_dsp_generic.HiFi__Mic1__source", "alsa_output.pci-0000_00_1f.3.analog-stereo", ("built in", "built in")),
    ("alsa_input.usb-Marjatta_Mic-00.mono-fallback", "alsa_output.pci-0000_01_00.1.hdmi-stereo", ("USB", "another kind")),
    ("bluez_input.A4:83:E7:2B:11:90", "bluez_output.A4_83_E7_2B_11_90.1", ("Bluetooth", "Bluetooth")),
    ("alsa_output.pci-0000_00_1f.3.analog-stereo.monitor", "auto_null", ("none", "none")), ("", "", (None, None))])
def test_a_linux_microphone_and_speaker(monkeypatch, source, sink, said):
    monkeypatch.setattr(computer_facts, "_system", lambda: "linux")
    monkeypatch.setattr(computer_facts, "_run", lambda *argv: {"get-default-source": source, "get-default-sink": sink}.get(argv[-1], ""))
    assert tuple(computer_facts.sound_devices().values()) == said
    # Without PulseAudio's tool, PipeWire's own.
    monkeypatch.setattr(computer_facts, "_run", lambda *argv: "" if argv[0] == "pactl" else
                        f'  * node.name = "{source if "SOURCE" in argv[-1] else sink}"\n')
    assert tuple(computer_facts.sound_devices().values()) == said


def test_whether_the_microphone_is_allowed_and_sound_comes_in(monkeypatch):
    import numpy as np
    forget()
    monkeypatch.setattr(computer_facts, "microphone_allowed", lambda: "not allowed")
    read = lambda pipeline=None, browser=None, env={}: support_facts.microphone(pipeline, browser, "USB", env)  # noqa: E731
    assert read() == {"kind": "USB", "allowed": None, "soundComingIn": None}
    assert read(browser="prompt")["allowed"] == "not asked yet"
    assert read(env={"FIRE_SHELL_VERSION": "0.2.113"})["allowed"] == "not allowed"
    silence, sound = np.zeros(4, np.float32), np.ones(4, np.float32)
    hearing = lambda pieces, ago=0: Fake(_heard_at=support_facts.time.monotonic() - ago, detector=Fake(buffer=Fake(pre_buffer=pieces)))  # noqa: E731
    assert read(hearing([silence, sound]))["soundComingIn"] is True and read(hearing([silence]))["soundComingIn"] is False
    assert read(hearing([sound], ago=60))["soundComingIn"] is None  # it doesn't listen now


def test_voice_id_tells_that_it_is_on_and_nothing_of_the_recording(tmp_path, monkeypatch):
    import numpy as np
    from fire_engine import voice_id_controller
    forget()
    monkeypatch.setattr(voice_id_controller, "voice_id_state_root", lambda: tmp_path)
    assert support_facts.voice_id() == {"state": "no recording"}
    (tmp_path / "voice_id").mkdir()
    np.save(tmp_path / "voice_id/speaker_embedding_ecapa.npy", np.ones((1, 192), np.float32))
    speech_numbers.note_turned_away()
    told = support_facts.voice_id()
    assert (told["state"], told["turnedAway"], told["strictness"]) == ("on", 1, 0.4)
    assert set(told) == {"state", "model", "runsOn", "strictness", "turnedAway", "turnedAwayAt"}
    (tmp_path / "voice_id/disabled").touch()
    assert support_facts.voice_id() == {"state": "off"}
    forget()


def test_a_computer_that_tells_nothing_is_unknown_and_never_an_error(tmp_path, monkeypatch):
    monkeypatch.setattr(computer_facts, "ROOT", tmp_path)
    monkeypatch.setattr(computer_facts, "_run", lambda *argv: "")
    monkeypatch.setattr(computer_facts, "_registry", lambda key, value: "")
    monkeypatch.setattr(computer_facts.desktop_platform, "linux_chip", lambda: "")
    monkeypatch.setattr(computer_facts.desktop_platform, "windows_chip", lambda: None)
    monkeypatch.setattr(computer_facts, "_windows_power", lambda: None)
    monkeypatch.setattr(computer_facts, "_windows_device", lambda way: None)
    for system in ("mac", "windows", "linux"):
        monkeypatch.setattr(computer_facts, "_system", lambda system=system: system)
        read_the_processors(monkeypatch, tmp_path, system)
        told = support_facts.checked({"computer": computer_facts.computer()})["computer"]
        assert set(computer_facts.sound_devices().values()) == {None}, system
        assert told["power"] == told["powerSaving"] == "unknown", system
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


def test_only_errors_of_the_running_version_are_told():
    def trace(version, line):
        return ('Traceback (most recent call last):\n  File "/opt/Fire/payload/%s/engine/fire_engine/homes/client.py", line %d, in request\nConnectionError\n' % (version, line))
    stamp = "%s 09:00:00,100 ERROR fire_engine.app_usage: no\n"
    log = trace("cabe0e7ad", 1) * 1549 + stamp % "2026-12-20" + stamp % "2026-12-29" + trace("7ddea87bf", 2)
    log += "2026-12-29 10:00:00,100 INFO fire_engine.app: next\n" + trace("cabe0e7ad", 3) + trace("current", 4)
    found = trouble.counted(trouble.current(trouble.read(log), "7ddea87bf", "2026-12-28T00:00Z"))
    assert sorted((one["place"], one["count"]) for one in found) == [("fire_engine/homes/client.py:2", 1), ("fire_engine/homes/client.py:4", 1)]
    # Neither its version nor its time is known: not told as this version's.
    assert trouble.current(trouble.read(trace("current", 5)), "7ddea87bf", "2026-12-28T00:00Z") == []
