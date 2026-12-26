"""engine/start on a Mac: the home folder of an account whose name has a letter outside English."""

import shutil
import subprocess
import sys
import unicodedata
from pathlib import Path

import pytest

ENGINE = Path(__file__).resolve().parents[1]
pytestmark = pytest.mark.skipif(sys.platform != "darwin", reason="the Mac's branch of engine/start")


def script(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8")
    path.chmod(0o755)


def engine_gets(tmp_path: Path, *, account: str, given: str) -> dict[str, str]:
    """Runs the real script with a made-up account and engine; the folders the engine gets."""
    tmp_path = tmp_path / "Zoë"
    data, engine = tmp_path / "data", tmp_path / "payload" / "engine"
    engine.mkdir(parents=True)
    shutil.copy(ENGINE / "start", engine / "start")
    script(tmp_path / "payload" / "web" / "index.html", "")
    script(data / "rt" / ".venv" / "bin" / "python", '#!/bin/sh\nprintf "HOME=%s\\nFIRE_DIR=%s\\n" "$HOME" "$FIRE_DIR"\n')
    script(tmp_path / "bin" / "id", f'#!/bin/sh\necho "zoe:********:502:20::0:0:Zoë Test:{account}:/bin/zsh"\n')
    (data / "port").write_text("18848")
    done = subprocess.run(["/bin/bash", "start"], cwd=engine, capture_output=True, encoding="utf-8", timeout=60, env={
        "PATH": f"{tmp_path / 'bin'}:/usr/bin:/bin", "HOME": given, "FIRE_DIR": split(str(data)), "FIRE_LOG_DIR": str(tmp_path / "logs"),
        "FIRE_SESSION_SECRET": "x", "FIRE_SHELL_VERSION": "1", "FIRE_PAYLOAD_VERSION": "1"})
    assert done.returncode == 0, done.stderr
    return dict(line.split("=", 1) for line in done.stdout.splitlines() if line.startswith(("HOME=", "FIRE_DIR=")))


def split(text: str) -> str:
    """As Swift's Process hands a variable on: accents apart from their letters."""
    return unicodedata.normalize("NFD", text)


@pytest.mark.parametrize("home", ["/Users/Zoë Test", "/Users/Łukasz", "/Users/山田"])
@pytest.mark.parametrize("garbled", [True, False])
def test_the_home_is_the_accounts_own_and_fires_folder_is_written_alike(tmp_path, home, garbled):
    got = engine_gets(tmp_path, account=home, given=split(home.encode().decode("latin-1") if garbled else home))
    assert got == {"HOME": home, "FIRE_DIR": str(tmp_path / "Zoë" / "data")} or (
        home == split(home) and not garbled and got["HOME"] == home)


@pytest.mark.parametrize("given", ["/Users/Zoë Test", "/private/tmp/scratch home", "/private/tmp/é"])
def test_any_other_home_stays_as_given(tmp_path, given):
    assert engine_gets(tmp_path, account="/Users/Zoë Test", given=given)["HOME"] == given


def test_a_runtime_linked_under_the_other_spelling_is_still_the_runtime(tmp_path):
    data, engine = tmp_path / "Zoë", tmp_path / "engine"
    (data / "rt" / "engine" / "models").mkdir(parents=True)
    engine.mkdir()
    (engine / "models").symlink_to(split(str(data / "rt" / "engine" / "models")))
    text = (ENGINE / "bootstrap").read_text(encoding="utf-8")
    function = text[text.index("link_runtime() {"):text.index("link_runtime \"$rt")]
    done = subprocess.run(["/bin/bash", "-c", function + 'link_runtime "$1" models', "bash", str(data / "rt" / "engine" / "models")],
                          cwd=engine, capture_output=True, encoding="utf-8", timeout=20)
    assert done.returncode == 0, done.stderr
