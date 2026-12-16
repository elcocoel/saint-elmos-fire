"""machine_readings: this machine's process and memory figures, read the way models_on_machine always read them."""
import os
from pathlib import Path

from fire_engine import machine_readings, models_on_machine


def test_the_figures_read_this_machine():
    rss, cpu, kind = machine_readings.usage_of(os.getpid())
    assert rss > 0 and cpu >= 0 and kind in ("footprint", "rss")
    assert os.getpid() in machine_readings.process_table()
    memory = machine_readings.machine()
    assert memory["totalBytes"] > 0 and memory["pressure"] in ("low", "medium", "high", None)
    assert machine_readings.usage_of(2**22 + 12345) is None  # no such process


def test_models_on_machine_reads_them_from_there():
    assert models_on_machine.usage_of is machine_readings.usage_of
    assert models_on_machine.process_table is machine_readings.process_table
    assert models_on_machine.machine is machine_readings.machine
    assert models_on_machine.read_gpu is machine_readings.gpu
    assert models_on_machine.Models.__init__.__kwdefaults__["gpu"] is machine_readings.gpu


def test_processes_by_name_with_their_start_and_their_command():
    """The keeper looks for Orca's app this way (orca_keeper.app_started): by name in one read of the process table,
    then one process's executable, arguments and environment."""
    import subprocess
    import sys
    import time

    sleeper = subprocess.Popen(["/bin/sleep", "30"])
    given = {"FIRE_READING_MARK": "x1", "PATH": "/usr/bin:/bin"}
    child = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(30)", "marker"], env=given)
    try:
        time.sleep(0.3)
        found = machine_readings.processes_named("sleep")
        assert sleeper.pid in found and abs(found[sleeper.pid] - time.time()) < 5
        assert child.pid not in found and os.getpid() not in found
        executable, args, env = machine_readings.process_command(child.pid)
        # A framework build of Python (Homebrew's, python.org's) runs the Python.app inside its own folder.
        real = Path(executable).resolve()
        assert real == Path(sys.executable).resolve() or real.is_relative_to(Path(sys.base_prefix).resolve())
        assert args[1:] == ["-c", "import time; time.sleep(30)", "marker"]
        assert {key: env.get(key) for key in given} == given  # that build's launcher adds settings of its own
    finally:
        for proc in (sleeper, child):
            proc.kill()
            proc.wait()
    assert sleeper.pid not in machine_readings.processes_named("sleep")  # ended and reaped
    assert machine_readings.process_command(2**22 + 12345) is None  # no such process
