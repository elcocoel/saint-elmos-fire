"""The first launch's setup, stopped by the machine or its network: a full disk, a blocked address, a wrong clock. It
says why in one line (``stopped: ...``) that the shells draw on the splash with their buttons, on the Mac
(engine/bootstrap, in bash) and on Windows and Linux (desktop_bootstrap.py) in the same words. A fault of the release's
own (a file that isn't the one it pins) says nothing there: the shells count those against the release."""

from __future__ import annotations

import errno
import re
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

from fire_engine import desktop_bootstrap
from fire_engine.boxes import said

ENGINE = Path(__file__).resolve().parents[1]
REPO = ENGINE.parent
FAILED = "error: Failed to fetch: `https://pypi.org/simple/six/`\n  Caused by: error sending request for url\n"
STATUS = "error: Failed to fetch: `https://pypi.org/simple/six/`\n  Caused by: HTTP status "


def at_launch(line, host="pypi.org"):
    return line.format(name="Fire", host=host).replace("press Retry", "press Try again")


#: uv's own last words (0.11), and what the person reads.
CASES = {
    "full disk": ("error: failed to write to file: No space left on device (os error 28)", at_launch(said.NO_ROOM)),
    "clock": (FAILED + "  Caused by: invalid peer certificate: Expired", at_launch(said.CLOCK)),
    "watched": (FAILED + "  Caused by: invalid peer certificate: UnknownIssuer", at_launch(said.WATCHED)),
    "blocked": (STATUS + "client error (403 Forbidden) for url (https://pypi.org/simple/six/)", at_launch(said.REFUSED)),
    "busy": (STATUS + "server error (503 Service Unavailable) for url (https://pypi.org/simple/six/)", at_launch(said.BUSY)),
    "silent": (FAILED + "  Caused by: operation timed out", at_launch(said.SILENT)),
    "no name": (FAILED + "  Caused by: dns error\n  Caused by: failed to lookup address information", at_launch(said.UNREACHED)),
    "refused": (FAILED + "  Caused by: tcp connect error\n  Caused by: Connection refused (os error 61)", at_launch(said.UNREACHED)),
    "dropped": (FAILED + "  Caused by: connection closed before message completed", at_launch(said.DROPPED)),
    "no address": ("error: dns error", at_launch(said.UNREACHED)),
    "no server named": ("error: invalid peer certificate: UnknownIssuer", at_launch(said.WATCHED, "the server")),
    "closed folder": ("error: failed to create directory `/x`: Permission denied (os error 13)", at_launch(said.CANT_WRITE)),
    "the release's own": ("error: Hash mismatch for `six==1.16.0`", None),
    "gone": (STATUS + "client error (404 Not Found) for url (https://pypi.org/x.whl)", None),
    "unknown": ("error: Failed to fetch: `https://pypi.org/simple/six/`\n  Caused by: something else", None),
}


def test_the_shells_say_the_same_words():
    """Both shells speak before the engine can, so each carries the sentences; here they are the engine's."""
    windows_linux = (REPO / "apps/desktop/said.cjs").read_text(encoding="utf-8")
    mac = (REPO / "apps/mac/Sources/EngineHost.swift").read_text(encoding="utf-8")
    for line in (said.NO_ROOM, said.CANT_WRITE, said.UNREACHED, said.SILENT, said.DROPPED, said.CLOCK, said.WATCHED, said.REFUSED, said.BUSY):
        assert "'" + at_launch(line, "{host}") + "'" in windows_linux
    for line in (said.NO_ROOM, said.CANT_WRITE):
        assert '"' + at_launch(line) + '"' in mac
    own = dict(re.findall(r"const (DAMAGED|SETUP|FAILED) = '([^']+)'", windows_linux))
    assert len(own) == 3 and all(f'"{line}"' in mac for line in own.values())
    broker = (REPO / "apps/desktop/broker.py").read_text(encoding="utf-8")
    port = (REPO / "apps/mac/Sources/AccountPort.swift").read_text(encoding="utf-8")
    taken = re.findall(r'^(?:BUSY|NO_PLACE) = "([^"]+)"', broker, re.MULTILINE)
    assert len(taken) == 2 and all(f'"{line}"' in port for line in taken)


def stopped(out: str) -> list[str]:
    return [line.removeprefix("stopped: ") for line in out.splitlines() if line.startswith("stopped: ")]


@pytest.mark.skipif(sys.platform != "darwin", reason="engine/bootstrap's Mac branch")
@pytest.mark.parametrize("at", ["python install", "pip sync"])
@pytest.mark.parametrize("words,line", CASES.values(), ids=CASES)
def test_the_mac_says_why(tmp_path, words, line, at):
    engine, uv, data = tmp_path / "engine", tmp_path / "uv", tmp_path / "data"
    engine.mkdir()
    shutil.copy(ENGINE / "bootstrap", engine / "bootstrap")
    (engine / "requirements.lock").write_text("six==1.16.0\n")
    (tmp_path / "words").write_text(words)
    uv.write_text(f"""#!/bin/bash
[[ "$1 $2 $3" == "pip sync --dry-run" ]] && exit 0
if [[ "$1 $2" == "{at}" ]]; then cat "{tmp_path}/words" >&2; exit 2; fi
[[ "$1" == venv ]] && {{ mkdir -p "$5/bin"; printf '#!/bin/sh\\necho "Python 3.12.13"\\n' > "$5/bin/python"; chmod +x "$5/bin/python"; }}
exit 0
""")
    uv.chmod(0o755)
    env = {"PATH": "/usr/bin:/bin", "FIRE_UV": str(uv), "FIRE_DIR": str(data), "FIRE_UV_HOME": str(data / "rt/uv"),
           "HF_HOME": str(data / "rt/hf")}
    run = subprocess.run(["/bin/bash", "./bootstrap"], cwd=engine, env=env, capture_output=True, text=True, timeout=60)
    assert run.returncode == 2 and words.splitlines()[0] in run.stderr  # its own words stay in the log
    assert stopped(run.stdout) == ([line] if line else [])


@pytest.mark.parametrize("words,line", CASES.values(), ids=CASES)
def test_windows_and_linux_say_why(monkeypatch, capfd, words, line):
    def bootstrap(engine, env):
        desktop_bootstrap.step([sys.executable, "-c", "import sys; sys.stderr.write(sys.argv[1]); sys.exit(2)", words], None)

    monkeypatch.setattr(desktop_bootstrap, "bootstrap", bootstrap)
    assert desktop_bootstrap.setup(Path("."), {}) is None
    out, err = capfd.readouterr()
    assert words.splitlines()[0] in err and stopped(out) == ([line] if line else [])


def test_a_full_disk_met_by_setup_itself(monkeypatch, capsys):
    def full(engine, env):
        raise OSError(errno.ENOSPC, "No space left on device")

    monkeypatch.setattr(desktop_bootstrap, "bootstrap", full)
    assert desktop_bootstrap.setup(Path("."), {}) is None
    assert stopped(capsys.readouterr().out) == [at_launch(said.NO_ROOM)]
