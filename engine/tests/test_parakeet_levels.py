"""The listener's library on Windows and Linux: the packages carry it twice, and the one with today's instructions runs where
the processor has them. ggml's build left them all out (on x64: a processor of 2003), and a two-second sentence took five."""
from __future__ import annotations

import json
import subprocess
from pathlib import Path
from types import SimpleNamespace

import pytest

from fire_engine import desktop_platform as dp, this_machine

ROOT = Path(__file__).resolve().parents[2]
SCRIPTS = ROOT / "apps" / "desktop" / "scripts"
PINS = json.loads((SCRIPTS / "parakeet-pins.json").read_text())


@pytest.fixture
def machine(tmp_path, monkeypatch):
    """A made-up machine: ``machine(windows, level, files)`` is the library Fire would load there."""
    def on(windows, level, files):
        native = tmp_path / "engine" / "native"
        native.mkdir(parents=True, exist_ok=True)
        for file in files:
            (native / file).write_bytes(b"x")
        monkeypatch.setattr(dp, "__file__", str(tmp_path / "engine" / "fire_engine" / "desktop_platform.py"))
        monkeypatch.setattr(dp, "os", SimpleNamespace(name="nt" if windows else "posix"))
        monkeypatch.setattr(dp, "instructions", lambda: level)
        return dp.native_library("parakeet").name
    return on


@pytest.mark.parametrize("windows, level, kind", [(True, "avx2", "dll"), (False, "avx2", "so"), (False, "dotprod", "so")])
def test_the_fast_one_runs_only_where_the_processor_has_it(machine, windows, level, kind):
    both = (f"libparakeet.{kind}", f"libparakeet-{level}.{kind}")
    assert machine(windows, "baseline", both) == both[0]
    assert machine(windows, level, both) == both[1]


def test_a_package_with_one_library_runs_that_one(machine):
    assert machine(False, "avx2", ["libparakeet.so"]) == "libparakeet.so"


X64, ARM = "flags\t\t: fpu sse4_2 avx f16c fma bmi1 avx2 bmi2\nvmx flags\t: vnmi\n", "Features\t: fp asimd fphp asimdhp asimddp\n"


@pytest.mark.parametrize("said, level", [
    ("processor : 0\n" + X64, "avx2"),
    ("flags\t\t: fpu sse4_2 avx f16c avx2 bmi2\n", "baseline"),  # one is missing
    (ARM + ARM, "dotprod"),
    (ARM + "Features\t: fp asimd\n", "baseline"),  # two kinds of core, and one lacks it
    ("Features\t: fp asimd\n", "baseline"),
    (None, "baseline")])
def test_what_linux_says_of_its_processor(tmp_path, monkeypatch, said, level):
    monkeypatch.setattr(this_machine, "_system", lambda: "linux")
    monkeypatch.setattr(this_machine, "ROOT", tmp_path)
    if said is not None:
        (tmp_path / "proc").mkdir()
        (tmp_path / "proc" / "cpuinfo").write_text(said)
    monkeypatch.setattr(this_machine, "this", this_machine.read)
    assert dp.instructions() == level


@pytest.mark.parametrize("target", sorted(PINS))
def test_a_payload_takes_only_the_libraries_the_commit_names(tmp_path, target):
    """The first step of target-payload.sh: past it, only the runtimes to download are missing here."""
    native = tmp_path / "native"
    native.mkdir()
    for name in PINS[target]:
        (native / name).write_bytes(b"another build")
    run = subprocess.run(["bash", str(SCRIPTS / "target-payload.sh"), str(tmp_path / "payload"), target, str(native)],
                         capture_output=True, text=True, timeout=30)
    assert run.returncode and "parakeet-pins.json" in run.stderr and not (tmp_path / "payload").exists()


def test_every_target_has_both_and_the_barrier_patch_goes_into_each_build():
    assert {t: sorted(files) for t, files in PINS.items()} == {
        "linux-arm64": ["libparakeet-dotprod.so", "libparakeet-vulkan.so", "libparakeet.so"], "linux-x64": ["libparakeet-avx2.so", "libparakeet-vulkan.so", "libparakeet.so"],
        "win-arm64": ["libparakeet-arm64-dotprod.dll", "libparakeet-arm64.dll"],
        "win-x64": ["libparakeet-arm64-dotprod.dll", "libparakeet-arm64.dll", "libparakeet-avx2.dll", "libparakeet-vulkan.dll", "libparakeet.dll"]}
    script = (SCRIPTS / "build-parakeet.sh").read_text()
    assert script.index("ggml-barrier.patch") < script.index('case "$target"')
