"""run.sh checks the port of every door it is asked to serve.

Reading only ``--port`` (default 8848) would refuse ``run.sh --door fire=8870`` while another engine runs, and
miss a busy door port until the engine fails to bind it. Each case holds one port open and expects run.sh to refuse, naming that port,
before it builds or starts anything (``--no-warm`` keeps a wrongly started engine short).
"""

from __future__ import annotations

import os
import socket
import subprocess
from pathlib import Path

import pytest

RUN_SH = Path(__file__).resolve().parents[2] / "apps" / "fire" / "run.sh"


@pytest.fixture
def ports():
    """Two ports the system gives: one held open on 127.0.0.1 for the test, as a running server would, and one free."""
    with socket.create_server(("127.0.0.1", 0)) as held, socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        free = probe.getsockname()[1]
        probe.close()
        yield {"busy": held.getsockname()[1], "free": free}


def run(*args: str, tmp_path: Path) -> subprocess.CompletedProcess:
    env = {k: v for k, v in os.environ.items() if k not in {"FIRE_PORT", "FIRE_ALLOWED_CHATS"}}
    env.update({"FIRE_NO_OPEN": "1", "FIRE_STATE": str(tmp_path)})
    return subprocess.run(["/bin/bash", str(RUN_SH), *args, "--no-warm"], env=env, capture_output=True,
                          text=True, timeout=60)


@pytest.mark.parametrize("args", [
    ("--door", "fire={busy}", "--door", "myapp={free}"),
    ("--door", "fire={free}", "--door", "myapp={busy}"),
    ("--door=fire={busy}",),
    ("--port", "{busy}"),
], ids=["fire door busy", "myapp door busy", "--door= spelling", "--port busy"])
def test_run_sh_refuses_the_busy_port_it_was_given(ports, tmp_path, args):
    result = run(*(arg.format(**ports) for arg in args), tmp_path=tmp_path)
    assert result.returncode == 1, result.stderr[-800:]
    assert f"Port {ports['busy']} is already in use" in result.stderr, result.stderr[-800:]
    assert "Port 8848" not in result.stderr
