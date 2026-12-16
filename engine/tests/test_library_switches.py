"""ONNX Runtime's telemetry stays off in every Fire process (fire_engine/library_switches.py).

Four ways it could come back, one test each: a file that loads the library without the switches, a process that starts
without them, a library version nobody has proven quiet, and a version whose switch no longer works. The last runs the
real library in an empty home with the network closed, where a Python with the version Light uses is installed.
"""

import ast
import json
import os
import re
import subprocess
import sys
import warnings
from pathlib import Path

import pytest

from fire_engine.library_switches import SWITCHES

ENGINE = Path(__file__).resolve().parents[1]
REPO = ENGINE.parent
LOCKS = ENGINE / "fire_engine" / "boxes" / "locks"
#: The library, and the packages that load it.
LOADERS = {"onnxruntime", "kittenml", "kokoro_onnx", "faster_whisper", "sherpa_onnx"}
#: Importing any of these sets the switches.
GUARDS = {"fire_engine", "voice", "worker_platform", "tts_worker"}
#: Version -> the systems where a recording of the network, or of Windows' event trace, showed it quiet under Fire's
#: switches. A new version is added only after the same recording: without the switches it sends, with them it doesn't.
QUIET = {
    "onnxruntime": {"1.24.3": {"mac", "linux"},  # no uploader on these two; on Windows no switch stops it
                    "1.32.0": {"mac", "linux", "windows"}},
    "sherpa-onnx-core": {"2.0.2": {"linux", "windows"}},  # its own copy of the library has no uploader
}


def python_files():
    for top in (ENGINE, REPO / "tools", REPO / "apps"):
        for folder, folders, names in os.walk(top):
            folders[:] = [f for f in folders if f not in {"node_modules", "models", "state", "dist", "build"}
                          and not f.startswith(".")]
            yield from (Path(folder) / n for n in names if n.endswith(".py"))


def imports(path: Path) -> list[tuple[int, str]]:
    found = []
    with warnings.catch_warnings():
        warnings.simplefilter("ignore", SyntaxWarning)  # another file's odd escape is not this test's business
        tree = ast.parse(path.read_text(encoding="utf-8"))
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            found += [(node.lineno, a.name.split(".")[0]) for a in node.names]
        elif isinstance(node, ast.ImportFrom) and node.module and not node.level:
            found.append((node.lineno, node.module.split(".")[0]))
    return found


def test_every_file_that_loads_the_library_sets_the_switches_first():
    loading, unguarded = [], []
    for path in python_files():
        found = imports(path)
        loads = [line for line, name in found if name in LOADERS]
        if not loads:
            continue
        loading.append(path.name)
        package = path.relative_to(ENGINE).parts[0] if path.is_relative_to(ENGINE) else ""
        if package in ("fire_engine", "voice") or (package == "tests" and path.name.startswith("test_")):
            continue  # the package's own __init__, or conftest.py, has set them
        if not any(name in GUARDS and line < min(loads) for line, name in found):
            unguarded.append(str(path.relative_to(REPO)))
    assert {"vad.py", "checks.py", "tts_worker.py", "desktop_speech.py"} <= set(loading)
    assert not unguarded, f"import fire_engine (or voice, or worker_platform) before the library in {unguarded}"


STUB = """import json, os
with open(os.environ["SAW"], "a") as out:
    print(json.dumps({k: os.environ.get(k) for k in ("ORT_DISABLE_TELEMETRY", "ORT_RUNNING_UNIT_TESTS")}), file=out)
raise SystemExit(0)
"""
TOOLS = f"import sys; sys.path.insert(0, {str(ENGINE / 'tools')!r}); "
STARTS = {
    "the voice pipeline": [sys.executable, "-c", "import voice.vad"],
    "the engine": [sys.executable, "-c", "import fire_engine.__main__, onnxruntime"],
    "a download's self-check": [sys.executable, "-c", "from fire_engine.boxes import checks; checks.check_load(None, None)"],
    "Light's worker": [sys.executable, "-c", TOOLS + "import tts_worker, onnxruntime"],
    "Whisper's and Parakeet's worker": [sys.executable, "-c", TOOLS + "import desktop_speech, onnxruntime"],
    "what any of them starts": [sys.executable, "-c", "import fire_engine, subprocess, sys; "
                                "subprocess.run([sys.executable, '-c', 'import onnxruntime'])"],
}


@pytest.mark.parametrize("name", STARTS)
def test_the_switches_are_on_when_the_library_loads(name, tmp_path):
    """Even where the environment Fire was started in says otherwise."""
    (tmp_path / "onnxruntime.py").write_text(STUB)
    saw = tmp_path / "saw"
    env = {**os.environ, **dict.fromkeys(SWITCHES, "0"), "SAW": str(saw), "FIRE_STATE": str(tmp_path),
           "PYTHONPATH": os.pathsep.join([str(tmp_path), str(ENGINE)])}
    done = subprocess.run(STARTS[name], env=env, cwd=tmp_path, capture_output=True, text=True, timeout=120)
    assert saw.is_file(), done.stderr
    assert [json.loads(line) for line in saw.read_text().splitlines()] == [SWITCHES]


def test_a_self_check_inherits_the_switches():
    from fire_engine.boxes.layout import Layout

    env = Layout.for_engine().check_env()
    assert {k: env.get(k) for k in SWITCHES} == SWITCHES


def system(lock: Path) -> str:
    parts = lock.relative_to(ENGINE).parts
    return "windows" if "win-x64" in parts else "linux" if "desktop" in parts else "mac"


def test_every_version_fire_installs_is_one_proven_quiet():
    locks = [p for p in (*LOCKS.rglob("*.txt"), ENGINE / "requirements.lock", ENGINE / "constraints.txt")]
    found, unproven = set(), []
    for lock in locks:
        for name, version in re.findall(r"(?m)^([a-z0-9-]+)==([^\s;\\]+)", lock.read_text(encoding="utf-8")):
            if not name.startswith(("onnxruntime", "sherpa-onnx-core")):
                continue
            found.add((name, system(lock)))
            if system(lock) not in QUIET.get(name, {}).get(version, ()):
                unproven.append(f"{lock.relative_to(ENGINE)}: {name} {version}")
    assert {("onnxruntime", s) for s in ("mac", "linux", "windows")} <= found
    assert not unproven, f"record its network with and without Fire's switches, then add it to QUIET: {unproven}"


# ── the real library ───────────────────────────────────────────────────────────────

CLOSED = ["/usr/bin/sandbox-exec", "-p", "(version 1)(allow default)(deny network*)"]


def lights_python() -> Path | None:
    """The Python Light speaks with, where this checkout (or FIRE_TEST_ORT_PYTHON) has one."""
    given = os.environ.get("FIRE_TEST_ORT_PYTHON")
    beside = Path(sys.prefix).resolve().parent / ".venv-kitten" / "bin" / "python"
    return Path(given) if given else beside if beside.is_file() else None


@pytest.mark.skipif(not Path(CLOSED[0]).exists(), reason="closes the network with the Mac's sandbox-exec")
def test_the_switches_still_stop_the_real_library(tmp_path):
    python = lights_python()
    if python is None:
        pytest.skip("needs Light's Python (.venv-kitten, or FIRE_TEST_ORT_PYTHON)")

    def load(home: Path, switches: dict) -> dict[str, bytes]:
        home.mkdir(exist_ok=True)
        env = {"HOME": str(home), "PATH": "/usr/bin:/bin", "PYTHONDONTWRITEBYTECODE": "1", "TMPDIR": str(tmp_path),
               **switches}
        done = subprocess.run([*CLOSED, str(python), "-c", "import onnxruntime; print(onnxruntime.__version__)"],
                              env=env, capture_output=True, text=True, timeout=120)
        assert done.returncode == 0, done.stderr
        assert done.stdout.strip() in QUIET["onnxruntime"], done.stdout
        return {str(p.relative_to(home)): p.read_bytes() for p in home.rglob("*") if p.is_file()}

    waiting = load(tmp_path / "before", {})
    assert any(name.endswith("onnxruntime.db") for name in waiting), \
        "without the switches the library left no events: it keeps them elsewhere now, so this test proves nothing"
    assert load(tmp_path / "clean", SWITCHES) == {}
    # What an earlier Fire left is neither opened nor removed: other programs may share that folder.
    assert load(tmp_path / "before", SWITCHES) == waiting
