"""What Fire's work is, said to each system (fire_engine/work_kind.py): the right thing for each kind, and a system that
refuses changes nothing. The systems' own calls are stand-ins."""
from __future__ import annotations

import ctypes
import subprocess
import sys
from types import SimpleNamespace

import pytest

from fire_engine import speech_rules, work_kind
from fire_engine.work_kind import ALWAYS_ON, CAN_WAIT, WAITED

HIGH, ECO, AS_IT_SEES_FIT = (1, 1, 0), (1, 1, 1), (1, 0, 0)  # version, ControlMask, StateMask
ME = ctypes.c_void_p(-1).value


@pytest.fixture
def on(monkeypatch, tmp_path):
    """``on("windows")``: this machine is one. What was told Windows, and which programs were started, are kept."""
    monkeypatch.delenv(work_kind.MARK, raising=False)
    seen = SimpleNamespace(told=[], started=[], proc=tmp_path)

    def tell(process, kind, state, size):
        said = ctypes.cast(state, ctypes.POINTER(work_kind._Throttling)).contents
        assert (kind, size.value) == (4, ctypes.sizeof(work_kind._Throttling))  # ProcessPowerThrottling
        seen.told.append((process.value, (said.version, said.control, said.state)))
        return 1

    def popen(cmd, **options):
        seen.started.append((cmd, options))
        return SimpleNamespace(pid=41, _handle=77)
    monkeypatch.setattr(work_kind, "_kernel", lambda: SimpleNamespace(SetProcessInformation=tell))
    monkeypatch.setattr(work_kind.subprocess, "Popen", popen)
    monkeypatch.setattr(work_kind, "_PROC", tmp_path)
    monkeypatch.setattr(work_kind.os.path, "exists", lambda path: True)

    def become(system):
        monkeypatch.setattr(work_kind, "_system", lambda: system)
        return seen
    return become


def test_every_part_of_the_voice_loop_has_a_kind():
    kinds = {name: work_kind.KINDS[part["work"]] for name, part in speech_rules.parts().items()}
    assert {name for name, kind in kinds.items() if kind == ALWAYS_ON} == {"voice-detection", "voice-id-live"}
    assert {kinds[name] for name in ("end-of-turn", "unified", "parakeet", "whisper", "kitten", "chatterbox")} == {WAITED}


@pytest.mark.parametrize("work", ["ask", "listen", "answer"])
def test_windows_is_asked_for_speed_until_the_last_of_the_work_ends(on, work):
    seen = on("windows")
    with work_kind.during(work):
        with work_kind.during("listen"):
            pass
        assert seen.told == [(ME, HIGH)]
    assert seen.told == [(ME, HIGH), (ME, AS_IT_SEES_FIT)]


def test_speed_ends_where_the_work_fails(on):
    seen = on("windows")
    with pytest.raises(ValueError), work_kind.during("answer"):
        raise ValueError
    assert seen.told[-1] == (ME, AS_IT_SEES_FIT)


@pytest.mark.parametrize("system, work", [("windows", "steady"), ("mac", "listen"), ("linux", "listen")])
def test_nothing_is_asked_where_there_is_nothing_to_ask(on, system, work):
    seen = on(system)
    with work_kind.during(work):
        pass
    work_kind.can_wait_here()
    assert not seen.told


def test_a_program_that_can_wait_never_asks_for_speed(on, monkeypatch):
    seen = on("windows")
    monkeypatch.setenv(work_kind.MARK, "1")
    work_kind.can_wait_here()
    with work_kind.during("listen"):
        pass
    assert seen.told == [(ME, ECO)]


@pytest.mark.parametrize("system, starter", [("mac", ["/usr/sbin/taskpolicy", "-c", "utility"]), ("linux", ["/usr/bin/nice", "-n", "10"]), ("windows", [])])
def test_what_can_wait_starts_so(on, system, starter):
    seen = on(system)
    (seen.proc / "41").mkdir()
    work_kind.start(["uv", "sync"], env={"A": "b"}, creationflags=0x08000000, start_new_session=True)
    (cmd, options), = seen.started
    assert cmd == [*starter, "uv", "sync"] and options["env"] == {"A": "b", work_kind.MARK: "1"}
    assert options["creationflags"] == (0x08004000 if system == "windows" else 0x08000000)
    assert seen.told == ([(77, ECO)] if system == "windows" else [])
    group = seen.proc / "41" / "autogroup"
    assert (group.read_text() if group.exists() else None) == ("10" if system == "linux" else None)


@pytest.mark.parametrize("system, starter", [("mac", ["/usr/bin/nice", "-n", "10"]), ("linux", ["/usr/bin/nice", "-n", "10"]), ("windows", [])])
def test_what_a_person_asked_for_only_gives_way(on, system, starter):
    seen = on(system)
    work_kind.start(["uv", "sync"], asked=True, env={"A": "b"}, creationflags=0x08000000)
    (cmd, options), = seen.started
    assert cmd == [*starter, "uv", "sync"] and options["env"] == {"A": "b"} and not seen.told
    assert options["creationflags"] == (0x08004000 if system == "windows" else 0x08000000)


def test_libraries_are_asked_for(monkeypatch):
    from fire_engine.boxes import steps
    started = []

    def start(cmd, **options):
        started.append(options["asked"])
        raise OSError("not here")
    monkeypatch.setattr(steps.work_kind, "start", start)
    with pytest.raises(OSError):
        steps.run_command(["uv"], steps.Ctx(layout=None, abort=steps.Abort()))
    assert started == [True]


def test_a_session_that_is_not_its_own_keeps_its_place(on):
    seen = on("linux")
    (seen.proc / "41").mkdir()
    work_kind.start(["uv"])
    assert not (seen.proc / "41" / "autogroup").exists()


def _missing():
    raise AttributeError("SetProcessInformation")


@pytest.mark.parametrize("kernel", [_missing, lambda: SimpleNamespace(SetProcessInformation=lambda *said: 0)])
@pytest.mark.parametrize("system", ["windows", "mac", "linux"])
def test_a_system_that_refuses_changes_nothing(on, monkeypatch, system, kernel):
    seen = on(system)  # /proc has no folder for the program
    monkeypatch.setattr(work_kind, "_kernel", kernel)
    monkeypatch.setattr(work_kind.os.path, "exists", lambda path: False)
    done = []
    with work_kind.during("answer"):
        done.append(1)
    assert done and work_kind.start(["uv"], start_new_session=True).pid == 41 and seen.started[0][0] == ["uv"]


def test_a_real_program_that_can_wait_runs_and_says_so():
    code = f"import os; print(os.environ[{work_kind.MARK!r}], os.getpid())"
    proc = work_kind.start([sys.executable, "-c", code], stdout=subprocess.PIPE, text=True)
    out, _ = proc.communicate(timeout=60)
    assert proc.returncode == 0 and out.split() == ["1", str(proc.pid)]  # the same program: a cancel still reaches it
