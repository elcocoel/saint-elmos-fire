"""worker_process.readline: one line from a worker within a timeout, the same on POSIX and Windows."""
import os
import subprocess
import sys

import pytest

from fire_engine import worker_process


def worker(script):
    return subprocess.Popen([sys.executable, "-c", script], stdout=subprocess.PIPE, text=True)


@pytest.fixture(params=["posix", "nt"])
def system(request, monkeypatch):
    if request.param == "posix" and sys.platform == "win32":
        pytest.skip("a Windows pipe can't be selected")
    monkeypatch.setattr(os, "name", request.param)  # the thread reader runs anywhere
    return request.param


def test_a_line_comes_back(system):
    proc = worker("print('ready', flush=True); import time; time.sleep(5)")
    try:
        assert worker_process.readline(proc, 5, "Test worker") == "ready\n"
    finally:
        proc.kill()
        proc.wait()


def test_silence_is_a_timeout(system):
    proc = worker("import time; time.sleep(5)")
    try:
        with pytest.raises(TimeoutError, match="timed out"):
            worker_process.readline(proc, 0.2, "Test worker")
    finally:
        proc.kill()
        proc.wait()


def test_an_ended_worker_says_so(system):
    proc = worker("pass")
    proc.wait()
    with pytest.raises(RuntimeError, match="exited"):
        worker_process.readline(proc, 5, "Test worker")


def test_posix_messages_name_the_worker(monkeypatch):
    if sys.platform == "win32":
        pytest.skip("POSIX only")
    monkeypatch.setattr(os, "name", "posix")
    proc = worker("import time; time.sleep(5)")
    try:
        with pytest.raises(TimeoutError, match="^Chatterbox worker timed out$"):
            worker_process.readline(proc, 0.1, "Chatterbox worker")
    finally:
        proc.kill()
        proc.wait()
    ended = worker("pass")
    ended.wait()
    with pytest.raises(RuntimeError, match=r"^Nemotron sibling exited unexpectedly \(0\)$"):
        worker_process.readline(ended, 5, "Nemotron sibling")


def test_process_groups_and_identity(monkeypatch):
    monkeypatch.setattr(os, "name", "nt")
    assert not worker_process.process_groups()
    monkeypatch.setattr(os, "name", "posix")
    assert worker_process.process_groups()
    if sys.platform == "win32":
        return
    proc = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(5)"], start_new_session=True)
    try:
        found = worker_process.group_and_start(proc.pid)
        assert found["pgid"] == proc.pid and found["started"]
        assert worker_process.group_and_start(proc.pid) == found  # the same process reads the same
    finally:
        proc.kill()
        proc.wait()


def test_stop_group_terms_the_group_then_waits(monkeypatch):
    import asyncio
    if sys.platform == "win32":
        pytest.skip("POSIX group")
    proc = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(30)"], start_new_session=True)
    waits = []

    async def exited(alive, seconds):
        waits.append(seconds)
        for _ in range(100):
            if not alive():
                return True
            await asyncio.sleep(0.05)
        return False

    asyncio.run(worker_process.stop_group(proc, exited))
    assert proc.poll() is not None and waits == [3]
