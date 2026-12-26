"""A Mac without Apple's developer tools: first launch never calls one of their stubs, which open Apple's install window."""

import shutil
import subprocess
import sys
from pathlib import Path

import pytest

ENGINE = Path(__file__).resolve().parents[1]
pytestmark = pytest.mark.skipif(sys.platform != "darwin", reason="the Mac's branch of engine/bootstrap")

UV = """#!/bin/bash
case "$1 $2" in
  "python install") install_name_tool -id x y ;;
  "venv --clear") mkdir -p "$5/bin"; printf '#!/bin/sh\\necho Python 3.12.13\\n' > "$5/bin/python"; chmod 755 "$5/bin/python" ;;
esac
"""


def script(path: Path, text: str) -> None:
    path.write_text(text)
    path.chmod(0o755)


def first_launch(tmp_path: Path, *, developer_tools: bool) -> bool:
    """Runs the real script with a made-up uv; True when the Mac's own install_name_tool was called."""
    engine, tools, data = tmp_path / "payload" / "engine", tmp_path / "bin", tmp_path / "data"
    for folder in (engine, tools, data):
        folder.mkdir(parents=True)
    for name in ("bootstrap", "requirements.lock"):
        shutil.copy(ENGINE / name, engine / name)
    called = tmp_path / "called"
    script(tools / "install_name_tool", f'#!/bin/sh\ntouch "{called}"\n')
    script(tools / "xcode-select", f"#!/bin/sh\nexit {0 if developer_tools else 2}\n")
    script(tools / "uv", UV)
    done = subprocess.run(["/bin/bash", "bootstrap"], cwd=engine, capture_output=True, text=True, timeout=60, env={
        "PATH": f"{tools}:/usr/bin:/bin", "HOME": str(tmp_path), "FIRE_UV": str(tools / "uv"), "FIRE_DIR": str(data),
        "FIRE_UV_HOME": str(data / "rt" / "uv"), "HF_HOME": str(data / "hf")})
    assert done.returncode == 0, done.stderr
    return called.exists()


def test_without_developer_tools_the_stub_is_never_called(tmp_path):
    assert not first_launch(tmp_path, developer_tools=False)


def test_with_developer_tools_python_is_patched_as_before(tmp_path):
    assert first_launch(tmp_path, developer_tools=True)
